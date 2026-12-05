/* Two ways to run BlasterSim, with the same result shape:
 *   - "server": the local Python server (server.py) runs the native gfortran binary (fastest).
 *   - "wasm":   everything in the browser via WebAssembly (works on GitHub Pages, no install).
 * The page tries the server first and falls back to WebAssembly. */
(function () {
  "use strict";

  const SENS_RE = /^\s*d\((v_muzzle|eta)\)\/d\(([^)]*)\):\s*(\S+)\s*\(([^)]*)\)\/\(([^)]*)\)/;
  const MAIN_RE = /^\s*(v_muzzle|eta):\s*(\S+)/;

  function parseStdout(text) {
    const out = { v_muzzle: null, eta: null, sensitivities: { v_muzzle: [], eta: [] } };
    for (const line of (text || "").split("\n")) {
      let m = SENS_RE.exec(line);
      if (m) {
        out.sensitivities[m[1]].push({ variable: m[2], value: parseFloat(m[3]), unit: `(${m[4]})/(${m[5]})` });
        continue;
      }
      m = MAIN_RE.exec(line);
      if (m) out[m[1]] = parseFloat(m[2]);
    }
    return out;
  }

  function splitCsvLine(line) {
    const cells = [];
    let cur = "", quote = false;
    for (const ch of line) {
      if (ch === '"') quote = !quote;
      else if (ch === "," && !quote) { cells.push(cur); cur = ""; }
      else cur += ch;
    }
    cells.push(cur);
    return cells;
  }

  function parseCsv(text) {
    if (!text) return null;
    const lines = text.split(/\r?\n/).filter((l) => l.length);
    if (!lines.length) return null;
    const header = splitCsvLine(lines[0]);
    const data = header.map(() => []);
    for (let r = 1; r < lines.length; r++) {
      const cells = lines[r].split(",");
      for (let i = 0; i < header.length; i++) {
        const v = parseFloat(cells[i]);
        data[i].push(Number.isFinite(v) ? v : null);
      }
    }
    return { columns: header, data };
  }

  function stripComment(line) {
    let quote = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote) { if (ch === quote) quote = null; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "!") return line.slice(0, i).trim();
    }
    return line.trim();
  }

  function parseNamelistGroups(text) {
    const groups = [];
    let cur = null, name = null;
    for (const raw of text.split(/\r?\n/)) {
      const line = stripComment(raw);
      if (!line) continue;
      if (line.startsWith("&")) { name = line.slice(1).split(/\s+/)[0].toLowerCase(); cur = {}; continue; }
      if (line === "/" && cur) { groups.push([name, cur]); cur = null; continue; }
      if (cur && line.includes("=")) {
        const i = line.indexOf("=");
        cur[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim().replace(/,$/, "");
      }
    }
    return groups;
  }

  function coerce(v, raw) {
    raw = String(raw).trim().replace(/^["']|["']$/g, "");
    if (v.kind === "logical") return /^(\.true\.|t|true|\.t\.)$/i.test(raw);
    const x = parseFloat(raw.replace(/[dD]/, "e"));
    if (!Number.isFinite(x)) throw new Error(`bad number for ${v.name}`);
    return v.kind === "integer" ? Math.trunc(x) : x;
  }

  function formatValue(v, value) {
    if (v.kind === "logical") {
      if (typeof value !== "boolean") throw new Error(`${v.name} must be true/false`);
      return value ? ".true." : ".false.";
    }
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${v.name} must be a finite number`);
    if (v.kind === "integer") {
      if (!Number.isInteger(value)) throw new Error(`${v.name} must be an integer`);
      return String(value);
    }
    const s = String(value);
    return /[.eE]/.test(s) ? s : s + ".0";
  }

  function buildNamelist(schema, mode, values) {
    if (!schema[mode]) throw new Error(`unknown mode ${mode}`);
    const known = Object.fromEntries(schema[mode].variables.map((v) => [v.name, v]));
    const lines = [`&${mode}`];
    for (const [name, value] of Object.entries(values)) {
      if (!known[name]) throw new Error(`unknown input variable ${name} for ${mode}`);
      if (value == null || value === "") continue;
      const u = known[name].unit;
      lines.push(`${name} = ${formatValue(known[name], value)}${u ? ` ! ${u}` : ""}`);
    }
    const missing = Object.values(known).filter((v) => v.required && (values[v.name] == null || values[v.name] === ""));
    if (missing.length) throw new Error("missing required input(s): " + missing.map((v) => v.name).join(", "));
    lines.push("/");
    return lines.join("\n") + "\n\n"; // some Fortran runtimes need a newline after the final "/"
  }

  function parseNml(schema, text) {
    for (const [group, kv] of parseNamelistGroups(text)) {
      if (!schema[group]) continue;
      const known = Object.fromEntries(schema[group].variables.map((v) => [v.name, v]));
      const values = {}, ignored = [];
      for (const [k, raw] of Object.entries(kv)) {
        if (!known[k]) { ignored.push(k); continue; }
        try { values[k] = coerce(known[k], raw); } catch { ignored.push(k); }
      }
      return { mode: group, values, ignored };
    }
    throw new Error("no &springer or &pneumatic group found");
  }

  const abortError = () => Object.assign(new Error("superseded"), { name: "AbortError" });

  // ---------------------------------------------------------------- server --
  function serverBackend(data) {
    let ctrl = null;
    return {
      kind: "server", data, debounce: 300,
      label: "runs the compiled simulator on this computer",
      async run(mode, values) {
        if (ctrl) ctrl.abort();
        ctrl = new AbortController();
        const r = await fetch("api/run", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode, values }), signal: ctrl.signal });
        const res = await r.json();
        if (!r.ok) throw new Error(res.error || r.statusText);
        return res;
      },
      async parse(text) {
        const r = await fetch("api/parse", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }) });
        const res = await r.json();
        if (!r.ok) throw new Error(res.error);
        return res;
      },
    };
  }

  // ---------------------------------------------------------------- wasm ----
  function wasmBackend(data, modulePromise) {
    let worker = null, pending = null, seq = 0;
    function freshWorker() {
      if (worker) worker.terminate();
      worker = new Worker("worker.js");
      worker.onmessage = (e) => {
        if (!pending || e.data.id !== pending.id) return;
        const p = pending; pending = null;
        p.resolve(e.data);
      };
      worker.onerror = (e) => {
        if (!pending) return;
        const p = pending; pending = null;
        p.reject(new Error(e.message || "WebAssembly worker failed"));
        worker = null;
      };
    }
    return {
      kind: "wasm", data, debounce: 600,
      label: "runs in your browser (WebAssembly, compiled with LFortran)",
      async run(mode, values) {
        const nml = buildNamelist(data.schema, mode, values);
        const module = await modulePromise;
        // A run in progress can't be interrupted inside Fortran, so replace the worker.
        if (pending) { const p = pending; pending = null; p.reject(abortError()); freshWorker(); }
        if (!worker) freshWorker();
        const id = ++seq;
        const out = await new Promise((resolve, reject) => {
          pending = { id, resolve, reject };
          worker.postMessage({ id, module, nml });
        });
        if (out.error) out.stderr = (out.stderr ? out.stderr + "\n" : "") + "WebAssembly error: " + out.error;
        return Object.assign({
          ok: out.exit_code === 0 && !out.error, exit_code: out.exit_code, stdout: out.stdout, stderr: out.stderr,
          csv_text: out.csv_text, input_nml: nml, csv: parseCsv(out.csv_text),
        }, parseStdout(out.stdout));
      },
      async parse(text) { return parseNml(data.schema, text); },
    };
  }

  async function connect() {
    // The native server (run.sh) only ever runs locally; don't probe for it on public hosting.
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
    if (local && !/[?&]engine=wasm\b/.test(location.search)) {
      try {
        const r = await fetch("api/schema", { cache: "no-store" });
        if (r.ok && (r.headers.get("content-type") || "").includes("json")) return serverBackend(await r.json());
      } catch { /* no server: static hosting */ }
    }
    const modulePromise = WebAssembly.compileStreaming
      ? WebAssembly.compileStreaming(fetch("blastersim.wasm"))
      : fetch("blastersim.wasm").then((r) => r.arrayBuffer()).then((b) => WebAssembly.compile(b));
    const r = await fetch("schema.json");
    if (!r.ok) throw new Error("schema.json not found; run wasm/build-wasm.sh");
    return wasmBackend(await r.json(), modulePromise);
  }

  window.BlasterSimBackend = { connect, buildNamelist, parseNml, parseStdout, parseCsv };
})();
