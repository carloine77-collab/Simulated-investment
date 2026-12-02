#!/usr/bin/env python3
"""Refresh the HKEX VCM eligible-security list from the exchange's public CSV."""
from __future__ import annotations

import csv
import io
import json
import re
from datetime import date, datetime
from html.parser import HTMLParser
from pathlib import Path
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
PAGE_URL = "https://www.hkex.com.hk/Services/Trading/Securities/Securities-Lists/Volatility-Control-Mechanism-%28VCM%29-Securities?sc_lang=en"
OUTPUT = ROOT / "src" / "data" / "vcm-security-list.json"
SOURCE_NAME = "HKEX VCM Securities List"
USER_AGENT = "Mozilla/5.0 (compatible; SimulatedInvestmentDataBot/1.0)"
MIN_ROWS = 50


class VcmPageParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.row = None
        self.anchor = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "tr":
            self.row = {"text": "", "links": []}
        elif tag == "a" and self.row is not None:
            self.anchor = {"href": attrs.get("href", ""), "text": ""}

    def handle_data(self, data):
        if self.row is not None:
            self.row["text"] += " " + data
        if self.anchor is not None:
            self.anchor["text"] += data

    def handle_endtag(self, tag):
        if tag == "a" and self.anchor is not None:
            if self.row is not None:
                self.row["links"].append(self.anchor)
            self.anchor = None
        elif tag == "tr" and self.row is not None:
            self.rows.append(self.row)
            self.row = None


def fetch(url: str) -> bytes:
    request = Request(url, headers={"User-Agent": USER_AGENT, "Accept": "text/html,text/csv,*/*"})
    with urlopen(request, timeout=30) as response:
        if response.status != 200:
            raise RuntimeError(f"HTTP {response.status} from {url}")
        return response.read()


def parse_date(text: str) -> date | None:
    match = re.search(r"(?<!\\d)(\\d{2})/(\\d{2})/(\\d{4})(?!\\d)", text)
    if not match:
        return None
    return date(int(match.group(3)), int(match.group(2)), int(match.group(1)))


def discover_current_csv(html: bytes, today: date | None = None) -> tuple[str, str]:
    parser = VcmPageParser()
    parser.feed(html.decode("utf-8", errors="replace"))
    candidates = []
    for row in parser.rows:
        effective = parse_date(row["text"])
        if not effective:
            continue
        for link in row["links"]:
            href = link["href"]
            if ".csv" in href.lower() and "vcm" in href.lower():
                if href.startswith("/"):
                    href = "https://www.hkex.com.hk" + href
                elif href.startswith("//"):
                    href = "https:" + href
                candidates.append((effective, href))
    if not candidates:
        raise RuntimeError("HKEX page did not expose a dated VCM CSV link")
    as_of = today or datetime.now(ZoneInfo("Asia/Hong_Kong")).date()
    eligible = [item for item in candidates if item[0] <= as_of]
    effective, url = max(eligible or candidates, key=lambda item: item[0])
    return effective.isoformat(), url


def decode_csv(raw: bytes) -> str:
    for encoding in ("utf-8-sig", "big5", "cp950"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise RuntimeError("Unable to decode HKEX VCM CSV as UTF-8 or Big5")


def parse_vcm_csv(raw: bytes) -> list[dict]:
    text = decode_csv(raw)
    sample = text[:4096]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\\t")
    except csv.Error:
        dialect = csv.excel
    rows = list(csv.reader(io.StringIO(text), dialect))
    header_index = None
    code_index = None
    threshold_index = None
    for i, row in enumerate(rows[:12]):
        normalized = [re.sub(r"[^a-z]", "", cell.lower()) for cell in row]
        for j, cell in enumerate(normalized):
            if cell in {"stockcode", "securitycode", "code"}:
                code_index = j
            if "threshold" in cell:
                threshold_index = j
        if code_index is not None and threshold_index is not None:
            header_index = i
            break

    securities = {}
    for row in rows[(header_index + 1) if header_index is not None else 0:]:
        cells = [cell.strip() for cell in row]
        if not cells:
            continue
        if code_index is not None and code_index < len(cells):
            code = cells[code_index]
        else:
            code = next((cell for cell in cells if re.fullmatch(r"\\d{1,5}", cell)), "")
        code = re.sub(r"\\D", "", code)
        if not code or len(code) > 5:
            continue
        code = code.zfill(5)
        threshold_text = cells[threshold_index] if threshold_index is not None and threshold_index < len(cells) else " ".join(cells)
        threshold_match = re.search(r"(?:[±+\\-]\\s*)?(10|15|20)\\s*%", threshold_text)
        if not threshold_match:
            continue
        threshold = int(threshold_match.group(1))
        securities[code] = {
            "id": f"HKEX:{code}",
            "stockCode": code,
            "thresholdPct": threshold,
        }
    result = sorted(securities.values(), key=lambda item: item["stockCode"])
    if len(result) < MIN_ROWS:
        raise RuntimeError(f"Refusing undersized VCM list: parsed {len(result)} securities (minimum {MIN_ROWS})")
    return result


def main():
    page = fetch(PAGE_URL)
    effective_date, csv_url = discover_current_csv(page)
    records = parse_vcm_csv(fetch(csv_url))
    payload = {
        "schemaVersion": 1,
        "source": SOURCE_NAME,
        "sourceUrl": PAGE_URL,
        "csvUrl": csv_url,
        "effectiveDate": effective_date,
        "updatedAt": datetime.now(ZoneInfo("UTC")).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "count": len(records),
        "securities": records,
        "limitations": [
            "该名单只确认证券是否属于HKEX VCM适用范围及其触发阈值，不表示当前正在监控或处于冷静期。",
            "VCM实时监控状态仍须由逐证券、带源时间戳的实时数据提供；本名单不能替代实时状态。",
        ],
    }
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    temporary = OUTPUT.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\\n", encoding="utf-8")
    temporary.replace(OUTPUT)
    print(json.dumps({"effectiveDate": effective_date, "count": len(records), "csvUrl": csv_url}, ensure_ascii=False))


if __name__ == "__main__":
    main()
