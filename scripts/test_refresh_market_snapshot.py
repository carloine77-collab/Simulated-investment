import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from refresh_market_snapshot import GROUPS, build_quote, open_with_retries, source_datetime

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
        quote = build_quote("SSE", "600519", {"f43":"1500","f170":"1.0","f60":"1485"}, "2026-12-02T00:00:00.000Z")
        self.assertIsNone(quote)

    def test_quote_maps_fields_and_verifies_previous_close(self):
        quote = build_quote("SSE", "600519", {
            "f43":"1500","f170":"1.01","f60":"1485","f46":"1490",
            "f44":"1510","f45":"1480","f47":"12345","f48":"1234567",
            "f86":"20261202150000"
        }, "2026-12-02T07:00:00.000Z")
        self.assertEqual(quote["id"], "SSE:600519")
        self.assertEqual(quote["price"], 1500)
        self.assertTrue(quote["prevCloseVerified"])
        self.assertEqual(quote["marketDate"], "2026-12-02")

    def test_quote_collector_covers_beijing_and_nyse_american(self):
        self.assertEqual(GROUPS["BSE"]["secid_prefix"], "0")
        self.assertEqual(GROUPS["BSE"]["market"], "A股")
        self.assertEqual(GROUPS["BSE"]["currency"], "CNY")
        self.assertIn("/bj", GROUPS["BSE"]["page"].format(symbol="920025"))
        self.assertEqual(GROUPS["AMEX"]["secid_prefix"], "107")
        self.assertEqual(GROUPS["AMEX"]["market"], "美股")
        self.assertEqual(GROUPS["AMEX"]["currency"], "USD")

    def test_transient_http_errors_are_retried(self):
        response = type("Response", (), {"__enter__": lambda self: self, "__exit__": lambda *args: None})()
        transient = HTTPError("https://example.com", 502, "Bad Gateway", {}, None)
        with patch("refresh_market_snapshot.urlopen", side_effect=[transient, response]) as request:
            with patch("refresh_market_snapshot.time.sleep") as sleep:
                result = open_with_retries(object())
        self.assertIs(result, response)
        self.assertEqual(request.call_count, 2)
        sleep.assert_called_once_with(0.5)


    def test_builds_exchange_qualified_quotes_for_newly_supported_exchanges(self):
        cases = [
            ("BSE", "920025", "20261202150000", "2026-12-02T07:00:00.000Z", "BSE:920025", "A股", "CNY"),
            ("AMEX", "UTG", "20261202093000", "2026-12-02T14:30:00.000Z", "AMEX:UTG", "美股", "USD"),
        ]
        for group, symbol, source_time, retrieved_at, expected_id, market, currency in cases:
            quote = build_quote(group, symbol, {
                "f43":"100","f170":"1.01","f60":"99","f86":source_time
            }, retrieved_at)
            self.assertIsNotNone(quote)
            self.assertEqual(quote["id"], expected_id)
            self.assertEqual(quote["market"], market)
            self.assertEqual(quote["currency"], currency)


    def test_quote_host_fallbacks_are_configured(self):
        from refresh_market_snapshot import ENDPOINTS
        self.assertGreaterEqual(len(ENDPOINTS), 2)
        self.assertTrue(ENDPOINTS[0].startswith("https://push2.eastmoney.com/"))
        self.assertTrue(any("push2delay.eastmoney.com" in host for host in ENDPOINTS))

    def test_eastmoney_uses_the_public_web_quote_token(self):
        from refresh_market_snapshot import EASTMONEY_UT
        self.assertEqual(EASTMONEY_UT, "fa5fd1943c7b386f172d6893dbf1b0c")

    def test_fetch_one_returns_the_endpoint_that_actually_responded(self):
        from refresh_market_snapshot import fetch_one
        response = type("Response", (), {
            "__enter__": lambda self: self,
            "__exit__": lambda *args: None,
            "read": lambda self: b'{"rc":0,"data":{"f57":"600519","f43":"150000","f60":"149000"}}'
        })()
        endpoint = "https://mirror.example/api/qt/stock/get"
        with patch("refresh_market_snapshot.urlopen", return_value=response):
            group, symbol, row, error, selected = fetch_one("SSE", "600519", endpoint)
        self.assertEqual((group, symbol), ("SSE", "600519"))
        self.assertIsNone(error)
        self.assertEqual(row["f57"], "600519")
        self.assertEqual(selected, endpoint)


if __name__ == "__main__":
    unittest.main()
