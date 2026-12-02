import unittest

from scripts.refresh_hk_board_lots import build_overrides, normalize_code, parse_board_lots, parse_lot


class HKBoardLotRefreshTests(unittest.TestCase):
    def test_normalizes_hong_kong_codes_and_lot_sizes(self):
        self.assertEqual(normalize_code(1), "00001")
        self.assertEqual(normalize_code("00700"), "00700")
        self.assertEqual(parse_lot("1,000"), 1000)
        self.assertEqual(parse_lot(200), 200)
        self.assertIsNone(parse_lot("N/A"))
        self.assertIsNone(parse_lot(0))

    def test_parses_workbook_header_and_board_lot_column(self):
        rows = [
            ["List of Securities", None, None, None],
            ["As at 02/12/2026", None, None, None],
            ["Stock Code", "Stock Name", "Board Lot", "Spread Table"],
            [1, "CKH HOLDINGS", 500, "01"],
            [700, "TENCENT", 100, "01"],
            [9988, "BABA", "100", "01"],
            [3690, "MEITUAN", "N/A", "01"],
        ]
        lots = parse_board_lots(rows)
        self.assertEqual(lots, {"00001": 500, "00700": 100, "09988": 100})

    def test_rejects_conflicting_duplicate_lots(self):
        rows = [
            ["Stock Code", "Stock Name", "Board Lot"],
            [700, "TENCENT", 100],
            ["00700", "TENCENT", 200],
        ]
        with self.assertRaises(RuntimeError):
            parse_board_lots(rows)

    def test_builds_verified_overrides_and_preserves_manual_entries(self):
        master = [
            {"id": "HKEX:00001", "symbol": "00001", "market": "港股"},
            {"id": "HKEX:00700", "symbol": "00700", "market": "港股"},
            {"id": "HKEX:09988", "symbol": "09988", "market": "港股"},
        ]
        previous = {"overrides": {
            "HKEX:09988": {"lot": 100, "lotVerified": True, "lotSource": "manual"},
            "HKEX:03690": {"lot": 100, "lotVerified": True, "lotSource": "manual"},
        }}
        rows = [
            ["Stock Code", "Stock Name", "Board Lot"],
            [1, "CKH HOLDINGS", 500],
            [700, "TENCENT", 100],
            [9988, "BABA", 100],
        ]
        result = build_overrides(rows, master, previous, "2026-12-03T00:00:00Z", minimum_matched=3, minimum_coverage=1.0)
        self.assertEqual(result["coverage"]["matchedSecurities"], 3)
        self.assertEqual(result["overrides"]["HKEX:00001"]["lot"], 500)
        self.assertEqual(result["overrides"]["HKEX:00700"]["lotVerified"], True)
        self.assertEqual(result["overrides"]["HKEX:03690"]["lotSource"], "manual")


if __name__ == "__main__":
    unittest.main()
