export const PYTHON_REFERENCE_SCRIPTS: Record<string, { title: string; filename: string; content: string }> = {
  masked_autoencoder: {
    title: 'PyTorch Masked Autoencoder (SSL Trainer)',
    filename: 'sentinel_ssl_mae.py',
    content: `"""
SentinelSSL — Self-Supervised Masked Autoencoder (PyTorch Reference)
Trains strictly on unlabelled transaction features (fraud labels excluded).
"""
import numpy as np
import torch
import torch.nn as nn
from torch.utils.data import DataLoader, TensorDataset


class MaskedAutoencoder(nn.Module):
    def __init__(self, input_dim: int, hidden_dim: int = 32, latent_dim: int = 12):
        super().__init__()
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


def train_masked_autoencoder(
    x_train: np.ndarray,
    x_val: np.ndarray,
    mask_ratio: float = 0.25,
    epochs: int = 30,
    batch_size: int = 64,
    lr: float = 1e-3,
):
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = MaskedAutoencoder(x_train.shape[1]).to(device)
    optimizer = torch.optim.Adam(model.parameters(), lr=lr)
    loader = DataLoader(TensorDataset(torch.tensor(x_train, dtype=torch.float32)), batch_size=batch_size, shuffle=True)

    for epoch in range(1, epochs + 1):
        model.train()
        total_loss = 0.0
        for (batch,) in loader:
            batch = batch.to(device)
            mask = (torch.rand_like(batch) < mask_ratio).float()
            # Zero-out masked features in z-scored space (mean imputation token)
            masked_input = batch * (1.0 - mask)
            recon = model(masked_input)
            loss = ((recon - batch) ** 2 * mask).sum() / torch.clamp(mask.sum(), min=1.0)
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
            total_loss += loss.item()
        print(f"Epoch {epoch:02d}/{epochs} | Masked MSE: {total_loss / len(loader):.5f}")

    model.eval()
    with torch.no_grad():
        val_t = torch.tensor(x_val, dtype=torch.float32, device=device)
        val_recon = model(val_t)
        val_errors = ((val_recon - val_t) ** 2).mean(dim=1).cpu().numpy()
    threshold = float(np.quantile(val_errors, 0.95))
    return model, threshold
`,
  },
  drift_monitor: {
    title: 'ADWIN + PSI Concept Drift Monitor (River)',
    filename: 'sentinel_drift_monitor.py',
    content: `"""
SentinelSSL — Streaming Concept Drift Monitoring (River ADWIN + PSI)
"""
import numpy as np
from river import drift


def compute_psi(baseline: np.ndarray, current: np.ndarray, n_bins: int = 8) -> float:
    quantiles = np.linspace(0, 1, n_bins + 1)
    edges = np.quantile(baseline, quantiles[1:-1])
    base_counts = np.histogram(baseline, bins=[-np.inf, *edges, np.inf])[0]
    curr_counts = np.histogram(current, bins=[-np.inf, *edges, np.inf])[0]
    eps = 1e-6
    p = np.maximum(eps, base_counts / max(1, len(baseline)))
    q = np.maximum(eps, curr_counts / max(1, len(current)))
    return float(np.sum((q - p) * np.log(q / p)))


class DriftController:
    def __init__(self, delta: float = 0.002, psi_threshold: float = 0.20):
        self.adwin = drift.ADWIN(delta=delta)
        self.psi_threshold = psi_threshold

    def update_error(self, recon_error: float) -> bool:
        self.adwin.update(recon_error)
        return bool(self.adwin.drift_detected)

    def check_features(self, baseline_mat: np.ndarray, current_mat: np.ndarray, names: list[str]):
        alerts = []
        for idx, name in enumerate(names):
            psi = compute_psi(baseline_mat[:, idx], current_mat[:, idx])
            if psi >= self.psi_threshold:
                alerts.append({"feature": name, "psi": round(psi, 4)})
        return alerts
`,
  },
  fastapi_service: {
    title: 'FastAPI Real-Time Scoring Skeleton',
    filename: 'sentinel_fastapi_app.py',
    content: `"""
SentinelSSL — FastAPI + MongoDB Reference Backend
Companion specification for local Python deployment with PaySim / ULB / IEEE-CIS.
"""
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

app = FastAPI(title="SentinelSSL API", version="1.0.0")


class TransactionPayload(BaseModel):
    step: float
    amount: float
    type: str = "TRANSFER"
    oldbalanceOrg: float = 0.0
    newbalanceOrig: float = 0.0
    oldbalanceDest: float = 0.0
    newbalanceDest: float = 0.0


@app.get("/health")
def health():
    return {"status": "ok", "framework": "SentinelSSL"}


@app.post("/api/v1/predict")
def predict(tx: TransactionPayload):
    if tx.amount < 0:
        raise HTTPException(status_code=400, detail="Amount must be non-negative")
    return {
        "message": "Load fitted preprocessor and PyTorch MaskedAutoencoder checkpoint here.",
        "received_step": tx.step,
    }
`,
  },
};
