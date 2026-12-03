import unittest
from unittest.mock import patch

from scripts.refresh_market_snapshot import EASTMONEY_DISABLED_GROUPS, EASTMONEY_SINGLE_HOST_GROUPS, build_quote, classify_failure_types, fetch_jobs, has_complete_provenance, should_write_snapshot


class MarketSnapshotCollectorTests(unittest.TestCase):
    def test_bse_and_amex_remain_disabled_without_independent_sources(self):
        self.assertEqual(EASTMONEY_DISABLED_GROUPS, {"BSE", "AMEX"})
        self.assertEqual(EASTMONEY_SINGLE_HOST_GROUPS, {"BSE", "AMEX"})


    def test_failed_collection_does_not_reach_snapshot_write_threshold(self):
        self.assertFalse(should_write_snapshot([]))
        self.assertFalse(should_write_snapshot([{}] * 19))
        self.assertTrue(should_write_snapshot([{}] * 20))

    def test_incomplete_legacy_quote_provenance_is_not_eligible_for_active_snapshot(self):
        quote = {
            "market": "A股", "currency": "CNY", "source": "legacy provider",
            "marketDate": "2026-12-02", "retrievedAt": "2026-12-02T08:00:02Z"
        }
        self.assertFalse(has_complete_provenance(quote))
        quote["sourceTimestamp"] = "2026-12-02T08:00:00Z"
        self.assertTrue(has_complete_provenance(quote))
        quote["sourceTimestamp"] = "2026-12-02T08:00:10Z"
        self.assertFalse(has_complete_provenance(quote))

    def test_failure_classifier_separates_provider_and_symbol_errors(self):
        self.assertEqual(classify_failure_types("HTTPError: HTTP Error 502: Bad Gateway"), ["http_502"])
        self.assertEqual(classify_failure_types("RemoteDisconnected: Remote end closed connection without response"), ["remote_disconnected"])
        self.assertEqual(classify_failure_types("symbol mismatch AAPL"), ["symbol_mismatch"])
        self.assertEqual(classify_failure_types("empty quote response"), ["empty_response"])
        self.assertEqual(
            set(classify_failure_types("HTTP Error 502; RemoteDisconnected: remote end closed")),
            {"http_502", "remote_disconnected"}
        )

    def test_fetch_jobs_accepts_endpoint_qualified_job_tuples(self):
        jobs = [("HKEX", "00700", "https://push2.eastmoney.com/api/qt/stock/get")]
        row = {"f57": "00700", "f43": "300"}
        with patch("scripts.refresh_market_snapshot.fetch_one",
                   return_value=("HKEX", "00700", row, None, jobs[0][2])):
            results, errors = fetch_jobs(jobs, max_workers=1)
        self.assertEqual(results, [("HKEX", "00700", row)])
        self.assertEqual(errors, [])


    def test_quote_preserves_exchange_source_timestamp_as_utc(self):
        quote = build_quote("NYSE", "XYZ", {
            "f57": "XYZ", "f43": "100.00", "f60": "99.00",
            "f170": "1.01", "f86": "20261202100000"
        }, "2026-12-02T15:00:02.000Z")
        self.assertIsNotNone(quote)
        self.assertEqual(quote["sourceTimestamp"], "2026-12-02T15:00:00.000Z")
        self.assertEqual(quote["retrievedAt"], "2026-12-02T15:00:02.000Z")

    def test_fetch_jobs_records_provider_failure_without_unpacking_error(self):
        jobs = [("AMEX", "CLM", "https://push2.eastmoney.com/api/qt/stock/get")]
        with patch("scripts.refresh_market_snapshot.fetch_one",
                   return_value=("AMEX", "CLM", None, "HTTP 502", None)):
            results, errors = fetch_jobs(jobs, max_workers=1)
        self.assertEqual(results, [])
        self.assertEqual(errors, ["AMEX:CLM: HTTP 502"])

    def test_fetch_jobs_records_unexpected_worker_exception(self):
        jobs = [("BSE", "920002", "https://push2.eastmoney.com/api/qt/stock/get")]
        with patch("scripts.refresh_market_snapshot.fetch_one", side_effect=RuntimeError("worker failed")):
            results, errors = fetch_jobs(jobs, max_workers=1)
        self.assertEqual(results, [])
        self.assertEqual(errors, ["BSE:920002: RuntimeError: worker failed"])


if __name__ == "__main__":
    unittest.main()
