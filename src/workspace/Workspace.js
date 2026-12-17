import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Editor, { loader } from "@monaco-editor/react";
import QuestionPanel, { sanitizeHtml } from "./QuestionPanel";
import Whiteboard, { DESIGN_STORE_KEY } from "./Whiteboard";
import SqlWorkspace, { SQL_STORE, ImportDialog } from "./SqlWorkspace";
import { usePersistentState, readStored, StorageScope } from "./usePersistentState";
import { useInterviewSession } from "./session/useInterviewSession";
import SessionPanel, { StartDialog, JoinScreen } from "./session/SessionPanel";
import CandidateView from "./session/CandidateView";
import { parseInvite, fitMirror, compactOutcome } from "./session/protocol";
import { applyLineComments } from "./session/lineComments";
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

/**
 * A candidate link (#/workspace?join=…&k=…) gets its own storage scope, so
 * the interview never reads or overwrites the visitor's own practice work.
 */
export default function Workspace() {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  const invite = useMemo(() => parseInvite(hash), [hash]);
  const scope = useMemo(
    () => (invite ? { storage: "session", prefix: `interview.${invite.roomId.slice(0, 16)}.` } : { storage: "local", prefix: "" }),
    [invite]
  );
  return (
    <StorageScope.Provider value={scope}>
      {/* Any change of invite (room or secret) starts over with a fresh connection */}
      <WorkspaceInner key={invite ? `${invite.roomId}|${invite.secret}` : "own"} invite={invite} scope={scope} />
    </StorageScope.Provider>
  );
}

const NOTES_KEY = "workspace.interview.notes"; // sessionStorage, interviewer only

const SEND_TABLES_TEXT = {
  title: "Send tables to the candidate",
  note: "They'll get this SQL in their Setup script and can run queries against it.",
  add: "Add to their setup",
  replace: "Replace their setup",
};

function WorkspaceInner({ invite, scope }) {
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
  const mainViewRef = useRef("mine");

  /* ---------------- interview session ---------------- */
  const [sqlIncoming, setSqlIncoming] = useState(null);
  const session = useInterviewSession({
    invite,
    onQuestion: (html) => {
      setQuestion(sanitizeHtml(html));
      setQuestionOpen(true);
    },
    onDataset: (sql, mode) => {
      setSqlIncoming({ sql, mode, nonce: `${Date.now()}-${Math.random()}` });
      setSqlVisited(true);
    },
  });
  const inSession = session.role !== null && session.status !== "idle";
  const isInterviewer = session.role === "interviewer" && inSession;
  const isCandidate = session.role === "candidate" && inSession;
  const [panelOpen, setPanelOpen] = useState(true);
  const [startOpen, setStartOpen] = useState(false);
  const [tablesOpen, setTablesOpen] = useState(false);
  const [mainView, setMainView] = useState("mine"); // interviewer: mine | candidate
  const watching = isInterviewer && mainView === "candidate";
  const [notes, setNotes] = useState(() => {
    try {
      return window.sessionStorage.getItem(NOTES_KEY) || "";
    } catch {
      return "";
    }
  });
  useEffect(() => {
    try {
      if (notes) window.sessionStorage.setItem(NOTES_KEY, notes);
      else window.sessionStorage.removeItem(NOTES_KEY);
    } catch {
      // ignore
    }
  }, [notes]);
  // Ending the session clears the interviewer's private notes
  useEffect(() => {
    if (session.role === null && session.status === "idle") {
      setNotes("");
      setMainView("mine");
    }
  }, [session.role, session.status]);

  const candidates = session.participants.filter((p) => !p.self && p.role === "candidate" && p.admitted);
  // Jump to the candidate's screen when the first one joins
  const hadCandidate = useRef(false);
  useEffect(() => {
    if (isInterviewer && candidates.length && !hadCandidate.current) setMainView("candidate");
    hadCandidate.current = candidates.length > 0;
  }, [isInterviewer, candidates.length]);

  // Candidate: line comments from the interviewer
  const comments = useMemo(
    () => (isCandidate ? session.messages.filter((m) => m.line && m.fromInterviewer && !m.self) : []),
    [isCandidate, session.messages]
  );
  const codeComments = useMemo(() => comments.filter((c) => c.tab === "code"), [comments]);
  const sqlComments = useMemo(() => comments.filter((c) => c.tab === "sql"), [comments]);

  const sendQuestion = () => {
    if (!question.trim()) {
      window.alert("Your Question panel is empty. Paste the question there first, then send it.");
      setQuestionOpen(true);
      return;
    }
    if (window.confirm("Send what's in your Question panel to the candidate? It replaces their question.")) {
      session.sendQuestion(sanitizeHtml(question)); // the candidate sanitizes again on arrival
    }
  };
  const sendSetup = () => {
    const sql = readStored(SQL_STORE.setup, "", scope);
    if (!sql.trim()) {
      window.alert("Your SQL Setup script is empty.");
      return;
    }
    if (window.confirm("Replace the candidate's SQL Setup with yours?")) session.sendDataset(sql, "replace");
  };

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

  mainViewRef.current = mainView;

  /* ---- candidate: share the workspace with the interviewer ---- */
  const [designTick, setDesignTick] = useState(0);
  const [sqlTick, setSqlTick] = useState(0);
  const [sqlOutcome, setSqlOutcome] = useState(null);
  const mirrorTimer = useRef(null);
  const latest = useRef({});
  latest.current = { tab, code, stdin, output, sqlOutcome, send: session.sendMirror };

  useEffect(() => {
    if (!isCandidate || session.status !== "connected" || mirrorTimer.current) return;
    // Throttle: at most one snapshot every 300 ms, always with the latest state
    mirrorTimer.current = setTimeout(() => {
      mirrorTimer.current = null;
      const l = latest.current;
      const snap = fitMirror({
        tab: l.tab,
        code: l.code,
        stdin: l.stdin,
        output: l.output,
        shapes: readStored(DESIGN_STORE_KEY, [], scope),
        sql: {
          query: readStored(SQL_STORE.query, "", scope),
          setup: readStored(SQL_STORE.setup, "", scope),
          editorTab: readStored(SQL_STORE.editorTab, "query", scope),
          outcome: compactOutcome(l.sqlOutcome),
        },
      });
      if (snap) l.send(snap);
    }, 300);
  }, [isCandidate, session.status, session.snapshotWanted, tab, code, stdin, output, designTick, sqlTick, sqlOutcome, scope]);
  useEffect(() => () => clearTimeout(mirrorTimer.current), []);

  // Interviewer comments on the Python editor
  const editorRef = useRef(null);
  const monacoRef = useRef(null);
  const commentIds = useRef([]);
  const [editorReady, setEditorReady] = useState(false);
  useEffect(() => {
    if (!editorReady || !editorRef.current) return;
    commentIds.current = applyLineComments(monacoRef.current, editorRef.current.getModel(), codeComments, commentIds.current);
  }, [codeComments, editorReady, code]);

  // Ctrl/Cmd+Enter anywhere on the page (the editor binds it separately)
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && tabRef.current === "code" && mainViewRef.current === "mine") {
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
        {isInterviewer && (
          <nav className="ws-tabs ses-viewtabs">
            <button className={`ws-tab ${mainView === "mine" ? "ws-tab-active" : ""}`} onClick={() => setMainView("mine")}>
              My workspace
            </button>
            <button
              className={`ws-tab ${mainView === "candidate" ? "ws-tab-active" : ""}`}
              onClick={() => setMainView("candidate")}
            >
              👀 Candidate{candidates.length > 1 ? `s (${candidates.length})` : ""}
            </button>
          </nav>
        )}
        <nav className="ws-tabs" hidden={isInterviewer && mainView === "candidate"}>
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
          <button
            className={`ws-btn ws-btn-ghost ${inSession && panelOpen ? "ws-btn-on" : ""}`}
            onClick={() => (inSession ? setPanelOpen((o) => !o) : setStartOpen(true))}
            title={inSession ? "Show or hide the interview panel" : "Start a live interview session"}
          >
            👥 Interview
            {inSession && <span className={`ses-dot ses-dot-${session.status}`} />}
          </button>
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
        <div className="ws-main" hidden={tab !== "code" || watching}>
          {/* Editor */}
          <main className="ws-editor">
            <Editor
              language="python"
              theme="vs-dark"
              value={code}
              onChange={(v) => setCode(v ?? "")}
              loading={<div className="ws-loading">Loading editor…</div>}
              onMount={(editor, monaco) => {
                editorRef.current = editor;
                monacoRef.current = monaco;
                setEditorReady(true);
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
              {isCandidate
                ? "Runs in your browser. During this session your code and output are shared live with the interviewer."
                : "Runs entirely in your browser. Your code is saved on this device only and is never sent anywhere."}
            </footer>
          </section>
        </div>

        {tab === "design" && !watching && <Whiteboard active sharing={isCandidate} onChange={() => setDesignTick((n) => n + 1)} />}

        {/* Postgres takes a moment to start, so keep it running once opened */}
        {sqlVisited && (
          <div className="ws-sql-pane" hidden={tab !== "sql" || watching}>
            <SqlWorkspace
              active={tab === "sql" && !watching}
              questionHtml={question}
              sharing={isCandidate}
              incoming={sqlIncoming}
              comments={sqlComments}
              onActivity={() => setSqlTick((n) => n + 1)}
              onOutcome={setSqlOutcome}
            />
          </div>
        )}

        {watching && (
          <CandidateView
            candidates={candidates}
            mirrors={session.mirrors}
            onComment={(line, tab, text) => session.sendChat(text, { line, tab })}
          />
        )}

        {inSession && panelOpen && (
          <SessionPanel
            session={session}
            notes={notes}
            onNotes={setNotes}
            onSendQuestion={sendQuestion}
            onSendSetup={sendSetup}
            onOpenTables={() => setTablesOpen(true)}
            onClose={() => setPanelOpen(false)}
          />
        )}
      </div>

      {startOpen && (
        <StartDialog
          onClose={() => setStartOpen(false)}
          onStart={(name) => {
            setStartOpen(false);
            setPanelOpen(true);
            session.startInterview(name);
            track("workspace-interview-start", "Workspace: started an interview");
          }}
        />
      )}
      {invite && session.status === "idle" && (
        <JoinScreen
          onJoin={(name) => {
            session.joinAsCandidate(name);
            track("workspace-interview-join", "Workspace: joined an interview");
          }}
          onDecline={() => {
            window.location.hash = "#/workspace";
          }}
        />
      )}
      {invite && (session.status === "ended" || session.status === "removed") && (
        <div className="ses-banner">
          {session.status === "removed" ? "You were removed from the interview." : "The interview session has ended."}{" "}
          Your work from it stays in this tab until you close it.
          <a className="ws-btn ws-btn-ghost ws-btn-small" href="#/workspace">Back to my workspace</a>
        </div>
      )}
      {tablesOpen && (
        <ImportDialog
          questionHtml={question}
          labels={SEND_TABLES_TEXT}
          onClose={() => setTablesOpen(false)}
          onApply={(sql, mode) => {
            session.sendDataset(sql, mode === "replace" ? "replace" : "add");
            setTablesOpen(false);
          }}
        />
      )}
    </div>
  );
}
