"""
SentinelSSL — Self-Supervised Masked-Feature Reconstruction Model (PyTorch)

Implements:
- Symmetric Encoder-Decoder MLP (LeakyReLU + Tanh bottleneck + Linear decoder)
- Random binary feature masking strategy (mask token = 0 in z-scored space)
- Masked-only MSE reconstruction loss (strictly ignores fraud labels)
- Training loop with Adam optimizer and validation loss tracking
- Deterministic complementary multi-mask fold inference scoring
- Validation threshold calibration (quantile_95, quantile_99, mad_3)
- Safe checkpoint save & load (weights_only=True)
"""
from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Dict, List, Literal, Tuple
import numpy as np
import torch
import torch.nn as nn
from torch.utils.data import DataLoader, TensorDataset

CalibrationMethod = Literal["quantile_95", "quantile_99", "mad_3"]


class MaskedAutoencoder(nn.Module):
    def __init__(self, input_dim: int, hidden_dim: int = 32, latent_dim: int = 12) -> None:
        super().__init__()
        self.input_dim = input_dim
        self.hidden_dim = hidden_dim
        self.latent_dim = latent_dim

        self.encoder = nn.Sequential(
            nn.Linear(input_dim, hidden_dim),
            nn.LeakyReLU(0.1),
            nn.Linear(hidden_dim, latent_dim),
            nn.Tanh(),
        )
        self.decoder = nn.Sequential(
            nn.Linear(latent_dim, hidden_dim),
            nn.LeakyReLU(0.1),
            nn.Linear(hidden_dim, input_dim),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.decoder(self.encoder(x))


@dataclass
class TrainingSummary:
    train_losses: List[float]
    val_losses: List[float]
    threshold: float
    calibration_method: CalibrationMethod
    val_stats: Dict[str, float]


def create_feature_mask(batch: torch.Tensor, mask_ratio: float) -> torch.Tensor:
    """
    Generate a binary mask (1 = masked, 0 = visible) ensuring every sample
    has at least one masked feature so reconstruction loss is never zero-denominator.
    """
    if mask_ratio <= 0.0:
        return torch.ones_like(batch)
    mask = (torch.rand_like(batch) < mask_ratio).float()
    empty_rows = mask.sum(dim=1) == 0
    if empty_rows.any():
        rand_cols = torch.randint(0, batch.shape[1], (int(empty_rows.sum().item()),), device=batch.device)
        mask[empty_rows, rand_cols] = 1.0
    return mask


def compute_error_stats(errors: np.ndarray) -> Dict[str, float]:
    arr = np.asarray(errors, dtype=np.float64)
    med = float(np.median(arr))
    mad = float(np.median(np.abs(arr - med)))
    std = float(np.std(arr))
    return {
        "mean": float(np.mean(arr)),
        "std": std,
        "median": med,
        "mad": mad if mad > 1e-6 else std * 0.6745,
        "p95": float(np.quantile(arr, 0.95)),
        "p99": float(np.quantile(arr, 0.99)),
    }


def calibrate_threshold(
    val_errors: np.ndarray,
    method: CalibrationMethod = "quantile_95",
) -> Tuple[float, Dict[str, float]]:
    stats = compute_error_stats(val_errors)
    if method == "quantile_99":
        thr = max(0.05, stats["p99"])
    elif method == "mad_3":
        thr = max(0.05, stats["median"] + 3.0 * 1.4826 * stats["mad"])
    else:
        thr = max(0.05, stats["p95"])
    return float(thr), stats


def score_transactions(
    model: MaskedAutoencoder,
    X: np.ndarray,
    masked: bool = True,
    num_folds: int = 4,
    device: str = "cpu",
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Deterministic inference scoring.
    When masked=True, runs complementary round-robin mask folds so every
    feature is reconstructed strictly from its remaining context.

    Returns:
      recon_errors: shape (N,) mean squared reconstruction error per transaction
      per_feature_errors: shape (N, D) squared error attribution per feature
    """
    model.eval()
    x_t = torch.tensor(X, dtype=torch.float32, device=device)
    n, dim = x_t.shape
    per_feat = torch.zeros((n, dim), dtype=torch.float32, device=device)

    with torch.no_grad():
        if not masked:
            recon = model(x_t)
            per_feat = (recon - x_t) ** 2
        else:
            folds = min(num_folds, dim)
            for fold in range(folds):
                cols = list(range(fold, dim, folds))
                x_masked = x_t.clone()
                x_masked[:, cols] = 0.0  # Mean token in z-scored space
                recon = model(x_masked)
                per_feat[:, cols] = (recon[:, cols] - x_t[:, cols]) ** 2

    errors = per_feat.mean(dim=1).cpu().numpy()
    return errors, per_feat.cpu().numpy()


def anomaly_score_from_error(recon_error: np.ndarray, threshold: float) -> np.ndarray:
    """
    Convert raw reconstruction MSE to a normalized threshold-relative score.
    NOTE: This is NOT a calibrated fraud probability.
    """
    return recon_error / max(1e-6, float(threshold))


def train_masked_autoencoder(
    X_train: np.ndarray,
    X_val: np.ndarray,
    hidden_dim: int = 32,
    latent_dim: int = 12,
    mask_ratio: float = 0.25,
    epochs: int = 30,
    batch_size: int = 64,
    lr: float = 1e-3,
    calibration_method: CalibrationMethod = "quantile_95",
    device: str = "cpu",
    seed: int = 42,
    base_model: MaskedAutoencoder | None = None,
) -> Tuple[MaskedAutoencoder, TrainingSummary]:
    """
    Train the self-supervised Masked Autoencoder on UNLABELLED transaction tensors.
    """
    torch.manual_seed(seed)
    np.random.seed(seed)

    model = (
        base_model
        if base_model is not None
        else MaskedAutoencoder(X_train.shape[1], hidden_dim=hidden_dim, latent_dim=latent_dim)
    ).to(device)

    optimizer = torch.optim.Adam(model.parameters(), lr=lr)
    loader = DataLoader(
        TensorDataset(torch.tensor(X_train, dtype=torch.float32)),
        batch_size=min(batch_size, len(X_train)),
        shuffle=True,
    )

    train_losses: List[float] = []
    val_losses: List[float] = []
    use_mask = mask_ratio > 0.0

    for _epoch in range(epochs):
        model.train()
        running = 0.0
        for (batch,) in loader:
            batch = batch.to(device)
            if use_mask:
                mask = create_feature_mask(batch, mask_ratio)
                x_in = batch * (1.0 - mask)
                recon = model(x_in)
                loss = ((recon - batch) ** 2 * mask).sum() / torch.clamp(mask.sum(), min=1.0)
            else:
                recon = model(batch)
                loss = ((recon - batch) ** 2).mean()

            optimizer.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=5.0)
            optimizer.step()
            running += float(loss.item())

        train_losses.append(running / max(1, len(loader)))
        val_errs, _ = score_transactions(model, X_val, masked=use_mask, device=device)
        val_losses.append(float(np.mean(val_errs)))

    final_val_errs, _ = score_transactions(model, X_val, masked=use_mask, device=device)
    threshold, val_stats = calibrate_threshold(final_val_errs, calibration_method)

    return model, TrainingSummary(
        train_losses=train_losses,
        val_losses=val_losses,
        threshold=threshold,
        calibration_method=calibration_method,
        val_stats=val_stats,
    )


def save_checkpoint(
    path: str,
    model: MaskedAutoencoder,
    threshold: float,
    mask_ratio: float,
    feature_names: List[str],
    version: str = "v1.0.0",
) -> None:
    torch.save(
        {
            "version": version,
            "state_dict": model.state_dict(),
            "input_dim": model.input_dim,
            "hidden_dim": model.hidden_dim,
            "latent_dim": model.latent_dim,
            "mask_ratio": mask_ratio,
            "threshold": float(threshold),
            "feature_names": feature_names,
        },
        path,
    )


def load_checkpoint(path: str, device: str = "cpu") -> Tuple[MaskedAutoencoder, Dict]:
    payload = torch.load(path, map_location=device, weights_only=True)
    model = MaskedAutoencoder(
        input_dim=int(payload["input_dim"]),
        hidden_dim=int(payload["hidden_dim"]),
        latent_dim=int(payload["latent_dim"]),
    ).to(device)
    model.load_state_dict(payload["state_dict"])
    model.eval()
    return model, {
        "version": payload["version"],
        "mask_ratio": float(payload["mask_ratio"]),
        "threshold": float(payload["threshold"]),
        "feature_names": list(payload["feature_names"]),
    }
