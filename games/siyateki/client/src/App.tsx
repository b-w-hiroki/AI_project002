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

/* あおまる基準v2（ゲーム色#3f9fd8）透過PNG base64埋め込み。外部リクエストなし */
const AOMARU_NORMAL = "data:image/png;base64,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";
const AOMARU_SMILE = "data:image/png;base64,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";
const AOMARU_WORRIED = "data:image/png;base64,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";
const AOMARU_SMUG = "data:image/png;base64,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";
const AOMARU_SLEEPY = "data:image/png;base64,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";
const aomaruImgs: Record<string, HTMLImageElement> = {};
function aomaruImg(src: string): HTMLImageElement {
  let img = aomaruImgs[src];
  if (!img) { img = new Image(); img.src = src; aomaruImgs[src] = img; }
  return img;
}
function drawBird(ctx: CanvasRenderingContext2D, eng: Engine, now: number, playing: boolean, lift = 0) {
  const mood = !playing ? "focus" : now < eng.moodUntil ? eng.mood : eng.phase === "final" || eng.phase === "climax" ? "tense" : eng.phase === "relax" ? "calm" : "focus";
  const bx = W / 2;
  const happyJump = mood === "happy" ? -Math.abs(Math.sin(now / 130)) * 7 : 0;
  const bobY = Math.sin(now / 420) * 2.5 + lift + eng.recoil * 3 + happyJump;
  const blink = now % 3400 < 130 && !playing;
  const src = mood === "happy" ? AOMARU_SMILE : mood === "sad" ? AOMARU_WORRIED
    : mood === "focus" || mood === "tense" ? AOMARU_SMUG : blink ? AOMARU_SLEEPY : AOMARU_NORMAL;
  const img = aomaruImg(src);
  ctx.save();
  ctx.translate(bx, 512 + bobY);
  ctx.rotate((playing ? Math.max(-0.09, Math.min(0.09, (eng.aim.x - bx) / 1400)) : Math.sin(now / 900) * 0.03) - eng.recoil * 0.06);
  if (img.complete && img.naturalWidth > 0) ctx.drawImage(img, -52, -62, 104, 113);
  ctx.restore();
  if (mood === "sad") { // 汗（効果のみ残す）
    const dropY = 444 + bobY + ((now % 700) / 700) * 16;
    shape(ctx, BLUE, () => {
      ctx.moveTo(bx + 54, dropY - 8);
      ctx.quadraticCurveTo(bx + 61, dropY + 2, bx + 54, dropY + 6);
      ctx.quadraticCurveTo(bx + 47, dropY + 2, bx + 54, dropY - 8);
      ctx.closePath();
    }, 2);
  }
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
