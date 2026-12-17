/* ============================================================
 * Interview session protocol: limits, validation, invite links
 * ============================================================
 * Everything a peer sends is untrusted input. Each message type has a
 * validator that checks its shape and size and returns a clean copy (or null
 * to drop it). Nothing received is ever rendered as HTML except the question,
 * which goes through the same allowlist sanitizer as a paste.
 */

export const APP_ID = "tungtwister.github.io/workspace/interview";
export const MAX_USERS = 6;
export const MAX_RECEIVE_BYTES = 1024 * 1024; // per message, enforced by the transport

export const LIMITS = {
  name: 40,
  chat: 2000,
  question: 200 * 1024,
  sql: 300 * 1024,
  code: 200 * 1024,
  stdin: 20 * 1024,
  outputLines: 300,
  outputLine: 2000,
  shapes: 500,
  shapeText: 2000,
  resultRows: 100,
  resultCols: 50,
  cell: 500,
  messages: 300, // chat history kept in memory
};

/* ---------------- invite links ---------------- */

const b64url = (bytes) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** 128 bits from the browser's cryptographic RNG. */
export function randomSecret() {
  return b64url(crypto.getRandomValues(new Uint8Array(16)));
}

/**
 * Invite room ids must be "<random>~<interviewer userId>": the part after ~
 * is what lets the candidate verify who the interviewer is, so an invite
 * without it is rejected. Secrets are base64url.
 */
const ROOM_RE = /^[A-Za-z0-9_-]{8,64}~[A-Za-z0-9_.:-]{8,200}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * The invite lives in the URL fragment (after #), which browsers never send to
 * any server, so GitHub Pages, analytics and CDNs can't see it.
 */
export function inviteLink(roomId, secret) {
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}#/workspace?join=${encodeURIComponent(roomId)}&k=${encodeURIComponent(secret)}`;
}

export function parseInvite(hash) {
  const q = hash.indexOf("?");
  if (q < 0) return null;
  const params = new URLSearchParams(hash.slice(q + 1));
  const roomId = params.get("join");
  const secret = params.get("k");
  if (!roomId || !secret || !ROOM_RE.test(roomId) || !SECRET_RE.test(secret)) return null;
  return { roomId, secret };
}

/* ---------------- validators ---------------- */

const isStr = (v, max) => typeof v === "string" && v.length <= max;
const clip = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const isNum = (v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e7;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Strip control characters (keeps tab/newline) so names can't spoof layout. */
// eslint-disable-next-line no-control-regex
const plain = (s) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f​-‏‪-‮⁦-⁩]/g, "");

export function cleanName(v) {
  if (typeof v !== "string") return "";
  return plain(v).replace(/\s+/g, " ").trim().slice(0, LIMITS.name);
}

export function validateProfile(v) {
  if (!isObj(v)) return null;
  const name = cleanName(v.name);
  const role = v.role === "interviewer" ? "interviewer" : "candidate";
  return { name: name || (role === "interviewer" ? "Interviewer" : "Candidate"), role };
}

export function validateChat(v) {
  if (!isObj(v) || !isStr(v.text, LIMITS.chat)) return null;
  const text = plain(v.text).trim();
  if (!text) return null;
  const out = { text };
  if (v.line !== undefined) {
    if (!isInt(v.line, 1, 100000) || (v.tab !== "code" && v.tab !== "sql")) return null;
    out.line = v.line;
    out.tab = v.tab;
  }
  return out;
}

export function validateQuestion(v) {
  return isObj(v) && isStr(v.html, LIMITS.question) ? { html: v.html } : null;
}

export function validateDataset(v) {
  if (!isObj(v) || !isStr(v.sql, LIMITS.sql) || !v.sql.trim()) return null;
  return { sql: v.sql, mode: v.mode === "replace" ? "replace" : "add" };
}

const SHAPE_ID = /^[A-Za-z0-9]{1,32}$/;
const isShapeId = (v) => typeof v === "string" && SHAPE_ID.test(v);

function validateShape(s) {
  if (!isObj(s) || !isShapeId(s.id)) return null;
  if (s.type === "rect") {
    if (![s.x, s.y, s.w, s.h].every(isNum) || s.w < 0 || s.h < 0) return null;
    return { type: "rect", id: s.id, x: s.x, y: s.y, w: s.w, h: s.h, text: clip(s.text, LIMITS.shapeText) };
  }
  if (s.type === "text") {
    if (![s.x, s.y].every(isNum)) return null;
    return { type: "text", id: s.id, x: s.x, y: s.y, text: clip(s.text, LIMITS.shapeText) };
  }
  if (s.type === "arrow") {
    const end = (e) => {
      if (!isObj(e) || !isNum(e.x) || !isNum(e.y)) return null;
      return isShapeId(e.id) ? { x: e.x, y: e.y, id: e.id } : { x: e.x, y: e.y };
    };
    const from = end(s.from);
    const to = end(s.to);
    return from && to ? { type: "arrow", id: s.id, from, to } : null;
  }
  return null;
}

function validateOutcome(o) {
  if (!isObj(o)) return null;
  if (o.stopped) return { stopped: true };
  const out = {};
  if (isObj(o.error)) {
    out.error = {
      message: clip(o.error.message, 2000),
      detail: clip(o.error.detail, 2000),
      hint: clip(o.error.hint, 2000),
      phase: o.error.phase === "setup" ? "setup" : "query",
    };
  }
  if (Array.isArray(o.results)) {
    out.results = o.results.slice(0, 10).flatMap((r) => {
      if (!isObj(r) || !Array.isArray(r.fields) || !Array.isArray(r.rows)) return [];
      const fields = r.fields.slice(0, LIMITS.resultCols).map((f) => clip(f, 200));
      const rows = r.rows.slice(0, LIMITS.resultRows).map((row) =>
        Array.isArray(row)
          ? row.slice(0, LIMITS.resultCols).map((c) => (c === null ? null : clip(String(c), LIMITS.cell)))
          : []
      );
      return [{
        fields,
        rows,
        rowCount: isInt(r.rowCount, 0, 1e9) ? r.rowCount : rows.length,
        affectedRows: isInt(r.affectedRows, 0, 1e9) ? r.affectedRows : undefined,
      }];
    });
  }
  if (isInt(o.ms, 0, 1e8)) out.ms = o.ms;
  return out;
}

/** What a candidate shares with the interviewer. */
export function validateMirror(v) {
  if (!isObj(v)) return null;
  const tab = ["code", "design", "sql"].includes(v.tab) ? v.tab : "code";
  const out = {
    tab,
    code: clip(v.code, LIMITS.code),
    stdin: clip(v.stdin, LIMITS.stdin),
    output: Array.isArray(v.output)
      ? v.output.slice(-LIMITS.outputLines).flatMap((l) =>
          isObj(l) && ["stdout", "stderr", "info"].includes(l.kind) ? [{ kind: l.kind, text: clip(l.text, LIMITS.outputLine) }] : []
        )
      : [],
    shapes: Array.isArray(v.shapes) ? v.shapes.slice(0, LIMITS.shapes).map(validateShape).filter(Boolean) : [],
    sql: null,
  };
  if (isObj(v.sql)) {
    out.sql = {
      query: clip(v.sql.query, LIMITS.sql),
      setup: clip(v.sql.setup, LIMITS.sql),
      editorTab: v.sql.editorTab === "setup" ? "setup" : "query",
      outcome: v.sql.outcome ? validateOutcome(v.sql.outcome) : null,
    };
  }
  return out;
}

/**
 * Keep an outgoing snapshot under the transport's per-message cap by trimming
 * the bulkiest parts first (old output, then the SQL text).
 */
export function fitMirror(snap, maxBytes = MAX_RECEIVE_BYTES - 64 * 1024) {
  const size = (v) => new Blob([JSON.stringify(v)]).size;
  let out = validateMirror(snap);
  if (!out || size(out) <= maxBytes) return out;
  out = { ...out, output: out.output.slice(-40) };
  if (size(out) <= maxBytes) return out;
  if (out.sql) out = { ...out, sql: { ...out.sql, setup: out.sql.setup.slice(0, 50000), query: out.sql.query.slice(0, 50000) } };
  if (size(out) <= maxBytes) return out;
  return { ...out, shapes: [], output: [], code: out.code.slice(0, 100000) };
}

/** Shrink a SQL outcome before sending, so mirrors stay small. */
export function compactOutcome(o) {
  if (!o) return null;
  return validateOutcome(o);
}

/* ---------------- rate limiting ---------------- */

/**
 * Token bucket per sender: `burst` messages at once, refilling `perSecond`.
 * Messages over the limit are dropped, so a misbehaving peer can't flood
 * the page.
 */
export function makeRateLimiter(burst, perSecond) {
  const buckets = new Map();
  return (key) => {
    const now = Date.now();
    const b = buckets.get(key) || { tokens: burst, at: now };
    b.tokens = Math.min(burst, b.tokens + ((now - b.at) / 1000) * perSecond);
    b.at = now;
    buckets.set(key, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  };
}
