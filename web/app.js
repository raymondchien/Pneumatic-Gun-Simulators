/* UI for the Pneumatic Gun Simulators web app. Physics lives in solver.js. */
(function () {
  "use strict";
  const { simulateSpring, simulateNomad, SPRING_DEFAULTS, NOMAD_DEFAULTS } = window.PGS;

  const FPS_PER_MPS = 3.280839895013123;

  // Parameter specs: display value = SI value * f
  const MODELS = {
    spring: {
      title: "Spring piston",
      defaults: SPRING_DEFAULTS,
      presets: { "Default / Lynx": SPRING_DEFAULTS },
      note: "Adiabatic air column between plunger and dart; no seal leakage or friction yet (the friction inputs are carried over from the Python GUI but are not used by the model).",
      groups: [
        ["Spring & plunger", [
          ["k", "Spring constant", "N/m", 1, 1, [100, 3000]],
          ["xso", "Spring precompression", "mm", 1e3, 0.1, [0, 60]],
          ["L_0", "Plunger draw length", "mm", 1e3, 0.1, [20, 200]],
          ["D_p", "Plunger diameter", "mm", 1e3, 0.01, [15, 60]],
          ["mass_p", "Plunger mass", "g", 1e3, 0.1, [10, 200]],
        ]],
        ["Dart & barrel", [
          ["D_b", "Barrel diameter", "mm", 1e3, 0.01, [5, 20]],
          ["mass_d", "Dart mass", "g", 1e3, 0.01, [0.3, 5]],
        ]],
        ["Air", [
          ["p_0", "Initial pressure", "bar", 1e-5, 0.001, [0.5, 2]],
          ["p_2", "Ambient pressure", "bar", 1e-5, 0.001, [0.5, 2]],
          ["gamma", "Adiabatic index", "", 1, 0.01, [1, 1.67]],
        ]],
        ["Friction (not used yet)", [
          ["fric1", "Static friction", "N", 1, 0.01, [0, 2], true],
          ["fric2", "Dynamic friction", "N", 1, 0.01, [0, 1], true],
        ]],
        ["Simulation", [
          ["end_time", "End time", "ms", 1e3, 0.1, [5, 100]],
          ["n_points", "Number of points", "", 1, 1, [100, 5000]],
        ]],
      ],
    },
    nomad: {
      title: "Precompressed air (Nomad)",
      defaults: NOMAD_DEFAULTS,
      presets: { "Default (Nomad)": NOMAD_DEFAULTS },
      note: "Adiabatic expansion of the reservoir (v₀ at p₀) into the expansion chamber and bore behind the projectile, so the starting pressure is p₀·(v₀/(v₀+v_exp))^γ. Static friction applies until the switch position, then dynamic friction.",
      groups: [
        ["Air", [
          ["p_0", "Reservoir pressure", "bar", 1e-5, 0.01, [1, 15]],
          ["p_2", "Ambient pressure", "bar", 1e-5, 0.001, [0, 2]],
          ["v_0", "Reservoir volume", "mL", 1e6, 0.1, [1, 100]],
          ["v_expand", "Expansion volume", "mL", 1e6, 0.1, [0, 100]],
          ["gamma", "Adiabatic index", "", 1, 0.01, [1, 1.67]],
        ]],
        ["Projectile & bore", [
          ["D", "Bore diameter", "mm", 1e3, 0.01, [5, 30]],
          ["mass", "Projectile mass", "g", 1e3, 0.01, [0.2, 10]],
        ]],
        ["Friction", [
          ["fric1", "Static friction", "N", 1, 0.01, [0, 20]],
          ["fric2", "Dynamic friction", "N", 1, 0.01, [0, 5]],
          ["fric_x", "Friction switch at", "mm", 1e3, 0.1, [0, 200]],
        ]],
        ["Simulation", [
          ["end_time", "End time", "ms", 1e3, 0.1, [1, 100]],
          ["n_points", "Number of points", "", 1, 1, [100, 5000]],
        ]],
      ],
    },
  };

  const POSITIVE = new Set(["D_b", "D_p", "D", "mass_d", "mass_p", "mass", "L_0", "v_0", "end_time", "gamma", "p_0"]);

  // ---------------------------------------------------------------- state ---
  const $ = (id) => document.getElementById(id);
  let model = "spring";
  const params = { spring: { ...SPRING_DEFAULTS }, nomad: { ...NOMAD_DEFAULTS } };
  let lastResult = null;
  let runTimer = null;

  function fmt(v, digits) {
    if (!Number.isFinite(v)) return "—";
    const a = Math.abs(v);
    if (digits != null) return v.toFixed(digits);
    if (a !== 0 && (a >= 1e5 || a < 1e-3)) return v.toExponential(3);
    if (a < 1) return v.toFixed(4);
    if (a < 100) return v.toFixed(3);
    if (a < 1000) return v.toFixed(2);
    return v.toFixed(1);
  }
  // Display a SI value in the input's units without float noise (e.g. 12.700000000000001)
  const toDisplay = (si, f) => +(si * f).toPrecision(10);

  // ---------------------------------------------------------------- form ----
  function buildForm() {
    const spec = MODELS[model];
    const form = $("params");
    form.innerHTML = "";
    for (const [legend, rows] of spec.groups) {
      const fs = document.createElement("fieldset");
      fs.innerHTML = `<legend>${legend}</legend>`;
      for (const [key, label, unit, f, step, [lo, hi], unused] of rows) {
        const row = document.createElement("div");
        row.className = "row" + (unused ? " unused" : "");
        const id = `in-${key}`;
        row.innerHTML =
          `<label for="${id}">${label}${unit ? ` <span class="unit">(${unit})</span>` : ""}</label>` +
          `<input type="number" id="${id}" data-key="${key}" data-f="${f}" step="any" inputmode="decimal" required>` +
          `<input type="range" min="${lo}" max="${hi}" step="${step}" aria-label="${label} slider">`;
        const [input, slider] = row.querySelectorAll("input");
        const dp = decimals(step);
        input.value = toDisplay(params[model][key], f);
        syncSlider(input);
        input.addEventListener("input", () => { syncSlider(input); onInput(); });
        input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); run(); } });
        slider.addEventListener("input", () => {
          input.value = +(+slider.value).toFixed(dp);
          scheduleRun();
        });
        fs.appendChild(row);
      }
      form.appendChild(fs);
    }
    const sel = $("preset");
    sel.innerHTML = `<option value="">Presets…</option>` +
      Object.keys(spec.presets).map((n) => `<option>${n}</option>`).join("");
    $("model-title").textContent = spec.title;
    $("model-note").textContent = spec.note;
  }

  const decimals = (step) => Math.max(0, -Math.floor(Math.log10(step) + 1e-9));

  // Keep a number box's slider in step with it; widen the slider if a typed value is out of range
  function syncSlider(input) {
    const slider = input.nextElementSibling;
    const v = parseFloat(input.value);
    if (!slider || !Number.isFinite(v)) return;
    if (v < +slider.min) slider.min = v;
    if (v > +slider.max) slider.max = v;
    slider.value = v;
  }

  // While a slider is dragged, run at most once per animation frame
  let rafPending = false;
  function scheduleRun() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; run(); });
  }

  function readForm() {
    const p = { ...params[model] };
    const bad = [];
    for (const input of $("params").querySelectorAll('input[type="number"]')) {
      const key = input.dataset.key;
      const v = parseFloat(input.value);
      // unchanged field -> keep the exact SI value; otherwise strip unit-conversion float noise
      let si = v === toDisplay(params[model][key], parseFloat(input.dataset.f))
        ? params[model][key] : +(v / parseFloat(input.dataset.f)).toPrecision(12);
      if (key === "n_points") si = Math.round(v);
      const ok = Number.isFinite(si) && (!POSITIVE.has(key) || si > 0) &&
        (key !== "n_points" || (si >= 2 && si <= 100000));
      input.setCustomValidity(ok ? "" : "invalid");
      if (ok) p[key] = si; else bad.push(input.parentElement.querySelector("label").textContent);
    }
    return { p, bad };
  }

  function writeForm() {
    for (const input of $("params").querySelectorAll('input[type="number"]')) {
      input.value = toDisplay(params[model][input.dataset.key], parseFloat(input.dataset.f));
      input.setCustomValidity("");
      syncSlider(input);
    }
  }

  function onInput() {
    clearTimeout(runTimer);
    runTimer = setTimeout(run, 180);
  }

  function setStatus(text, cls) {
    const s = $("status");
    s.textContent = text;
    s.className = "status" + (cls ? " " + cls : "");
  }

  // ---------------------------------------------------------------- run -----
  function run() {
    clearTimeout(runTimer);
    const { p, bad } = readForm();
    if (bad.length) { setStatus("Check: " + bad.join(", "), "err"); return; }
    params[model] = p;
    const t0 = performance.now();
    let r;
    try {
      r = model === "spring" ? simulateSpring(p) : simulateNomad(p);
    } catch (e) {
      setStatus("Simulation failed: " + e.message, "err");
      return;
    }
    lastResult = { model, r };
    const ms = (performance.now() - t0).toFixed(0);
    if (!r.sol.success) setStatus(`Solver stopped early: ${r.sol.message}`, "warn");
    else setStatus(`Solved ${r.t.length} points in ${ms} ms (${r.sol.nfev} RHS evaluations)`);
    renderSummary(r);
    renderPlots(r);
    updateHash();
  }

  // ---------------------------------------------------------------- output --
  const max = (a) => a.reduce((m, v) => (v > m ? v : m), -Infinity);
  const min = (a) => a.reduce((m, v) => (v < m ? v : m), Infinity);
  const absMax = (a) => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const last = (a) => a[a.length - 1];

  function stat(k, v, unit, sub) {
    return `<div class="stat"><div class="k">${k}</div><div class="v">${v}<small>${unit}</small></div>` +
      (sub ? `<div class="k">${sub}</div>` : "") + `</div>`;
  }

  // Projectile travel at the moment of peak velocity = barrel length that maximises muzzle velocity
  function barrelAtMax(pos, vel) {
    let iMax = 0;
    for (let i = 1; i < vel.length; i++) if (vel[i] > vel[iMax]) iMax = i;
    const x = pos[iMax];
    const sub = iMax === vel.length - 1
      ? "still accelerating at end time: increase End time"
      : fmt(x / 0.0254, 2) + " in";
    return stat("Barrel length at max fps", fmt(x * 1e3, 1), "mm", sub);
  }

  function renderSummary(r) {
    let html;
    if (lastResult.model === "spring") {
      html = [
        stat("Max dart velocity", fmt(max(r.dVel) * FPS_PER_MPS, 1), "fps", fmt(max(r.dVel), 2) + " m/s"),
        barrelAtMax(r.dPos, r.dVel),
        stat("Max plunger velocity", fmt(absMax(r.pVel) * FPS_PER_MPS, 1), "fps"),
        stat("Final plunger position", fmt(last(r.pPos) * 1e3, 1), "mm"),
        stat("Peak pressure", fmt(max(r.press) * 1e-5, 3), "bar"),
        stat("Min pressure", fmt(min(r.press) * 1e-5, 3), "bar"),
        stat("Final volume", fmt(last(r.vol) * 1e6, 2), "mL", "max " + fmt(max(r.vol) * 1e6, 2) + " mL"),
      ];
    } else {
      html = [
        stat("Max velocity", fmt(max(r.vel) * FPS_PER_MPS, 1), "fps", fmt(max(r.vel), 2) + " m/s"),
        barrelAtMax(r.pos, r.vel),
        stat("Start pressure", fmt(r.press[0] * 1e-5, 3), "bar", "after expansion"),
        stat("Min pressure", fmt(min(r.press) * 1e-5, 3), "bar"),
        stat("Final volume", fmt(last(r.vol) * 1e6, 2), "mL"),
      ];
    }
    $("summary").innerHTML = html.join("");
  }

  function plotDefs(r) {
    const ms = Array.from(r.t, (v) => v * 1e3);
    const mm = (a) => Array.from(a, (v) => v * 1e3);
    const fps = (a) => Array.from(a, (v) => v * FPS_PER_MPS);
    const bar = (a) => Array.from(a, (v) => v * 1e-5);
    const ml = (a) => Array.from(a, (v) => v * 1e6);
    const T = ["Time", "ms"];
    if (lastResult.model === "spring") {
      const dPos = mm(r.dPos), pPos = mm(r.pPos), p = bar(r.press);
      return [
        ["Dart position", T, ms, ["Position", "mm"], dPos, 0, true],
        ["Dart velocity", T, ms, ["Velocity", "fps"], fps(r.dVel), 1, true],
        ["Dart velocity vs dart position", ["Dart position", "mm"], dPos, ["Velocity", "fps"], fps(r.dVel), 2],
        ["Plunger position", T, ms, ["Position", "mm"], pPos, 3, true],
        ["Plunger velocity", T, ms, ["Velocity", "fps"], fps(r.pVel), 4, true],
        ["Plunger position vs dart position", ["Dart position", "mm"], dPos, ["Plunger position", "mm"], pPos, 5],
        ["System pressure", T, ms, ["Pressure", "bar"], p, 6, true],
        ["System volume", T, ms, ["Volume", "mL"], ml(r.vol), 7, true],
        ["Pressure vs dart position", ["Dart position", "mm"], dPos, ["Pressure", "bar"], p, 0],
      ];
    }
    const pos = mm(r.pos), p = bar(r.press);
    return [
      ["Position", T, ms, ["Position", "mm"], pos, 0, true],
      ["Velocity", T, ms, ["Velocity", "fps"], fps(r.vel), 1, true],
      ["Velocity vs position", ["Position", "mm"], pos, ["Velocity", "fps"], fps(r.vel), 2],
      ["Pressure", T, ms, ["Pressure", "bar"], p, 6, true],
      ["Volume", T, ms, ["Volume", "mL"], ml(r.vol), 7, true],
      ["Pressure vs position", ["Position", "mm"], pos, ["Pressure", "bar"], p, 0],
    ];
  }

  // One distinct color per chart (each chart has a single series)
  const SERIES = ["#2563eb", "#dc2626", "#7c3aed", "#059669", "#db2777", "#a16207", "#0891b2", "#ea580c"];

  function renderPlots(r) {
    const css = getComputedStyle(document.documentElement);
    const c = (n) => css.getPropertyValue(n).trim();
    const defs = plotDefs(r);
    const host = $("plots");
    while (host.children.length > defs.length) host.lastChild.remove();
    while (host.children.length < defs.length) {
      const d = document.createElement("div");
      d.className = "plot";
      host.appendChild(d);
    }
    defs.forEach(([title, [xl, xu], x, [yl, yu], y, colorIdx, isTime], i) => {
      const trace = {
        x, y, type: "scatter",
        mode: "lines", line: { color: SERIES[colorIdx % SERIES.length], width: 2.5 },
        hovertemplate: `${xl}: %{x:.4~g} ${xu}<br>${yl}: %{y:.4~g} ${yu}<extra></extra>`,
      };
      const yMin = min(y);
      const layout = {
        title: { text: title, font: { size: 14, color: c("--text") }, x: 0.02, xanchor: "left", y: 0.96 },
        margin: { l: 58, r: 14, t: 38, b: 44 },
        paper_bgcolor: c("--surface"), plot_bgcolor: c("--surface"),
        font: { color: c("--muted"), size: 11 },
        xaxis: {
          title: { text: `${xl} (${xu})`, standoff: 6 }, gridcolor: c("--grid"), zeroline: false,
          range: isTime ? [0, lastResult.r.params.end_time * 1e3] : undefined, nticks: 6,
        },
        yaxis: {
          title: { text: `${yl} (${yu})`, standoff: 4 }, gridcolor: c("--grid"), zeroline: false,
          rangemode: yMin >= 0 ? "tozero" : "normal", exponentformat: "none",
        },
        hoverlabel: { bgcolor: c("--surface"), bordercolor: c("--border"), font: { color: c("--text") } },
        showlegend: false,
      };
      Plotly.react(host.children[i], [trace], layout, {
        responsive: true, displaylogo: false,
        modeBarButtonsToRemove: ["select2d", "lasso2d", "autoScale2d"],
        toImageButtonOptions: { filename: title.toLowerCase().replace(/\W+/g, "_") },
      });
    });
  }

  // ---------------------------------------------------------------- I/O -----
  function download(name, text, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function applyParams(m, obj) {
    const d = MODELS[m].defaults;
    const p = { ...d };
    for (const k of Object.keys(d)) if (Number.isFinite(+obj[k])) p[k] = +obj[k];
    params[m] = p;
  }

  function updateHash() {
    const q = new URLSearchParams({ m: model });
    const d = MODELS[model].defaults;
    for (const [k, v] of Object.entries(params[model])) {
      if (Math.abs(v - d[k]) > 1e-12 * Math.abs(d[k])) q.set(k, String(v));
    }
    history.replaceState(null, "", "#" + q.toString());
  }

  // ------------------------------------------------------- BlasterSim ----
  // Ben Trettel's BlasterSim (blastersim/, WebAssembly) is embedded as two extra tabs.
  const BS_MODES = { "bs-springer": "springer", "bs-pneumatic": "pneumatic" };
  let bsTab = null;

  function setTabs(m) {
    for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.model === m));
  }

  function showBlasterSim(tab) {
    bsTab = tab;
    setTabs(tab);
    $("bs-view").hidden = false;
    document.querySelector("main.layout").hidden = true;
    const frame = $("bs-frame");
    if (!frame.src) frame.src = "blastersim/?embed&mode=" + BS_MODES[tab];
    else frame.contentWindow.postMessage({ type: "blastersim-mode", mode: BS_MODES[tab] }, "*");
    history.replaceState(null, "", "#m=" + tab);
  }

  window.addEventListener("message", (e) => {
    const frame = $("bs-frame");
    if (e.source !== frame.contentWindow || !e.data || e.data.source !== "blastersim") return;
    if (e.data.type === "height") frame.style.height = Math.max(400, e.data.height) + "px";
    // BlasterSim switches mode itself when you load an example or .nml file of the other kind.
    if (e.data.type === "mode" && bsTab) {
      const tab = "bs-" + e.data.mode;
      if (tab in BS_MODES && tab !== bsTab) { bsTab = tab; setTabs(tab); history.replaceState(null, "", "#m=" + tab); }
    }
  });

  function readHash() {
    const q = new URLSearchParams(location.hash.slice(1));
    const m = q.get("m");
    if (m in BS_MODES) { bsTab = m; return; }
    if (!MODELS[m]) return;
    model = m;
    const obj = {};
    for (const [k, v] of q) obj[k] = v;
    applyParams(m, obj);
  }

  function selectModel(m) {
    if (m in BS_MODES) { showBlasterSim(m); return; }
    if (bsTab) {
      bsTab = null;
      $("bs-view").hidden = true;
      document.querySelector("main.layout").hidden = false;
      history.replaceState(null, "", location.pathname + location.search);
    }
    model = m;
    setTabs(m);
    buildForm();
    run();
  }

  // ---------------------------------------------------------------- wire ----
  function init() {
    readHash();
    for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => selectModel(b.dataset.model));

    $("reset").addEventListener("click", () => { params[model] = { ...MODELS[model].defaults }; writeForm(); run(); });
    $("preset").addEventListener("change", (e) => {
      const p = MODELS[model].presets[e.target.value];
      if (p) { params[model] = { ...MODELS[model].defaults, ...p }; writeForm(); run(); }
      e.target.value = "";
    });
    $("save").addEventListener("click", () => {
      download(`${model}-parameters.json`, JSON.stringify({ model, units: "SI", params: params[model] }, null, 2), "application/json");
    });
    $("load-file").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      e.target.value = "";
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        const m = MODELS[data.model] ? data.model : model;
        applyParams(m, data.params || data);
        selectModel(m);
        setStatus(`Loaded ${file.name}`);
      } catch (err) {
        setStatus("Could not read " + file.name + ": " + err.message, "err");
      }
    });
    $("share").addEventListener("click", async () => {
      updateHash();
      try { await navigator.clipboard.writeText(location.href); setStatus("Link copied to clipboard"); }
      catch { setStatus("Copy the URL from the address bar to share these settings", "warn"); }
    });
    $("csv").addEventListener("click", () => {
      if (!lastResult) return;
      const r = lastResult.r;
      let cols;
      if (lastResult.model === "spring") {
        cols = [["time_s", r.t], ["dart_pos_m", r.dPos], ["dart_vel_mps", r.dVel], ["plunger_pos_m", r.pPos],
          ["plunger_vel_mps", r.pVel], ["pressure_pa", r.press], ["volume_m3", r.vol], ["spring_force_n", r.spring]];
      } else {
        cols = [["time_s", r.t], ["pos_m", r.pos], ["vel_mps", r.vel], ["pressure_pa", r.press], ["volume_m3", r.vol]];
      }
      const lines = [cols.map((c) => c[0]).join(",")];
      for (let i = 0; i < r.t.length; i++) lines.push(cols.map((c) => c[1][i]).join(","));
      download(`${lastResult.model}-results.csv`, lines.join("\n"), "text/csv");
    });
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => lastResult && renderPlots(lastResult.r));

    const startTab = bsTab;  // from the URL, e.g. #m=bs-springer
    bsTab = null;
    selectModel(startTab || model);
  }

  if (window.Plotly) init();
  else window.addEventListener("load", init);
})();
