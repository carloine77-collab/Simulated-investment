import unittest
from datetime import timezone
from refresh_market_snapshot import build_quote, source_datetime

class ScraperTests(unittest.TestCase):
    def test_parse_market_local_timestamp(self):
        value = source_datetime("20261202153000", "Asia/Shanghai")
        self.assertEqual(value.strftime("%Y-%m-%d %H:%M:%S"), "2026-12-02 15:30:00")
        self.assertIsNotNone(value.tzinfo)

    def test_parse_epoch_milliseconds(self):
        value = source_datetime("1796200000000", "America/New_York")
        self.assertIsNotNone(value)
        self.assertIsNotNone(value.tzinfo)

    def test_quote_requires_source_timestamp(self):
        quote = build_quote("SSE", "600519", {"f2":"1500","f3":"1.0","f18":"1485"}, "2026-12-02T00:00:00.000Z")
        self.assertIsNone(quote)

    def test_quote_maps_fields_and_verifies_previous_close(self):
        quote = build_quote("SSE", "600519", {
            "f2":"1500","f3":"1.01","f18":"1485","f17":"1490",
            "f15":"1510","f16":"1480","f5":"12345","f6":"1234567",
            "f86":"20261202150000"
        }, "2026-12-02T07:00:00.000Z")
        self.assertEqual(quote["id"], "SSE:600519")
        self.assertEqual(quote["price"], 1500)
        self.assertTrue(quote["prevCloseVerified"])
        self.assertEqual(quote["marketDate"], "2026-12-02")

if __name__ == "__main__":
    unittest.main()
