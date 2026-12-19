/* eslint-disable no-restricted-globals */
/*
 * Runs Python in the browser with Pyodide, inside a module Web Worker so the
 * page never freezes. The page "stops" a run (e.g. an infinite loop) by
 * terminating this worker and starting a fresh one.
 *
 * Loaded with `new Worker(url, { type: "module" })`. A module worker (rather
 * than importScripts in a classic worker) because some browsers block
 * cross-origin importScripts.
 *
 * Messages in:  { code: string, stdin: string }
 * Messages out: { type: "ready" | "load-error" | "status" | "stdout" | "stderr" | "done", ... }
 */
import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs";

const INDEX_URL = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";

const pyodideReady = (async () => {
  const py = await loadPyodide({ indexURL: INDEX_URL });
  py.setStdout({ batched: (text) => postMessage({ type: "stdout", text }) });
  py.setStderr({ batched: (text) => postMessage({ type: "stderr", text }) });
  return py;
})();

pyodideReady.then(
  (py) => postMessage({ type: "ready", version: py.runPython("import sys; sys.version.split()[0]") }),
  (err) => postMessage({ type: "load-error", text: String(err) })
);

// Pyodide tracebacks start with its own internal frames and omit source lines.
// Keep only the user's frames, and add each frame's line of code back in the
// way CPython prints it.
function cleanTraceback(message, code) {
  const lines = String(message).split("\n");
  const firstUserFrame = lines.findIndex((l) => l.includes('File "<exec>"'));
  if (firstUserFrame === -1) return message;

  const source = code.split("\n");
  const userLines = lines.slice(firstUserFrame);
  const lastLine = userLines.filter((l) => l.trim()).pop() || "";
  // Like CPython, syntax errors get no "Traceback" header
  const isSyntaxError = /^(SyntaxError|IndentationError|TabError)\b/.test(lastLine);
  const out = isSyntaxError ? [] : ["Traceback (most recent call last):"];

  userLines.forEach((line, i) => {
    const frame = line.match(/^(\s*)File "<exec>", line (\d+)(.*)$/);
    if (!frame) {
      out.push(line);
      return;
    }
    out.push(`${frame[1]}File "main.py", line ${frame[2]}${frame[3]}`);
    const sourceLine = (source[Number(frame[2]) - 1] || "").trim();
    const nextLine = (userLines[i + 1] || "").trim();
    // Skip if Pyodide already printed the source line (it does for syntax errors)
    if (sourceLine && nextLine !== sourceLine) out.push(`${frame[1]}  ${sourceLine}`);
  });
  return out.join("\n");
}

self.onmessage = async (event) => {
  const { code, stdin } = event.data;
  const py = await pyodideReady;

  // input() reads from the Input box, one line per call; EOF after the last line.
  const lines = stdin ? stdin.replace(/\n$/, "").split("\n") : [];
  py.setStdin({ stdin: () => (lines.length ? lines.shift() : undefined) });

  // Fresh namespace per run, so variables from the last run don't leak in.
  const globals = py.globals.get("dict")();
  globals.set("__name__", "__main__");

  const started = performance.now();
  let ok = true;
  try {
    // Auto-install packages the code imports (numpy, pandas, ...) on first use.
    await py.loadPackagesFromImports(code, {
      messageCallback: (msg) => postMessage({ type: "status", text: msg }),
    });
    await py.runPythonAsync(code, { globals });
  } catch (err) {
    ok = false;
    postMessage({ type: "stderr", text: cleanTraceback(err.message, code) });
  } finally {
    globals.destroy();
  }
  postMessage({ type: "done", ok, ms: Math.round(performance.now() - started) });
};
