# SentinelSSL — PyTorch Companion Package

Complete PyTorch + River + Scikit-learn research implementation mirroring the live
SentinelSSL TypeScript engine inside the web app.

## Setup (Local Python / Google Colab / Kaggle)
```bash
python -m venv .venv
source .venv/bin/activate
pip install -r ml_pytorch/requirements.txt
```

## Run Unit Tests
```bash
python -m unittest ml_pytorch/tests/test_pipeline.py -v
```

## Run Real Dataset Experiments
PaySim CSV (primary transaction stream dataset):
```bash
python ml_pytorch/run_experiments.py --csv path/to/PS_20174392719_1491204439457_log.csv --max-rows 20000
```

ULB Credit Card Fraud CSV (supplementary benchmark):
```bash
python ml_pytorch/run_experiments.py --csv path/to/creditcard.csv --timestamp-col Time --amount-col Amount --label-col Class
```
