#!/usr/bin/env python3
"""Refresh A-share listing dates from Eastmoney F10 IPO records."""
from __future__ import annotations

import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "src" / "data"
OVERLAY_PATH = DATA / "ipo-status-overrides.json"
MASTER_FILES = ("sse.json", "szse.json", "bse.json")
ENDPOINT = "https://datacenter-web.eastmoney.com/api/data/v1/get"
SOURCE_NAME = "东方财富 F10 发行上市资料表 LISTING_DATE"
SOURCE_PAGE = "https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_PCF10_ORG_ISSUEINFO"
UT = "bd1d9ddb04089700cf9c27f6f7426281"
FS = "m:0+t:6,m:0+t:7,m:0+t:80,m:1+t:2,m:1+t:3,m:1+t:23,m:0+t:81+s:2048"
FIELDS = "f12,f13,f14,f26"
PAGE_SIZE = 5000
MIN_SOURCE_ROWS = 4500
MIN_DATE_COVERAGE = 0.90
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36"


def parse_listing_date(value):
    raw = str(value or "").strip()
    if not raw or raw in {"-", "--", "0", "None", "null"}:
        return None
    if re.fullmatch(r"\d{8}", raw):
        try:
            return datetime.strptime(raw, "%Y%m%d").date().isoformat()
        except ValueError:
            return None
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2})?", raw):
        try:
            return datetime.strptime(raw[:10], "%Y-%m-%d").date().isoformat()
        except ValueError:
            return None
    return None

def fetch_page(page, page_size=PAGE_SIZE):
    params = {
        "reportName": "RPT_PCF10_ORG_ISSUEINFO",
        "columns": "SECUCODE,LISTING_DATE",
        "pageNumber": str(page),
        "pageSize": str(page_size),
        "sortTypes": "-1",
        "sortColumns": "LISTING_DATE",
        "source": "HSF10",
        "client": "PC",
        "v": str(int(time.time() * 1000)),
    }
    request = Request(
        ENDPOINT + "?" + urlencode(params),
        headers={
            "User-Agent": USER_AGENT,
            "Referer": "https://data.eastmoney.com/",
            "Accept": "application/json,text/plain,*/*",
        },
    )
    with urlopen(request, timeout=10) as response:
        if response.status != 200:
            raise RuntimeError(f"Eastmoney F10 HTTP {response.status}")
        payload = json.loads(response.read().decode("utf-8"))
    result = payload.get("result")
    if not isinstance(result, dict):
        raise RuntimeError(f"Eastmoney F10 returned no result: {payload.get('message') or payload.get('code')}")
    data = result.get("data") or []
    if isinstance(data, dict):
        data = list(data.values())
    if not isinstance(data, list):
        raise RuntimeError("Eastmoney F10 returned an unsupported data structure")
    total = int(result.get("count") or result.get("total") or 0)
    if total <= 0 and result.get("pages"):
        total = int(result["pages"]) * page_size
    if total <= 0:
        total = len(data)
    normalized = []
    for item in data:
        if not isinstance(item, dict):
            continue
        code = item.get("SECURITY_CODE") or item.get("f12")
        if not code and item.get("SECUCODE"):
            code = str(item["SECUCODE"]).split(".")[0]
        listing_date = item.get("LISTING_DATE") or item.get("f26")
        normalized.append({"f12": code, "f26": listing_date})
    return total, normalized

def collect_all_rows(fetcher=fetch_page, page_size=PAGE_SIZE, page_delay=0.0, retry_backoff=0.0):
    total, first = fetcher(1, page_size)
    if total < MIN_SOURCE_ROWS:
        raise RuntimeError(f"Refusing incomplete A-share universe: source total={total}")
    rows = list(first)
    page = 2
    while len(rows) < total:
        last_error = None
        batch = None
        page_total = None
        for attempt in range(5):
            try:
                page_total, batch = fetcher(page, page_size)
                last_error = None
                break
            except Exception as exc:
                last_error = exc
                if attempt < 4 and retry_backoff:
                    time.sleep(retry_backoff * (attempt + 1))
        if last_error is not None:
            raise RuntimeError(f"Eastmoney page {page} failed after retries: {last_error}")
        if page_total != total:
            raise RuntimeError(f"Eastmoney universe changed during pagination: {total} -> {page_total}")
        if not batch:
            raise RuntimeError(f"Eastmoney page {page} is unexpectedly empty after {len(rows)} rows")
        rows.extend(batch)
        page += 1
        if page_delay:
            time.sleep(page_delay)
    if len(rows) < total:
        raise RuntimeError(f"Only collected {len(rows)} of {total} source rows")
    return rows[:total]

def load_master(previous_overlay=None):
    by_symbol = {}
    for filename in MASTER_FILES:
        path = DATA / filename
        for security in json.loads(path.read_text(encoding="utf-8")):
            if security.get("market") != "A股":
                continue
            if str(security.get("securityType", "")).upper() not in {"EQUITY", "B_SHARE"}:
                continue
            by_symbol.setdefault(str(security.get("symbol", "")).zfill(6), []).append(security)
    for security in (previous_overlay or {}).get("securities", []):
        if security.get("market") == "A股" and security.get("id") and security.get("symbol"):
            by_symbol.setdefault(str(security["symbol"]).zfill(6), [])
            if not any(item.get("id") == security["id"] for item in by_symbol[str(security["symbol"]).zfill(6)]):
                by_symbol[str(security["symbol"]).zfill(6)].append(security)
    return by_symbol


def is_exchange_primary_source(source):
    value = str(source or "")
    return any(token in value for token in (
        "上海证券交易所", "深圳证券交易所", "北京证券交易所", "巨潮资讯",
    ))


def build_overlay(rows, master_by_symbol, previous, updated_at, minimum_matched=4500):
    existing = {item["id"]: item for item in previous.get("securities", []) if item.get("id")}
    next_records = {}
    matched = 0
    dated = 0
    unmatched = 0
    for row in rows:
        if not isinstance(row, dict):
            continue
        symbol = str(row.get("f12") or "").strip().zfill(6)
        candidates = master_by_symbol.get(symbol, [])
        if not candidates:
            unmatched += 1
            continue
        matched += 1
        listing_date = parse_listing_date(row.get("f26"))
        if not listing_date:
            continue
        dated += 1
        if len(candidates) > 1:
            # Exchange-qualified IDs must remain unambiguous.
            raise RuntimeError(f"Ambiguous A-share code in security master: {symbol}")
        security = candidates[0]
        security_id = security["id"]
        prior = existing.get(security_id, {})
        prior_date = parse_listing_date(prior.get("listingDate"))
        if prior_date and is_exchange_primary_source(prior.get("ipoSource")) and prior_date != listing_date:
            raise RuntimeError(
                f"Official listing-date conflict for {security_id}: "
                f"official={prior_date}, Eastmoney={listing_date}"
            )
        if prior_date and is_exchange_primary_source(prior.get("ipoSource")):
            record = dict(prior)
            record.setdefault("ipoSourceType", "exchange-primary")
        else:
            record = {
                "id": security_id,
                "symbol": security["symbol"],
                "name": security["name"],
                "market": "A股",
                "listingDate": listing_date,
                "ipoRuleVerified": True,
                "ipoSource": SOURCE_NAME,
                "ipoSourceUrl": SOURCE_PAGE,
                "ipoSourceType": "secondary-public-market-data",
            }
        next_records[security_id] = record

    # Preserve prior verified records when the provider omits a row or listing date.
    for security_id, prior in existing.items():
        if security_id not in next_records:
            next_records[security_id] = prior

    if matched < minimum_matched:
        raise RuntimeError(f"Only matched {matched} A-share securities to the security master")
    if dated / max(1, matched) < MIN_DATE_COVERAGE:
        raise RuntimeError(f"Listing-date coverage too low: {dated}/{matched}")

    records = sorted(next_records.values(), key=lambda item: item["id"])
    return {
        "schemaVersion": 2,
        "updatedAt": updated_at,
        "sourceName": SOURCE_NAME,
        "sourceUrl": SOURCE_PAGE,
        "coverage": {
            "sourceRows": len(rows),
            "matchedAshareEquities": matched,
            "datedAshareEquities": dated,
            "dateCoverage": round(dated / max(1, matched), 6),
            "unmatchedSourceRows": unmatched,
            "verifiedRecords": sum(1 for item in records if item.get("ipoRuleVerified") is True and item.get("listingDate")),
        },
        "securities": records,
        "limitations": [
            "上市日期来自东方财富公开证券列表 f26 字段，属于二级市场数据源，不是交易所直接发布的逐证券上市公告。",
            "对已有交易所或巨潮资讯来源的记录保留原始来源；若东方财富日期与这些来源冲突，刷新会失败并要求人工核对。",
            "未返回有效上市日期的证券不会被标记为已核验，模拟交易仍按缺失状态阻断。",
        ],
    }


def main():
    rows = collect_all_rows(page_delay=0.25, retry_backoff=2.0)
    previous = json.loads(OVERLAY_PATH.read_text(encoding="utf-8"))
    master = load_master(previous)
    updated_at = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    payload = build_overlay(rows, master, previous, updated_at)
    if payload.get("securities") == previous.get("securities") and payload.get("coverage") == previous.get("coverage"):
        print(json.dumps({"unchanged": True, **payload["coverage"]}, ensure_ascii=False))
        return
    temporary = OVERLAY_PATH.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(OVERLAY_PATH)
    print(json.dumps(payload["coverage"], ensure_ascii=False))


if __name__ == "__main__":
    main()
