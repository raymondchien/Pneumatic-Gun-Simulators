/* Browser UI for BlasterSim. All physics runs in the real BlasterSim code: WebAssembly in the browser,
 * or the native binary via server.py. `?embed` hides the header so a host page can supply the tabs
 * (it then talks to the host with postMessage: mode changes and content height); `?mode=` picks the mode. */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const QUERY = new URLSearchParams(location.search);
  const EMBED = QUERY.has("embed") && window.parent !== window;
  const toHost = (msg) => { if (EMBED) window.parent.postMessage(Object.assign({ source: "blastersim" }, msg), "*"); };
  const FPS = 3.280839895013123;
  const COLLAPSED = new Set(["Advanced", "Measured velocity (optional, for comparison)"]);
  // Fallback slider maxima when a value is 0, by unit
  const UNIT_SPAN = { mm: 50, g: 10, kPa: 20, mL: 50, "N/m": 1000, K: 400, ms: 20 };

  let schema = null, examples = [], version = "";
  let mode = "springer";
  const values = { springer: {}, pneumatic: {} };
  let vunit = "mps", sensKey = "v_muzzle";
  let last = null;            // last successful result
  let backend = null, runSeq = 0, debounce = null;

  const vars = () => schema[mode].variables;
  const varByName = (n) => vars().find((v) => v.name === n);

  // ------------------------------------------------------------ storage ----
  function saveLocal() {
    try { localStorage.setItem("blastersim-web", JSON.stringify({ mode, values, vunit })); } catch { /* ignore */ }
  }
  function loadLocal() {
    try { return JSON.parse(localStorage.getItem("blastersim-web") || "null"); } catch { return null; }
  }

  // ------------------------------------------------------------ helpers ----
  function fmt(v, d) {
    if (v == null || !Number.isFinite(v)) return "—";
    if (d != null) return v.toFixed(d);
    const a = Math.abs(v);
    if (a !== 0 && (a >= 1e5 || a < 1e-3)) return v.toExponential(3);
    return a < 10 ? v.toFixed(3) : a < 1000 ? v.toFixed(2) : v.toFixed(0);
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function niceCeil(x) {
    const p = 10 ** Math.floor(Math.log10(x));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= x) return m * p;
    return 10 * p;
  }
  function setStatus(text, cls) { const s = $("status"); s.textContent = text; s.className = "status" + (cls ? " " + cls : ""); }

  // ------------------------------------------------------------ form -------
  function buildExamples() {
    const sel = $("example");
    const groups = { springer: [], pneumatic: [] };
    examples.forEach((e, i) => groups[e.mode].push(`<option value="${i}">${esc(e.name)}</option>`));
    sel.innerHTML = `<option value="">Load an example…</option>` +
      `<optgroup label="Springer">${groups.springer.join("")}</optgroup>` +
      `<optgroup label="Pneumatic">${groups.pneumatic.join("")}</optgroup>`;
  }

  function sliderRange(v, value) {
    const lo = v.lower ?? 0;
    let hi = v.upper;
    if (hi == null) hi = value > 0 ? niceCeil(value * 2.5) : (UNIT_SPAN[v.unit] ?? 10);
    return [lo, hi, 10 ** Math.floor(Math.log10((hi - lo) / 200))];
  }

  function buildForm() {
    const form = $("params");
    form.innerHTML = "";
    for (const sec of schema[mode].sections) {
      const anySet = sec.variables.some((n) => values[mode][n] != null && values[mode][n] !== "");
      let box;
      if (COLLAPSED.has(sec.title)) {
        box = document.createElement("details");
        box.className = "adv";
        box.open = anySet && sec.title !== "Advanced";
        box.innerHTML = `<summary>${esc(sec.title)}</summary>`;
      } else {
        box = document.createElement("fieldset");
        box.innerHTML = `<legend>${esc(sec.title)}</legend>`;
      }
      for (const name of sec.variables) box.appendChild(buildRow(varByName(name)));
      form.appendChild(box);
    }
  }

  function buildRow(v) {
    const row = document.createElement("div");
    row.className = "row";
    const id = `in-${v.name}`;
    const cur = values[mode][v.name];
    const label = `<label for="${id}" title="${esc(v.description + (v.detail ? " " + v.detail : ""))}">` +
      `<code>${esc(v.name)}</code>${v.unit ? ` <span class="unit">(${esc(v.unit)})</span>` : ""}` +
      `${v.required ? "" : ` <span class="opt">optional</span>`}</label>`;
    if (v.kind === "logical") {
      row.innerHTML = label + `<input type="checkbox" id="${id}">`;
      const cb = row.querySelector("input");
      cb.checked = cur == null ? true : !!cur;
      cb.addEventListener("change", () => { values[mode][v.name] = cb.checked; changed(); });
      return row;
    }
    row.innerHTML = label + `<input type="number" id="${id}" step="any" inputmode="decimal"` +
      `${v.required ? " required" : ` placeholder="default"`}${v.lower != null && !v.lower_strict ? ` min="${v.lower}"` : ""}` +
      `${v.upper != null ? ` max="${v.upper}"` : ""}>`;
    const input = row.querySelector("input");
    input.value = cur == null ? "" : cur;
    input.addEventListener("input", () => {
      const s = input.value.trim();
      values[mode][v.name] = s === "" ? null : Number(s);
      syncSlider(input);
      changed(450);
    });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); run(); } });

    if (v.required && v.kind === "real") {
      const [lo, hi, step] = sliderRange(v, Number(cur) || 0);
      const slider = document.createElement("input");
      Object.assign(slider, { type: "range", min: lo, max: hi, step });
      slider.setAttribute("aria-label", `${v.name} slider`);
      slider.addEventListener("input", () => {
        const dp = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
        input.value = +(+slider.value).toFixed(dp);
        values[mode][v.name] = Number(input.value);
        changed(250);
      });
      row.appendChild(slider);
      syncSlider(input);
    }
    return row;
  }

  function syncSlider(input) {
    const slider = input.nextElementSibling;
    if (!slider || slider.type !== "range") return;
    const v = parseFloat(input.value);
    if (!Number.isFinite(v)) return;
    if (v < +slider.min) slider.min = v;
    if (v > +slider.max) slider.max = v;
    slider.value = v;
  }

  function changed(delay) {
    saveLocal();
    $("results").classList.add("stale");
    if (!$("auto").checked) { setStatus("Inputs changed. Press Run.", "warn"); return; }
    clearTimeout(debounce);
    // In-browser runs take ~2 s, so wait a little longer for typing/dragging to settle.
    debounce = setTimeout(run, Math.max(delay ?? 300, backend.debounce));
  }

  function selectMode(m, rerun = true) {
    mode = m;
    for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.mode === m));
    buildForm();
    saveLocal();
    toHost({ type: "mode", mode: m });
    if (rerun) run();
  }

  // ------------------------------------------------------------ run --------
  async function run() {
    clearTimeout(debounce);
    const runMode = mode;
    const vals = {};
    for (const [k, v] of Object.entries(values[mode])) if (v != null && v !== "" && varByName(k)) vals[k] = v;
    setStatus(backend.kind === "wasm" ? "Running BlasterSim in your browser…" : "Running BlasterSim…", "busy");
    const t0 = performance.now();
    const ticket = ++runSeq;
    let res;
    try {
      res = await backend.run(runMode, vals);
    } catch (e) {
      if (e.name === "AbortError" || ticket !== runSeq) return;
      setStatus(e.message, "err");
      showErrors(null);
      return;
    }
    if (ticket !== runSeq) return; // a newer run was started meanwhile
    const secs = ((performance.now() - t0) / 1000).toFixed(2);
    res.mode = runMode;
    res.values = vals;
    if (res.ok && res.v_muzzle != null) {
      last = res;
      showErrors(null);
      setStatus(`Simulated in ${secs} s`);
      $("results").classList.remove("stale");
      render();
    } else {
      setStatus(`BlasterSim did not finish the shot (exit code ${res.exit_code}). Results below are from the last successful run.`, "err");
      showErrors(res);
    }
  }

  function showErrors(res) {
    const box = $("errors");
    if (!res) { box.hidden = true; return; }
    const out = (res.stdout || "").trim().split("\n").slice(-6).join("\n");
    box.textContent = [(res.stderr || "").trim(), out ? "--- output ---\n" + out : ""].filter(Boolean).join("\n\n");
    box.hidden = false;
  }

  // ------------------------------------------------------------ output -----
  function col(res, name) {
    if (!res.csv) return null;
    const i = res.csv.columns.indexOf(name);
    return i < 0 ? null : res.csv.data[i];
  }
  const vconv = (a) => (vunit === "fps" ? a.map((v) => v * FPS) : a);
  const vlabel = () => (vunit === "fps" ? "fps" : "m/s");
  const other = (res) => (res.mode === "springer" ? "plunger tube" : "chamber");

  function stat(k, v, unit, sub) {
    return `<div class="stat"><div class="k">${k}</div><div class="v">${v}<small>${unit}</small></div>` +
      (sub ? `<div class="k">${sub}</div>` : "") + `</div>`;
  }

  function renderSummary(res) {
    const cards = [
      stat("Muzzle velocity", fmt(res.v_muzzle * (vunit === "fps" ? FPS : 1), 1), vlabel(),
        vunit === "fps" ? fmt(res.v_muzzle, 2) + " m/s" : fmt(res.v_muzzle * FPS, 1) + " fps"),
      stat("Efficiency", fmt(res.eta, 1), "%"),
    ];
    const x = col(res, "x (m, barrel)"), xd = col(res, "x_dot (m/s, barrel)"), t = col(res, "t (ms)");
    if (x && xd) {
      let iMax = 0;
      for (let i = 1; i < xd.length; i++) if (xd[i] > xd[iMax]) iMax = i;
      const atExit = iMax >= xd.length - 2 || xd[iMax] <= res.v_muzzle * 1.0005;
      const lTravel = res.values.l_travel;
      cards.push(atExit
        ? stat("Optimal barrel length", "≥ " + fmt(lTravel, 0), "mm",
          "still accelerating at the muzzle: a longer barrel would be faster")
        : stat("Barrel length at peak velocity", "≈ " + fmt(x[iMax] * 1e3, 0), "mm",
          `peak ${fmt(xd[iMax] * (vunit === "fps" ? FPS : 1), 1)} ${vlabel()} · ${fmt(x[iMax] / 0.0254, 1)} in`));
    }
    if (t) cards.push(stat("Shot time", fmt(t[t.length - 1], 2), "ms", "until projectile exits"));
    const p = col(res, `p (kPa, absolute, ${other(res)})`);
    if (p) cards.push(stat(`Peak ${other(res)} pressure`, fmt(Math.max(...p), 0), "kPa", "absolute"));
    const meas = res.values.actual_v_muzzle;
    if (meas > 0) {
      const err = (res.v_muzzle - meas) / meas * 100;
      cards.push(stat("Measured velocity", fmt(meas * (vunit === "fps" ? FPS : 1), 1), vlabel(),
        `simulation is ${err >= 0 ? "+" : ""}${fmt(err, 1)}% off`));
    }
    $("summary").innerHTML = cards.join("");
  }

  function perUnit(u) {
    const d = (u.split("/(")[1] || "").replace(/\)$/, "");
    return !d || d === "1" ? "+1.0 (dimensionless)" : d;
  }

  function renderSens(res) {
    const rows = res.sensitivities[sensKey].filter((s) => s.value !== 0);
    const hidden = res.sensitivities[sensKey].length - rows.length;
    rows.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    const maxAbs = Math.max(...rows.map((s) => Math.abs(s.value)), 1e-12);
    const css = getComputedStyle(document.documentElement);
    const good = css.getPropertyValue("--good").trim(), bad = css.getPropertyValue("--bad").trim();
    const unitLabel = sensKey === "v_muzzle" ? "m/s" : "%";
    $("sens").innerHTML = rows.map((s) => {
      const w = Math.abs(s.value) / maxAbs * 50;
      const left = s.value >= 0 ? 50 : 50 - w;
      const v = varByName(s.variable);
      return `<div class="name" title="${esc(v ? v.description : "")}">${esc(s.variable)}</div>` +
        `<div class="bar"><span class="axis"></span><span style="left:${left}%;width:${w}%;background:${s.value >= 0 ? good : bad}"></span></div>` +
        `<div class="val"><b>${s.value > 0 ? "+" : ""}${fmt(s.value)}</b> ${esc(unitLabel)} per ${esc(perUnit(s.unit))}</div>`;
    }).join("") + (hidden ? `<div class="val" style="grid-column:1/-1;text-align:left">${hidden} input(s) with zero sensitivity not shown</div>` : "");
  }

  const SERIES = ["#2563eb", "#dc2626", "#059669", "#7c3aed", "#db2777", "#a16207", "#0891b2", "#ea580c"];

  function layoutFor(title, xt, yt, extra) {
    const css = getComputedStyle(document.documentElement);
    const c = (n) => css.getPropertyValue(n).trim();
    return Object.assign({
      title: { text: title, font: { size: 14, color: c("--text") }, x: 0.02, xanchor: "left", y: 0.96 },
      margin: { l: 58, r: 14, t: 38, b: 44 },
      paper_bgcolor: c("--surface"), plot_bgcolor: c("--surface"),
      font: { color: c("--muted"), size: 11 },
      xaxis: { title: { text: xt, standoff: 6 }, gridcolor: c("--grid"), zeroline: false, nticks: 6 },
      yaxis: { title: { text: yt, standoff: 4 }, gridcolor: c("--grid"), zeroline: false },
      hoverlabel: { bgcolor: c("--surface"), bordercolor: c("--border"), font: { color: c("--text") } },
      legend: { orientation: "h", x: 0, y: -0.22, font: { size: 11 } },
      showlegend: false, hovermode: "closest",
    }, extra || {});
  }
  const line = (x, y, name, i, extra) => Object.assign({ x, y, name, type: "scatter", mode: "lines",
    line: { color: SERIES[i % SERIES.length], width: 2.2 } }, extra || {});
  const CONFIG = { responsive: true, displaylogo: false, modeBarButtonsToRemove: ["select2d", "lasso2d", "autoScale2d"] };

  function plotDefs(res) {
    const t = col(res, "t (ms)");
    const o = other(res);
    const mm = (a) => a && a.map((v) => v * 1e3);
    const defs = [];
    const xd = col(res, "x_dot (m/s, barrel)"), xb = col(res, "x (m, barrel)");
    if (xd) defs.push(["Projectile velocity", "Time (ms)", `Velocity (${vlabel()})`, [line(t, vconv(xd), "projectile", 0)]]);
    if (xd && xb) defs.push(["Velocity along the barrel", "Projectile travel (mm)", `Velocity (${vlabel()})`, [line(mm(xb), vconv(xd), "projectile", 2)]]);
    const pb = col(res, "p (kPa, absolute, barrel)"), po = col(res, `p (kPa, absolute, ${o})`);
    if (pb) defs.push(["Pressure (absolute)", "Time (ms)", "Pressure (kPa)",
      [line(t, pb, "barrel", 0), po && line(t, po, o, 1)].filter(Boolean), { showlegend: true, hovermode: "x unified" }]);
    const Tb = col(res, "temp (K, barrel)"), To = col(res, `temp (K, ${o})`);
    if (Tb) defs.push(["Gas temperature", "Time (ms)", "Temperature (K)",
      [line(t, Tb, "barrel", 0), To && line(t, To, o, 1)].filter(Boolean), { showlegend: true, hovermode: "x unified" }]);
    if (res.mode === "springer") {
      const xp = col(res, "x (m, plunger tube)"), vp = col(res, "x_dot (m/s, plunger tube)");
      if (xp) defs.push(["Plunger", "Time (ms)", "Distance from end of tube (mm)",
        [line(t, mm(xp), "position", 3), vp && line(t, vconv(vp.map((v) => -v)), `speed (${vlabel()})`, 4, { yaxis: "y2" })].filter(Boolean),
        { showlegend: true, hovermode: "x unified", margin: { l: 58, r: 52, t: 38, b: 44 },
          yaxis2: { title: { text: `Speed (${vlabel()})`, standoff: 4 }, overlaying: "y", side: "right", showgrid: false } }]);
    } else {
      const mb = col(res, "m_k (mg, dry air, barrel)"), mc = col(res, "m_k (mg, dry air, chamber)");
      if (mb && mc) defs.push(["Air mass", "Time (ms)", "Mass (mg)",
        [line(t, mc, "chamber", 1), line(t, mb, "barrel", 0)], { showlegend: true, hovermode: "x unified" }]);
    }
    const energy = [
      [`e_s (J, ${o})`, "spring energy"], ["e_k (J, barrel)", "projectile KE"], [`e_k (J, ${o})`, "plunger KE"],
      ["e_f (J, barrel)", "projectile friction"], [`e_f (J, ${o})`, "plunger friction"],
      ["e_m (J, barrel)", "impact loss (barrel)"], [`e_m (J, ${o})`, "plunger impact loss"],
    ].map(([c, n], i) => { const d = col(res, c); return d && d.some((v) => Math.abs(v) > 1e-9) ? line(t, d, n, i) : null; })
      .filter(Boolean);
    if (energy.length) defs.push(["Energy", "Time (ms)", "Energy (J)", energy, { showlegend: true, hovermode: "x unified" }]);
    return defs;
  }

  function renderPlots(res) {
    const defs = plotDefs(res);
    const host = $("plots");
    while (host.children.length > defs.length) { Plotly.purge(host.lastChild); host.lastChild.remove(); }
    while (host.children.length < defs.length) { const d = document.createElement("div"); d.className = "plot"; host.appendChild(d); }
    defs.forEach(([title, xt, yt, traces, extra], i) => Plotly.react(host.children[i], traces, layoutFor(title, xt, yt, extra),
      Object.assign({ toImageButtonOptions: { filename: title.toLowerCase().replace(/\W+/g, "_") } }, CONFIG)));
  }

  function fillPickers(res) {
    const cols = res.csv ? res.csv.columns : [];
    const cx = $("cx"), cy = $("cy");
    const keep = [cx.value, cy.value];
    const opts = cols.map((c, i) => `<option value="${i}">${esc(c)}</option>`).join("");
    cx.innerHTML = opts; cy.innerHTML = opts;
    const find = (n) => String(Math.max(0, cols.indexOf(n)));
    cx.value = keep[0] && +keep[0] < cols.length ? keep[0] : find("t (ms)");
    cy.value = keep[1] && +keep[1] < cols.length ? keep[1] : find("x_dot (m/s, barrel)");
  }

  function renderCustom(res) {
    if (!res.csv) return;
    const xi = +$("cx").value, yi = +$("cy").value;
    const cols = res.csv.columns;
    const conv = (i) => (vunit === "fps" && /\(m\/s/.test(cols[i]) ? vconv(res.csv.data[i]) : res.csv.data[i]);
    const lbl = (i) => (vunit === "fps" && /\(m\/s/.test(cols[i]) ? cols[i].replace("m/s", "fps") : cols[i]);
    Plotly.react($("custom"), [line(conv(xi), conv(yi), cols[yi], 5)], layoutFor("", lbl(xi), lbl(yi),
      { margin: { l: 64, r: 14, t: 12, b: 44 } }), CONFIG);
  }

  function render() {
    if (!last) return;
    renderSummary(last);
    renderSens(last);
    renderPlots(last);
    fillPickers(last);
    renderCustom(last);
  }

  // ------------------------------------------------------------ files ------
  function download(name, text, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function namelistText() {
    const lines = [`&${mode}`];
    for (const sec of schema[mode].sections) {
      const set = sec.variables.filter((n) => values[mode][n] != null && values[mode][n] !== "");
      if (!set.length) continue;
      lines.push(`! ${sec.title.toLowerCase()}`);
      for (const n of set) {
        const v = varByName(n), val = values[mode][n];
        const s = v.kind === "logical" ? (val ? ".true." : ".false.") : String(val);
        lines.push(`${n.padEnd(14)} = ${s}${v.unit ? ` ! ${v.unit}` : ""}`);
      }
      lines.push("");
    }
    lines.push("/", "");
    return lines.join("\n");
  }

  async function loadNml(text, label) {
    let res;
    try { res = await backend.parse(text); } catch (e) { setStatus(`Could not read ${label}: ${e.message}`, "err"); return; }
    values[res.mode] = res.values;
    selectMode(res.mode);
    if (res.ignored.length) setStatus(`Loaded ${label}; ignored unknown entries: ${res.ignored.join(", ")}`, "warn");
  }

  // ------------------------------------------------------------ init -------
  async function init() {
    backend = await window.BlasterSimBackend.connect();
    const data = backend.data;
    schema = data.schema; examples = data.examples; version = data.version;
    $("version").textContent = version;
    $("engine").textContent = backend.label;
    buildExamples();

    for (const m of ["springer", "pneumatic"]) {
      const ex = examples.find((e) => e.name === `${m}-example`) || examples.find((e) => e.mode === m);
      values[m] = ex ? { ...ex.values } : {};
    }
    const saved = loadLocal();
    if (saved && saved.values) {
      for (const m of ["springer", "pneumatic"]) if (saved.values[m] && Object.keys(saved.values[m]).length) values[m] = saved.values[m];
      if (saved.mode in values) mode = saved.mode;
      if (saved.vunit) vunit = saved.vunit;
    }
    if (QUERY.get("mode") in values) mode = QUERY.get("mode");
    for (const b of document.querySelectorAll("[data-vunit]")) b.setAttribute("aria-pressed", String(b.dataset.vunit === vunit));
    if (EMBED) {
      window.addEventListener("message", (e) => {
        if (e.source === window.parent && e.data && e.data.type === "blastersim-mode" && e.data.mode in values && e.data.mode !== mode) {
          selectMode(e.data.mode);
        }
      });
      const report = () => toHost({ type: "height", height: Math.ceil(document.body.getBoundingClientRect().height) });
      new ResizeObserver(report).observe(document.body);
    }

    for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => selectMode(b.dataset.mode));
    $("example").addEventListener("change", (e) => {
      const ex = examples[+e.target.value];
      e.target.value = "";
      if (!ex) return;
      values[ex.mode] = { ...ex.values };
      selectMode(ex.mode);
    });
    $("run").addEventListener("click", run);
    $("auto").addEventListener("change", () => { if ($("auto").checked) run(); });
    $("save-nml").addEventListener("click", () => download(`${mode}.nml`, namelistText(), "text/plain"));
    $("load-file").addEventListener("change", async (e) => {
      const f = e.target.files[0];
      e.target.value = "";
      if (f) loadNml(await f.text(), f.name);
    });
    for (const b of document.querySelectorAll("[data-sens]")) b.addEventListener("click", () => {
      sensKey = b.dataset.sens;
      for (const o of document.querySelectorAll("[data-sens]")) o.setAttribute("aria-pressed", String(o === b));
      if (last) renderSens(last);
    });
    for (const b of document.querySelectorAll("[data-vunit]")) b.addEventListener("click", () => {
      vunit = b.dataset.vunit;
      for (const o of document.querySelectorAll("[data-vunit]")) o.setAttribute("aria-pressed", String(o === b));
      saveLocal();
      render();
    });
    $("cx").addEventListener("change", () => last && renderCustom(last));
    $("cy").addEventListener("change", () => last && renderCustom(last));
    $("dl-csv").addEventListener("click", () => last && last.csv_text && download(`${last.mode}.csv`, last.csv_text, "text/csv"));
    $("dl-log").addEventListener("click", () => last && download(`${last.mode}.log`,
      last.input_nml + "\n" + last.stdout + (last.stderr ? "\n" + last.stderr : ""), "text/plain"));
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", render);

    selectMode(mode);
  }

  if (EMBED) document.documentElement.classList.add("embed");
  init().catch((e) => setStatus("Could not start BlasterSim: " + e.message, "err"));
})();
