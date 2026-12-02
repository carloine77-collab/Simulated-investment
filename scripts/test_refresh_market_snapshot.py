import unittest
from unittest.mock import patch

from scripts.refresh_market_snapshot import fetch_jobs


class MarketSnapshotCollectorTests(unittest.TestCase):
    def test_fetch_jobs_accepts_endpoint_qualified_job_tuples(self):
        jobs = [("HKEX", "00700", "https://push2.eastmoney.com/api/qt/stock/get")]
        row = {"f57": "00700", "f43": "300"}
        with patch("scripts.refresh_market_snapshot.fetch_one",
                   return_value=("HKEX", "00700", row, None, jobs[0][2])):
            results, errors = fetch_jobs(jobs, max_workers=1)
        self.assertEqual(results, [("HKEX", "00700", row)])
        self.assertEqual(errors, [])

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
