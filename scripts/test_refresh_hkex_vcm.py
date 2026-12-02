import unittest
from datetime import date
from scripts.refresh_hkex_vcm import discover_current_csv, parse_vcm_csv


class VcmRefreshTests(unittest.TestCase):
    def test_discovery_uses_latest_effective_list_not_future_list(self):
        html = b"""<table>
        <tr><td>07/12/2026</td><td><a href='/vcm_future.csv'>Download CSV</a></td></tr>
        <tr><td>01/12/2026</td><td><a href='/vcm_current.csv'>Download CSV</a></td></tr>
        </table>"""
        effective, url = discover_current_csv(html, date(2026, 12, 3))
        self.assertEqual(effective, "2026-12-01")
        self.assertEqual(url, "https://www.hkex.com.hk/vcm_current.csv")

    def test_csv_parser_preserves_zero_padded_codes_and_thresholds(self):
        lines = ["Stock Code,Chinese Short Name,English Short Name,Triggering Threshold"]
        for code in range(1, 61):
            lines.append(f"{code},Name,Issuer,±{10 if code % 3 == 0 else 15 if code % 3 == 1 else 20}%")
        rows = parse_vcm_csv("\\n".join(lines).encode("utf-8"))
        self.assertEqual(len(rows), 60)
        self.assertEqual(rows[0]["stockCode"], "00001")
        self.assertEqual(rows[0]["id"], "HKEX:00001")
        self.assertEqual(rows[0]["thresholdPct"], 15)

    def test_csv_parser_rejects_incomplete_list(self):
        raw = b"Stock Code,Triggering Threshold\\n00001,+10%\\n00002,+15%"
        with self.assertRaises(RuntimeError):
            parse_vcm_csv(raw)


if __name__ == "__main__":
    unittest.main()
