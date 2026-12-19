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
  // あし
  ctx.strokeStyle = C.ink;
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  for (const dir of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(dir * 14, 30);
    ctx.lineTo(dir * 14, 48 - bob);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(dir * 14 - 7, 50 - bob);
    ctx.lineTo(dir * 14 + 7, 50 - bob);
    ctx.strokeStyle = C.yellow;
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 4;
  }
  // しっぽ
  ctx.beginPath();
  ctx.moveTo(-32, 6);
  ctx.lineTo(-54, -6);
  ctx.lineTo(-50, 14);
  ctx.lineTo(-56, 22);
  ctx.lineTo(-32, 22);
  ctx.closePath();
  ctx.fillStyle = C.bird;
  ctx.fill();
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = C.ink;
  ctx.lineJoin = "round";
  ctx.stroke();
  // からだ
  ctx.beginPath();
  ctx.ellipse(0, 0, 37, 35, 0, 0, Math.PI * 2);
  ctx.fillStyle = C.bird;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.stroke();
  // おなか
  ctx.beginPath();
  ctx.ellipse(4, 14, 21, 17, 0, 0, Math.PI * 2);
  ctx.fillStyle = C.cream;
  ctx.fill();
  // つばさ(傘をささえる)
  for (const dir of [-1, 1]) {
    ctx.save();
    ctx.translate(dir * 34, -26);
    ctx.rotate(dir * (stunned ? 0.9 : 0.45 + (water / WATER_MAX) * 0.35));
    ctx.beginPath();
    ctx.ellipse(0, 0, 11, 27, 0, 0, Math.PI * 2);
    ctx.fillStyle = C.sky;
    ctx.fill();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = C.ink;
    ctx.stroke();
    ctx.restore();
  }
  // ほっぺ
  for (const dir of [-1, 1]) {
    ctx.beginPath();
    ctx.arc(dir * 25, 5, 7, 0, Math.PI * 2);
    ctx.fillStyle = C.pink;
    ctx.fill();
  }
  // め
  if (stunned) {
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 3.5;
    for (const dir of [-1, 1]) {
      const ex = dir * 13;
      ctx.beginPath();
      ctx.moveTo(ex - 5, -13);
      ctx.lineTo(ex + 5, -3);
      ctx.moveTo(ex + 5, -13);
      ctx.lineTo(ex - 5, -3);
      ctx.stroke();
    }
    for (let i = 0; i < 3; i++) {
      const ang = t * 6 + (i * Math.PI * 2) / 3;
      drawStar(ctx, Math.cos(ang) * 34, -44 + Math.sin(ang) * 8, 7, C.yellow);
    }
  } else {
    for (const dir of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(dir * 13, -8, 5, 0, Math.PI * 2);
      ctx.fillStyle = C.ink;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(dir * 13 + 1.8, -10, 1.8, 0, Math.PI * 2);
      ctx.fillStyle = C.cream;
      ctx.fill();
    }
  }
  // くちばし
  ctx.beginPath();
  ctx.moveTo(-9, -1);
  ctx.lineTo(9, -1);
  ctx.lineTo(0, 10);
  ctx.closePath();
  ctx.fillStyle = C.yellow;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = C.ink;
  ctx.stroke();
  // あたまの羽
  ctx.strokeStyle = C.bird;
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  for (const a of [-0.5, 0, 0.5]) {
    ctx.beginPath();
    ctx.moveTo(Math.sin(a) * 10, -32);
    ctx.lineTo(Math.sin(a) * 22, -46);
    ctx.stroke();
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
