"""IRI (colab/aria_lidar/profile_metrics.py) against references that share none of its time stepping.

Sinusoids have an exact steady-state IRI from the Golden Car's frequency response; the code applies the standard's
250 mm moving average when samples are finer than that, so the reference carries the same filter. White noise checks
the rule of thumb quoted in profile_metrics.py (0.003 ft of noise adds about 100 in/mi at 1-ft spacing).
"""
import ast
from pathlib import Path

import numpy as np
from scipy.linalg import expm

SRC = Path(__file__).resolve().parents[1] / "colab/aria_lidar/profile_metrics.py"
_fn = next(n for n in ast.parse(SRC.read_text()).body if isinstance(n, ast.FunctionDef) and n.name == "iri_m_per_km")
_ns = {"np": np, "expm": expm}
exec(compile(ast.Module([_fn], []), str(SRC), "exec"), _ns)
iri = _ns["iri_m_per_km"]

K1, K2, C, MU, V = 653.0, 63.3, 6.0, 0.15, 80 / 3.6
A = np.array([[0, 1, 0, 0], [-K2, -C, K2, C], [0, 0, 0, 1], [K2 / MU, C / MU, -(K1 + K2) / MU, -C / MU]])
B = np.array([0, 0, 0, K1 / MU])
FT = 0.3048006


def exact_sine(amp, lam, dx):
    w = 2 * np.pi * V / lam
    h = abs(np.array([0, 1, 0, -1]) @ np.linalg.solve(1j * w * np.eye(4) - A, B))
    k = max(1, int(round(0.25 / dx)))
    ma = 1.0 if k == 1 else abs(np.sinc(k * dx / lam))       # the standard's moving average, as the code applies it
    return 2 / np.pi * h * ma * amp / V * 1000


def test_method_matches_exact_response():
    dx = 0.05
    for lam in (1.5, 3.0, 8.0, 20.0):
        y = 0.005 * np.sin(2 * np.pi * np.arange(0, 1000, dx) / lam)
        assert abs(iri(y, dx) / exact_sine(0.005, lam, dx) - 1) < 0.01, lam


def test_one_foot_sampling_reads_low_only_at_short_wavelengths():
    for lam, tol in ((5.0, 0.015), (8.0, 0.01), (20.0, 0.01), (30.0, 0.01)):
        y = 0.005 * np.sin(2 * np.pi * np.arange(0, 2000, FT) / lam)
        assert abs(iri(y, FT) / exact_sine(0.005, lam, FT) - 1) < tol, lam
    y = 0.005 * np.sin(2 * np.pi * np.arange(0, 2000, FT) / 1.5)
    assert iri(y, FT) < exact_sine(0.005, 1.5, FT)               # known bias of 1-ft spacing: low, never high


def test_noise_rule_of_thumb():
    rng = np.random.default_rng(0)
    v = np.mean([iri(rng.normal(0, 0.003 * FT, 528), FT) * 63.36 for _ in range(20)])
    assert 85 < v < 110
