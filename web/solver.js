/*
 * Physics models and ODE solver for the Pneumatic Gun Simulators web app.
 *
 * The integrator is a port of scipy.integrate.solve_ivp(method="RK45")
 * (Dormand–Prince 5(4) with scipy's step-size control, initial-step selection
 * and 4th-order dense output), using scipy's default rtol=1e-3, atol=1e-6, so
 * results track the original Python/Tkinter calculators.
 *
 * Works both in the browser (exposes window.PGS) and in Node (module.exports).
 */
(function (root) {
  "use strict";

  // ---------------------------------------------------------------- RK45 ---
  const C = [0, 1 / 5, 3 / 10, 4 / 5, 8 / 9, 1];
  const A = [
    [],
    [1 / 5],
    [3 / 40, 9 / 40],
    [44 / 45, -56 / 15, 32 / 9],
    [19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729],
    [9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656],
  ];
  const B = [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84];
  const E = [-71 / 57600, 0, 71 / 16695, -71 / 1920, 17253 / 339200, -22 / 525, 1 / 40];
  const P = [
    [1, -8048581381 / 2820520608, 8663915743 / 2820520608, -12715105075 / 11282082432],
    [0, 0, 0, 0],
    [0, 131558114200 / 32700410799, -68118460800 / 10900136933, 87487479700 / 32700410799],
    [0, -1754552775 / 470086768, 14199869525 / 1410260304, -10690763975 / 1880347072],
    [0, 127303824393 / 49829197408, -318862633887 / 49829197408, 701980252875 / 199316789632],
    [0, -282668133 / 205662961, 2019193451 / 616988883, -1453857185 / 822651844],
    [0, 40617522 / 29380423, -110615467 / 29380423, 69997945 / 29380423],
  ];
  const SAFETY = 0.9, MIN_FACTOR = 0.2, MAX_FACTOR = 10, ERR_EXP = -1 / 5;

  function rmsNorm(v) {
    let s = 0;
    for (let i = 0; i < v.length; i++) s += v[i] * v[i];
    return Math.sqrt(s / v.length);
  }

  function nextUlp(t) {
    // spacing between t and the next float toward +inf (np.nextafter(t, inf) - t)
    if (t === 0) return Number.MIN_VALUE;
    const buf = new DataView(new ArrayBuffer(8));
    buf.setFloat64(0, t);
    let bits = buf.getBigUint64(0);
    bits += t > 0 ? 1n : -1n;
    buf.setBigUint64(0, bits);
    return Math.abs(buf.getFloat64(0) - t);
  }

  /**
   * Integrate y' = f(t, y) from t0 to tEnd; return solution sampled at tEval
   * (ascending, inside [t0, tEnd]). Mirrors scipy's solve_ivp RK45.
   */
  function solveIVP(f, t0, tEnd, y0, tEval, opts) {
    opts = opts || {};
    const rtol = opts.rtol ?? 1e-3, atol = opts.atol ?? 1e-6;
    const n = y0.length;
    const maxSteps = opts.maxSteps ?? 2e6;

    let t = t0;
    let y = y0.slice();
    let fy = f(t, y);
    let nfev = 1;

    // select_initial_step
    let hAbs;
    {
      const interval = Math.abs(tEnd - t0);
      const scale = y.map((v) => atol + Math.abs(v) * rtol);
      const d0 = rmsNorm(y.map((v, i) => v / scale[i]));
      const d1 = rmsNorm(fy.map((v, i) => v / scale[i]));
      let h0 = d0 < 1e-5 || d1 < 1e-5 ? 1e-6 : (0.01 * d0) / d1;
      h0 = Math.min(h0, interval);
      const y1 = y.map((v, i) => v + h0 * fy[i]);
      const f1 = f(t0 + h0, y1);
      nfev++;
      const d2 = rmsNorm(f1.map((v, i) => (v - fy[i]) / scale[i])) / h0;
      const h1 = d1 <= 1e-15 && d2 <= 1e-15
        ? Math.max(1e-6, h0 * 1e-3)
        : Math.pow(0.01 / Math.max(d1, d2), 1 / 5);
      hAbs = Math.min(100 * h0, h1, interval);
    }

    const m = tEval.length;
    const out = Array.from({ length: n }, () => new Float64Array(m));
    let iEval = 0;
    const K = Array.from({ length: 7 }, () => new Float64Array(n));
    let steps = 0;
    let status = "success", message = "The solver successfully reached the end of the integration interval.";

    // points at t0 itself
    while (iEval < m && tEval[iEval] <= t0) {
      for (let j = 0; j < n; j++) out[j][iEval] = y[j];
      iEval++;
    }

    while (t < tEnd) {
      if (++steps > maxSteps) { status = "failed"; message = "Too many steps."; break; }
      const minStep = 10 * nextUlp(t);
      let accepted = false, rejected = false;
      let h, tNew, yNew, fNew;
      while (!accepted) {
        if (hAbs < minStep) { status = "failed"; message = "Required step size is less than spacing between numbers."; break; }
        h = hAbs;
        tNew = t + h;
        if (tNew - tEnd > 0) tNew = tEnd;
        h = tNew - t;
        hAbs = Math.abs(h);

        // rk_step
        for (let j = 0; j < n; j++) K[0][j] = fy[j];
        for (let s = 1; s < 6; s++) {
          const ys = new Array(n);
          for (let j = 0; j < n; j++) {
            let dy = 0;
            for (let q = 0; q < s; q++) dy += A[s][q] * K[q][j];
            ys[j] = y[j] + h * dy;
          }
          const ks = f(t + C[s] * h, ys);
          for (let j = 0; j < n; j++) K[s][j] = ks[j];
        }
        yNew = new Array(n);
        for (let j = 0; j < n; j++) {
          let dy = 0;
          for (let q = 0; q < 6; q++) dy += B[q] * K[q][j];
          yNew[j] = y[j] + h * dy;
        }
        fNew = f(t + h, yNew);
        for (let j = 0; j < n; j++) K[6][j] = fNew[j];
        nfev += 6;

        const errScaled = new Array(n);
        let finite = true;
        for (let j = 0; j < n; j++) {
          let e = 0;
          for (let q = 0; q < 7; q++) e += E[q] * K[q][j];
          const sc = atol + Math.max(Math.abs(y[j]), Math.abs(yNew[j])) * rtol;
          errScaled[j] = (h * e) / sc;
          if (!Number.isFinite(errScaled[j])) finite = false;
        }
        const errNorm = finite ? rmsNorm(errScaled) : Infinity;

        if (errNorm < 1) {
          let factor = errNorm === 0 ? MAX_FACTOR : Math.min(MAX_FACTOR, SAFETY * Math.pow(errNorm, ERR_EXP));
          if (rejected) factor = Math.min(1, factor);
          hAbs *= factor;
          accepted = true;
        } else {
          hAbs *= Number.isFinite(errNorm) ? Math.max(MIN_FACTOR, SAFETY * Math.pow(errNorm, ERR_EXP)) : MIN_FACTOR;
          rejected = true;
        }
      }
      if (status !== "success") break;

      // dense output on (t, tNew]
      if (iEval < m && tEval[iEval] <= tNew) {
        const Q = Array.from({ length: n }, (_, j) => {
          const row = [0, 0, 0, 0];
          for (let q = 0; q < 7; q++) {
            const kq = K[q][j];
            for (let r = 0; r < 4; r++) row[r] += kq * P[q][r];
          }
          return row;
        });
        while (iEval < m && tEval[iEval] <= tNew) {
          const x = (tEval[iEval] - t) / h;
          const p1 = x, p2 = x * x, p3 = p2 * x, p4 = p3 * x;
          for (let j = 0; j < n; j++) {
            const qj = Q[j];
            out[j][iEval] = y[j] + h * (qj[0] * p1 + qj[1] * p2 + qj[2] * p3 + qj[3] * p4);
          }
          iEval++;
        }
      }
      t = tNew;
      y = yNew;
      fy = fNew;
    }

    return {
      t: Float64Array.from(tEval.slice(0, iEval)),
      y: out.map((col) => col.slice(0, iEval)),
      success: status === "success",
      message,
      nfev,
    };
  }

  function linspace(a, b, num) {
    num = Math.max(2, Math.round(num));
    const out = new Float64Array(num);
    const step = (b - a) / (num - 1);
    for (let i = 0; i < num; i++) out[i] = a + i * step;
    out[num - 1] = b;
    return out;
  }

  // ------------------------------------------------- Spring piston model ---
  // Port of "Spring Piston/dart_plunger_gui.py" (DartPlungerSimulatorGUI.system).
  const SPRING_DEFAULTS = {
    p_0: 101325,         // Initial pressure inside plunger tube (Pa)
    p_2: 101325,         // Ambient pressure (Pa)
    D_b: 0.0127,         // Barrel diameter (m)
    D_p: 0.035052,       // Plunger diameter (m)
    gamma: 1.4,          // Adiabatic index
    mass_d: 0.0012,      // Dart mass (kg)
    mass_p: 0.06,        // Plunger mass (kg)
    fric1: 0.4,          // Static friction (N)   -- not used by the model (same as the Python GUI)
    fric2: 0.2,          // Dynamic friction (N)  -- not used by the model (same as the Python GUI)
    xso: 0.0254,         // Spring precompression (m)
    L_0: 0.1016,         // Plunger draw length (m)
    k: 523 * (11 / 5),   // Spring constant (N/m)
    end_time: 0.02,      // Simulation end time (s)
    n_points: 1500,      // Number of evaluation points
  };

  function simulateSpring(params) {
    const p = Object.assign({}, SPRING_DEFAULTS, params);
    const areaB = (Math.PI * p.D_b ** 2) / 4;
    const areaP = (Math.PI * p.D_p ** 2) / 4;
    const v0 = p.L_0 * areaP;
    const xsf = p.xso + p.L_0;
    const pressure = (d1, p1) => {
      const ratio = Math.max(((p.L_0 - p1) * areaP + d1 * areaB) / v0, 1e-10);
      return p.p_0 / ratio ** p.gamma;
    };
    const rhs = (t, [d1, d2, p1, p2]) => {
      const pt = pressure(d1, p1);
      return [
        d2,
        ((pt - p.p_2) * areaB) / p.mass_d,
        p2,
        ((p.p_2 - pt) * areaP + p.k * (xsf - p1)) / p.mass_p,
      ];
    };
    const tEval = linspace(0, p.end_time, p.n_points);
    const sol = solveIVP(rhs, 0, p.end_time, [0, 0, 0, 0], tEval);
    const [dPos, dVel, pPos, pVel] = sol.y;
    const N = sol.t.length;
    const press = new Float64Array(N), vol = new Float64Array(N), spring = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      press[i] = pressure(dPos[i], pPos[i]);
      vol[i] = (p.L_0 - pPos[i]) * areaP + areaB * dPos[i];
      spring[i] = p.k * (xsf - pPos[i]);
    }
    return { params: p, sol, t: sol.t, dPos, dVel, pPos, pVel, press, vol, spring };
  }

  // --------------------------------------------- Precompressed air model ---
  // Port of "Precompressed Air/nomad_ui.py" (SpringerSimulatorGUI.system).
  const NOMAD_DEFAULTS = {
    p_0: 583633,         // Initial (reservoir) pressure (Pa)
    p_2: 101325,         // Ambient pressure (Pa)
    D: 0.013,            // Bore diameter (m)
    gamma: 1.4,          // Adiabatic index
    v_0: 1.74e-5,        // Initial (reservoir) volume (m^3)
    v_expand: 0.5e-5,    // Expansion chamber volume (m^3)
    mass: 0.0012,        // Projectile mass (kg)
    fric1: 4,            // Static friction (N), applied while x <= fric_x
    fric2: 0.2,          // Dynamic friction (N), applied after
    fric_x: 0.03,        // Static/dynamic friction switch position (m) -- hard-coded 0.03 in the Python
    end_time: 0.02,      // Simulation end time (s)
    n_points: 1500,      // Number of evaluation points
  };

  function simulateNomad(params) {
    const p = Object.assign({}, NOMAD_DEFAULTS, params);
    const area = (Math.PI * p.D ** 2) / 4;
    const volume = (x) => p.v_expand + p.v_0 + area * x;
    const pressure = (x) => p.p_0 / (volume(x) / p.v_0) ** p.gamma;
    const rhs = (t, [x, v]) => {
      const friction = x <= p.fric_x ? p.fric1 : p.fric2;
      return [v, ((pressure(x) - p.p_2) * area - friction) / p.mass];
    };
    const tEval = linspace(0, p.end_time, p.n_points);
    const sol = solveIVP(rhs, 0, p.end_time, [0, 0], tEval);
    const [pos, vel] = sol.y;
    const N = sol.t.length;
    const press = new Float64Array(N), vol = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      press[i] = pressure(pos[i]);
      vol[i] = volume(pos[i]);
    }
    return { params: p, sol, t: sol.t, pos, vel, press, vol };
  }

  const api = { solveIVP, linspace, simulateSpring, simulateNomad, SPRING_DEFAULTS, NOMAD_DEFAULTS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PGS = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
