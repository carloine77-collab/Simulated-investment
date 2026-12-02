import unittest

from scripts.refresh_ashare_ipo import (
    build_overlay,
    collect_all_rows,
    parse_listing_date,
)


class AShareIpoRefreshTests(unittest.TestCase):
    def test_listing_date_parser_accepts_compact_and_iso_dates(self):
        self.assertEqual(parse_listing_date("19910403"), "1991-04-03")
        self.assertEqual(parse_listing_date("2026-12-02"), "2026-12-02")
        self.assertEqual(parse_listing_date("2026-12-02 00:00:00"), "2026-12-02")
        self.assertIsNone(parse_listing_date("0"))
        self.assertIsNone(parse_listing_date("20260230"))

    def test_collect_all_rows_fetches_every_page_and_rejects_short_universe(self):
        calls = []
        def fetcher(page, size):
            calls.append((page, size))
            if page == 1:
                return 4501, [{"f12": str(i)} for i in range(size)]
            return 4501, [{"f12": str(i)} for i in range(size * (page - 1), min(4501, size * page))]
        rows = collect_all_rows(fetcher, page_size=500)
        self.assertEqual(len(rows), 4501)
        self.assertEqual(calls[0], (1, 500))
        self.assertEqual(len(calls), 10)

        with self.assertRaises(RuntimeError):
            collect_all_rows(lambda page, size: (100, []), page_size=500)

    def test_overlay_matches_by_exchange_qualified_security_id_and_preserves_official_source(self):
        master = {
            "000001": [{
                "id": "SZSE:000001", "symbol": "000001", "name": "平安银行",
                "market": "A股", "securityType": "EQUITY",
            }],
            "600000": [{
                "id": "SSE:600000", "symbol": "600000", "name": "浦发银行",
                "market": "A股", "securityType": "EQUITY",
            }],
        }
        previous = {
            "securities": [{
                "id": "SSE:600000", "symbol": "600000", "name": "浦发银行",
                "market": "A股", "listingDate": "1999-11-10",
                "ipoRuleVerified": True, "ipoSource": "上海证券交易所上市公告",
            }]
        }
        rows = [
            {"f12": "000001", "f13": 0, "f14": "平安银行", "f26": 19910403},
            {"f12": "600000", "f13": 1, "f14": "浦发银行", "f26": 19991110},
        ]
        result = build_overlay(rows, master, previous, "2026-12-03T00:00:00Z", minimum_matched=2)
        by_id = {item["id"]: item for item in result["securities"]}
        self.assertEqual(by_id["SZSE:000001"]["listingDate"], "1991-04-03")
        self.assertEqual(by_id["SZSE:000001"]["ipoSourceType"], "secondary-public-market-data")
        self.assertEqual(by_id["SSE:600000"]["ipoSource"], "上海证券交易所上市公告")
        self.assertEqual(by_id["SSE:600000"]["ipoSourceType"], "exchange-primary")
        self.assertEqual(result["coverage"]["matchedAshareEquities"], 2)

    def test_overlay_fails_on_conflict_with_official_listing_date(self):
        master = {"600000": [{
            "id": "SSE:600000", "symbol": "600000", "name": "浦发银行",
            "market": "A股", "securityType": "EQUITY",
        }]}
        previous = {"securities": [{
            "id": "SSE:600000", "listingDate": "1999-11-10",
            "ipoSource": "上海证券交易所上市公告",
        }]}
        rows = [{"f12": "600000", "f26": 19991111}]
        with self.assertRaises(RuntimeError):
            build_overlay(rows, master, previous, "2026-12-03T00:00:00Z", minimum_matched=1)


if __name__ == "__main__":
    unittest.main()
