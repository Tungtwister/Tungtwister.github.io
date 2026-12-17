import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Editor from "@monaco-editor/react";
import { usePersistentState } from "./usePersistentState";
import { parseTables, tablesToSql, questionText, ident } from "./tableImport";
import { track } from "../analytics";
import { applyLineComments } from "./session/lineComments";

export const SQL_STORE = {
  query: "workspace.sql.query",
  setup: "workspace.sql.setup",
  editorTab: "workspace.sql.editorTab",
  resultsHeight: "workspace.sql.resultsHeight",
};

const STARTER_SETUP = `-- Setup runs before every query, on a fresh database.
-- Use "Import tables" to paste tables from a question, or write your own here.

CREATE TABLE employees (
  id INT PRIMARY KEY,
  name VARCHAR,
  department VARCHAR,
  salary INT,
  manager_id INT,
  hired_on DATE
);

INSERT INTO employees VALUES
  (1, 'Ava',    'Engineering', 185000, NULL, '2019-04-01'),
  (2, 'Ben',    'Engineering', 142000, 1,    '2021-06-14'),
  (3, 'Chloe',  'Engineering', 138000, 1,    '2022-01-10'),
  (4, 'Diego',  'Data',        151000, 1,    '2020-09-21'),
  (5, 'Emma',   'Data',        128000, 4,    '2023-02-06'),
  (6, 'Farah',  'Sales',        98000, NULL, '2018-11-30'),
  (7, 'George', 'Sales',        91000, 6,    '2024-03-18');
`;

const STARTER_QUERY = `-- Ctrl+Enter runs the query (or just the selected text).
SELECT department,
       COUNT(*)              AS headcount,
       ROUND(AVG(salary))    AS avg_salary
FROM employees
GROUP BY department
ORDER BY avg_salary DESC;
`;

/* ---------------- autocomplete for table/column names ---------------- */

let completionSchema = [];
let completionRegistered = false;

function registerCompletions(monaco) {
  if (completionRegistered) return;
  completionRegistered = true;
  monaco.languages.registerCompletionItemProvider("sql", {
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const seen = new Set();
      const suggestions = [];
      for (const t of completionSchema) {
        suggestions.push({
          label: t.name,
          kind: monaco.languages.CompletionItemKind.Class,
          detail: "table",
          insertText: ident(t.name),
          range,
        });
        for (const c of t.columns) {
          if (seen.has(c.name)) continue;
          seen.add(c.name);
          suggestions.push({
            label: c.name,
            kind: monaco.languages.CompletionItemKind.Field,
            detail: `${t.name}.${c.name}: ${c.type}`,
            insertText: ident(c.name),
            range,
          });
        }
      }
      return { suggestions };
    },
  });
}

/* ---------------- Postgres runner: a Web Worker running PGlite ---------------- */

function useSqlRunner() {
  const workerRef = useRef(null);
  const pending = useRef(new Map());
  const nextId = useRef(1);
  const [status, setStatus] = useState("loading"); // loading | ready | load-error
  const [version, setVersion] = useState("");
  const [loadError, setLoadError] = useState("");

  const startWorker = useCallback(() => {
    const worker = new Worker(`${process.env.PUBLIC_URL}/pglite-worker.js`, { type: "module" });
    worker.onmessage = ({ data }) => {
      if (data.type === "ready") {
        setVersion(data.version);
        setStatus("ready");
      } else if (data.type === "load-error") {
        setLoadError(data.text);
        setStatus("load-error");
      } else if (data.type === "result") {
        const resolve = pending.current.get(data.id);
        pending.current.delete(data.id);
        if (resolve) resolve(data);
      }
    };
    worker.onerror = (e) => {
      setLoadError(e.message || "worker error");
      setStatus("load-error");
    };
    workerRef.current = worker;
    setStatus("loading");
  }, []);

  useEffect(() => {
    startWorker();
    return () => workerRef.current && workerRef.current.terminate();
  }, [startWorker]);

  // Runs are queued in the worker, so this can be called while another is in flight
  const run = useCallback((setup, query) => {
    const id = nextId.current++;
    return new Promise((resolve) => {
      pending.current.set(id, resolve);
      workerRef.current.postMessage({ id, setup, query });
    });
  }, []);

  // Terminating is the only way to stop a runaway query (e.g. a huge cross join)
  const stop = useCallback(() => {
    if (workerRef.current) workerRef.current.terminate();
    for (const resolve of pending.current.values()) resolve({ stopped: true });
    pending.current.clear();
    startWorker();
  }, [startWorker]);

  return { status, version, loadError, run, stop };
}

/* ---------------- results ---------------- */

function formatCell(v) {
  if (v === null || v === undefined) return <span className="sql-null">NULL</span>;
  if (typeof v === "object" && !(v instanceof Date)) {
    if (v instanceof Uint8Array) return `\\x${[...v].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
    return JSON.stringify(v);
  }
  return String(v);
}

// NUMERIC and BIGINT values arrive as strings, so check the text too
const isNumeric = (v) =>
  typeof v === "number" || typeof v === "bigint" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v));

export function ResultSet({ result, index, total }) {
  if (!result.fields.length) {
    return (
      <div className="sql-result-note">
        {total > 1 ? `Statement ${index + 1}: ` : ""}OK
        {result.affectedRows ? `, ${result.affectedRows} row${result.affectedRows === 1 ? "" : "s"} affected` : ""}
      </div>
    );
  }
  return (
    <div className="sql-result">
      <div className="sql-result-meta">
        {total > 1 && <b>Result {index + 1} · </b>}
        {result.rowCount.toLocaleString()} row{result.rowCount === 1 ? "" : "s"}
        {result.rowCount > result.rows.length && ` (showing the first ${result.rows.length.toLocaleString()})`}
      </div>
      <div className="sql-grid-wrap">
        <table className="sql-grid">
          <thead>
            <tr>
              <th className="sql-rownum" />
              {result.fields.map((f, i) => (
                <th key={i}>{f}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row, r) => (
              <tr key={r}>
                <td className="sql-rownum">{r + 1}</td>
                {row.map((v, c) => (
                  <td key={c} className={isNumeric(v) ? "sql-num" : undefined}>
                    {formatCell(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------------- import dialog ---------------- */

const IMPORT_TEXT = {
  title: "Import tables",
  note: "The SQL is added to your Setup script, where you can edit it.",
  add: "Add to setup",
  replace: "Replace setup",
};

export function ImportDialog({ questionHtml, onApply, onClose, labels = IMPORT_TEXT }) {
  const hasQuestion = questionText(questionHtml || "").trim().length > 0;
  const [text, setText] = useState("");
  const [names, setNames] = useState({});
  const parsed = useMemo(() => parseTables(text), [text]);
  const tables = parsed.map((t, i) => ({ ...t, name: (names[i] ?? t.name).trim() || t.name }));
  const sql = tablesToSql(tables);

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="sql-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sql-modal" role="dialog" aria-label={labels.title}>
        <div className="sql-modal-head">
          <b>{labels.title}</b>
          <button className="ws-btn ws-btn-ghost ws-btn-small" onClick={onClose} title="Close (Esc)">
            ✕
          </button>
        </div>

        <div className="sql-modal-body">
          <div className="sql-modal-col">
            <div className="sql-modal-label">
              Paste tables from the question
              {hasQuestion && (
                <button
                  className="ws-btn ws-btn-ghost ws-btn-small"
                  onClick={() => {
                    setText(questionText(questionHtml));
                    setNames({});
                  }}
                >
                  📋 Use the question panel
                </button>
              )}
            </div>
            <textarea
              className="sql-import-text"
              value={text}
              autoFocus
              spellCheck={false}
              onChange={(e) => {
                setText(e.target.value);
                setNames({});
              }}
              placeholder={
                "Employee table:\n+----+-------+--------+\n| id | name  | salary |\n+----+-------+--------+\n| 1  | Joe   | 70000  |\n| 2  | Henry | 80000  |\n+----+-------+--------+\n\nWorks with LeetCode-style tables, markdown tables,\ntables copied from a web page, and CSV."
              }
            />
          </div>

          <div className="sql-modal-col">
            <div className="sql-modal-label">
              {tables.length ? `Found ${tables.length} table${tables.length === 1 ? "" : "s"}` : "Preview"}
            </div>
            <div className="sql-import-preview">
              {tables.length === 0 ? (
                <div className="sql-muted">
                  {text.trim() ? "No tables found in that text." : "Detected tables and the generated SQL show up here."}
                </div>
              ) : (
                <>
                  {tables.map((t, i) => (
                    <div key={i} className="sql-import-table">
                      <input
                        className="sql-import-name"
                        value={names[i] ?? parsed[i].name}
                        onChange={(e) => setNames((n) => ({ ...n, [i]: e.target.value }))}
                        title="Table name"
                        spellCheck={false}
                      />
                      <span className="sql-muted">
                        {t.rows.length} row{t.rows.length === 1 ? "" : "s"}:{" "}
                        {t.columns.map((c) => `${c.name} ${c.type.toLowerCase()}`).join(", ")}
                      </span>
                    </div>
                  ))}
                  <pre className="sql-import-sql">{sql}</pre>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="sql-modal-foot">
          <span className="sql-muted">{labels.note}</span>
          <button className="ws-btn ws-btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="ws-btn ws-btn-ghost" disabled={!tables.length} onClick={() => onApply(sql, "append")}>
            {labels.add}
          </button>
          <button className="ws-btn ws-btn-run" disabled={!tables.length} onClick={() => onApply(sql, "replace")}>
            {labels.replace}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- SQL tab ---------------- */

/**
 * Props for interview sessions (all optional):
 *  - onActivity(): the query, setup or open sub-tab changed (for mirroring)
 *  - onOutcome(outcome): a run finished
 *  - incoming: { sql, mode, nonce } tables sent by the interviewer
 *  - comments: interviewer line comments on the query
 *  - sharing: true while a candidate's work is shared with an interviewer
 */
export default function SqlWorkspace({ active, questionHtml, sharing, onActivity, onOutcome, incoming, comments }) {
  const [query, setQuery] = usePersistentState(SQL_STORE.query, STARTER_QUERY);
  const [setup, setSetup] = usePersistentState(SQL_STORE.setup, STARTER_SETUP);
  const [editorTab, setEditorTab] = usePersistentState(SQL_STORE.editorTab, "query");
  const [resultsHeight, setResultsHeight] = usePersistentState(SQL_STORE.resultsHeight, 280);
  const [schema, setSchema] = useState([]);
  const [outcome, setOutcome] = useState(null); // last run's result message
  const [running, setRunning] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [openTables, setOpenTables] = useState({});

  const { status, version, loadError, run, stop } = useSqlRunner();
  const editorRef = useRef(null);
  const monacoRef = useRef(null);
  const [editorReady, setEditorReady] = useState(false);

  /* ---- interview session hooks ---- */
  const sessionRef = useRef({ onActivity, onOutcome });
  sessionRef.current = { onActivity, onOutcome };
  useEffect(() => {
    if (sessionRef.current.onActivity) sessionRef.current.onActivity();
  }, [query, setup, editorTab]);
  useEffect(() => {
    if (sessionRef.current.onOutcome) sessionRef.current.onOutcome(outcome);
  }, [outcome]);

  // Tables sent by the interviewer land in Setup, like an import
  const appliedNonce = useRef(null);
  useEffect(() => {
    if (!incoming || incoming.nonce === appliedNonce.current) return;
    appliedNonce.current = incoming.nonce;
    setSetup((prev) =>
      incoming.mode === "replace" || !prev.trim() ? `${incoming.sql.trimEnd()}\n` : `${prev.trimEnd()}\n\n${incoming.sql.trimEnd()}\n`
    );
    setOutcome(null);
  }, [incoming, setSetup]);

  // Interviewer comments highlight lines in the Query editor
  const commentIds = useRef([]);
  useEffect(() => {
    const monaco = monacoRef.current;
    if (!monaco || !editorReady) return;
    const model = monaco.editor.getModels().find((m) => m.uri.path.endsWith("query.sql"));
    if (model) commentIds.current = applyLineComments(monaco, model, comments || [], commentIds.current);
  }, [comments, editorTab, editorReady, query]);

  useEffect(() => {
    completionSchema = schema;
  }, [schema]);

  // Keep the Tables sidebar in sync with the Setup script (debounced)
  useEffect(() => {
    if (status !== "ready") return undefined;
    const id = setTimeout(async () => {
      const res = await run(setup, "");
      if (res.stopped) return;
      if (res.schema) setSchema(res.schema);
    }, 500);
    return () => clearTimeout(id);
  }, [setup, status, run]);

  const clearMarkers = () => {
    const monaco = monacoRef.current;
    if (!monaco) return;
    monaco.editor.getModels().forEach((m) => monaco.editor.setModelMarkers(m, "sql", []));
  };

  const runQuery = useCallback(async () => {
    if (status !== "ready" || running) return;
    const editor = editorRef.current;
    let sql = query;
    let offset = 0; // where the run text starts inside the Query model (for error markers)
    if (editor && editorTab === "query") {
      const sel = editor.getSelection();
      const model = editor.getModel();
      if (sel && !sel.isEmpty()) {
        sql = model.getValueInRange(sel);
        offset = model.getOffsetAt(sel.getStartPosition());
      }
    }
    clearMarkers();
    setRunning(true);
    const res = await run(setup, sql);
    setRunning(false);
    if (res.stopped) {
      setOutcome({ stopped: true });
      return;
    }
    if (res.schema) setSchema(res.schema);
    setOutcome(res);
    track("workspace-sql-run", "Workspace: ran SQL");

    // Underline the error position in the editor
    const err = res.error;
    const monaco = monacoRef.current;
    if (err && err.position && monaco && (err.phase === "query" || err.phase === "setup")) {
      const model = monaco.editor
        .getModels()
        .find((m) => m.uri.path.endsWith(err.phase === "query" ? "query.sql" : "setup.sql"));
      if (model) {
        const pos = model.getPositionAt((err.phase === "query" ? offset : 0) + err.position - 1);
        const word = model.getWordAtPosition(pos);
        monaco.editor.setModelMarkers(model, "sql", [
          {
            severity: monaco.MarkerSeverity.Error,
            message: err.message,
            startLineNumber: pos.lineNumber,
            startColumn: word ? word.startColumn : pos.column,
            endLineNumber: pos.lineNumber,
            endColumn: word ? word.endColumn : pos.column + 1,
          },
        ]);
      }
    }
  }, [status, running, query, setup, editorTab, run]);

  const runRef = useRef(runQuery);
  runRef.current = runQuery;

  // Ctrl/Cmd+Enter anywhere on the tab (the editor binds it separately)
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !(editorRef.current && editorRef.current.hasTextFocus())) {
        e.preventDefault();
        runRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);

  const stopQuery = () => {
    stop();
    setRunning(false);
  };

  const insertText = (text) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.executeEdits("sidebar", [{ range: editor.getSelection(), text, forceMoveMarkers: true }]);
    editor.focus();
  };

  const applyImport = (sql, mode) => {
    setSetup((prev) => (mode === "replace" || !prev.trim() ? `${sql}\n` : `${prev.trimEnd()}\n\n${sql}\n`));
    setImportOpen(false);
    setOutcome(null);
    track("workspace-sql-import", "Workspace: imported tables");
  };

  const resetAll = () => {
    if (!window.confirm("Reset the SQL query and setup to the example? This can't be undone.")) return;
    setQuery(STARTER_QUERY);
    setSetup(STARTER_SETUP);
    setOutcome(null);
  };

  const startResize = (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = resultsHeight;
    const onMove = (ev) => {
      const max = Math.round(window.innerHeight * 0.75);
      setResultsHeight(Math.min(max, Math.max(100, startHeight - (ev.clientY - startY))));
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

  const statusLabel =
    status === "loading" ? "Loading Postgres…" : status === "load-error" ? "Postgres failed to load" : running ? "Running…" : `Postgres ${version}`;

  const err = outcome && outcome.error;
  const results = (outcome && outcome.results) || [];

  return (
    <div className="sql-root">
      {/* Tables sidebar */}
      <aside className="sql-sidebar">
        <div className="sql-sidebar-head">Tables</div>
        <div className="sql-sidebar-body">
          {schema.length === 0 ? (
            <div className="sql-muted sql-sidebar-empty">
              {status === "ready" ? "No tables yet. Import some or write CREATE TABLE in Setup." : "…"}
            </div>
          ) : (
            schema.map((t) => {
              const open = openTables[t.name] !== false;
              return (
                <div key={t.name} className="sql-table">
                  <div className="sql-table-row">
                    <button
                      className="sql-caret"
                      onClick={() => setOpenTables((o) => ({ ...o, [t.name]: !open }))}
                      title={open ? "Collapse" : "Expand"}
                    >
                      {open ? "▾" : "▸"}
                    </button>
                    <button className="sql-table-name" onClick={() => insertText(ident(t.name))} title="Insert name">
                      {t.name}
                    </button>
                  </div>
                  {open &&
                    t.columns.map((c) => (
                      <button
                        key={c.name}
                        className="sql-col"
                        onClick={() => insertText(ident(c.name))}
                        title="Insert column name"
                      >
                        <span>{c.name}</span>
                        <span className="sql-col-type">{c.type.replace("character varying", "varchar")}</span>
                      </button>
                    ))}
                </div>
              );
            })
          )}
        </div>
      </aside>

      <div className="sql-main">
        {/* Editor toolbar */}
        <div className="sql-bar">
          <div className="sql-subtabs">
            <button
              className={`sql-subtab ${editorTab === "query" ? "sql-subtab-on" : ""}`}
              onClick={() => setEditorTab("query")}
            >
              Query
            </button>
            <button
              className={`sql-subtab ${editorTab === "setup" ? "sql-subtab-on" : ""}`}
              onClick={() => setEditorTab("setup")}
            >
              Setup
            </button>
          </div>
          <button className="ws-btn ws-btn-ghost" onClick={() => setImportOpen(true)} title="Paste tables from a question">
            ⇪ Import tables
          </button>
          <button className="ws-btn ws-btn-ghost" onClick={resetAll} title="Reset to the example">
            Reset
          </button>
          <span className={`ws-status ws-push-right ${status === "ready" && !running ? "" : `ws-status-${running ? "running" : status}`}`}>
            {statusLabel}
          </span>
          {running ? (
            <button className="ws-btn ws-btn-stop" onClick={stopQuery}>
              ■ Stop
            </button>
          ) : (
            <button className="ws-btn ws-btn-run" onClick={runQuery} disabled={status !== "ready"}>
              ▶ Run <span className="ws-kbd">Ctrl+Enter</span>
            </button>
          )}
        </div>

        <main className="ws-editor">
          <Editor
            language="sql"
            theme="vs-dark"
            path={editorTab === "query" ? "query.sql" : "setup.sql"}
            value={editorTab === "query" ? query : setup}
            onChange={(v) => (editorTab === "query" ? setQuery(v ?? "") : setSetup(v ?? ""))}
            loading={<div className="ws-loading">Loading editor…</div>}
            onMount={(editor, monaco) => {
              editorRef.current = editor;
              monacoRef.current = monaco;
              setEditorReady(true);
              registerCompletions(monaco);
              editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runRef.current());
            }}
            options={{
              fontSize: 14,
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              automaticLayout: true,
              tabSize: 2,
              padding: { top: 12 },
              renderLineHighlight: "line",
            }}
          />
        </main>

        <div className="ws-divider" onMouseDown={startResize} title="Drag to resize" />

        {/* Results */}
        <section className="sql-results" style={{ height: resultsHeight }}>
          {status === "load-error" ? (
            <div className="sql-error">
              <b>Couldn't load Postgres.</b> {loadError}
            </div>
          ) : !outcome ? (
            <div className="sql-muted sql-results-empty">Results appear here.</div>
          ) : outcome.stopped ? (
            <div className="sql-muted sql-results-empty">■ Stopped. Restarting Postgres…</div>
          ) : (
            <>
              {err && (
                <div className="sql-error">
                  <b>{err.phase === "setup" ? "Error in Setup: " : "Error: "}</b>
                  {err.message}
                  {err.detail && <div className="sql-error-extra">{err.detail}</div>}
                  {err.hint && <div className="sql-error-extra">Hint: {err.hint}</div>}
                  {err.phase === "setup" && editorTab !== "setup" && (
                    <button className="ws-btn ws-btn-ghost ws-btn-small" onClick={() => setEditorTab("setup")}>
                      Open Setup
                    </button>
                  )}
                </div>
              )}
              {results.map((r, i) => (
                <ResultSet key={i} result={r} index={i} total={results.length} />
              ))}
              {!err && results.length === 0 && <div className="sql-muted sql-results-empty">Nothing to run.</div>}
              {!err && outcome.ms !== undefined && results.length > 0 && (
                <div className="sql-muted sql-timing">Ran in {outcome.ms} ms</div>
              )}
            </>
          )}
        </section>
        <footer className="ws-footnote">
          {sharing
            ? "Real Postgres running in your browser. During this session your queries and results are shared live with the interviewer."
            : "Real Postgres running in your browser. Your queries are saved on this device only and never sent anywhere."}
        </footer>
      </div>

      {importOpen && (
        <ImportDialog questionHtml={questionHtml} onApply={applyImport} onClose={() => setImportOpen(false)} />
      )}
    </div>
  );
}
