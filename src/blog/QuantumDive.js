import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./quantumDive.css";

/*
 * Plays when the Quantum Journal is opened. One qubit becomes a surface code:
 *
 *   sphere    a Bloch sphere draws itself in; an H gate puts it on the equator
 *   split     it shrinks and splits into five qubits (3 data, 2 ancilla)
 *   circuit   wires draw out and a syndrome-extraction circuit runs:
 *             CNOTs onto the ancillas, which are measured (checks Z0Z1, Z1Z2)
 *   lattice   the qubits slide into a distance-5 rotated surface code,
 *             which grows outward from them
 *   cycle     one error-correction round: a bit flips, the two neighbouring
 *             Z checks light up, the decoder pairs them, the flip is undone
 *   reveal    the blog is switched in underneath and the overlay zooms away
 *
 * Drawn on a 2D canvas with thin lines. Click or press any key to skip;
 * skipped entirely for prefers-reduced-motion.
 */

const T_DRAW = 250;
const T_H0 = 700;
const T_H1 = 1150;
const T_SPLIT0 = 1150;
const T_SPLIT1 = 1750;
const T_WIRE0 = 1750;
const T_WIRE1 = 2300;
const T_RUN1 = 2700;
const T_MORPH0 = 2700;
const T_MORPH1 = 3300;
const T_ERR = 3650;
const T_SYN = 4000;
const T_DEC = 4350;
const T_FIX = 4750;
const T_REVEAL = 5000;
const T_DONE = 5650;

const STEPS = [
  { at: 500, gate: "", text: "|ψ⟩ = |0⟩" },
  { at: T_H0, gate: "H", text: "|ψ⟩ = (|0⟩ + |1⟩) / √2" },
  { at: T_SPLIT0 + 100, gate: "", text: "one qubit is too fragile, so use five" },
  { at: T_WIRE0, gate: "CNOT", text: "measure parities, not the data: Z₀Z₁ · Z₁Z₂" },
  { at: T_MORPH0 + 150, gate: "", text: "scale it up: surface code, d = 5" },
  { at: T_ERR, gate: "X", text: "a bit flips" },
  { at: T_SYN, gate: "M", text: "two checks light up" },
  { at: T_DEC, gate: "decode", text: "the decoder pairs them" },
  { at: T_FIX, gate: "✓", text: "corrected" },
];

export function shouldAnimateDive() {
  return !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const easeInOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
const easeIn = (x) => x * x * x;
const phase = (t, a, b) => clamp01((t - a) / (b - a));
const lerp = (a, b, k) => a + (b - a) * k;

const LINE = "214, 226, 245";
const CYAN = "92, 225, 230";
const VIOLET = "167, 139, 250";
const AMBER = "245, 184, 92";
const rgba = (c, a) => `rgba(${c}, ${Math.max(0, a)})`;

const ELEV = 0.32; // view the spheres from slightly above the equator

// Orthographic projection of a unit-sphere point onto a sphere drawn at (x, y)
// with radius r. Returns screen coordinates and depth (> 0 is the front).
function projector(x, y, r, az) {
  const ce = Math.cos(ELEV);
  const se = Math.sin(ELEV);
  const ca = Math.cos(az);
  const sa = Math.sin(az);
  return ([px, py, pz]) => {
    const xr = px * ca - py * sa;
    const yr = px * sa + py * ca;
    return { x: x + xr * r, y: y - (pz * ce - yr * se) * r, d: yr * ce + pz * se };
  };
}

/*
 * A Bloch sphere. `draw` (0..1) traces it in; `detail` (0..1) fades the
 * meridian, axes and pole labels, which are dropped when it gets small.
 */
function drawBloch(ctx, { x, y, r, v, az, alpha = 1, draw = 1, detail = 1, grow = 1, tint = CYAN }) {
  if (alpha <= 0.01) return;
  const P = projector(x, y, r, az);
  const small = r < 50;
  ctx.lineWidth = 1;

  ctx.strokeStyle = rgba(LINE, 0.55 * alpha);
  ctx.beginPath();
  ctx.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * draw);
  ctx.stroke();

  const ring = (pt, a) => {
    if (a <= 0.01) return;
    const N = small ? 40 : 96;
    const upto = Math.round(N * draw);
    for (let i = 0; i < upto; i++) {
      const p0 = P(pt((i / N) * Math.PI * 2));
      const p1 = P(pt(((i + 1) / N) * Math.PI * 2));
      const front = p0.d + p1.d > 0;
      ctx.setLineDash(front ? [] : small ? [1, 2] : [2, 4]);
      ctx.strokeStyle = rgba(LINE, front ? a : a * 0.55);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  };
  ring((a) => [Math.cos(a), Math.sin(a), 0], 0.4 * alpha);
  ring((a) => [Math.cos(a), 0, Math.sin(a)], 0.16 * alpha * detail);

  const axisA = 0.3 * draw * detail * alpha;
  if (axisA > 0.01) {
    ctx.setLineDash([1, 4]);
    for (const [v3, a] of [[[0, 0, 1.18], axisA * 1.4], [[1, 0, 0], axisA], [[0, 1, 0], axisA]]) {
      const p0 = P(v3.map((c) => -c));
      const p1 = P(v3);
      ctx.strokeStyle = rgba(LINE, a);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  if (detail > 0.01) {
    ctx.font = `${Math.round(Math.max(13, r * 0.12))}px ui-monospace, "SF Mono", Consolas, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = rgba(LINE, 0.75 * detail * alpha * draw);
    const top = P([0, 0, 1.36]);
    const bot = P([0, 0, -1.36]);
    ctx.fillText("|0⟩", top.x, top.y);
    ctx.fillText("|1⟩", bot.x, bot.y);
  }

  if (grow > 0) {
    const o = P([0, 0, 0]);
    const tip = P(v.map((c) => c * grow));
    ctx.strokeStyle = rgba(tint, alpha);
    ctx.lineWidth = small ? 1.25 : 1.5;
    ctx.beginPath();
    ctx.moveTo(o.x, o.y);
    ctx.lineTo(tip.x, tip.y);
    ctx.stroke();
    ctx.fillStyle = rgba(tint, alpha);
    ctx.beginPath();
    ctx.arc(tip.x, tip.y, small ? 2 : 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ---------- the five-qubit circuit ----------

const ROLES = ["d", "a", "d", "a", "d"]; // data and ancilla rows, top to bottom
const GATES = [
  { f: 0.2, c: 0, t: 1 },
  { f: 0.36, c: 2, t: 1 },
  { f: 0.52, c: 2, t: 3 },
  { f: 0.68, c: 4, t: 3 },
];
const MEASURE_F = 0.86;

// Where each circuit qubit ends up on the lattice (grid units, centre = 2, 2).
// The ancillas become the two Z checks that share the middle data qubit.
const LATTICE_TARGET = [[1, 2], [1.5, 1.5], [2, 2], [2.5, 2.5], [3, 2]];

function buildLattice() {
  const plaq = [];
  const corner = (a, b) => [[a, b], [a + 1, b], [a + 1, b + 1], [a, b + 1]];
  for (let a = 0; a < 4; a++) {
    for (let b = 0; b < 4; b++) {
      plaq.push({ a, b, z: (a + b) % 2 === 0, pts: corner(a, b), cx: a + 0.5, cy: b + 0.5 });
    }
  }
  // Weight-2 checks on the boundary: X on top and bottom, Z on left and right.
  const half = (a, b, z, side) => {
    const mx = side === "top" || side === "bottom" ? a + 0.5 : a === -1 ? 0 : 4;
    const my = side === "left" || side === "right" ? b + 0.5 : b === -1 ? 0 : 4;
    plaq.push({ a, b, z, side, mx, my, cx: mx, cy: my });
  };
  [0, 2].forEach((a) => half(a, -1, false, "top"));
  [1, 3].forEach((a) => half(a, 4, false, "bottom"));
  [1, 3].forEach((b) => half(-1, b, true, "left"));
  [0, 2].forEach((b) => half(4, b, true, "right"));
  return plaq;
}

function runScene(canvas, errorAt, start) {
  const ctx = canvas.getContext("2d");
  let w = 0;
  let h = 0;
  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  };
  resize();
  window.addEventListener("resize", resize);

  const plaquettes = buildLattice();
  const [ei, ej] = errorAt;
  // An X error on a bulk data qubit flips the two Z checks diagonal to it.
  const flagged = plaquettes.filter(
    (p) => p.z && !p.side && p.a >= ei - 1 && p.a <= ei && p.b >= ej - 1 && p.b <= ej
  );
  const trace = [];
  let raf = 0;

  const frame = (now) => {
    const t = now - start;
    // Keep U in sync with .bq-caption in quantumDive.css.
    const U = Math.min(w * 0.3, h * 0.2);
    const cx = w / 2;
    const cy = h / 2 - U * 0.12;
    const az = -0.6 + t / 4000;

    const rq = U * 0.13; // small qubit radius
    const g = U * 0.48; // circuit row gap
    const Wc = Math.min(w * 0.84, U * 4.2);
    const xq = cx - Wc / 2;
    const xStart = xq + rq;
    const xEnd = xq + Wc;
    const rowPos = (r) => ({ x: xq, y: cy + (r - 2) * g });
    const s = U * 0.44; // lattice spacing
    const latPos = (i, j) => ({ x: cx + (i - 2) * s, y: cy + (j - 2) * s });
    const dotR = Math.max(2.5, U * 0.022);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const dpr = canvas.width / w;
    const zoom = 1 + 3 * easeIn(phase(t, T_REVEAL - 150, T_DONE));
    ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * cx * (1 - zoom), dpr * cy * (1 - zoom));
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // ----- sphere: draw in, H gate -----
    const hk = easeInOut(phase(t, T_H0, T_H1));
    const hState = [Math.sin((Math.PI / 2) * hk), 0, Math.cos((Math.PI / 2) * hk)];
    const k1 = easeInOut(phase(t, T_SPLIT0, T_SPLIT0 + 450));

    if (t < T_SPLIT1) {
      const main = { x: lerp(cx, xq, k1), y: lerp(cy, rowPos(2).y, k1) };
      const R = lerp(U, rq, k1);
      if (t > T_H0 && t < T_SPLIT0) {
        trace.push(hState);
        if (trace.length > 60) trace.shift();
      }
      const P = projector(main.x, main.y, R, az);
      for (let i = 1; i < trace.length; i++) {
        const a = P(trace[i - 1]);
        const b = P(trace[i]);
        ctx.strokeStyle = rgba(CYAN, (i / trace.length) * 0.45 * (1 - k1));
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      drawBloch(ctx, {
        x: main.x,
        y: main.y,
        r: R,
        v: hState,
        az,
        draw: easeInOut(phase(t, T_DRAW, T_DRAW + 650)),
        detail: 1 - k1,
        grow: t < T_DRAW + 450 ? 0 : easeOut(phase(t, T_DRAW + 450, T_H0)),
      });

      // The other four qubits emerge from it.
      const k2 = easeInOut(phase(t, T_SPLIT0 + 250, T_SPLIT1));
      if (k2 > 0) {
        for (let r = 0; r < 5; r++) {
          if (r === 2) continue;
          const target = rowPos(r);
          drawBloch(ctx, {
            x: lerp(main.x, target.x, k2),
            y: lerp(main.y, target.y, k2),
            r: rq * lerp(0.3, 1, k2),
            v: ROLES[r] === "d" ? [1, 0, 0] : [0, 0, 1],
            az,
            alpha: k2,
            detail: 0,
            tint: ROLES[r] === "d" ? CYAN : VIOLET,
          });
        }
      }
    }

    // ----- circuit -----
    if (t >= T_SPLIT1 && t < T_MORPH0 + 400) {
      const fade = 1 - phase(t, T_MORPH0, T_MORPH0 + 300);
      const p = easeInOut(phase(t, T_WIRE0, T_WIRE1));
      const xAt = (f) => xStart + f * (xEnd - xStart);
      const wireEnd = xStart + p * (xEnd - xStart);
      const sweep = phase(t, T_WIRE1, T_RUN1);
      const sweepX = xAt(sweep);
      const gr = Math.max(6, rq * 0.5);

      for (let r = 0; r < 5; r++) {
        const y = rowPos(r).y;
        const end = ROLES[r] === "a" ? Math.min(wireEnd, xAt(MEASURE_F) - gr * 1.2) : wireEnd;
        ctx.strokeStyle = rgba(LINE, 0.35 * fade);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(xStart, y);
        ctx.lineTo(end, y);
        ctx.stroke();
      }

      const gateColor = (f) => (sweep > 0 && sweepX >= xAt(f) ? CYAN : LINE);
      for (const gate of GATES) {
        const a = clamp01((p - gate.f) * 10) * fade;
        if (a <= 0) continue;
        const x = xAt(gate.f);
        const yc = rowPos(gate.c).y;
        const yt = rowPos(gate.t).y;
        const col = gateColor(gate.f);
        ctx.strokeStyle = rgba(col, 0.8 * a);
        ctx.fillStyle = rgba(col, 0.9 * a);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, yc);
        ctx.lineTo(x, yt + (yt > yc ? gr : -gr));
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, yc, Math.max(2.5, gr * 0.3), 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x, yt, gr, 0, Math.PI * 2);
        ctx.moveTo(x - gr, yt);
        ctx.lineTo(x + gr, yt);
        ctx.moveTo(x, yt - gr);
        ctx.lineTo(x, yt + gr);
        ctx.stroke();
      }

      const ma = clamp01((p - MEASURE_F) * 10) * fade;
      if (ma > 0) {
        const x = xAt(MEASURE_F);
        for (const r of [1, 3]) {
          const y = rowPos(r).y;
          const bw = gr * 2.4;
          const bh = gr * 2;
          ctx.fillStyle = "#05070d";
          ctx.strokeStyle = rgba(gateColor(MEASURE_F), 0.8 * ma);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.rect(x - bw / 2, y - bh / 2, bw, bh);
          ctx.fill();
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(x, y + bh * 0.25, bh * 0.32, Math.PI * 1.15, Math.PI * 1.85);
          ctx.moveTo(x, y + bh * 0.25);
          ctx.lineTo(x + bh * 0.22, y - bh * 0.22);
          ctx.stroke();
        }
      }

      if (sweep > 0 && sweep < 1) {
        ctx.strokeStyle = rgba(CYAN, 0.5 * Math.sin(Math.PI * sweep));
        ctx.beginPath();
        ctx.moveTo(sweepX, rowPos(0).y - g * 0.5);
        ctx.lineTo(sweepX, rowPos(4).y + g * 0.5);
        ctx.stroke();
      }

      // The qubits themselves, until they start moving to the lattice.
      if (t < T_MORPH0) {
        for (let r = 0; r < 5; r++) {
          const pos = rowPos(r);
          drawBloch(ctx, {
            x: pos.x,
            y: pos.y,
            r: rq,
            v: ROLES[r] === "d" ? [1, 0, 0] : [0, 0, 1],
            az,
            detail: 0,
            tint: ROLES[r] === "d" ? CYAN : VIOLET,
          });
        }
      }
    }

    // ----- surface code -----
    if (t >= T_MORPH0) {
      const km = easeInOut(phase(t, T_MORPH0 + 100, T_MORPH1));
      const grown = (gx, gy) => {
        const d = Math.hypot(gx - 2, gy - 2) * 140;
        return easeOut(phase(t, T_MORPH0 + 300 + d, T_MORPH0 + 600 + d));
      };
      const syn = phase(t, T_SYN, T_SYN + 200) * (1 - phase(t, T_FIX, T_FIX + 300));

      for (const pl of plaquettes) {
        const a = grown(pl.cx, pl.cy);
        if (a <= 0) continue;
        const col = pl.z ? CYAN : VIOLET;
        const lit = flagged.includes(pl) ? syn : 0;
        ctx.beginPath();
        if (pl.side) {
          const c = latPos(pl.mx, pl.my);
          const from = { top: Math.PI, bottom: 0, left: Math.PI / 2, right: -Math.PI / 2 }[pl.side];
          ctx.arc(c.x, c.y, s / 2, from, from + Math.PI);
          ctx.closePath();
        } else {
          pl.pts.forEach(([i, j], n) => {
            const q = latPos(i, j);
            if (n) ctx.lineTo(q.x, q.y);
            else ctx.moveTo(q.x, q.y);
          });
          ctx.closePath();
        }
        ctx.fillStyle = rgba(col, 0.08 * a);
        ctx.fill();
        if (lit > 0) {
          ctx.fillStyle = rgba(AMBER, 0.28 * lit);
          ctx.fill();
        }
        ctx.strokeStyle = rgba(col, 0.38 * a);
        ctx.lineWidth = 1;
        ctx.stroke();
        if (lit > 0) {
          const c = latPos(pl.cx, pl.cy);
          ctx.fillStyle = rgba(AMBER, lit);
          ctx.beginPath();
          ctx.arc(c.x, c.y, dotR * 1.1, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Decoder: pair the two defects through the flipped qubit.
      const dk = phase(t, T_DEC, T_DEC + 300);
      const dFade = 1 - phase(t, T_FIX + 100, T_FIX + 400);
      if (dk > 0 && dFade > 0 && flagged.length === 2) {
        const p0 = latPos(flagged[0].cx, flagged[0].cy);
        const p1 = latPos(ei, ej);
        const p2 = latPos(flagged[1].cx, flagged[1].cy);
        ctx.strokeStyle = rgba(AMBER, 0.9 * dFade);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        if (dk < 0.5) {
          ctx.lineTo(lerp(p0.x, p1.x, dk * 2), lerp(p0.y, p1.y, dk * 2));
        } else {
          ctx.lineTo(p1.x, p1.y);
          ctx.lineTo(lerp(p1.x, p2.x, (dk - 0.5) * 2), lerp(p1.y, p2.y, (dk - 0.5) * 2));
        }
        ctx.stroke();
      }

      const moved = new Set(["1,2", "2,2", "3,2"]);
      for (let i = 0; i < 5; i++) {
        for (let j = 0; j < 5; j++) {
          const a = moved.has(`${i},${j}`) ? phase(t, T_MORPH1 - 60, T_MORPH1) : grown(i, j);
          if (a <= 0) continue;
          const q = latPos(i, j);
          const isErr = i === ei && j === ej;
          const err = isErr ? phase(t, T_ERR, T_ERR + 150) * (1 - phase(t, T_FIX, T_FIX + 250)) : 0;
          ctx.fillStyle = "#05070d";
          ctx.beginPath();
          ctx.arc(q.x, q.y, dotR + 1.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = err > 0 ? rgba(AMBER, a) : rgba(LINE, 0.9 * a);
          ctx.beginPath();
          ctx.arc(q.x, q.y, dotR, 0, Math.PI * 2);
          ctx.fill();
          if (err > 0) {
            ctx.strokeStyle = rgba(AMBER, 0.8 * err);
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(q.x, q.y, dotR + 5, 0, Math.PI * 2);
            ctx.stroke();
          }
          // A brief ring when the correction is applied.
          const fix = isErr ? phase(t, T_FIX, T_FIX + 450) : 0;
          if (fix > 0 && fix < 1) {
            ctx.strokeStyle = rgba(CYAN, 0.8 * (1 - fix));
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(q.x, q.y, dotR + 4 + 14 * easeOut(fix), 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      }

      // The circuit qubits travelling to their places on the lattice.
      if (t < T_MORPH1) {
        for (let r = 0; r < 5; r++) {
          const from = rowPos(r);
          const to = latPos(...LATTICE_TARGET[r]);
          const x = lerp(from.x, to.x, km);
          const y = lerp(from.y, to.y, km);
          const isData = ROLES[r] === "d";
          drawBloch(ctx, {
            x,
            y,
            r: lerp(rq, dotR, km),
            v: isData ? [1, 0, 0] : [0, 0, 1],
            az,
            alpha: 1 - km,
            detail: 0,
            tint: isData ? CYAN : VIOLET,
          });
          ctx.fillStyle = isData ? rgba(LINE, 0.9 * km) : rgba(VIOLET, km * (1 - km) * 2);
          ctx.beginPath();
          ctx.arc(x, y, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);

  return () => {
    cancelAnimationFrame(raf);
    window.removeEventListener("resize", resize);
  };
}

export default function QuantumDive({ onReveal, onDone }) {
  // Where the bit flip happens: any interior data qubit.
  const [errorAt] = useState(() => [1 + Math.floor(Math.random() * 3), 1 + Math.floor(Math.random() * 3)]);
  const [step, setStep] = useState(-1);
  const [out, setOut] = useState(false);
  const canvasRef = useRef(null);
  const revealedRef = useRef(false);
  const doneRef = useRef(false);

  // Switch to the blog underneath the overlay.
  const reveal = useCallback(() => {
    if (revealedRef.current) return;
    revealedRef.current = true;
    document.body.classList.remove("bq-active");
    onReveal();
  }, [onReveal]);

  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    reveal();
    onDone();
  }, [reveal, onDone]);

  useEffect(() => {
    import("./Blog"); // warm up the blog chunk meanwhile
    document.body.classList.add("bq-active");
    const stop = runScene(canvasRef.current, errorAt, performance.now());
    const timers = STEPS.map((s, i) => setTimeout(() => setStep(i), s.at));
    timers.push(
      setTimeout(() => {
        reveal();
        setOut(true);
      }, T_REVEAL),
      setTimeout(finish, T_DONE)
    );
    const skip = () => finish();
    window.addEventListener("keydown", skip);
    return () => {
      stop();
      timers.forEach(clearTimeout);
      window.removeEventListener("keydown", skip);
      document.body.classList.remove("bq-active");
    };
  }, [errorAt, reveal, finish]);

  const c = STEPS[step];

  return createPortal(
    <div
      className={`bq-root${out ? " is-out" : ""}`}
      onClick={finish}
      role="dialog"
      aria-label="Opening the Quantum Computing Journal. Click or press any key to skip."
    >
      <canvas ref={canvasRef} className="bq-canvas" aria-hidden="true" />
      <div className="bq-caption" aria-hidden="true">
        {c && (
          <div className="bq-line" key={step}>
            <span className={`bq-gate${c.gate === "X" ? " is-error" : ""}`}>{c.gate}</span>
            <span className="bq-state">{c.text}</span>
          </div>
        )}
      </div>
      <span className="bq-skip">click to skip</span>
    </div>,
    document.body
  );
}
