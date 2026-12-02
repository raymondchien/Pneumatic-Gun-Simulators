"""Check the web app's JS solver (web/solver.js) against the original Python GUIs.

Runs each GUI class's own `system()` through scipy's solve_ivp (no Tk window is
created) and the JS port through Node, then compares the trajectories.

    uv run python tests/compare_with_python.py      # needs `node` on PATH
"""
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from scipy.integrate import solve_ivp

ROOT = Path(__file__).resolve().parents[1]


def load(path, cls):
    spec = importlib.util.spec_from_file_location(cls, ROOT / path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return getattr(mod, cls)


Spring = load("Spring Piston/dart_plunger_gui.py", "DartPlungerSimulatorGUI")
Nomad = load("Precompressed Air/nomad_ui.py", "SpringerSimulatorGUI")

SPRING = dict(p_0=101325, p_2=101325, D_b=0.0127, D_p=0.035052, gamma=1.4, mass_d=0.0012,
              mass_p=0.06, fric1=0.4, fric2=0.2, xso=0.0254, L_0=0.1016, k=523 * 11 / 5,
              end_time=0.02, n_points=1500)
NOMAD = dict(p_0=583633, p_2=101325, D=0.013, gamma=1.4, v_0=1.74e-5, v_expand=0.5e-5,
             mass=0.0012, fric1=4, fric2=0.2, end_time=0.02, n_points=1500)

CASES = [
    ("spring", SPRING, 4),
    ("spring", {**SPRING, "k": 2000, "mass_d": 0.001, "D_b": 0.013, "end_time": 0.01}, 4),
    ("nomad", NOMAD, 2),
    ("nomad", {**NOMAD, "p_0": 900000, "v_expand": 2e-5, "mass": 0.002, "fric1": 1}, 2),
]


def py_run(kind, params, nstate):
    cls = Spring if kind == "spring" else Nomad
    obj = cls.__new__(cls)  # skip __init__ so no Tk window is created
    obj.params = dict(params)
    t_eval = np.linspace(0, params["end_time"], int(params["n_points"]))
    sol = solve_ivp(obj.system, (0, params["end_time"]), [0] * nstate, t_eval=t_eval)
    return sol.y


def js_run(kind, params):
    fn = "simulateSpring" if kind == "spring" else "simulateNomad"
    script = (
        f"const S = require({json.dumps(str(ROOT / 'web' / 'solver.js'))});"
        f"const r = S.{fn}({json.dumps(params)});"
        "console.log(JSON.stringify(r.sol.y.map(a => Array.from(a))));"
    )
    out = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True).stdout
    return np.array(json.loads(out))


worst = 0.0
for kind, params, nstate in CASES:
    py, js = py_run(kind, params, nstate), js_run(kind, params)
    assert py.shape == js.shape, (py.shape, js.shape)
    rel = np.max(np.abs(py - js), axis=1) / np.maximum(np.max(np.abs(py), axis=1), 1e-30)
    worst = max(worst, rel.max())
    print(f"{kind:7s} max relative diff per state: " + ", ".join(f"{r:.2e}" for r in rel))
print(f"worst: {worst:.2e}")
sys.exit(0 if worst < 1e-9 else 1)
