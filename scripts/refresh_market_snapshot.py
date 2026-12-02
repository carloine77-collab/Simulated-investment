#!/usr/bin/env python3
"""Refresh a curated public quote snapshot from Eastmoney's unauthenticated quote endpoint.

This is a public-web quote collector, not an exchange-authorized real-time feed.
It deliberately does not fabricate order books, prints, VCM, or LULD states.
"""
from __future__ import annotations

import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "src" / "data"
SNAPSHOT_PATH = DATA_DIR / "market-snapshot.json"
WATCHLIST_PATH = ROOT / "scripts" / "market-watchlist.json"
ENDPOINT = "https://push2.eastmoney.com/api/qt/ulist.np/get"
FIELDS = "f2,f3,f4,f5,f6,f12,f13,f14,f15,f16,f17,f18,f86"
SOURCE = "东方财富公开行情接口（自动抓取；实时/延迟状态未获授权核验）"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

GROUPS = {
    "SSE": {"market": "A股", "currency": "CNY", "secid_prefix": "1", "tz": "Asia/Shanghai", "page": "https://quote.eastmoney.com/sh{symbol}.html"},
    "SZSE": {"market": "A股", "currency": "CNY", "secid_prefix": "0", "tz": "Asia/Shanghai", "page": "https://quote.eastmoney.com/sz{symbol}.html"},
    "HKEX": {"market": "港股", "currency": "HKD", "secid_prefix": "116", "tz": "Asia/Hong_Kong", "page": "https://quote.eastmoney.com/hk/{symbol}.html"},
    "NASDAQ": {"market": "美股", "currency": "USD", "secid_prefix": "105", "tz": "America/New_York", "page": "https://quote.eastmoney.com/us/{symbol}.html"},
    "NYSE": {"market": "美股", "currency": "USD", "secid_prefix": "106", "tz": "America/New_York", "page": "https://quote.eastmoney.com/us/{symbol}.html"},
}

def number(value):
    if value is None:
        return None
    text = str(value).strip()
    if not text or text in {"-", "--", "None", "null"}:
        return None
    try:
        result = float(text)
    except (TypeError, ValueError):
        return None
    return result if result == result and abs(result) != float("inf") else None

def source_datetime(value, timezone_name):
    """Parse Eastmoney f86 quote timestamp; reject unknown timestamp formats."""
    raw = str(value or "").strip()
    tz = ZoneInfo(timezone_name)
    if raw.isdigit() and len(raw) in (12, 14):
        fmt = "%Y%m%d%H%M" if len(raw) == 12 else "%Y%m%d%H%M%S"
        return datetime.strptime(raw, fmt).replace(tzinfo=tz)
    if raw.isdigit() and len(raw) in (10, 13):
        stamp = int(raw) / (1000 if len(raw) == 13 else 1)
        return datetime.fromtimestamp(stamp, timezone.utc).astimezone(tz)
    return None

def fetch_group(group, symbols):
    cfg = GROUPS[group]
    secids = ",".join(f"{cfg['secid_prefix']}.{symbol}" for symbol in symbols)
    params = urlencode({
        "secids": secids,
        "fields": FIELDS,
        "fltt": "2",
        "invt": "2",
        "ut": "fa5fd1943c7b386f172d6893dbbd1d0c",
        "_": str(int(time.time() * 1000)),
    })
    request = Request(
        f"{ENDPOINT}?{params}",
        headers={
            "User-Agent": USER_AGENT,
            "Referer": "https://quote.eastmoney.com/",
            "Accept": "application/json,text/plain,*/*",
        },
    )
    with urlopen(request, timeout=20) as response:
        payload = json.loads(response.read().decode("utf-8"))
    data = payload.get("data") or {}
    rows = data.get("diff") or []
    if isinstance(rows, dict):
        rows = list(rows.values())
    by_symbol = {}
    for row in rows:
        symbol = str(row.get("f12") or "").strip().upper()
        if symbol:
            by_symbol[symbol] = row
    return by_symbol

def build_quote(group, symbol, row, retrieved_at):
    cfg = GROUPS[group]
    price = number(row.get("f2"))
    if price is None or price <= 0:
        return None
    quote_time = source_datetime(row.get("f86"), cfg["tz"])
    if quote_time is None:
        return None
    prev_close = number(row.get("f18"))
    change_pct = number(row.get("f3"))
    if change_pct is None and prev_close and prev_close > 0:
        change_pct = (price / prev_close - 1) * 100
    if change_pct is None:
        return None
    if prev_close and prev_close > 0:
        implied = (price / prev_close - 1) * 100
        if abs(implied - change_pct) > 2:
            return None

    prefix = {
        "SSE": "SSE", "SZSE": "SZSE", "HKEX": "HKEX",
        "NASDAQ": "NASDAQ", "NYSE": "NYSE",
    }[group]
    quote = {
        "id": f"{prefix}:{symbol}",
        "symbol": symbol,
        "market": cfg["market"],
        "currency": cfg["currency"],
        "price": price,
        "changePercent": change_pct,
        "marketDate": quote_time.strftime("%Y-%m-%d"),
        "marketTime": quote_time.strftime("%H:%M:%S %Z"),
        "retrievedAt": retrieved_at,
        "source": SOURCE,
        "sourceUrl": cfg["page"].format(symbol=symbol),
    }
    for source_field, target_field in (
        ("f18", "prevClose"), ("f17", "open"), ("f15", "high"),
        ("f16", "low"), ("f5", "volume"), ("f6", "turnover"),
    ):
        value = number(row.get(source_field))
        if value is not None and (target_field not in {"volume", "turnover"} or value >= 0):
            quote[target_field] = value
    if quote.get("prevClose", 0) > 0:
        quote["prevCloseVerified"] = True
        quote["prevCloseMethod"] = "东方财富公开行情快照字段 f18（昨收）"
    return quote

def main():
    watchlist = json.loads(WATCHLIST_PATH.read_text(encoding="utf-8"))
    snapshot = json.loads(SNAPSHOT_PATH.read_text(encoding="utf-8"))
    master_files = ["sse.json", "szse.json", "bse.json", "hkex.json", "nasdaq.json", "nyse.json", "amex.json"]
    master_ids = set()
    for filename in master_files:
        path = DATA_DIR / filename
        if path.exists():
            master_ids.update(item["id"] for item in json.loads(path.read_text(encoding="utf-8")))

    retrieved_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    existing = {item["id"]: item for item in snapshot.get("quotes", []) if item.get("id")}
    updated = []
    attempted = 0
    errors = []

    for group, symbols in watchlist.items():
        if group not in GROUPS:
            continue
        try:
            rows = fetch_group(group, symbols)
        except Exception as exc:
            errors.append(f"{group}: {type(exc).__name__}: {exc}")
            continue
        for symbol in symbols:
            attempted += 1
            security_id = f"{group}:{symbol}"
            if security_id not in master_ids:
                continue
            row = rows.get(symbol.upper())
            if not row:
                continue
            quote = build_quote(group, symbol, row, retrieved_at)
            if not quote:
                continue
            old = existing.get(security_id, {})
            if isinstance(old.get("history"), list):
                quote["history"] = old["history"]
            existing[security_id] = quote
            updated.append(quote)

    if len(updated) < 20:
        details = "; ".join(errors) if errors else "source returned too few valid rows"
        raise SystemExit(f"Refusing to replace snapshot: only {len(updated)} valid quotes from {attempted} watchlist entries. {details}")

    quotes = list(existing.values())
    quotes.sort(key=lambda item: item.get("id", ""))
    by_market = {market: sum(1 for q in quotes if q.get("market") == market) for market in ("A股", "港股", "美股")}
    coverage = snapshot.get("coverage") or {}
    coverage["quotedByMarket"] = by_market
    coverage["quotedTotal"] = len(quotes)
    coverage["scrapedByMarket"] = {
        market: sum(1 for q in updated if q.get("market") == market)
        for market in ("A股", "港股", "美股")
    }
    coverage["total"] = coverage.get("total", 15545)
    snapshot["coverage"] = coverage
    snapshot["quotes"] = quotes
    snapshot["updatedAt"] = retrieved_at
    snapshot["marketDate"] = max((q["marketDate"] for q in updated), default=snapshot.get("marketDate"))
    snapshot["snapshotId"] = "public-scrape-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    snapshot["source"] = "东方财富公开行情接口（自动抓取；实时/延迟状态未获授权核验）"
    snapshot["sourceNote"] = (
        "自动抓取精选证券的公开行情快照。来源未提供交易所授权实时行情证明，"
        "因此页面不得将其标记为实时行情；报价可能延迟。未生成盘口、逐笔成交、VCM 或 LULD 数据。"
        f" 本轮有效更新 {len(updated)} 条；按市场统计："
        + json.dumps(coverage["scrapedByMarket"], ensure_ascii=False)
        + (f"；采集异常：{' | '.join(errors)}" if errors else "")
    )
    SNAPSHOT_PATH.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "updatedQuotes": len(updated),
        "attempted": attempted,
        "coverage": coverage,
        "retrievedAt": retrieved_at,
        "errors": errors,
    }, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    main()
