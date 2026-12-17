import React, { useEffect, useRef, useState } from "react";
import { LIMITS } from "./protocol";

/* ============================================================
 * Dialogs: start (interviewer) and join (candidate)
 * ============================================================ */

export function StartDialog({ onStart, onClose }) {
  const [name, setName] = useState("Interviewer");
  return (
    <div className="sql-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sql-modal ses-dialog" role="dialog" aria-label="Start an interview session">
        <div className="sql-modal-head">
          <b>Start an interview session</b>
          <button className="ws-btn ws-btn-ghost ws-btn-small" onClick={onClose}>✕</button>
        </div>
        <div className="ses-dialog-body">
          <p>
            You'll get a private link to send your candidate. You can send them the question and SQL tables, watch
            their code, SQL and whiteboard live, chat, and comment on lines.
          </p>
          <ul className="ses-points">
            <li>Browsers connect directly, end-to-end encrypted. Nothing is stored on a server.</li>
            <li>Only people with the link can join, and only you can send questions or end the session.</li>
            <li>Peer-to-peer means participants can see each other's IP address, like any video call.</li>
          </ul>
          <label className="ses-label">
            Your name
            <input
              className="ses-input"
              value={name}
              maxLength={LIMITS.name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && onStart(name)}
              autoFocus
            />
          </label>
        </div>
        <div className="sql-modal-foot">
          <button className="ws-btn ws-btn-ghost" onClick={onClose}>Cancel</button>
          <button className="ws-btn ws-btn-run" onClick={() => onStart(name)}>Start session</button>
        </div>
      </div>
    </div>
  );
}

export function JoinScreen({ onJoin, onDecline }) {
  const [name, setName] = useState("");
  const ok = name.trim().length > 0;
  return (
    <div className="sql-modal-backdrop">
      <div className="sql-modal ses-dialog" role="dialog" aria-label="Join interview session">
        <div className="sql-modal-head">
          <b>Join interview session</b>
        </div>
        <div className="ses-dialog-body">
          <p>You've been invited to a live coding interview.</p>
          <ul className="ses-points">
            <li>The interviewer will see your code, SQL, whiteboard and run output live while you're connected.</li>
            <li>Your own saved practice work isn't shared or changed; this session uses a fresh workspace.</li>
            <li>Browsers connect directly, end-to-end encrypted. Like a video call, participants can see each other's IP address.</li>
          </ul>
          <label className="ses-label">
            Your name
            <input
              className="ses-input"
              value={name}
              maxLength={LIMITS.name}
              placeholder="e.g. Sam"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && ok && onJoin(name)}
              autoFocus
            />
          </label>
        </div>
        <div className="sql-modal-foot">
          <button className="ws-btn ws-btn-ghost" onClick={onDecline}>Don't join</button>
          <button className="ws-btn ws-btn-run" onClick={() => onJoin(name)} disabled={!ok}>Join</button>
        </div>
      </div>
    </div>
  );
}

/* ============================================================
 * Side panel
 * ============================================================ */

const STATUS_TEXT = {
  connecting: "Connecting…",
  waiting: "Waiting for the interviewer…",
  lobby: "Waiting for the interviewer to let you in…",
  connected: "Connected",
  ended: "Session ended",
  removed: "You were removed from the session",
  error: "Connection problem",
};

function Chat({ messages, onSend, canSend, placeholder }) {
  const [text, setText] = useState("");
  const listRef = useRef(null);
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages]);

  const send = () => {
    if (text.trim() && onSend(text)) setText("");
  };

  return (
    <div className="ses-chat">
      <div className="ses-messages" ref={listRef}>
        {messages.length === 0 && <div className="ses-muted">Messages and line comments appear here.</div>}
        {messages.map((m) =>
          m.system ? (
            <div key={m.id} className="ses-msg-system">{m.text}</div>
          ) : (
            <div key={m.id} className={`ses-msg ${m.self ? "ses-msg-self" : ""} ${m.fromInterviewer ? "ses-msg-int" : ""}`}>
              <div className="ses-msg-head">
                <b>{m.name}</b>
                {m.line && (
                  <span className="ses-msg-line">
                    {m.tab === "sql" ? "SQL" : "Code"} line {m.line}
                  </span>
                )}
              </div>
              {/* Rendered as text, never HTML */}
              <div className="ses-msg-text">{m.text}</div>
            </div>
          )
        )}
      </div>
      <div className="ses-compose">
        <textarea
          value={text}
          maxLength={LIMITS.chat}
          disabled={!canSend}
          placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button className="ws-btn ws-btn-run" onClick={send} disabled={!canSend || !text.trim()}>
          Send
        </button>
      </div>
    </div>
  );
}

export default function SessionPanel({ session, onSendQuestion, onSendSetup, onOpenTables, notes, onNotes, onClose }) {
  const [copied, setCopied] = useState(false);
  const [view, setView] = useState("chat"); // chat | notes
  const isInterviewer = session.role === "interviewer";
  const live = ["connected", "waiting", "lobby"].includes(session.status);
  const others = session.participants.filter((p) => !p.self);
  const candidates = others.filter((p) => p.role === "candidate" && p.admitted);

  // If nobody shows up for a while, explain the likely reasons
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (session.status !== "waiting" && session.status !== "connecting") return undefined;
    const id = setTimeout(() => setSlow(true), 20000);
    return () => clearTimeout(id);
  }, [session.status]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(session.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      window.prompt("Copy this link:", session.link);
    }
  };

  return (
    <aside className="ses-panel">
      <div className="ws-question-bar">
        <span className={`ses-dot ses-dot-${session.status}`} />
        <span className="ws-question-title">{isInterviewer ? "Interview (host)" : "Interview"}</span>
        <button className="ws-btn ws-btn-ghost ws-btn-small" onClick={onClose} title="Hide panel">✕</button>
      </div>

      <div className="ses-section">
        <div className="ses-status">{STATUS_TEXT[session.status] || ""}</div>
        {session.error && <div className="sql-error">{session.error}</div>}
        {slow && !isInterviewer && (
          <div className="ses-muted">
            Still waiting. Make sure the interviewer has started the session and that you opened the full link. Some
            work or school networks block direct browser connections; a different network or a phone hotspot usually
            works.
          </div>
        )}

        {isInterviewer && session.link && (
          <>
            <div className="ses-label">Invite link</div>
            <div className="ses-link-row">
              <input className="ses-input ses-mono" value={session.link} readOnly onFocus={(e) => e.target.select()} />
              <button className="ws-btn ws-btn-ghost" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
            </div>
            <div className="ses-muted">Anyone with this link can join. Send it only to your candidate.</div>
          </>
        )}

        <div className="ses-label">People</div>
        <ul className="ses-people">
          {session.participants.map((p) => (
            <li key={p.userId}>
              <span>{p.role === "interviewer" ? "🎙️" : "🧑‍💻"}</span>
              <span className="ses-person-name">{p.name}{p.self ? " (you)" : ""}</span>
              <span className={`ses-role ses-role-${p.role}`}>
                {p.role === "interviewer" ? "Interviewer" : p.admitted ? "Candidate" : "Waiting"}
              </span>
              {isInterviewer && !p.self && p.role === "candidate" && !p.admitted && (
                <>
                  <button className="ws-btn ws-btn-run ws-btn-small" title="Let them into the session" onClick={() => session.admit(p.userId)}>
                    Admit
                  </button>
                  <button className="ws-btn ws-btn-ghost ws-btn-small" title="Turn them away" onClick={() => session.kick(p.userId)}>
                    Deny
                  </button>
                </>
              )}
              {isInterviewer && !p.self && p.role === "candidate" && p.admitted && (
                <button
                  className="ws-btn ws-btn-ghost ws-btn-small"
                  title="Remove from the session"
                  onClick={() => window.confirm(`Remove ${p.name} from the session?`) && session.kick(p.userId)}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
        {isInterviewer && candidates.length === 0 && live && <div className="ses-muted">Waiting for someone to join…</div>}

        {isInterviewer && (
          <div className="ses-actions">
            <button className="ws-btn ws-btn-ghost" onClick={onSendQuestion} disabled={!candidates.length} title="Send what's in your Question panel">
              📋 Send question
            </button>
            <button className="ws-btn ws-btn-ghost" onClick={onOpenTables} disabled={!candidates.length} title="Paste tables and send them to the candidate's SQL tab">
              ⇪ Send tables
            </button>
            <button className="ws-btn ws-btn-ghost" onClick={onSendSetup} disabled={!candidates.length} title="Send your whole SQL Setup script">
              Send my SQL setup
            </button>
          </div>
        )}
      </div>

      {isInterviewer && (
        <div className="sql-subtabs ses-tabs">
          <button className={`sql-subtab ${view === "chat" ? "sql-subtab-on" : ""}`} onClick={() => setView("chat")}>Chat</button>
          <button className={`sql-subtab ${view === "notes" ? "sql-subtab-on" : ""}`} onClick={() => setView("notes")}>Private notes</button>
        </div>
      )}

      {view === "notes" && isInterviewer ? (
        <div className="ses-notes">
          <textarea
            value={notes}
            onChange={(e) => onNotes(e.target.value)}
            placeholder="Only you can see these. Kept in this tab and cleared when you end the session."
          />
        </div>
      ) : (
        <Chat
          messages={session.messages}
          onSend={session.sendChat}
          canSend={session.status === "connected"}
          placeholder={isInterviewer ? "Message everyone (Enter to send)" : "Message the interviewer (Enter to send)"}
        />
      )}

      <div className="ses-foot">
        {isInterviewer ? (
          <button className="ws-btn ws-btn-stop" onClick={() => window.confirm("End the session for everyone?") && session.endInterview()}>
            End session
          </button>
        ) : live ? (
          <button className="ws-btn ws-btn-ghost" onClick={() => window.confirm("Leave the session?") && session.leave()}>
            Leave
          </button>
        ) : null}
      </div>
    </aside>
  );
}
