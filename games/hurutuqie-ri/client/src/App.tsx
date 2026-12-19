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
function Bird({ size, cheer }: { size: number; cheer?: boolean }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 120 120" aria-hidden="true"
      className={cheer ? "bird-cheer" : "bird-bob"}
    >
      <ellipse cx="60" cy="68" rx="42" ry="40" fill={C.blue} stroke={C.ink} strokeWidth="5" />
      <ellipse cx="60" cy="84" rx="24" ry="20" fill={C.white} />
      <path d="M22 62 Q2 50 8 34 Q24 40 30 54 Z" fill={C.blue} stroke={C.ink} strokeWidth="5" strokeLinejoin="round" />
      <path d="M98 62 Q118 50 112 34 Q96 40 90 54 Z" fill={C.blue} stroke={C.ink} strokeWidth="5" strokeLinejoin="round" />
      <path d="M48 30 Q44 12 34 8 Q48 6 54 20 Q58 6 70 4 Q66 18 66 28" fill="none" stroke={C.ink} strokeWidth="5" strokeLinecap="round" />
      <circle cx="45" cy="58" r="5.5" fill={C.ink} />
      <circle cx="75" cy="58" r="5.5" fill={C.ink} />
      <circle cx="47" cy="56" r="1.8" fill={C.white} />
      <circle cx="77" cy="56" r="1.8" fill={C.white} />
      <path d="M52 66 L68 66 L60 78 Z" fill={C.yellow} stroke={C.ink} strokeWidth="4" strokeLinejoin="round" />
      <circle cx="32" cy="72" r="7" fill={C.red} opacity="0.55" />
      <circle cx="88" cy="72" r="7" fill={C.red} opacity="0.55" />
      <path d="M46 106 L46 114 M40 114 L52 114 M74 106 L74 114 M68 114 L80 114" stroke={C.ink} strokeWidth="4" strokeLinecap="round" />
    </svg>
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
