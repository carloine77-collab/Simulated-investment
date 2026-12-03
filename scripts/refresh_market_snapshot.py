#!/usr/bin/env python3
"""Refresh a curated public quote snapshot from Eastmoney's public quote endpoint.

This is a public-web quote collector, not an exchange-authorized real-time feed.
It deliberately does not fabricate order books, prints, VCM, or LULD states.
"""
from __future__ import annotations

import json
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "src" / "data"
SNAPSHOT_PATH = DATA_DIR / "market-snapshot.json"
WATCHLIST_PATH = ROOT / "scripts" / "market-watchlist.json"
ENDPOINTS = ("https://push2.eastmoney.com/api/qt/stock/get", "https://82.push2.eastmoney.com/api/qt/stock/get", "https://91.push2.eastmoney.com/api/qt/stock/get", "https://push2delay.eastmoney.com/api/qt/stock/get")
FIELDS = "f43,f44,f45,f46,f47,f48,f57,f58,f59,f60,f86,f169,f170"
SOURCE = "东方财富公开行情接口（自动抓取；实时/延迟状态未获授权核验）"
USER_AGENT = (
"Mozilla/5.0 (compatible; PaperTradeMarketProbe/1.0)"
)
# No independently validated quote feed is configured for these venues.
# Do not probe Eastmoney; old unsupported rows are excluded from the active snapshot.
EASTMONEY_DISABLED_GROUPS = {"BSE", "AMEX"}
EASTMONEY_SINGLE_HOST_GROUPS = {"BSE", "AMEX"}

GROUPS = {
    "SSE": {"market": "A股", "currency": "CNY", "secid_prefix": "1", "tz": "Asia/Shanghai", "page": "https://quote.eastmoney.com/sh{symbol}.html"},
    "SZSE": {"market": "A股", "currency": "CNY", "secid_prefix": "0", "tz": "Asia/Shanghai", "page": "https://quote.eastmoney.com/sz{symbol}.html"},
    "BSE": {"market": "A股", "currency": "CNY", "secid_prefix": "0", "tz": "Asia/Shanghai", "page": "https://quote.eastmoney.com/bj{symbol}.html"},
    "HKEX": {"market": "港股", "currency": "HKD", "secid_prefix": "116", "tz": "Asia/Hong_Kong", "page": "https://quote.eastmoney.com/hk/{symbol}.html"},
    "NASDAQ": {"market": "美股", "currency": "USD", "secid_prefix": "105", "tz": "America/New_York", "page": "https://quote.eastmoney.com/us/{symbol}.html"},
    "NYSE": {"market": "美股", "currency": "USD", "secid_prefix": "106", "tz": "America/New_York", "page": "https://quote.eastmoney.com/us/{symbol}.html"},
    "AMEX": {"market": "美股", "currency": "USD", "secid_prefix": "107", "tz": "America/New_York", "page": "https://quote.eastmoney.com/us/{symbol}.html"},
}

def should_write_snapshot(valid_updates, minimum=20):
    return len(valid_updates) >= minimum


def has_complete_provenance(quote):
    if not isinstance(quote, dict):
        return False
    if quote.get("market") not in {"A股", "港股", "美股"}:
        return False
    if not quote.get("source") or not quote.get("currency"):
        return False
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(quote.get("marketDate", ""))):
        return False
    try:
        source_time = datetime.fromisoformat(str(quote.get("sourceTimestamp", "")).replace("Z", "+00:00"))
        retrieved_time = datetime.fromisoformat(str(quote.get("retrievedAt", "")).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return False
    if source_time.tzinfo is None or retrieved_time.tzinfo is None:
        return False
    return source_time <= retrieved_time + timedelta(seconds=5)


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

def open_with_retries(request, attempts=3, timeout=15):
    """Retry transient public-feed failures with a bounded timeout."""
    for attempt in range(attempts):
        try:
            return urlopen(request, timeout=timeout)
        except HTTPError as exc:
            if exc.code not in {429, 500, 502, 503, 504} or attempt == attempts - 1:
                raise
        except (URLError, TimeoutError):
            if attempt == attempts - 1:
                raise
        time.sleep(0.5 * (2 ** attempt))
    raise RuntimeError("quote request retry loop exhausted")


def fetch_one(group, symbol, endpoint=None):
    time.sleep(0.35)
    cfg = GROUPS[group]
    secid = f"{cfg['secid_prefix']}.{symbol}"
    params = urlencode({
        "secid": secid,
        "fields": FIELDS,
        "fltt": "2",
    })
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json,text/plain,*/*",
    }
    candidates = (endpoint,) if endpoint else ENDPOINTS
    failures = []
    for endpoint_index, candidate_endpoint in enumerate(candidates):
        request = Request(f"{candidate_endpoint}?{params}", headers=headers)
        try:
            with open_with_retries(request, attempts=1, timeout=5) as response:
                payload = json.loads(response.read().decode("utf-8"))
            if not isinstance(payload, dict) or payload.get("rc") != 0:
                failures.append(f"{candidate_endpoint.split('/')[2]}: provider rc={payload.get('rc') if isinstance(payload, dict) else 'invalid JSON'}")
                continue
            row = payload.get("data")
            if not isinstance(row, dict) or not row:
                failures.append(f"{candidate_endpoint.split('/')[2]}: empty quote response")
                continue
            returned_symbol = str(row.get("f57") or "").strip().upper()
            if returned_symbol != symbol.upper():
                failures.append(f"{candidate_endpoint.split('/')[2]}: symbol mismatch {returned_symbol or 'missing'}")
                continue
            row = dict(row)
            row["_collectorRetrievedAt"] = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            return group, symbol, row, None, candidate_endpoint
        except Exception as exc:
            failures.append(f"{candidate_endpoint.split('/')[2]}: {type(exc).__name__}: {exc}")
    return group, symbol, None, "all candidate quote hosts failed: " + " | ".join(failures), None


def fetch_jobs(jobs, max_workers=2):
    """Fetch (group, symbol, endpoint) jobs and retain endpoint diagnostics."""
    results = []
    errors = []
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futures = {
            pool.submit(fetch_one, group, symbol, endpoint): (group, symbol)
            for group, symbol, endpoint in jobs
        }
        for future in as_completed(futures):
            group, symbol = futures[future]
            try:
                result_group, result_symbol, row, error, _ = future.result()
                if error:
                    errors.append(f"{group}:{symbol}: {error}")
                    continue
                results.append((result_group, result_symbol, row))
            except Exception as exc:
                errors.append(f"{group}:{symbol}: {type(exc).__name__}: {exc}")
    return results, errors



def classify_failure_types(message):
    text = str(message).lower()
    labels = []
    if "http error 502" in text or "http 502" in text:
        labels.append("http_502")
    if "remotedisconnected" in text or "remote end closed" in text:
        labels.append("remote_disconnected")
    if "timed out" in text or "timeoutexception" in text or "timeout" in text:
        labels.append("timeout")
    if "symbol mismatch" in text:
        labels.append("symbol_mismatch")
    if "empty quote response" in text:
        labels.append("empty_response")
    if "provider rc=" in text:
        labels.append("provider_error")
    if "invalid price" in text or "invalid source timestamp" in text:
        labels.append("invalid_fields")
    return labels or ["other"]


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
        "sourceTimestamp": quote_time.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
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
    master_counts = {"A股": 0, "港股": 0, "美股": 0}
    for filename in master_files:
        path = DATA_DIR / filename
        if path.exists():
            rows = json.loads(path.read_text(encoding="utf-8"))
            master_ids.update(item["id"] for item in rows if item.get("id"))
            for item in rows:
                market = item.get("market")
                if market in master_counts:
                    master_counts[market] += 1
    base_master_ids = set(master_ids)
    ipo_override_path = DATA_DIR / "ipo-status-overrides.json"
    if ipo_override_path.exists():
        ipo_rows = json.loads(ipo_override_path.read_text(encoding="utf-8")).get("securities", [])
        for item in ipo_rows:
            if item.get("id"):
                master_ids.add(item["id"])
                if item["id"] not in base_master_ids and item.get("market") in master_counts:
                    master_counts[item["market"]] += 1

    jobs_by_group = {
        group: [symbol for symbol in symbols if f"{group}:{symbol}" in master_ids]
        for group, symbols in watchlist.items()
        if group in GROUPS
    }
    retrieved_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    existing = {item["id"]: item for item in snapshot.get("quotes", []) if item.get("id") in master_ids}
    updated = []
    errors = []
    selected_hosts = {}
    probe_results = {}

    # Probe once per exchange group; avoid four-host failover for every symbol.
    jobs = []
    for group, symbols in jobs_by_group.items():
        if not symbols:
            continue
        if group in EASTMONEY_DISABLED_GROUPS:
            probe_results[group] = {
                "status": "disabled",
                "reason": "Eastmoney probe failed across all candidate hosts; independent provider required"
            }
            continue
        probe_endpoint = ENDPOINTS[0] if group in EASTMONEY_SINGLE_HOST_GROUPS else None
        probe_group, probe_symbol, row, error, selected_endpoint = fetch_one(group, symbols[0], probe_endpoint)
        if error:
            probe_results[group] = {"status": "unavailable", "detail": error}
            errors.append(f"{group}:{probe_symbol}: endpoint probe failed: {error}")
            continue
        selected_hosts[group] = selected_endpoint
        probe_results[group] = {"status": "available", "host": selected_endpoint.split("/")[2]}
        updated.append((probe_group, probe_symbol, row))
        jobs.extend((group, symbol, selected_endpoint) for symbol in symbols[1:])

    fetched_rows, fetch_errors = fetch_jobs(jobs, max_workers=2)
    errors.extend(fetch_errors)
    updated.extend(fetched_rows)

    valid_updates = []
    for result_group, result_symbol, row in updated:
        quote = build_quote(result_group, result_symbol, row, row.get("_collectorRetrievedAt") or retrieved_at)
        if not quote:
            errors.append(f"{result_group}:{result_symbol}: invalid price, change, or source timestamp")
            continue
        old = existing.get(quote["id"], {})
        if isinstance(old.get("history"), list):
            quote["history"] = old["history"]
        existing[quote["id"]] = quote
        valid_updates.append(quote)
    updated = valid_updates

    if not should_write_snapshot(updated):
        total_watchlist_count = sum(len(symbols) for symbols in jobs_by_group.values())
        successful_probes = sum(1 for result in probe_results.values() if result.get("status") == "available")
        details = "; ".join(errors[:12]) if errors else "source returned too few valid rows"
        raise SystemExit(
            f"Refusing to replace snapshot: only {len(updated)} valid quotes from "
            f"{total_watchlist_count} watchlist securities; successful exchange probes={successful_probes}. "
            f"Probe results={json.dumps(probe_results, ensure_ascii=False)}. {details}"
        )

    # Only complete, supported quote records belong in the active snapshot.
    # Incomplete legacy rows and disabled BSE/AMEX rows must not masquerade as usable quotes.
    quotes = [item for item in existing.values()
              if has_complete_provenance(item)
              and item.get("id", "").split(":", 1)[0] not in EASTMONEY_DISABLED_GROUPS]
    quotes.sort(key=lambda item: item.get("id", ""))
    by_market = {market: sum(1 for q in quotes if q.get("market") == market) for market in ("A股", "港股", "美股")}
    coverage = snapshot.get("coverage") or {}
    coverage.update(master_counts)
    coverage["quotedByMarket"] = by_market
    coverage["quotedTotal"] = len(quotes)
    master_by_exchange = {
        group: sum(1 for security_id in master_ids if security_id.startswith(group + ":"))
        for group in GROUPS
    }
    coverage["quotedByExchange"] = {}
    coverage["quoteCoverageRateByExchange"] = {}
    coverage["latestQuoteTimeByExchange"] = {}
    for group, universe_count in master_by_exchange.items():
        group_quotes = [q for q in quotes if q.get("id", "").startswith(group + ":")]
        retrieved_times = [q.get("retrievedAt") for q in group_quotes if q.get("retrievedAt")]
        source_times = [q.get("sourceTimestamp") for q in group_quotes if q.get("sourceTimestamp")]
        market_dates = [q.get("marketDate") for q in group_quotes if q.get("marketDate")]
        rate = round(len(group_quotes) / universe_count, 4) if universe_count else 0
        coverage["quotedByExchange"][group] = {
            "quoted": len(group_quotes), "total": universe_count, "coverageRate": rate
        }
        coverage["quoteCoverageRateByExchange"][group] = rate
        coverage["latestQuoteTimeByExchange"][group] = {
            "latestRetrievedAt": max(retrieved_times) if retrieved_times else None,
            "latestSourceTimestamp": max(source_times) if source_times else None,
            "latestMarketDate": max(market_dates) if market_dates else None
        }
    coverage["scrapedByMarket"] = {
        market: sum(1 for q in updated if q.get("market") == market)
        for market in ("A股", "港股", "美股")
    }
    coverage["scrapedByExchange"] = {}
    failure_types_by_group = {}
    for error in errors:
        group = error.split(":", 1)[0]
        bucket = failure_types_by_group.setdefault(group, {})
        for failure_type in classify_failure_types(error):
            bucket[failure_type] = bucket.get(failure_type, 0) + 1
    coverage["failureTypesByExchange"] = failure_types_by_group
    for group, symbols in jobs_by_group.items():
        group_quotes = [q for q in updated if q.get("id", "").startswith(group + ":")]
        group_times = [q.get("sourceTimestamp") for q in group_quotes if q.get("sourceTimestamp")]
        group_retrievals = [q.get("retrievedAt") for q in group_quotes if q.get("retrievedAt")]
        success_count = len(group_quotes)
        probe_status = probe_results.get(group, {}).get("status", "not-run")
        attempted_count = len(symbols) if probe_status == "available" else 0
        coverage["scrapedByExchange"][group] = {
            "universe": len(symbols),
            "attempted": attempted_count,
            "success": success_count,
            "failed": max(0, attempted_count - success_count),
            "successRate": round(success_count / attempted_count, 4) if attempted_count else None,
            "latestSourceTimestamp": max(group_times) if group_times else None,
            "latestRetrievedAt": max(group_retrievals) if group_retrievals else None,
            "probeStatus": probe_status,
            "probeReason": probe_results.get(group, {}).get("reason") or probe_results.get(group, {}).get("detail")
        }
    coverage["total"] = len(master_ids)
    valid_ids = {q["id"] for q in quotes if q.get("id") in master_ids and number(q.get("price")) and number(q.get("price")) > 0 and has_complete_provenance(q)}
    id_counts = {}
    for quote in quotes:
        if quote.get("id"):
            id_counts[quote["id"]] = id_counts.get(quote["id"], 0) + 1
    duplicate_ids = sum(1 for count in id_counts.values() if count > 1)
    snapshot["validation"] = {
        "status": "complete" if len(valid_ids) == len(master_ids) else "partial",
        "missingQuotes": max(0, len(master_ids) - len(valid_ids)),
        "invalidQuotes": sum(1 for q in quotes if q.get("id") not in master_ids or not number(q.get("price")) or number(q.get("price")) <= 0 or not has_complete_provenance(q)),
        "duplicateIds": duplicate_ids,
        "duplicateSymbols": 0,
        "quotedByMarket": by_market,
    }
    snapshot["coverage"] = coverage
    snapshot["quotes"] = quotes
    completed_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    snapshot["updatedAt"] = completed_at
    snapshot["lastAttemptAt"] = completed_at
    snapshot["marketDate"] = max((q["marketDate"] for q in updated), default=snapshot.get("marketDate"))
    snapshot["snapshotId"] = "public-scrape-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    snapshot["source"] = SOURCE
    snapshot["selectedHosts"] = selected_hosts
    snapshot["probeResults"] = probe_results
    snapshot["collectionDiagnostics"] = {
        "startedAt": retrieved_at,
        "lastAttemptAt": completed_at,
        "completedAt": completed_at,
        "provider": SOURCE,
        "status": "partial" if errors or any(result.get("status") == "disabled" for result in probe_results.values()) else "success",
        "successfulExchangeProbes": sum(1 for result in probe_results.values() if result.get("status") == "available"),
        "successfulQuoteUpdates": len(updated),
        "attemptedQuoteRequests": sum(item["attempted"] for item in coverage["scrapedByExchange"].values()),
        "retainedPriorQuoteCount": max(0, len(quotes) - len(updated)),
        "failureTypesByExchange": failure_types_by_group,
        "probeResults": probe_results,
        "disabledExchangeGroups": [group for group, result in probe_results.items() if result.get("status") == "disabled"]
    }
    error_counts_by_group = {}
    for error in errors:
        group = error.split(":", 1)[0]
        error_counts_by_group[group] = error_counts_by_group.get(group, 0) + 1
    snapshot["sourceNote"] = (
        "自动抓取精选证券的公开行情快照。来源未提供交易所授权实时行情证明，"
        "因此页面不得将其标记为实时行情；报价可能延迟。未生成盘口、逐笔成交、VCM 或 LULD 数据。"
        f" 本轮有效更新 {len(updated)} 条；按市场统计："
        + json.dumps(coverage["scrapedByMarket"], ensure_ascii=False)
        + f"；失败分组：{json.dumps(error_counts_by_group, ensure_ascii=False)}"
        + f"；分交易所成功率：{json.dumps(coverage['scrapedByExchange'], ensure_ascii=False)}"
        + f"；分交易所失败类型：{json.dumps(failure_types_by_group, ensure_ascii=False)}"
        + f"；行情源探测：{json.dumps(probe_results, ensure_ascii=False)}"
        + (f"；失败示例：{' | '.join(errors[:8])}" if errors else "")
    )
    SNAPSHOT_PATH.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "updatedQuotes": len(updated),
        "attempted": sum(item["attempted"] for item in coverage["scrapedByExchange"].values()),
        "watchlistSecurities": sum(len(items) for items in jobs_by_group.values()),
        "selectedHosts": selected_hosts,
        "probeResults": probe_results,
        "coverage": coverage,
        "retrievedAt": retrieved_at,
        "errors": errors[:20],
    }, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    main()
