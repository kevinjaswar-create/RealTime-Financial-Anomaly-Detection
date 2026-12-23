"""
Concept drift monitoring (ADWIN + PSI), conservative trusted transaction buffer,
replay memory, and drift-gated selective adaptation controller.

Uses River's ADWIN when installed, and falls back to an exact Hoeffding-bound
pure-Python ADWIN implementation so unit tests execute cleanly in minimal environments.
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from typing import Deque, Dict, List, Optional, Tuple
import math


class AdwinMonitor:
    """
    Adaptive Windowing (Bifet & Gavalda, 2007) over streaming reconstruction error.
    Applies outlier winsorization and a minimum sub-window length so an isolated
    anomalous transaction is never misclassified as concept drift.
    """

    def __init__(self, delta: float = 0.004, min_window: int = 20, max_window: int = 360) -> None:
        self.delta = delta
        self.min_window = min_window
        self.max_window = max_window
        self._window: List[float] = []
        self._use_river = False
        self._river_adwin = None
        try:
            from river import drift as river_drift  # type: ignore

            self._river_adwin = river_drift.ADWIN(delta=delta)
            self._use_river = True
        except Exception:
            self._use_river = False

    def reset(self) -> None:
        self._window.clear()
        if self._use_river:
            from river import drift as river_drift  # type: ignore

            self._river_adwin = river_drift.ADWIN(delta=self.delta)

    def update(self, error_value: float) -> Tuple[bool, float, float]:
        """Returns (drifted, statistic_diff, bound_threshold)."""
        cur_mean = sum(self._window) / len(self._window) if self._window else error_value
        bounded = min(error_value, max(cur_mean * 4.5, 4.0)) if len(self._window) >= 20 else error_value

        self._window.append(float(bounded))
        if len(self._window) > self.max_window:
            self._window.pop(0)

        if self._use_river and self._river_adwin is not None:
            self._river_adwin.update(float(bounded))
            if self._river_adwin.drift_detected and len(self._window) >= self.min_window * 2:
                self._window = self._window[-self.min_window :]
                return True, float(self._river_adwin.estimation), self.delta
            return False, 0.0, self.delta

        n = len(self._window)
        if n < self.min_window * 2:
            return False, 0.0, 0.0

        total_sum = sum(self._window)
        mean_all = total_sum / n
        variance = max(1e-6, sum((v - mean_all) ** 2 for v in self._window) / n)

        left_sum = 0.0
        best_diff = 0.0
        best_eps = 0.0
        best_cut = -1

        for i in range(n - self.min_window):
            left_sum += self._window[i]
            n0 = i + 1
            if n0 < self.min_window:
                continue
            n1 = n - n0
            u0 = left_sum / n0
            u1 = (total_sum - left_sum) / n1
            diff = abs(u0 - u1)

            m = 1.0 / (1.0 / n0 + 1.0 / n1)
            d_prime = self.delta / math.log(max(2.0, float(n)))
            eps_cut = math.sqrt((2.0 / m) * variance * math.log(2.0 / d_prime)) + (
                2.0 / (3.0 * m)
            ) * math.log(2.0 / d_prime)

            if diff > eps_cut and (diff - eps_cut) > (best_diff - best_eps):
                best_diff = diff
                best_eps = eps_cut
                best_cut = n0

        if best_cut != -1:
            self._window = self._window[best_cut:]
            return True, best_diff, best_eps
        return False, best_diff, best_eps


def _quantile_edges(sorted_vals: List[float], n_bins: int) -> List[float]:
    n = len(sorted_vals)
    edges: List[float] = []
    for b in range(1, n_bins):
        idx = min(n - 1, int((b / n_bins) * n))
        edges.append(sorted_vals[idx])
    return edges


def _bin_proportions(values: List[float], edges: List[float], n_bins: int, eps: float = 1e-6) -> List[float]:
    counts = [0] * n_bins
    for v in values:
        bucket = len(edges)
        for i, e in enumerate(edges):
            if v <= e:
                bucket = i
                break
        counts[bucket] += 1
    total = max(1, len(values))
    return [max(eps, c / total) for c in counts]


class PsiMonitor:
    """
    Population Stability Index monitor using reference quantile bins + Laplace smoothing.
      < 0.10 : Stable
      0.10 - 0.20 : Moderate / gradual shift
      >= 0.20 : Significant concept drift
    """

    def __init__(
        self,
        feature_names: List[str],
        baseline_rows: List[List[float]],
        n_bins: int = 8,
        moderate_threshold: float = 0.10,
        high_threshold: float = 0.20,
    ) -> None:
        self.feature_names = list(feature_names)
        self.n_bins = n_bins
        self.moderate_threshold = moderate_threshold
        self.high_threshold = high_threshold
        self._edges: List[List[float]] = []
        self._base_props: List[List[float]] = []
        self.fit_baseline(baseline_rows)

    def fit_baseline(self, baseline_rows: List[List[float]]) -> None:
        self._edges = []
        self._base_props = []
        dim = len(self.feature_names)
        for d in range(dim):
            col = sorted(float(row[d]) for row in baseline_rows)
            edges = _quantile_edges(col, self.n_bins)
            self._edges.append(edges)
            self._base_props.append(_bin_proportions(col, edges, self.n_bins))

    def evaluate(self, current_rows: List[List[float]]) -> List[Dict[str, object]]:
        if len(current_rows) < 25:
            return []
        reports: List[Dict[str, object]] = []
        for d, name in enumerate(self.feature_names):
            # Skip binary one-hot indicators & constant columns whose degenerate edges inflate PSI
            if name.startswith("type_") or len(set(self._edges[d])) < 3:
                continue
            cur_col = [float(row[d]) for row in current_rows]
            cur_props = _bin_proportions(cur_col, self._edges[d], self.n_bins)
            base_props = self._base_props[d]
            psi = max(0.0, sum((q - p) * math.log(q / p) for p, q in zip(base_props, cur_props)))
            status = (
                "Significant Shift"
                if psi >= self.high_threshold
                else "Moderate Shift"
                if psi >= self.moderate_threshold
                else "Stable"
            )
            reports.append({"feature": name, "psi": round(psi, 4), "status": status})
        reports.sort(key=lambda r: float(r["psi"]), reverse=True)
        return reports


@dataclass
class BufferedSample:
    tx_id: str
    vector: List[float]
    recon_error: float
    analyst_confirmed: bool = False


class TrustedTransactionBuffer:
    """
    Conservative sample-selection buffer protecting adaptation from suspicious-data
    contamination. Without ground-truth labels, accepts only transactions strictly
    below `margin * threshold` (default 0.65x).

    Known limitation: stealthy/gradual anomalies whose reconstruction error stays
    below the margin may still enter the buffer unless analyst review is available.
    """

    def __init__(self, max_size: int = 240, margin: float = 0.65) -> None:
        self.max_size = max_size
        self.margin = margin
        self._items: Deque[BufferedSample] = deque()

    def consider(
        self,
        tx_id: str,
        vector: List[float],
        recon_error: float,
        threshold: float,
        analyst_confirmed: bool = False,
    ) -> bool:
        if not analyst_confirmed and recon_error > threshold * self.margin:
            return False
        self._items.append(
            BufferedSample(
                tx_id=tx_id,
                vector=list(vector),
                recon_error=float(recon_error),
                analyst_confirmed=analyst_confirmed,
            )
        )
        while len(self._items) > self.max_size:
            # Prefer evicting unconfirmed samples before analyst-locked rows
            idx = next((i for i, x in enumerate(self._items) if not x.analyst_confirmed), 0)
            del self._items[idx]
        return True

    def __len__(self) -> int:
        return len(self._items)

    def vectors(self, limit: Optional[int] = None) -> List[List[float]]:
        items = list(self._items)
        if limit is not None:
            items = items[-limit:]
        return [x.vector for x in items]


class ReplayMemory:
    """
    Fixed-capacity historical reservoir preventing catastrophic forgetting during
    selective post-drift fine-tuning.
    """

    def __init__(self, max_size: int = 200) -> None:
        self.max_size = max_size
        self._rows: Deque[List[float]] = deque(maxlen=max_size)

    def seed(self, baseline_rows: List[List[float]]) -> None:
        for row in baseline_rows[-self.max_size :]:
            self._rows.append(list(row))

    def __len__(self) -> int:
        return len(self._rows)

    def vectors(self, limit: Optional[int] = None) -> List[List[float]]:
        items = list(self._rows)
        if limit is not None:
            items = items[-limit:]
        return items


def should_promote_candidate(
    before_replay_loss: float,
    after_replay_loss: float,
    before_adapt_loss: float,
    after_adapt_loss: float,
    max_replay_degradation: float = 1.45,
) -> Tuple[bool, str]:
    """
    Validation gate before deploying an adapted checkpoint.
    Rejects candidate updates that degrade historical replay retention beyond
    `max_replay_degradation` or fail to fit the post-drift trusted holdout.
    """
    no_forgetting = after_replay_loss <= before_replay_loss * max_replay_degradation
    improved_adapt = after_adapt_loss <= before_adapt_loss * 1.05
    if no_forgetting and improved_adapt:
        return (
            True,
            f"Promoted: replay loss {before_replay_loss:.4f} -> {after_replay_loss:.4f} within {max_replay_degradation}x guard.",
        )
    return (
        False,
        f"Rejected: replay loss {before_replay_loss:.4f} -> {after_replay_loss:.4f} or adapt loss {before_adapt_loss:.4f} -> {after_adapt_loss:.4f} failed validation.",
    )
