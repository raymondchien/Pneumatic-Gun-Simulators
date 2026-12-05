/* Runs one BlasterSim simulation (WebAssembly, compiled with LFortran) off the main thread.
 * The page sends the compiled WebAssembly.Module, so each run only instantiates it.
 * A fresh instance is used for every run: the Fortran program keeps global state and calls `stop`. */
"use strict";
importScripts("blastersim.js");

self.onmessage = async (e) => {
  const { id, module, nml } = e.data;
  const stdout = [], stderr = [];
  let exitCode = null;
  try {
    const mod = await createBlasterSim({
      instantiateWasm(imports, done) {
        WebAssembly.instantiate(module, imports).then((inst) => done(inst, module));
        return {};
      },
      print: (s) => stdout.push(s),
      printErr: (s) => stderr.push(s),
      onExit: (code) => { exitCode = code; },
    });
    mod.FS.writeFile("input.nml", nml);
    const t0 = performance.now();
    const ret = mod.callMain(["input.nml"]);
    if (exitCode == null) exitCode = typeof ret === "number" ? ret : 0;
    let csv = null;
    try { csv = mod.FS.readFile("input.csv", { encoding: "utf8" }); } catch { /* no CSV written */ }
    self.postMessage({
      id, exit_code: exitCode, ms: performance.now() - t0,
      // LFortran prints "STOP n" even for `stop n, quiet=.true.`; drop it.
      stdout: stdout.filter((l) => !/^STOP \d+$/.test(l)).join("\n"),
      stderr: stderr.filter((l) => !/^STOP \d+$/.test(l)).join("\n"),
      csv_text: csv,
    });
  } catch (err) {
    self.postMessage({ id, exit_code: exitCode, error: String((err && err.message) || err),
      stdout: stdout.join("\n"), stderr: stderr.join("\n"), csv_text: null });
  }
};
