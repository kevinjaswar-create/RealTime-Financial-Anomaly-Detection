"""
Leakage-free financial transaction preprocessing pipeline for PaySim, ULB,
IEEE-CIS, and custom CSV transaction datasets.

Strict invariants:
1. Records are sorted chronologically by timestamp/step BEFORE splitting.
2. Imputers, scalers, and categorical vocabularies are FIT ON TRAIN ONLY.
3. Fraud labels (e.g., isFraud / Class) are separated strictly for offline evaluation
   and are never passed to self-supervised model training.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple
import json
import math
import numpy as np
import pandas as pd


@dataclass
class PreprocessingConfig:
    feature_names: List[str]
    medians: Dict[str, float]
    means: Dict[str, float]
    stds: Dict[str, float]
    top_types: List[str]
    train_end_step: float
    val_end_step: float
    split_counts: Dict[str, int]
    duplicate_count: int = 0
    invalid_count: int = 0
    missing_counts: Dict[str, int] = field(default_factory=dict)
    fit_only_on_train: bool = True

    def save(self, path: str) -> None:
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(self.__dict__, fh, indent=2)

    @classmethod
    def load(cls, path: str) -> "PreprocessingConfig":
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return cls(**data)


def _derive_features(df: pd.DataFrame) -> pd.DataFrame:
    out = pd.DataFrame(index=df.index)
    step = pd.to_numeric(df["step"], errors="coerce").fillna(0.0)
    amount = pd.to_numeric(df["amount"], errors="coerce").clip(lower=0.0)
    out["log_amount"] = np.log1p(amount)

    for col in ["oldbalanceOrg", "newbalanceOrig", "oldbalanceDest", "newbalanceDest"]:
        if col in df.columns:
            vals = pd.to_numeric(df[col], errors="coerce").clip(lower=0.0)
            out[f"log_{col}"] = np.log1p(vals)

    if {"oldbalanceOrg", "newbalanceOrig"}.issubset(df.columns):
        old_o = pd.to_numeric(df["oldbalanceOrg"], errors="coerce")
        new_o = pd.to_numeric(df["newbalanceOrig"], errors="coerce")
        delta_o = old_o - new_o
        err_o = amount - delta_o
        out["orig_balance_delta"] = np.sign(delta_o) * np.log1p(np.abs(delta_o))
        out["orig_accounting_err"] = np.sign(err_o) * np.log1p(np.abs(err_o))
        out["amount_to_orig_ratio"] = np.log1p((amount / (np.abs(old_o) + 1.0)).clip(lower=0.0))

    if {"oldbalanceDest", "newbalanceDest"}.issubset(df.columns):
        old_d = pd.to_numeric(df["oldbalanceDest"], errors="coerce")
        new_d = pd.to_numeric(df["newbalanceDest"], errors="coerce")
        delta_d = new_d - old_d
        err_d = amount - delta_d
        out["dest_balance_delta"] = np.sign(delta_d) * np.log1p(np.abs(delta_d))
        out["dest_accounting_err"] = np.sign(err_d) * np.log1p(np.abs(err_d))

    hour = np.mod(step, 24.0)
    out["hour_sin"] = np.sin(2.0 * math.pi * hour / 24.0)
    out["hour_cos"] = np.cos(2.0 * math.pi * hour / 24.0)
    return out


def _transform_with_config(df: pd.DataFrame, cfg: PreprocessingConfig) -> np.ndarray:
    derived = _derive_features(df)
    cols: List[np.ndarray] = []

    tx_types = (
        df["type"].astype(str).str.upper()
        if "type" in df.columns
        else pd.Series(["STANDARD"] * len(df), index=df.index)
    )

    for name in cfg.feature_names:
        if name.startswith("type_"):
            target = name[5:]
            cols.append((tx_types == target).astype(np.float32).to_numpy())
        else:
            raw = derived[name] if name in derived.columns else pd.Series(np.nan, index=df.index)
            imputed = raw.fillna(cfg.medians[name]).to_numpy(dtype=np.float32)
            scaled = (imputed - cfg.means[name]) / cfg.stds[name]
            cols.append(np.clip(scaled, -6.0, 6.0))

    return np.column_stack(cols).astype(np.float32)


def prepare_chronological_splits(
    csv_path: str,
    timestamp_col: str = "step",
    amount_col: str = "amount",
    type_col: Optional[str] = "type",
    label_col: Optional[str] = "isFraud",
    train_ratio: float = 0.50,
    val_ratio: float = 0.15,
    max_rows: Optional[int] = None,
) -> Tuple[
    np.ndarray,
    np.ndarray,
    np.ndarray,
    Optional[np.ndarray],
    Optional[np.ndarray],
    Optional[np.ndarray],
    np.ndarray,
    PreprocessingConfig,
]:
    """
    Load a transaction CSV, validate & deduplicate rows, split chronologically,
    and fit preprocessing statistics strictly on the training split.

    Returns:
      X_train, X_val, X_test,
      y_train_eval, y_val_eval, y_test_eval  (offline evaluation only!),
      test_steps, config
    """
    df = pd.read_csv(csv_path)
    if max_rows is not None and len(df) > max_rows:
        stride = max(1, len(df) // max_rows)
        df = df.iloc[::stride].head(max_rows).copy()

    rename_map = {timestamp_col: "step", amount_col: "amount"}
    if type_col and type_col in df.columns:
        rename_map[type_col] = "type"
    df = df.rename(columns=rename_map)

    if "step" not in df.columns or "amount" not in df.columns:
        raise ValueError(f"Required columns missing after mapping: need step ({timestamp_col}) and amount ({amount_col}).")

    # Detect and quarantine invalid records
    numeric_amt = pd.to_numeric(df["amount"], errors="coerce")
    valid_mask = numeric_amt.notna() & (numeric_amt >= 0)
    invalid_count = int((~valid_mask).sum())
    df = df.loc[valid_mask].copy()
    df["amount"] = numeric_amt.loc[valid_mask]
    df["step"] = pd.to_numeric(df["step"], errors="coerce").fillna(np.arange(len(df)))

    # Deduplicate identical transaction snapshots
    dedupe_cols = [c for c in ["step", "amount", "type", "oldbalanceOrg", "newbalanceOrig"] if c in df.columns]
    before_dedupe = len(df)
    df = df.drop_duplicates(subset=dedupe_cols).copy()
    duplicate_count = before_dedupe - len(df)

    # Mandatory chronological ordering to prevent lookahead leakage
    df = df.sort_values("step", kind="mergesort").reset_index(drop=True)

    missing_counts = {c: int(df[c].isna().sum()) for c in df.columns if df[c].isna().sum() > 0}

    n = len(df)
    if n < 30:
        raise ValueError("Need at least 30 valid rows for chronological train/val/test splitting.")

    train_end = max(10, int(n * train_ratio))
    val_end = max(train_end + 5, int(n * (train_ratio + val_ratio)))

    train_df = df.iloc[:train_end]
    val_df = df.iloc[train_end:val_end]
    test_df = df.iloc[val_end:]

    # Fit statistics STRICTLY on training data only
    train_derived = _derive_features(train_df)
    medians: Dict[str, float] = {}
    means: Dict[str, float] = {}
    stds: Dict[str, float] = {}
    numeric_names: List[str] = []

    for col in train_derived.columns:
        valid = train_derived[col].dropna()
        if len(valid) == 0:
            continue
        med = float(valid.median())
        mean = float(valid.mean())
        std = float(valid.std(ddof=0))
        medians[col] = med
        means[col] = mean
        stds[col] = std if std > 1e-6 else 1.0
        numeric_names.append(col)

    if "type" in train_df.columns:
        top_types = (
            train_df["type"].astype(str).str.upper().value_counts().head(6).index.tolist()
        )
    else:
        top_types = ["STANDARD"]

    feature_names = numeric_names + [f"type_{t}" for t in top_types]

    config = PreprocessingConfig(
        feature_names=feature_names,
        medians=medians,
        means=means,
        stds=stds,
        top_types=top_types,
        train_end_step=float(train_df["step"].iloc[-1]),
        val_end_step=float(val_df["step"].iloc[-1]),
        split_counts={"train": len(train_df), "val": len(val_df), "test": len(test_df)},
        duplicate_count=duplicate_count,
        invalid_count=invalid_count,
        missing_counts=missing_counts,
        fit_only_on_train=True,
    )

    X_train = _transform_with_config(train_df, config)
    X_val = _transform_with_config(val_df, config)
    X_test = _transform_with_config(test_df, config)

    # Extract labels ONLY for offline evaluation (never pass to SSL trainer)
    def _labels(sub: pd.DataFrame) -> Optional[np.ndarray]:
        if label_col and label_col in sub.columns:
            vals = pd.to_numeric(sub[label_col], errors="coerce").fillna(0).to_numpy()
            return (vals > 0).astype(np.int64)
        return None

    return (
        X_train,
        X_val,
        X_test,
        _labels(train_df),
        _labels(val_df),
        _labels(test_df),
        test_df["step"].to_numpy(dtype=np.float64),
        config,
    )
