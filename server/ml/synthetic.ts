import type { DriftScenario, RawTransaction } from '../types.ts';

// Deterministic Mulberry32 PRNG for reproducible research benchmarks
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng: () => number): number {
  const u = Math.max(1e-7, rng());
  const v = Math.max(1e-7, rng());
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

/**
 * Generates an explicitly labelled synthetic PaySim-schema dataset
 * for controlled concept drift experiments (stable, abrupt, gradual,
 * recurring, and anomalies occurring during drift).
 */
export function generateSyntheticDataset(
  scenario: DriftScenario,
  totalRows = 1200,
  seed = 42,
): {
  csvText: string;
  transactions: RawTransaction[];
} {
  const rng = createRng(seed);
  const types = ['PAYMENT', 'CASH_IN', 'DEBIT', 'TRANSFER', 'CASH_OUT'];
  const normalTypeWeights = [0.42, 0.24, 0.08, 0.12, 0.14];

  const sampleType = (weights: number[]) => {
    const r = rng();
    let acc = 0;
    for (let i = 0; i < weights.length; i++) {
      acc += weights[i];
      if (r <= acc) return types[i];
    }
    return types[0];
  };

  const driftStart = Math.floor(totalRows * 0.68);
  const driftEnd = Math.floor(totalRows * 0.85);

  const transactions: RawTransaction[] = [];
  const header = 'step,type,amount,oldbalanceOrg,newbalanceOrig,oldbalanceDest,newbalanceDest,isFraud';
  const rows: string[] = [header];

  for (let i = 0; i < totalRows; i++) {
    const step = 1 + Math.floor(i / 4);
    let driftFactor = 0;

    if (scenario === 'abrupt') {
      driftFactor = i >= driftStart ? 1.0 : 0.0;
    } else if (scenario === 'gradual') {
      if (i >= driftStart) {
        driftFactor = Math.min(1.0, (i - driftStart) / Math.max(1, totalRows * 0.18));
      }
    } else if (scenario === 'recurring') {
      if (i >= driftStart && i <= driftEnd) {
        driftFactor = 1.0;
      } else if (i > Math.floor(totalRows * 0.91)) {
        driftFactor = 0.85;
      }
    } else if (scenario === 'anomalies_during_drift') {
      driftFactor = i >= driftStart ? Math.min(1.0, (i - driftStart) / Math.max(1, totalRows * 0.1)) : 0.0;
    }

    // Fraud rate rises slightly during anomalies_during_drift to stress-test trust buffer isolation
    const fraudProb =
      scenario === 'anomalies_during_drift' && i >= driftStart
        ? 0.095
        : i < Math.floor(totalRows * 0.5)
          ? 0.032
          : 0.048;

    const isFraud = rng() < fraudProb ? 1 : 0;

    let type: string;
    let amount: number;
    let oldbalanceOrg: number;
    let newbalanceOrig: number;
    let oldbalanceDest: number;
    let newbalanceDest: number;

    if (isFraud === 0) {
      // Normal legitimate behaviour (with optional regime shift under controlled drift)
      const shiftedWeights = [
        Math.max(0.18, normalTypeWeights[0] - driftFactor * 0.2),
        Math.max(0.12, normalTypeWeights[1] - driftFactor * 0.06),
        normalTypeWeights[2],
        normalTypeWeights[3] + driftFactor * 0.14,
        normalTypeWeights[4] + driftFactor * 0.12,
      ];
      const wSum = shiftedWeights.reduce((a, b) => a + b, 0);
      type = sampleType(shiftedWeights.map((w) => w / wSum));

      // Spending regime mean shifts cleanly when driftFactor > 0
      const baseLogAmount = 5.4 + driftFactor * 1.45 + gaussian(rng) * (0.55 + driftFactor * 0.12);
      amount = Math.max(12, Math.exp(baseLogAmount));

      const baseLogBalance = 9.2 + driftFactor * 0.9 + gaussian(rng) * 0.65;
      oldbalanceOrg = Math.max(amount * 1.35, Math.exp(baseLogBalance));

      if (type === 'CASH_IN') {
        newbalanceOrig = oldbalanceOrg + amount;
      } else {
        newbalanceOrig = Math.max(0, oldbalanceOrg - amount);
      }

      oldbalanceDest = Math.max(0, Math.exp(8.5 + driftFactor * 0.6 + gaussian(rng) * 0.8));
      newbalanceDest =
        type === 'CASH_IN' ? Math.max(0, oldbalanceDest - amount) : oldbalanceDest + amount;
    } else {
      // Suspicious transaction pattern (account draining, unusual ratios, accounting mismatch)
      type = rng() < 0.55 ? 'TRANSFER' : 'CASH_OUT';
      const drainMode = rng();
      if (drainMode < 0.6) {
        oldbalanceOrg = Math.max(25000, Math.exp(10.8 + gaussian(rng) * 0.9));
        amount = oldbalanceOrg * (0.94 + rng() * 0.06);
        newbalanceOrig = 0;
        oldbalanceDest = rng() < 0.7 ? 0 : Math.exp(5.0 + gaussian(rng) * 1.0);
        // Intentional accounting mismatch mimicking mule layering
        newbalanceDest = rng() < 0.5 ? oldbalanceDest : oldbalanceDest + amount * (0.1 + rng() * 0.25);
      } else {
        // Sudden micro-to-massive burst anomaly with zero prior history
        oldbalanceOrg = Math.exp(6.0 + gaussian(rng) * 0.5);
        amount = Math.exp(11.2 + gaussian(rng) * 0.75);
        newbalanceOrig = 0;
        oldbalanceDest = 0;
        newbalanceDest = amount * 0.15;
      }
    }

    const tx: RawTransaction = {
      id: `SYN-${String(i + 1).padStart(6, '0')}`,
      step,
      amount: Number(amount.toFixed(2)),
      type,
      oldbalanceOrg: Number(oldbalanceOrg.toFixed(2)),
      newbalanceOrig: Number(newbalanceOrig.toFixed(2)),
      oldbalanceDest: Number(oldbalanceDest.toFixed(2)),
      newbalanceDest: Number(newbalanceDest.toFixed(2)),
      label: isFraud,
      rawLine: i + 1,
    };
    transactions.push(tx);
    rows.push(
      `${tx.step},${tx.type},${tx.amount},${tx.oldbalanceOrg},${tx.newbalanceOrig},${tx.oldbalanceDest},${tx.newbalanceDest},${tx.label}`,
    );
  }

  return {
    csvText: rows.join('\n'),
    transactions,
  };
}
