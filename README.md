# Pneumatic-Gun-Simulators
This repository contains calculators for pneumatic spring-piston and precompressed air guns. Both calculators run off a TKinter GUI. 
Equations will be posted later, but they are all 1-D lumped parameter simulations. Simple flow physics will be added in the future. 

## Installation
[Install the uv package manager](https://docs.astral.sh/uv/getting-started/installation/)

In the terminal run `uv run [script name].py`

## Web app
Both calculators are also available as a browser app in [`web/`](web/) — no install needed.
It is deployed to GitHub Pages by `.github/workflows/pages.yml` on every push to `main` that touches `web/`:
**https://raymondchien.github.io/Pneumatic-Gun-Simulators/**

- The physics in `web/solver.js` is a direct port of the Python models, integrated with a JavaScript port of scipy's `solve_ivp` RK45 (same tolerances and step control), so results match the Tkinter apps to ~1e-12.
- Parameters can be saved/loaded as JSON, shared via the "Copy link" URL, and results exported as CSV.
- To preview locally: `python -m http.server -d web` and open http://localhost:8000.
- To re-check the port against the Python originals: `uv run python tests/compare_with_python.py` (needs Node.js).
