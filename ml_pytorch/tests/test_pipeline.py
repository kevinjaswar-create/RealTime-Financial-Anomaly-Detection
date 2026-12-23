import unittest
import sys
import os

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from drift_and_adaptation import (
    AdwinMonitor,
    PsiMonitor,
    ReplayMemory,
    TrustedTransactionBuffer,
    should_promote_candidate,
)


class TestDriftAndAdaptation(unittest.TestCase):
    def test_adwin_ignores_single_outlier(self):
        adwin = AdwinMonitor(delta=0.004, min_window=20, max_window=300)
        drifted = False
        for i in range(65):
            val = 30.0 if i == 38 else 0.25 + (i % 3) * 0.01
            hit, _, _ = adwin.update(val)
            if hit:
                drifted = True
        self.assertFalse(drifted, "A single extreme anomaly must never trigger concept drift.")

    def test_adwin_detects_sustained_shift(self):
        adwin = AdwinMonitor(delta=0.004, min_window=20, max_window=300)
        for i in range(55):
            adwin.update(0.25 + (i % 3) * 0.01)
        detected = False
        for i in range(80):
            hit, _, _ = adwin.update(1.90 + (i % 3) * 0.02)
            if hit:
                detected = True
                break
        self.assertTrue(detected, "ADWIN must detect a sustained shift in reconstruction error.")

    def test_psi_stable_vs_shifted(self):
        baseline = [[i / 100.0] for i in range(100)]
        stable = [[i / 60.0] for i in range(60)]
        shifted = [[0.85 + i / 100.0] for i in range(60)]
        mon = PsiMonitor(["amount"], baseline)
        self.assertLess(float(mon.evaluate(stable)[0]["psi"]), 0.10)
        self.assertGreaterEqual(float(mon.evaluate(shifted)[0]["psi"]), 0.20)

    def test_trusted_buffer_rejects_suspicious_samples(self):
        buf = TrustedTransactionBuffer(max_size=10, margin=0.65)
        self.assertFalse(buf.consider("HIGH-ERR", [1.0, 2.0], recon_error=0.90, threshold=1.0))
        self.assertTrue(buf.consider("LOW-ERR", [0.1, 0.2], recon_error=0.40, threshold=1.0))
        self.assertTrue(buf.consider("ANALYST-OK", [0.9, 0.8], recon_error=0.95, threshold=1.0, analyst_confirmed=True))
        self.assertEqual(len(buf), 2)

    def test_replay_validation_gate_blocks_catastrophic_forgetting(self):
        ok, _ = should_promote_candidate(0.20, 0.55, 0.45, 0.20, max_replay_degradation=1.45)
        self.assertFalse(ok)
        ok2, _ = should_promote_candidate(0.20, 0.24, 0.45, 0.22, max_replay_degradation=1.45)
        self.assertTrue(ok2)

    def test_replay_memory_bounds(self):
        mem = ReplayMemory(max_size=5)
        mem.seed([[float(i)] for i in range(12)])
        self.assertEqual(len(mem), 5)
        self.assertEqual(mem.vectors()[0], [7.0])


if __name__ == "__main__":
    unittest.main()
