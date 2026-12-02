#!/usr/bin/env python3
"""Refresh Hong Kong board-lot sizes from HKEX's public securities workbook."""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "src" / "data"
MASTER_PATH = DATA / "hkex.json"
OUTPUT_PATH = DATA / "hk-board-lot-overrides.json"
SOURCE_URL = "https://www.hkex.com.hk/eng/services/trading/securities/securitieslists/ListOfSecurities.xlsx"
SOURCE_NAME = "HKEX List of Securities.xlsx（官方公开证券名单）"
USER_AGENT = "Mozilla/5.0 (compatible; SimulatedInvestmentDataBot/1.0)"
MIN_MATCHED = 2500
MIN_COVERAGE = 0.80


def normalize_code(value):
    if value is None:
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if int(value) != value:
            return None
        raw = str(int(value))
    else:
        raw = str(value).strip().replace(",", "")
        if raw.endswith(".0"):
            raw = raw[:-2]
    if not re.fullmatch(r"\d{1,5}", raw):
        return None
    return raw.zfill(5)


def parse_lot(value):
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if int(value) != value or value <= 0:
            return None
        return int(value)
    raw = str(value).strip().replace(",", "")
    if not raw or raw.lower() in {"n/a", "na", "-", "--", "not applicable"}:
        return None
    match = re.fullmatch(r"(\d+)(?:\.0+)?(?:\s*(?:shares|units))?", raw, re.IGNORECASE)
    if not match:
        return None
    lot = int(match.group(1))
    return lot if lot > 0 else None


def find_header(rows):
    for index, row in enumerate(rows[:12]):
        normalized = [re.sub(r"[^a-z]", "", str(value or "").lower()) for value in row]
        code_index = next((i for i, value in enumerate(normalized) if value in {"stockcode", "securitycode", "code"}), None)
        lot_index = next((i for i, value in enumerate(normalized) if value in {"boardlot", "boardlotsize", "lotsize", "tradinglot"}), None)
        if code_index is not None and lot_index is not None:
            return index, code_index, lot_index
    raise RuntimeError("HKEX workbook header does not expose Stock Code and Board Lot columns")


def parse_board_lots(rows):
    rows = list(rows)
    header_index, code_index, lot_index = find_header(rows)
    lots = {}
    for row in rows[header_index + 1:]:
        if not row or max(code_index, lot_index) >= len(row):
            continue
        code = normalize_code(row[code_index])
        lot = parse_lot(row[lot_index])
        if not code or not lot:
            continue
        if code in lots and lots[code] != lot:
            raise RuntimeError(f"Conflicting board-lot sizes for HKEX:{code}: {lots[code]} vs {lot}")
        lots[code] = lot
    if not lots:
        raise RuntimeError("HKEX workbook contained no parseable board-lot records")
    return lots


def fetch_workbook_rows():
    request = Request(
        SOURCE_URL,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,*/*",
            "Referer": "https://www.hkex.com.hk/",
        },
    )
    with urlopen(request, timeout=30) as response:
        if response.status != 200:
            raise RuntimeError(f"HKEX workbook HTTP {response.status}")
        raw = response.read()
    try:
        from openpyxl import load_workbook
    except ImportError as exc:
        raise RuntimeError("openpyxl is required to parse the HKEX workbook") from exc
    workbook = load_workbook(BytesIO(raw), read_only=True, data_only=True)
    sheet = workbook.active
    # HKEX's workbook may declare an undersized worksheet dimension; force a full XML scan.
    if hasattr(sheet, 'reset_dimensions'):
        sheet.reset_dimensions()
    rows = list(sheet.iter_rows(values_only=True))
    workbook.close()
    return rows


def build_overrides(rows, master, previous, updated_at, minimum_matched=MIN_MATCHED, minimum_coverage=MIN_COVERAGE):
    lots = parse_board_lots(rows)
    master_by_code = {}
    for security in master:
        code = normalize_code(security.get("symbol"))
        if code:
            master_by_code[code] = security
    overrides = dict(previous.get("overrides") or {})
    matched = 0
    for code, lot in lots.items():
        security = master_by_code.get(code)
        if not security:
            continue
        matched += 1
        overrides[security["id"]] = {
            "lot": lot,
            "lotVerified": True,
            "lotSource": SOURCE_NAME,
            "lotSourceUrl": SOURCE_URL,
            "lotAsOf": updated_at[:10],
        }
    coverage = {
        "sourceRowsWithBoardLot": len(lots),
        "masterSecurities": len(master),
        "matchedSecurities": matched,
        "missingSecurities": max(0, len(master) - matched),
        "coverage": round(matched / max(1, len(master)), 6),
        "verifiedOverrides": sum(1 for item in overrides.values() if item.get("lotVerified") is True and parse_lot(item.get("lot"))),
    }
    if matched < minimum_matched or coverage["coverage"] < minimum_coverage:
        raise RuntimeError(
            f"HKEX board-lot coverage too low: {matched}/{len(master)} "
            f"({coverage['coverage']:.1%}); minimum {minimum_matched} and {minimum_coverage:.0%}"
        )
    return {
        "schemaVersion": 2,
        "updatedAt": updated_at,
        "source": SOURCE_NAME,
        "sourceUrl": SOURCE_URL,
        "coverage": coverage,
        "limitations": [
            "该文件只核验交易单位（Board Lot），不提供盘中停牌/复牌状态，也不替代适用VCM证券的实时监控状态。",
            "只有与项目港股证券主目录匹配的代码才会写入覆盖表；未匹配证券继续保持交易单位未知。",
        ],
        "overrides": overrides,
    }


def main():
    rows = fetch_workbook_rows()
    master = json.loads(MASTER_PATH.read_text(encoding="utf-8"))
    previous = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
    updated_at = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    payload = build_overrides(rows, master, previous, updated_at)
    if payload.get("overrides") == previous.get("overrides") and payload.get("coverage") == previous.get("coverage"):
        print(json.dumps({"unchanged": True, **payload["coverage"]}, ensure_ascii=False))
        return
    temporary = OUTPUT_PATH.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(OUTPUT_PATH)
    print(json.dumps(payload["coverage"], ensure_ascii=False))


if __name__ == "__main__":
    main()
