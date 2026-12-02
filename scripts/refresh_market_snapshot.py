#!/usr/bin/env python3
"""Refresh a curated public quote snapshot from Eastmoney's public quote endpoint.

This is a public-web quote collector, not an exchange-authorized real-time feed.
It deliberately does not fabricate order books, prints, VCM, or LULD states.
"""
from __future__ import annotations

import json
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "src" / "data"
SNAPSHOT_PATH = DATA_DIR / "market-snapshot.json"
WATCHLIST_PATH = ROOT / "scripts" / "market-watchlist.json"
ENDPOINT = "https://push2.eastmoney.com/api/qt/stock/get"
FIELDS = "f43,f44,f45,f46,f47,f48,f57,f58,f59,f60,f86,f169,f170"
SOURCE = "东方财富公开行情接口（自动抓取；实时/延迟状态未获授权核验）"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

GROUPS = {
    "SSE": {"market": "A股", "currency": "CNY", "secid_prefix": "1", "tz": "Asia/Shanghai", "page": "https://quote.eastmoney.com/sh{symbol}.html"},
    "SZSE": {"market": "A股", "currency": "CNY", "secid_prefix": "0", "tz": "Asia/Shanghai", "page": "https://quote.eastmoney.com/sz{symbol}.html"},
    "BSE": {"market": "A股", "currency": "CNY", "secid_prefix": "0", "tz": "Asia/Shanghai", "page": "https://quote.eastmoney.com/bj{symbol}.html"},
    "HKEX": {"market": "港股", "currency": "HKD", "secid_prefix": "116", "tz": "Asia/Hong_Kong", "page": "https://quote.eastmoney.com/hk/{symbol}.html"},
    "NASDAQ": {"market": "美股", "currency": "USD", "secid_prefix": "105", "tz": "America/New_York", "page": "https://quote.eastmoney.com/us/{symbol}.html"},
    "NYSE": {"market": "美股", "currency": "USD", "secid_prefix": "106", "tz": "America/New_York", "page": "https://quote.eastmoney.com/us/{symbol}.html"},
    "AMEX": {"market": "美股", "currency": "USD", "secid_prefix": "107", "tz": "America/New_York", "page": "https://quote.eastmoney.com/us/{symbol}.html"},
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

def fetch_one(group, symbol):
    cfg = GROUPS[group]
    secid = f"{cfg['secid_prefix']}.{symbol}"
    params = urlencode({
        "secid": secid,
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
    with urlopen(request, timeout=15) as response:
        payload = json.loads(response.read().decode("utf-8"))
    row = payload.get("data")
    if not isinstance(row, dict) or not row:
        return group, symbol, None, "empty quote response"
    returned_symbol = str(row.get("f57") or "").strip().upper()
    if returned_symbol != symbol.upper():
        return group, symbol, None, f"symbol mismatch: {returned_symbol or 'missing'}"
    return group, symbol, row, None

def build_quote(group, symbol, row, retrieved_at):
    cfg = GROUPS[group]
    price = number(row.get("f43"))
    if price is None or price <= 0:
        return None
    quote_time = source_datetime(row.get("f86"), cfg["tz"])
    if quote_time is None:
        return None
    prev_close = number(row.get("f60"))
    change_pct = number(row.get("f170"))
    if change_pct is None and prev_close and prev_close > 0:
        change_pct = (price / prev_close - 1) * 100
    if change_pct is None:
        return None
    if prev_close and prev_close > 0:
        implied = (price / prev_close - 1) * 100
        if abs(implied - change_pct) > 2:
            return None

    quote = {
        "id": f"{group}:{symbol}",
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
        ("f60", "prevClose"), ("f46", "open"), ("f44", "high"),
        ("f45", "low"), ("f47", "volume"), ("f48", "turnover"),
    ):
        value = number(row.get(source_field))
        if value is not None and (target_field not in {"volume", "turnover"} or value >= 0):
            quote[target_field] = value
    if quote.get("prevClose", 0) > 0:
        quote["prevCloseVerified"] = True
        quote["prevCloseMethod"] = "东方财富公开行情快照字段 f60（昨收）"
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

    jobs = [
        (group, symbol)
        for group, symbols in watchlist.items()
        if group in GROUPS
        for symbol in symbols
        if f"{group}:{symbol}" in master_ids
    ]
    retrieved_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    existing = {item["id"]: item for item in snapshot.get("quotes", []) if item.get("id")}
    updated = []
    errors = []

    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = {pool.submit(fetch_one, group, symbol): (group, symbol) for group, symbol in jobs}
        for future in as_completed(futures):
            group, symbol = futures[future]
            try:
                result_group, result_symbol, row, error = future.result()
                if error:
                    errors.append(f"{group}:{symbol}: {error}")
                    continue
                quote = build_quote(result_group, result_symbol, row, retrieved_at)
                if not quote:
                    errors.append(f"{group}:{symbol}: invalid price, change, or source timestamp")
                    continue
                old = existing.get(quote["id"], {})
                if isinstance(old.get("history"), list):
                    quote["history"] = old["history"]
                existing[quote["id"]] = quote
                updated.append(quote)
            except Exception as exc:
                errors.append(f"{group}:{symbol}: {type(exc).__name__}: {exc}")

    if len(updated) < 20:
        details = "; ".join(errors[:12]) if errors else "source returned too few valid rows"
        raise SystemExit(f"Refusing to replace snapshot: only {len(updated)} valid quotes from {len(jobs)} securities. {details}")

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
    snapshot["source"] = SOURCE
    snapshot["sourceNote"] = (
        "自动抓取精选证券的公开行情快照。来源未提供交易所授权实时行情证明，"
        "因此页面不得将其标记为实时行情；报价可能延迟。未生成盘口、逐笔成交、VCM 或 LULD 数据。"
        f" 本轮有效更新 {len(updated)} 条；按市场统计："
        + json.dumps(coverage["scrapedByMarket"], ensure_ascii=False)
        + (f"；未成功证券 {len(errors)} 条，示例：{' | '.join(errors[:8])}" if errors else "")
    )
    SNAPSHOT_PATH.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "updatedQuotes": len(updated),
        "attempted": len(jobs),
        "coverage": coverage,
        "retrievedAt": retrieved_at,
        "errors": errors[:20],
    }, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    main()
