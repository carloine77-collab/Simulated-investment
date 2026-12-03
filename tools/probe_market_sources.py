#!/usr/bin/env python3
"""One-shot, read-only provider probes. Never writes market quotes or changes the trading snapshot."""
from __future__ import annotations
import json
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "src" / "data" / "provider-probe.json"
UA = "Mozilla/5.0 (compatible; PaperTradeMarketProbe/1.0)"
EAST = "https://push2.eastmoney.com/api/qt/stock/get"
EAST_GROUPS = {
    "SSE": ("1.600519", "A股"),
    "SZSE": ("0.000001", "A股"),
    "BSE": ("0.920002", "A股"),
    "HKEX": ("116.00700", "港股"),
    "NASDAQ": ("105.AAPL", "美股"),
    "NYSE": ("106.KO", "美股"),
    "AMEX": ("107.UTG", "美股"),
}
YAHOO_SYMBOLS = {
    "A股": "600519.SS",
    "港股": "0700.HK",
    "美股": "AAPL",
    "BSE": "920002.BO",
    "AMEX": "UTG",
}
ASHARE_CODES = {"A股": "sh600519", "港股": "hk00700", "美股": "usAAPL"}

def request_json(url: str, timeout: int = 12):
    req = Request(url, headers={"User-Agent": UA, "Accept": "application/json,text/plain,*/*"})
    started = time.monotonic()
    try:
        with urlopen(req, timeout=timeout) as response:
            body = response.read().decode("utf-8", errors="replace")
            return response.status, json.loads(body), round((time.monotonic()-started)*1000), None
    except HTTPError as exc:
        return exc.code, None, round((time.monotonic()-started)*1000), f"HTTP {exc.code}: {exc.reason}"
    except Exception as exc:
        return None, None, round((time.monotonic()-started)*1000), f"{type(exc).__name__}: {exc}"

def parse_east_time(raw):
    raw = str(raw or "").strip()
    try:
        if raw.isdigit() and len(raw) == 12:
            return datetime.strptime(raw, "%Y%m%d%H%M").replace(tzinfo=ZoneInfo("Asia/Shanghai")).astimezone(timezone.utc).isoformat()
        if raw.isdigit() and len(raw) == 14:
            return datetime.strptime(raw, "%Y%m%d%H%M%S").replace(tzinfo=ZoneInfo("Asia/Shanghai")).astimezone(timezone.utc).isoformat()
        if raw.isdigit() and len(raw) in (10, 13):
            return datetime.fromtimestamp(int(raw)/(1000 if len(raw)==13 else 1), timezone.utc).isoformat()
    except Exception:
        pass
    return None

def probe_eastmoney(exchange, symbol, market):
    params = urlencode({"secid": symbol, "fields": "f43,f44,f45,f46,f47,f48,f57,f58,f59,f60,f86,f169,f170", "fltt": "2"})
    status, payload, elapsed, error = request_json(EAST + "?" + params)
    row = payload.get("data") if isinstance(payload, dict) else None
    expected = symbol.split(".", 1)[1]
    returned = str((row or {}).get("f57") or "").upper()
    source_ts = parse_east_time((row or {}).get("f86"))
    return {
        "provider": "Eastmoney public endpoint", "exchange": exchange, "market": market, "symbol": expected,
        "httpStatus": status, "elapsedMs": elapsed, "ok": bool(not error and isinstance(row, dict) and row and returned == expected.upper()),
        "returnedSymbol": returned or None, "price": (row or {}).get("f43"), "sourceTimestamp": source_ts,
        "timestampPrecision": "second_or_minute" if source_ts else "missing", "error": error or (
            "symbol_mismatch" if row and returned != expected.upper() else
            "empty_data" if not row else None
        )
    }

def probe_yahoo(exchange, symbol, market):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?range=1d&interval=1m&includePrePost=false"
    status, payload, elapsed, error = request_json(url)
    result = (((payload or {}).get("chart") or {}).get("result") or [None])[0] if isinstance(payload, dict) else None
    meta = (result or {}).get("meta") or {}
    stamps = (result or {}).get("timestamp") or []
    source_epoch = meta.get("regularMarketTime") or (stamps[-1] if stamps else None)
    source_ts = datetime.fromtimestamp(source_epoch, timezone.utc).isoformat() if isinstance(source_epoch, (int,float)) else None
    quote_rows = (((result or {}).get("indicators") or {}).get("quote") or [{}])
    closes = (quote_rows[0] or {}).get("close") or []
    price = next((v for v in reversed(closes) if isinstance(v, (int,float))), None)
    return {
        "provider": "Yahoo Finance chart endpoint (unofficial)", "exchange": exchange, "market": market, "symbol": symbol,
        "httpStatus": status, "elapsedMs": elapsed, "ok": bool(not error and result and price is not None and source_ts),
        "returnedExchange": meta.get("fullExchangeName") or meta.get("exchangeName"), "price": price,
        "sourceTimestamp": source_ts, "timestampPrecision": "second" if source_ts else "missing",
        "error": error or ("missing_price_or_timestamp" if not (price is not None and source_ts) else None)
    }

def probe_ashareapi(market, code):
    url = "https://api.ashareapi.com/v1/quote?" + urlencode({"code": code})
    status, payload, elapsed, error = request_json(url)
    envelope = payload if isinstance(payload, dict) else {}
    data = envelope.get("data")
    row = data[0] if isinstance(data, list) and data else (data if isinstance(data, dict) else {})
    # The public quote documentation describes date (trading day), not a per-quote HH:MM timestamp.
    source_date = row.get("date") if isinstance(row, dict) else None
    source_time = row.get("time") if isinstance(row, dict) else None
    return {
        "provider": "AshareAPI anonymous quote endpoint", "market": market, "symbol": code,
        "httpStatus": status, "elapsedMs": elapsed, "ok": bool(not error and envelope.get("ok") and row),
        "tier": envelope.get("tier"), "price": (row or {}).get("last") if isinstance(row, dict) else None,
        "sourceDate": source_date, "sourceTime": source_time,
        "timestampPrecision": "minute" if source_time else ("day_only" if source_date else "missing"),
        "error": error or (envelope.get("error") if not envelope.get("ok") else None)
    }

def main():
    results = []
    for exchange, (symbol, market) in EAST_GROUPS.items():
        results.append(probe_eastmoney(exchange, symbol, market))
        time.sleep(0.4)
    for exchange, symbol in YAHOO_SYMBOLS.items():
        market = "A股" if exchange == "BSE" else ("美股" if exchange == "AMEX" else exchange)
        results.append(probe_yahoo(exchange, symbol, market))
        time.sleep(0.4)
    # Automated anonymous requests are documented as limited to 2/minute; stay below that ceiling.
    for index, (market, code) in enumerate(ASHARE_CODES.items()):
        if index:
            time.sleep(31)
        results.append(probe_ashareapi(market, code))
    now = datetime.now(timezone.utc)
    for item in results:
        stamp = item.get("sourceTimestamp")
        if stamp:
            try:
                age = (now - datetime.fromisoformat(stamp.replace("Z", "+00:00"))).total_seconds()
                item["sourceAgeSecondsAtProbe"] = round(age)
                item["freshWithin60m"] = 0 <= age <= 3600
            except Exception:
                item["sourceAgeSecondsAtProbe"] = None
                item["freshWithin60m"] = False
        elif item.get("timestampPrecision") == "day_only":
            item["freshWithin60m"] = None
    report = {
        "schemaVersion": 1,
        "probedAt": now.isoformat(timespec="seconds").replace("+00:00", "Z"),
        "purpose": "read-only provider feasibility test; no quote snapshot or trading data changed",
        "results": results,
        "summary": {}
    }
    for provider in sorted({r["provider"] for r in results}):
        rows = [r for r in results if r["provider"] == provider]
        report["summary"][provider] = {
            "tested": len(rows), "success": sum(bool(r["ok"]) for r in rows),
            "withTimestamp": sum(r.get("timestampPrecision") in ("second", "second_or_minute", "minute") for r in rows),
            "freshWithin60m": sum(r.get("freshWithin60m") is True for r in rows)
        }
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report["summary"], ensure_ascii=False, indent=2))
    print(f"Saved provider probe report: {OUT}")

if __name__ == "__main__":
    main()
