import React, { useEffect, useRef } from "react";

/* ============================================================
 * Sanitizer: keep only basic formatting from pasted HTML
 * ============================================================
 * Rebuilds the pasted content element by element from an allowlist and copies
 * no attributes (except https image sources), so scripts, event handlers,
 * styles and links can't survive.
 */
const KEEP = new Set([
  "P", "BR", "DIV", "STRONG", "B", "EM", "I", "U", "CODE", "PRE",
  "UL", "OL", "LI", "SUP", "SUB", "H1", "H2", "H3", "H4", "BLOCKQUOTE", "HR",
  "TABLE", "THEAD", "TBODY", "TR", "TH", "TD",
]);
const DROP_WITH_CONTENTS = new Set([
  "SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "LINK", "META", "NOSCRIPT",
  "TEMPLATE", "SVG", "MATH", "FORM", "INPUT", "BUTTON", "TEXTAREA", "SELECT", "HEAD", "TITLE",
]);

export function sanitizeHtml(dirty) {
  const source = new DOMParser().parseFromString(dirty || "", "text/html");
  const out = document.createElement("div");

  const walk = (from, to) => {
    from.childNodes.forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        to.appendChild(document.createTextNode(node.textContent));
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return; // comments etc.
      const tag = node.tagName;
      if (DROP_WITH_CONTENTS.has(tag)) return;
      if (tag === "IMG") {
        // Problem diagrams: keep https images only, nothing else from the tag
        const src = node.getAttribute("src") || "";
        if (/^https:\/\//i.test(src)) {
          const img = document.createElement("img");
          img.src = src;
          img.alt = node.getAttribute("alt") || "";
          img.referrerPolicy = "no-referrer";
          to.appendChild(img);
        }
        return;
      }
      if (!KEEP.has(tag)) {
        walk(node, to); // unknown wrapper (span, a, font, …): keep its text, drop the tag
        return;
      }
      const el = document.createElement(tag.toLowerCase());
      walk(node, el);
      to.appendChild(el);
    });
  };

  walk(source.body, out);
  return out.innerHTML.trim();
}

const isEmpty = (html) => !html || html.replace(/<br\s*\/?>|<\/?(p|div)>|&nbsp;|\s/gi, "") === "";

/* ============================================================
 * Question panel
 * ============================================================ */
export default function QuestionPanel({ html, onChange, width, onResize, onClose }) {
  const bodyRef = useRef(null);

  // Sync external changes (initial load, Clear) into the editable area without
  // clobbering the caret while the user is typing.
  useEffect(() => {
    if (bodyRef.current && bodyRef.current.innerHTML !== html) {
      bodyRef.current.innerHTML = html;
    }
  }, [html]);

  const handlePaste = (e) => {
    e.preventDefault();
    const pastedHtml = e.clipboardData.getData("text/html");
    const pastedText = e.clipboardData.getData("text/plain");
    // execCommand keeps native undo/redo working for pastes
    if (pastedHtml) document.execCommand("insertHTML", false, sanitizeHtml(pastedHtml));
    else document.execCommand("insertText", false, pastedText);
  };

  const startResize = (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = width;
    const onMove = (ev) => {
      const max = Math.round(window.innerWidth * 0.6);
      onResize(Math.min(max, Math.max(240, startWidth + (ev.clientX - startX))));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return (
    <>
      <aside className="ws-question" style={{ width }}>
        <div className="ws-question-bar">
          <span className="ws-question-title">Question</span>
          {!isEmpty(html) && (
            <button
              className="ws-btn ws-btn-ghost ws-btn-small"
              onClick={() => onChange("")}
              title="Clear the question"
            >
              Clear
            </button>
          )}
          <button className="ws-btn ws-btn-ghost ws-btn-small" onClick={onClose} title="Hide panel">
            ✕
          </button>
        </div>
        <div
          ref={bodyRef}
          className={`ws-question-body ${isEmpty(html) ? "ws-question-empty" : ""}`}
          contentEditable
          suppressContentEditableWarning
          spellCheck={false}
          data-placeholder="Paste a question here (Ctrl+V). Formatting like code blocks, examples and 10⁴-style constraints is kept."
          onInput={(e) => onChange(e.currentTarget.innerHTML)}
          onPaste={handlePaste}
        />
      </aside>
      <div className="ws-vresize" onMouseDown={startResize} title="Drag to resize" />
    </>
  );
}
