import unittest

from signal_engine import _ema, _rsi, analyse_market


class SignalEngineTests(unittest.TestCase):
    def test_ema_uses_seed_average_and_smoothing(self):
        self.assertAlmostEqual(_ema([1, 2, 3, 4, 5], 3), 4.0)

    def test_rsi_returns_100_when_all_changes_are_gains(self):
        self.assertEqual(_rsi([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]), 100.0)

    def test_insufficient_history_returns_wait(self):
        result = analyse_market([], [])
        self.assertEqual(result["signal"], "WAIT")
        self.assertFalse(result.get("execution_enabled", False))

    def test_analysis_never_enables_execution(self):
        # Flat completed candles cannot create a BUY or SELL setup.
        candles = [
            {"open": 100.0, "high": 101.0, "low": 99.0, "close": 100.0}
            for _ in range(65)
        ]
        result = analyse_market(candles, candles)
        self.assertEqual(result["signal"], "WAIT")
        self.assertFalse(result["execution_enabled"])


if __name__ == "__main__":
    unittest.main()
