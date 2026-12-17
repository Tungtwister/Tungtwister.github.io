import React, { useEffect, useState } from "react";
import Editor from "@monaco-editor/react";
import { WhiteboardViewer } from "../Whiteboard";
import { ResultSet } from "../SqlWorkspace";
import { LIMITS } from "./protocol";

/* ============================================================
 * Interviewer's read-only view of a candidate's workspace
 * ============================================================
 * Everything shown here came from another browser, so it's rendered as text
 * (Monaco models, <pre>, table cells, SVG text), never as HTML.
 */

const READ_ONLY = {
  readOnly: true,
  domReadOnly: true,
  fontSize: 14,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  automaticLayout: true,
  padding: { top: 12 },
  renderLineHighlight: "line",
};

function ago(ts, now) {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  return s < 3 ? "just now" : s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`;
}

function CommentBar({ line, onComment }) {
  const [text, setText] = useState("");
  const send = () => {
    if (text.trim() && onComment(line, text)) setText("");
  };
  return (
    <div className="ses-commentbar">
      <span className="ses-muted">Comment on line {line}</span>
      <input
        className="ses-input"
        value={text}
        maxLength={LIMITS.chat}
        placeholder="Click a line in their code, then type a hint (Enter to send)"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && send()}
      />
      <button className="ws-btn ws-btn-ghost" onClick={send} disabled={!text.trim()}>
        Send
      </button>
    </div>
  );
}

export default function CandidateView({ candidates, mirrors, onComment }) {
  const [selected, setSelected] = useState(null);
  const [tabChoice, setTabChoice] = useState("follow"); // follow | code | sql | design
  const [sqlPart, setSqlPart] = useState("query");
  const [line, setLine] = useState(1);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 2000);
    return () => clearInterval(id);
  }, []);

  const who = candidates.find((c) => c.userId === selected) || candidates[0];
  const mirror = who ? mirrors[who.userId] : null;

  if (!who) {
    return <div className="ses-empty">No candidate has joined yet. Send them the invite link from the Interview panel.</div>;
  }
  if (!mirror) {
    return <div className="ses-empty">Waiting for {who.name}'s workspace…</div>;
  }

  const tab = tabChoice === "follow" ? mirror.tab : tabChoice;
  const sql = mirror.sql;
  const outcome = sql && sql.outcome;

  return (
    <div className="ses-view">
      <div className="sql-bar">
        {candidates.length > 1 && (
          <select className="ses-input ses-select" value={who.userId} onChange={(e) => setSelected(e.target.value)}>
            {candidates.map((c) => (
              <option key={c.userId} value={c.userId}>{c.name}</option>
            ))}
          </select>
        )}
        <span className="ses-watching">
          👀 <b>{who.name}</b> is on <b>{mirror.tab === "sql" ? "SQL" : mirror.tab === "design" ? "Design" : "Code"}</b>
        </span>
        <div className="sql-subtabs">
          {["follow", "code", "sql", "design"].map((t) => (
            <button key={t} className={`sql-subtab ${tabChoice === t ? "sql-subtab-on" : ""}`} onClick={() => setTabChoice(t)}>
              {t === "follow" ? "Follow" : t === "sql" ? "SQL" : t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
        <span className="ws-status ws-push-right">Updated {ago(mirror.at, now)}</span>
      </div>

      {tab === "design" ? (
        <WhiteboardViewer shapes={mirror.shapes} />
      ) : tab === "sql" ? (
        <div className="ses-split">
          <div className="sql-bar">
            <div className="sql-subtabs">
              <button className={`sql-subtab ${sqlPart === "query" ? "sql-subtab-on" : ""}`} onClick={() => setSqlPart("query")}>Query</button>
              <button className={`sql-subtab ${sqlPart === "setup" ? "sql-subtab-on" : ""}`} onClick={() => setSqlPart("setup")}>Setup</button>
            </div>
          </div>
          <main className="ws-editor">
            <Editor
              language="sql"
              theme="vs-dark"
              path={`mirror-${sqlPart}.sql`}
              value={sql ? sql[sqlPart] : ""}
              options={READ_ONLY}
              onMount={(editor) => editor.onDidChangeCursorPosition((e) => setLine(e.position.lineNumber))}
            />
          </main>
          {sqlPart === "query" && <CommentBar line={line} onComment={(l, t) => onComment(l, "sql", t)} />}
          <section className="sql-results ses-results">
            {!outcome ? (
              <div className="sql-muted sql-results-empty">They haven't run a query yet.</div>
            ) : outcome.stopped ? (
              <div className="sql-muted sql-results-empty">They stopped the query.</div>
            ) : (
              <>
                {outcome.error && (
                  <div className="sql-error">
                    <b>{outcome.error.phase === "setup" ? "Error in Setup: " : "Error: "}</b>
                    {outcome.error.message}
                    {outcome.error.detail && <div className="sql-error-extra">{outcome.error.detail}</div>}
                    {outcome.error.hint && <div className="sql-error-extra">Hint: {outcome.error.hint}</div>}
                  </div>
                )}
                {(outcome.results || []).map((r, i) => (
                  <ResultSet key={i} result={r} index={i} total={outcome.results.length} />
                ))}
              </>
            )}
          </section>
        </div>
      ) : (
        <div className="ses-split">
          <main className="ws-editor">
            <Editor
              language="python"
              theme="vs-dark"
              path="mirror.py"
              value={mirror.code}
              options={READ_ONLY}
              onMount={(editor) => editor.onDidChangeCursorPosition((e) => setLine(e.position.lineNumber))}
            />
          </main>
          <CommentBar line={line} onComment={(l, t) => onComment(l, "code", t)} />
          <pre className="ws-output ses-output">
            {mirror.output.length === 0 ? (
              <span className="ws-out-info">No output yet.</span>
            ) : (
              mirror.output.map((l, i) => (
                <div key={i} className={`ws-out-${l.kind}`}>{l.text}</div>
              ))
            )}
          </pre>
        </div>
      )}
    </div>
  );
}
