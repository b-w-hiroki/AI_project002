import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen, SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";

// あおまる商店街 共通型紙: 6色だけ（紙 / 墨 / 朱赤 / 鳥青 / くちばし / 木茶）
const CREAM = "#FFFAF0";
const INK = "#2B2118";
const RED = "#B93A2A"; // 彩度を落とした朱。紙地で5.4:1
const BLUE = "#3F9FD8";
const YELLOW = "#F6B73C";
const BROWN = "#8A5A33";
// 影・光は6色の同色alphaだけ（グラデーション禁止）
function alpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
const FONT = '"M PLUS Rounded 1c","Hiragino Maru Gothic ProN","Hiragino Sans",sans-serif';

const W = 390;
const H = 600;
const GAME_MS = 60_000;
// 制限性: 弾は有限、撃つたび玉込め。連射はできない。
const BUFFER_MS = 260; // 玉込め完了直前のタップだけ予約できる（手触りの救済）
const INITIAL_AMMO = 15; // フック: 弾15発
const MAX_AMMO = 36;
const SWITCH_MS = 450; // 銃の持ち替えにも時間がかかる
const RECOVER_MS = 2200; // 撃ち続けないと的が回復しはじめる
const REGEN_MS = 750;
const SPECIAL_MAX = 100;
const SPECIAL_START = 50;
const SPECIAL_DMG = 3;
const BUY_AMMO = 5;
const BUY_COST = 150;
// 買うほど値上がりする＝残弾と買い足しの賭け。序盤に買い占めるほど損になる
export function buyCostFor(buyCount: number): number {
  return Math.min(350, BUY_COST + buyCount * 50);
}
// 落ちた景品が棚に残る時間。店主が片付けるまで次を遮る
const PILE_MS = 14_000;
const PILE_MAX_PER_ROW = 3;
const CHAIN_BONUS = 50;
const EMERGENCY_AMMO = 3;
const CORK_MS = 170;
const FEVER_MS = 8_000;
const FEVER_HITS = 5;

type PrizeKind = "bear" | "cake" | "duck" | "candy" | "wand" | "gold" | "goldbear";
const PRIZES: Record<PrizeKind, { w: number; h: number; pts: number }> = {
  bear: { w: 68, h: 74, pts: 150 },
  cake: { w: 60, h: 58, pts: 160 },
  duck: { w: 58, h: 54, pts: 100 },
  candy: { w: 54, h: 54, pts: 130 },
  wand: { w: 46, h: 68, pts: 160 },
  gold: { w: 50, h: 50, pts: 300 },
  goldbear: { w: 78, h: 84, pts: 600 },
};
export const PRIZE_NAME: Record<PrizeKind, string> = {
  bear: "クマ", cake: "ケーキ", duck: "アヒル", candy: "あめ",
  wand: "ステッキ", gold: "金の星", goldbear: "金のクマ",
};
export const PRIZE_EMOJI: Record<PrizeKind, string> = {
  bear: "🧸", cake: "🍰", duck: "🦆", candy: "🍬",
  wand: "🪄", gold: "⭐", goldbear: "👑",
};
export const ZUKAN_KINDS: PrizeKind[] = ["bear", "cake", "duck", "candy", "wand", "gold", "goldbear"];
export type Zukan = Partial<Record<PrizeKind, number>>;
export function mergeZukan(prev: Zukan, kinds: PrizeKind[]): { zukan: Zukan; fresh: PrizeKind[] } {
  const zukan: Zukan = { ...prev };
  const fresh: PrizeKind[] = [];
  for (const k of kinds) {
    if (!zukan[k]) fresh.push(k);
    zukan[k] = (zukan[k] ?? 0) + 1;
  }
  return { zukan, fresh: [...new Set(fresh)] };
}
export function nextRankInfo(score: number): { next: string; need: number } | null {
  const table: [number, string][] = [[2600, "S"], [1900, "A"], [1300, "B"], [700, "C"]];
  for (const [need, rank] of [...table].reverse()) if (score < need) return { next: rank, need: need - score };
  return null;
}
export function titleForRun(r: { score: number; downs: number; hits: number; shots: number; kinds: PrizeKind[]; bought: number }): string {
  if (r.kinds.includes("goldbear")) return "金のクマを落とした者";
  if (r.kinds.includes("gold") && r.downs >= 10) return "金の星ハンター";
  if (r.shots > 0 && r.hits / r.shots >= 0.7 && r.downs >= 10) return "屋台の名手";
  if (r.bought === 0 && r.score >= 1300) return "弾を買わない職人";
  if (r.downs >= 15) return "景品山盛り";
  if (r.score >= 700) return "あおまるの相棒";
  return "まるっと挑戦者";
}
export function shareTextFor(r: { score: number; rank: string; title: string; kinds: PrizeKind[] }): string {
  const tiles = r.kinds.slice(0, 21).map((k) => PRIZE_EMOJI[k]);
  const rows: string[] = [];
  for (let i = 0; i < tiles.length; i += 7) rows.push(tiles.slice(i, i + 7).join(""));
  const nr = nextRankInfo(r.score);
  return [
    `しゃてき ${r.score}点 ランク${r.rank}「${r.title}」`,
    `🐦${rows.length ? rows.join("\n") : "（景品なし）"}`,
    nr ? `あと${nr.need}点で${nr.next}ランク。弾15発、奥の大物を落とせるか？挑戦状！` : "最高ランク！弾15発、奥の大物を落とせるか？挑戦状！",
  ].join("\n");
}

// リスクの波: 大きく安全な景品は弾を返す。小さく高い景品は弾を返さない。
export function ammoReturn(kind: PrizeKind): number {
  if (kind === "bear") return 3;
  if (kind === "cake") return 2;
  if (kind === "gold") return 3;
  if (kind === "goldbear") return 5;
  return 0;
}

// 銃3種: 射程・散布（ブレ）・射撃間隔・威力・弾消費が違う
export type GunKind = "standard" | "rapid" | "sniper";
export const GUNS: Record<GunKind, {
  name: string; reloadMs: number; spread: number; range: number;
  dmg: number; cost: number; note: string;
}> = {
  standard: { name: "標準", reloadMs: 850, spread: 13, range: 430, dmg: 1, cost: 1, note: "0.85秒 ブレ中" },
  rapid: { name: "速射", reloadMs: 380, spread: 30, range: 300, dmg: 1, cost: 1, note: "0.38秒 ブレ大 奥×" },
  sniper: { name: "狙撃", reloadMs: 1500, spread: 4.5, range: 999, dmg: 2, cost: 2, note: "1.5秒 ブレ小 威力2 弾2" },
};
// 遠い的ほどブレが大きい
export function spreadAt(gun: GunKind, dist: number): number {
  return GUNS[gun].spread * Math.max(0.55, Math.min(1.5, dist / 320));
}
export function scatterOffset(radius: number, rand: () => number): { x: number; y: number } {
  const a = rand() * Math.PI * 2;
  const r = radius * ((rand() + rand()) / 2);
  return { x: Math.cos(a) * r, y: Math.sin(a) * r };
}
// 的の強さ: 大物ほどかたく、奥の棚（row 0）ほどさらにかたい
const BASE_HP: Record<PrizeKind, number> = {
  bear: 3, cake: 2, duck: 1, candy: 1, wand: 1, gold: 1, goldbear: 5,
};
// 速い小さい的は、奥の棚でも必ず1発。大物・奥だけHP制で、そのぶんゆっくり動く。
export function hpFor(kind: PrizeKind, row: number): number {
  if (kind === "duck" || kind === "candy" || kind === "wand" || kind === "gold") return 1;
  return BASE_HP[kind] + (row === 0 ? 1 : 0);
}
// 速さと硬さは反比例: 1発の小物ほど速く、HPのある大物ほどゆっくり
export function kindSpeedFactor(kind: PrizeKind): number {
  switch (kind) {
    case "bear": return 0.5;
    case "cake": return 0.7;
    case "goldbear": return 0.55;
    case "duck": return 1.05;
    case "candy": return 1.15;
    case "wand": return 1.2;
    case "gold": return 1;
  }
}
export function regenDue(lastHitAt: number, now: number): boolean {
  return now - lastHitAt >= RECOVER_MS;
}

// 時間の波: 導入 → 緩和（ひとやすみ）→ 山場 → 最後10秒
export type Phase = "intro" | "relax" | "climax" | "final";
export function phaseFor(elapsedMs: number): Phase {
  if (elapsedMs < 15_000) return "intro";
  if (elapsedMs < 30_000) return "relax";
  if (elapsedMs < 50_000) return "climax";
  return "final";
}
export function speedFactorFor(phase: Phase, phaseRatio: number): number {
  switch (phase) {
    case "intro": return 0.8 + 0.2 * phaseRatio;
    case "relax": return 0.6;
    case "climax": return 1.25 + 0.3 * phaseRatio;
    case "final": return 1.65;
  }
}
function respawnDelayFor(phase: Phase): number {
  switch (phase) {
    case "intro": return 900;
    case "relax": return 1700; // 緩和: 棚がすいて息がつける
    case "climax": return 550;
    case "final": return 320;
  }
}

const ROWS = [
  { plankY: 212, dir: 1, speed: 54 },
  { plankY: 322, dir: -1, speed: 80 },
  { plankY: 432, dir: 1, speed: 110 },
] as const;

type Rank = "S" | "A" | "B" | "C" | "D";
export function rankFor(score: number): Rank {
  if (score >= 2600) return "S";
  if (score >= 1900) return "A";
  if (score >= 1300) return "B";
  if (score >= 700) return "C";
  return "D";
}
const RANK_COLOR: Record<Rank, string> = { S: RED, A: RED, B: BLUE, C: BROWN, D: INK };

function pickKind(phase: Phase, rand: () => number): PrizeKind {
  // 緩和では弾を稼げる大物が多く、山場以降は小さい高得点が増える
  const table: Record<Phase, [PrizeKind, number][]> = {
    intro: [["bear", 3.4], ["cake", 2.8], ["duck", 2.0], ["candy", 1.0], ["wand", 0.6]],
    relax: [["bear", 4.0], ["cake", 3.0], ["duck", 1.6], ["candy", 0.7], ["wand", 0.4]],
    climax: [["bear", 1.4], ["cake", 1.8], ["duck", 2.4], ["candy", 2.2], ["wand", 2.0]],
    final: [["bear", 1.2], ["cake", 1.6], ["duck", 2.2], ["candy", 2.4], ["wand", 2.4]],
  };
  const weights = table[phase];
  const total = weights.reduce((a, [, w]) => a + w, 0);
  let r = rand() * total;
  for (const [kind, w] of weights) {
    r -= w;
    if (r <= 0) return kind;
  }
  return "duck";
}

function ellipseHit(
  x: number, y: number, cx: number, cy: number, w: number, h: number,
): number {
  const dx = (x - cx) / (w / 2 + 5);
  const dy = (y - cy) / (h / 2 + 5);
  return dx * dx + dy * dy;
}

interface Prize {
  row: number;
  x: number;
  kind: PrizeKind;
  gone: boolean;
  respawnAt: number;
  phase: number;
  slot: number;
  active: boolean; // 山場で棚が増える（密度の波）
  dir: number; // 金の星・逆転クマ用
  hp: number;
  maxHp: number;
  lastHitAt: number;
  regenAt: number;
  hitFlashAt: number;
}
interface Cork {
  x0: number; y0: number; x1: number; y1: number; t0: number;
  target: Prize | null; targets: Prize[]; dmg: number; special: boolean;
  pile: Pile | null; // 棚に残った景品に当たった場合
}
// 倒れて棚に残った景品。後ろの的を遮る。撃つと下の棚へ落ちて連鎖する
interface Pile {
  kind: PrizeKind; x: number; row: number; rot: number; bornAt: number; wobbleAt: number;
}
export function pileCenterY(pile: Pile): number {
  return (ROWS[pile.row]?.plankY ?? 432) - PRIZES[pile.kind].h * 0.3;
}
export function pickPile(piles: Pile[], x: number, y: number): Pile | null {
  let best: Pile | null = null;
  let bestD = 1;
  for (const pile of piles) {
    const d = ellipseHit(x, y, pile.x, pileCenterY(pile), PRIZES[pile.kind].w * 0.95, PRIZES[pile.kind].h * 0.62);
    if (d <= 1 && d < bestD) { bestD = d; best = pile; }
  }
  return best;
}
// 連鎖: 落ちた景品が下の棚の景品に重なるか
export function chainOverlaps(pileX: number, pileKind: PrizeKind, prizeX: number, prizeKind: PrizeKind): boolean {
  return Math.abs(pileX - prizeX) < (PRIZES[pileKind].w + PRIZES[prizeKind].w) * 0.55;
}
interface Impact { x: number; y: number; t0: number; hit: boolean; big?: boolean }
interface Falling {
  kind: PrizeKind; x: number; y: number; vx: number; vy: number; rot: number; vr: number;
  floorY: number; bornAt: number; bounces: number;
  row: number; // 着地する棚
  settle: boolean; // 着地したら棚に残る（遮りになる）
  chain: boolean; // 着地で下の景品に当たれば連鎖
  landed: boolean;
}
interface Particle {
  x: number; y: number; vx: number; vy: number; life: number; max: number;
  color: string; size: number; star: boolean; confetti?: boolean;
}
interface Floater { x: number; y: number; text: string; color: string; t0: number; small?: boolean; big?: boolean }
interface PendingShot { x: number; y: number; target: Prize | null; at: number }

// ステージ外を指しても端に寄せて撃てるようにする
function clampAim(x: number, y: number): { x: number; y: number } {
  return {
    x: Math.max(16, Math.min(W - 16, x)),
    y: Math.max(70, Math.min(502, y)),
  };
}
// 指でなぞって狙うとき、照準を指の上へ逃がして対象が見えるようにする
function dragAimOffset(dist: number, pointerType: string): number {
  if (pointerType !== "touch") return 0;
  return Math.min(54, Math.max(0, dist - 12) * 1.2);
}

interface Engine {
  now: number;
  prizes: Prize[];
  gold: Prize | null;
  goldRespawnAt: number;
  corks: Cork[];
  falling: Falling[];
  piles: Pile[];
  buyCount: number;
  chains: number;
  particles: Particle[];
  floaters: Floater[];
  aim: { x: number; y: number };
  aimInside: boolean;
  gunAngle: number;
  recoil: number;
  lastShotAt: number;
  reloadUntil: number;
  wasReloading: boolean;
  ammo: number;
  boughtAmmo: number;
  emergencyCount: number;
  lastDryAt: number;
  startedAt: number;
  score: number;
  hits: number;
  shots: number;
  combo: number;
  maxCombo: number;
  feverUntil: number;
  bannerUntil: number;
  bannerText: string;
  bannerSub: string;
  phase: Phase;
  dirFlip: number; // 驚き: 風向きが変わると全棚が逆向きになる
  fired: Set<string>;
  nextBeatAt: number;
  beatCount: number;
  lastTickSec: number;
  finished: boolean;
  pending: PendingShot | null;
  gun: GunKind;
  reloadMs: number;
  specialGauge: number;
  specialArmed: boolean;
  impacts: Impact[];
  downs: number;
  downKinds: PrizeKind[];
  mood: "focus" | "happy" | "sad" | "tense" | "calm";
  moodUntil: number;
  speech: string;
  speechUntil: number;
  keeper: string;
  keeperUntil: number;
  notice: string;
  noticeUntil: number;
  lastKeeperAt: number;
  hitStopUntil: number;
  shakeUntil: number;
  shakeMag: number;
  lastBounceAt: number;
}

function freshPrizes(rand: () => number): Prize[] {
  const out: Prize[] = [];
  // 10秒で初成功: 前列は1発のアヒルと大きなクマ、奥に大物が見える
  const opening: PrizeKind[][] = [
    ["bear", "cake", "wand", "bear"],
    ["cake", "bear", "duck", "candy"],
    ["duck", "bear", "duck", "cake"],
  ];
  ROWS.forEach((_row, ri) => {
    for (let i = 0; i < 4; i++) {
      const kind = opening[ri]?.[i] ?? pickKind("intro", rand);
      const hp = hpFor(kind, ri);
      out.push({
        row: ri,
        x: (i * 132 + ri * 48 + 36) % (W + 60) - 10,
        kind,
        gone: false,
        respawnAt: 0,
        phase: rand() * Math.PI * 2,
        slot: i,
        active: i < 3, // 4つ目は山場から棚に加わる
        dir: 1,
        hp, maxHp: hp, lastHitAt: 0, regenAt: 0, hitFlashAt: 0,
      });
    }
  });
  return out;
}

function freshEngine(now: number): Engine {
  return {
    now,
    prizes: freshPrizes(Math.random),
    gold: null,
    goldRespawnAt: 0,
    corks: [],
    falling: [],
    piles: [],
    buyCount: 0,
    chains: 0,
    particles: [],
    floaters: [],
    aim: { x: W / 2, y: 260 },
    aimInside: false,
    gunAngle: -Math.PI / 2.6,
    recoil: 0,
    lastShotAt: 0,
    reloadUntil: 0,
    wasReloading: false,
    ammo: INITIAL_AMMO,
    boughtAmmo: 0,
    emergencyCount: 0,
    lastDryAt: 0,
    startedAt: now,
    score: 0,
    hits: 0,
    shots: 0,
    combo: 0,
    maxCombo: 0,
    feverUntil: 0,
    bannerUntil: 0,
    bannerText: "",
    bannerSub: "",
    phase: "intro",
    dirFlip: 1,
    fired: new Set<string>(),
    nextBeatAt: 0,
    beatCount: 0,
    lastTickSec: 99,
    finished: false,
    pending: null,
    gun: "standard",
    reloadMs: GUNS.standard.reloadMs,
    specialGauge: SPECIAL_START,
    specialArmed: false,
    impacts: [],
    downs: 0,
    downKinds: [],
    mood: "focus",
    moodUntil: 0,
    speech: "いこう！",
    speechUntil: now + 2600,
    keeper: "いらっしゃい！速い小物は1発だよ",
    keeperUntil: now + 3000,
    notice: "",
    noticeUntil: 0,
    lastKeeperAt: now,
    hitStopUntil: 0,
    shakeUntil: 0,
    shakeMag: 0,
    lastBounceAt: 0,
  };
}

function showBanner(eng: Engine, text: string, sub: string, now: number, ms = 1300) {
  eng.bannerText = text;
  eng.bannerSub = sub;
  eng.bannerUntil = now + ms;
}

// 店員の声かけ（頻出させない。決着と節目だけ）
function keeperSay(eng: Engine, text: string, now: number, force = false) {
  if (!force && now - eng.lastKeeperAt < 3000) return;
  eng.keeper = text;
  eng.keeperUntil = now + 1900;
  eng.lastKeeperAt = now;
}

// 失敗理由は次の一手欄に文字で出す（色や音だけにしない）
function notice(eng: Engine, text: string, now: number, ms = 1600) {
  eng.notice = text;
  eng.noticeUntil = now + ms;
}

function say(eng: Engine, mood: Engine["mood"], text: string, now: number, ms = 1600) {
  eng.mood = mood;
  eng.moodUntil = now + ms;
  eng.speech = text;
  eng.speechUntil = now + ms;
}

function goldCenterY(kind: PrizeKind): number {
  return ROWS[1].plankY - PRIZES[kind].h / 2;
}

// タップした瞬間の位置で当たりを決める（コルク飛行中に景品が動いて外れるのを防ぐ）
function pickHitTarget(prizes: Prize[], gold: Prize | null, x: number, y: number): Prize | null {
  let best: { prize: Prize; d: number } | null = null;
  const consider = (p: Prize, cy: number) => {
    if (p.gone || !p.active) return;
    const { w, h } = PRIZES[p.kind];
    const d = ellipseHit(x, y, p.x, cy, w, h);
    if (d <= 1 && (!best || d < best.d)) best = { prize: p, d };
  };
  for (const p of prizes) {
    const row = ROWS[p.row];
    if (row) consider(p, row.plankY - PRIZES[p.kind].h / 2);
  }
  if (gold) consider(gold, goldCenterY(gold.kind));
  return best ? (best as { prize: Prize }).prize : null;
}

// 必殺弾: 銃口から狙点の先まで、線の近くにある的を全部貫く
function distToSegment(px: number, py: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / len2));
  return Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t));
}
export function pierceTargets(
  prizes: Prize[], gold: Prize | null, x0: number, y0: number, x1: number, y1: number,
): Prize[] {
  const out: Prize[] = [];
  const consider = (p: Prize, cy: number) => {
    if (p.gone || !p.active) return;
    if (distToSegment(p.x, cy, x0, y0, x1, y1) <= 30 + PRIZES[p.kind].w * 0.32) out.push(p);
  };
  for (const p of prizes) {
    const row = ROWS[p.row];
    if (row) consider(p, row.plankY - PRIZES[p.kind].h / 2);
  }
  if (gold) consider(gold, goldCenterY(gold.kind));
  return out;
}

// ---- 自己テスト ----
function runSelfTest(): { ok: boolean; checks: string[] } {
  const checks: string[] = [];
  const eq = (name: string, got: unknown, want: unknown) => {
    checks.push(`${name}: ${got === want ? "ok" : `NG got=${String(got)} want=${String(want)}`}`);
  };
  eq("rank S境界", rankFor(2600), "S");
  eq("rank A境界", rankFor(2599), "A");
  eq("rank B境界", rankFor(1300), "B");
  eq("rank C境界", rankFor(700), "C");
  eq("rank D", rankFor(0), "D");
  eq("中心ヒット", ellipseHit(100, 100, 100, 100, 60, 60) <= 1, true);
  eq("遠くは外れ", ellipseHit(200, 100, 100, 100, 60, 60) <= 1, false);
  eq("小さいほど高得点", PRIZES.wand.pts > PRIZES.bear.pts, true);
  // 時間の波: 境界と速度の起伏（緩和 < 導入 < 山場 < 最後）
  eq("導入は15秒まで", phaseFor(14_999), "intro");
  eq("15秒から緩和", phaseFor(15_000), "relax");
  eq("30秒から山場", phaseFor(30_000), "climax");
  eq("50秒から最後", phaseFor(50_000), "final");
  eq(
    "速度に起伏がある",
    speedFactorFor("relax", 0) < speedFactorFor("intro", 0) &&
      speedFactorFor("intro", 1) < speedFactorFor("climax", 0) &&
      speedFactorFor("climax", 1) < speedFactorFor("final", 0),
    true,
  );
  eq("緩和は棚がすく", respawnDelayFor("relax") > respawnDelayFor("climax"), true);
  // 制限性とリスク: 弾は有限・玉込めで連射不可・大物は弾を返し小物は返さない
  eq("初期弾は有限", INITIAL_AMMO > 0 && INITIAL_AMMO <= 20, true);
  eq("標準は連射不可", GUNS.standard.reloadMs >= 800, true);
  eq("クマは弾+3", ammoReturn("bear"), 3);
  eq("ケーキは弾+2", ammoReturn("cake"), 2);
  eq("ステッキは弾なし", ammoReturn("wand"), 0);
  eq("弾は得点で買う", BUY_COST > 0 && BUY_AMMO > 0, true);
  eq("逆転クマは高得点", PRIZES.goldbear.pts > PRIZES.gold.pts, true);
  // 決定的な乱数で景品抽選が全種を出すか
  let seed = 42;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const kinds = new Set<PrizeKind>();
  for (let i = 0; i < 500; i++) kinds.add(pickKind("climax", rand));
  eq("景品5種そろう", kinds.size, 5);
  // S到達可能性: 倒した20体・平均150点・フィーバー込み・弾購入300点引き
  const estimate = Math.round(20 * 150 * 1.1) - 300;
  eq("S到達可能", estimate >= 2600, true);
  // ブレ: 遠いほど大きい／狙撃 < 標準 < 速射／散布は半径内
  eq("遠いほどブレ大", spreadAt("standard", 380) > spreadAt("standard", 120), true);
  eq("ブレ順", spreadAt("sniper", 300) < spreadAt("standard", 300) && spreadAt("standard", 300) < spreadAt("rapid", 300), true);
  const off = scatterOffset(20, () => 0.99);
  eq("散布は半径内", Math.hypot(off.x, off.y) <= 20, true);
  // 銃の個性: 速射は速いが射程短く、狙撃は遅いが威力2で弾2発
  eq("速射は玉込め速い", GUNS.rapid.reloadMs < GUNS.standard.reloadMs && GUNS.standard.reloadMs < GUNS.sniper.reloadMs, true);
  eq("射程順", GUNS.rapid.range < GUNS.standard.range && GUNS.standard.range < GUNS.sniper.range, true);
  eq("速射は奥に届かない", GUNS.rapid.range < Math.hypot(195 - 225, 175 - 508), true);
  eq("狙撃は威力2弾2発", GUNS.sniper.dmg === 2 && GUNS.sniper.cost === 2, true);
  // 的の強さ: 大物ほどかたく、奥ほどかたい。小物は1発。
  eq("速い小物は奥でも必ず1発", hpFor("duck", 0) === 1 && hpFor("candy", 0) === 1 && hpFor("wand", 0) === 1 && hpFor("gold", 1) === 1, true);
  eq("1発の小物は速く大物はゆっくり", kindSpeedFactor("wand") > kindSpeedFactor("duck") && kindSpeedFactor("duck") > kindSpeedFactor("cake") && kindSpeedFactor("cake") > kindSpeedFactor("bear"), true);
  eq("大物は複数発", hpFor("bear", 2) === 3 && hpFor("cake", 2) === 2, true);
  eq("奥の大物ほどかたい", hpFor("bear", 0) === 4 && hpFor("cake", 0) === 3, true);
  eq("放置で回復開始", regenDue(0, RECOVER_MS) && !regenDue(0, RECOVER_MS - 1), true);
  eq("必殺は貫通威力", SPECIAL_DMG >= 3, true);
  const tp: Prize = { row: 2, x: 200, kind: "duck", gone: false, respawnAt: 0, phase: 0, slot: 0, active: true, dir: 1, hp: 1, maxHp: 1, lastHitAt: 0, regenAt: 0, hitFlashAt: 0 };
  const tp2: Prize = { ...tp, row: 1, x: 205 };
  eq("必殺は線上の複数を貫く", pierceTargets([tp, tp2], null, 225, 508, 200, 120).length, 2);
  eq("未登場の棚は当たらない", pickHitTarget([{ ...tp, active: false }], null, 200, ROWS[2].plankY - PRIZES.duck.h / 2), null);
  eq("タップ時点判定で当たる", pickHitTarget([tp], null, 200, ROWS[2].plankY - PRIZES.duck.h / 2) === tp, true);
  eq("遠くは当たらない", pickHitTarget([tp], null, 40, 100), null);
  eq("ステージ外は端に寄る", clampAim(-50, 999).x === 16 && clampAim(-50, 999).y === 502, true);
  eq("弾は15発", INITIAL_AMMO, 15);
  eq("あと◯点", nextRankInfo(2550)?.need, 50);
  eq("あと◯点・中間", nextRankInfo(1234)?.next, "B");
  eq("Sは次なし", nextRankInfo(2600), null);
  eq("称号・金のクマ", titleForRun({ score: 900, downs: 3, hits: 3, shots: 9, kinds: ["goldbear"], bought: 5 }), "金のクマを落とした者");
  eq("図鑑マージ", mergeZukan({ bear: 1 }, ["bear", "gold"]).fresh.join(","), "gold");
  eq("シェアに点と挑戦状", shareTextFor({ score: 1234, rank: "C", title: "あおまるの相棒", kinds: ["bear", "gold"] }).includes("1234点") && shareTextFor({ score: 1234, rank: "C", title: "x", kinds: ["bear"] }).includes("挑戦状"), true);
  eq("なぞると照準が指の上へ", dragAimOffset(80, "touch"), 54);
  // 第2周: 棚に残る景品の遮り・連鎖・買い足しの値上がり
  eq("買うほど値上がり", buyCostFor(0) === 150 && buyCostFor(1) === 200 && buyCostFor(9) === 350, true);
  const pile: Pile = { kind: "bear", x: 200, row: 1, rot: 1.4, bornAt: 0, wobbleAt: 0 };
  eq("残った景品が弾を受ける", pickPile([pile], 200, pileCenterY(pile)) === pile, true);
  eq("残った景品の上は素通り", pickPile([pile], 200, pileCenterY(pile) - 60), null);
  eq("連鎖は重なれば当たる", chainOverlaps(200, "bear", 230, "duck"), true);
  eq("連鎖は離れれば外れる", chainOverlaps(200, "bear", 320, "duck"), false);
  eq("マウスは照準をずらさない", dragAimOffset(80, "mouse"), 0);
  return { ok: checks.every((c) => c.endsWith("ok")), checks };
}

// ---- 絵 ----
function starPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, rot = -Math.PI / 2) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.48;
    const a = rot + (i * Math.PI) / 5;
    const x = cx + Math.cos(a) * rad;
    const y = cy + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function shape(
  ctx: CanvasRenderingContext2D, fill: string, draw: () => void, lw = 3,
) {
  ctx.beginPath();
  draw();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = lw;
  ctx.strokeStyle = INK;
  ctx.lineJoin = "round";
  ctx.stroke();
}
const circle = (ctx: CanvasRenderingContext2D, x: number, y: number, r: number) => () =>
  ctx.arc(x, y, r, 0, Math.PI * 2);
const ellipse =
  (ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number) => () =>
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);

function drawPrize(ctx: CanvasRenderingContext2D, kind: PrizeKind, x: number, y: number, _now: number) {
  const { w, h } = PRIZES[kind];
  const s = w;
  ctx.save();
  ctx.translate(x, y);
  if (kind === "bear" || kind === "goldbear") {
    const body = kind === "goldbear" ? YELLOW : BROWN;
    shape(ctx, body, circle(ctx, -0.3 * s, -0.38 * s, 0.15 * s));
    shape(ctx, body, circle(ctx, 0.3 * s, -0.38 * s, 0.15 * s));
    shape(ctx, CREAM, circle(ctx, -0.3 * s, -0.38 * s, 0.07 * s), 2);
    shape(ctx, CREAM, circle(ctx, 0.3 * s, -0.38 * s, 0.07 * s), 2);
    shape(ctx, body, ellipse(ctx, 0, 0.24 * s, 0.33 * s, 0.28 * s));
    shape(ctx, CREAM, ellipse(ctx, 0, 0.28 * s, 0.18 * s, 0.17 * s), 2);
    shape(ctx, body, circle(ctx, 0, -0.14 * s, 0.34 * s));
    shape(ctx, CREAM, ellipse(ctx, 0, -0.03 * s, 0.16 * s, 0.11 * s), 2);
    shape(ctx, INK, ellipse(ctx, 0, -0.08 * s, 0.055 * s, 0.04 * s), 2);
    shape(ctx, INK, circle(ctx, -0.13 * s, -0.2 * s, 0.035 * s), 2);
    shape(ctx, INK, circle(ctx, 0.13 * s, -0.2 * s, 0.035 * s), 2);
  } else if (kind === "cake") {
    shape(ctx, CREAM, () => {
      ctx.moveTo(-0.42 * s, 0.42 * s);
      ctx.lineTo(-0.36 * s, -0.12 * s);
      ctx.lineTo(0.36 * s, -0.12 * s);
      ctx.lineTo(0.42 * s, 0.42 * s);
      ctx.closePath();
    });
    // いちごクリームの垂れ
    shape(ctx, RED, () => {
      ctx.moveTo(-0.36 * s, -0.12 * s);
      ctx.lineTo(0.36 * s, -0.12 * s);
      ctx.lineTo(0.36 * s, 0.02 * s);
      ctx.arc(0.24 * s, 0.02 * s, 0.12 * s, 0, Math.PI);
      ctx.arc(0, 0.02 * s, 0.12 * s, 0, Math.PI);
      ctx.arc(-0.24 * s, 0.02 * s, 0.12 * s, 0, Math.PI);
      ctx.closePath();
    });
    // ろうそく
    shape(ctx, YELLOW, () => ctx.rect(-0.045 * s, -0.38 * s, 0.09 * s, 0.26 * s), 2);
    shape(ctx, RED, ellipse(ctx, 0, -0.46 * s, 0.06 * s, 0.09 * s), 2);
  } else if (kind === "duck") {
    shape(ctx, YELLOW, () => {
      ctx.moveTo(-0.34 * s, 0.05 * s);
      ctx.lineTo(-0.52 * s, -0.16 * s);
      ctx.lineTo(-0.2 * s, -0.08 * s);
      ctx.closePath();
    });
    shape(ctx, YELLOW, ellipse(ctx, -0.02 * s, 0.16 * s, 0.4 * s, 0.3 * s));
    shape(ctx, YELLOW, circle(ctx, 0.26 * s, -0.18 * s, 0.26 * s));
    shape(ctx, RED, ellipse(ctx, 0.5 * s, -0.12 * s, 0.14 * s, 0.08 * s));
    shape(ctx, INK, circle(ctx, 0.3 * s, -0.24 * s, 0.04 * s), 2);
    ctx.beginPath();
    ctx.arc(-0.08 * s, 0.14 * s, 0.2 * s, Math.PI * 0.15, Math.PI * 0.95);
    ctx.lineWidth = 3;
    ctx.strokeStyle = INK;
    ctx.stroke();
  } else if (kind === "candy") {
    shape(ctx, YELLOW, () => {
      ctx.moveTo(-0.24 * s, 0);
      ctx.lineTo(-0.52 * s, -0.24 * s);
      ctx.lineTo(-0.46 * s, 0.24 * s);
      ctx.closePath();
    });
    shape(ctx, YELLOW, () => {
      ctx.moveTo(0.24 * s, 0);
      ctx.lineTo(0.52 * s, -0.24 * s);
      ctx.lineTo(0.46 * s, 0.24 * s);
      ctx.closePath();
    });
    shape(ctx, RED, circle(ctx, 0, 0, 0.32 * s));
    ctx.beginPath();
    ctx.arc(0, 0, 0.2 * s, Math.PI * 0.2, Math.PI * 1.5);
    ctx.lineWidth = 3;
    ctx.strokeStyle = CREAM;
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 0.09 * s, Math.PI * 1.1, Math.PI * 2.4);
    ctx.stroke();
  } else if (kind === "wand") {
    ctx.beginPath();
    ctx.moveTo(0.08 * s, 0.72 * s);
    ctx.lineTo(-0.02 * s, -0.05 * s);
    ctx.lineWidth = 3;
    ctx.strokeStyle = BROWN;
    ctx.lineCap = "round";
    ctx.stroke();
    shape(ctx, YELLOW, () => starPath(ctx, 0, -0.34 * s, 0.42 * s));
    shape(ctx, INK, circle(ctx, -0.09 * s, -0.36 * s, 0.035 * s), 2);
    shape(ctx, INK, circle(ctx, 0.09 * s, -0.36 * s, 0.035 * s), 2);
  } else {
    // gold
    shape(ctx, YELLOW, () => starPath(ctx, 0, 0, 0.46 * s));
    shape(ctx, CREAM, () => starPath(ctx, 0, 0, 0.24 * s), 2);
  }
  // 素材感: 艶点と縫い目・折り目（色は6色のalphaだけ）
  ctx.save();
  ctx.globalAlpha = 0.55;
  ctx.fillStyle = CREAM;
  ctx.beginPath();
  ctx.ellipse(-0.16 * s, -0.24 * s, 0.07 * s, 0.045 * s, -0.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.strokeStyle = alpha(INK, 0.35);
  ctx.lineWidth = 2;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  if (kind === "bear" || kind === "goldbear") { ctx.moveTo(0, 0.08 * s); ctx.lineTo(0, 0.44 * s); }
  else if (kind === "cake") { ctx.moveTo(-0.38 * s, 0.2 * s); ctx.lineTo(0.38 * s, 0.2 * s); }
  else if (kind === "duck") { ctx.arc(-0.08 * s, 0.14 * s, 0.13 * s, Math.PI * 0.2, Math.PI * 0.9); }
  else if (kind === "candy") { ctx.moveTo(-0.46 * s, -0.16 * s); ctx.lineTo(-0.3 * s, 0); ctx.moveTo(0.46 * s, -0.16 * s); ctx.lineTo(0.3 * s, 0); }
  else if (kind === "wand") { ctx.moveTo(-0.18 * s, -0.12 * s); ctx.lineTo(0.18 * s, -0.12 * s); }
  else { ctx.arc(0, 0, 0.33 * s, Math.PI * 0.15, Math.PI * 0.85); }
  ctx.stroke();
  ctx.restore();
  ctx.restore();
  void h;
}

// HPの点: 残り体力。回復中は青く点滅する
function drawHpPips(ctx: CanvasRenderingContext2D, p: Prize, cy: number, now: number) {
  if (p.maxHp <= 1) return;
  const recovering = p.hp < p.maxHp && regenDue(p.lastHitAt, now);
  const y = cy - PRIZES[p.kind].h / 2 - 11;
  const totalW = p.maxHp * 13 - 3;
  for (let i = 0; i < p.maxHp; i++) {
    const x = p.x - totalW / 2 + i * 13 + 5;
    const filled = i < p.hp;
    const blink = recovering && !filled && Math.floor(now / 260) % 2 === 0;
    shape(ctx, filled ? INK : blink ? BLUE : CREAM, circle(ctx, x, y, 5), 2);
  }
}

// 値札: 点数と「弾が返るか」が一目で分かる＝リスク選択の材料
function drawTag(ctx: CanvasRenderingContext2D, prize: Prize, plankY: number, now = 0) {
  const kind = prize.kind;
  const back = ammoReturn(kind);
  const base = back > 0 ? `${PRIZES[kind].pts}点 弾+${back}` : `${PRIZES[kind].pts}点`;
  const text = prize.maxHp > 1 ? `${base} HP${prize.hp}` : base;
  let x = prize.x;
  ctx.font = `800 14px ${FONT}`;
  const w = ctx.measureText(text).width + 16;
  // 端の景品でも値札が画面外へ切れないよう寄せる
  x = Math.max(w / 2 + 15, Math.min(W - w / 2 - 15, x));
  void now;
  // 値札は紙色一色。安全／賭けは文字で読ませ、色で騒がない。影と画鋲だけ足す
  ctx.fillStyle = alpha(BLUE, 0.28);
  ctx.beginPath(); ctx.roundRect(x - w / 2 + 2, plankY - 6, w, 24, 12); ctx.fill();
  shape(ctx, CREAM, () => ctx.roundRect(x - w / 2, plankY - 9, w, 24, 12), 2);
  shape(ctx, RED, circle(ctx, x, plankY - 9, 3.5), 2);
  ctx.fillStyle = INK;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, plankY + 3);
}

function drawBird(ctx: CanvasRenderingContext2D, eng: Engine, now: number, playing: boolean, lift = 0) {
  const mood = !playing ? "focus" : now < eng.moodUntil ? eng.mood : eng.phase === "final" || eng.phase === "climax" ? "tense" : eng.phase === "relax" ? "calm" : "focus";
  const bx = W / 2;
  const happyJump = mood === "happy" ? -Math.abs(Math.sin(now / 130)) * 7 : 0;
  const bobY = Math.sin(now / 420) * 2.5 + lift + eng.recoil * 3 + happyJump;
  const headY = 468 + bobY;
  // 体
  shape(ctx, BLUE, ellipse(ctx, bx, 522 + bobY, 47, 44));
  shape(ctx, CREAM, ellipse(ctx, bx, 534 + bobY, 27, 30), 3);
  // 頭（照準へ傾き、反動で少し後ろへ）
  ctx.save();
  ctx.translate(bx, headY + 20);
  ctx.rotate((playing ? Math.max(-0.09, Math.min(0.09, (eng.aim.x - bx) / 1400)) : Math.sin(now / 900) * 0.03) - eng.recoil * 0.06);
  ctx.translate(-bx, -(headY + 20));
  shape(ctx, BLUE, circle(ctx, bx, headY, 35));
  // 頭の羽
  ctx.beginPath();
  ctx.moveTo(bx - 8, headY - 32);
  ctx.quadraticCurveTo(bx - 14, headY - 50, bx - 24, headY - 52);
  ctx.moveTo(bx + 2, headY - 34);
  ctx.quadraticCurveTo(bx + 2, headY - 54, bx - 6, headY - 60);
  ctx.moveTo(bx + 12, headY - 31);
  ctx.quadraticCurveTo(bx + 18, headY - 48, bx + 10, headY - 56);
  ctx.lineWidth = 3;
  ctx.strokeStyle = BLUE;
  ctx.lineCap = "round";
  ctx.stroke();
  // 目（照準を見る／まばたき／表情）
  const blink = now % 3400 < 130 && !playing;
  const lookX = playing ? Math.max(-3.5, Math.min(3.5, (eng.aim.x - bx) / 45)) : 0;
  const lookY = playing ? Math.max(-3, Math.min(2, (eng.aim.y - headY) / 60)) : 0;
  for (const side of [-1, 1]) {
    const ex = bx + side * 13;
    const ey = headY - 5;
    if (mood === "happy") { // 喜び: 上向きの弧
      ctx.beginPath();
      ctx.arc(ex, ey + 3, 6, Math.PI * 1.15, Math.PI * 1.85);
      ctx.lineWidth = 3;
      ctx.strokeStyle = INK;
      ctx.lineCap = "round";
      ctx.stroke();
    } else if (mood === "sad") { // 失敗顔: >< の目
      ctx.beginPath();
      ctx.moveTo(ex - side * 5, ey - 5);
      ctx.lineTo(ex + side * 4, ey);
      ctx.lineTo(ex - side * 5, ey + 5);
      ctx.lineWidth = 3;
      ctx.strokeStyle = INK;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke();
    } else if (blink) {
      ctx.beginPath();
      ctx.moveTo(ex - 5, ey);
      ctx.lineTo(ex + 5, ey);
      ctx.lineWidth = 3;
      ctx.strokeStyle = INK;
      ctx.lineCap = "round";
      ctx.stroke();
    } else {
      shape(ctx, CREAM, circle(ctx, ex, ey, 7.5), 2);
      shape(ctx, INK, circle(ctx, ex + lookX, ey + lookY, 3.6), 2);
    }
  }
  // くちばし
  shape(ctx, YELLOW, () => {
    ctx.moveTo(bx - 8, headY + 6);
    ctx.lineTo(bx + 8, headY + 6);
    ctx.lineTo(bx, headY + 17);
    ctx.closePath();
  }, 3);
  // 眉: 集中・山場は八の字に寄せ、悔しいときは下がる
  if (mood === "focus" || mood === "tense" || mood === "sad") {
    ctx.beginPath();
    const dy = mood === "sad" ? 3 : 0;
    ctx.moveTo(bx - 20, headY - 17 + dy);
    ctx.lineTo(bx - 7, headY - 13 - dy);
    ctx.moveTo(bx + 20, headY - 17 + dy);
    ctx.lineTo(bx + 7, headY - 13 - dy);
    ctx.lineWidth = 3;
    ctx.strokeStyle = INK;
    ctx.lineCap = "round";
    ctx.stroke();
  }
  if (mood === "happy") { // くちばしを開けて喜ぶ
    shape(ctx, RED, ellipse(ctx, bx, headY + 16, 6, 5), 2);
  }
  if (mood === "sad") { // 失敗顔: 開いたくちばしと汗
    shape(ctx, RED, ellipse(ctx, bx, headY + 17, 5, 6.5), 2);
    const dropY = headY - 24 + ((now % 700) / 700) * 16;
    shape(ctx, BLUE, () => {
      ctx.moveTo(bx + 40, dropY - 8);
      ctx.quadraticCurveTo(bx + 47, dropY + 2, bx + 40, dropY + 6);
      ctx.quadraticCurveTo(bx + 33, dropY + 2, bx + 40, dropY - 8);
      ctx.closePath();
    }, 2);
  }
  ctx.restore();
  // 左の翼（体の動きに遅れて揺れ、成功時は上がる）
  ctx.save();
  ctx.translate(bx - 36, 500 + bobY);
  ctx.rotate(mood === "happy" ? -0.85 + Math.sin(now / 110) * 0.18 : Math.sin(now / 420 - 0.9) * 0.1 + eng.recoil * 0.25);
  ctx.translate(-(bx - 36), -(500 + bobY));
  shape(ctx, BLUE, ellipse(ctx, bx - 44, 516 + bobY, 13, 22), 3);
  ctx.beginPath(); ctx.arc(bx - 44, 516 + bobY, 8, Math.PI * 0.2, Math.PI * 1.1);
  ctx.lineWidth = 2; ctx.strokeStyle = alpha(INK, 0.35); ctx.stroke();
  ctx.restore();
}

function drawGun(ctx: CanvasRenderingContext2D, eng: Engine, now: number, lift = 0) {
  const px = W / 2 + 30;
  const py = 508 + lift;
  const a = eng.gunAngle;
  const back = eng.recoil * 16;
  const gun = eng.gun;
  const barrel = gun === "rapid" ? 38 : gun === "sniper" ? 72 : 52;
  ctx.save();
  ctx.translate(px - Math.cos(a) * back, py - Math.sin(a) * back);
  ctx.rotate(a - eng.recoil * 0.1);
  // 銃床
  shape(ctx, BROWN, () => {
    ctx.moveTo(-26, 4);
    ctx.lineTo(6, -3);
    ctx.lineTo(6, 7);
    ctx.lineTo(-16, 15);
    ctx.quadraticCurveTo(-28, 14, -26, 4);
    ctx.closePath();
  }, 3);
  // 銃身（速射は短く太く、狙撃は長くスコープ付き）
  shape(ctx, INK, () => ctx.rect(2, gun === "rapid" ? -7 : -5, barrel, gun === "rapid" ? 13 : 9), 2);
  shape(ctx, gun === "sniper" ? BLUE : CREAM, () => ctx.rect(barrel - 4, -7, 9, 13), 2);
  if (gun === "rapid") {
    shape(ctx, RED, () => ctx.rect(10, 6, 12, 15), 2); // 弾倉
  }
  if (gun === "sniper") {
    shape(ctx, INK, () => ctx.roundRect(14, -17, 26, 9, 12), 2); // スコープ
    shape(ctx, BLUE, circle(ctx, 38, -12.5, 3), 2);
  }
  // コルク: 玉込め中は下から銃口へ入っていく。弾切れでは出ない。
  if (eng.ammo > 0 || eng.specialArmed) {
    const ratio = eng.reloadUntil > now
      ? 1 - (eng.reloadUntil - now) / Math.max(1, eng.reloadMs)
      : 1;
    const cx = barrel + 5 - (1 - ratio) * 34;
    const cy = -4 + (1 - ratio) * 16;
    if (eng.specialArmed) {
      shape(ctx, YELLOW, () => starPath(ctx, cx + 4, cy + 3, 9 + Math.sin(now / 110) * 1.6), 2);
    } else {
      shape(ctx, CREAM, () => ctx.rect(cx, cy, 8, 7), 2);
      shape(ctx, RED, () => ctx.rect(cx + 5, cy, 3, 7), 2);
    }
  }
  ctx.restore();
  // 右の翼が銃床を支える
  shape(ctx, BLUE, ellipse(ctx, px - 6, py + 10, 15, 11), 3);
}

function muzzle(eng: Engine): { x: number; y: number } {
  const px = W / 2 + 30;
  const py = 508;
  const len = eng.gun === "rapid" ? 52 : eng.gun === "sniper" ? 86 : 66;
  return { x: px + Math.cos(eng.gunAngle) * len, y: py + Math.sin(eng.gunAngle) * len };
}

// 屋台の提灯: ゆらゆら揺れる
function drawLantern(ctx: CanvasRenderingContext2D, x: number, y: number, now: number, phase: number, body: string, ch: string, excited = false) {
  ctx.save();
  ctx.translate(x, y - 46);
  ctx.rotate(Math.sin(now / (excited ? 420 : 900) + phase) * (excited ? 0.07 : 0.025));
  ctx.translate(-x, -(y - 46));
  ctx.beginPath();
  ctx.moveTo(x, y - 46);
  ctx.lineTo(x, y - 30);
  ctx.lineWidth = 3;
  ctx.strokeStyle = INK;
  ctx.stroke();
  shape(ctx, INK, () => ctx.rect(x - 9, y - 32, 18, 7), 2);
  // 光だまり（同色alphaの同心円。グラデーションなし）
  for (const [r, a] of [[44, 0.04], [34, 0.06], [25, 0.08]] as const) {
    ctx.fillStyle = alpha(YELLOW, excited ? a * 1.5 : a);
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  shape(ctx, body, ellipse(ctx, x, y, 21, 27), 3);
  ctx.save();
  ctx.strokeStyle = alpha(RED, 0.35); ctx.lineWidth = 2;
  for (const dx of [-14, -7, 7, 14]) { ctx.beginPath(); ctx.ellipse(x, y, Math.abs(dx) + 3, 26, 0, -Math.PI / 2, Math.PI / 2, dx < 0); ctx.stroke(); }
  ctx.strokeStyle = alpha(BLUE, 0.15);
  ctx.beginPath(); ctx.ellipse(x, y, 19, 26, 0, Math.PI * 0.15, Math.PI * 0.85); ctx.stroke();
  ctx.fillStyle = alpha(CREAM, 0.3);
  ctx.beginPath(); ctx.ellipse(x - 8, y - 12, 4, 7, -0.4, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  shape(ctx, INK, () => ctx.rect(x - 9, y + 25, 18, 7), 2);
  ctx.fillStyle = alpha(RED, 0.7);
  ctx.font = `800 22px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(ch, x, y + 1);
  ctx.restore();
}

function drawScene(
  ctx: CanvasRenderingContext2D, eng: Engine, now: number, screen: string,
) {
  const playing = screen === "play";
  const fever = playing && now < eng.feverUntil;
  // 壁（紙の継ぎ目）
  ctx.fillStyle = CREAM;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = alpha(BROWN, 0.06); ctx.lineWidth = 2;
  for (const x of [78, 156, 234, 312]) { ctx.beginPath(); ctx.moveTo(x, 44); ctx.lineTo(x, 508); ctx.stroke(); }
  for (const y of [150, 268, 378]) { ctx.beginPath(); ctx.moveTo(13, y); ctx.lineTo(W - 13, y); ctx.stroke(); }
  // 遠景: 商店街シルエット（屋根・看板・のれん・窓）。奥ほど薄い空気遠近
  ctx.save();
  const shops: [number, number, number][] = [[18, 118, 74], [96, 104, 86], [186, 122, 70], [260, 108, 82], [330, 120, 52]];
  for (const [sx, sy, sw] of shops) {
    ctx.fillStyle = alpha(BROWN, 0.06);
    ctx.beginPath();
    ctx.moveTo(sx - 4, sy); ctx.lineTo(sx + sw / 2, sy - 22); ctx.lineTo(sx + sw + 4, sy); ctx.closePath(); ctx.fill();
    ctx.fillRect(sx, sy, sw, 92);
    ctx.fillStyle = alpha(BLUE, 0.07);
    ctx.fillRect(sx + 8, sy + 12, 16, 22); ctx.fillRect(sx + sw - 24, sy + 12, 16, 22);
    ctx.fillStyle = alpha(BROWN, 0.07);
    for (let i = 0; i < 3; i++) ctx.fillRect(sx + 10 + i * ((sw - 20) / 3), sy + 48, (sw - 26) / 3, 30);
    ctx.fillStyle = alpha(CREAM, 0.25);
    ctx.fillRect(sx + sw / 2 - 11, sy - 14, 22, 14);
  }
  // 奥段の空気遠近の帯（棚の後ろだけ薄く）
  ctx.fillStyle = alpha(BLUE, 0.03); ctx.fillRect(13, 120, W - 26, 92);
  ctx.fillStyle = alpha(BLUE, 0.02); ctx.fillRect(13, 230, W - 26, 92);
  ctx.restore();
  ctx.save();
  if (playing && now < eng.shakeUntil) {
    const mag = eng.shakeMag * Math.max(0, (eng.shakeUntil - now) / 240);
    ctx.translate((Math.random() - 0.5) * 2 * mag, (Math.random() - 0.5) * 2 * mag);
  }
  void fever;
  // 速射の射程: この円の外には届かない
  if (playing && eng.gun === "rapid" && !eng.specialArmed) {
    ctx.beginPath();
    ctx.arc(W / 2 + 30, 508, GUNS.rapid.range, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = BROWN;
    ctx.setLineDash([8, 7]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // 棚: 上面・前面・影帯の3面＋木目と釘
  for (const row of ROWS) {
    ctx.fillStyle = alpha(BLUE, 0.16);
    ctx.fillRect(16, row.plankY + 17, W - 32, 9);
    shape(ctx, BROWN, () => ctx.rect(12, row.plankY, W - 24, 15), 3);
    ctx.fillStyle = alpha(CREAM, 0.18); ctx.fillRect(14, row.plankY + 1, W - 28, 4);
    ctx.strokeStyle = alpha(INK, 0.12); ctx.lineWidth = 2;
    for (const gy of [row.plankY + 7, row.plankY + 10]) {
      ctx.beginPath();
      for (let x = 20; x <= W - 20; x += 18) ctx.lineTo(x, gy + Math.sin(x / 37 + row.plankY) * 1.2);
      ctx.stroke();
    }
  }
  for (const p of eng.prizes) {
    if (p.gone || !p.active) continue;
    const row = ROWS[p.row];
    if (!row) continue;
    const bobY = Math.sin(now / 300 + p.phase) * 2;
    const cy = row.plankY - PRIZES[p.kind].h / 2 + bobY;
    const flashAge = now - p.hitFlashAt;
    const shake = flashAge < 200 ? Math.sin(flashAge / 16) * 3.5 * (1 - flashAge / 200) : 0;
    // 接触影
    ctx.fillStyle = alpha(BLUE, 0.2);
    ctx.beginPath(); ctx.ellipse(p.x, row.plankY - 1, PRIZES[p.kind].w * 0.36, 5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.save();
    // 奥段は僅かに小さく薄く（判定は不変）
    const depth = p.row === 0 ? 0.94 : p.row === 1 ? 0.97 : 1;
    ctx.globalAlpha = p.row === 0 ? 0.93 : p.row === 1 ? 0.97 : 1;
    ctx.translate(p.x + shake, row.plankY);
    ctx.scale(depth, depth);
    ctx.rotate(Math.sin(now / 380 + p.phase) * 0.045 + shake * 0.012);
    ctx.translate(-(p.x + shake), -row.plankY);
    drawPrize(ctx, p.kind, p.x + shake, cy, now);
    ctx.restore();
    if (playing) {
      drawTag(ctx, p, row.plankY, now);
      drawHpPips(ctx, p, row.plankY - PRIZES[p.kind].h / 2, now);
    }
  }
  if (eng.gold && !eng.gold.gone) {
    const gy = goldCenterY(eng.gold.kind) + Math.sin(now / 200) * 4;
    ctx.fillStyle = alpha(BLUE, 0.2);
    ctx.beginPath(); ctx.ellipse(eng.gold.x, ROWS[1].plankY - 1, PRIZES[eng.gold.kind].w * 0.36, 5, 0, 0, Math.PI * 2); ctx.fill();
    drawPrize(ctx, eng.gold.kind, eng.gold.x, gy, now);
    if (playing) {
      drawTag(ctx, eng.gold, ROWS[1].plankY, now);
      drawHpPips(ctx, eng.gold, goldCenterY(eng.gold.kind), now);
    }
  }
  // 棚に残った景品: 横たわって後ろを遮る。片付け直前は小さく揺れる
  for (const pile of eng.piles) {
    const cy = pileCenterY(pile);
    const age = now - pile.bornAt;
    const wob = age > PILE_MS - 1200 ? Math.sin(now / 60) * 2 : 0;
    ctx.fillStyle = alpha(BLUE, 0.22);
    ctx.beginPath(); ctx.ellipse(pile.x, (ROWS[pile.row]?.plankY ?? 432) - 1, PRIZES[pile.kind].w * 0.42, 5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.save();
    ctx.translate(pile.x + wob, cy);
    ctx.rotate(pile.rot);
    ctx.scale(1, 0.78);
    ctx.translate(-pile.x, -cy);
    drawPrize(ctx, pile.kind, pile.x, cy, now);
    ctx.restore();
  }
  // 落ちる景品（棚で跳ねて転がる）
  for (const f of eng.falling) {
    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.rotate(f.rot);
    ctx.translate(-f.x, -f.y);
    drawPrize(ctx, f.kind, f.x, f.y, now);
    ctx.restore();
  }
  // 提灯（屋台の両脇）
  drawLantern(ctx, 34, 96, now, 0, CREAM, "祭", !!eng.gold);
  drawLantern(ctx, W - 34, 96, now, 2.1, CREAM, "的", !!eng.gold);
  // 鳥（タイトルではカウンターの上に立って見える）
  const lift = 0;
  drawBird(ctx, eng, now, playing, lift);
  // カウンター
  shape(ctx, BROWN, () => ctx.rect(0, 520, W, H - 520), 0.01);
  ctx.beginPath();
  ctx.moveTo(0, 520);
  ctx.lineTo(W, 520);
  ctx.lineWidth = 3;
  ctx.strokeStyle = INK;
  ctx.stroke();
  shape(ctx, BROWN, () => ctx.rect(-4, 508, W + 8, 15), 3);
  // カウンター: 木板の継ぎ目・木目と布の折り目
  ctx.save();
  ctx.strokeStyle = alpha(INK, 0.12); ctx.lineWidth = 2;
  for (let x = 52; x < W; x += 52) { ctx.beginPath(); ctx.moveTo(x, 524); ctx.lineTo(x, H); ctx.stroke(); }
  for (const gy of [544, 572]) { ctx.beginPath(); for (let x = 8; x <= W - 8; x += 20) ctx.lineTo(x, gy + Math.sin(x / 41) * 1.4); ctx.stroke(); }
  ctx.fillStyle = alpha(INK, 0.85); ctx.fillRect(118, 523, 154, 8);
  ctx.fillStyle = RED; ctx.fillRect(118, 527, 154, 2);
  ctx.restore();
  // セリフ（成功・失敗・山場で変わる。素の文字）
  if (playing && now < eng.speechUntil && eng.speech) {
    ctx.font = `800 17px ${FONT}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 3;
    ctx.strokeStyle = CREAM;
    ctx.lineJoin = "round";
    ctx.strokeText(eng.speech, 16, 478);
    ctx.fillStyle = INK;
    ctx.fillText(eng.speech, 16, 478);
  }
  // 店主の声（右下。挑発もここ）
  if (playing && now < eng.keeperUntil && eng.keeper) {
    ctx.font = `800 14px ${FONT}`;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 3;
    ctx.strokeStyle = CREAM;
    ctx.lineJoin = "round";
    ctx.strokeText(eng.keeper, W - 16, 478);
    ctx.fillStyle = BROWN;
    ctx.fillText(eng.keeper, W - 16, 478);
  }
  // 銃
  drawGun(ctx, eng, now, lift);
  // コルク
  for (const c of eng.corks) {
    const t = Math.min(1, (now - c.t0) / CORK_MS);
    const x = c.x0 + (c.x1 - c.x0) * t;
    const y = c.y0 + (c.y1 - c.y0) * t - Math.sin(t * Math.PI) * 20;
    for (let i = 1; i <= 5; i++) {
      const tt = Math.max(0, t - i * 0.07);
      ctx.globalAlpha = 0.5 - i * 0.085;
      ctx.fillStyle = c.special ? YELLOW : BROWN;
      ctx.beginPath();
      ctx.arc(
        c.x0 + (c.x1 - c.x0) * tt,
        c.y0 + (c.y1 - c.y0) * tt - Math.sin(tt * Math.PI) * 20,
        4.6 - i * 0.7, 0, Math.PI * 2,
      );
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.atan2(c.y1 - c.y0, c.x1 - c.x0) + t * 5);
    if (c.special) {
      shape(ctx, YELLOW, () => starPath(ctx, 0, 0, 13, now / 90), 2);
    } else {
      shape(ctx, CREAM, () => ctx.rect(-7, -4, 13, 8), 2);
      shape(ctx, RED, () => ctx.rect(3, -4, 4, 8), 2);
    }
    ctx.restore();
  }
  // 着弾点: 狙いから散った先がここ
  for (const im of eng.impacts) {
    const t = (now - im.t0) / 520;
    if (t > 1) continue;
    ctx.globalAlpha = 1 - t;
    ctx.beginPath();
    ctx.arc(im.x, im.y, (im.big ? 12 : 6) + t * (im.big ? 40 : 18), 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = im.hit ? BLUE : BROWN;
    ctx.stroke();
    shape(ctx, im.hit ? YELLOW : CREAM, () => starPath(ctx, im.x, im.y, im.big ? 15 : 8, now / 120), 2);
    // 着弾の放射線
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.3;
      const r0 = (im.big ? 18 : 11) + t * 22;
      ctx.moveTo(im.x + Math.cos(a) * r0, im.y + Math.sin(a) * r0);
      ctx.lineTo(im.x + Math.cos(a) * (r0 + (im.big ? 16 : 10) * (1 - t)), im.y + Math.sin(a) * (r0 + (im.big ? 16 : 10) * (1 - t)));
    }
    ctx.lineWidth = 3; ctx.strokeStyle = im.hit ? BLUE : BROWN; ctx.lineCap = "round"; ctx.stroke();
    ctx.globalAlpha = 1;
  }
  // 粒子
  for (const p of eng.particles) {
    ctx.globalAlpha = Math.max(0, p.life / p.max);
    if (p.star) {
      shape(ctx, p.color, () => starPath(ctx, p.x, p.y, p.size, now / 160), 2);
    } else if (p.confetti) {
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(now / 140 + p.size);
      shape(ctx, p.color, () => ctx.rect(-p.size * 0.7, -p.size * 0.35, p.size * 1.4, p.size * 0.7), 2);
      ctx.restore();
    } else {
      shape(ctx, p.color, circle(ctx, p.x, p.y, p.size), 2);
    }
  }
  ctx.globalAlpha = 1;
  // 点数ポップ
  for (const f of eng.floaters) {
    const t = (now - f.t0) / 850;
    if (t > 1) continue;
    const scale = t < 0.18 ? 0.6 + (t / 0.18) * 0.55 : 1.15 - Math.min(0.15, (t - 0.18) * 0.2);
    ctx.save();
    ctx.translate(f.x, f.y - t * 44);
    ctx.scale(scale, scale);
    ctx.globalAlpha = t > 0.7 ? 1 - (t - 0.7) / 0.3 : 1;
    ctx.font = `800 ${f.big ? 32 : f.small ? 17 : 22}px ${FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 3;
    ctx.strokeStyle = INK;
    ctx.lineJoin = "round";
    ctx.strokeText(f.text, 0, 0);
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, 0, 0);
    ctx.restore();
  }
  ctx.globalAlpha = 1;
  // 紅白幕: 折り目と波裾、ゆっくり揺れる
  const stripeW = W / 10;
  for (let i = 0; i < 10; i++) {
    const x0 = i * stripeW;
    const sway = Math.sin(now / 1100 + i * 0.9) * 0.7;
    // 紙地が主。朱は中央の細い帯だけ、両脇は茶の縁（朱ベタの面積を落とす）
    ctx.fillStyle = CREAM;
    ctx.beginPath();
    ctx.moveTo(x0, 0); ctx.lineTo(x0 + stripeW, 0);
    ctx.lineTo(x0 + stripeW, 40 + sway);
    ctx.quadraticCurveTo(x0 + stripeW / 2, 50 + sway, x0, 40 - sway);
    ctx.closePath(); ctx.fill();
    if (i % 2 === 0) {
      ctx.fillStyle = alpha(RED, 0.42);
      ctx.fillRect(x0 + stripeW * 0.4, 0, stripeW * 0.2, 44 + sway * 0.4);
    }
    ctx.fillStyle = alpha(BROWN, 0.25); ctx.fillRect(x0, 0, 3, 42);
  }
  // 幕の下の梁（茶の面で上部を締める）
  ctx.fillStyle = alpha(BROWN, 0.7); ctx.fillRect(0, 44, W, 4);
  ctx.beginPath();
  for (let x = 0; x <= W; x += 10) ctx.lineTo(x, 45 + Math.sin(x / 19.5 * Math.PI + now / 1100) * 0.8);
  ctx.lineWidth = 2; ctx.strokeStyle = alpha(INK, 0.55); ctx.stroke();
  // 柱: 木目と節
  shape(ctx, alpha(BROWN, 0.8), () => ctx.rect(0, 0, 12, H), 2);
  shape(ctx, alpha(BROWN, 0.8), () => ctx.rect(W - 12, 0, 12, H), 2);
  ctx.save();
  ctx.strokeStyle = alpha(INK, 0.15); ctx.lineWidth = 2;
  for (const px of [4, 8, W - 8, W - 4]) {
    ctx.beginPath();
    for (let y = 8; y <= H - 8; y += 26) ctx.lineTo(px + Math.sin(y / 53 + px) * 1.1, y);
    ctx.stroke();
  }
  for (const [kx, ky] of [[6, 300], [W - 6, 180], [6, 470]] as const) {
    ctx.beginPath(); ctx.ellipse(kx, ky, 3, 5, 0, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();
  // 波の合図バナー（緩和・山場・驚き・最後）
  if (playing && now < eng.bannerUntil && eng.bannerText) {
    const t = Math.min(1, Math.max(0, 1 - (eng.bannerUntil - now) / 1300));
    const scale = t < 0.22 ? 0.5 + (t / 0.22) * 0.65 : 1.15 - (t - 0.22) * 0.2;
    ctx.save();
    ctx.translate(W / 2, 268);
    ctx.rotate(-0.05);
    ctx.scale(scale, scale);
    ctx.font = `800 32px ${FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 3;
    ctx.strokeStyle = CREAM;
    ctx.lineJoin = "round";
    ctx.strokeText(eng.bannerText, 0, 0);
    ctx.fillStyle = INK;
    ctx.fillText(eng.bannerText, 0, 0);
    if (eng.bannerSub) {
      ctx.font = `800 17px ${FONT}`;
      ctx.lineWidth = 3;
      ctx.strokeText(eng.bannerSub, 0, 32);
      ctx.fillStyle = BROWN;
      ctx.fillText(eng.bannerSub, 0, 32);
    }
    ctx.restore();
  }
  // 照準: 破線の円が散布範囲（この中へ散る）。玉込め中は輪が満ちる。
  if (playing && eng.aimInside) {
    const { x, y } = eng.aim;
    const reloading = eng.reloadUntil > now;
    const dist = Math.hypot(x - (W / 2 + 30), y - 508);
    const outOfRange = !eng.specialArmed && dist > GUNS[eng.gun].range;
    const ready = !reloading && (eng.ammo >= GUNS[eng.gun].cost || eng.specialArmed) && !outOfRange;
    const ring = outOfRange || (eng.ammo < GUNS[eng.gun].cost && !eng.specialArmed) ? RED : ready || eng.specialArmed ? BLUE : BROWN;
    if (!eng.specialArmed) {
      ctx.beginPath();
      ctx.arc(x, y, Math.max(7, spreadAt(eng.gun, dist)), 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = outOfRange ? RED : BLUE;
      ctx.setLineDash([6, 5]);
      ctx.lineDashOffset = -now / 60;
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      shape(ctx, YELLOW, () => starPath(ctx, x, y, 30 + Math.sin(now / 130) * 3, now / 300), 3);
    }
    ctx.beginPath();
    ctx.arc(x, y, 22, 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = ring;
    ctx.stroke();
    if (reloading) {
      const ratio = 1 - (eng.reloadUntil - now) / Math.max(1, eng.reloadMs);
      ctx.beginPath();
      ctx.arc(x, y, 22, -Math.PI / 2, -Math.PI / 2 + ratio * Math.PI * 2);
      ctx.lineWidth = 3;
      ctx.strokeStyle = BLUE;
      ctx.lineCap = "round";
      ctx.stroke();
    }
    ctx.beginPath();
    for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]] as const) {
      ctx.moveTo(x + dx * 27, y + dy * 27);
      ctx.lineTo(x + dx * 35, y + dy * 35);
    }
    ctx.lineWidth = 3;
    ctx.strokeStyle = ring;
    ctx.stroke();
    if (outOfRange) {
      ctx.font = `800 14px ${FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineWidth = 3;
      ctx.strokeStyle = INK;
      ctx.lineJoin = "round";
      ctx.strokeText("届かない", x, y - 42);
      ctx.fillStyle = CREAM;
      ctx.fillText("届かない", x, y - 42);
    } else if (eng.ammo < GUNS[eng.gun].cost && !eng.specialArmed) {
      ctx.beginPath();
      ctx.moveTo(x - 9, y - 9);
      ctx.lineTo(x + 9, y + 9);
      ctx.moveTo(x + 9, y - 9);
      ctx.lineTo(x - 9, y + 9);
      ctx.lineWidth = 3;
      ctx.strokeStyle = RED;
      ctx.lineCap = "round";
      ctx.stroke();
    } else {
      shape(ctx, ring, circle(ctx, x, y, 3), 2);
    }
  }
  ctx.restore();
}

// ---- あそびかたの絵: 操作は3手順だけ（狙う→タップで撃つ→玉込めを待つ） ----
function HowToIcons() {
  const item = "flex min-w-0 flex-1 flex-col items-center gap-1 text-center";
  const label = "whitespace-nowrap text-[14px] font-extrabold leading-[1.5] text-[var(--ink)]";
  return (
    <div>
      <div className="flex w-full items-start gap-1" role="list" aria-label="あそびかた。1狙う、2撃つ、3玉込め">
        <div className={item} role="listitem">
          <svg width="54" height="47" viewBox="0 0 46 40" aria-hidden="true">
            <circle cx="20" cy="17" r="11" fill="none" stroke={BLUE} strokeWidth="3" />
            <circle cx="20" cy="17" r="3" fill={RED} />
            <path d="M20 1v7M20 26v7M4 17h7M29 17h7" stroke={BLUE} strokeWidth="3" strokeLinecap="round" />
            <path d="M34 38 L28 24 L33 26 L36 21 L39 25 L42 22 L43 34 Q43 39 38 39 Z" fill={CREAM} stroke={INK} strokeWidth="2" strokeLinejoin="round" />
          </svg>
          <span className={label}>1 狙う</span>
        </div>
        <div className={item} role="listitem">
          <svg width="54" height="47" viewBox="0 0 46 40" aria-hidden="true">
            <path d="M4 34 Q22 8 40 12" fill="none" stroke={BROWN} strokeWidth="3" strokeDasharray="1 7" strokeLinecap="round" />
            <g transform="rotate(14 36 13)">
              <rect x="28" y="9" width="14" height="8" rx="2" fill={CREAM} stroke={INK} strokeWidth="2" />
              <rect x="38" y="9" width="5" height="8" fill={RED} stroke={INK} strokeWidth="2" />
            </g>
            <circle cx="8" cy="33" r="6" fill={BLUE} stroke={INK} strokeWidth="2" />
            <path d="M12 30 L22 24" stroke={INK} strokeWidth="3" strokeLinecap="round" />
          </svg>
          <span className={label}>2 撃つ</span>
        </div>
        <div className={item} role="listitem">
          <svg width="54" height="47" viewBox="0 0 46 40" aria-hidden="true">
            <path d="M36 8 A15 15 0 1 0 38 24" fill="none" stroke={BROWN} strokeWidth="3" strokeLinecap="round" />
            <path d="M38 2 L37 10 L30 6 Z" fill={BROWN} />
            <rect x="16" y="15" width="14" height="8" rx="2" fill={CREAM} stroke={INK} strokeWidth="2" />
            <rect x="26" y="15" width="5" height="8" fill={RED} stroke={INK} strokeWidth="2" />
          </svg>
          <span className={label}>3 玉込め</span>
        </div>
      </div>
    </div>
  );
}

type Screen = "title" | "play" | "result";
interface Hud {
  sec: number; ratio: number; score: number; combo: number; fever: boolean;
  ammo: number; reloadRatio: number; phase: Phase; emergency: boolean;
  gun: GunKind; gauge: number; armed: boolean; notice: string; buyCost: number;
}
interface ResultData { score: number; hits: number; shots: number; downs: number; kinds: PrizeKind[]; bought: number; fresh: PrizeKind[]; chains: number }
const freshHud = (): Hud => ({
  sec: 60, ratio: 1, score: 0, combo: 0, fever: false,
  ammo: INITIAL_AMMO, reloadRatio: 1, phase: "intro", emergency: false,
  gun: "standard", gauge: SPECIAL_START, armed: false, notice: "", buyCost: BUY_COST,
});

export function App() {
  const queryClient = useQueryClient();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const engRef = useRef<Engine>(freshEngine(performance.now()));
  const screenRef = useRef<Screen>("title");
  const audioRef = useRef<AudioContext | null>(null);
  const mutedRef = useRef(false);
  const savedRef = useRef(false);
  // 押さえている指を全部覚える（二本指・置き直しで取りこぼさない）
  const pointersRef = useRef(new Map<number, { downX: number; downY: number }>());
  // 画面遷移ボタンの二度押しがステージへの誤射にならないようにする
  const suppressRef = useRef<{ until: number; x: number; y: number; kind: "ghost" | "title" } | null>(null);
  const clearPointers = () => pointersRef.current.clear();

  const [screen, setScreenState] = useState<Screen>("title");
  const [hud, setHud] = useState<Hud>(freshHud);
  const [result, setResult] = useState<ResultData | null>(null);
  const [isRecord, setIsRecord] = useState(false);
  const [muted, setMuted] = useState(false);
  const [stageSize, setStageSize] = useState({ w: W, h: H });
  const [selfTestOk, setSelfTestOk] = useState(false);
  const [zukan, setZukan] = useState<Zukan>(() => {
    try { return JSON.parse(localStorage.getItem("shateki-zukan") ?? "{}") as Zukan; } catch { return {}; }
  });
  const [copied, setCopied] = useState(false);
  const [localBest, setLocalBest] = useState<number>(() => {
    try {
      return Number(localStorage.getItem("shateki-best") ?? 0) || 0;
    } catch {
      return 0;
    }
  });

  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const best = Math.max(localBest, bestQuery.data?.best ?? 0);

  const saveScore = useMutation({
    mutationFn: (r: ResultData) => api.saveScore({ score: r.score, hits: r.hits, shots: r.shots }),
    onSuccess: (data) => {
      setIsRecord((prev) => prev || data.isRecord);
      setLocalBest((prev) => Math.max(prev, data.best));
      try {
        localStorage.setItem("shateki-best", String(data.best));
      } catch {
        /* 保存できなくても遊べる */
      }
      void queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: () => {},
  });
  const saveRef = useRef(saveScore.mutate);
  saveRef.current = saveScore.mutate;

  const setScreen = (s: Screen) => {
    screenRef.current = s;
    setScreenState(s);
  };

  // ---- 音 ----
  const ensureAudio = () => {
    if (!audioRef.current) {
      try {
        audioRef.current = new AudioContext();
      } catch {
        audioRef.current = null;
      }
    }
    if (audioRef.current?.state === "suspended") void audioRef.current.resume();
  };
  const tone = (freq: number, dur: number, type: OscillatorType, vol: number, slideTo?: number, delay = 0) => {
    const ac = audioRef.current;
    if (!ac || mutedRef.current) return;
    const t0 = ac.currentTime + delay;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(gain).connect(ac.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  };
  const noise = (dur: number, vol: number, freq: number, delay = 0) => {
    const ac = audioRef.current;
    if (!ac || mutedRef.current) return;
    const t0 = ac.currentTime + delay;
    const len = Math.max(1, Math.floor(ac.sampleRate * dur));
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ac.createBufferSource();
    src.buffer = buf;
    const filter = ac.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = freq;
    const gain = ac.createGain();
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(filter).connect(gain).connect(ac.destination);
    src.start(t0);
  };
  const sfx = {
    // コルク銃: 破裂音＋低い「ポン」
    shoot: () => { noise(0.08, 0.22, 1900); tone(540, 0.11, "square", 0.11, 150); tone(175, 0.14, "sine", 0.2, 68); },
    hit: (combo: number) => {
      noise(0.05, 0.14, 950);
      const base = 620 + Math.min(combo, 8) * 55;
      tone(base, 0.09, "sine", 0.18);
      tone(base * 1.5, 0.15, "sine", 0.18, undefined, 0.06);
    },
    // 景品が落ちる決着音（大物は大きく）
    down: (big: boolean) => {
      noise(0.1, big ? 0.26 : 0.15, 800);
      tone(big ? 130 : 170, 0.2, "sine", big ? 0.3 : 0.18, 60);
      const notes = big ? [784, 988, 1175, 1568] : [784, 1175];
      notes.forEach((f, i) => tone(f, 0.18, "sine", big ? 0.16 : 0.11, undefined, 0.05 + i * 0.07));
      tone(920, 0.22, "sine", 0.05, 320, 0.04); // 落ちる笛
    },
    // 棚で跳ねて転がる音
    bounce: () => { noise(0.05, 0.1, 700); tone(150, 0.09, "triangle", 0.13, 82); },
    miss: () => { noise(0.05, 0.1, 650); tone(205, 0.11, "triangle", 0.16, 115); },
    dry: () => { noise(0.03, 0.08, 2400); tone(260, 0.06, "square", 0.08, 170); },
    thud: () => { noise(0.06, 0.16, 750); tone(185, 0.12, "triangle", 0.2, 105); tone(520, 0.06, "sine", 0.08); },
    switchGun: () => { tone(420, 0.05, "square", 0.06); tone(640, 0.07, "square", 0.06, undefined, 0.06); },
    special: () => { tone(220, 0.35, "sawtooth", 0.1, 1320); tone(1568, 0.25, "sine", 0.12, undefined, 0.12); },
    regen: () => tone(660, 0.09, "sine", 0.05, 880),
    loaded: () => tone(980, 0.05, "sine", 0.07),
    buy: () => {
      tone(1175, 0.09, "square", 0.06);
      tone(1568, 0.14, "square", 0.06, undefined, 0.07);
    },
    drum: (strong: boolean) => tone(strong ? 82 : 110, 0.16, "sine", strong ? 0.22 : 0.12, 55),
    ka: () => tone(1800, 0.03, "square", 0.025),
    melody: (freq: number) => tone(freq, 0.18, "triangle", 0.045),
    wind: () => tone(320, 0.7, "sine", 0.08, 880),
    sparkle: () => [1319, 1568, 2093].forEach((f, i) => tone(f, 0.14, "sine", 0.09, undefined, i * 0.07)),
    phase: (up: boolean) => {
      if (up) [392, 523, 659].forEach((f, i) => tone(f, 0.16, "square", 0.06, undefined, i * 0.09));
      else [659, 523].forEach((f, i) => tone(f, 0.22, "sine", 0.08, undefined, i * 0.14));
    },
    fever: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.16, "square", 0.07, undefined, i * 0.09)),
    tick: () => tone(880, 0.06, "sine", 0.08),
    start: () => {
      tone(784, 0.12, "square", 0.07);
      tone(1047, 0.2, "square", 0.07, undefined, 0.11);
    },
    end: () => [659, 784, 1047].forEach((f, i) => tone(f, 0.22, "sine", 0.14, undefined, i * 0.14)),
  };
  const sfxRef = useRef(sfx);
  sfxRef.current = sfx;

  // ---- ゲーム進行 ----
  const burst = (eng: Engine, x: number, y: number, n: number) => {
    const colors = [YELLOW, BLUE, CREAM, BROWN, YELLOW, BLUE, RED, CREAM];
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 60 + Math.random() * 190;
      eng.particles.push({
        x, y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 90,
        life: 0.55 + Math.random() * 0.4,
        max: 0.9,
        color: colors[i % colors.length] ?? YELLOW,
        size: 5 + Math.random() * 6,
        star: i % 3 === 0, confetti: i % 3 === 1,
      });
    }
  };

  const gainGauge = (eng: Engine, n: number, now: number) => {
    const before = eng.specialGauge;
    eng.specialGauge = Math.min(SPECIAL_MAX, eng.specialGauge + n);
    if (before < SPECIAL_MAX && eng.specialGauge >= SPECIAL_MAX) {
      eng.floaters.push({ x: W / 2, y: 452, text: "必殺！", color: YELLOW, t0: now });
      sfxRef.current.sparkle();
    }
  };

  // 1体にダメージ。倒れたら true。倒れなければHPが減って揺れるだけ。
  const applyDamage = (eng: Engine, prize: Prize, dmg: number, now: number, fever: boolean, dirX = 1): boolean => {
    const row = ROWS[prize.row] ?? ROWS[1];
    const isSpecial = prize.kind === "gold" || prize.kind === "goldbear";
    const cy = isSpecial ? goldCenterY(prize.kind) : row.plankY - PRIZES[prize.kind].h / 2;
    prize.hp -= dmg;
    prize.lastHitAt = now;
    prize.regenAt = now + RECOVER_MS;
    prize.hitFlashAt = now;
    if (prize.hp > 0) {
      // 頻出の非決着は小さく: 少しノックバックして揺れるだけ
      prize.x = Math.max(24, Math.min(W - 24, prize.x + dirX * 5));
      eng.score += 15;
      burst(eng, prize.x, cy, 5);
      eng.floaters.push({
        x: prize.x, y: cy - PRIZES[prize.kind].h / 2 - 26,
        text: `+15 HP${prize.hp}`, color: CREAM, t0: now, small: true,
      });
      notice(eng, `あとHP${prize.hp}`, now, 1500);
      sfxRef.current.thud();
      return false;
    }
    const pts = PRIZES[prize.kind].pts * (fever ? 2 : 1);
    eng.score += pts;
    eng.downs += 1;
    eng.downKinds.push(prize.kind);
    say(eng, "happy", prize.kind === "goldbear" ? "大物きたー！" : prize.kind === "gold" ? "金の星！" : "落ちた！", now);
    const back = ammoReturn(prize.kind);
    if (back > 0) eng.ammo = Math.min(MAX_AMMO, eng.ammo + back);
    const isBig = prize.kind === "bear" || prize.kind === "cake" || prize.kind === "goldbear";
    // 決着だけヒットストップ＋シェイク（小物はなし）
    if (isBig || prize.kind === "gold") {
      eng.hitStopUntil = now + (prize.kind === "goldbear" ? 135 : prize.kind === "gold" ? 95 : prize.kind === "bear" ? 75 : 50);
      eng.shakeUntil = now + 240;
      eng.shakeMag = prize.kind === "goldbear" ? 6 : prize.kind === "gold" ? 4.5 : prize.kind === "bear" ? 3.5 : 2.2;
    }
    if (prize.kind === "goldbear") keeperSay(eng, "大物きた！まいど！", now, true);
    else if (prize.kind === "gold") keeperSay(eng, "金の星、まいど！", now, true);
    else if (prize.kind === "bear") keeperSay(eng, "クマ落とした！まいど", now);
    // 棚から跳ねて転がり落ちる
    eng.falling.push({
      kind: prize.kind, x: prize.x, y: cy,
      vx: dirX * (isBig ? 46 + Math.random() * 36 : 78 + Math.random() * 60),
      vy: isBig ? -125 : -165,
      rot: 0, vr: dirX * (2.2 + Math.random() * 2),
      floorY: (isSpecial ? ROWS[1].plankY : row.plankY) - PRIZES[prize.kind].h * 0.32,
      bornAt: now, bounces: 0,
      row: isSpecial ? 1 : prize.row,
      settle: !isSpecial, // 落ちた景品は棚に残って次を遮る。金だけは消える
      chain: false, landed: false,
    });
    burst(eng, prize.x, cy, prize.kind === "goldbear" ? 42 : prize.kind === "gold" ? 30 : isBig ? 22 : 12);
    eng.floaters.push({
      x: prize.x, y: cy - PRIZES[prize.kind].h / 2 - 8,
      text: `+${pts}`, color: fever ? YELLOW : CREAM, t0: now, big: isBig || prize.kind === "gold",
    });
    if (back > 0) {
      eng.floaters.push({
        x: prize.x, y: cy - PRIZES[prize.kind].h / 2 + 16,
        text: `たま +${back}`, color: YELLOW, t0: now, small: true,
      });
    }
    prize.gone = true;
    prize.respawnAt = now + respawnDelayFor(eng.phase);
    if (isSpecial) {
      eng.gold = null;
      sfxRef.current.sparkle();
    }
    sfxRef.current.down(isBig || prize.kind === "gold");
    if (!isBig && prize.kind !== "gold") sfxRef.current.hit(eng.combo);
    return true;
  };

  // 棚に残った景品を撃ち落とす。下の棚へ落ちて、重なれば連鎖する
  const knockPile = (eng: Engine, pile: Pile, dirX: number, now: number) => {
    eng.piles = eng.piles.filter((q) => q !== pile);
    const nextRow = Math.min(2, pile.row + 1);
    eng.falling.push({
      kind: pile.kind, x: pile.x, y: pileCenterY(pile),
      vx: dirX * 42, vy: -105, rot: pile.rot, vr: dirX * 3.2,
      floorY: (ROWS[nextRow]?.plankY ?? 432) - PRIZES[pile.kind].h * 0.32,
      bornAt: now, bounces: 0,
      row: nextRow, settle: pile.row < 2, chain: pile.row < 2, landed: false,
    });
    eng.score += 10;
    eng.floaters.push({ x: pile.x, y: pileCenterY(pile) - 34, text: "どけた +10", color: CREAM, t0: now, small: true });
    keeperSay(eng, pile.row < 2 ? "下に落ちるよ！" : "まいど、片付けた", now);
    sfxRef.current.thud();
  };

  const resolveShot = (eng: Engine, cork: Cork, now: number) => {
    const fever = now < eng.feverUntil;
    if (cork.pile && eng.piles.includes(cork.pile)) {
      eng.hits += 1;
      eng.combo += 1;
      eng.maxCombo = Math.max(eng.maxCombo, eng.combo);
      eng.impacts.push({ x: cork.x1, y: cork.y1, t0: now, hit: true });
      knockPile(eng, cork.pile, Math.sign(cork.x1 - cork.x0) || 1, now);
      gainGauge(eng, 6, now);
      return;
    }
    let targets: Prize[];
    if (cork.special) {
      targets = cork.targets.filter((t) => !t.gone && t.active);
    } else {
      // 狙った景品が先の弾で倒れていたら、着弾点にある景品に当たり直す
      const alive = cork.target && !cork.target.gone
        ? cork.target
        : pickHitTarget(eng.prizes, eng.gold, cork.x1, cork.y1);
      targets = alive ? [alive] : [];
    }
    if (targets.length === 0) {
      eng.impacts.push({ x: cork.x1, y: cork.y1, t0: now, hit: false });
      eng.combo = 0;
      say(eng, "sad", "くやしい…", now, 1300);
      notice(eng, "外した", now);
      keeperSay(eng, "おしい！あと少し", now);
      gainGauge(eng, 4, now);
      for (let i = 0; i < 5; i++) {
        eng.particles.push({
          x: cork.x1, y: cork.y1,
          vx: (Math.random() - 0.5) * 70,
          vy: -20 - Math.random() * 50,
          life: 0.35, max: 0.35, color: CREAM, size: 4 + Math.random() * 3, star: false,
        });
      }
      sfxRef.current.miss();
      return;
    }
    eng.hits += 1;
    eng.combo += targets.length;
    eng.maxCombo = Math.max(eng.maxCombo, eng.combo);
    let downs = 0;
    let bigDown = false;
    const dirX = Math.sign(cork.x1 - cork.x0) || 1;
    for (const t of targets) {
      const wasBig = t.kind !== "duck" && t.kind !== "candy" && t.kind !== "wand";
      if (applyDamage(eng, t, cork.dmg, now, fever, dirX)) {
        downs += 1;
        if (wasBig) bigDown = true;
      }
    }
    eng.impacts.push({ x: cork.x1, y: cork.y1, t0: now, hit: true, big: bigDown });
    gainGauge(eng, 9 + downs * 7, now);
    if (fever) {
      eng.feverUntil = Math.min(now + FEVER_MS, eng.feverUntil + 450);
    } else if (eng.combo >= FEVER_HITS) {
      eng.combo = 0;
      eng.feverUntil = now + FEVER_MS;
      showBanner(eng, "フィーバー！", "×2", now, 1100);
      if (!eng.gold) eng.goldRespawnAt = now + 250;
      sfxRef.current.fever();
    }
  };

  const finishGame = () => {
    const eng = engRef.current;
    if (eng.finished) return;
    eng.finished = true;
    eng.pending = null;
    clearPointers();
    const merged = mergeZukan(zukan, eng.downKinds);
    setZukan(merged.zukan);
    try { localStorage.setItem("shateki-zukan", JSON.stringify(merged.zukan)); } catch { /* noop */ }
    setCopied(false);
    const data: ResultData = { score: eng.score, hits: eng.hits, shots: eng.shots, downs: eng.downs, kinds: [...eng.downKinds], bought: eng.boughtAmmo, fresh: merged.fresh, chains: eng.chains };
    setResult(data);
    setIsRecord(data.score > best && best > 0);
    setScreen("result");
    sfxRef.current.end();
    burst(eng, W / 2 - 90, 240, 22);
    burst(eng, W / 2 + 90, 240, 22);
    if (!savedRef.current) {
      savedRef.current = true;
      if (data.score > localBest) {
        setLocalBest(data.score);
        try {
          localStorage.setItem("shateki-best", String(data.score));
        } catch {
          /* noop */
        }
      }
      saveRef.current(data);
    }
  };
  const finishRef = useRef(finishGame);
  finishRef.current = finishGame;

  const startGame = (e?: React.MouseEvent) => {
    // 「タイトルへ」の二度押しがそのままスタートを押してしまわないようにする
    const sup = suppressRef.current;
    if (
      e && sup?.kind === "title" && performance.now() < sup.until &&
      Math.hypot(e.clientX - sup.x, e.clientY - sup.y) < 100
    ) return;
    clearPointers();
    saveScore.reset();
    ensureAudio();
    engRef.current = freshEngine(engRef.current.now);
    savedRef.current = false;
    setResult(null);
    setHud(freshHud());
    setScreen("play");
    sfxRef.current.start();
  };

  const toTitle = () => {
    clearPointers();
    saveScore.reset();
    engRef.current = freshEngine(engRef.current.now);
    setScreen("title");
  };

  const noteButtonPress = (kind: "ghost" | "title") => (e: React.PointerEvent) => {
    suppressRef.current = { until: performance.now() + 450, x: e.clientX, y: e.clientY, kind };
  };

  const shoot = (x: number, y: number, queued?: { target: Prize | null }) => {
    const eng = engRef.current;
    const now = eng.now;
    if (screenRef.current !== "play" || eng.finished) return;
    const { x: tx, y: ty } = clampAim(x, y);
    eng.aim = { x: tx, y: ty };
    eng.aimInside = true;
    const gun = GUNS[eng.gun];
    const special = eng.specialArmed;
    if (!special && eng.ammo < gun.cost) {
      // 弾切れ（狙撃は2発必要）: 撃てない。買うか、おまけをもらうか。
      if (now - eng.lastDryAt > 350) {
        eng.lastDryAt = now;
        sfxRef.current.dry();
        keeperSay(eng, eng.ammo === 0 ? "弾を買ってね" : "その銃は弾がいるよ", now);
        notice(eng, eng.ammo === 0 ? "弾切れ" : `弾${gun.cost}発いる`, now, 2200);
      }
      return;
    }
    if (!queued && now < eng.reloadUntil) {
      // 玉込め中は連射できない。完了直前のタップだけ1発予約する。
      if (eng.reloadUntil - now <= BUFFER_MS) {
        eng.pending = { x: tx, y: ty, target: null, at: now };
      } else if (now - eng.lastDryAt > 350) {
        eng.lastDryAt = now;
        sfxRef.current.dry();
        notice(eng, "玉込め中", now, 1200);
      }
      return;
    }
    eng.lastShotAt = now;
    eng.reloadMs = special ? 1100 : gun.reloadMs;
    eng.reloadUntil = now + eng.reloadMs;
    eng.wasReloading = true;
    const pivotX = W / 2 + 30;
    const pivotY = 508;
    eng.gunAngle = Math.max(-2.8, Math.min(-0.3, Math.atan2(ty - pivotY, tx - pivotX)));
    const m = muzzle(eng);
    const dist = Math.hypot(tx - pivotX, ty - pivotY);
    let ix = tx;
    let iy = ty;
    let targets: Prize[] = [];
    let target: Prize | null = null;
    let pileHit: Pile | null = null;
    if (special) {
      eng.specialArmed = false;
      eng.specialGauge = 0;
      // 狙点の先まで貫く
      const ex = pivotX + ((tx - pivotX) / (dist || 1)) * 620;
      const ey = pivotY + ((ty - pivotY) / (dist || 1)) * 620;
      targets = pierceTargets(eng.prizes, eng.gold, m.x, m.y, ex, ey);
      sfxRef.current.special();
    } else {
      eng.ammo -= gun.cost;
      // 射程の外は手前に落ちる
      if (dist > gun.range) {
        ix = pivotX + ((tx - pivotX) / dist) * gun.range;
        iy = pivotY + ((ty - pivotY) / dist) * gun.range;
        notice(eng, "届かない", now);
      }
      // ブレ: 狙点から散る。遠いほど大きく散る。
      const off = scatterOffset(spreadAt(eng.gun, Math.min(dist, gun.range)), Math.random);
      ix += off.x;
      iy += off.y;
      target = pickHitTarget(eng.prizes, eng.gold, ix, iy);
      // 棚に残った景品が手前で弾を受ける（必殺だけ貫通する）
      pileHit = pickPile(eng.piles, ix, iy);
      if (pileHit) target = null;
      sfxRef.current.shoot();
    }
    eng.corks.push({
      x0: m.x, y0: m.y, x1: ix, y1: iy, t0: now,
      target, targets, dmg: special ? SPECIAL_DMG : gun.dmg, special,
      pile: pileHit,
    });
    eng.shots += 1;
    eng.recoil = 1;
    // 銃口の煙（コルク銃の手触り）
    for (let i = 0; i < 7; i++) {
      const a = eng.gunAngle + (Math.random() - 0.5) * 0.7;
      const sp = 55 + Math.random() * 110;
      eng.particles.push({
        x: m.x, y: m.y,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 26,
        life: 0.4 + Math.random() * 0.25, max: 0.65,
        color: CREAM, size: 3.5 + Math.random() * 4, star: false,
      });
    }
  };

  // 銃の持ち替え（少し時間がかかる）
  const switchGun = (kind: GunKind) => {
    const eng = engRef.current;
    if (screenRef.current !== "play" || eng.finished || eng.gun === kind) return;
    ensureAudio();
    eng.gun = kind;
    eng.pending = null;
    const until = eng.now + SWITCH_MS;
    if (until > eng.reloadUntil) {
      eng.reloadUntil = until;
      eng.reloadMs = SWITCH_MS;
      eng.wasReloading = true;
    }
    notice(eng, "持ち替え中", eng.now, SWITCH_MS + 350);
    sfxRef.current.switchGun();
  };

  // 必殺弾を装填する（次の1発が貫通弾になる）
  const armSpecial = () => {
    const eng = engRef.current;
    if (screenRef.current !== "play" || eng.finished) return;
    ensureAudio();
    if (eng.specialArmed) return;
    if (eng.specialGauge >= SPECIAL_MAX) {
      eng.specialArmed = true;
      sfxRef.current.sparkle();
    } else {
      notice(eng, `必殺 あと${Math.ceil(SPECIAL_MAX - eng.specialGauge)}%`, eng.now, 1800);
      sfxRef.current.dry();
    }
  };

  // 弾を買う（得点と引き換え）。買えないほど困ったら屋台のおまけ。
  const buyAmmo = () => {
    const eng = engRef.current;
    if (screenRef.current !== "play" || eng.finished) return;
    ensureAudio();
    const cost = buyCostFor(eng.buyCount);
    if (eng.ammo <= 0 && eng.score < cost) {
      eng.ammo = EMERGENCY_AMMO;
      eng.emergencyCount += 1;
      eng.floaters.push({ x: W / 2, y: 452, text: `+${EMERGENCY_AMMO}発`, color: YELLOW, t0: eng.now });
      keeperSay(eng, "おまけだよ、がんばって", eng.now, true);
      sfxRef.current.buy();
      return;
    }
    if (eng.ammo >= MAX_AMMO) {
      notice(eng, "たま満タン", eng.now, 1600);
      sfxRef.current.dry();
      return;
    }
    if (eng.score < cost) {
      notice(eng, `あと${cost - eng.score}点`, eng.now, 2000);
      sfxRef.current.dry();
      return;
    }
    eng.score -= cost;
    eng.buyCount += 1;
    eng.ammo = Math.min(MAX_AMMO, eng.ammo + BUY_AMMO);
    eng.boughtAmmo += BUY_AMMO;
    eng.floaters.push({ x: W / 2, y: 452, text: `+${BUY_AMMO}発`, color: YELLOW, t0: eng.now });
    keeperSay(eng, eng.buyCount >= 2 ? "次は値上がりだよ" : "まいど！弾どうぞ", eng.now, true);
    sfxRef.current.buy();
  };

  const shootRef = useRef(shoot);
  shootRef.current = shoot;

  // ---- メインループ ----
  useEffect(() => {
    let raf = 0;
    let last = 0;
    let lastHudKey = "";
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      // ゲーム内の時刻はフレーム時刻に一本化する（performance.now と混ぜない）
      engRef.current.now = now;
      const rawGap = last === 0 ? 0 : now - last;
      const dt = Math.max(0, Math.min(0.05, rawGap / 1000));
      last = now;
      const eng = engRef.current;
      const screenNow = screenRef.current;
      const playing = screenNow === "play";
      // タブ非表示・一時停止でフレームが止まった分は、タイマーも止める。
      // 1フレームで進むゲーム時間は dt（最大50ms）とそろえる。
      const excess = rawGap - dt * 1000;
      if (excess > 0) {
        eng.startedAt += excess;
        if (eng.feverUntil > 0) eng.feverUntil += excess;
        if (eng.bannerUntil > 0) eng.bannerUntil += excess;
        eng.lastShotAt += excess;
        if (eng.reloadUntil > 0) eng.reloadUntil += excess;
        if (eng.nextBeatAt > 0) eng.nextBeatAt += excess;
        eng.goldRespawnAt += excess;
        if (eng.pending) eng.pending.at += excess;
        for (const p of eng.prizes) {
          if (p.gone) p.respawnAt += excess;
          p.lastHitAt += excess;
          p.regenAt += excess;
          p.hitFlashAt += excess;
        }
        if (eng.gold) {
          eng.gold.lastHitAt += excess;
          eng.gold.regenAt += excess;
          eng.gold.hitFlashAt += excess;
        }
        if (eng.hitStopUntil > 0) eng.hitStopUntil += excess;
        if (eng.shakeUntil > 0) eng.shakeUntil += excess;
        if (eng.keeperUntil > 0) eng.keeperUntil += excess;
        if (eng.speechUntil > 0) eng.speechUntil += excess;
        if (eng.moodUntil > 0) eng.moodUntil += excess;
        eng.lastKeeperAt += excess;
        for (const f of eng.falling) f.bornAt += excess;
        for (const q of eng.piles) { q.bornAt += excess; q.wobbleAt += excess; }
        for (const c of eng.corks) c.t0 += excess;
        for (const f of eng.floaters) f.t0 += excess;
        for (const im of eng.impacts) im.t0 += excess;
      }
      // 予約した1発を玉込め完了に撃つ（長押し連射はしない）
      if (playing && eng.pending && now >= eng.reloadUntil) {
        const p = eng.pending;
        eng.pending = null;
        if (now - p.at <= BUFFER_MS + 120) shootRef.current(p.x, p.y, { target: p.target });
      }
      // 玉込め完了の合図
      if (playing && eng.wasReloading && now >= eng.reloadUntil) {
        eng.wasReloading = false;
        if (eng.ammo >= GUNS[eng.gun].cost || eng.specialArmed) sfxRef.current.loaded();
      }
      const elapsed = now - eng.startedAt;
      const phase = playing ? phaseFor(elapsed) : eng.phase;
      const phaseStart = phase === "intro" ? 0 : phase === "relax" ? 15_000 : phase === "climax" ? 30_000 : 50_000;
      const phaseLen = phase === "climax" ? 20_000 : phase === "final" ? 10_000 : 15_000;
      const phaseRatio = Math.min(1, Math.max(0, (elapsed - phaseStart) / phaseLen));
      const speedFactor = playing ? speedFactorFor(phase, phaseRatio) : 0.55;
      const moveDt = playing && now < eng.hitStopUntil ? 0 : dt;
      const fever = playing && now < eng.feverUntil;

      // ---- 時間の波と驚きの波 ----
      if (playing && !eng.finished) {
        if (phase !== eng.phase) {
          eng.phase = phase;
          if (phase === "relax") {
            showBanner(eng, "ひとやすみ", "", now);
            keeperSay(eng, "大物はゆっくり狙ってね", now, true);
            say(eng, "calm", "", now, 2400);
            sfxRef.current.phase(false);
          } else if (phase === "climax") {
            showBanner(eng, "山場！", "", now);
            keeperSay(eng, "山場だよ！小物は1発！", now, true);
            say(eng, "tense", "", now, 2400);
            sfxRef.current.phase(true);
            // 棚が増える（密度の波）
            for (const p of eng.prizes) {
              if (!p.active) {
                p.active = true;
                p.gone = false;
                const row = ROWS[p.row];
                p.x = row && row.dir * eng.dirFlip > 0 ? -55 : W + 55;
                p.kind = pickKind("climax", Math.random);
                p.hp = p.maxHp = hpFor(p.kind, p.row);
              }
            }
          } else if (phase === "final") {
            showBanner(eng, "ラスト10秒！", "", now);
            keeperSay(eng, "最後の金だよ。弾、足りる？", now, true);
            say(eng, "tense", "", now, 2600);
            sfxRef.current.phase(true);
            sfxRef.current.drum(true);
          }
        }
        const spawnGold = (kind: PrizeKind) => {
          const dir = eng.fired.size % 2 === 0 ? -1 : 1;
          const ghp = hpFor(kind, 1);
          eng.gold = {
            row: 1, x: dir < 0 ? W + 50 : -50, kind,
            gone: false, respawnAt: 0, phase: 0, slot: 0, active: true, dir,
            hp: ghp, maxHp: ghp, lastHitAt: 0, regenAt: 0, hitFlashAt: 0,
          };
          keeperSay(eng, kind === "goldbear" ? "金のクマだよ！大物！" : "金の星！1発で300点", now, true);
        };
        const once = (key: string, atMs: number, fn: () => void) => {
          if (elapsed >= atMs && !eng.fired.has(key)) {
            eng.fired.add(key);
            fn();
          }
        };
        once("gold20", 20_000, () => { if (!eng.gold) { spawnGold("gold"); sfxRef.current.sparkle(); } });
        once("gold34", 34_000, () => { if (!eng.gold) { spawnGold("gold"); sfxRef.current.sparkle(); } });
        // 驚き: 風向きが変わって全棚が逆向きに
        once("wind", 37_500, () => {
          eng.dirFlip *= -1;
          showBanner(eng, "風向き逆転！", "", now);
          sfxRef.current.wind();
          for (let i = 0; i < 26; i++) {
            eng.particles.push({
              x: eng.dirFlip > 0 ? -10 : W + 10,
              y: 90 + Math.random() * 380,
              vx: eng.dirFlip * (260 + Math.random() * 220),
              vy: (Math.random() - 0.5) * 30,
              life: 1.1, max: 1.1, color: CREAM, size: 3.5, star: false,
            });
          }
        });
        // 驚き: 逆転ボーナス（点が伸びていないほど大きな的）
        once("comeback", 43_000, () => {
          if (eng.score < 1100) {
            spawnGold("goldbear");
            showBanner(eng, "逆転チャンス！", "600点", now);
          } else if (!eng.gold) {
            spawnGold("gold");
            showBanner(eng, "金の星！", "300点", now);
          }
          sfxRef.current.sparkle();
        });
        // 終盤の山場: 点が伸びているほど大きな金が来る
        once("gold52", 51_000, () => {
          if (!eng.gold) {
            spawnGold(eng.score >= 1500 ? "goldbear" : "gold");
            showBanner(eng, "最後の金！", eng.score >= 1500 ? "600点" : "300点", now);
            sfxRef.current.sparkle();
          }
        });
        // フィーバー中の金の星
        if (fever && !eng.gold && eng.goldRespawnAt > 0 && now >= eng.goldRespawnAt) {
          eng.goldRespawnAt = 0;
          spawnGold("gold");
        }
        // 音楽の波: 太鼓の間隔が緩和で緩み、最後に速まる
        if (eng.nextBeatAt === 0) eng.nextBeatAt = now + 300;
        if (now >= eng.nextBeatAt) {
          const interval = phase === "relax" ? 700 : phase === "intro" ? 540 : phase === "climax" ? 430 : 310;
          eng.nextBeatAt = now + interval;
          eng.beatCount += 1;
          sfxRef.current.drum(eng.beatCount % 4 === 1);
          if (phase === "climax" || phase === "final") sfxRef.current.ka();
          const scaleNotes = [523, 587, 659, 784, 880, 784, 659, 587];
          const note = scaleNotes[eng.beatCount % scaleNotes.length] ?? 523;
          if (phase !== "relax" || eng.beatCount % 2 === 0) sfxRef.current.melody(note);
        }
      }

      for (const p of eng.prizes) {
        const row = ROWS[p.row];
        if (!row || !p.active) continue;
        const dir = row.dir * eng.dirFlip;
        if (p.gone) {
          if (playing && now >= p.respawnAt) {
            p.gone = false;
            p.kind = pickKind(phase, Math.random);
            p.hp = p.maxHp = hpFor(p.kind, p.row);
            p.x = dir > 0 ? -55 : W + 55;
          }
          continue;
        }
        // 大物はゆっくり（撃ち続けられる）、1発の小物は速い。放置すると大物は回復する。
        p.x += dir * row.speed * speedFactor * kindSpeedFactor(p.kind) * moveDt;
        if (playing && p.hp < p.maxHp && now >= p.regenAt) {
          p.hp += 1;
          p.regenAt = now + REGEN_MS;
          sfxRef.current.regen();
        }
        if (dir > 0 && p.x > W + 60) p.x = -60;
        if (dir < 0 && p.x < -60) p.x = W + 60;
      }
      // 金の星・逆転クマ: 一度だけ横切る。逃したら終わり。
      if (eng.gold && !eng.gold.gone) {
        const speed = eng.gold.kind === "goldbear" ? 64 : 198;
        eng.gold.x += eng.gold.dir * speed * moveDt;
        if (playing && eng.gold.hp < eng.gold.maxHp && now >= eng.gold.regenAt) {
          eng.gold.hp += 1;
          eng.gold.regenAt = now + REGEN_MS;
        }
        if (eng.gold.x < -70 || eng.gold.x > W + 70) eng.gold = null;
      }
      // コルク着弾
      eng.corks = eng.corks.filter((c) => {
        if (now - c.t0 >= CORK_MS) {
          if (playing && !eng.finished) resolveShot(eng, c, now);
          return false;
        }
        return true;
      });
      eng.falling = eng.falling.filter((f) => {
        const age = now - f.bornAt;
        f.vy += 980 * moveDt;
        f.x += f.vx * moveDt;
        f.y += f.vy * moveDt;
        f.rot += f.vr * moveDt;
        const onShelf = f.x > 16 && f.x < W - 16 && f.y < f.floorY + 46;
        if (onShelf && f.vy > 0 && f.y >= f.floorY) {
          f.y = f.floorY;
          if (!f.landed) {
            f.landed = true;
            // 連鎖: 下の棚の景品に重なって落ちたら1ダメージ
            if (playing && f.chain) {
              const victim = eng.prizes.find(
                (q) => q.active && !q.gone && q.row === f.row && chainOverlaps(f.x, f.kind, q.x, q.kind),
              );
              if (victim) {
                const downed = applyDamage(eng, victim, 1, now, fever, Math.sign(f.vx) || 1);
                if (downed) {
                  eng.chains += 1;
                  eng.score += CHAIN_BONUS;
                  eng.floaters.push({ x: f.x, y: f.y - 52, text: `連鎖 +${CHAIN_BONUS}`, color: YELLOW, t0: now });
                  say(eng, "happy", "連鎖！", now);
                  keeperSay(eng, "連鎖だ！まいど！", now, true);
                }
              }
            }
          }
          if (f.vy > 170 && f.bounces < 2) {
            f.vy *= -0.42;
            f.vx *= 0.72;
            f.bounces += 1;
            if (now - eng.lastBounceAt > 90) {
              eng.lastBounceAt = now;
              sfxRef.current.bounce();
            }
          } else {
            // 転がって止まる
            f.vy = 0;
            f.vx *= Math.max(0, 1 - moveDt * 3.4);
            f.vr = f.vx / 26;
            if (Math.abs(f.vx) < 14) {
              const flat = Math.round(f.rot / (Math.PI / 2)) * (Math.PI / 2);
              f.rot += (flat - f.rot) * Math.min(1, moveDt * 10);
            }
          }
        }
        // 止まったら棚に残る（次の的を遮る）。棚がいっぱいなら古い方を店主が落とす
        if (f.settle && f.landed && f.vy === 0 && (Math.abs(f.vx) < 26 || age > 2400)) {
          const pile: Pile = {
            kind: f.kind, x: Math.max(36, Math.min(W - 36, f.x)), row: f.row,
            rot: Math.round(f.rot / (Math.PI / 2)) * (Math.PI / 2) + (f.x % 2 > 1 ? 0.16 : -0.16),
            bornAt: now, wobbleAt: 0,
          };
          const inRow = eng.piles.filter((q) => q.row === f.row);
          if (inRow.length >= PILE_MAX_PER_ROW) {
            const oldest = inRow[0];
            if (oldest) knockPile(eng, oldest, oldest.x < W / 2 ? -1 : 1, now);
          }
          eng.piles.push(pile);
          return false;
        }
        return f.y < 592 && age < 3200;
      });
      // 棚に残った景品は、しばらくすると店主が片付ける（下へ落とす）
      if (playing) {
        for (const q of [...eng.piles]) {
          if (now - q.bornAt > PILE_MS) knockPile(eng, q, q.x < W / 2 ? -1 : 1, now);
        }
      }
      eng.particles = eng.particles.filter((p) => {
        p.life -= moveDt;
        p.vy += 520 * moveDt;
        p.x += p.vx * moveDt;
        p.y += p.vy * moveDt;
        return p.life > 0;
      });
      eng.floaters = eng.floaters.filter((f) => now - f.t0 < 900);
      eng.impacts = eng.impacts.filter((im) => now - im.t0 < 560);
      eng.recoil = Math.max(0, eng.recoil - dt * 4.2);
      if (!playing) {
        const rest = -Math.PI / 2.6;
        eng.gunAngle += (rest - eng.gunAngle) * Math.min(1, dt * 4);
      }
      if (fever && Math.random() < 0.35) {
        eng.particles.push({
          x: Math.random() * W, y: 70,
          vx: (Math.random() - 0.5) * 30, vy: 40 + Math.random() * 60,
          life: 1.1, max: 1.1, color: YELLOW, size: 5 + Math.random() * 4, star: true,
        });
      }
      if (playing) {
        const remain = Math.max(0, GAME_MS - elapsed);
        const sec = Math.ceil(remain / 1000);
        if (sec <= 5 && sec >= 1 && sec !== eng.lastTickSec) {
          eng.lastTickSec = sec;
          sfxRef.current.tick();
        }
        const reloadRatio = eng.reloadUntil > now
          ? Math.min(1, Math.max(0, 1 - (eng.reloadUntil - now) / Math.max(1, eng.reloadMs)))
          : 1;
        const emergency = eng.ammo <= 0 && eng.score < buyCostFor(eng.buyCount);
        const noticeText = now < eng.noticeUntil ? eng.notice : "";
        const key = `${Math.floor(remain / 100)}|${eng.score}|${eng.combo}|${fever ? 1 : 0}|${eng.ammo}|${Math.floor(reloadRatio * 10)}|${phase}|${emergency ? 1 : 0}|${eng.gun}|${Math.floor(eng.specialGauge)}|${eng.specialArmed ? 1 : 0}|${noticeText}|${eng.buyCount}`;
        if (key !== lastHudKey) {
          lastHudKey = key;
          setHud({
            sec, ratio: remain / GAME_MS, score: eng.score, combo: eng.combo, fever,
            ammo: eng.ammo, reloadRatio, phase, emergency,
            gun: eng.gun, gauge: eng.specialGauge, armed: eng.specialArmed, notice: noticeText,
            buyCost: buyCostFor(eng.buyCount),
          });
        }
        if (remain <= 0) finishRef.current();
      }

      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (canvas && ctx) {
        ctx.setTransform(2, 0, 0, 2, 0, 0);
        drawScene(ctx, eng, now, screenNow);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ステージを固定比率で収める
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const rect = el.getBoundingClientRect();
      const scale = Math.min(rect.width / W, rect.height / H);
      setStageSize({ w: Math.floor(W * scale), h: Math.floor(H * scale) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 自己テスト
  useEffect(() => {
    const res = runSelfTest();
    setSelfTestOk(res.ok);
    console.info(`[shateki self-test] ${res.ok ? "ok" : "NG"}`, res.checks);
    (window as unknown as { __shatekiTest?: () => typeof res }).__shatekiTest = runSelfTest;
  }, []);

  // 指を離した合図を取りこぼしても、押しっぱなし扱いにしない
  useEffect(() => {
    const release = (e: PointerEvent) => pointersRef.current.delete(e.pointerId);
    const clear = () => {
      pointersRef.current.clear();
      engRef.current.aimInside = false;
    };
    const onVis = () => {
      if (document.visibilityState === "hidden") clear();
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", clear);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  const pointerPos = (e: { clientX: number; clientY: number }) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return {
      x: ((e.clientX - rect.left) / rect.width) * W,
      y: ((e.clientY - rect.top) / rect.height) * H,
    };
  };

  const toggleMute = () => {
    ensureAudio();
    setMuted((m) => {
      mutedRef.current = !m;
      return !m;
    });
  };

  const compact = stageSize.h < 480;
  const rank = result ? rankFor(result.score) : "D";
  const accuracy = result && result.shots > 0 ? Math.round((result.hits / result.shots) * 100) : 0;
  // 次に何をすればいいか常に見える（失敗理由があればそれを優先）
  const nextAction = hud.notice
    ? hud.notice
    : hud.armed
      ? "必殺！タップで貫通"
      : hud.ammo < GUNS[hud.gun].cost
        ? "弾切れ"
        : "";

  return (
    <OneScreen maxWidth="430px" className="bg-[var(--cream)]" data-selftest={selfTestOk ? "ok" : "ng"}>
      <SafeAreaTopScrim backgroundColor="var(--cream)" />
      {/* 上の帯 */}
      <div className="shrink-0 bg-[var(--cream)] px-4 text-[var(--ink)]">
        {screen === "play" ? (
          <div className="flex flex-col gap-2 py-2">
            <div className="flex min-h-10 items-end gap-3">
              <span className="shrink-0 whitespace-nowrap leading-none" aria-label={`のこり${hud.sec}秒`}>
                <span className="text-[32px] font-extrabold leading-none tabular-nums" style={{ color: hud.sec <= 5 ? RED : INK }}>
                  {hud.sec}<span className="text-[14px]">秒</span>
                </span>
              </span>
              <div className="flex-1 whitespace-nowrap text-center leading-none" aria-label={`${hud.score}点`}>
                <span className="text-[32px] font-extrabold leading-none tabular-nums">{hud.score}</span>
                <span className="text-[14px] font-extrabold">点</span>
                {(hud.fever || hud.combo >= 2) && (
                  <span className="ml-2 text-[14px] font-extrabold text-[var(--brown)]">
                    {hud.fever ? "フィーバー×2" : `${hud.combo}連続`}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={toggleMute}
                aria-label={muted ? "おとをつける" : "おとをけす"}
                className="shrink-0 whitespace-nowrap px-1 py-1 text-[14px] font-extrabold text-[var(--brown)]"
              >
                音{muted ? "なし" : "あり"}
              </button>
            </div>
            <p
              role="status"
              className="min-h-[21px] text-center text-[14px] font-extrabold leading-[1.5]"
              style={{ color: hud.notice ? RED : BROWN }}
            >
              {nextAction || "\u00a0"}
            </p>
            <div className="flex min-h-9 items-center gap-3">
              <span className="shrink-0 whitespace-nowrap text-[17px] font-extrabold leading-[1.5]" aria-label={`のこりのたま${hud.ammo}発`}>
                たま{" "}
                <span className="text-[22px] leading-none tabular-nums" style={{ color: hud.ammo <= 3 ? RED : INK }}>
                  {hud.ammo}
                </span>
                発
              </span>
              <div
                className="h-4 min-w-[36px] flex-1 overflow-hidden rounded-[12px] border-2 border-[var(--ink)] bg-[var(--cream)]"
                role="progressbar"
                aria-label={hud.armed ? "必殺 装填中" : hud.ammo === 0 ? "たまなし" : hud.reloadRatio >= 1 ? "撃てる" : "玉込め中"}
                aria-valuenow={Math.round(hud.reloadRatio * 100)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="h-full"
                  style={{
                    width: `${hud.ammo === 0 ? 0 : hud.reloadRatio * 100}%`,
                    backgroundColor: hud.reloadRatio >= 1 ? BLUE : BROWN,
                  }}
                />
              </div>
              <button
                type="button"
                onClick={buyAmmo}
                aria-label={hud.emergency ? "おまけの弾をもらう" : `弾を${BUY_AMMO}発、${hud.buyCost}点で買う。買うほど値上がりする`}
                className="btn-push shrink-0 whitespace-nowrap px-3 py-1 text-[14px] font-extrabold"
                style={{
                  boxShadow: "0 3px 0 var(--ink)",
                  backgroundColor: hud.ammo === 0 || hud.emergency ? INK : CREAM,
                  color: hud.ammo === 0 || hud.emergency ? CREAM : !hud.emergency && hud.score < hud.buyCost ? BROWN : INK,
                }}
              >
                {hud.emergency ? `おまけ ${EMERGENCY_AMMO}発` : `+${BUY_AMMO}発 ${hud.buyCost}点`}
              </button>
            </div>
            <div className="flex gap-2" role="group" aria-label="銃の切り替え">
              {(Object.keys(GUNS) as GunKind[]).map((kind) => {
                const g = GUNS[kind];
                const selected = hud.gun === kind;
                const short = kind === "standard" ? "奥まで" : kind === "rapid" ? "速い・奥×" : "威力2・弾2";
                return (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => switchGun(kind)}
                    aria-pressed={selected}
                    aria-label={`銃を${g.name}に切り替え。${g.note}`}
                    className="btn-push min-w-0 flex-1 px-1 py-1 text-center"
                    style={{
                      boxShadow: "0 3px 0 var(--ink)",
                      backgroundColor: selected ? INK : CREAM,
                      color: selected ? CREAM : INK,
                    }}
                  >
                    <span className="block text-[17px] font-extrabold leading-[1.4]">{g.name}銃</span>
                    <span className="block whitespace-nowrap text-[12px] font-extrabold leading-[1.5]">{short}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="flex h-12 items-center gap-2">
            <span className="text-[14px] font-extrabold">
              ベスト <span className="text-[17px] font-extrabold tabular-nums">{best}</span>点
            </span>
            <span className="flex-1" />
            <button
              type="button"
              onClick={toggleMute}
              aria-label={muted ? "おとをつける" : "おとをけす"}
              className="shrink-0 whitespace-nowrap px-1 py-1 text-[14px] font-extrabold text-[var(--brown)]"
            >
              音{muted ? "なし" : "あり"}
            </button>
          </div>
        )}
      </div>

      <OneScreen.Fill className="relative bg-[var(--cream)]">
        <div
          ref={wrapRef}
          className="absolute inset-0 touch-none select-none [-webkit-touch-callout:none]"
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            if (screenRef.current !== "play") return;
            if (e.pointerType === "mouse" && e.button !== 0) return;
            const sup = suppressRef.current;
            if (
              sup && performance.now() < sup.until &&
              Math.hypot(e.clientX - sup.x, e.clientY - sup.y) < 100
            ) return;
            ensureAudio();
            try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* noop */ }
            const pos = pointerPos(e);
            if (!pos) return;
            const aim = clampAim(pos.x, pos.y);
            pointersRef.current.set(e.pointerId, { downX: aim.x, downY: aim.y });
            shoot(aim.x, aim.y);
          }}
          onPointerMove={(e) => {
            // 高速フリックでも最後の位置を取りこぼさない
            const coalesced = e.nativeEvent.getCoalescedEvents?.() ?? [];
            const lastEv = coalesced[coalesced.length - 1] ?? e.nativeEvent;
            const pos = pointerPos(lastEv);
            if (!pos) return;
            const eng = engRef.current;
            const held = pointersRef.current.get(e.pointerId);
            if (held) {
              const dist = Math.hypot(pos.x - held.downX, pos.y - held.downY);
              const offset = dragAimOffset(dist, e.pointerType);
              eng.aim = clampAim(pos.x, pos.y - offset);
            } else if (pointersRef.current.size > 0) {
              return; // 押さえていない指・マウスに照準を奪わせない
            } else {
              eng.aim = clampAim(pos.x, pos.y);
            }
            eng.aimInside = true;
            if (screenRef.current === "play") {
              eng.gunAngle = Math.max(
                -2.8,
                Math.min(-0.3, Math.atan2(eng.aim.y - 508, eng.aim.x - (W / 2 + 30))),
              );
            }
          }}
          onPointerUp={(e) => pointersRef.current.delete(e.pointerId)}
          onPointerCancel={(e) => pointersRef.current.delete(e.pointerId)}
          onPointerLeave={() => {
            if (pointersRef.current.size === 0) engRef.current.aimInside = false;
          }}
        >
          <div
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
            style={{ width: stageSize.w, height: stageSize.h }}
          >
            <canvas
              ref={canvasRef}
              width={W * 2}
              height={H * 2}
              className="block h-full w-full touch-none select-none outline-none"
              role="button"
              tabIndex={0}
              aria-label="しゃてきのステージ。景品をタップして撃つ"
              onKeyDown={(e) => {
                const eng = engRef.current;
                const step = 26;
                if (e.key === "ArrowLeft") eng.aim.x = Math.max(16, eng.aim.x - step);
                else if (e.key === "ArrowRight") eng.aim.x = Math.min(W - 16, eng.aim.x + step);
                else if (e.key === "ArrowUp") eng.aim.y = Math.max(70, eng.aim.y - step);
                else if (e.key === "ArrowDown") eng.aim.y = Math.min(502, eng.aim.y + step);
                else if (e.key === "1") switchGun("standard");
                else if (e.key === "2") switchGun("rapid");
                else if (e.key === "3") switchGun("sniper");
                else if (e.key === "x" || e.key === "X" || e.key === "f" || e.key === "F") armSpecial();
                else if (e.key === " " || e.key === "Enter") {
                  if (e.repeat) return; // 長押し連射はしない
                  ensureAudio();
                  shoot(eng.aim.x, eng.aim.y);
                } else return;
                e.preventDefault();
                eng.aimInside = true;
              }}
            />

            {screen === "play" && (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={armSpecial}
                aria-label={hud.armed ? "必殺弾 装填中。景品をタップして撃つ" : hud.gauge >= SPECIAL_MAX ? "必殺弾を装填する" : `必殺ゲージ ${Math.floor(hud.gauge)}パーセント`}
                aria-pressed={hud.armed}
                className="btn-push absolute bottom-2 right-2 z-10 w-[84px] px-2 py-2 text-center"
                style={{
                  boxShadow: "0 4px 0 var(--ink)",
                  backgroundColor: hud.armed ? BLUE : hud.gauge >= SPECIAL_MAX ? INK : CREAM,
                  color: hud.gauge >= SPECIAL_MAX && !hud.armed ? CREAM : INK,
                }}
              >
                <span className="block text-[14px] font-extrabold leading-tight">
                  {hud.armed ? "必殺！" : "必殺"}
                </span>
                <span className="mt-1 block h-2 overflow-hidden rounded-[12px] border-2 border-[var(--ink)] bg-[var(--cream)]">
                  <span
                    className="block h-full"
                    style={{ width: `${hud.armed ? 100 : hud.gauge}%`, backgroundColor: BLUE }}
                  />
                </span>
                <span className="mt-1 block text-[12px] font-extrabold leading-tight">
                  {hud.armed ? "貫通" : hud.gauge >= SPECIAL_MAX ? "装填" : `${Math.floor(hud.gauge)}%`}
                </span>
              </button>
            )}

            {screen === "title" && (
              <div className={`pointer-events-none absolute inset-0 flex flex-col items-center overflow-hidden px-4 pb-4 ${compact ? "pt-8" : "pt-[84px]"}`}>
                <div className={`w-full max-w-[344px] rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--cream)] px-4 text-center ${compact ? "py-3" : "py-4"}`}>
                  <p className="text-[14px] font-extrabold leading-[1.6] text-[var(--brown)]">
                    あおまる商店街
                  </p>
                  <h1 className="mt-2 text-[32px] font-extrabold leading-none tracking-wide text-[var(--ink)]">
                    しゃてき
                  </h1>
                  <p className="mt-3 whitespace-nowrap text-[22px] font-extrabold leading-[1.4] text-[var(--ink)]">
                    落とした景品が、次をかくす
                  </p>
                  <p className="mt-1 text-[14px] font-extrabold leading-[1.6] text-[var(--brown)]">60秒・弾15発</p>
                  {stageSize.h >= 480 ? (
                    <div className="mt-3">
                      <HowToIcons />
                    </div>
                  ) : (
                    <p className="mt-3 text-[14px] font-extrabold leading-[1.6]">狙う → 撃つ → 玉込め</p>
                  )}
                </div>
                <div className="min-h-2 flex-1" />
                <button
                  type="button"
                  onPointerDown={noteButtonPress("ghost")}
                  onClick={startGame}
                  className="btn-push pointer-events-auto w-full max-w-[344px] shrink-0 bg-[var(--ink)] py-4 text-[22px] font-extrabold leading-[1.5] text-[var(--cream)]"
                >
                  <span aria-hidden="true" className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-[var(--red)] align-middle" />
                  はじめる
                </button>
              </div>
            )}

            {screen === "result" && result && (
              <div className="absolute inset-0 flex items-center justify-center px-4 py-2">
                <div className={`pop-in max-h-full w-full max-w-[332px] overflow-y-auto overscroll-contain rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--cream)] text-center text-[var(--ink)] [touch-action:pan-y] ${compact ? "p-4" : "p-6"}`}>
                  <div className="relative mx-auto mt-2 flex items-center justify-center">
                    <span
                      className="stamp-in inline-block text-[32px] font-extrabold leading-none"
                      style={{ color: RANK_COLOR[rank] }}
                      aria-label={`ランク${rank}`}
                    >
                      {rank}
                    </span>
                    {isRecord && (
                      <span className="absolute right-0 top-0 text-[14px] font-extrabold text-[var(--red)]">
                        新記録！
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[14px] font-extrabold text-[var(--brown)]">
                    称号「{titleForRun(result)}」
                  </p>
                  <p className="mt-2 text-[14px] font-extrabold text-[var(--brown)]">
                    {nextRankInfo(result.score) ? `あと${nextRankInfo(result.score)?.need}点で${nextRankInfo(result.score)?.next}ランク！` : "最高ランク到達！"}
                  </p>
                  <p className="mt-2">
                    <CountUp value={result.score} />
                    <span className="text-[17px]">点</span>
                  </p>
                  <div className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[14px] font-extrabold leading-[1.6]">
                    <span>たおした <b className="text-[17px] tabular-nums">{result.downs}</b></span>
                    <span>命中 <b className="text-[17px] tabular-nums">{accuracy}%</b></span>
                    {result.chains > 0 && <span>連鎖 <b className="text-[17px] tabular-nums">{result.chains}回</b></span>}
                    <span>ベスト <b className="text-[17px] tabular-nums">{best}</b>点</span>
                  </div>
                  {saveScore.isPending && (
                    <p className="mt-2 text-[14px] text-[var(--brown)]">保存中…</p>
                  )}
                  {saveScore.isError && (
                    <div className="mt-2">
                      <p className="text-[14px] font-extrabold text-[var(--red)]">ベストを保存できなかった</p>
                      <button
                        type="button"
                        onClick={() => saveScore.mutate(result)}
                        className="btn-push mt-2 bg-[var(--cream)] px-4 py-2 text-[14px] font-extrabold text-[var(--ink)]"
                      >
                        もう一度保存
                      </button>
                    </div>
                  )}
                  <p className="mt-4 text-[14px] font-extrabold leading-[1.6] text-[var(--brown)]">
                    景品図鑑 {ZUKAN_KINDS.filter((k) => zukan[k]).length}/7{result.fresh.length ? `　新しく ${result.fresh.map((k) => PRIZE_NAME[k]).join("・")}！` : ""}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      const text = shareTextFor({ score: result.score, rank, title: titleForRun(result), kinds: result.kinds });
                      const done = () => setCopied(true);
                      if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(text).then(done).catch(done);
                      else done();
                    }}
                    className="mt-4 px-2 py-1 text-[14px] font-extrabold text-[var(--brown)] underline"
                  >
                    {copied ? "コピーした！" : "挑戦状をコピー"}
                  </button>
                  <div className="mt-4 flex gap-2">
                    <button
                      type="button"
                      onPointerDown={noteButtonPress("ghost")}
                      onClick={startGame}
                      className="btn-push min-w-0 flex-[2] bg-[var(--ink)] py-3 text-[22px] font-extrabold leading-[1.5] text-[var(--cream)]"
                    >
                      <span aria-hidden="true" className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-[var(--red)] align-middle" />
                      もう一回
                    </button>
                    <button
                      type="button"
                      onPointerDown={noteButtonPress("title")}
                      onClick={toTitle}
                      className="btn-push min-w-0 flex-1 bg-[var(--cream)] py-3 text-[14px] font-extrabold leading-[1.5] text-[var(--ink)]"
                    >
                      タイトルへ
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </OneScreen.Fill>
    </OneScreen>
  );
}

function CountUp({ value }: { value: number }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    let t0: number | null = null;
    let raf = 0;
    const tick = (now: number) => {
      if (t0 === null) t0 = now;
      const t = Math.min(1, Math.max(0, (now - t0) / 700));
      setShown(Math.round(value * (1 - (1 - t) * (1 - t))));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <span className="text-[32px] font-extrabold leading-none tabular-nums">{shown}</span>;
}
