import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePersistentState } from "./usePersistentState";
import { track } from "../analytics";

/*
 * A deliberately small whiteboard: boxes, text and arrows.
 *
 * Shapes (all coordinates in "world" units; the view pans/zooms over them):
 *   { type: "rect",  id, x, y, w, h, text }
 *   { type: "text",  id, x, y, text }
 *   { type: "arrow", id, from: { x, y, id? }, to: { x, y, id? } }
 * An arrow end with an `id` is attached to that box/text and follows it around.
 *
 * Everything is drawn with inline SVG attributes so "Export PNG" can serialize it as-is.
 */

const STORE_KEY = "workspace.design";
const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const FONT_SIZE = 16;
const LINE = 22; // line height
const INK = "#d4d4d4";
const ACCENT = "#3b9eff";
const BG = "#1e1e1e";
const HANDLE = 8; // handle size in screen px
const ARROW_GAP = 6; // space between an attached arrow and its shape
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 3;

const TOOLS = [
  { id: "select", icon: "↖", label: "Select", key: "V" },
  { id: "rect", icon: "▭", label: "Box", key: "R" },
  { id: "text", icon: "T", label: "Text", key: "T" },
  { id: "arrow", icon: "→", label: "Arrow", key: "A" },
];
const TOOL_KEYS = { v: "select", 1: "select", r: "rect", 2: "rect", t: "text", 3: "text", a: "arrow", 4: "arrow" };

/* ---------------- geometry helpers ---------------- */

const newId = () => Math.random().toString(36).slice(2, 10);

let measureCtx;
function textWidth(s) {
  if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
  measureCtx.font = `${FONT_SIZE}px ${FONT_FAMILY}`;
  return measureCtx.measureText(s).width;
}

/** Word-wrap text to a max width (explicit newlines are kept). */
function wrap(text, maxWidth) {
  const lines = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(" ")) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && textWidth(candidate) > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    lines.push(line);
  }
  return lines;
}

function getBox(s) {
  if (s.type === "rect") return { x: s.x, y: s.y, w: s.w, h: s.h };
  const lines = s.text.split("\n");
  const w = Math.max(8, ...lines.map(textWidth));
  return { x: s.x, y: s.y, w, h: lines.length * LINE };
}

const center = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** Where a line from the box's center toward `toward` leaves the box (plus a gap). */
function anchorPoint(b, toward) {
  const c = center(b);
  const dx = toward.x - c.x;
  const dy = toward.y - c.y;
  if (!dx && !dy) return c;
  const hw = b.w / 2 + ARROW_GAP;
  const hh = b.h / 2 + ARROW_GAP;
  const t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity, 1);
  return { x: c.x + dx * t, y: c.y + dy * t };
}

/** Resolve an arrow's on-screen start/end, following attached shapes. */
function resolveArrow(a, byId) {
  const fromShape = a.from.id && byId[a.from.id];
  const toShape = a.to.id && byId[a.to.id];
  const fb = fromShape && getBox(fromShape);
  const tb = toShape && getBox(toShape);
  const fRef = fb ? center(fb) : a.from;
  const tRef = tb ? center(tb) : a.to;
  return {
    start: fb ? anchorPoint(fb, tRef) : { x: a.from.x, y: a.from.y },
    end: tb ? anchorPoint(tb, fRef) : { x: a.to.x, y: a.to.y },
  };
}

function distToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

// Prototype-free so an id like "constructor" can't resolve to a built-in
const indexById = (shapes) => Object.assign(Object.create(null), Object.fromEntries(shapes.map((s) => [s.id, s])));

/** Topmost shape under a point. Arrows win so they stay clickable on top of boxes. */
function hitTest(shapes, p, zoom, { boxesOnly = false, excludeId = null } = {}) {
  const tol = 6 / zoom;
  const byId = indexById(shapes);
  if (!boxesOnly) {
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i];
      if (s.type !== "arrow") continue;
      const { start, end } = resolveArrow(s, byId);
      if (distToSegment(p, start, end) <= tol) return s;
    }
  }
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    if (s.type === "arrow" || s.id === excludeId) continue;
    const b = getBox(s);
    if (p.x >= b.x - tol && p.x <= b.x + b.w + tol && p.y >= b.y - tol && p.y <= b.y + b.h + tol) return s;
  }
  return null;
}

/** Does segment a→b pass through box b (Liang–Barsky clipping)? */
function segmentCrossesBox(a, b, box) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const edges = [
    [-dx, a.x - box.x],
    [dx, box.x + box.w - a.x],
    [-dy, a.y - box.y],
    [dy, box.y + box.h - a.y],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
  }
  return true;
}

/**
 * The arrow a box is being dropped onto, if any: one that runs through the
 * middle of the box and isn't already attached to it.
 */
function findSplitTarget(shapes, box) {
  if (!box || box.type !== "rect") return null;
  const inset = Math.min(box.w, box.h) * 0.25;
  const core = { x: box.x + inset, y: box.y + inset, w: box.w - inset * 2, h: box.h - inset * 2 };
  const byId = indexById(shapes);
  for (let i = shapes.length - 1; i >= 0; i--) {
    const a = shapes[i];
    if (a.type !== "arrow" || a.from.id === box.id || a.to.id === box.id) continue;
    const { start, end } = resolveArrow(a, byId);
    if (segmentCrossesBox(start, end, core)) return a;
  }
  return null;
}

/** Turn A → B into A → box → B. */
function splitArrow(shapes, arrowId, box) {
  const c = center(box);
  const out = [];
  for (const s of shapes) {
    if (s.id !== arrowId) {
      out.push(s);
      continue;
    }
    out.push({ ...s, to: { x: c.x, y: c.y, id: box.id } });
    out.push({ id: newId(), type: "arrow", from: { x: c.x, y: c.y, id: box.id }, to: s.to });
  }
  return out;
}

/** Remove shapes; arrows attached to them stay where they were, just detached. */
function removeShapes(shapes, ids) {
  const byId = indexById(shapes);
  return shapes
    .filter((s) => !ids.has(s.id))
    .map((s) => {
      if (s.type !== "arrow") return s;
      const detachFrom = s.from.id && ids.has(s.from.id);
      const detachTo = s.to.id && ids.has(s.to.id);
      if (!detachFrom && !detachTo) return s;
      const { start, end } = resolveArrow(s, byId);
      return { ...s, from: detachFrom ? start : s.from, to: detachTo ? end : s.to };
    });
}

function contentBounds(shapes) {
  const byId = indexById(shapes);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (x, y) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const s of shapes) {
    if (s.type === "arrow") {
      const { start, end } = resolveArrow(s, byId);
      add(start.x, start.y);
      add(end.x, end.y);
    } else {
      const b = getBox(s);
      add(b.x, b.y);
      add(b.x + b.w, b.y + b.h);
    }
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/* ---------------- rendering ---------------- */

function ShapeView({ s, byId, hideText }) {
  if (s.type === "rect") {
    const lines = hideText || !s.text ? [] : wrap(s.text, s.w - 16);
    const cx = s.x + s.w / 2;
    const firstLineCenter = s.y + s.h / 2 - ((lines.length - 1) * LINE) / 2;
    return (
      <g>
        <rect x={s.x} y={s.y} width={s.w} height={s.h} rx={6} fill="none" stroke={INK} strokeWidth={2} />
        {lines.length > 0 && (
          <text fill={INK} fontSize={FONT_SIZE} fontFamily={FONT_FAMILY} textAnchor="middle">
            {lines.map((l, i) => (
              <tspan key={i} x={cx} y={firstLineCenter + i * LINE + 5.5}>
                {l}
              </tspan>
            ))}
          </text>
        )}
      </g>
    );
  }

  if (s.type === "text") {
    if (hideText) return null;
    return (
      <text fill={INK} fontSize={FONT_SIZE} fontFamily={FONT_FAMILY} xmlSpace="preserve">
        {s.text.split("\n").map((l, i) => (
          <tspan key={i} x={s.x} y={s.y + i * LINE + LINE / 2 + 5.5}>
            {l}
          </tspan>
        ))}
      </text>
    );
  }

  const { start, end } = resolveArrow(s, byId);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const head = Math.min(12, len);
  const bx = end.x - ux * head;
  const by = end.y - uy * head;
  return (
    <g>
      <line
        x1={start.x}
        y1={start.y}
        x2={bx + ux * 2}
        y2={by + uy * 2}
        stroke={INK}
        strokeWidth={2}
        strokeLinecap="round"
      />
      <polygon
        points={`${end.x},${end.y} ${bx - uy * 6},${by + ux * 6} ${bx + uy * 6},${by - ux * 6}`}
        fill={INK}
      />
    </g>
  );
}

function corners(b) {
  return [
    ["nw", b.x, b.y],
    ["ne", b.x + b.w, b.y],
    ["sw", b.x, b.y + b.h],
    ["se", b.x + b.w, b.y + b.h],
  ];
}

/* ---------------- component ---------------- */

/**
 * Read-only board for the interviewer's view of a candidate's design.
 * Fits the drawing into the available space; no editing.
 */
export function WhiteboardViewer({ shapes }) {
  const byId = useMemo(() => indexById(shapes), [shapes]);
  if (!shapes.length) {
    return (
      <div className="wb-root wb-viewer">
        <div className="wb-empty">
          <div className="wb-empty-title">Nothing drawn yet</div>
        </div>
      </div>
    );
  }
  const b = contentBounds(shapes);
  const pad = 40;
  const viewBox = `${b.x - pad} ${b.y - pad} ${Math.max(b.w, 200) + pad * 2} ${Math.max(b.h, 120) + pad * 2}`;
  return (
    <div className="wb-root wb-viewer">
      <svg className="wb-canvas" viewBox={viewBox} preserveAspectRatio="xMidYMid meet">
        {shapes.map((s) => (
          <ShapeView key={s.id} s={s} byId={byId} />
        ))}
      </svg>
    </div>
  );
}

export const DESIGN_STORE_KEY = STORE_KEY;

export default function Whiteboard({ active, onChange, sharing }) {
  const [shapes, setShapes] = usePersistentState(STORE_KEY, []);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    if (onChangeRef.current) onChangeRef.current(shapes);
  }, [shapes]);
  const [tool, setTool] = useState("select");
  const [selectedId, setSelectedId] = useState(null);
  const [hoverId, setHoverId] = useState(null); // shape an arrow end would attach to
  const [splitId, setSplitId] = useState(null); // arrow a dragged box would split
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
  const [editingId, setEditingId] = useState(null);
  const [draft, setDraft] = useState("");
  const [, forceRender] = useState(0);

  const svgRef = useRef(null);
  const contentRef = useRef(null);
  const textareaRef = useRef(null);
  const shapesRef = useRef(shapes);
  const viewRef = useRef(view);
  const dragRef = useRef(null);
  const editRef = useRef(null); // { id, before }
  const draftRef = useRef(draft);
  const past = useRef([]);
  const future = useRef([]);

  shapesRef.current = shapes;
  viewRef.current = view;
  draftRef.current = draft;

  const byId = useMemo(() => indexById(shapes), [shapes]);

  /* ---- state updates + undo history ---- */

  const apply = useCallback(
    (next) => {
      shapesRef.current = next;
      setShapes(next);
    },
    [setShapes]
  );

  const commit = useCallback((before) => {
    if (JSON.stringify(before) === JSON.stringify(shapesRef.current)) return;
    past.current.push(before);
    if (past.current.length > 100) past.current.shift();
    future.current = [];
    forceRender((n) => n + 1);
  }, []);

  const updateShape = (id, fn) => apply(shapesRef.current.map((s) => (s.id === id ? fn(s) : s)));

  const undo = useCallback(() => {
    if (!past.current.length) return;
    future.current.push(shapesRef.current);
    apply(past.current.pop());
    setSelectedId(null);
  }, [apply]);

  const redo = useCallback(() => {
    if (!future.current.length) return;
    past.current.push(shapesRef.current);
    apply(future.current.pop());
    setSelectedId(null);
  }, [apply]);

  /* ---- text editing ---- */

  const startEdit = useCallback((id, before) => {
    const s = shapesRef.current.find((x) => x.id === id);
    if (!s) return;
    editRef.current = { id, before: before || shapesRef.current };
    setDraft(s.text);
    setEditingId(id);
    setSelectedId(id);
  }, []);

  const finishEdit = useCallback(() => {
    const edit = editRef.current;
    if (!edit) return;
    editRef.current = null;
    setEditingId(null);
    const text = draftRef.current;
    const s = shapesRef.current.find((x) => x.id === edit.id);
    if (s) {
      if (s.type === "text" && !text.trim()) {
        apply(removeShapes(shapesRef.current, new Set([s.id])));
        setSelectedId(null);
      } else {
        apply(shapesRef.current.map((x) => (x.id === s.id ? { ...x, text } : x)));
      }
    }
    commit(edit.before);
  }, [apply, commit]);

  useEffect(() => {
    const el = textareaRef.current;
    if (editingId && el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [editingId]);

  const createText = (p, before) => {
    const s = { id: newId(), type: "text", x: p.x, y: p.y - LINE / 2, text: "" };
    apply([...shapesRef.current, s]);
    setTool("select");
    startEdit(s.id, before);
  };

  /* ---- pointer interaction ---- */

  const toWorld = (e) => {
    const r = svgRef.current.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (e.clientX - r.left - v.x) / v.zoom, y: (e.clientY - r.top - v.y) / v.zoom };
  };

  const handleAt = (s, p) => {
    const tol = HANDLE / viewRef.current.zoom;
    if (s.type === "rect") {
      const hit = corners(s).find(([, x, y]) => Math.abs(p.x - x) <= tol && Math.abs(p.y - y) <= tol);
      return hit && { mode: "resize", corner: hit[0] };
    }
    if (s.type === "arrow") {
      const { start, end } = resolveArrow(s, indexById(shapesRef.current));
      if (Math.hypot(p.x - end.x, p.y - end.y) <= tol) return { mode: "arrow-end", end: "to" };
      if (Math.hypot(p.x - start.x, p.y - start.y) <= tol) return { mode: "arrow-end", end: "from" };
    }
    return null;
  };

  const onPointerDown = (e) => {
    if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1) return;
    finishEdit();
    svgRef.current.setPointerCapture(e.pointerId);
    const p = toWorld(e);
    const before = shapesRef.current;
    const zoom = viewRef.current.zoom;

    // Middle mouse always pans
    if (e.button === 1 || tool === "select") {
      const sel = e.button !== 1 && selectedId && shapesRef.current.find((s) => s.id === selectedId);
      const handle = sel && handleAt(sel, p);
      if (handle) {
        dragRef.current = { ...handle, id: sel.id, orig: sel, before };
        return;
      }
      const hit = e.button !== 1 && hitTest(shapesRef.current, p, zoom);
      if (hit) {
        setSelectedId(hit.id);
        dragRef.current = { mode: "move", id: hit.id, start: p, orig: hit, before };
      } else {
        setSelectedId(null);
        dragRef.current = { mode: "pan", startX: e.clientX, startY: e.clientY, orig: viewRef.current };
      }
      return;
    }

    if (tool === "text") {
      const hit = hitTest(shapesRef.current, p, zoom, { boxesOnly: true });
      if (hit) {
        setTool("select");
        startEdit(hit.id);
      } else {
        createText(p, before);
      }
      return;
    }

    if (tool === "rect") {
      const s = { id: newId(), type: "rect", x: p.x, y: p.y, w: 0, h: 0, text: "" };
      apply([...shapesRef.current, s]);
      setSelectedId(s.id);
      dragRef.current = { mode: "create-rect", id: s.id, start: p, before };
      return;
    }

    if (tool === "arrow") {
      const hit = hitTest(shapesRef.current, p, zoom, { boxesOnly: true });
      const s = {
        id: newId(),
        type: "arrow",
        from: hit ? { x: p.x, y: p.y, id: hit.id } : { x: p.x, y: p.y },
        to: { x: p.x, y: p.y },
      };
      apply([...shapesRef.current, s]);
      setSelectedId(s.id);
      dragRef.current = { mode: "arrow-end", end: "to", id: s.id, creating: true, start: p, before };
    }
  };

  const onPointerMove = (e) => {
    const d = dragRef.current;
    const p = toWorld(e);

    if (!d) {
      // Hover feedback only: show a move cursor over shapes in select mode
      if (tool === "select" && e.pointerType === "mouse") {
        const over = hitTest(shapesRef.current, p, viewRef.current.zoom);
        svgRef.current.style.cursor = over ? "move" : "";
      }
      return;
    }

    switch (d.mode) {
      case "pan":
        setView({ ...d.orig, x: d.orig.x + e.clientX - d.startX, y: d.orig.y + e.clientY - d.startY });
        break;
      case "move": {
        const dx = p.x - d.start.x;
        const dy = p.y - d.start.y;
        const o = d.orig;
        updateShape(d.id, (s) =>
          s.type === "arrow"
            ? {
                ...s,
                from: o.from.id ? o.from : { x: o.from.x + dx, y: o.from.y + dy },
                to: o.to.id ? o.to : { x: o.to.x + dx, y: o.to.y + dy },
              }
            : { ...s, x: o.x + dx, y: o.y + dy }
        );
        if (o.type === "rect") {
          const moved = shapesRef.current.find((s) => s.id === d.id);
          const target = findSplitTarget(shapesRef.current, moved);
          setSplitId(target ? target.id : null);
        }
        break;
      }
      case "resize": {
        const o = d.orig;
        const fixedX = d.corner.includes("w") ? o.x + o.w : o.x;
        const fixedY = d.corner.includes("n") ? o.y + o.h : o.y;
        updateShape(d.id, (s) => ({
          ...s,
          x: Math.min(fixedX, p.x),
          y: Math.min(fixedY, p.y),
          w: Math.max(20, Math.abs(p.x - fixedX)),
          h: Math.max(20, Math.abs(p.y - fixedY)),
        }));
        break;
      }
      case "create-rect":
        updateShape(d.id, (s) => ({
          ...s,
          x: Math.min(d.start.x, p.x),
          y: Math.min(d.start.y, p.y),
          w: Math.abs(p.x - d.start.x),
          h: Math.abs(p.y - d.start.y),
        }));
        {
          const drawn = shapesRef.current.find((s) => s.id === d.id);
          const target = drawn.w >= 10 || drawn.h >= 10 ? findSplitTarget(shapesRef.current, drawn) : null;
          setSplitId(target ? target.id : null);
        }
        break;
      case "arrow-end": {
        const arrow = shapesRef.current.find((s) => s.id === d.id);
        const otherId = arrow && arrow[d.end === "to" ? "from" : "to"].id;
        const target = hitTest(shapesRef.current, p, viewRef.current.zoom, { boxesOnly: true, excludeId: otherId });
        setHoverId(target ? target.id : null);
        updateShape(d.id, (s) => ({ ...s, [d.end]: { x: p.x, y: p.y } }));
        break;
      }
      default:
    }
  };

  const onPointerUp = (e) => {
    const d = dragRef.current;
    dragRef.current = null;
    setHoverId(null);
    setSplitId(null);
    if (!d || d.mode === "pan") return;
    const p = toWorld(e);

    if (d.mode === "create-rect") {
      const s = shapesRef.current.find((x) => x.id === d.id);
      if (s && s.w < 10 && s.h < 10) {
        // A click instead of a drag: drop a default-sized box centered there
        updateShape(d.id, (x) => ({ ...x, x: d.start.x - 80, y: d.start.y - 40, w: 160, h: 80 }));
      }
      setTool("select");
    }

    // Dropping a box onto an arrow splits it: A → box → B
    if (d.mode === "move" || d.mode === "create-rect") {
      const box = shapesRef.current.find((x) => x.id === d.id);
      const target = findSplitTarget(shapesRef.current, box);
      if (target) apply(splitArrow(shapesRef.current, target.id, box));
    }

    if (d.mode === "arrow-end") {
      const arrow = shapesRef.current.find((x) => x.id === d.id);
      const otherId = arrow && arrow[d.end === "to" ? "from" : "to"].id;
      const target = hitTest(shapesRef.current, p, viewRef.current.zoom, { boxesOnly: true, excludeId: otherId });
      if (target) updateShape(d.id, (s) => ({ ...s, [d.end]: { x: p.x, y: p.y, id: target.id } }));
      if (d.creating) {
        setTool("select");
        if (!target && Math.hypot(p.x - d.start.x, p.y - d.start.y) < 8) {
          // Just a click: don't leave a zero-length arrow behind
          apply(shapesRef.current.filter((s) => s.id !== d.id));
          setSelectedId(null);
          return;
        }
      }
    }

    commit(d.before);
  };

  const onDoubleClick = (e) => {
    if (tool !== "select") return;
    const p = toWorld(e);
    const hit = hitTest(shapesRef.current, p, viewRef.current.zoom);
    if (hit && hit.type !== "arrow") startEdit(hit.id);
    else if (!hit) createText(p, shapesRef.current);
  };

  // Wheel: scroll pans, Ctrl/Cmd+scroll (or trackpad pinch) zooms around the cursor
  useEffect(() => {
    const svg = svgRef.current;
    const onWheel = (e) => {
      e.preventDefault();
      const v = viewRef.current;
      if (e.ctrlKey || e.metaKey) {
        const r = svg.getBoundingClientRect();
        const cx = e.clientX - r.left;
        const cy = e.clientY - r.top;
        const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * Math.exp(-e.deltaY * 0.002)));
        setView({ zoom, x: cx - ((cx - v.x) / v.zoom) * zoom, y: cy - ((cy - v.y) / v.zoom) * zoom });
      } else {
        setView({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY });
      }
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, []);

  const zoomBy = (factor) => {
    const r = svgRef.current.getBoundingClientRect();
    const v = viewRef.current;
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * factor));
    const cx = r.width / 2;
    const cy = r.height / 2;
    setView({ zoom, x: cx - ((cx - v.x) / v.zoom) * zoom, y: cy - ((cy - v.y) / v.zoom) * zoom });
  };

  /* ---- commands ---- */

  const deleteSelected = useCallback(() => {
    if (!selectedId) return;
    const before = shapesRef.current;
    apply(removeShapes(before, new Set([selectedId])));
    setSelectedId(null);
    commit(before);
  }, [selectedId, apply, commit]);

  const duplicateSelected = useCallback(() => {
    const s = shapesRef.current.find((x) => x.id === selectedId);
    if (!s || s.type === "arrow") return;
    const before = shapesRef.current;
    const copy = { ...s, id: newId(), x: s.x + 24, y: s.y + 24 };
    apply([...before, copy]);
    setSelectedId(copy.id);
    commit(before);
  }, [selectedId, apply, commit]);

  const clearBoard = () => {
    if (!shapesRef.current.length) return;
    if (!window.confirm("Clear the whole board? (Ctrl+Z can bring it back until you leave the page.)")) return;
    const before = shapesRef.current;
    apply([]);
    setSelectedId(null);
    commit(before);
  };

  const exportPng = () => {
    finishEdit();
    const list = shapesRef.current;
    if (!list.length) return;
    const pad = 32;
    const b = contentBounds(list);
    const x = b.x - pad;
    const y = b.y - pad;
    const w = Math.ceil(b.w + pad * 2);
    const h = Math.ceil(b.h + pad * 2);

    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("xmlns", NS);
    svg.setAttribute("width", w);
    svg.setAttribute("height", h);
    svg.setAttribute("viewBox", `${x} ${y} ${w} ${h}`);
    const bg = document.createElementNS(NS, "rect");
    bg.setAttribute("x", x);
    bg.setAttribute("y", y);
    bg.setAttribute("width", w);
    bg.setAttribute("height", h);
    bg.setAttribute("fill", BG);
    svg.appendChild(bg);
    const content = contentRef.current.cloneNode(true);
    content.removeAttribute("transform");
    svg.appendChild(content);

    const scale = 2; // crisp on high-DPI screens
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = w * scale;
      canvas.height = h * scale;
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "design.png";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
    track("workspace-design-export", "Workspace: exported design PNG");
  };

  /* ---- keyboard ---- */

  useEffect(() => {
    if (!active) return undefined;
    const onKey = (e) => {
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && key === "z") {
        e.preventDefault();
        e.shiftKey ? redo() : undo();
      } else if (mod && key === "y") {
        e.preventDefault();
        redo();
      } else if (mod && key === "d") {
        e.preventDefault();
        duplicateSelected();
      } else if (mod) {
        // leave other shortcuts (copy, reload, ...) to the browser
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        deleteSelected();
      } else if (e.key === "Escape") {
        setSelectedId(null);
        setTool("select");
      } else if (e.key === "Enter" && selectedId) {
        const s = shapesRef.current.find((x) => x.id === selectedId);
        if (s && s.type !== "arrow") {
          e.preventDefault();
          startEdit(s.id);
        }
      } else if (TOOL_KEYS[key]) {
        setTool(TOOL_KEYS[key]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, selectedId, undo, redo, deleteSelected, duplicateSelected, startEdit]);

  /* ---- render ---- */

  const z = view.zoom;
  const selected = selectedId && byId[selectedId];
  const editing = editingId && byId[editingId];
  const hovered = hoverId && byId[hoverId];

  let editor = null;
  if (editing) {
    const common = {
      ref: textareaRef,
      className: "wb-editor",
      value: draft,
      spellCheck: false,
      onChange: (e) => setDraft(e.target.value),
      onBlur: finishEdit,
      onKeyDown: (e) => {
        if (e.key === "Escape" || ((e.ctrlKey || e.metaKey) && e.key === "Enter")) {
          e.preventDefault();
          finishEdit();
        }
      },
    };
    const font = { fontSize: FONT_SIZE * z, lineHeight: `${LINE * z}px`, fontFamily: FONT_FAMILY };
    if (editing.type === "rect") {
      const lines = wrap(draft, editing.w - 16).length;
      const padY = Math.max(0, (editing.h - lines * LINE) / 2) * z;
      editor = (
        <textarea
          {...common}
          placeholder="Label"
          style={{
            ...font,
            left: view.x + editing.x * z,
            top: view.y + editing.y * z,
            width: editing.w * z,
            height: editing.h * z,
            padding: `${padY}px ${8 * z}px 0`,
            textAlign: "center",
          }}
        />
      );
    } else {
      const lines = draft.split("\n");
      const w = Math.max(40, ...lines.map(textWidth)) + 24;
      editor = (
        <textarea
          {...common}
          wrap="off"
          placeholder="Text"
          style={{
            ...font,
            left: view.x + editing.x * z,
            top: view.y + editing.y * z,
            width: w * z,
            height: lines.length * LINE * z,
            padding: 0,
          }}
        />
      );
    }
  }

  const gridSize = 24 * z;

  return (
    <div
      className="wb-root"
      style={{ backgroundSize: `${gridSize}px ${gridSize}px`, backgroundPosition: `${view.x}px ${view.y}px` }}
    >
      {/* Toolbar */}
      <div className="wb-toolbar">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            className={`wb-tool ${tool === t.id ? "wb-tool-on" : ""}`}
            onClick={() => setTool(t.id)}
            title={`${t.label} (${t.key})`}
          >
            <span className="wb-tool-icon">{t.icon}</span>
            <span className="wb-tool-label">{t.label}</span>
          </button>
        ))}
        <span className="wb-sep" />
        <button className="wb-tool" onClick={undo} disabled={!past.current.length} title="Undo (Ctrl+Z)">
          ↶
        </button>
        <button className="wb-tool" onClick={redo} disabled={!future.current.length} title="Redo (Ctrl+Y)">
          ↷
        </button>
        <button className="wb-tool" onClick={deleteSelected} disabled={!selected} title="Delete (Del)">
          🗑
        </button>
        <span className="wb-sep" />
        <button className="wb-tool" onClick={exportPng} disabled={!shapes.length} title="Download as PNG">
          ⤓ <span className="wb-tool-label">PNG</span>
        </button>
        <button className="wb-tool" onClick={clearBoard} disabled={!shapes.length} title="Clear the board">
          <span className="wb-tool-label">Clear</span>
        </button>
      </div>

      <svg
        ref={svgRef}
        className={`wb-canvas wb-tool-${tool}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
      >
        <g ref={contentRef} transform={`translate(${view.x} ${view.y}) scale(${z})`}>
          {shapes.map((s) => (
            <ShapeView key={s.id} s={s} byId={byId} hideText={s.id === editingId} />
          ))}
        </g>

        {/* Selection and hover overlays (not part of the export) */}
        <g transform={`translate(${view.x} ${view.y}) scale(${z})`} pointerEvents="none">
          {splitId && byId[splitId] && (() => {
            const { start, end } = resolveArrow(byId[splitId], byId);
            return (
              <line
                x1={start.x}
                y1={start.y}
                x2={end.x}
                y2={end.y}
                stroke={ACCENT}
                strokeWidth={6 / z}
                strokeOpacity={0.45}
                strokeLinecap="round"
              />
            );
          })()}
          {hovered && (() => {
            const b = getBox(hovered);
            return (
              <rect
                x={b.x - 4}
                y={b.y - 4}
                width={b.w + 8}
                height={b.h + 8}
                rx={8}
                fill="rgba(59,158,255,0.08)"
                stroke={ACCENT}
                strokeWidth={2 / z}
              />
            );
          })()}
          {selected && selected.type !== "arrow" && (() => {
            const b = getBox(selected);
            const pad = 4 / z;
            const hs = HANDLE / z;
            return (
              <>
                <rect
                  x={b.x - pad}
                  y={b.y - pad}
                  width={b.w + pad * 2}
                  height={b.h + pad * 2}
                  fill="none"
                  stroke={ACCENT}
                  strokeWidth={1 / z}
                  strokeDasharray={`${4 / z} ${3 / z}`}
                />
                {selected.type === "rect" &&
                  corners(b).map(([c, x, y]) => (
                    <rect
                      key={c}
                      x={x - hs / 2}
                      y={y - hs / 2}
                      width={hs}
                      height={hs}
                      fill={BG}
                      stroke={ACCENT}
                      strokeWidth={1.5 / z}
                    />
                  ))}
              </>
            );
          })()}
          {selected && selected.type === "arrow" && (() => {
            const { start, end } = resolveArrow(selected, byId);
            return [start, end].map((pt, i) => (
              <circle key={i} cx={pt.x} cy={pt.y} r={5 / z} fill={BG} stroke={ACCENT} strokeWidth={1.5 / z} />
            ));
          })()}
        </g>
      </svg>

      {editor}

      {shapes.length === 0 && !editing && (
        <div className="wb-empty">
          <div className="wb-empty-title">Sketch your design</div>
          <div>
            <b>Box</b> (R) · <b>Text</b> (T) · <b>Arrow</b> (A): drag from one box to another to connect them
          </div>
          <div>Double-click anywhere to type · Double-click a box to label it</div>
        </div>
      )}

      <div className="wb-status">
        <button className="wb-zoom" onClick={() => zoomBy(1 / 1.2)} title="Zoom out">−</button>
        <button className="wb-zoom wb-zoom-pct" onClick={() => setView({ x: 0, y: 0, zoom: 1 })} title="Reset view">
          {Math.round(z * 100)}%
        </button>
        <button className="wb-zoom" onClick={() => zoomBy(1.2)} title="Zoom in">+</button>
        <span className="wb-hint">
          Drag empty space to pan · Ctrl+scroll to zoom · {sharing ? "Shared live with the interviewer" : "Saved on this device only"}
        </span>
      </div>
    </div>
  );
}
