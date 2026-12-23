"""
Reproducible PyTorch experiment runner comparing:
  1. Isolation Forest
  2. Standard Autoencoder
  3. Static Masked Autoencoder
  4. Masked Autoencoder + Drift Monitoring (ADWIN + PSI)
  5. Complete Adaptive SSL Framework (Trusted Buffer + Replay Memory + Validation Gate)

Usage:
  # Real PaySim CSV (downloaded from Kaggle)
  python ml_pytorch/run_experiments.py --csv data/PS_20174392719_1491204439457_log.csv --max-rows 20000

  # Real ULB Credit Card Fraud CSV
  python ml_pytorch/run_experiments.py --csv data/creditcard.csv --timestamp-col Time --amount-col Amount --label-col Class
"""
from __future__ import annotations

import argparse
import copy
import time
import numpy as np
from sklearn.ensemble import IsolationForest
from sklearn.metrics import average_precision_score, f1_score, precision_score, recall_score

from drift_and_adaptation import (
    AdwinMonitor,
    PsiMonitor,
    ReplayMemory,
    TrustedTransactionBuffer,
    should_promote_candidate,
)
from preprocessing import prepare_chronological_splits
from ssl_model import (
    anomaly_score_from_error,
    calibrate_threshold,
    save_checkpoint,
    score_transactions,
    train_masked_autoencoder,
)


def evaluate_binary(name: str, y_true: np.ndarray, scores: np.ndarray, preds: np.ndarray, latency_ms: float) -> dict:
    tn = int(((y_true == 0) & (preds == 0)).sum())
    fp = int(((y_true == 0) & (preds == 1)).sum())
    fpr = fp / max(1, fp + tn)
    return {
        "model": name,
        "precision": round(float(precision_score(y_true, preds, zero_division=0)), 4),
        "recall": round(float(recall_score(y_true, preds, zero_division=0)), 4),
        "f1": round(float(f1_score(y_true, preds, zero_division=0)), 4),
        "pr_auc": round(float(average_precision_score(y_true, scores)), 4),
        "fpr": round(float(fpr), 4),
        "latency_ms": round(latency_ms, 3),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="SentinelSSL PyTorch Experiment Runner")
    parser.add_argument("--csv", required=True, help="Path to real transaction CSV (PaySim, ULB, IEEE-CIS, custom)")
    parser.add_argument("--timestamp-col", default="step")
    parser.add_argument("--amount-col", default="amount")
    parser.add_argument("--type-col", default="type")
    parser.add_argument("--label-col", default="isFraud")
    parser.add_argument("--max-rows", type=int, default=15000)
    parser.add_argument("--epochs", type=int, default=25)
    parser.add_argument("--mask-ratio", type=float, default=0.25)
    parser.add_argument("--save-model", default="sentinel_ssl_mae.pt")
    args = parser.parse_args()

    X_train, X_val, X_test, _y_tr, _y_va, y_test, _steps, cfg = prepare_chronological_splits(
        csv_path=args.csv,
        timestamp_col=args.timestamp_col,
        amount_col=args.amount_col,
        type_col=args.type_col,
        label_col=args.label_col,
        max_rows=args.max_rows,
    )

    if y_test is None:
        raise ValueError(f"Label column '{args.label_col}' is required strictly for offline test evaluation.")

    print(f"Loaded {cfg.split_counts} | features={len(cfg.feature_names)} | fit_only_on_train={cfg.fit_only_on_train}")
    results = []

    # 1. Isolation Forest baseline (unlabelled fit)
    iso = IsolationForest(n_estimators=100, random_state=42)
    iso.fit(X_train)
    iso_val_scores = -iso.score_samples(X_val)
    iso_thr = float(np.quantile(iso_val_scores, 0.95))
    t0 = time.perf_counter()
    iso_test_scores = -iso.score_samples(X_test)
    iso_ms = ((time.perf_counter() - t0) * 1000) / len(X_test)
    results.append(evaluate_binary("Isolation Forest", y_test, iso_test_scores, (iso_test_scores > iso_thr).astype(int), iso_ms))

    # 2. Standard Autoencoder baseline (unmasked, unlabelled fit)
    std_ae, std_summary = train_masked_autoencoder(X_train, X_val, mask_ratio=0.0, epochs=args.epochs)
    t0 = time.perf_counter()
    std_errs, _ = score_transactions(std_ae, X_test, masked=False)
    std_ms = ((time.perf_counter() - t0) * 1000) / len(X_test)
    results.append(evaluate_binary("Standard Autoencoder", y_test, std_errs, (std_errs > std_summary.threshold).astype(int), std_ms))

    # 3. Static Masked Autoencoder (unlabelled SSL fit)
    mae, mae_summary = train_masked_autoencoder(X_train, X_val, mask_ratio=args.mask_ratio, epochs=args.epochs)
    save_checkpoint(args.save_model, mae, mae_summary.threshold, args.mask_ratio, cfg.feature_names)
    t0 = time.perf_counter()
    mae_errs, _ = score_transactions(mae, X_test, masked=True)
    mae_ms = ((time.perf_counter() - t0) * 1000) / len(X_test)
    results.append(evaluate_binary("Static Masked AE", y_test, mae_errs, (mae_errs > mae_summary.threshold).astype(int), mae_ms))

    # 4. Complete Adaptive SSL Framework (MAE + ADWIN/PSI + Trusted Buffer + Replay Memory)
    adaptive_model = copy.deepcopy(mae)
    cur_thr = mae_summary.threshold
    adwin = AdwinMonitor(delta=0.004, min_window=20)
    psi_mon = PsiMonitor(cfg.feature_names, X_train.tolist())
    trusted = TrustedTransactionBuffer(max_size=240, margin=0.65)
    replay = ReplayMemory(max_size=200)
    replay.seed(X_train.tolist())

    psi_window = []
    adapt_scores = np.zeros(len(X_test), dtype=np.float32)
    adapt_preds = np.zeros(len(X_test), dtype=np.int64)
    drifts, adapts, cooldown = 0, 0, 0

    t0 = time.perf_counter()
    for i in range(len(X_test)):
        x_row = X_test[i : i + 1]
        err_arr, _ = score_transactions(adaptive_model, x_row, masked=True)
        err = float(err_arr[0])
        adapt_scores[i] = float(anomaly_score_from_error(np.array([err]), cur_thr)[0])
        adapt_preds[i] = 1 if err > cur_thr else 0

        # Never inspect y_test inside trusted buffer or adaptation!
        trusted.consider(f"TX-{i}", X_test[i].tolist(), err, cur_thr)
        psi_window.append(X_test[i].tolist())
        if len(psi_window) > 120:
            psi_window.pop(0)

        if cooldown > 0:
            cooldown -= 1
        d_hit, _, _ = adwin.update(err)
        p_hit = False
        if not d_hit and cooldown == 0 and len(psi_window) >= 40 and i % 25 == 0:
            p_hit = any(float(r["psi"]) >= 0.22 for r in psi_mon.evaluate(psi_window))

        if (d_hit or p_hit) and cooldown == 0 and len(trusted) >= 25:
            drifts += 1
            t_vecs = np.asarray(trusted.vectors(100), dtype=np.float32)
            r_vecs = np.asarray(replay.vectors(80), dtype=np.float32)
            mix = np.vstack([t_vecs, r_vecs])
            before_r = float(np.mean(score_transactions(adaptive_model, r_vecs, masked=True)[0]))
            before_a = float(np.mean(score_transactions(adaptive_model, t_vecs, masked=True)[0]))

            cand = copy.deepcopy(adaptive_model)
            cand, _ = train_masked_autoencoder(
                mix, t_vecs, mask_ratio=args.mask_ratio, epochs=6, lr=5e-4, base_model=cand
            )
            after_r = float(np.mean(score_transactions(cand, r_vecs, masked=True)[0]))
            after_a = float(np.mean(score_transactions(cand, t_vecs, masked=True)[0]))
            ok, _reason = should_promote_candidate(before_r, after_r, before_a, after_a)
            if ok:
                adaptive_model = cand
                new_errs, _ = score_transactions(adaptive_model, mix, masked=True)
                cur_thr, _ = calibrate_threshold(new_errs, "quantile_95")
                psi_mon.fit_baseline(mix.tolist())
                adwin.reset()
                adapts += 1
            cooldown = 40

    adapt_ms = ((time.perf_counter() - t0) * 1000) / len(X_test)
    results.append(evaluate_binary("Adaptive SSL Framework", y_test, adapt_scores, adapt_preds, adapt_ms))

    print("\n=== Experiment Results (Actual Run) ===")
    for r in results:
        print(r)
    print(f"Adaptive drift events: {drifts} | promoted adaptations: {adapts}")


if __name__ == "__main__":
    main()
