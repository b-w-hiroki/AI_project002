import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

// 型紙: 色6色 / 文字5段階(13・16・20・28・40) / 角丸18px / 枠3〜4px
const C = {
  sky: "#8fd0e8",
  bird: "#2563c9",
  pink: "#f45b69",
  yellow: "#ffc93c",
  cream: "#fff6e5",
  ink: "#21303b",
} as const;

const W = 390;
const H = 540;
const GROUND_Y = H - 36;
const BASKET_Y = GROUND_Y - 118;
const GAME_SECONDS = 60;
// フック: 大きい雨ほど高得点、でも傘に水が溜まって鈍る。
// 水が60%を超えると「たぷたぷ」で点数2倍、100%で溢れてひっくり返る。
const WATER_MAX = 100;
const HEAVY_AT = 60;
const DROP_PTS = [0, 50, 150, 400];
const DROP_WT = [0, 2, 6, 12];
const DROP_R = [0, 10, 15, 21];
const GOLD_PTS = 800;
const HAIL_PENALTY = 300;

type Rank = "S" | "A" | "B" | "C" | "D";
type Screen = "title" | "playing" | "paused" | "result";
type Kind = "drop" | "gold" | "hail";

interface Entity {
  id: number;
  kind: Kind;
  size: number; // 1=小 2=中 3=大
  x: number;
  y: number;
  vy: number;
  rot: number;
  vr: number;
}
interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
  r: number;
}
interface FloatText {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
}
interface Puddle {
  x: number;
  r: number;
  life: number;
}
interface Game {
  elapsed: number;
  score: number;
  combo: number;
  maxCombo: number;
  caught: number;
  water: number;
  maxWater: number;
  phase: number;
  gustLeft: number;
  gustDir: number;
  gustIdx: number;
  puddles: Puddle[];
  stunLeft: number;
  birdX: number;
  birdVX: number;
  spawnIn: number;
  entities: Entity[];
  particles: Particle[];
  floats: FloatText[];
  shake: number;
  rng: () => number;
  nextId: number;
  lastCount: number;
  hudIn: number;
}

export function rankFor(score: number): Rank {
  if (score >= 12000) return "S";
  if (score >= 9500) return "A";
  if (score >= 6500) return "B";
  if (score >= 3800) return "C";
  return "D";
}
const RANK_NEXT: Record<Rank, { next: Rank; at: number } | null> = {
  S: null,
  A: { next: "S", at: 12000 },
  B: { next: "A", at: 9500 },
  C: { next: "B", at: 6500 },
  D: { next: "C", at: 3800 },
};
const RANK_WORD: Record<Rank, string> = {
  S: "あめの神さま！",
  A: "すごい！",
  B: "いい感じ！",
  C: "もうちょっと！",
  D: "つぎは取れる！",
};

export function pointsFor(kind: Kind, size: number, heavy: boolean): number {
  const base = kind === "gold" ? GOLD_PTS : (DROP_PTS[size] ?? 50);
  return heavy ? base * 2 : base;
}
export function weightFor(size: number): number {
  return DROP_WT[size] ?? 2;
}
// 水が溜まるほど最高速度が落ちる(軽いときは指にほぼ1対1でついてくる)
export function maxSpeedFor(water: number): number {
  return 1500 - (1500 - 430) * Math.pow(Math.min(water, WATER_MAX) / WATER_MAX, 0.9);
}
export function addWater(water: number, size: number): { water: number; overflow: boolean } {
  const next = water + weightFor(size);
  return next >= WATER_MAX ? { water: 0, overflow: true } : { water: next, overflow: false };
}
export function hailPenalty(score: number): number {
  return Math.max(0, score - HAIL_PENALTY);
}
export function isCatch(entityX: number, entityY: number, birdX: number): boolean {
  return (
    entityY >= BASKET_Y - 14 &&
    entityY <= BASKET_Y + 30 &&
    Math.abs(entityX - birdX) <= 46
  );
}

// 起伏3波: 小雨→ざあざあ(風)→どしゃぶり(大粒・風)→虹(金の大粒で解放)
export interface Phase {
  index: number;
  label: string;
  spawn: number;
  sizes: [number, number, number];
  vy: number;
  hail: number;
  gold: number;
}
export function phaseFor(elapsed: number): Phase {
  if (elapsed < 18)
    return { index: 0, label: "", spawn: 0.78, sizes: [0.7, 0.25, 0.05], vy: 185, hail: 0.08, gold: 0 };
  if (elapsed < 38)
    return { index: 1, label: "ざあざあ！", spawn: 0.66, sizes: [0.45, 0.4, 0.15], vy: 215, hail: 0.11, gold: 0 };
  if (elapsed < 52)
    return { index: 2, label: "どしゃぶり！", spawn: 0.55, sizes: [0.25, 0.4, 0.35], vy: 250, hail: 0.13, gold: 0.04 };
  return { index: 3, label: "にじだ！", spawn: 0.62, sizes: [0.4, 0.4, 0.2], vy: 225, hail: 0.05, gold: 0.18 };
}
const GUST_AT = [26, 45];

// localStorage が使えない環境(プライベートモード等)でも落ちないようにする
function readMuted(): boolean {
  try {
    return localStorage.getItem("ame-muted") === "1";
  } catch {
    return false;
  }
}
function writeMuted(v: boolean) {
  try {
    localStorage.setItem("ame-muted", v ? "1" : "0");
  } catch {
    // 保存できなくてもゲームは続ける
  }
}

// ctx.roundRect は古い Safari に無いので手描きにフォールバックする
function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function newGame(seed: number): Game {
  return {
    elapsed: 0,
    score: 0,
    combo: 0,
    maxCombo: 0,
    caught: 0,
    water: 0,
    maxWater: 0,
    phase: 0,
    gustLeft: 0,
    gustDir: 1,
    gustIdx: 0,
    puddles: [],
    stunLeft: 0,
    birdX: W / 2,
    birdVX: 0,
    spawnIn: 0.35,
    entities: [],
    particles: [],
    floats: [],
    shake: 0,
    rng: mulberry32(seed),
    nextId: 1,
    lastCount: GAME_SECONDS,
    hudIn: 0,
  };
}

// 自己テスト: ルールの単体チェック + ボットが60秒遊び切るシミュレーション
export function runSelfTest(): { label: string; ok: boolean }[] {
  const checks: { label: string; ok: boolean }[] = [];
  checks.push({
    label: "ランク判定 S〜D",
    ok:
      rankFor(12000) === "S" &&
      rankFor(11999) === "A" &&
      rankFor(6500) === "B" &&
      rankFor(3800) === "C" &&
      rankFor(3799) === "D",
  });
  checks.push({
    label: "大きい雨ほど高得点・たぷたぷで2倍",
    ok:
      pointsFor("drop", 1, false) === 50 &&
      pointsFor("drop", 3, false) === 400 &&
      pointsFor("drop", 3, true) === 800 &&
      pointsFor("gold", 3, true) === 1600,
  });
  checks.push({
    label: "水が溜まるほど鈍る",
    ok: maxSpeedFor(0) > 1400 && maxSpeedFor(60) < 850 && maxSpeedFor(100) <= 431,
  });
  checks.push({
    label: "水100%で溢れる",
    ok: addWater(95, 3).overflow && !addWater(50, 3).overflow && addWater(50, 1).water === 52,
  });
  checks.push({
    label: "ひょうは-300点、0未満にならない",
    ok: hailPenalty(1000) === 700 && hailPenalty(100) === 0,
  });
  checks.push({
    label: "傘の当たり判定",
    ok:
      isCatch(195, BASKET_Y, 195) &&
      !isCatch(195 + 80, BASKET_Y, 195) &&
      !isCatch(195, BASKET_Y - 60, 195),
  });
  checks.push({
    label: "起伏は小雨→ざあざあ→どしゃぶり→虹",
    ok:
      phaseFor(5).index === 0 &&
      phaseFor(25).index === 1 &&
      phaseFor(45).index === 2 &&
      phaseFor(55).index === 3,
  });

  // ボット対戦シミュレーション(決定的。本番と同じ物理・排水・溢れ)
  const rng = mulberry32(12345);
  let birdX = W / 2;
  let birdVX = 0;
  let score = 0;
  let caught = 0;
  let water = 0;
  let stunLeft = 0;
  let spawnIn = 0.35;
  let gustLeft = 0;
  let gustDir = 1;
  let gustIdx = 0;
  const ents: Entity[] = [];
  let id = 1;
  const dt = 1 / 60;
  for (let t = 0; t < GAME_SECONDS; t += dt) {
    const ph = phaseFor(t);
    if (gustIdx < GUST_AT.length && t >= (GUST_AT[gustIdx] ?? 999)) {
      gustIdx++;
      gustLeft = 3;
      gustDir = rng() < 0.5 ? -1 : 1;
    }
    if (gustLeft > 0) gustLeft -= dt;
    spawnIn -= dt;
    if (spawnIn <= 0 && t < GAME_SECONDS - 0.4) {
      spawnIn = ph.spawn * (0.85 + rng() * 0.3);
      const roll = rng();
      let kind: Kind = "drop";
      let size = 1;
      if (roll < ph.hail) {
        kind = "hail";
        size = 2;
      } else if (roll < ph.hail + ph.gold) {
        kind = "gold";
        size = 3;
      } else {
        const r = rng();
        size = r < ph.sizes[0] ? 1 : r < ph.sizes[0] + ph.sizes[1] ? 2 : 3;
      }
      ents.push({
        id: id++,
        kind,
        size,
        x: 32 + rng() * (W - 64),
        y: -26,
        vy: ph.vy + rng() * 60 + size * 22,
        rot: 0,
        vr: 0,
      });
    }
    // ボット: 価値と距離で狙いを決める。溢れそうなら大粒を避け、ひょうからは逃げる
    let dest = W / 2;
    let bestVal = -1;
    for (const e of ents) {
      if (e.kind === "hail" || e.y >= BASKET_Y) continue;
      let pts = pointsFor(e.kind, e.size, false);
      if (water > 86 && e.size === 3 && e.kind !== "gold") pts *= 0.15;
      const val = pts / (40 + Math.abs(e.x - birdX)) + e.y * 0.002;
      if (val > bestVal) {
        bestVal = val;
        dest = e.x;
      }
    }
    const danger = ents.find(
      (e) => e.kind === "hail" && e.y > BASKET_Y - 140 && Math.abs(e.x - dest) < 58,
    );
    if (danger) dest = danger.x < W / 2 ? danger.x + 115 : danger.x - 115;
    dest = Math.max(46, Math.min(W - 46, dest));
    const prevX = birdX;
    let desired = 0;
    if (stunLeft > 0) {
      stunLeft -= dt;
    } else {
      const cap = maxSpeedFor(water);
      desired = Math.max(-cap, Math.min(cap, (dest - birdX) * 18));
    }
    const tau = 0.03 + 0.15 * (water / WATER_MAX);
    birdVX += (desired - birdVX) * (1 - Math.exp(-dt / tau));
    birdX = Math.max(46, Math.min(W - 46, birdX + birdVX * dt));
    water = Math.max(
      0,
      water - 2.6 * dt - Math.max(0, Math.abs(birdVX) - 260) * 0.012 * dt,
    );
    for (let i = ents.length - 1; i >= 0; i--) {
      const e = ents[i];
      if (!e) continue;
      e.y += e.vy * dt;
      if (gustLeft > 0) e.x = Math.max(16, Math.min(W - 16, e.x + gustDir * 90 * dt));
      const sweptX = Math.max(Math.min(prevX, birdX), Math.min(Math.max(prevX, birdX), e.x));
      if (isCatch(e.x, e.y, sweptX)) {
        ents.splice(i, 1);
        if (e.kind === "hail") {
          score = hailPenalty(score);
          stunLeft = 0.9;
          water = Math.max(0, water - 20);
        } else {
          score += pointsFor(e.kind, e.size, water >= HEAVY_AT);
          caught++;
          const added = addWater(water, e.size);
          water = added.water;
          if (added.overflow) stunLeft = 0.9;
        }
      } else if (e.y >= GROUND_Y - 4) {
        ents.splice(i, 1);
      }
    }
  }
  checks.push({
    label: `ボットが60秒完走 (${score}点・雨${caught}こ・${rankFor(score)}ランク)`,
    ok: score >= 6000 && caught >= 35,
  });
  return checks;
}

// ---------- 絵 ----------
function drawStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string,
) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.45;
    const ang = (Math.PI / 5) * i - Math.PI / 2;
    const px = x + Math.cos(ang) * rad;
    const py = y + Math.sin(ang) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = C.ink;
  ctx.lineJoin = "round";
  ctx.stroke();
}

function drawDrop(ctx: CanvasRenderingContext2D, e: Entity) {
  const r = DROP_R[e.size] ?? 10;
  ctx.save();
  ctx.translate(e.x, e.y);
  ctx.rotate(Math.max(-0.3, Math.min(0.3, e.rot * 0.15)));
  ctx.beginPath();
  ctx.moveTo(0, -r * 1.45);
  ctx.bezierCurveTo(r * 0.95, -r * 0.25, r, r * 0.35, r, r * 0.55);
  ctx.bezierCurveTo(r, r * 1.15, r * 0.55, r * 1.45, 0, r * 1.45);
  ctx.bezierCurveTo(-r * 0.55, r * 1.45, -r, r * 1.15, -r, r * 0.55);
  ctx.bezierCurveTo(-r, r * 0.35, -r * 0.95, -r * 0.25, 0, -r * 1.45);
  ctx.closePath();
  ctx.fillStyle = e.kind === "gold" ? C.yellow : C.bird;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = C.ink;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(-r * 0.35, r * 0.45, r * 0.22, r * 0.38, 0.4, 0, Math.PI * 2);
  ctx.fillStyle = C.cream;
  ctx.fill();
  if (e.kind === "gold") drawStar(ctx, r * 0.8, -r * 1.1, 8, C.yellow);
  ctx.restore();
}

function drawHail(ctx: CanvasRenderingContext2D, e: Entity, t: number) {
  ctx.save();
  ctx.translate(e.x, e.y);
  ctx.rotate(e.rot);
  ctx.beginPath();
  const spikes = 9;
  for (let i = 0; i < spikes * 2; i++) {
    const rad = i % 2 === 0 ? 19 : 12;
    const ang = (Math.PI / spikes) * i + Math.sin(t * 3 + e.id) * 0.1;
    const px = Math.cos(ang) * rad;
    const py = Math.sin(ang) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = C.cream;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = C.ink;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 6, 0, Math.PI * 2);
  ctx.fillStyle = C.sky;
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/* あおまる基準v2（ゲーム色 #3f9fd8）透過PNGをbase64埋め込み。外部リクエストなし。 */
const AOMARU = {
  normal: "data:image/png;base64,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",
  sleepy: "data:image/png;base64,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",
} as const;

const AOMARU_IMG_CACHE: Partial<Record<keyof typeof AOMARU, HTMLImageElement>> = {};
function aomaruImg(name: keyof typeof AOMARU): HTMLImageElement {
  let img = AOMARU_IMG_CACHE[name];
  if (!img) {
    img = new Image();
    img.src = AOMARU[name];
    AOMARU_IMG_CACHE[name] = img;
  }
  return img;
}

function drawBird(
  ctx: CanvasRenderingContext2D,
  x: number,
  t: number,
  vx: number,
  water: number,
  stunned: boolean,
) {
  const bob = Math.sin(t * 5) * 3;
  const cy = GROUND_Y - 52 + bob;
  // かげ
  ctx.beginPath();
  ctx.ellipse(x, GROUND_Y + 12, 40, 8, 0, 0, Math.PI * 2);
  ctx.fillStyle = C.sky;
  ctx.fill();
  ctx.save();
  ctx.translate(x, cy);
  ctx.rotate(Math.max(-0.16, Math.min(0.16, vx * 0.00028)));
  // 水の重さで少しつぶれる
  ctx.scale(1 + water * 0.0004, 1 - water * 0.0007);
  if (water >= HEAVY_AT) {
    ctx.beginPath();
    ctx.arc(0, -18, 66, 0, Math.PI * 2);
    ctx.lineWidth = 6;
    ctx.strokeStyle = C.yellow;
    ctx.setLineDash([14, 10]);
    ctx.lineDashOffset = -t * 60;
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // あおまるv2正面PNG（気絶中はsleepy）。逆さ傘は小物1点として従来描画を残す
  const img = aomaruImg(stunned ? "sleepy" : "normal");
  if (img.complete && img.naturalWidth > 0) {
    ctx.drawImage(img, -48, -54, 96, 104);
  }
  if (stunned) {
    for (let i = 0; i < 3; i++) {
      const ang = t * 6 + (i * Math.PI * 2) / 3;
      drawStar(ctx, Math.cos(ang) * 34, -44 + Math.sin(ang) * 8, 7, C.yellow);
    }
  }
  // 逆さ傘: 雨を受けて水が溜まる。溜まるほど沈み、傾く
  const rimY = BASKET_Y - cy + (water / WATER_MAX) * 9;
  ctx.save();
  ctx.translate(0, rimY);
  ctx.rotate(
    Math.max(-0.2, Math.min(0.2, vx * 0.00016)) +
      Math.sin(t * 7) * (water / WATER_MAX) * 0.035,
  );
  const bowlPath = (inset: number) => {
    ctx.beginPath();
    ctx.moveTo(-54 + inset, 0);
    ctx.quadraticCurveTo(0, 76 - inset, 54 - inset, 0);
    ctx.quadraticCurveTo(0, 15 - inset * 0.4, -54 + inset, 0);
    ctx.closePath();
  };
  bowlPath(0);
  ctx.fillStyle = C.pink;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = C.ink;
  ctx.lineJoin = "round";
  ctx.stroke();
  bowlPath(6);
  ctx.fillStyle = C.cream;
  ctx.fill();
  if (water > 1) {
    ctx.save();
    bowlPath(6);
    ctx.clip();
    const surfaceY = 32 - (water / WATER_MAX) * 28;
    ctx.fillStyle = water >= HEAVY_AT ? C.bird : C.sky;
    ctx.beginPath();
    ctx.moveTo(-54, surfaceY + Math.sin(t * 9) * 1.6);
    ctx.quadraticCurveTo(0, surfaceY - 4 + Math.cos(t * 9) * 1.6, 54, surfaceY);
    ctx.lineTo(54, 52);
    ctx.lineTo(-54, 52);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  // 傘の骨
  ctx.strokeStyle = C.ink;
  ctx.lineWidth = 2.5;
  for (const fx of [-36, -18, 0, 18, 36]) {
    ctx.beginPath();
    ctx.moveTo(fx, 4);
    ctx.quadraticCurveTo(fx * 0.55, 28, 0, 39);
    ctx.stroke();
  }
  bowlPath(0);
  ctx.lineWidth = 4;
  ctx.strokeStyle = C.ink;
  ctx.stroke();
  // 持ち手
  ctx.beginPath();
  ctx.moveTo(0, 39);
  ctx.lineTo(0, 56);
  ctx.quadraticCurveTo(0, 66, 10, 64);
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.restore();
  ctx.restore();
}

const FLOWERS = [28, 84, 150, 238, 306, 362];
const CLOUDS = [
  { x: 60, y: 64, s: 1 },
  { x: 250, y: 40, s: 0.75 },
  { x: 340, y: 120, s: 0.9 },
  { x: 120, y: 150, s: 0.6 },
];

function drawScene(
  ctx: CanvasRenderingContext2D,
  g: Game,
  idle: Entity[],
  playing: boolean,
  t: number,
) {
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  ctx.fillStyle = C.sky;
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  if (g.shake > 0) {
    ctx.translate((Math.random() - 0.5) * g.shake, (Math.random() - 0.5) * g.shake);
  }
  // 虹は最終波の解放としてだけ出る
  if (playing && g.phase >= 3) {
    const bands = [C.pink, C.yellow, C.sky, C.bird];
    bands.forEach((color, i) => {
      ctx.beginPath();
      ctx.arc(W / 2, GROUND_Y + 30, 215 - i * 15, Math.PI, Math.PI * 2);
      ctx.lineWidth = 13;
      ctx.strokeStyle = color;
      ctx.stroke();
    });
  }
  // 雨足(波が進むほど濃く。背景の空気として薄く)
  if (playing && g.phase > 0) {
    ctx.strokeStyle = C.cream;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    const n = g.phase * 16;
    const slant = g.gustLeft > 0 ? g.gustDir * 14 : 3;
    for (let i = 0; i < n; i++) {
      const rx = ((i * 67 + ((t * 260) % 390)) % (W + 40)) - 20;
      const ry = (i * 97 + t * (420 + g.phase * 90)) % (GROUND_Y - 10);
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(rx + slant, ry + 16);
      ctx.stroke();
    }
  }
  // くも
  ctx.fillStyle = C.cream;
  for (const cloud of CLOUDS) {
    const cx = ((cloud.x + t * 9) % (W + 180)) - 90;
    ctx.beginPath();
    ctx.ellipse(cx, cloud.y, 38 * cloud.s, 17 * cloud.s, 0, 0, Math.PI * 2);
    ctx.ellipse(cx - 24 * cloud.s, cloud.y + 5, 24 * cloud.s, 13 * cloud.s, 0, 0, Math.PI * 2);
    ctx.ellipse(cx + 26 * cloud.s, cloud.y + 5, 26 * cloud.s, 14 * cloud.s, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // たぷたぷのきらめき
  if (playing && g.water >= HEAVY_AT) {
    for (let i = 0; i < 10; i++) {
      const sx = ((i * 83 + t * 40) % W) + 0;
      const sy = 40 + ((i * 61) % 300);
      drawStar(ctx, sx, sy, 7 + Math.sin(t * 6 + i) * 2, C.yellow);
    }
  }
  // じめん
  ctx.fillStyle = C.cream;
  ctx.fillRect(-12, GROUND_Y, W + 24, H - GROUND_Y + 12);
  ctx.fillStyle = C.ink;
  ctx.fillRect(-12, GROUND_Y, W + 24, 4);
  FLOWERS.forEach((fx, i) => {
    ctx.strokeStyle = C.bird;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(fx, GROUND_Y + 26);
    ctx.lineTo(fx, GROUND_Y + 14);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(fx, GROUND_Y + 10, 5, 0, Math.PI * 2);
    ctx.fillStyle = i % 2 === 0 ? C.pink : C.yellow;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = C.ink;
    ctx.stroke();
  });
  // 水たまり: 落とした雨・溢れた水が盤面に残る
  for (const puddle of g.puddles) {
    ctx.beginPath();
    ctx.ellipse(puddle.x, GROUND_Y + 16, puddle.r, puddle.r * 0.24, 0, 0, Math.PI * 2);
    ctx.fillStyle = C.sky;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = C.bird;
    ctx.stroke();
    const ripple = ((t * 0.7 + puddle.x * 0.01) % 1) * puddle.r * 0.7;
    ctx.beginPath();
    ctx.ellipse(puddle.x, GROUND_Y + 16, Math.max(2, ripple), Math.max(1, ripple * 0.24), 0, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = C.cream;
    ctx.stroke();
  }
  // おちてくるもの
  const ents = playing ? g.entities : idle;
  for (const e of ents) {
    if (e.kind === "hail") drawHail(ctx, e, t);
    else drawDrop(ctx, e);
  }
  // とり
  const birdX = playing ? g.birdX : W / 2 + Math.sin(t * 1.4) * 26;
  drawBird(ctx, birdX, t, playing ? g.birdVX : Math.cos(t * 1.4) * 120, playing ? g.water : 35 + Math.sin(t * 1.4) * 18, g.stunLeft > 0 && playing);
  // パーティクル
  for (const p of g.particles) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fillStyle = p.color;
    ctx.fill();
  }
  // ふきだし点数
  ctx.textAlign = "center";
  ctx.font = 'bold 20px "Hiragino Maru Gothic ProN", sans-serif';
  for (const f of g.floats) {
    ctx.lineWidth = 5;
    ctx.strokeStyle = C.cream;
    ctx.strokeText(f.text, f.x, f.y);
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, f.y);
  }
  ctx.restore();
}

// ---------- 小さい絵アイコン ----------
function DropIcon({ size = 2, gold = false }: { size?: number; gold?: boolean }) {
  const r = [0, 7, 11, 15][size] ?? 11;
  const h = r * 2.9;
  return (
    <svg width={r * 2 + 6} height={h + 4} viewBox={`0 0 ${r * 2 + 6} ${h + 4}`} aria-hidden="true">
      <path
        d={`M ${r + 3} 2 C ${r + 3 + r * 0.95} ${h * 0.45}, ${r * 2 + 3} ${h * 0.6}, ${r * 2 + 3} ${h * 0.72} A ${r} ${r} 0 1 1 3 ${h * 0.72} C 3 ${h * 0.6}, ${3 + r * 0.05} ${h * 0.45}, ${r + 3} 2 Z`}
        fill={gold ? C.yellow : C.bird}
        stroke={C.ink}
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
      <ellipse cx={r * 0.65 + 3} cy={h * 0.72} rx={r * 0.2} ry={r * 0.34} fill={C.cream} transform={`rotate(20 ${r * 0.65 + 3} ${h * 0.72})`} />
    </svg>
  );
}
function HailIcon() {
  const pts: string[] = [];
  for (let i = 0; i < 18; i++) {
    const rad = i % 2 === 0 ? 16 : 10;
    const ang = (Math.PI / 9) * i;
    pts.push(`${18 + Math.cos(ang) * rad},${18 + Math.sin(ang) * rad}`);
  }
  return (
    <svg width="36" height="36" viewBox="0 0 36 36" aria-hidden="true">
      <polygon points={pts.join(" ")} fill={C.cream} stroke={C.ink} strokeWidth="2.5" strokeLinejoin="round" />
      <circle cx="18" cy="18" r="5" fill={C.sky} stroke={C.ink} strokeWidth="2" />
    </svg>
  );
}

// ---------- 本体 ----------
interface Hud {
  score: number;
  timeLeft: number;
  combo: number;
  water: number;
  heavy: boolean;
}
interface Result {
  score: number;
  rank: Rank;
  caught: number;
  maxCombo: number;
  isNewBest: boolean;
}

export function App() {
  const queryClient = useQueryClient();
  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const best = bestQuery.data?.best ?? null;

  const [screen, setScreen] = useState<Screen>("title");
  const [hud, setHud] = useState<Hud>({
    score: 0,
    timeLeft: GAME_SECONDS,
    combo: 0,
    water: 0,
    heavy: false,
  });
  const [result, setResult] = useState<Result | null>(null);
  const [muted, setMuted] = useState(readMuted);
  const [testChecks, setTestChecks] = useState<{ label: string; ok: boolean }[] | null>(null);
  const [saveError, setSaveError] = useState("");

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Game>(newGame(1));
  const idleRef = useRef<Entity[]>([]);
  const screenRef = useRef<Screen>("title");
  screenRef.current = screen;
  // ドラッグ追従: 主指1本だけが鳥を動かす。置き直し・二本指でも跳ばないよう
  // 「指の位置→鳥の目標」の差分(offset)を保持する相対ドラッグにする
  const pointerTargetRef = useRef<number | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; type: string }>());
  const primaryPointerRef = useRef<number | null>(null);
  const dragOffsetRef = useRef(0);
  const finishedRef = useRef(false);
  const titleArrivedAtRef = useRef(0);
  const resultArrivedAtRef = useRef(0);
  const lastToggleAtRef = useRef<Record<string, number>>({});

  function clearPointers() {
    pointersRef.current.clear();
    primaryPointerRef.current = null;
    pointerTargetRef.current = null;
  }
  // 二度押しで同じ切替が往復しないよう、同一操作の連打だけを短く弾く
  function toggleGuard(key: string): boolean {
    const now = performance.now();
    if (now - (lastToggleAtRef.current[key] ?? 0) < 300) return false;
    lastToggleAtRef.current[key] = now;
    return true;
  }
  const keysRef = useRef<Set<string>>(new Set());
  const audioRef = useRef<AudioContext | null>(null);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  const saveScore = useMutation({
    mutationFn: (r: Result) =>
      api.saveScore({
        score: r.score,
        rank: r.rank,
        caught: r.caught,
        maxCombo: r.maxCombo,
      }),
    onMutate: () => setSaveError(""),
    onSuccess: (data) => {
      setSaveError("");
      setResult((prev) => (prev ? { ...prev, isNewBest: data.isNewBest } : prev));
      void queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: () => setSaveError("ベストの保存に失敗しました"),
  });
  const saveRef = useRef(saveScore.mutate);
  saveRef.current = saveScore.mutate;

  function beep(freq: number, dur = 0.12, delay = 0, type: OscillatorType = "sine") {
    if (mutedRef.current) return;
    const ac = audioRef.current;
    if (!ac) return;
    const t0 = ac.currentTime + delay;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.16, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(gain).connect(ac.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }
  const beepRef = useRef(beep);
  beepRef.current = beep;

  function startGame() {
    // タイトルへ戻った直後の二度押しがスタートに当たらないようにする
    if (screenRef.current === "title" && performance.now() - titleArrivedAtRef.current < 300) return;
    if (screenRef.current === "result" && performance.now() - resultArrivedAtRef.current < 300) return;
    if (!audioRef.current) {
      try {
        const AC =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        audioRef.current = AC ? new AC() : null;
      } catch {
        audioRef.current = null;
      }
    }
    void audioRef.current?.resume();
    gameRef.current = newGame((Math.random() * 1e9) | 0);
    finishedRef.current = false;
    clearPointers();
    setResult(null);
    setSaveError("");
    setTestChecks(null);
    setHud({ score: 0, timeLeft: GAME_SECONDS, combo: 0, water: 0, heavy: false });
    setScreen("playing");
    beep(660, 0.1);
    beep(880, 0.14, 0.09);
  }

  function finishGame(g: Game) {
    if (finishedRef.current) return;
    finishedRef.current = true;
    resultArrivedAtRef.current = performance.now();
    clearPointers();
    const r: Result = {
      score: g.score,
      rank: rankFor(g.score),
      caught: g.caught,
      maxCombo: g.maxCombo,
      isNewBest: false,
    };
    setResult(r);
    setScreen("result");
    saveRef.current(r);
    beepRef.current(784, 0.14);
    beepRef.current(988, 0.14, 0.13);
    beepRef.current(1319, 0.3, 0.26);
  }
  const finishRef = useRef(finishGame);
  finishRef.current = finishGame;

  function goTitle() {
    if (screenRef.current === "result" && performance.now() - resultArrivedAtRef.current < 300) return;
    clearPointers();
    titleArrivedAtRef.current = performance.now();
    setScreen("title");
  }
  function pauseGame() {
    clearPointers();
    setScreen("paused");
  }
  function resumeGame() {
    clearPointers();
    void audioRef.current?.resume();
    setScreen("playing");
  }

  // メインループ
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    if (idleRef.current.length === 0) {
      const rng = mulberry32(777);
      for (let i = 0; i < 9; i++) {
        idleRef.current.push({
          id: i,
          kind: i === 4 ? "gold" : "drop",
          size: i === 4 ? 3 : 1 + ((rng() * 2) | 0),
          x: 34 + rng() * (W - 68),
          y: rng() * H,
          vy: 55 + rng() * 45,
          rot: rng() * Math.PI,
          vr: (rng() - 0.5) * 1.6,
        });
      }
    }
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const t = now / 1000;
      const g = gameRef.current;
      const scr = screenRef.current;
      const playing = scr === "playing" || scr === "paused";

      if (scr === "playing") {
        stepGame(g, dt);
        if (g.elapsed >= GAME_SECONDS) {
          finishRef.current(g);
        }
      } else if (!playing) {
        for (const e of idleRef.current) {
          e.y += e.vy * dt;
          e.rot += e.vr * dt;
          if (e.y > GROUND_Y - 6) {
            e.y = -24;
            e.x = 34 + Math.random() * (W - 68);
          }
        }
        // 結果画面では紙ふぶき
        if (scr === "result" && Math.random() < 0.25) {
          g.particles.push({
            x: Math.random() * W,
            y: -6,
            vx: (Math.random() - 0.5) * 40,
            vy: 90 + Math.random() * 80,
            life: 2.4,
            color: [C.pink, C.yellow, C.bird, C.cream][(Math.random() * 4) | 0] ?? C.pink,
            r: 4 + Math.random() * 3,
          });
        }
        updateFx(g, dt);
      }
      drawScene(ctx, g, idleRef.current, playing, t);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function updateFx(g: Game, dt: number) {
    for (let i = g.particles.length - 1; i >= 0; i--) {
      const p = g.particles[i];
      if (!p) continue;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 260 * dt;
      p.life -= dt;
      if (p.life <= 0 || p.y > H + 10) g.particles.splice(i, 1);
    }
    for (let i = g.floats.length - 1; i >= 0; i--) {
      const f = g.floats[i];
      if (!f) continue;
      f.y -= 52 * dt;
      f.life -= dt;
      if (f.life <= 0) g.floats.splice(i, 1);
    }
    if (g.shake > 0) g.shake = Math.max(0, g.shake - dt * 26);
  }

  function burst(g: Game, x: number, y: number, colors: string[], n = 12) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 60 + Math.random() * 150;
      g.particles.push({
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 70,
        life: 0.55 + Math.random() * 0.3,
        color: colors[(Math.random() * colors.length) | 0] ?? C.pink,
        r: 3 + Math.random() * 3.5,
      });
    }
  }

  function addPuddle(g: Game, x: number, r: number) {
    const near = g.puddles.find((pd) => Math.abs(pd.x - x) < 34);
    if (near) {
      near.r = Math.min(54, near.r + r * 0.5);
      near.life = 14;
    } else if (g.puddles.length < 14) {
      g.puddles.push({ x, r, life: 14 });
    }
  }

  function stepGame(g: Game, dt: number) {
    g.elapsed += dt;
    if (g.stunLeft > 0) g.stunLeft -= dt;
    if (g.gustLeft > 0) g.gustLeft -= dt;

    // 波の切り替わり
    const ph = phaseFor(g.elapsed);
    if (ph.index > g.phase) {
      g.phase = ph.index;
      if (ph.label) {
        g.floats.push({ x: W / 2, y: 140, text: ph.label, color: C.bird, life: 1.2 });
        beepRef.current(ph.index === 3 ? 1175 : 523, 0.16);
        if (ph.index === 3) beepRef.current(1568, 0.24, 0.12);
      }
    }
    // 風(驚きの波): 雨が横に流れる
    if (g.gustIdx < GUST_AT.length && g.elapsed >= (GUST_AT[g.gustIdx] ?? 999)) {
      g.gustIdx++;
      g.gustLeft = 3;
      g.gustDir = g.rng() < 0.5 ? -1 : 1;
      g.floats.push({ x: W / 2, y: 190, text: "かぜ！", color: C.pink, life: 1 });
      for (let i = 0; i < 14; i++) {
        g.particles.push({
          x: g.gustDir > 0 ? -6 : W + 6,
          y: 60 + Math.random() * 300,
          vx: g.gustDir * (160 + Math.random() * 120),
          vy: (Math.random() - 0.5) * 40,
          life: 1.6,
          color: i % 2 === 0 ? C.pink : C.cream,
          r: 3.5 + Math.random() * 2.5,
        });
      }
      beepRef.current(392, 0.2, 0, "triangle");
    }

    // のこり5秒カウント
    const remain = Math.ceil(GAME_SECONDS - g.elapsed);
    if (remain <= 5 && remain >= 1 && remain !== g.lastCount) {
      g.lastCount = remain;
      beepRef.current(880, 0.1);
    }

    // とりの移動: 軽いときは指に1対1、重いほど最高速度と反応が鈍る
    const prevX = g.birdX;
    const prevVX = g.birdVX;
    let desired = 0;
    if (g.stunLeft > 0) {
      // 気絶中に指を動かしても、復帰した瞬間に鳥が跳ばないよう差分を合わせ続ける
      const pid = primaryPointerRef.current;
      const ptr = pid !== null ? pointersRef.current.get(pid) : undefined;
      if (ptr) {
        dragOffsetRef.current = g.birdX - ptr.x;
        pointerTargetRef.current = g.birdX;
      }
    } else {
      const keys = keysRef.current;
      let dir = 0;
      if (keys.has("ArrowLeft") || keys.has("a")) dir -= 1;
      if (keys.has("ArrowRight") || keys.has("d")) dir += 1;
      const cap = maxSpeedFor(g.water);
      if (dir !== 0) {
        desired = dir * cap * 0.75;
        pointerTargetRef.current = null;
      } else if (pointerTargetRef.current !== null) {
        desired = Math.max(-cap, Math.min(cap, (pointerTargetRef.current - g.birdX) * 18));
      }
    }
    const tau = 0.03 + 0.15 * (g.water / WATER_MAX);
    g.birdVX += (desired - g.birdVX) * (1 - Math.exp(-dt / tau));
    g.birdX = Math.max(46, Math.min(W - 46, g.birdX + g.birdVX * dt));
    if (g.birdX === 46 || g.birdX === W - 46) g.birdVX = 0;

    // 排水と、速く動くとこぼれる水(同じドラッグで水を捨てる判断)
    const slosh = Math.max(0, Math.abs(g.birdVX) - 260) * 0.012;
    if (g.water > 4 && slosh > 2 && Math.random() < 0.5) {
      g.particles.push({
        x: g.birdX - Math.sign(g.birdVX) * 50,
        y: BASKET_Y + 6,
        vx: -g.birdVX * 0.35,
        vy: 30,
        life: 0.55,
        color: C.bird,
        r: 3.5,
      });
    }
    // 方向転換の勢いでばしゃっとこぼれる
    if (
      g.water > 8 &&
      Math.sign(g.birdVX) !== Math.sign(prevVX) &&
      Math.abs(prevVX) > 420
    ) {
      g.water = Math.max(0, g.water - 3);
      burst(g, g.birdX, BASKET_Y + 8, [C.bird, C.sky], 8);
      beepRef.current(300, 0.1, 0, "triangle");
    }
    g.water = Math.max(0, g.water - (2.6 + slosh) * dt);

    // スポーン
    g.spawnIn -= dt;
    if (g.spawnIn <= 0 && g.elapsed < GAME_SECONDS - 0.4) {
      g.spawnIn = ph.spawn * (0.85 + g.rng() * 0.3);
      const roll = g.rng();
      let kind: Kind = "drop";
      let size = 1;
      if (roll < ph.hail) {
        kind = "hail";
        size = 2;
      } else if (roll < ph.hail + ph.gold) {
        kind = "gold";
        size = 3;
      } else {
        const r = g.rng();
        size = r < ph.sizes[0] ? 1 : r < ph.sizes[0] + ph.sizes[1] ? 2 : 3;
      }
      g.entities.push({
        id: g.nextId++,
        kind,
        size,
        x: 32 + g.rng() * (W - 64),
        y: -26,
        vy: ph.vy + g.rng() * 60 + size * 22,
        rot: (g.rng() - 0.5) * 0.8,
        vr: (g.rng() - 0.5) * 2.4,
      });
    }

    // 落下と判定
    for (let i = g.entities.length - 1; i >= 0; i--) {
      const e = g.entities[i];
      if (!e) continue;
      e.y += e.vy * dt;
      e.rot += e.vr * dt;
      if (g.gustLeft > 0) {
        e.x = Math.max(16, Math.min(W - 16, e.x + g.gustDir * 90 * dt));
      }
      // 高速移動で傘が雨を飛び越えて取りこぼさないよう、移動区間で判定する
      const sweptX = Math.max(Math.min(prevX, g.birdX), Math.min(Math.max(prevX, g.birdX), e.x));
      if (isCatch(e.x, e.y, sweptX)) {
        g.entities.splice(i, 1);
        if (e.kind === "hail") {
          g.score = hailPenalty(g.score);
          g.combo = 0;
          g.water = Math.max(0, g.water - 20);
          g.stunLeft = 0.9;
          g.shake = 13;
          g.floats.push({ x: g.birdX, y: BASKET_Y - 34, text: "-300", color: C.pink, life: 0.9 });
          burst(g, e.x, e.y, [C.cream, C.sky, C.pink], 20);
          beepRef.current(150, 0.3, 0, "sawtooth");
          beepRef.current(90, 0.35, 0.05, "square");
        } else {
          const heavy = g.water >= HEAVY_AT;
          const pts = pointsFor(e.kind, e.size, heavy);
          g.score += pts;
          g.combo++;
          g.maxCombo = Math.max(g.maxCombo, g.combo);
          g.caught++;
          g.floats.push({
            x: e.x,
            y: BASKET_Y - 30,
            text: `+${pts}`,
            color: e.kind === "gold" ? C.pink : C.bird,
            life: 0.8,
          });
          burst(
            g,
            e.x,
            e.y,
            e.kind === "gold" ? [C.yellow, C.cream] : [C.bird, C.sky, C.cream],
            6 + e.size * 4,
          );
          if (e.kind === "gold") {
            beepRef.current(988, 0.12);
            beepRef.current(1319, 0.18, 0.08);
          } else {
            // 大きいほど低い音で重さが伝わる
            const base = e.size === 3 ? 440 : e.size === 2 ? 660 : 880;
            beepRef.current(base + Math.min(g.combo, 16) * 14, 0.1, 0, "triangle");
          }
          const wasHeavy = heavy;
          const added = addWater(g.water, e.size);
          g.water = added.water;
          g.maxWater = Math.max(g.maxWater, g.water);
          if (!wasHeavy && g.water >= HEAVY_AT) {
            g.floats.push({ x: W / 2, y: 150, text: "たぷたぷ ×2！", color: C.pink, life: 1.1 });
            beepRef.current(784, 0.11);
            beepRef.current(1175, 0.16, 0.1);
          }
          if (added.overflow) {
            g.combo = 0;
            g.stunLeft = 0.9;
            g.shake = 11;
            g.floats.push({ x: g.birdX, y: BASKET_Y - 40, text: "あふれた！", color: C.pink, life: 1.1 });
            burst(g, g.birdX, BASKET_Y + 10, [C.bird, C.sky, C.cream], 30);
            addPuddle(g, g.birdX, 48);
            beepRef.current(220, 0.35, 0, "triangle");
            beepRef.current(165, 0.4, 0.1, "triangle");
          }
        }
      } else if (e.y >= GROUND_Y - 4) {
        g.entities.splice(i, 1);
        if (e.kind !== "hail") {
          g.combo = 0;
          addPuddle(g, e.x, 12 + e.size * 9);
          burst(g, e.x, GROUND_Y - 2, [C.bird, C.sky], 4 + e.size * 2);
        }
      }
    }
    // 水たまりはゆっくり乾く
    for (let i = g.puddles.length - 1; i >= 0; i--) {
      const pd = g.puddles[i];
      if (!pd) continue;
      pd.life -= dt;
      pd.r -= dt * 0.55;
      if (pd.life <= 0 || pd.r < 7) g.puddles.splice(i, 1);
    }
    updateFx(g, dt);

    // HUD同期(10fps)
    g.hudIn -= dt;
    if (g.hudIn <= 0) {
      g.hudIn = 0.1;
      setHud({
        score: g.score,
        timeLeft: Math.max(0, GAME_SECONDS - g.elapsed),
        combo: g.combo,
        water: g.water,
        heavy: g.water >= HEAVY_AT,
      });
    }
  }

  // キーボード
  useEffect(() => {
    const down = (ev: KeyboardEvent) => {
      // ボタンにフォーカスがあるときはボタンの標準動作に任せる(二重発火防止)
      const onButton =
        ev.target instanceof HTMLElement && ev.target.closest("button") !== null;
      if (
        ["ArrowLeft", "ArrowRight"].includes(ev.key) ||
        (ev.key === " " && !onButton)
      ) {
        ev.preventDefault();
      }
      keysRef.current.add(ev.key.length === 1 ? ev.key.toLowerCase() : ev.key);
      if (ev.repeat) return;
      if ((ev.key === " " || ev.key === "Enter") && !onButton) {
        const scr = screenRef.current;
        if (scr === "title" || scr === "result") startGameRef.current();
      }
      if (ev.key.toLowerCase() === "p" || ev.key === "Escape") {
        const scr = screenRef.current;
        if (scr === "playing") pauseRef.current();
        else if (scr === "paused") resumeRef.current();
      }
    };
    const up = (ev: KeyboardEvent) => {
      keysRef.current.delete(ev.key.length === 1 ? ev.key.toLowerCase() : ev.key);
    };
    // 画面を離れたらキー押しっぱなしを解除し、プレイ中なら自動で止める
    const leave = () => {
      keysRef.current.clear();
      clearPointersRef.current();
      if (screenRef.current === "playing") setScreen("paused");
      void audioRef.current?.suspend();
    };
    const onVisibility = () => {
      if (document.hidden) leave();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", leave);
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", leave);
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  const startGameRef = useRef(startGame);
  startGameRef.current = startGame;
  const pauseRef = useRef(pauseGame);
  pauseRef.current = pauseGame;
  const resumeRef = useRef(resumeGame);
  resumeRef.current = resumeGame;
  const clearPointersRef = useRef(clearPointers);
  clearPointersRef.current = clearPointers;

  function pointerToStage(ev: React.PointerEvent<HTMLDivElement>) {
    const rect = ev.currentTarget.getBoundingClientRect();
    // 低い画面では canvas が object-contain で中央に縮む。その実表示範囲で換算する
    const scale = Math.min(rect.width / W, rect.height / H);
    const offsetX = (rect.width - W * scale) / 2;
    const x = (ev.clientX - rect.left - offsetX) / scale;
    return Math.max(46, Math.min(W - 46, x));
  }

  function onStagePointerDown(ev: React.PointerEvent<HTMLDivElement>) {
    if (screen !== "playing") return;
    try {
      ev.currentTarget.setPointerCapture(ev.pointerId);
    } catch {
      // キャプチャできなくても通常の追従は続く
    }
    const x = pointerToStage(ev);
    pointersRef.current.set(ev.pointerId, { x, type: ev.pointerType });
    if (primaryPointerRef.current === null) {
      primaryPointerRef.current = ev.pointerId;
      // マウスはホバーで既に鳥が来ているので絶対位置、指は置いた場所から
      // 相対移動にして、指で鳥・傘を隠さず、置き直しても跳ばない
      dragOffsetRef.current = ev.pointerType === "mouse" ? 0 : gameRef.current.birdX - x;
      pointerTargetRef.current =
        ev.pointerType === "mouse" ? x : gameRef.current.birdX;
    }
    // 二本目は記録だけ。主指が離れたら引き継ぐ
  }

  function onStagePointerMove(ev: React.PointerEvent<HTMLDivElement>) {
    if (screen !== "playing") return;
    const x = pointerToStage(ev);
    if (ev.pointerType === "mouse" && ev.buttons === 0) {
      if (primaryPointerRef.current === null) pointerTargetRef.current = x;
      return;
    }
    const ptr = pointersRef.current.get(ev.pointerId);
    if (!ptr) return; // 開始・再開のタップをそのまま滑らせても動かさない
    ptr.x = x;
    if (ev.pointerId === primaryPointerRef.current) {
      pointerTargetRef.current = Math.max(
        46,
        Math.min(W - 46, x + dragOffsetRef.current),
      );
    }
  }

  function onStagePointerEnd(ev: React.PointerEvent<HTMLDivElement>) {
    pointersRef.current.delete(ev.pointerId);
    if (ev.pointerId !== primaryPointerRef.current) return;
    const next = pointersRef.current.entries().next().value as
      | [number, { x: number; type: string }]
      | undefined;
    if (next) {
      primaryPointerRef.current = next[0];
      dragOffsetRef.current = gameRef.current.birdX - next[1].x;
      pointerTargetRef.current = gameRef.current.birdX;
    } else {
      primaryPointerRef.current = null;
      pointerTargetRef.current = null;
    }
  }

  const timeCeil = Math.ceil(hud.timeLeft);
  const nextRank = result ? RANK_NEXT[result.rank] : null;

  return (
    <div
      className="flex h-dvh select-none items-center justify-center overflow-hidden bg-[var(--yellow)] px-1 py-2 pb-safe"
      style={{ WebkitTouchCallout: "none" }}
      onContextMenu={(ev) => ev.preventDefault()}
    >
      <div
        data-testid="stage"
        className="relative flex flex-col overflow-hidden border-4 border-[var(--ink)] bg-[var(--sky)]"
        style={{
          borderRadius: 18,
          // 低い画面・下部バーでも全体が収まるよう、高さは親の残りで頭打ちにする
          width: "min(390px, calc(100vw - 8px))",
          height:
            "min(100%, calc((min(390px, calc(100vw - 8px)) - 8px) * 1.3846 + 72px))",
        }}
      >
        {/* HUD */}
        <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-b-4 border-[var(--ink)] bg-[var(--cream)] px-3">
          {screen === "title" || screen === "result" ? (
            <>
              <div className="leading-none">
                <div className="text-[13px] font-bold">ベスト</div>
                <div className="text-[20px] font-bold" data-testid="best-score">
                  {best ? `${best.score}点 ${best.rank}` : "まだなし"}
                </div>
              </div>
              <div className="text-[16px] font-bold">60びょう</div>
              <button
                type="button"
                aria-label={muted ? "おとを出す" : "おとを消す"}
                className="min-h-11 border-[3px] border-[var(--ink)] bg-[var(--sky)] px-3 py-1 text-[13px] font-bold"
                style={{ borderRadius: 18 }}
                onClick={() => {
                  if (!toggleGuard("mute")) return;
                  const next = !muted;
                  setMuted(next);
                  writeMuted(next);
                }}
              >
                おと {muted ? "OFF" : "ON"}
              </button>
            </>
          ) : (
            <>
              <div className="leading-none">
                <div className="text-[13px] font-bold">スコア</div>
                <div className="text-[28px] font-bold leading-none" data-testid="score">
                  {hud.score}
                </div>
              </div>
              <div className="flex flex-col items-center gap-1">
                <div
                  className="h-4 w-24 overflow-hidden border-[3px] border-[var(--ink)] bg-[var(--cream)]"
                  style={{ borderRadius: 18 }}
                  role="progressbar"
                  aria-label="のこり時間"
                  aria-valuenow={timeCeil}
                  aria-valuemin={0}
                  aria-valuemax={GAME_SECONDS}
                >
                  <div
                    className="h-full bg-[var(--pink)]"
                    style={{ width: `${(hud.timeLeft / GAME_SECONDS) * 100}%` }}
                  />
                </div>
                <div
                  className="relative h-3.5 w-24 overflow-hidden border-[3px] border-[var(--ink)] bg-[var(--cream)]"
                  style={{ borderRadius: 18 }}
                  role="progressbar"
                  aria-label="傘の水量"
                  aria-valuenow={Math.round(hud.water)}
                  aria-valuemin={0}
                  aria-valuemax={WATER_MAX}
                  data-testid="water"
                >
                  <div
                    className="h-full"
                    style={{
                      width: `${hud.water}%`,
                      background: hud.heavy ? C.bird : C.sky,
                    }}
                  />
                  <div
                    className="absolute top-0 h-full w-[3px] bg-[var(--pink)]"
                    style={{ left: `${HEAVY_AT}%` }}
                  />
                </div>
                <div className="text-[13px] font-bold leading-none">
                  {timeCeil}びょう・みず{Math.round(hud.water)}%
                </div>
              </div>
              <div className="text-center leading-none">
                <div className="text-[13px] font-bold">コンボ</div>
                <div
                  className="text-[20px] font-bold leading-none"
                  style={{ color: hud.combo >= 2 ? C.pink : C.ink }}
                  data-testid="combo"
                >
                  {hud.combo >= 2 ? hud.combo : "—"}
                </div>
              </div>
              <button
                type="button"
                aria-label={screen === "paused" ? "さいかい" : "一時停止"}
                className="min-h-11 min-w-11 whitespace-nowrap border-[3px] border-[var(--ink)] bg-[var(--sky)] px-2 py-1 text-[13px] font-bold"
                style={{ borderRadius: 18 }}
                onClick={() => {
                  if (!toggleGuard("pause")) return;
                  if (screen === "paused") resumeGame();
                  else pauseGame();
                }}
              >
                {screen === "paused" ? "▶" : "とめる"}
              </button>
            </>
          )}
        </div>

        {/* ステージ */}
        <div
          className="relative min-h-0 flex-1 touch-none select-none"
          style={{ WebkitTouchCallout: "none" }}
          onPointerDown={onStagePointerDown}
          onPointerMove={onStagePointerMove}
          onPointerUp={onStagePointerEnd}
          onPointerCancel={onStagePointerEnd}
          onLostPointerCapture={onStagePointerEnd}
        >
          <canvas
            ref={canvasRef}
            width={W * 2}
            height={H * 2}
            className="absolute inset-0 block h-full w-full object-contain"
            aria-label="あめキャッチのゲーム画面。青い鳥が逆さ傘で雨を受け止め、水が溜まると重くなります"
          />

          {/* たぷたぷ表示 */}
          {screen === "playing" && hud.heavy && (
            <div className="pointer-events-none absolute left-0 right-0 top-3 flex justify-center">
              <div
                className="fever-blink border-4 border-[var(--ink)] bg-[var(--yellow)] px-4 py-1 text-[20px] font-bold"
                style={{ borderRadius: 18 }}
                data-testid="heavy"
              >
                たぷたぷ！ 点数2倍
              </div>
            </div>
          )}
          {/* カウントダウン */}
          {screen === "playing" && timeCeil <= 5 && timeCeil >= 1 && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span
                key={timeCeil}
                className="count-pulse text-[40px] font-bold"
                style={{ color: C.pink, textShadow: `3px 3px 0 ${C.cream}` }}
              >
                {timeCeil}
              </span>
            </div>
          )}

          {/* タイトル */}
          {screen === "title" && (
            <div className="absolute inset-0 flex overflow-y-auto">
              <div className="m-auto flex flex-col items-center px-4 py-4">
              <h1
                className="pop-in text-center text-[40px] font-bold leading-tight"
                style={{ color: C.pink, textShadow: `3px 3px 0 ${C.ink}` }}
              >
                あめキャッチ
              </h1>
              <div
                className="mt-4 flex items-stretch gap-2 border-4 border-[var(--ink)] bg-[var(--cream)] px-3 py-2"
                style={{ borderRadius: 18 }}
              >
                <div className="flex flex-col items-center justify-end">
                  <DropIcon size={1} />
                  <span className="text-[16px] font-bold">+50</span>
                </div>
                <div className="flex flex-col items-center justify-end">
                  <DropIcon size={2} />
                  <span className="text-[16px] font-bold">+150</span>
                </div>
                <div className="flex flex-col items-center justify-end">
                  <DropIcon size={3} />
                  <span className="text-[16px] font-bold">+400</span>
                </div>
                <div className="flex flex-col items-center justify-end">
                  <DropIcon size={3} gold />
                  <span className="text-[16px] font-bold">+800</span>
                </div>
                <div className="flex flex-col items-center justify-end">
                  <HailIcon />
                  <span className="text-[16px] font-bold" style={{ color: C.pink }}>
                    よけて！
                  </span>
                </div>
              </div>
              <p
                className="mt-3 border-[3px] border-[var(--ink)] bg-[var(--cream)] px-3 py-1 text-center text-[16px] font-bold"
                style={{ borderRadius: 18 }}
              >
                大きいほど高得点。でも傘が重くなる！
              </p>
              <button
                type="button"
                onClick={startGame}
                className="mt-5 border-4 border-[var(--ink)] bg-[var(--pink)] px-12 py-3 text-[28px] font-bold text-[var(--cream)] shadow-[0_5px_0_var(--ink)]"
                style={{ borderRadius: 18 }}
              >
                スタート
              </button>
              <button
                type="button"
                onClick={() => setTestChecks(runSelfTest())}
                className="mt-4 min-h-11 border-[3px] border-[var(--ink)] bg-[var(--cream)] px-4 py-1 text-[13px] font-bold"
                style={{ borderRadius: 18 }}
              >
                じぶんテスト
              </button>
              {testChecks && (
                <div
                  className="pop-in absolute inset-x-4 bottom-3 z-10 max-h-[calc(100%-24px)] overflow-y-auto border-4 border-[var(--ink)] bg-[var(--cream)] px-4 py-3"
                  style={{ borderRadius: 18 }}
                  data-testid="self-test"
                >
                  <div className="text-[16px] font-bold">
                    {testChecks.every((c) => c.ok) ? "ぜんぶOK！" : "なおすところあり"}
                  </div>
                  <ul className="mt-1">
                    {testChecks.map((c) => (
                      <li key={c.label} className="text-[13px] font-bold">
                        {c.ok ? "✓" : "✗"} {c.label}
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    onClick={() => setTestChecks(null)}
                    className="mt-2 min-h-11 border-[3px] border-[var(--ink)] bg-[var(--sky)] px-4 py-1 text-[13px] font-bold"
                    style={{ borderRadius: 18 }}
                  >
                    とじる
                  </button>
                </div>
              )}
              </div>
            </div>
          )}

          {/* 一時停止 */}
          {screen === "paused" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-[var(--sky)]/70">
              <div className="text-[28px] font-bold">おやすみ中</div>
              <button
                type="button"
                onClick={resumeGame}
                className="border-4 border-[var(--ink)] bg-[var(--pink)] px-10 py-2 text-[20px] font-bold text-[var(--cream)] shadow-[0_5px_0_var(--ink)]"
                style={{ borderRadius: 18 }}
              >
                つづける
              </button>
              <button
                type="button"
                onClick={goTitle}
                className="min-h-11 border-[3px] border-[var(--ink)] bg-[var(--cream)] px-6 py-1 text-[16px] font-bold"
                style={{ borderRadius: 18 }}
              >
                タイトルへ
              </button>
            </div>
          )}

          {/* 結果 */}
          {screen === "result" && result && (
            <div className="absolute inset-0 flex overflow-y-auto px-5 py-3">
              <div
                className="pop-in m-auto flex w-full max-w-[320px] flex-col items-center border-4 border-[var(--ink)] bg-[var(--cream)] px-5 py-4 shadow-[0_6px_0_var(--ink)]"
                style={{ borderRadius: 18 }}
                data-testid="result"
              >
                {result.isNewBest && (
                  <div
                    className="mb-2 border-[3px] border-[var(--ink)] bg-[var(--yellow)] px-3 py-0.5 text-[16px] font-bold"
                    style={{ borderRadius: 18 }}
                  >
                    ベスト更新！
                  </div>
                )}
                <div className="flex items-center gap-4">
                  <div
                    className="flex h-24 w-24 items-center justify-center rounded-full border-4 border-[var(--ink)] text-[40px] font-bold"
                    style={{
                      background: result.rank === "S" ? C.yellow : C.sky,
                      color: C.ink,
                    }}
                    data-testid="rank"
                  >
                    {result.rank}
                  </div>
                  <div className="leading-tight">
                    <div className="text-[20px] font-bold">{RANK_WORD[result.rank]}</div>
                    <div className="text-[28px] font-bold" data-testid="final-score">
                      {result.score}点
                    </div>
                    {nextRank && (
                      <div className="text-[13px] font-bold">
                        あと{nextRank.at - result.score}点で{nextRank.next}ランク
                      </div>
                    )}
                  </div>
                </div>
                <div className="mt-3 flex w-full justify-around text-center">
                  <div>
                    <div className="text-[13px] font-bold">あめ</div>
                    <div className="text-[20px] font-bold">{result.caught}こ</div>
                  </div>
                  <div>
                    <div className="text-[13px] font-bold">さいだいコンボ</div>
                    <div className="text-[20px] font-bold">{result.maxCombo}</div>
                  </div>
                  <div>
                    <div className="text-[13px] font-bold">ベスト</div>
                    <div className="text-[20px] font-bold">
                      {best ? `${best.score}点` : `${result.score}点`}
                    </div>
                  </div>
                </div>
                {saveError ? (
                  <div className="mt-2 flex items-center gap-2">
                    <span className="text-[13px] font-bold" style={{ color: C.pink }}>
                      {saveError}
                    </span>
                    <button
                      type="button"
                      disabled={saveScore.isPending}
                      onClick={() => saveScore.mutate(result)}
                      className="min-h-11 border-[3px] border-[var(--ink)] bg-[var(--sky)] px-4 py-1 text-[13px] font-bold disabled:opacity-60"
                      style={{ borderRadius: 18 }}
                    >
                      {saveScore.isPending ? "保存中…" : "再試行"}
                    </button>
                  </div>
                ) : saveScore.isPending ? (
                  <div className="mt-2 text-[13px] font-bold">保存中…</div>
                ) : null}
                <button
                  type="button"
                  onClick={startGame}
                  className="mt-4 w-full border-4 border-[var(--ink)] bg-[var(--pink)] py-2 text-[20px] font-bold text-[var(--cream)] shadow-[0_5px_0_var(--ink)]"
                  style={{ borderRadius: 18 }}
                >
                  もういちど
                </button>
                <button
                  type="button"
                  onClick={goTitle}
                  className="mt-3 min-h-11 border-[3px] border-[var(--ink)] bg-[var(--cream)] px-6 py-1 text-[16px] font-bold"
                  style={{ borderRadius: 18 }}
                >
                  タイトルへ
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
