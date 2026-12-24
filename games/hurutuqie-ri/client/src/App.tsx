import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";

/* ---------- 型紙: 色6色・太い墨線・ベタ塗り ---------- */
const C = {
  green: "#1e5c3a",
  greenLight: "#2c7a4b",
  greenDark: "#174a2e",
  white: "#ffffff",
  ink: "#20301f",
  yellow: "#ffc93c",
  red: "#e63946",
  blue: "#3a86ff",
};
const W = 390;
const H = 600;
const GAME_SEC = 60;
const GRAV = 1600;

type Kind = "suika" | "mikan" | "lemon" | "budou" | "kiwi" | "ichigo" | "gold" | "bomb";
type Rank = "S" | "A" | "B" | "C" | "D";
type Phase = "title" | "count" | "play" | "pause" | "result";

/* localStorage が使えない環境でも落ちない */
const lsGet = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

const FLESH: Record<Kind, string> = {
  suika: "#e63946",
  mikan: "#ffb35c",
  lemon: "#ffe98a",
  budou: "#cfc4ff",
  kiwi: "#b7e26b",
  ichigo: "#ff8fa3",
  gold: "#ffe98a",
  bomb: "#20301f",
};
const JUICE: Record<Kind, string> = {
  suika: "#e63946",
  mikan: "#f4842c",
  lemon: "#ffc93c",
  budou: "#7b6fd6",
  kiwi: "#8fce4e",
  ichigo: "#e63946",
  gold: "#ffc93c",
  bomb: "#20301f",
};

interface Fruit {
  id: number; kind: Kind; x: number; y: number; vx: number; vy: number;
  r: number; rot: number; vr: number;
}
interface Half {
  kind: Kind; x: number; y: number; vx: number; vy: number;
  r: number; rot: number; vr: number; side: 1 | -1;
}
interface Particle { x: number; y: number; vx: number; vy: number; life: number; max: number; color: string; r: number; }
interface Popup { x: number; y: number; text: string; life: number; color: string; size: number; }
interface TrailPt { x: number; y: number; t: number; pid: number; }
/* 切った跡。盤面に残り続ける */
interface Stain { x: number; y: number; r: number; color: string; seed: number; alpha: number; }

/* ---------- 純粋ロジック(自己テスト対象) ---------- */
export function rankFor(score: number): Rank {
  if (score >= 1100) return "S";
  if (score >= 850) return "A";
  if (score >= 600) return "B";
  if (score >= 350) return "C";
  return "D";
}
export function segCircleHit(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, r: number,
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((cx - ax) * dx + (cy - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const px = ax + t * dx - cx;
  const py = ay + t * dy - cy;
  return px * px + py * py <= r * r;
}
export const SHARP_MAX = 100;
export const DULL_AT = 35; /* これ未満は「鈍い」: 点が半分・判定が細い */
export function fruitPoints(kind: Kind, chain: number, fever: boolean, sharp = SHARP_MAX): number {
  const base = kind === "gold" ? 50 : 10;
  const comboBonus = chain >= 3 ? (chain - 2) * 5 : 0;
  const pts = (base + comboBonus) * (fever ? 2 : 1);
  return sharp < DULL_AT ? Math.max(1, Math.floor(pts / 2)) : pts;
}
/* 切るほど鈍る。金で研げ、爆弾で大きく鈍る。フィーバー中は鈍らない */
export function sharpAfterCut(sharp: number, kind: Kind, fever: boolean): number {
  if (fever) return SHARP_MAX;
  const delta = kind === "bomb" ? -30 : kind === "gold" ? 45 : -2.2;
  return Math.max(0, Math.min(SHARP_MAX, sharp + delta));
}
/* 切れ味で判定の甘さが変わる(鈍いと細い) */
export function sharpRadiusFactor(sharp: number): number {
  return 0.88 + 0.26 * (Math.max(0, Math.min(SHARP_MAX, sharp)) / SHARP_MAX);
}
/* 60秒を3波に分ける */
export function waveFor(elapsed: number): 1 | 2 | 3 {
  if (elapsed < 20) return 1;
  if (elapsed < 40) return 2;
  return 3;
}
/* 連鎖の称号 */
export function titleForChain(chain: number): string | null {
  if (chain >= 22) return "神切り";
  if (chain >= 16) return "鬼切り";
  if (chain >= 12) return "名人";
  if (chain >= 8) return "達人";
  if (chain >= 5) return "切り手";
  if (chain >= 3) return "見習い";
  return null;
}
/* 1イベントでこれを超える移動は、ステージ外へ出て戻った跳躍とみなし切断判定しない */
export const MAX_SLICE_JUMP = 200;
export function isJumpSegment(ax: number, ay: number, bx: number, by: number): boolean {
  return Math.hypot(bx - ax, by - ay) > MAX_SLICE_JUMP;
}
/* 線分をステージ矩形で切り取る。全部外なら null */
export function clipSegmentToStage(
  ax: number, ay: number, bx: number, by: number,
): { ax: number; ay: number; bx: number; by: number } | null {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  const edges: [number, number][] = [[-dx, ax], [dx, W - ax], [-dy, ay], [dy, H - ay]];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const t = q / p;
      if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; }
      else { if (t < t0) return null; if (t < t1) t1 = t; }
    }
  }
  return { ax: ax + dx * t0, ay: ay + dy * t0, bx: ax + dx * t1, by: ay + dy * t1 };
}
export const BOMB_PENALTY = 30;
export function applyBomb(score: number): number {
  return Math.max(0, score - BOMB_PENALTY);
}

function runSelfTest(): { pass: number; total: number; fails: string[] } {
  const checks: [string, boolean][] = [
    ["刃がフルーツ中心を通る", segCircleHit(0, 100, 200, 100, 100, 100, 30)],
    ["刃が外れる", !segCircleHit(0, 0, 200, 0, 100, 100, 30)],
    ["刃の端で当たる", segCircleHit(0, 100, 60, 100, 85, 100, 30)],
    ["点で当たる", segCircleHit(100, 100, 100, 100, 110, 100, 30)],
    ["Sランク境界", rankFor(1100) === "S" && rankFor(1099) === "A"],
    ["Aランク境界", rankFor(850) === "A" && rankFor(849) === "B"],
    ["Dランク", rankFor(0) === "D" && rankFor(349) === "D"],
    ["通常10点", fruitPoints("suika", 1, false) === 10],
    ["金は50点", fruitPoints("gold", 1, false) === 50],
    ["コンボ加算", fruitPoints("mikan", 5, false) === 25],
    ["フィーバー2倍", fruitPoints("mikan", 5, true) === 50],
    ["爆弾-30", applyBomb(100) === 70],
    ["爆弾で負にならない", applyBomb(10) === 0],
    ["大きな跳躍は判定しない", isJumpSegment(10, 10, 10 + MAX_SLICE_JUMP + 1, 10)],
    ["通常のなぞりは跳躍でない", !isJumpSegment(10, 10, 110, 10)],
    ["外から戻る線分はステージ内で切り取る", (() => {
      const c = clipSegmentToStage(-50, 100, 50, 100);
      return c !== null && c.ax === 0 && c.bx === 50;
    })()],
    ["全部外の線分は判定なし", clipSegmentToStage(-50, -50, -10, -10) === null],
    ["鈍いと点が半分", fruitPoints("suika", 1, false, 20) === 5],
    ["切ると少し鈍る", sharpAfterCut(100, "suika", false) < 100],
    ["金で研げる", sharpAfterCut(40, "gold", false) === 85],
    ["爆弾で大きく鈍る", sharpAfterCut(80, "bomb", false) === 50],
    ["フィーバー中は鈍らない", sharpAfterCut(50, "suika", true) === SHARP_MAX],
    ["鈍いと判定が細い", sharpRadiusFactor(0) < sharpRadiusFactor(100)],
    ["波の境界", waveFor(0) === 1 && waveFor(20) === 2 && waveFor(40) === 3 && waveFor(59) === 3],
    ["称号の境界", titleForChain(2) === null && titleForChain(3) === "見習い" && titleForChain(12) === "名人" && titleForChain(22) === "神切り"],
  ];
  const fails = checks.filter(([, ok]) => !ok).map(([name]) => name);
  return { pass: checks.length - fails.length, total: checks.length, fails };
}

/* ---------- 音(WebAudio合成) ---------- */
class Sfx {
  ctx: AudioContext | null = null;
  muted = false;
  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx?.state === "suspended") void this.ctx.resume();
    return this.ctx;
  }
  tone(freqA: number, freqB: number, dur: number, type: OscillatorType, vol: number, delay = 0) {
    if (this.muted) return;
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqA, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, freqB), t0 + dur);
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }
  noise(dur: number, freqA: number, freqB: number, vol: number) {
    if (this.muted) return;
    const ctx = this.ensure();
    if (!ctx) return;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.value = 1.2;
    filter.frequency.setValueAtTime(freqA, ctx.currentTime);
    filter.frequency.exponentialRampToValueAtTime(freqB, ctx.currentTime + dur);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(vol, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start();
  }
  slice(sharp01 = 1) {
    /* 鈍いほど低く重い音になる */
    this.noise(0.12, 1400 + 1800 * sharp01, 500 + 200 * sharp01, 0.25);
    this.tone(420 + 280 * sharp01, 160, 0.1, "sine", 0.12);
  }
  title() { [880, 1174, 1568].forEach((f, i) => this.tone(f, f, 0.18, "triangle", 0.22, i * 0.08)); }
  wave() { this.tone(523, 523, 0.14, "triangle", 0.22); this.tone(784, 784, 0.2, "triangle", 0.22, 0.12); }
  gold() { this.tone(1320, 1320, 0.12, "triangle", 0.2); this.tone(1760, 1760, 0.18, "triangle", 0.2, 0.08); }
  bomb() { this.noise(0.45, 400, 60, 0.5); this.tone(140, 40, 0.45, "sine", 0.4); }
  fever() { [660, 880, 1100, 1320].forEach((f, i) => this.tone(f, f, 0.16, "triangle", 0.22, i * 0.09)); }
  count(final: boolean) { this.tone(final ? 1046 : 660, final ? 1046 : 660, final ? 0.35 : 0.15, "triangle", 0.25); }
  finish() { [523, 659, 784, 1046].forEach((f, i) => this.tone(f, f, 0.25, "triangle", 0.22, i * 0.13)); }
}

/* ---------- 青い鳥(SVG) ---------- */
/* あおまる基準v2（ゲーム色 #3f9fd8）透過PNGをbase64埋め込み。外部リクエストなし。 */
const AOMARU = {
  normal: "data:image/png;base64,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",
  smile: "data:image/png;base64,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",
} as const;

function Bird({ size, cheer }: { size: number; cheer?: boolean }) {
  return (
    <img
      src={cheer ? AOMARU.smile : AOMARU.normal}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={cheer ? "bird-cheer" : "bird-bob"}
      style={{ width: size, height: size, objectFit: "contain", display: "block" }}
    />
  );
}

/* ---------- フルーツ描画 ---------- */
function leaf(g: CanvasRenderingContext2D, x: number, y: number, s: number, rot: number) {
  g.save();
  g.translate(x, y);
  g.rotate(rot);
  g.beginPath();
  g.moveTo(0, 0);
  g.quadraticCurveTo(s, -s * 0.9, s * 1.7, -s * 0.2);
  g.quadraticCurveTo(s * 0.8, s * 0.5, 0, 0);
  g.fillStyle = C.greenLight;
  g.fill();
  g.lineWidth = 3.5;
  g.strokeStyle = C.ink;
  g.stroke();
  g.restore();
}

function drawFruit(g: CanvasRenderingContext2D, kind: Kind, r: number, t: number) {
  g.lineWidth = 4;
  g.strokeStyle = C.ink;
  if (kind === "suika") {
    g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2);
    g.fillStyle = C.greenLight; g.fill(); g.stroke();
    g.save();
    g.beginPath(); g.arc(0, 0, r - 2, 0, Math.PI * 2); g.clip();
    g.strokeStyle = C.greenDark; g.lineWidth = r * 0.22;
    for (const off of [-0.62, -0.22, 0.22, 0.62]) {
      g.beginPath();
      g.moveTo(off * r, -r);
      g.quadraticCurveTo(off * r * 1.7, 0, off * r, r);
      g.stroke();
    }
    g.restore();
    leaf(g, 2, -r + 2, r * 0.34, -0.4);
  } else if (kind === "mikan") {
    g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2);
    g.fillStyle = "#f4842c"; g.fill(); g.stroke();
    g.fillStyle = "#d96a1e";
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + 0.4;
      g.beginPath(); g.arc(Math.cos(a) * r * 0.55, Math.sin(a) * r * 0.55, 2.4, 0, Math.PI * 2); g.fill();
    }
    g.beginPath(); g.arc(-r * 0.35, -r * 0.4, r * 0.16, 0, Math.PI * 2);
    g.fillStyle = C.white; g.globalAlpha = 0.75; g.fill(); g.globalAlpha = 1;
    leaf(g, 0, -r + 3, r * 0.4, -0.25);
  } else if (kind === "lemon") {
    g.save(); g.rotate(0.5);
    g.beginPath(); g.ellipse(0, 0, r * 1.12, r * 0.78, 0, 0, Math.PI * 2);
    g.fillStyle = C.yellow; g.fill(); g.stroke();
    g.beginPath(); g.arc(r * 1.1, 0, r * 0.18, 0, Math.PI * 2); g.fill(); g.stroke();
    g.beginPath(); g.arc(-r * 1.1, 0, r * 0.18, 0, Math.PI * 2); g.fill(); g.stroke();
    g.restore();
    leaf(g, 4, -r * 0.72, r * 0.36, -0.5);
  } else if (kind === "budou") {
    const pts: [number, number][] = [[0, -0.55], [-0.48, -0.25], [0.48, -0.25], [-0.55, 0.28], [0, 0.18], [0.55, 0.28], [-0.28, 0.72], [0.28, 0.72], [0, 0.95]];
    for (const [px, py] of pts) {
      g.beginPath(); g.arc(px * r, py * r * 0.82, r * 0.42, 0, Math.PI * 2);
      g.fillStyle = "#7b6fd6"; g.fill(); g.stroke();
      g.beginPath(); g.arc(px * r - r * 0.13, py * r * 0.82 - r * 0.14, r * 0.1, 0, Math.PI * 2);
      g.fillStyle = C.white; g.globalAlpha = 0.8; g.fill(); g.globalAlpha = 1;
    }
    leaf(g, 0, -r * 0.95, r * 0.42, -0.3);
  } else if (kind === "kiwi") {
    g.beginPath(); g.ellipse(0, 0, r * 0.88, r * 1.05, 0, 0, Math.PI * 2);
    g.fillStyle = "#6d8f3a"; g.fill(); g.stroke();
    g.strokeStyle = "#55702c"; g.lineWidth = 3;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      g.beginPath();
      g.moveTo(Math.cos(a) * r * 0.62, Math.sin(a) * r * 0.75);
      g.lineTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.95);
      g.stroke();
    }
    leaf(g, 0, -r * 1.02, r * 0.34, -0.4);
  } else if (kind === "ichigo") {
    g.beginPath();
    g.moveTo(0, r * 1.05);
    g.quadraticCurveTo(-r * 1.05, r * 0.25, -r * 0.78, -r * 0.45);
    g.quadraticCurveTo(-r * 0.5, -r * 0.92, 0, -r * 0.82);
    g.quadraticCurveTo(r * 0.5, -r * 0.92, r * 0.78, -r * 0.45);
    g.quadraticCurveTo(r * 1.05, r * 0.25, 0, r * 1.05);
    g.fillStyle = C.red; g.fill(); g.stroke();
    g.fillStyle = C.white;
    const seeds: [number, number][] = [[-0.42, -0.3], [0, -0.42], [0.42, -0.3], [-0.5, 0.12], [0, 0.02], [0.5, 0.12], [-0.26, 0.48], [0.26, 0.48], [0, 0.72]];
    for (const [sx, sy] of seeds) {
      g.beginPath(); g.ellipse(sx * r, sy * r, 2.6, 4, 0, 0, Math.PI * 2); g.fill();
    }
    for (const a of [-0.7, -0.25, 0.25, 0.7]) leaf(g, Math.sin(a) * r * 0.4, -r * 0.8, r * 0.3, a - 1.2);
  } else if (kind === "gold") {
    g.beginPath(); g.arc(0, r * 0.08, r * 0.92, 0, Math.PI * 2);
    g.fillStyle = C.yellow; g.fill(); g.stroke();
    g.beginPath(); g.moveTo(0, -r * 0.75); g.quadraticCurveTo(r * 0.1, -r * 1.05, r * 0.3, -r * 1.12);
    g.lineWidth = 5; g.stroke();
    leaf(g, r * 0.24, -r * 1.02, r * 0.36, -0.35);
    g.fillStyle = C.white;
    const tw = 0.7 + 0.3 * Math.sin(t * 9);
    for (const [sx, sy, ss] of [[-0.45, -0.3, 9], [0.4, 0.25, 7]] as [number, number, number][]) {
      const s = ss * tw;
      g.beginPath();
      g.moveTo(sx * r, sy * r - s); g.lineTo(sx * r + s * 0.3, sy * r - s * 0.3);
      g.lineTo(sx * r + s, sy * r); g.lineTo(sx * r + s * 0.3, sy * r + s * 0.3);
      g.lineTo(sx * r, sy * r + s); g.lineTo(sx * r - s * 0.3, sy * r + s * 0.3);
      g.lineTo(sx * r - s, sy * r); g.lineTo(sx * r - s * 0.3, sy * r - s * 0.3);
      g.closePath(); g.fill();
    }
  } else {
    /* bomb */
    g.beginPath(); g.arc(0, r * 0.1, r * 0.95, 0, Math.PI * 2);
    g.fillStyle = C.ink; g.fill(); g.stroke();
    g.beginPath(); g.arc(-r * 0.34, -r * 0.28, r * 0.2, 0, Math.PI * 2);
    g.fillStyle = C.white; g.globalAlpha = 0.85; g.fill(); g.globalAlpha = 1;
    g.fillStyle = C.red;
    g.fillRect(-r * 0.34, -r * 1.02, r * 0.68, r * 0.34);
    g.lineWidth = 4; g.strokeStyle = C.ink;
    g.strokeRect(-r * 0.34, -r * 1.02, r * 0.68, r * 0.34);
    g.beginPath();
    g.moveTo(0, -r * 1.02);
    g.quadraticCurveTo(r * 0.45, -r * 1.35, r * 0.62, -r * 1.18);
    g.lineWidth = 4.5; g.stroke();
    const fx = r * 0.66, fy = -r * 1.16;
    const spark = 7 + 4 * Math.abs(Math.sin(t * 22));
    g.strokeStyle = C.yellow; g.lineWidth = 4; g.lineCap = "round";
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + t * 6;
      g.beginPath();
      g.moveTo(fx + Math.cos(a) * 3, fy + Math.sin(a) * 3);
      g.lineTo(fx + Math.cos(a) * spark, fy + Math.sin(a) * spark);
      g.stroke();
    }
    g.fillStyle = C.white;
    g.font = `900 ${r * 0.95}px "Hiragino Maru Gothic ProN","M PLUS Rounded 1c",sans-serif`;
    g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText("!", 0, r * 0.18);
  }
}

function drawHalf(g: CanvasRenderingContext2D, half: Half) {
  const { kind, r, side } = half;
  g.save();
  g.rotate(half.rot);
  g.scale(side, 1);
  /* 皮 */
  g.beginPath();
  g.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
  g.closePath();
  g.fillStyle = kind === "suika" || kind === "kiwi" ? C.greenLight : JUICE[kind];
  g.fill();
  g.lineWidth = 4; g.strokeStyle = C.ink; g.stroke();
  /* 果肉 */
  g.beginPath();
  g.arc(0, 0, r * 0.8, -Math.PI / 2, Math.PI / 2);
  g.closePath();
  g.fillStyle = FLESH[kind]; g.fill();
  /* 切り口 */
  g.beginPath();
  g.ellipse(0, 0, r * 0.2, r * 0.8, 0, 0, Math.PI * 2);
  g.fillStyle = FLESH[kind]; g.fill();
  g.lineWidth = 3.5; g.stroke();
  /* 種 */
  if (kind === "suika" || kind === "kiwi" || kind === "ichigo") {
    g.fillStyle = C.ink;
    for (const [sx, sy] of [[0.34, -0.4], [0.5, 0], [0.34, 0.4], [0.62, -0.22], [0.62, 0.24]] as [number, number][]) {
      g.beginPath(); g.ellipse(sx * r, sy * r, 2.6, 4.2, 0.4, 0, Math.PI * 2); g.fill();
    }
  }
  if (kind === "mikan" || kind === "lemon") {
    g.strokeStyle = C.white; g.lineWidth = 3;
    for (const a of [-0.9, -0.45, 0, 0.45, 0.9]) {
      g.beginPath(); g.moveTo(0, 0);
      g.lineTo(Math.cos(a) * r * 0.78, Math.sin(a) * r * 0.78); g.stroke();
    }
  }
  g.restore();
}

/* ---------- ゲーム本体 ---------- */
interface GameState {
  fruits: Fruit[]; halves: Half[]; particles: Particle[]; popups: Popup[];
  trail: TrailPt[];
  score: number; sliced: number; chain: number; maxChain: number;
  lastSliceAt: number; gauge: number; feverUntil: number;
  timeLeft: number; spawnTimer: number; shakeUntil: number; flashUntil: number;
  nextId: number; birdTimer: number; warned10: boolean;
  sharp: number; stains: Stain[]; wave: 1 | 2 | 3; dullWarned: boolean;
}
const freshGame = (): GameState => ({
  fruits: [], halves: [], particles: [], popups: [], trail: [],
  score: 0, sliced: 0, chain: 0, maxChain: 0, lastSliceAt: -9,
  gauge: 0, feverUntil: -1, timeLeft: GAME_SEC, spawnTimer: 0.35,
  shakeUntil: 0, flashUntil: 0, nextId: 1, birdTimer: 6, warned10: false,
  sharp: SHARP_MAX, stains: [], wave: 1, dullWarned: false,
});

const FRUIT_KINDS: Kind[] = ["suika", "mikan", "lemon", "budou", "kiwi", "ichigo"];
const RADIUS: Record<Kind, number> = {
  suika: 44, mikan: 36, lemon: 32, budou: 36, kiwi: 34, ichigo: 36, gold: 32, bomb: 34,
};

export function App() {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<Phase>("title");
  const [count, setCount] = useState(3);
  const [hud, setHud] = useState({ score: 0, time: GAME_SEC, gauge: 0, fever: false, chain: 0, sharp: SHARP_MAX, wave: 1 });
  const [birdMsg, setBirdMsg] = useState("フルーツを なぞって切ろう！");
  const [birdCheer, setBirdCheer] = useState(false);
  const [result, setResult] = useState<{ score: number; rank: Rank; sliced: number; maxChain: number; isNewBest: boolean } | null>(null);
  const [shownScore, setShownScore] = useState(0);
  const [muted, setMuted] = useState(() => lsGet("fruit-muted") === "1");
  const [testResult, setTestResult] = useState<string | null>(null);
  const [localBest, setLocalBest] = useState(() => Number(lsGet("fruit-best") ?? 0));

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const gameRef = useRef<GameState>(freshGame());
  const phaseRef = useRef<Phase>("title");
  const sfxRef = useRef(new Sfx());
  const pointerRef = useRef(new Map<number, { x: number; y: number; t: number; type: string }>());
  const pausedAtRef = useRef(0);
  const savedRef = useRef(false);
  const serverBestRef = useRef(0);
  const birdMsgUntilRef = useRef(0);
  const pausedFromRef = useRef<Phase>("play");
  const guardUntilRef = useRef(0); /* 画面遷移直後の二度押しがステージ判定に化けるのを防ぐ */
  const savePayloadRef = useRef<{ score: number; rank: Rank; sliced: number; maxCombo: number } | null>(null);
  const pauseTapRef = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);

  sfxRef.current.muted = muted;
  phaseRef.current = phase;

  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const serverBest = bestQuery.data?.best?.score ?? 0;
  const best = Math.max(serverBest, localBest);

  const saveMutation = useMutation({
    mutationFn: (args: { score: number; rank: Rank; sliced: number; maxCombo: number }) =>
      api.saveScore(args),
    onSuccess: (data, args) => {
      queryClient.invalidateQueries({ queryKey: ["best"] });
      /* 保存中に次のゲームへ進んでいたら、古い結果で上書きしない */
      setResult((prev) => (prev && prev.score === args.score ? { ...prev, isNewBest: data.isNewBest } : prev));
    },
    onError: () => { savedRef.current = false; }, /* 結果画面の再試行ボタンから送り直せる */
  });
  const saveRef = useRef(saveMutation.mutate);
  saveRef.current = saveMutation.mutate;
  const resetSaveRef = useRef(saveMutation.reset);
  resetSaveRef.current = saveMutation.reset;

  const sayBird = useCallback((msg: string, cheer = false, holdSec = 1.8) => {
    setBirdMsg(msg);
    setBirdCheer(cheer);
    birdMsgUntilRef.current = performance.now() / 1000 + holdSec;
  }, []);

  const startGame = useCallback(() => {
    if (phaseRef.current === "count" || phaseRef.current === "play") return; /* 二度押しで再スタートしない */
    guardUntilRef.current = performance.now() + 350;
    resetSaveRef.current(); /* 前回の保存失敗表示を次の結果へ持ち越さない */
    sfxRef.current.ensure();
    gameRef.current = freshGame();
    pointerRef.current.clear();
    savedRef.current = false;
    setResult(null);
    setHud({ score: 0, time: GAME_SEC, gauge: 0, fever: false, chain: 0, sharp: SHARP_MAX, wave: 1 });
    setCount(3);
    setPhase("count");
    sayBird("いくよー！", true, 2);
  }, [sayBird]);

  const pauseGame = useCallback(() => {
    if (phaseRef.current !== "play" && phaseRef.current !== "count") return;
    pausedFromRef.current = phaseRef.current;
    pausedAtRef.current = performance.now() / 1000;
    pointerRef.current.clear();
    setPhase("pause");
  }, []);
  const resumeGame = useCallback(() => {
    if (phaseRef.current !== "pause") return;
    const delta = performance.now() / 1000 - pausedAtRef.current;
    const gs = gameRef.current;
    if (gs.feverUntil > 0) gs.feverUntil += delta;
    gs.lastSliceAt += delta;
    gs.shakeUntil += delta;
    gs.flashUntil += delta;
    birdMsgUntilRef.current += delta;
    pointerRef.current.clear();
    guardUntilRef.current = performance.now() + 300;
    if (pausedFromRef.current === "count") {
      setCount(3);
      setPhase("count"); /* カウントダウン中に止めたら最初から数え直す */
    } else {
      setPhase("play");
    }
  }, []);
  const quitToTitle = useCallback(() => {
    guardUntilRef.current = performance.now() + 350;
    pointerRef.current.clear();
    gameRef.current = freshGame();
    setPhase("title");
    sayBird("フルーツを なぞって切ろう！", false, 3);
  }, [sayBird]);

  /* 画面を離れたら自動で一時停止・Esc/Pでも止められる */
  useEffect(() => {
    const onVis = () => { if (document.hidden) pauseGame(); };
    const onBlur = () => pauseGame(); /* アプリ切替・通知シェードでもタイマーを進めない */
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key.toLowerCase() === "p") {
        if (phaseRef.current === "play" || phaseRef.current === "count") pauseGame();
        else if (phaseRef.current === "pause") resumeGame();
        return;
      }
      /* Space/Enter で開始・再開・もう一回(ボタンにフォーカスがある時は標準動作に任せる) */
      if ((e.key === " " || e.key === "Enter") && !e.repeat) {
        const target = e.target as HTMLElement | null;
        if (target?.closest("button, input, select, textarea, a")) return;
        if (phaseRef.current === "title" || phaseRef.current === "result") {
          e.preventDefault();
          startGame();
        } else if (phaseRef.current === "pause") {
          e.preventDefault();
          resumeGame();
        }
      }
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", onBlur);
    window.addEventListener("pagehide", onBlur);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pagehide", onBlur);
      window.removeEventListener("keydown", onKey);
    };
  }, [pauseGame, resumeGame, startGame]);

  /* カウントダウン */
  useEffect(() => {
    if (phase !== "count") return;
    sfxRef.current.count(count === 0);
    if (count === 0) {
      const id = setTimeout(() => setPhase("play"), 420);
      return () => clearTimeout(id);
    }
    const id = setTimeout(() => setCount((c) => c - 1), 520);
    return () => clearTimeout(id);
  }, [phase, count]);

  /* 結果スコアのカウントアップ */
  useEffect(() => {
    if (phase !== "result" || !result) return;
    setShownScore(0);
    const t0 = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / 900);
      setShownScore(Math.round(result.score * (1 - (1 - p) * (1 - p))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase, result]);

  /* メインループ */
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const g = canvas.getContext("2d");
    if (!g) return;
    let raf = 0;
    let last = performance.now();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      const scale = Math.min(rect.width / W, rect.height / H);
      const cssW = Math.floor(W * scale);
      const cssH = Math.floor(H * scale);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      canvas.width = cssW * dpr;
      canvas.height = cssH * dpr;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);

    const spawnBatch = (gs: GameState, now: number) => {
      const elapsed = GAME_SEC - gs.timeLeft;
      const fever = now < gs.feverUntil;
      const wave = waveFor(elapsed);
      /* 第1波ゆったり→第2波増える→第3波ラッシュ */
      let batch = 1;
      if (Math.random() < ([0.25, 0.5, 0.7][wave - 1] ?? 0.5) + (fever ? 0.2 : 0)) batch++;
      if (Math.random() < ([0.05, 0.3, 0.55][wave - 1] ?? 0.3) + (fever ? 0.3 : 0)) batch++;
      if (fever && Math.random() < 0.4) batch++;
      for (let i = 0; i < batch; i++) {
        const roll = Math.random();
        let kind: Kind;
        const bombP = elapsed < 8 ? 0 : fever ? 0.05 : ([0.06, 0.11, 0.13][wave - 1] ?? 0.11);
        const goldP = ([0.03, 0.035, 0.05][wave - 1] ?? 0.035);
        if (roll < bombP) kind = "bomb";
        else if (roll < bombP + goldP) kind = "gold";
        else kind = FRUIT_KINDS[Math.floor(Math.random() * FRUIT_KINDS.length)] ?? "mikan";
        const x = 55 + Math.random() * (W - 110);
        const vx = (W / 2 - x) * (0.25 + Math.random() * 0.45) + (Math.random() - 0.5) * 70;
        gs.fruits.push({
          id: gs.nextId++, kind, x, y: H + 55,
          vx, vy: -(1150 + wave * 45 + Math.random() * 230),
          r: RADIUS[kind], rot: Math.random() * Math.PI * 2,
          vr: (Math.random() - 0.5) * 3.2,
        });
      }
    };

    const burst = (gs: GameState, x: number, y: number, color: string, n: number, speed: number) => {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = speed * (0.3 + Math.random() * 0.9);
        gs.particles.push({
          x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 120,
          life: 0, max: 0.45 + Math.random() * 0.4, color, r: 3 + Math.random() * 5,
        });
      }
    };

    const finish = (gs: GameState) => {
      pointerRef.current.clear();
      const rank = rankFor(gs.score);
      const isNew = gs.score > Math.max(serverBestRef.current, Number(lsGet("fruit-best") ?? 0));
      if (gs.score > Number(lsGet("fruit-best") ?? 0)) {
        lsSet("fruit-best", String(gs.score));
        setLocalBest(gs.score);
      }
      setResult({ score: gs.score, rank, sliced: gs.sliced, maxChain: gs.maxChain, isNewBest: isNew });
      setPhase("result");
      sfxRef.current.finish();
      const comments: Record<Rank, string> = {
        S: "名人級の切りっぷり！",
        A: "すごい！あと少しで名人！",
        B: "いい切りっぷり！",
        C: "その調子！爆弾に注意！",
        D: "大丈夫、次いこう！",
      };
      sayBird(comments[rank], rank === "S" || rank === "A", 4);
      if (!savedRef.current) {
        savedRef.current = true;
        savePayloadRef.current = { score: gs.score, rank, sliced: gs.sliced, maxCombo: gs.maxChain };
        saveRef.current(savePayloadRef.current);
      }
      if (rank === "S" || rank === "A") {
        for (const color of [C.red, C.yellow, C.blue, C.white]) {
          burst(gs, W / 2, 180, color, 26, 420);
        }
      }
    };

    const frame = (nowMs: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (nowMs - last) / 1000);
      last = nowMs;
      const now = nowMs / 1000;
      const gs = gameRef.current;
      const ph = phaseRef.current;
      const fever = now < gs.feverUntil;

      if (ph === "play") {
        gs.timeLeft -= dt;
        if (gs.timeLeft <= 10 && !gs.warned10) {
          gs.warned10 = true;
          sayBird("あと10秒！", true, 1.6);
        }
        if (gs.timeLeft <= 0) {
          gs.timeLeft = 0;
          finish(gs);
        }
        const waveNow = waveFor(GAME_SEC - gs.timeLeft);
        if (waveNow !== gs.wave && gs.timeLeft > 0) {
          gs.wave = waveNow;
          gs.popups.push({ x: W / 2, y: 240, text: `第${waveNow}波`, life: 0, color: C.white, size: 52 });
          sfxRef.current.wave();
          sayBird(waveNow === 2 ? "第2波！増えてくるよ！" : "最終波！ラッシュだ！", true, 1.8);
        }
        /* 刃を休ませると切れ味が戻る */
        if (!fever && now - gs.lastSliceAt > 1 && gs.sharp < SHARP_MAX) {
          gs.sharp = Math.min(SHARP_MAX, gs.sharp + 7 * dt);
          if (gs.sharp >= 50) gs.dullWarned = false;
        }
        gs.spawnTimer -= dt;
        if (gs.spawnTimer <= 0 && gs.timeLeft > 0.4) {
          spawnBatch(gs, now);
          const base = ([1.0, 0.82, 0.64][gs.wave - 1] ?? 0.82);
          gs.spawnTimer = (fever ? base * 0.62 : base) * (0.8 + Math.random() * 0.45);
        }
        if (fever) gs.gauge = Math.max(0, ((gs.feverUntil - now) / 8) * 100);
        if (now - gs.lastSliceAt > 0.45) gs.chain = 0;
        gs.birdTimer -= dt;
        if (gs.birdTimer <= 0) {
          gs.birdTimer = 6 + Math.random() * 4;
          if (now > birdMsgUntilRef.current) {
            const lines = fever
              ? ["フィーバー！切りまくれ！"]
              : ["がんばれー！", "いい切りっぷり！", "爆弾は避けてね！", "なぞって、なぞって！"];
            sayBird(lines[Math.floor(Math.random() * lines.length)] ?? "がんばれー！", fever, 1.8);
          }
        }
        const hudNext = {
          score: gs.score,
          time: Math.ceil(gs.timeLeft),
          gauge: Math.round(gs.gauge),
          fever,
          chain: gs.chain,
          sharp: Math.round(gs.sharp),
          wave: gs.wave,
        };
        setHud((prev) =>
          prev.score === hudNext.score && prev.time === hudNext.time &&
          prev.gauge === hudNext.gauge && prev.fever === hudNext.fever &&
          prev.chain === hudNext.chain && prev.sharp === hudNext.sharp &&
          prev.wave === hudNext.wave ? prev : hudNext,
        );
      }

      /* 物理(一時停止中は止める) */
      if (ph !== "pause") {
      for (const f of gs.fruits) {
        f.vy += GRAV * dt;
        f.x += f.vx * dt;
        f.y += f.vy * dt;
        f.rot += f.vr * dt;
        if (f.x < f.r * 0.6) { f.x = f.r * 0.6; f.vx = Math.abs(f.vx); }
        if (f.x > W - f.r * 0.6) { f.x = W - f.r * 0.6; f.vx = -Math.abs(f.vx); }
      }
      const missed = gs.fruits.filter((f) => f.y > H + 80 && f.vy > 0);
      gs.fruits = gs.fruits.filter((f) => !(f.y > H + 80 && f.vy > 0));
      if (ph === "play" && missed.some((f) => f.kind !== "bomb")) gs.chain = 0;
      for (const h of gs.halves) {
        h.vy += GRAV * dt;
        h.x += h.vx * dt;
        h.y += h.vy * dt;
        h.rot += h.vr * dt;
      }
      gs.halves = gs.halves.filter((h) => h.y < H + 90);
      for (const p of gs.particles) {
        p.life += dt;
        p.vy += GRAV * 0.55 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
      }
      gs.particles = gs.particles.filter((p) => p.life < p.max);
      for (const p of gs.popups) { p.life += dt; p.y -= 62 * dt; }
      gs.popups = gs.popups.filter((p) => p.life < 0.85);
      gs.trail = gs.trail.filter((p) => now - p.t < 0.14);
      }

      /* 描画 */
      const scaleX = canvas.width / W;
      const scaleY = canvas.height / H;
      g.setTransform(scaleX, 0, 0, scaleY, 0, 0);
      if (!reduced && now < gs.shakeUntil) {
        g.translate((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14);
      }
      /* 背景 */
      g.fillStyle = fever ? "#8a6d1f" : C.green;
      g.fillRect(-20, -20, W + 40, H + 40);
      if (fever) {
        g.save();
        g.translate(W / 2, H / 2);
        g.rotate(now * 0.35);
        g.fillStyle = C.yellow;
        g.globalAlpha = 0.16;
        for (let i = 0; i < 12; i++) {
          g.rotate(Math.PI / 6);
          g.beginPath();
          g.moveTo(0, 0);
          g.arc(0, 0, 520, -0.11, 0.11);
          g.closePath(); g.fill();
        }
        g.restore();
        g.globalAlpha = 1;
      } else {
        g.fillStyle = C.greenLight;
        g.globalAlpha = 0.35;
        for (const [cx, cy, cr] of [[52, 130, 62], [348, 96, 48], [330, 330, 74], [40, 420, 56], [196, 240, 40]] as [number, number, number][]) {
          g.beginPath(); g.arc(cx, cy, cr, 0, Math.PI * 2); g.fill();
        }
        g.globalAlpha = 1;
      }
      /* まな板 */
      g.fillStyle = fever ? "#6e5518" : C.greenDark;
      g.fillRect(-20, H - 44, W + 40, 64);
      g.strokeStyle = C.ink;
      g.lineWidth = 4;
      g.beginPath(); g.moveTo(-20, H - 44); g.lineTo(W + 20, H - 44); g.stroke();
      g.globalAlpha = 0.35;
      g.lineWidth = 3;
      for (const x of [70, 150, 230, 310]) {
        g.beginPath(); g.moveTo(x, H - 44); g.lineTo(x, H + 20); g.stroke();
      }
      g.globalAlpha = 1;

      /* 切った跡の汚れ。結果画面でも盤面に残る */
      for (const st of gs.stains) {
        g.globalAlpha = st.alpha;
        g.fillStyle = st.color;
        g.beginPath();
        for (let i = 0; i <= 7; i++) {
          const a = (i / 7) * Math.PI * 2;
          const rr = st.r * (0.62 + 0.38 * Math.abs(Math.sin(st.seed + i * 2.7)));
          const px = st.x + Math.cos(a) * rr;
          const py = st.y + Math.sin(a) * rr * 0.82;
          if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
        }
        g.closePath(); g.fill();
        g.beginPath(); g.arc(st.x + st.r * 0.9, st.y + st.r * 0.4, st.r * 0.18, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.arc(st.x - st.r * 0.8, st.y - st.r * 0.5, st.r * 0.13, 0, Math.PI * 2); g.fill();
      }
      g.globalAlpha = 1;

      /* タイトル/結果の飾りフルーツ */
      if (ph === "title") {
        const deco: [Kind, number, number, number][] = [
          ["suika", 60, 108, 40], ["ichigo", 330, 92, 34], ["lemon", 56, 300, 30],
          ["budou", 334, 292, 34], ["mikan", 66, 486, 34], ["kiwi", 326, 472, 32],
        ];
        deco.forEach(([kind, x, y, r], i) => {
          g.save();
          g.translate(x, y + Math.sin(now * 1.6 + i * 1.3) * 7);
          g.rotate(Math.sin(now * 0.9 + i) * 0.22);
          drawFruit(g, kind, r, now);
          g.restore();
        });
      }

      /* 半分・フルーツ・粒子 */
      for (const h of gs.halves) {
        g.save(); g.translate(h.x, h.y); drawHalf(g, h); g.restore();
      }
      for (const f of gs.fruits) {
        g.save(); g.translate(f.x, f.y); g.rotate(f.rot);
        drawFruit(g, f.kind, f.r, now);
        g.restore();
      }
      for (const p of gs.particles) {
        g.globalAlpha = 1 - p.life / p.max;
        g.beginPath(); g.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        g.fillStyle = p.color; g.fill();
      }
      g.globalAlpha = 1;

      /* 刃の軌跡 */
      if (gs.trail.length > 1) {
        g.lineCap = "round";
        g.lineJoin = "round";
        for (let i = 1; i < gs.trail.length; i++) {
          const a = gs.trail[i - 1];
          const b = gs.trail[i];
          if (!a || !b || a.pid !== b.pid) continue;
          const age = now - b.t;
          const dull = gs.sharp < DULL_AT;
          const wdt = Math.max(1, (dull ? 8 : 13) * (1 - age / 0.14));
          g.strokeStyle = dull ? "#7d8a7d" : C.blue;
          g.globalAlpha = 0.55;
          g.lineWidth = wdt + 5;
          g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
          g.strokeStyle = dull ? "#c9d2c9" : C.white;
          g.globalAlpha = 0.95;
          g.lineWidth = wdt;
          g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
        }
        g.globalAlpha = 1;
      }

      /* ポップアップ */
      g.textAlign = "center";
      g.textBaseline = "middle";
      for (const p of gs.popups) {
        const alpha = 1 - p.life / 0.85;
        g.globalAlpha = alpha;
        g.font = `900 ${p.size}px "Hiragino Maru Gothic ProN","M PLUS Rounded 1c",sans-serif`;
        g.lineWidth = 6;
        g.strokeStyle = C.ink;
        g.strokeText(p.text, p.x, p.y);
        g.fillStyle = p.color;
        g.fillText(p.text, p.x, p.y);
      }
      g.globalAlpha = 1;

      /* 爆弾フラッシュ */
      if (now < gs.flashUntil) {
        g.fillStyle = C.red;
        g.globalAlpha = 0.32 * ((gs.flashUntil - now) / 0.28);
        g.fillRect(-20, -20, W + 40, H + 40);
        g.globalAlpha = 1;
      }
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sayBird]);

  serverBestRef.current = serverBest;

  /* 刃の当たり判定 */
  const sliceAlong = useCallback((ax: number, ay: number, bx: number, by: number) => {
    const gs = gameRef.current;
    const now = performance.now() / 1000;
    const fever = now < gs.feverUntil;
    /* 切れ味が良いほど判定が甘く、鈍いと細い。爆弾は常に少し小さく */
    const hit = gs.fruits.filter((f) =>
      segCircleHit(ax, ay, bx, by, f.x, f.y, f.r * (f.kind === "bomb" ? 0.92 : sharpRadiusFactor(gs.sharp))),
    );
    if (hit.length === 0) return;
    const angle = Math.atan2(by - ay, bx - ax);
    for (const f of hit) {
      if (f.kind === "bomb") {
        gs.sharp = sharpAfterCut(gs.sharp, "bomb", fever);
        gs.stains.push({ x: f.x, y: f.y, r: f.r * 1.25, color: C.ink, seed: Math.random() * 10, alpha: 0.45 });
        gs.score = applyBomb(gs.score);
        gs.chain = 0;
        gs.gauge = fever ? 0 : Math.max(0, gs.gauge - 40);
        gs.feverUntil = -1;
        gs.shakeUntil = now + 0.35;
        gs.flashUntil = now + 0.28;
        gs.popups.push({ x: f.x, y: f.y - 30, text: `-${BOMB_PENALTY}`, life: 0, color: C.red, size: 40 });
        for (const color of [C.ink, C.red, C.yellow]) {
          for (let i = 0; i < 16; i++) {
            const a = Math.random() * Math.PI * 2;
            const sp = 160 + Math.random() * 380;
            gs.particles.push({
              x: f.x, y: f.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 140,
              life: 0, max: 0.5 + Math.random() * 0.4, color, r: 4 + Math.random() * 7,
            });
          }
        }
        sfxRef.current.bomb();
        sayBird("ばくだん！刃も鈍った！", false, 1.6);
        if (navigator.vibrate) navigator.vibrate(120);
        continue;
      }
      gs.chain = now - gs.lastSliceAt < 0.45 ? gs.chain + 1 : 1;
      gs.lastSliceAt = now;
      gs.maxChain = Math.max(gs.maxChain, gs.chain);
      gs.sliced++;
      const pts = fruitPoints(f.kind, gs.chain, fever, gs.sharp);
      gs.score += pts;
      gs.sharp = sharpAfterCut(gs.sharp, f.kind, fever);
      /* 連鎖の節目で刃が研げる */
      if (gs.chain === 5 || gs.chain === 10 || gs.chain === 15) {
        gs.sharp = Math.min(SHARP_MAX, gs.sharp + 12);
      }
      gs.stains.push({
        x: f.x, y: f.y, r: f.r * 0.92, color: JUICE[f.kind],
        seed: Math.random() * 10, alpha: f.kind === "gold" ? 0.4 : 0.27,
      });
      if (gs.stains.length > 140) gs.stains.splice(0, gs.stains.length - 140);
      /* 称号が上がった瞬間 */
      const newTitle = titleForChain(gs.chain);
      if (newTitle && newTitle !== titleForChain(gs.chain - 1)) {
        gs.popups.push({ x: W / 2, y: 178, text: `称号『${newTitle}』`, life: 0, color: C.yellow, size: 38 });
        sfxRef.current.title();
        if (navigator.vibrate) navigator.vibrate(35);
      }
      if (gs.sharp < DULL_AT && !gs.dullWarned && !fever) {
        gs.dullWarned = true;
        sayBird("刃が鈍ってきた…少し休ませて！", false, 2);
      }
      gs.popups.push({
        x: f.x, y: f.y - f.r - 8, text: `+${pts}`, life: 0,
        color: f.kind === "gold" ? C.yellow : C.white, size: f.kind === "gold" ? 38 : 27,
      });
      if (gs.chain >= 3) {
        gs.popups.push({
          x: W / 2, y: 128, text: `${gs.chain}コンボ！`, life: 0,
          color: C.yellow, size: 34,
        });
        if (gs.chain === 5) sayBird("連鎖で刃が研げた！", true, 1.6);
      }
      /* 両断 */
      const perp = angle + Math.PI / 2;
      for (const side of [1, -1] as const) {
        gs.halves.push({
          kind: f.kind, x: f.x, y: f.y,
          vx: f.vx + Math.cos(perp) * 150 * side + (bx - ax) * 1.2,
          vy: f.vy * 0.55 + Math.sin(perp) * 90 * side - 60,
          r: f.r, rot: angle + (side === 1 ? 0 : Math.PI),
          vr: (Math.random() - 0.5) * 9 + side * 3, side: 1,
        });
      }
      for (let i = 0; i < 14; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 90 + Math.random() * 300;
        gs.particles.push({
          x: f.x, y: f.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 100,
          life: 0, max: 0.4 + Math.random() * 0.35, color: JUICE[f.kind], r: 3 + Math.random() * 5,
        });
      }
      if (f.kind === "gold") {
        sfxRef.current.gold();
        sayBird("金！刃が研げた！", true, 1.4);
      } else {
        sfxRef.current.slice(gs.sharp / SHARP_MAX);
      }
      /* フィーバーゲージ */
      if (!fever) {
        gs.gauge += f.kind === "gold" ? 22 : 7;
        if (gs.gauge >= 100) {
          gs.gauge = 100;
          gs.sharp = SHARP_MAX; /* フィーバーで刃が研ぎ直される */
          gs.feverUntil = now + 8;
          gs.popups.push({ x: W / 2, y: 210, text: "フィーバー！", life: 0, color: C.yellow, size: 46 });
          sfxRef.current.fever();
          sayBird("フィーバー！2倍だよ！", true, 2.2);
          if (navigator.vibrate) navigator.vibrate([40, 40, 80]);
        }
      }
    }
    const hitIds = new Set(hit.map((f) => f.id));
    gs.fruits = gs.fruits.filter((f) => !hitIds.has(f.id));
  }, [sayBird]);

  /* ステージ外もそのまま返す。外へ出た指の位置を端に張り付けると、戻ったときに跳躍区間を切ってしまうため */
  const toLogicalRaw = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / rect.width) * W,
      y: ((clientY - rect.top) / rect.height) * H,
    };
  };
  const toLogical = (clientX: number, clientY: number) => {
    const p = toLogicalRaw(clientX, clientY);
    return { x: Math.max(0, Math.min(W, p.x)), y: Math.max(0, Math.min(H, p.y)) };
  };
  const insideStage = (p: { x: number; y: number }) =>
    p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H;

  const onPointerDown = (e: React.PointerEvent) => {
    /* カウントダウン中の押下も記録し、プレイ開始と同時にそのまま切れるようにする */
    if (phaseRef.current !== "play" && phaseRef.current !== "count") return;
    if ((e.target as HTMLElement).closest("button")) return;
    /* キャプチャして、ステージ外へ出ても移動を継続取得する */
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const p = toLogicalRaw(e.clientX, e.clientY);
    pointerRef.current.set(e.pointerId, { x: p.x, y: p.y, t: performance.now(), type: e.pointerType });
    if (phaseRef.current !== "play" || !insideStage(p)) return;
    gameRef.current.trail.push({ x: p.x, y: p.y, t: performance.now() / 1000, pid: e.pointerId });
    if (performance.now() >= guardUntilRef.current) sliceAlong(p.x, p.y, p.x, p.y); /* タップでも切れる。遷移直後の二度押しだけ無効 */
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (phaseRef.current !== "play" && phaseRef.current !== "count") return;
    /* ボタンの上では切らない(マウスを一時停止ボタンへ運ぶ途中の誤爆防止) */
    if (e.buttons === 0 && (e.target as HTMLElement).closest("button")) {
      pointerRef.current.delete(e.pointerId);
      return;
    }
    let prev = pointerRef.current.get(e.pointerId);
    if (!prev) {
      /* マウスは押さなくても動かすだけで切れる(PCでの操作感) */
      if (e.pointerType !== "mouse" || phaseRef.current !== "play") return;
      const p = toLogicalRaw(e.clientX, e.clientY);
      prev = { x: p.x, y: p.y, t: performance.now(), type: e.pointerType };
      pointerRef.current.set(e.pointerId, prev);
      return;
    }
    const events = typeof e.nativeEvent.getCoalescedEvents === "function"
      ? e.nativeEvent.getCoalescedEvents()
      : [];
    const points = events.length > 0 ? events : [e.nativeEvent];
    let cur = prev;
    for (const ev of points) {
      const p = toLogicalRaw(ev.clientX, ev.clientY);
      if (phaseRef.current === "play" && performance.now() >= guardUntilRef.current) {
        if (isJumpSegment(cur.x, cur.y, p.x, p.y)) {
          /* ステージ外へ出て戻った跳躍区間は切らない。現在位置だけ更新し、軌跡も切る */
          gameRef.current.trail.push({ x: p.x, y: p.y, t: performance.now() / 1000, pid: -1 });
          if (insideStage(p)) {
            gameRef.current.trail.push({ x: p.x, y: p.y, t: performance.now() / 1000, pid: e.pointerId });
          }
        } else if (!insideStage(cur)) {
          /* 外から戻った区間は切らない。現在位置だけ更新し、軌跡はここから引き直す */
          gameRef.current.trail.push({ x: p.x, y: p.y, t: performance.now() / 1000, pid: -1 });
          if (insideStage(p)) {
            gameRef.current.trail.push({ x: p.x, y: p.y, t: performance.now() / 1000, pid: e.pointerId });
          }
        } else {
          /* 外へ出る分はステージ内で切り取って判定。高速フリックも低速なぞりも線分で拾う */
          const seg = clipSegmentToStage(cur.x, cur.y, p.x, p.y);
          if (seg) {
            gameRef.current.trail.push({ x: seg.bx, y: seg.by, t: performance.now() / 1000, pid: e.pointerId });
            if (seg.ax !== seg.bx || seg.ay !== seg.by) sliceAlong(seg.ax, seg.ay, seg.bx, seg.by);
          }
          if (!insideStage(p)) {
            gameRef.current.trail.push({ x: p.x, y: p.y, t: performance.now() / 1000, pid: -1 });
          }
        }
      }
      cur = { x: p.x, y: p.y, t: performance.now(), type: e.pointerType };
    }
    pointerRef.current.set(e.pointerId, cur);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    /* マウスホバー用に位置だけ残し、タッチ/ペンは離したら終了 */
    if (e.pointerType === "mouse" && phaseRef.current === "play") {
      const p = toLogicalRaw(e.clientX, e.clientY);
      pointerRef.current.set(e.pointerId, { x: p.x, y: p.y, t: performance.now(), type: e.pointerType });
    } else {
      pointerRef.current.delete(e.pointerId);
    }
  };
  const onPointerLeave = () => {
    for (const [id, p] of pointerRef.current) {
      if (p.type === "mouse") pointerRef.current.delete(id);
    }
  };

  const onPointerCancel = (e: React.PointerEvent) => {
    pointerRef.current.delete(e.pointerId);
    if (pauseTapRef.current?.id === e.pointerId) pauseTapRef.current = null;
  };

  /* 一時停止ボタン:タップでだけ止める。ボタン上からなぞり始めたら切る操作に切り替える */
  const onPauseDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* ignore */ }
    pauseTapRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
  };
  const onPauseMove = (e: React.PointerEvent) => {
    const tap = pauseTapRef.current;
    if (!tap || tap.id !== e.pointerId || tap.moved) return; /* 切り替え後は通常のなぞりとして親へ流す */
    if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= 12) return;
    tap.moved = true;
    e.stopPropagation();
    const from = toLogical(tap.x, tap.y);
    const to = toLogical(e.clientX, e.clientY);
    const toRaw = toLogicalRaw(e.clientX, e.clientY);
    pointerRef.current.set(e.pointerId, { x: toRaw.x, y: toRaw.y, t: performance.now(), type: e.pointerType });
    /* 跳躍・ステージ外への移動は切らず、現在位置だけ更新する(通常のなぞりと同じ扱い) */
    if (phaseRef.current === "play" && performance.now() >= guardUntilRef.current
      && insideStage(toRaw) && !isJumpSegment(from.x, from.y, toRaw.x, toRaw.y)) {
      gameRef.current.trail.push({ x: from.x, y: from.y, t: performance.now() / 1000, pid: e.pointerId });
      gameRef.current.trail.push({ x: to.x, y: to.y, t: performance.now() / 1000, pid: e.pointerId });
      sliceAlong(from.x, from.y, to.x, to.y);
    }
  };
  const onPauseUp = (e: React.PointerEvent) => {
    const tap = pauseTapRef.current;
    if (tap?.id === e.pointerId) pauseTapRef.current = null;
    if (tap && !tap.moved && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= 12) {
      e.stopPropagation();
      pauseGame();
    }
    /* なぞりに切り替わっていた場合は親の onPointerUp で指の終了処理をする */
  };

  const toggleMute = () => {
    setMuted((m) => {
      lsSet("fruit-muted", m ? "0" : "1");
      return !m;
    });
  };

  const rankColor: Record<Rank, string> = { S: C.yellow, A: C.red, B: C.blue, C: C.greenLight, D: "#8a9a8a" };

  return (
    <OneScreen maxWidth="30rem" style={{ background: C.green }}>
      <OneScreen.Fill>
        <div
          ref={wrapRef}
          className={`relative flex h-full w-full select-none items-center justify-center overflow-hidden [-webkit-touch-callout:none] ${phase === "play" || phase === "count" ? "touch-none" : ""}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onPointerLeave={onPointerLeave}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="relative">
            <canvas
              ref={canvasRef}
              aria-label="フルーツ切りのステージ。指でなぞってフルーツを切ります"
              className="block touch-none"
            />

            {/* HUD */}
            {(phase === "play" || phase === "count" || phase === "pause") && (
              <div className="pointer-events-none absolute inset-x-0 top-0 px-3 pt-2">
                <div className="flex items-start justify-between">
                  <div style={{ textShadow: `2px 2px 0 ${C.ink}` }} className="text-white">
                    <div className="text-[13px] font-black leading-none">スコア</div>
                    <div className="text-[34px] font-black leading-none">{hud.score}</div>
                  </div>
                  <div
                    className="rounded-full px-4 py-1 text-[26px] font-black leading-none"
                    style={{
                      background: hud.time <= 10 ? C.red : C.white,
                      color: hud.time <= 10 ? C.white : C.ink,
                      border: `3.5px solid ${C.ink}`,
                    }}
                  >
                    {hud.time}
                  </div>
                  <div style={{ textShadow: `2px 2px 0 ${C.ink}` }} className="text-right text-white">
                    <div className="text-[13px] font-black leading-none">ベスト</div>
                    <div className="text-[22px] font-black leading-none">{Math.max(best, hud.score)}</div>
                  </div>
                </div>
                {/* 残り時間バー */}
                <div
                  className="mt-2 h-[14px] w-full overflow-hidden rounded-full"
                  style={{ background: C.white, border: `3px solid ${C.ink}` }}
                  role="progressbar" aria-label="残り時間" aria-valuenow={hud.time} aria-valuemin={0} aria-valuemax={GAME_SEC}
                >
                  <div
                    className="h-full transition-[width] duration-200 ease-linear"
                    style={{
                      width: `${(hud.time / GAME_SEC) * 100}%`,
                      background: hud.time <= 10 ? C.red : C.yellow,
                    }}
                  />
                </div>
                <div className="mt-1 flex h-[24px] items-center justify-between">
                  <span className="text-[14px] font-black text-white" style={{ textShadow: `2px 2px 0 ${C.ink}` }}>
                    {"●".repeat(hud.wave)}{"○".repeat(3 - hud.wave)} 第{hud.wave}波
                  </span>
                  {hud.chain >= 3 && (
                    <span className="text-[20px] font-black" style={{ color: C.yellow, textShadow: `2px 2px 0 ${C.ink}` }}>
                      {hud.chain}コンボ！
                    </span>
                  )}
                  <span className="w-[64px]" />
                </div>
              </div>
            )}

            {/* 一時停止ボタン */}
            {phase === "play" && (
              <button
                type="button"
                onClick={(e) => { if (e.detail === 0) pauseGame(); }} /* キーボード操作用。指・マウスはタップ判定側で処理 */
                onPointerDown={onPauseDown}
                onPointerMove={onPauseMove}
                onPointerUp={onPauseUp}
                onPointerCancel={onPointerCancel}
                aria-label="一時停止"
                className="absolute bottom-[88px] left-2 flex h-11 w-11 items-center justify-center rounded-full text-[16px] font-black"
                style={{ background: C.white, color: C.ink, border: `3.5px solid ${C.ink}` }}
              >
                ❚❚
              </button>
            )}

            {/* 刃の切れ味+フィーバーゲージ */}
            {(phase === "play" || phase === "pause") && (
              <div className="pointer-events-none absolute inset-x-0 bottom-[52px] pl-3 pr-[74px]">
                <div className="flex items-center gap-2">
                  <div className="flex flex-1 items-center gap-1.5">
                    <span
                      className="shrink-0 rounded-full px-2 py-0.5 text-[13px] font-black"
                      style={{
                        background: hud.sharp < DULL_AT ? C.red : C.white,
                        color: hud.sharp < DULL_AT ? C.white : C.ink,
                        border: `3px solid ${C.ink}`,
                      }}
                    >
                      刃
                    </span>
                    <div
                      className="h-[16px] flex-1 overflow-hidden rounded-full"
                      style={{ background: C.white, border: `3px solid ${C.ink}` }}
                      role="progressbar" aria-label="刃の切れ味" aria-valuenow={hud.sharp} aria-valuemin={0} aria-valuemax={100}
                    >
                      <div
                        className="h-full transition-[width] duration-150"
                        style={{ width: `${hud.sharp}%`, background: hud.fever ? C.yellow : hud.sharp < DULL_AT ? C.red : C.blue }}
                      />
                    </div>
                  </div>
                  <div className="flex flex-1 items-center gap-1.5">
                    <span
                      className="shrink-0 rounded-full px-1.5 py-0.5 text-[12px] font-black"
                      style={{
                        background: hud.fever ? C.yellow : C.white,
                        color: C.ink, border: `3px solid ${C.ink}`,
                      }}
                    >
                      {hud.fever ? "2倍！" : "フィーバー"}
                    </span>
                    <div
                      className="h-[16px] flex-1 overflow-hidden rounded-full"
                      style={{ background: C.white, border: `3px solid ${C.ink}` }}
                      role="progressbar" aria-label="フィーバーゲージ" aria-valuenow={hud.gauge} aria-valuemin={0} aria-valuemax={100}
                    >
                      <div
                        className="h-full transition-[width] duration-150"
                        style={{ width: `${hud.gauge}%`, background: hud.fever ? C.red : C.yellow }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 青い鳥と吹き出し */}
            <div className="pointer-events-none absolute bottom-[46px] right-1 flex items-end">
              {phase !== "result" && (
              <div
                className="relative mb-9 mr-[-6px] max-w-[168px] break-words rounded-2xl px-3 py-1.5 text-[13px] font-black leading-tight"
                style={{ background: C.white, color: C.ink, border: `3.5px solid ${C.ink}` }}
                role="status"
              >
                {birdMsg}
                <span
                  className="absolute -right-[9px] bottom-3 h-4 w-4 rotate-45"
                  style={{ background: C.white, borderTop: `3.5px solid ${C.ink}`, borderRight: `3.5px solid ${C.ink}` }}
                />
              </div>
              )}
              <Bird size={phase === "title" ? 92 : phase === "play" || phase === "pause" ? 60 : 76} cheer={birdCheer || hud.fever} />
            </div>

            {/* カウントダウン */}
            {phase === "count" && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div
                  key={count}
                  className="pop-in text-[110px] font-black leading-none"
                  style={{ color: count === 0 ? C.yellow : C.white, textShadow: `5px 5px 0 ${C.ink}` }}
                >
                  {count === 0 ? "どん！" : count}
                </div>
              </div>
            )}

            {/* 一時停止 */}
            {phase === "pause" && (
              <div className="absolute inset-0 flex touch-pan-y [&>*]:shrink-0 flex-col items-center justify-center overflow-y-auto overscroll-contain px-5 py-3" style={{ background: "rgba(23,74,46,0.72)", justifyContent: "safe center" }}>
                <p className="text-[36px] font-black text-white" style={{ textShadow: `3px 3px 0 ${C.ink}` }}>ひとやすみ</p>
                <button
                  type="button"
                  onClick={resumeGame}
                  className="mt-5 rounded-full px-10 py-2.5 text-[26px] font-black text-white"
                  style={{ background: C.red, border: `4.5px solid ${C.ink}`, boxShadow: `0 6px 0 ${C.ink}` }}
                >
                  つづける
                </button>
                <div className="mt-4 flex gap-3">
                  <button
                    type="button"
                    onClick={toggleMute}
                    aria-label={muted ? "音を出す" : "音を消す"}
                    className="rounded-full px-4 py-1.5 text-[15px] font-black"
                    style={{ background: C.white, color: C.ink, border: `3.5px solid ${C.ink}` }}
                  >
                    {muted ? "音：なし" : "音：あり"}
                  </button>
                  <button
                    type="button"
                    onClick={quitToTitle}
                    className="rounded-full px-4 py-1.5 text-[15px] font-black"
                    style={{ background: C.white, color: C.ink, border: `3.5px solid ${C.ink}` }}
                  >
                    タイトルへ
                  </button>
                </div>
              </div>
            )}

            {/* タイトル */}
            {phase === "title" && (
              <div className="absolute inset-0 flex touch-pan-y [&>*]:shrink-0 flex-col items-center overflow-y-auto overscroll-contain px-5 pt-6">
                {best > 0 && (
                  <p
                    className="mb-2 rounded-full px-3 py-1 text-[15px] font-black"
                    style={{ background: C.yellow, color: C.ink, border: `3.5px solid ${C.ink}` }}
                  >
                    ベスト {best}点{bestQuery.data?.best ? `・${bestQuery.data.best.plays}回` : ""}
                    {bestQuery.data?.best && titleForChain(bestQuery.data.best.maxCombo)
                      ? `・称号『${titleForChain(bestQuery.data.best.maxCombo)}』` : ""}
                  </p>
                )}
                <h1
                  className="text-center text-[52px] font-black leading-[1.05]"
                  style={{ color: C.white, textShadow: `4px 4px 0 ${C.ink}` }}
                >
                  フルーツ<span style={{ color: C.yellow }}>切り</span>
                </h1>
                <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                  <p
                    className="rounded-full px-4 py-1 text-[16px] font-black"
                    style={{ background: C.white, color: C.ink, border: `3.5px solid ${C.ink}` }}
                  >
                    爆弾を切るな。刃は鈍る。
                  </p>
                </div>

                <div
                  className="mt-6 w-full max-w-[300px] rounded-3xl px-4 py-3"
                  style={{ background: C.white, border: `4px solid ${C.ink}` }}
                >
                  <div className="flex items-center gap-3 py-1">
                    <svg width="52" height="40" viewBox="0 0 52 40" aria-hidden="true">
                      <circle cx="20" cy="20" r="15" fill={C.red} stroke={C.ink} strokeWidth="3.5" />
                      <path d="M4 34 Q26 8 50 6" fill="none" stroke={C.blue} strokeWidth="7" strokeLinecap="round" />
                      <path d="M4 34 Q26 8 50 6" fill="none" stroke={C.white} strokeWidth="3.5" strokeLinecap="round" />
                    </svg>
                    <p className="text-[16px] font-black" style={{ color: C.ink }}>なぞって切る・連鎖で称号</p>
                  </div>
                  <div className="flex items-center gap-3 py-1">
                    <svg width="52" height="40" viewBox="0 0 52 40" aria-hidden="true">
                      <circle cx="26" cy="23" r="15" fill={C.ink} stroke={C.ink} strokeWidth="3.5" />
                      <rect x="20" y="2" width="12" height="8" fill={C.red} stroke={C.ink} strokeWidth="3" />
                      <text x="26" y="31" textAnchor="middle" fontSize="20" fontWeight="900" fill={C.white}>!</text>
                    </svg>
                    <p className="text-[16px] font-black" style={{ color: C.ink }}>爆弾は <span style={{ color: C.red }}>-30点</span>・刃も鈍る</p>
                  </div>
                  <div className="flex items-center gap-3 py-1">
                    <svg width="52" height="40" viewBox="0 0 52 40" aria-hidden="true">
                      <circle cx="16" cy="20" r="13" fill={C.yellow} stroke={C.ink} strokeWidth="3.5" />
                      <path d="M34 6 L38 16 L48 16 L40 22 L43 32 L34 26 L25 32 L28 22 L20 16 L30 16 Z" fill={C.yellow} stroke={C.ink} strokeWidth="3" strokeLinejoin="round" transform="translate(2 2) scale(0.92)" />
                    </svg>
                    <p className="text-[16px] font-black leading-snug" style={{ color: C.ink }}>金で刃が研げる<br />ためてフィーバー2倍</p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={startGame}
                  className="mt-6 rounded-full px-12 py-3 text-[30px] font-black text-white"
                  style={{ background: C.red, border: `4.5px solid ${C.ink}`, boxShadow: `0 6px 0 ${C.ink}` }}
                >
                  スタート！
                </button>
                <div className="mt-auto flex items-center gap-3 pb-3">
                  <button
                    type="button"
                    onClick={toggleMute}
                    aria-label={muted ? "音を出す" : "音を消す"}
                    className="rounded-full px-4 py-1 text-[14px] font-black"
                    style={{ background: C.white, color: C.ink, border: `3.5px solid ${C.ink}` }}
                  >
                    {muted ? "音：なし" : "音：あり"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const r = runSelfTest();
                      setTestResult(
                        r.fails.length === 0
                          ? `自己テスト ${r.pass}/${r.total} 合格`
                          : `自己テスト ${r.pass}/${r.total}・不合格: ${r.fails.join("、")}`,
                      );
                    }}
                    className="rounded-full px-4 py-1 text-[14px] font-black"
                    style={{ background: C.white, color: C.ink, border: `3.5px solid ${C.ink}` }}
                  >
                    自己テスト
                  </button>
                </div>
                {testResult && (
                  <p role="status" className="pb-2 text-[14px] font-black" style={{ color: C.yellow, textShadow: `2px 2px 0 ${C.ink}` }}>
                    {testResult}
                  </p>
                )}
              </div>
            )}

            {/* 結果 */}
            {phase === "result" && result && (
              <div className="absolute inset-0 flex touch-pan-y [&>*]:shrink-0 flex-col items-center overflow-y-auto overscroll-contain px-5 pb-3 pt-3">
                <div
                  className="pop-in flex h-[104px] w-[104px] items-center justify-center rounded-full"
                  style={{ background: rankColor[result.rank], border: `5px solid ${C.ink}` }}
                >
                  <span className="text-[62px] font-black leading-none text-white" style={{ textShadow: `3px 3px 0 ${C.ink}` }}>
                    {result.rank}
                  </span>
                </div>
                <p className="mt-1 text-[17px] font-black text-white" style={{ textShadow: `2px 2px 0 ${C.ink}` }}>
                  ランク
                </p>
                <p className="text-[15px] font-black" style={{ color: C.yellow, textShadow: `2px 2px 0 ${C.ink}` }}>
                  {{ S: "名人級の切りっぷり！", A: "すごい！あと少しで名人！", B: "いい切りっぷり！", C: "その調子！爆弾に注意！", D: "大丈夫、次いこう！" }[result.rank]}
                </p>
                <p className="mt-1 rounded-full px-4 py-0.5 text-[16px] font-black" style={{ background: C.white, color: C.ink, border: `3.5px solid ${C.ink}` }}>
                  {titleForChain(result.maxChain)
                    ? `称号『${titleForChain(result.maxChain)}』・${result.maxChain}連鎖`
                    : "3連鎖で称号がつくよ"}
                </p>
                <div className="mt-1 text-[48px] font-black leading-none text-white" style={{ textShadow: `4px 4px 0 ${C.ink}` }}>
                  {shownScore}<span className="text-[26px]">点</span>
                </div>
                {result.isNewBest && result.score > 0 && (
                  <p
                    className="pop-in mt-2 rounded-full px-4 py-1 text-[17px] font-black"
                    style={{ background: C.yellow, color: C.ink, border: `3.5px solid ${C.ink}` }}
                  >
                    ベスト更新！
                  </p>
                )}
                <div
                  className="mt-3 grid w-full max-w-[300px] grid-cols-3 rounded-3xl py-2.5 text-center"
                  style={{ background: C.white, border: `4px solid ${C.ink}` }}
                >
                  <div>
                    <div className="text-[26px] font-black leading-none" style={{ color: C.ink }}>{result.sliced}</div>
                    <div className="mt-1 text-[13px] font-black" style={{ color: C.green }}>切った数</div>
                  </div>
                  <div>
                    <div className="text-[26px] font-black leading-none" style={{ color: C.ink }}>{result.maxChain}</div>
                    <div className="mt-1 text-[13px] font-black" style={{ color: C.green }}>最大コンボ</div>
                  </div>
                  <div>
                    <div className="text-[26px] font-black leading-none" style={{ color: C.ink }}>{Math.max(best, result.score)}</div>
                    <div className="mt-1 text-[13px] font-black" style={{ color: C.green }}>ベスト</div>
                  </div>
                </div>
                <div className="mt-3 flex gap-1.5" aria-label={`ランク表。あなたのランクは${result.rank}`}>
                  {(["S", "A", "B", "C", "D"] as Rank[]).map((r) => (
                    <span
                      key={r}
                      className="flex h-10 w-10 items-center justify-center rounded-full text-[19px] font-black"
                      style={{
                        background: r === result.rank ? rankColor[r] : C.white,
                        color: r === result.rank ? C.white : C.ink,
                        border: `3.5px solid ${C.ink}`,
                        opacity: r === result.rank ? 1 : 0.65,
                      }}
                    >
                      {r}
                    </span>
                  ))}
                </div>
                {saveMutation.isError && (
                  <div className="mt-3 flex items-center gap-2" role="alert">
                    <p className="text-[14px] font-black text-white" style={{ textShadow: `2px 2px 0 ${C.ink}` }}>
                      スコアを保存できませんでした
                    </p>
                    <button
                      type="button"
                      disabled={saveMutation.isPending}
                      onClick={() => {
                        const payload = savePayloadRef.current;
                        if (payload && !savedRef.current) {
                          savedRef.current = true;
                          saveMutation.mutate(payload);
                        }
                      }}
                      className="rounded-full px-4 py-1 text-[14px] font-black disabled:opacity-60"
                      style={{ background: C.yellow, color: C.ink, border: `3.5px solid ${C.ink}` }}
                    >
                      {saveMutation.isPending ? "保存中…" : "再試行"}
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={startGame}
                  className="mt-4 shrink-0 rounded-full px-10 py-2.5 text-[26px] font-black text-white"
                  style={{ background: C.red, border: `4.5px solid ${C.ink}`, boxShadow: `0 6px 0 ${C.ink}` }}
                >
                  もう一回！
                </button>
                <button
                  type="button"
                  onClick={quitToTitle}
                  className="mt-2.5 rounded-full px-6 py-1.5 text-[16px] font-black"
                  style={{ background: C.white, color: C.ink, border: `3.5px solid ${C.ink}` }}
                >
                  タイトルへ
                </button>
              </div>
            )}
          </div>
        </div>
      </OneScreen.Fill>
    </OneScreen>
  );
}
