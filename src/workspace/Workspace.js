import React, { useCallback, useEffect, useRef, useState } from "react";
import Editor, { loader } from "@monaco-editor/react";
import QuestionPanel, { sanitizeHtml } from "./QuestionPanel";
import Whiteboard from "./Whiteboard";
import SqlWorkspace from "./SqlWorkspace";
import { usePersistentState } from "./usePersistentState";
import { track } from "../analytics";
import "./workspace.css";

// Pin the editor version so a CDN-side release can't change what runs here.
loader.config({ paths: { vs: "https://cdn.jsdelivr.net/npm/monaco-editor@0.55.1/min/vs" } });

/* ============================================================
 * Local persistence: this visitor's browser only, never sent anywhere
 * ============================================================ */
const STORE = {
  code: "workspace.code",
  stdin: "workspace.stdin",
  question: "workspace.question", // sanitized HTML
  questionWidth: "workspace.questionWidth",
  consoleHeight: "workspace.consoleHeight",
  tab: "workspace.tab",
};

const STARTER_CODE = `# Write Python here and press Ctrl+Enter (or Run).
# input() reads from the Input box next to the output.

def main():
    print("Hello, interview!")


if __name__ == "__main__":
    main()
`;

/* ============================================================
 * Python runner: a Web Worker running Pyodide (see public/pyodide-worker.js)
 * ============================================================ */
function usePythonRunner(onOutput) {
  const workerRef = useRef(null);
  const [status, setStatus] = useState("loading"); // loading | ready | running | load-error
  const [pythonVersion, setPythonVersion] = useState("");
  const onOutputRef = useRef(onOutput);
  onOutputRef.current = onOutput;

  const startWorker = useCallback(() => {
    const worker = new Worker(`${process.env.PUBLIC_URL}/pyodide-worker.js`, { type: "module" });
    worker.onmessage = ({ data }) => {
      switch (data.type) {
        case "ready":
          setPythonVersion(data.version);
          setStatus("ready");
          break;
        case "load-error":
          setStatus("load-error");
          onOutputRef.current({ kind: "stderr", text: `Couldn't load Python: ${data.text}` });
          break;
        case "status":
          onOutputRef.current({ kind: "info", text: data.text });
          break;
        case "stdout":
        case "stderr":
          onOutputRef.current({ kind: data.type, text: data.text });
          break;
        case "done":
          setStatus("ready");
          onOutputRef.current({
            kind: "info",
            text: `${data.ok ? "✓ Finished" : "✗ Exited with an error"} in ${data.ms} ms`,
          });
          break;
        default:
      }
    };
    worker.onerror = (e) => {
      setStatus("load-error");
      onOutputRef.current({ kind: "stderr", text: `Python worker error: ${e.message || "unknown"}` });
    };
    workerRef.current = worker;
    setStatus("loading");
  }, []);

  useEffect(() => {
    startWorker();
    return () => workerRef.current && workerRef.current.terminate();
  }, [startWorker]);

  const run = useCallback(
    (code, stdin) => {
      if (status !== "ready") return false;
      setStatus("running");
      workerRef.current.postMessage({ code, stdin });
      return true;
    },
    [status]
  );

  // Terminating is the only reliable way to stop runaway Python in a worker.
  const stop = useCallback(() => {
    if (workerRef.current) workerRef.current.terminate();
    onOutputRef.current({ kind: "info", text: "■ Stopped. Restarting Python…" });
    startWorker();
  }, [startWorker]);

  return { status, pythonVersion, run, stop };
}

/* ============================================================
 * Timer: count-up stopwatch for timeboxing practice
 * ============================================================ */
function Timer() {
  const [elapsed, setElapsed] = useState(0);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!running) return undefined;
    const started = Date.now() - elapsed * 1000;
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 250);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  const mm = String(Math.floor(elapsed / 60)).padStart(2, "0");
  const ss = String(elapsed % 60).padStart(2, "0");

  return (
    <div className="ws-timer">
      <button
        className={`ws-btn ws-btn-ghost ${running ? "ws-timer-on" : ""}`}
        onClick={() => setRunning((r) => !r)}
        title={running ? "Pause timer" : "Start timer"}
      >
        {running ? "❚❚" : "▶"} <span className="ws-mono">{mm}:{ss}</span>
      </button>
      {elapsed > 0 && !running && (
        <button className="ws-btn ws-btn-ghost" onClick={() => setElapsed(0)} title="Reset timer">
          ↺
        </button>
      )}
    </div>
  );
}

/* ============================================================
 * Workspace page
 * ============================================================ */
export default function Workspace() {
  const [code, setCode] = usePersistentState(STORE.code, STARTER_CODE);
  const [stdin, setStdin] = usePersistentState(STORE.stdin, "");
  const [question, setQuestion] = usePersistentState(STORE.question, "");
  const [questionWidth, setQuestionWidth] = usePersistentState(STORE.questionWidth, 420);
  const [consoleHeight, setConsoleHeight] = usePersistentState(STORE.consoleHeight, 240);
  const [questionOpen, setQuestionOpen] = useState(() => question.trim().length > 0);
  const [tab, setTab] = usePersistentState(STORE.tab, "code");
  const [sqlVisited, setSqlVisited] = useState(tab === "sql");
  const tabRef = useRef(tab);
  tabRef.current = tab;

  const switchTab = (next) => {
    if (next === tab) return;
    setTab(next);
    if (next === "sql") setSqlVisited(true);
    track(`workspace-${next}`, `Workspace: ${next} tab`);
  };

  // Re-sanitize whatever was saved last time before it's rendered again
  useEffect(() => {
    setQuestion((saved) => sanitizeHtml(saved));
    window.localStorage.removeItem("workspace.prompt"); // old plain-text prompt strip
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [output, setOutput] = useState([]);
  const outputRef = useRef(null);

  const appendOutput = useCallback((line) => setOutput((prev) => [...prev, line]), []);
  const { status, pythonVersion, run, stop } = usePythonRunner(appendOutput);

  const runCode = useCallback(() => {
    setOutput([]);
    if (!run(code, stdin)) {
      appendOutput({ kind: "info", text: "Python is still loading, try again in a moment." });
    }
  }, [run, code, stdin, appendOutput]);

  // Keep a stable reference for the editor's Ctrl+Enter binding
  const runRef = useRef(runCode);
  runRef.current = runCode;

  // Ctrl/Cmd+Enter anywhere on the page (the editor binds it separately)
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && tabRef.current === "code") {
        e.preventDefault();
        runRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const previous = document.title;
    document.title = "Workspace · Austin Tung";
    return () => {
      document.title = previous;
    };
  }, []);

  useEffect(() => {
    if (outputRef.current) outputRef.current.scrollTop = outputRef.current.scrollHeight;
  }, [output]);

  // Drag the divider to resize the console
  const startResize = (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = consoleHeight;
    const onMove = (ev) => {
      const max = Math.round(window.innerHeight * 0.75);
      setConsoleHeight(Math.min(max, Math.max(120, startHeight - (ev.clientY - startY))));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "row-resize";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const clearAll = () => {
    if (!window.confirm("Clear your code, input and question? This can't be undone.")) return;
    setCode(STARTER_CODE);
    setStdin("");
    setQuestion("");
    setOutput([]);
  };

  const statusLabel = {
    loading: "Loading Python…",
    ready: `Python ${pythonVersion}`,
    running: "Running…",
    "load-error": "Python failed to load",
  }[status];

  return (
    <div className="ws-root">
      {/* Top bar */}
      <header className="ws-bar">
        <a className="ws-back" href="#/" title="Back to the desktop">
          ← Portfolio
        </a>
        <nav className="ws-tabs">
          <button className={`ws-tab ${tab === "code" ? "ws-tab-active" : ""}`} onClick={() => switchTab("code")}>
            Code
          </button>
          <button
            className={`ws-tab ${tab === "design" ? "ws-tab-active" : ""}`}
            onClick={() => switchTab("design")}
          >
            Design
          </button>
          <button className={`ws-tab ${tab === "sql" ? "ws-tab-active" : ""}`} onClick={() => switchTab("sql")}>
            SQL
          </button>
        </nav>
        <div className="ws-bar-right">
          <button
            className={`ws-btn ws-btn-ghost ${questionOpen ? "ws-btn-on" : ""}`}
            onClick={() => setQuestionOpen((o) => !o)}
            title="Show or hide the question panel"
          >
            📋 Question
          </button>
          <Timer />
          {tab === "code" && (
            <button className="ws-btn ws-btn-ghost" onClick={clearAll} title="Clear everything">
              Clear
            </button>
          )}
        </div>
      </header>

      <div className="ws-body">
        {questionOpen && (
          <QuestionPanel
            html={question}
            onChange={setQuestion}
            width={questionWidth}
            onResize={setQuestionWidth}
            onClose={() => setQuestionOpen(false)}
          />
        )}

        {/* Code stays mounted while hidden so Python and the editor don't reload */}
        <div className="ws-main" hidden={tab !== "code"}>
          {/* Editor */}
          <main className="ws-editor">
            <Editor
              language="python"
              theme="vs-dark"
              value={code}
              onChange={(v) => setCode(v ?? "")}
              loading={<div className="ws-loading">Loading editor…</div>}
              onMount={(editor, monaco) => {
                editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runRef.current());
                editor.focus();
              }}
              options={{
                fontSize: 14,
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                automaticLayout: true,
                tabSize: 4,
                insertSpaces: true,
                padding: { top: 12 },
                renderLineHighlight: "line",
              }}
            />
          </main>

          {/* Divider */}
          <div className="ws-divider" onMouseDown={startResize} title="Drag to resize" />

          {/* Console */}
          <section className="ws-console" style={{ height: consoleHeight }}>
            <div className="ws-console-bar">
              {status === "running" ? (
                <button className="ws-btn ws-btn-stop" onClick={stop}>■ Stop</button>
              ) : (
                <button className="ws-btn ws-btn-run" onClick={runCode} disabled={status !== "ready"}>
                  ▶ Run <span className="ws-kbd">Ctrl+Enter</span>
                </button>
              )}
              <span className={`ws-status ws-status-${status}`}>{statusLabel}</span>
              <button className="ws-btn ws-btn-ghost ws-push-right" onClick={() => setOutput([])}>
                Clear output
              </button>
            </div>
            <div className="ws-console-body">
              <pre className="ws-output" ref={outputRef}>
                {output.length === 0 ? (
                  <span className="ws-out-info">Output appears here.</span>
                ) : (
                  output.map((line, i) => (
                    <div key={i} className={`ws-out-${line.kind}`}>{line.text}</div>
                  ))
                )}
              </pre>
              <div className="ws-stdin">
                <label htmlFor="ws-stdin">Input (stdin)</label>
                <textarea
                  id="ws-stdin"
                  value={stdin}
                  onChange={(e) => setStdin(e.target.value)}
                  placeholder={"One line per input() call"}
                  spellCheck={false}
                />
              </div>
            </div>
            <footer className="ws-footnote">
              Runs entirely in your browser. Your code is saved on this device only and is never sent anywhere.
            </footer>
          </section>
        </div>

        {tab === "design" && <Whiteboard active />}

        {/* Postgres takes a moment to start, so keep it running once opened */}
        {sqlVisited && (
          <div className="ws-sql-pane" hidden={tab !== "sql"}>
            <SqlWorkspace active={tab === "sql"} questionHtml={question} />
          </div>
        )}
      </div>
    </div>
  );
}
