import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";

/* 6色だけ。黄は差し色（太陽・金の魚・ランク）で10%以下 */
const INK = "#1D3557";
const PAPER = "#FFF6E5";
const POND = "#1B9AAA";
const BIRD = "#3A86FF";
const CORAL = "#FF6B4A";
const SUN = "#FFC53D";

const GAME_MS = 60_000;
const SUNSET_AT = 50_000; // ラスト10秒は夕まずめ
const BAIT_START = 10; // フック: えさは10個だけ
const BAIT_MAX = 15;
const STAGE1_MS = 650; // ！から650ms待つと中くらいに
const STAGE2_MS = 1400; // 1400ms待つと大物（逃げられる前に）
const BOBBER_X = 268;
const WATER_Y = 302;

type FishKind = "ko" | "chuu" | "oo" | "kin" | "boot";
type Phase = "wait" | "bite" | "caught" | "escaped";
type Screen = "title" | "play" | "result";
type Mood = "normal" | "happy" | "sad";
type Rank = "S" | "A" | "B" | "C" | "D";

const FISH: Record<FishKind, { name: string; points: number; size: number; color: string }> = {
  ko: { name: "こざかな", points: 100, size: 0.72, color: CORAL },
  chuu: { name: "さかな", points: 180, size: 1, color: BIRD },
  oo: { name: "おおもの", points: 350, size: 1.38, color: POND },
  kin: { name: "きんのさかな", points: 700, size: 1.05, color: SUN },
  boot: { name: "ながぐつ", points: 10, size: 0.9, color: INK },
};
const KINDS = Object.keys(FISH) as FishKind[];

/* 時間の波: 序盤当たりやすい→中盤小魚ラッシュ→終盤大物の影→夕まずめ */
interface PhaseSpec {
  until: number;
  waitMin: number;
  waitMax: number;
  weights: Record<FishKind, number>;
  escapeMul: number;
}
const PHASES: PhaseSpec[] = [
  { until: 15_000, waitMin: 1000, waitMax: 1800, weights: { ko: 25, chuu: 45, oo: 25, kin: 0, boot: 5 }, escapeMul: 1.15 },
  { until: 35_000, waitMin: 750, waitMax: 1350, weights: { ko: 50, chuu: 35, oo: 8, kin: 4, boot: 3 }, escapeMul: 1 },
  { until: SUNSET_AT, waitMin: 1500, waitMax: 2400, weights: { ko: 15, chuu: 35, oo: 38, kin: 7, boot: 5 }, escapeMul: 0.92 },
  { until: GAME_MS, waitMin: 1300, waitMax: 2100, weights: { ko: 10, chuu: 30, oo: 42, kin: 13, boot: 5 }, escapeMul: 0.88 },
];

function phaseSpec(elapsedMs: number): PhaseSpec {
  return PHASES.find((p) => elapsedMs < p.until) ?? PHASES[PHASES.length - 1]!;
}

const RANKS: { rank: Rank; min: number }[] = [
  { rank: "S", min: 4000 },
  { rank: "A", min: 3000 },
  { rank: "B", min: 2000 },
  { rank: "C", min: 1000 },
  { rank: "D", min: 0 },
];

function rankFor(score: number): Rank {
  return (RANKS.find((r) => score >= r.min) ?? RANKS[RANKS.length - 1]!).rank;
}

function nextRankFor(score: number): { rank: Rank; need: number } | null {
  const above = [...RANKS].reverse().find((r) => score < r.min);
  return above ? { rank: above.rank, need: above.min - score } : null;
}

/* リスクの波: ！ですぐ釣れば小魚で安全。待つほど育つが、逃げられてえさを失う */
function stageOf(heldMs: number): 0 | 1 | 2 {
  return heldMs < STAGE1_MS ? 0 : heldMs < STAGE2_MS ? 1 : 2;
}

function currentKind(potential: FishKind, heldMs: number): FishKind {
  if (potential === "boot") return "boot";
  const stage = stageOf(heldMs);
  if (stage === 0) return "ko";
  if (stage === 1) return potential === "ko" ? "ko" : "chuu";
  return potential;
}

const ESCAPE_BASE: Record<FishKind, number> = {
  ko: 2600,
  chuu: 2400,
  oo: 2200,
  kin: 2000,
  boot: 2600,
};

function escapeMs(potential: FishKind, elapsedMs: number, rand: () => number): number {
  return Math.round(ESCAPE_BASE[potential] * phaseSpec(elapsedMs).escapeMul * (0.9 + rand() * 0.35));
}

/* 制限性: 小魚と外しでえさが減る。大物はえさを残し、ながぐつは+1 */
function baitDelta(kind: FishKind): number {
  if (kind === "ko" || kind === "chuu") return -1;
  if (kind === "boot") return 1;
  return 0;
}

function buyCost(buys: number): number {
  return 300 + buys * 200;
}

function catchPoints(kind: FishKind, sunset: boolean): number {
  const big = kind === "oo" || kind === "kin";
  return FISH[kind].points * (sunset && big ? 2 : 1);
}

function pickPotential(elapsedMs: number, rand: () => number): FishKind {
  const weights = phaseSpec(elapsedMs).weights;
  const total = KINDS.reduce((a, k) => a + weights[k], 0);
  let r = rand() * total;
  for (const k of KINDS) {
    r -= weights[k];
    if (r <= 0) return k;
  }
  return "ko";
}

/* 驚きの波は中盤以降: 金の影と、あおまるの横取りフェイント */
function feintChance(elapsedMs: number): number {
  return elapsedMs >= 20_000 ? 0.28 : 0;
}

/* 自己テスト: ルールの要所をその場で確かめる */
function runSelfTest(): { ok: boolean; total: number; fails: string[] } {
  const fails: string[] = [];
  const check = (name: string, cond: boolean) => {
    if (!cond) fails.push(name);
  };
  check("ランク境界", rankFor(4000) === "S" && rankFor(3999) === "A" && rankFor(0) === "D");
  check("あと何点", nextRankFor(2900)?.need === 100 && nextRankFor(2900)?.rank === "A" && nextRankFor(4000) === null);
  check(
    "待つほど育つ",
    currentKind("oo", 0) === "ko" && currentKind("oo", STAGE1_MS) === "chuu" && currentKind("oo", STAGE2_MS) === "oo",
  );
  check("金の魚も待たないと小魚", currentKind("kin", 100) === "ko" && currentKind("kin", STAGE2_MS) === "kin");
  check("小魚の上限", currentKind("ko", 9999) === "ko" && currentKind("boot", 9999) === "boot");
  check(
    "えさの増減",
    baitDelta("ko") === -1 && baitDelta("chuu") === -1 && baitDelta("oo") === 0 && baitDelta("kin") === 0 && baitDelta("boot") === 1,
  );
  check("夕まずめは大物2倍", catchPoints("oo", true) === 700 && catchPoints("kin", true) === 1400 && catchPoints("ko", true) === 100);
  check("えさ追加は値上がり", buyCost(0) === 300 && buyCost(1) === 500 && buyCost(2) === 700);
  // 大物はどの時間帯でも、逃げられる前に到達できる
  check(
    "大物に届く",
    [0, 20_000, 40_000, 55_000].every(
      (e) => escapeMs("oo", e, () => 0) > STAGE2_MS && escapeMs("kin", e, () => 0) > STAGE2_MS,
    ),
  );
  check(
    "出現率の合計",
    PHASES.every((p) => KINDS.reduce((a, k) => a + p.weights[k], 0) === 100),
  );
  check(
    "金の影は中盤以降",
    phaseSpec(0).weights.kin === 0 && phaseSpec(20_000).weights.kin > 0 && phaseSpec(55_000).weights.oo > phaseSpec(20_000).weights.oo,
  );
  check("フェイントは中盤以降", feintChance(0) === 0 && feintChance(20_000) > 0);
  // 安全に小魚だけではBに届かず、待って大物を狙えばSに届く
  check("小魚だけでは伸びない", BAIT_START * FISH.ko.points + 5 * FISH.ko.points - buyCost(0) < 2000);
  check("S到達可能", 10 * FISH.oo.points + 2 * catchPoints("oo", true) >= 4000);
  return { ok: fails.length === 0, total: 14, fails };
}

interface Encounter {
  potential: FishKind;
  fromRight: boolean;
  start: number;
  biteAt: number;
  escapeAfter: number;
  nibbles: number[];
  nibbleSeen: number;
  feintAt: number | null;
  feintSeen: boolean;
  stageSeen: number;
  depth: number;
}

interface Popup {
  id: number;
  text: string;
  x: number;
  y: number;
  color: string;
  born: number;
}

interface Game {
  t: number;
  timeLeft: number;
  score: number;
  bait: number;
  buys: number;
  combo: number;
  maxCombo: number;
  counts: Record<FishKind, number>;
  phase: Phase;
  phaseStart: number;
  enc: Encounter;
  lastKind: FishKind;
  sunsetAnnounced: boolean;
  message: { text: string; until: number } | null;
  popups: Popup[];
  lastSec: number;
  finished: boolean;
}

function newEncounter(t: number, elapsed: number): Encounter {
  const spec = phaseSpec(elapsed);
  const wait = spec.waitMin + Math.random() * (spec.waitMax - spec.waitMin);
  const feint = Math.random() < feintChance(elapsed);
  const biteAt = t + wait + (feint ? 700 : 0);
  const nibbleCount = Math.random() < 0.55 ? (Math.random() < 0.35 ? 2 : 1) : 0;
  const nibbles: number[] = [];
  for (let i = 0; i < nibbleCount; i++) {
    nibbles.push(t + wait * (0.5 + (0.32 * (i + Math.random() * 0.7)) / Math.max(1, nibbleCount)));
  }
  nibbles.sort((a, b) => a - b);
  const potential = pickPotential(elapsed, Math.random);
  return {
    potential,
    fromRight: Math.random() < 0.6,
    start: t,
    biteAt,
    escapeAfter: escapeMs(potential, elapsed, Math.random),
    nibbles,
    nibbleSeen: 0,
    feintAt: feint ? t + wait * 0.5 : null,
    feintSeen: false,
    stageSeen: 0,
    depth: 356 + Math.random() * 92,
  };
}

function freshGame(): Game {
  return {
    t: 0,
    timeLeft: GAME_MS,
    score: 0,
    bait: BAIT_START,
    buys: 0,
    combo: 0,
    maxCombo: 0,
    counts: { ko: 0, chuu: 0, oo: 0, kin: 0, boot: 0 },
    phase: "wait",
    phaseStart: 0,
    enc: newEncounter(0, 0),
    lastKind: "chuu",
    sunsetAnnounced: false,
    message: null,
    popups: [],
    lastSec: 60,
    finished: false,
  };
}

function feintActive(g: Game): boolean {
  return (
    g.phase === "wait" &&
    g.enc.feintAt !== null &&
    g.t >= g.enc.feintAt &&
    g.t < g.enc.feintAt + 600
  );
}

/* ---- 絵の部品 ---- */

function FishShape({
  kind,
  color,
  opacity = 1,
  silhouette = false,
}: {
  kind: FishKind;
  color: string;
  opacity?: number;
  silhouette?: boolean;
}) {
  if (kind === "boot") {
    return (
      <g opacity={opacity}>
        <path
          d="M-10,-26 L12,-26 L12,8 L30,8 Q40,8 40,18 Q40,26 30,26 L-10,26 Z"
          fill={color}
          stroke={INK}
          strokeWidth={4}
          strokeLinejoin="round"
        />
        <rect x={-10} y={-26} width={22} height={9} fill={CORAL} stroke={INK} strokeWidth={4} />
      </g>
    );
  }
  return (
    <g opacity={opacity}>
      <path d="M-26,0 L-46,-17 L-42,0 L-46,17 Z" fill={color} stroke={INK} strokeWidth={4} strokeLinejoin="round" />
      <ellipse cx={0} cy={0} rx={32} ry={19} fill={color} stroke={INK} strokeWidth={4} />
      <path d="M-4,-16 Q8,-28 18,-15 Q6,-10 -4,-16Z" fill={color} stroke={INK} strokeWidth={4} strokeLinejoin="round" />
      {!silhouette && (
        <>
          <path d="M6,-14 Q14,0 6,14" fill="none" stroke={INK} strokeWidth={4} strokeLinecap="round" />
          <circle cx={19} cy={-4} r={3.6} fill={INK} />
          <circle cx={20.4} cy={-5.4} r={1.3} fill={PAPER} />
          <path d="M28,4 Q24,7 20,5" fill="none" stroke={INK} strokeWidth={3.4} strokeLinecap="round" />
        </>
      )}
    </g>
  );
}

function Bird({ rodBend, mood }: { rodBend: number; mood: Mood }) {
  const tipX = 252;
  const tipY = 118 + rodBend * 26;
  return (
    <g>
      {/* 竿 */}
      <path
        d={`M118,200 Q210,${104 + rodBend * 34} ${tipX},${tipY}`}
        fill="none"
        stroke={INK}
        strokeWidth={6}
        strokeLinecap="round"
      />
      {/* しっぽ */}
      <path d="M40,214 L8,196 L16,224 L6,236 L42,238Z" fill={BIRD} stroke={INK} strokeWidth={4} strokeLinejoin="round" />
      {/* 体 */}
      <ellipse cx={78} cy={206} rx={42} ry={40} fill={BIRD} stroke={INK} strokeWidth={4} />
      <ellipse cx={92} cy={222} rx={24} ry={22} fill={PAPER} />
      {/* 頭 */}
      <circle cx={98} cy={162} r={30} fill={BIRD} stroke={INK} strokeWidth={4} />
      <ellipse cx={108} cy={176} rx={17} ry={13} fill={PAPER} />
      {/* 麦わら帽子 */}
      <g transform={mood === "sad" ? "rotate(-7 99 142)" : undefined}>
        <path d="M74,140 Q98,112 124,140Z" fill={SUN} stroke={INK} strokeWidth={4} strokeLinejoin="round" />
        <ellipse cx={99} cy={142} rx={42} ry={8.4} fill={SUN} stroke={INK} strokeWidth={4} />
        <path d="M78,136 Q99,127 120,136" fill="none" stroke={CORAL} strokeWidth={6} />
      </g>
      {/* 目・くちばし・ほっぺ */}
      {mood === "happy" ? (
        <path d="M104,164 Q111,156 118,164" fill="none" stroke={INK} strokeWidth={4.4} strokeLinecap="round" />
      ) : mood === "sad" ? (
        <path d="M104,158 L118,168 M118,158 L104,168" fill="none" stroke={INK} strokeWidth={4.4} strokeLinecap="round" />
      ) : (
        <>
          <circle cx={111} cy={163} r={4.6} fill={INK} />
          <circle cx={112.6} cy={161.4} r={1.6} fill={PAPER} />
        </>
      )}
      {mood === "sad" ? (
        <path d="M122,180 L148,192 L122,194Z" fill={CORAL} stroke={INK} strokeWidth={4} strokeLinejoin="round" />
      ) : (
        <path d="M122,168 L150,176 L122,186Z" fill={CORAL} stroke={INK} strokeWidth={4} strokeLinejoin="round" />
      )}
      <circle cx={98} cy={180} r={7} fill={CORAL} opacity={mood === "sad" ? 0.35 : 0.75} />
      {/* 羽（竿を持つ） */}
      <path
        d="M74,196 Q104,186 122,200 Q104,224 76,222 Q64,210 74,196Z"
        fill={BIRD}
        stroke={INK}
        strokeWidth={4}
        strokeLinejoin="round"
      />
      {/* 足 */}
      <path d="M66,244 L66,254 M58,254 L76,254 M94,244 L94,254 M86,254 L104,254" stroke={CORAL} strokeWidth={5} strokeLinecap="round" />
    </g>
  );
}

function Scene({
  game,
  idle,
  moodOverride,
}: {
  game: Game | null;
  idle: boolean;
  moodOverride?: Mood;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [vbH, setVbH] = useState(520);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0) setVbH(Math.max(400, Math.min(720, Math.round((390 * r.height) / r.width))));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const t = game?.t ?? 0;
  const elapsed = game ? GAME_MS - game.timeLeft : 0;
  const sunset = !!game && !idle && elapsed >= SUNSET_AT;
  const phase = game?.phase ?? "wait";
  const enc = game?.enc;
  const held = game && phase === "bite" ? t - game.phaseStart : 0;
  const stage = stageOf(held);
  const feint = !!game && !idle && feintActive(game);

  // 浮きの位置: 待つほど沈む
  let bobberY = WATER_Y + Math.sin(t / 420) * 3;
  let nibbling = false;
  if (game && enc && !idle) {
    if (phase === "wait") {
      for (const n of enc.nibbles) {
        if (t >= n && t < n + 200) {
          nibbling = true;
          bobberY += Math.sin(((t - n) / 200) * Math.PI) * 9;
        }
      }
      if (feint) bobberY += 7 + Math.sin(t / 60) * 2;
    } else if (phase === "bite") {
      bobberY = WATER_Y + 13 + stage * 7 + Math.sin(t / 40) * 2;
    } else if (phase === "caught") {
      bobberY = WATER_Y - 46;
    }
  }

  // 魚の位置と姿
  let fishX = 330;
  let fishY = 400;
  let fishFlip = -1;
  let fishOpacity = 0.38;
  let fishColor = INK;
  let fishRot = 0;
  let kind: FishKind = enc?.potential ?? "chuu";
  let fishScale = FISH[kind].size;
  if (idle || !game || !enc) {
    kind = "chuu";
    fishScale = FISH.chuu.size;
    fishX = 250 + Math.sin(Date.now() / 1600) * 60;
    fishY = 402;
    fishFlip = Math.cos(Date.now() / 1600) > 0 ? 1 : -1;
  } else if (phase === "wait") {
    const p = Math.min(1, (t - enc.start) / Math.max(1, enc.biteAt - enc.start));
    const startX = enc.fromRight ? 392 : 150;
    const targetX = BOBBER_X + (enc.fromRight ? 34 : -34);
    const ease = 1 - Math.pow(1 - Math.min(1, p / 0.72), 2);
    fishX = startX + (targetX - startX) * ease;
    if (p > 0.72) fishX += Math.sin(t / 260) * 12;
    fishY = enc.depth + (WATER_Y + 34 - enc.depth) * Math.max(0, (p - 0.6) / 0.4) + Math.sin(t / 300) * 5;
    fishFlip = enc.fromRight ? -1 : 1;
    fishScale = FISH[kind].size * 0.9;
    if (kind === "kin") {
      fishColor = SUN;
      fishOpacity = 0.85;
    }
  } else if (phase === "bite") {
    kind = currentKind(enc.potential, held);
    // 次の段階へ滑らかに大きくなる影
    const from = FISH[currentKind(enc.potential, Math.max(0, held - 1))].size;
    const nextAt = stage === 0 ? STAGE1_MS : STAGE2_MS;
    const grow = stage === 2 ? 1 : Math.min(1, held / nextAt);
    const nextKind = currentKind(enc.potential, nextAt);
    fishScale = from + (FISH[nextKind].size - from) * grow * 0.55;
    fishX = BOBBER_X - 26 + Math.sin(t / 45) * 4;
    fishY = WATER_Y + 30 + stage * 4;
    fishFlip = 1;
    if (enc.potential === "kin") {
      fishColor = SUN;
      fishOpacity = 0.9;
    }
  } else if (phase === "caught") {
    kind = game.lastKind;
    fishScale = FISH[kind].size;
    const p = Math.min(1, (t - game.phaseStart) / 750);
    fishX = BOBBER_X + (168 - BOBBER_X) * p;
    fishY = WATER_Y + (232 - WATER_Y) * p - Math.sin(p * Math.PI) * 118;
    fishRot = -30 + p * 130;
    fishFlip = -1;
    fishOpacity = 1;
    fishColor = FISH[kind].color;
  } else {
    const p = Math.min(1, (t - game.phaseStart) / 600);
    const dir = enc.fromRight ? 1 : -1;
    fishX = BOBBER_X + dir * (30 + p * 190);
    fishY = WATER_Y + 40 + p * 66;
    fishFlip = dir;
    fishOpacity = 0.38 * (1 - p);
    if (kind === "kin") {
      fishColor = SUN;
      fishOpacity = 0.85 * (1 - p);
    }
  }

  const rodBend = phase === "bite" ? 0.7 + stage * 0.3 : phase === "caught" ? 0.55 : feint ? 0.35 : 0;
  const mood: Mood =
    moodOverride ?? (phase === "caught" ? "happy" : phase === "escaped" ? "sad" : "normal");
  const caughtTotal = game ? KINDS.reduce((a, k) => a + game.counts[k], 0) : 0;
  const rippleRaw =
    phase === "bite"
      ? ((t - (game?.phaseStart ?? 0)) % 520) / 520
      : nibbling || feint
        ? 0.4
        : ((t % 2400) / 2400) * 0.7;
  const rippleP = Math.max(0, Math.min(1, rippleRaw));

  return (
    <div ref={wrapRef} className="pointer-events-none h-full w-full">
      <svg viewBox={`0 0 390 ${vbH}`} className="h-full w-full" role="img" aria-label="池で釣りをする青い鳥">
        <rect x={0} y={0} width={390} height={vbH} fill={PAPER} />
        {sunset && <rect x={0} y={0} width={390} height={300} fill={SUN} opacity={0.32} />}
        {/* 太陽（夕まずめで沈む） */}
        <circle
          cx={336}
          cy={sunset ? 96 : 54}
          r={sunset ? 36 : 25}
          fill={sunset ? CORAL : SUN}
          stroke={INK}
          strokeWidth={4}
        />
        {/* 雲: 背景は薄く静かな空気 */}
        <g fill={PAPER} stroke={INK} strokeWidth={3.4} opacity={0.55}>
          <path d="M28,74 Q28,52 52,52 Q60,34 82,40 Q104,34 108,54 Q128,56 124,74Z" />
          <path d="M196,44 Q196,28 214,28 Q220,14 238,19 Q254,15 258,30 Q274,32 270,44Z" />
        </g>
        {/* 丘と木 */}
        <path d="M0,262 Q70,196 150,244 Q230,196 310,240 Q356,218 390,242 L390,300 L0,300Z" fill={POND} opacity={0.4} />
        <g opacity={0.75}>
          <rect x={348} y={206} width={9} height={40} fill={INK} />
          <circle cx={352} cy={192} r={24} fill={POND} stroke={INK} strokeWidth={4} />
        </g>
        {/* 池 */}
        <path
          d={`M0,282 Q48,268 98,282 Q148,296 198,282 Q248,268 298,282 Q348,296 390,282 L390,${vbH} L0,${vbH}Z`}
          fill={POND}
          stroke={sunset ? CORAL : INK}
          strokeWidth={sunset ? 5 : 4}
        />
        {/* 水の模様 */}
        <g stroke={PAPER} strokeWidth={5} strokeLinecap="round" opacity={0.4} fill="none">
          <path d="M36,352 q16,-9 32,0" />
          <path d="M300,448 q16,-9 32,0" />
          <path d="M96,472 q16,-9 32,0" />
          <path d="M322,356 q14,-8 28,0" />
          <path d="M180,428 q14,-8 28,0" />
          <path d={`M60,${vbH - 64} q16,-9 32,0`} />
          <path d={`M250,${vbH - 110} q16,-9 32,0`} />
          <path d={`M150,${vbH - 34} q14,-8 28,0`} />
        </g>
        {/* 睡蓮 */}
        <g>
          <path d="M52,428 a30,11 0 1,0 34,8 L70,428Z" fill={PAPER} stroke={INK} strokeWidth={4} />
          <circle cx={66} cy={420} r={8} fill={CORAL} stroke={INK} strokeWidth={3.4} />
          <path d={`M306,${vbH - 28} a26,10 0 1,0 30,7 L320,${vbH - 28}Z`} fill={PAPER} stroke={INK} strokeWidth={4} />
        </g>

        {/* 魚 */}
        <g transform={`translate(${fishX},${fishY}) rotate(${fishRot}) scale(${fishFlip * fishScale},${fishScale})`}>
          <FishShape kind={kind} color={fishColor} opacity={fishOpacity} silhouette={fishColor === INK} />
        </g>
        {enc?.potential === "kin" && phase !== "caught" && !idle && (
          <g fill={SUN} stroke={INK} strokeWidth={2.6}>
            <path d={`M${fishX - 34},${fishY - 30} l4,10 10,2 -10,4 -3,10 -5,-10 -10,-3 10,-4Z`} />
            <path d={`M${fishX + 30},${fishY - 22} l3,8 8,2 -8,3 -2,8 -4,-8 -8,-2 8,-3Z`} />
          </g>
        )}

        {/* 波紋 */}
        {phase !== "caught" && (
          <g fill="none" stroke={PAPER} strokeWidth={3.4}>
            <ellipse cx={BOBBER_X} cy={WATER_Y + 9} rx={19 + rippleP * 30} ry={6 + rippleP * 9} opacity={0.85 - rippleP * 0.85} />
            {phase === "bite" && (
              <ellipse cx={BOBBER_X} cy={WATER_Y + 8} rx={10 + rippleP * 18} ry={3.4 + rippleP * 6} opacity={1 - rippleP} />
            )}
          </g>
        )}
        {/* 水しぶき */}
        {(phase === "bite" || phase === "caught") && (
          <g fill={PAPER} stroke={INK} strokeWidth={3}>
            <circle cx={BOBBER_X - 26} cy={WATER_Y - 16} r={6} />
            <circle cx={BOBBER_X + 24} cy={WATER_Y - 22} r={7.4} />
            <circle cx={BOBBER_X + 2} cy={WATER_Y - 32} r={5.4} />
            <circle cx={BOBBER_X - 40} cy={WATER_Y - 4} r={4.6} />
            <circle cx={BOBBER_X + 40} cy={WATER_Y - 6} r={4.6} />
          </g>
        )}

        {/* 桟橋 */}
        <g>
          <rect x={-6} y={252} width={216} height={17} fill={INK} />
          <g stroke={PAPER} strokeWidth={4}>
            <line x1={36} y1={252} x2={36} y2={269} />
            <line x1={84} y1={252} x2={84} y2={269} />
            <line x1={132} y1={252} x2={132} y2={269} />
            <line x1={180} y1={252} x2={180} y2={269} />
          </g>
          <rect x={26} y={269} width={13} height={66} fill={INK} />
          <rect x={168} y={269} width={13} height={66} fill={INK} />
        </g>

        {/* バケツ */}
        <g>
          {Array.from({ length: Math.min(5, caughtTotal) }).map((_, i) => (
            <path
              key={i}
              d={`M${150 + i * 11},224 l6,-16 7,14Z`}
              fill={i % 2 ? SUN : CORAL}
              stroke={INK}
              strokeWidth={3.4}
              strokeLinejoin="round"
            />
          ))}
          <path d="M142,222 L196,222 L188,256 L150,256Z" fill={CORAL} stroke={INK} strokeWidth={4} strokeLinejoin="round" />
          <path d="M146,222 Q169,198 192,222" fill="none" stroke={INK} strokeWidth={4} />
        </g>

        <Bird rodBend={rodBend} mood={mood} />

        {/* 糸と浮き */}
        <line x1={252} y1={118 + rodBend * 26} x2={BOBBER_X} y2={bobberY - 12} stroke={INK} strokeWidth={2.6} />
        <g transform={`translate(${BOBBER_X},${bobberY})`}>
          <path d="M-13,0 a13,13 0 0,1 26,0Z" fill={CORAL} stroke={INK} strokeWidth={4} />
          <path d="M-13,0 a13,13 0 0,0 26,0Z" fill={PAPER} stroke={INK} strokeWidth={4} />
          <rect x={-2.6} y={-24} width={5.2} height={13} fill={SUN} stroke={INK} strokeWidth={3} />
        </g>

        {/* 食いつきの合図: 赤い！ 待つほど大きくなる */}
        {phase === "bite" && !idle && (
          <text
            x={BOBBER_X + 36}
            y={WATER_Y - 48}
            fontSize={46 + stage * 10 + Math.sin(t / 70) * 3}
            fontWeight={900}
            fill={CORAL}
            stroke={INK}
            strokeWidth={2}
            textAnchor="middle"
            style={{ fontFamily: "inherit" }}
          >
            !
          </text>
        )}
        {/* あおまるの横取りフェイント: 青い！＋文字で区別できる */}
        {feint && (
          <g>
            <g transform={`translate(${BOBBER_X + 52},${WATER_Y - 4 + Math.sin(t / 90) * 4})`}>
              <circle cx={0} cy={0} r={17} fill={BIRD} stroke={INK} strokeWidth={4} />
              <ellipse cx={5} cy={7} rx={9} ry={7} fill={PAPER} />
              <circle cx={6} cy={-4} r={2.8} fill={INK} />
              <path d="M-14,-2 L-30,3 L-14,8Z" fill={CORAL} stroke={INK} strokeWidth={3.4} strokeLinejoin="round" />
            </g>
            <text
              x={BOBBER_X + 52}
              y={WATER_Y - 34}
              fontSize={38}
              fontWeight={900}
              fill={BIRD}
              stroke={INK}
              strokeWidth={1.8}
              textAnchor="middle"
              style={{ fontFamily: "inherit" }}
            >
              !
            </text>
            <g>
              <rect x={BOBBER_X + 16} y={WATER_Y - 30} width={72} height={22} rx={11} fill={PAPER} stroke={INK} strokeWidth={3} />
              <text x={BOBBER_X + 52} y={WATER_Y - 14} fontSize={14} fontWeight={900} fill={INK} textAnchor="middle">
                あおまる
              </text>
            </g>
          </g>
        )}
        {nibbling && phase === "wait" && !feint && (
          <text x={BOBBER_X + 30} y={WATER_Y - 34} fontSize={30} fontWeight={900} fill={INK} textAnchor="middle">
            …
          </text>
        )}

        {/* 得点ポップ */}
        {game?.popups
          .filter((p) => t - p.born < 900)
          .map((p) => {
            const age = (t - p.born) / 900;
            return (
              <text
                key={p.id}
                x={p.x}
                y={p.y - age * 54}
                fontSize={32}
                fontWeight={900}
                fill={p.color}
                stroke={INK}
                strokeWidth={1.6}
                textAnchor="middle"
                opacity={1 - age * age}
              >
                {p.text}
              </text>
            );
          })}
      </svg>
    </div>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const [screen, setScreen] = useState<Screen>("title");
  const [, setTick] = useState(0);
  const [soundOn, setSoundOn] = useState(true);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [isNewBest, setIsNewBest] = useState(false);
  const [shownScore, setShownScore] = useState(0);
  const [paused, setPaused] = useState(false);
  const [buying, setBuying] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "done" | "fallback">("idle");
  const [copyText, setCopyText] = useState("");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const gameRef = useRef<Game>(freshGame());
  const audioRef = useRef<AudioContext | null>(null);
  const runIdRef = useRef(0);
  const popupId = useRef(0);

  const best = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const save = useMutation({
    mutationFn: (args: {
      runId: number;
      score: number;
      caught: number;
      maxCombo: number;
      rank: Rank;
    }) =>
      api.saveScore({
        score: args.score,
        caught: args.caught,
        maxCombo: args.maxCombo,
        rank: args.rank,
      }),
    onSuccess: (data, vars) => {
      queryClient.invalidateQueries({ queryKey: ["best"] });
      if (vars.runId !== runIdRef.current) return; // 前の回の保存結果は今の画面に出さない
      setIsNewBest(data.isBest);
      setSaveState("saved");
    },
    onError: (_error, vars) => {
      if (vars.runId !== runIdRef.current) return;
      setSaveState("error"); // 結果画面に再試行ボタンを出す
    },
  });

  const tone = useCallback(
    (freq: number, dur = 0.12, delay = 0, type: OscillatorType = "sine", vol = 0.16) => {
      if (!soundOn) return;
      try {
        audioRef.current ??= new AudioContext();
        const ctx = audioRef.current;
        if (ctx.state === "suspended") void ctx.resume();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = ctx.currentTime + delay;
        osc.type = type;
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(vol, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start);
        osc.stop(start + dur + 0.02);
      } catch {
        /* 音が出なくても遊べる */
      }
    },
    [soundOn],
  );

  const saveMutate = save.mutate;
  const attemptSave = useCallback(() => {
    const g = gameRef.current;
    setSaveState("saving");
    const caught = KINDS.reduce((a, k) => a + g.counts[k], 0);
    saveMutate({
      runId: runIdRef.current,
      score: g.score,
      caught,
      maxCombo: g.maxCombo,
      rank: rankFor(g.score),
    });
  }, [saveMutate]);

  const finish = useCallback(() => {
    const g = gameRef.current;
    if (g.finished) return;
    g.finished = true;
    setPaused(false);
    setBuying(false);
    setCopyState("idle");
    setScreen("result");
    setShownScore(0);
    tone(660, 0.16, 0, "triangle", 0.2);
    tone(880, 0.16, 0.14, "triangle", 0.2);
    tone(1100, 0.3, 0.28, "triangle", 0.2);
    attemptSave();
  }, [attemptSave, tone]);

  const escape = useCallback(
    (text: string) => {
      const g = gameRef.current;
      g.phase = "escaped";
      g.phaseStart = g.t;
      g.combo = 0;
      g.bait = Math.max(0, g.bait - 1); // 外すとえさを失う
      g.message = { text, until: g.t + 750 };
      tone(320, 0.18, 0, "sine", 0.14);
      tone(210, 0.26, 0.12, "sine", 0.14);
      navigator.vibrate?.(30);
    },
    [tone],
  );

  const reel = useCallback(() => {
    const g = gameRef.current;
    if (screen !== "play" || paused || buying || g.finished) return;
    if (g.t < 500) return; // 開始ボタンの二度押しが誤タップにならないように
    if (g.phase === "wait") {
      if (g.t - g.enc.start < 220) return; // 連打の誤爆よけ
      if (feintActive(g)) {
        escape("あおまるに とられた！");
      } else {
        escape("はやい！");
      }
    } else if (g.phase === "bite") {
      const held = g.t - g.phaseStart;
      const kind = currentKind(g.enc.potential, held);
      const sunset = GAME_MS - g.timeLeft >= SUNSET_AT;
      const points = catchPoints(kind, sunset);
      g.score += points;
      g.combo += 1;
      g.maxCombo = Math.max(g.maxCombo, g.combo);
      g.counts[kind] += 1;
      g.lastKind = kind;
      g.bait = Math.max(0, Math.min(BAIT_MAX, g.bait + baitDelta(kind)));
      g.phase = "caught";
      g.phaseStart = g.t;
      popupId.current += 1;
      g.popups = [
        ...g.popups.filter((p) => g.t - p.born < 900),
        {
          id: popupId.current,
          text: `+${points}`,
          x: BOBBER_X - 10,
          y: WATER_Y - 66,
          color: kind === "kin" ? SUN : kind === "boot" ? INK : CORAL,
          born: g.t,
        },
      ];
      g.message = {
        text:
          kind === "kin"
            ? "きんのさかな！"
            : kind === "oo"
              ? sunset
                ? "ゆうまずめの おおもの！"
                : "おおもの！ えさ のこった"
              : kind === "boot"
                ? "ながぐつ… えさ+1"
                : "つれた！",
        until: g.t + 850,
      };
      tone(523, 0.12, 0, "triangle", 0.2);
      tone(784, 0.12, 0.09, "triangle", 0.2);
      tone(1047, 0.22, 0.18, "triangle", 0.2);
      if (kind === "oo" || kind === "kin") tone(1319, 0.3, 0.3, "triangle", 0.18);
      navigator.vibrate?.(50);
    }
  }, [buying, escape, paused, screen, tone]);

  const start = useCallback(() => {
    if (screen === "play") return; // 二度押し・長押しの click が再スタートにならないように
    runIdRef.current += 1;
    gameRef.current = freshGame();
    setPaused(false);
    setBuying(false);
    setSaveState("idle");
    setIsNewBest(false);
    setCopyState("idle");
    setScreen("play");
    tone(784, 0.12, 0, "triangle", 0.18);
    tone(1047, 0.2, 0.1, "triangle", 0.18);
  }, [screen, tone]);

  /* えさ追加は大きな2択だけ。プレイ中の操作は増やさない */
  const buyBait = useCallback(() => {
    const g = gameRef.current;
    const cost = buyCost(g.buys);
    if (g.score < cost) return;
    g.score -= cost;
    g.bait = Math.min(BAIT_MAX, g.bait + 5);
    g.buys += 1;
    g.enc = newEncounter(g.t, GAME_MS - g.timeLeft);
    g.phase = "wait";
    g.phaseStart = g.t;
    g.message = { text: "えさ+5！", until: g.t + 800 };
    setBuying(false);
    tone(880, 0.12, 0, "triangle", 0.18);
    tone(1175, 0.2, 0.1, "triangle", 0.18);
  }, [tone]);

  /* タブが隠れたら自動で一時停止（戻っても勝手に進まない） */
  useEffect(() => {
    if (screen !== "play") return;
    const onVisibility = () => {
      if (document.hidden && !gameRef.current.finished) setPaused(true);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [screen]);

  /* ゲームループ（一時停止・えさ購入中は回さないのでタイマーも窓も進まない） */
  useEffect(() => {
    if (screen !== "play" || paused || buying) return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.max(0, Math.min(50, now - last));
      last = now;
      const g = gameRef.current;
      if (!g.finished) {
        g.t += dt;
        g.timeLeft -= dt;
        const elapsed = GAME_MS - g.timeLeft;
        const sec = Math.ceil(g.timeLeft / 1000);
        if (sec !== g.lastSec) {
          g.lastSec = sec;
          if (sec <= 5 && sec > 0) tone(990, 0.08, 0, "sine", 0.1);
        }
        if (!g.sunsetAnnounced && elapsed >= SUNSET_AT && g.timeLeft > 0) {
          g.sunsetAnnounced = true;
          g.message = { text: "ゆうまずめ！ おおもの2ばい", until: g.t + 1400 };
          tone(784, 0.16, 0, "triangle", 0.18);
          tone(1047, 0.16, 0.14, "triangle", 0.18);
          tone(1568, 0.32, 0.28, "triangle", 0.18);
        }
        if (g.timeLeft <= 0) {
          g.timeLeft = 0;
          finish();
        } else if (g.phase === "wait") {
          while (
            g.enc.nibbleSeen < g.enc.nibbles.length &&
            g.t >= (g.enc.nibbles[g.enc.nibbleSeen] ?? Infinity)
          ) {
            g.enc.nibbleSeen += 1;
            tone(440, 0.07, 0, "sine", 0.07);
          }
          if (g.enc.feintAt !== null && !g.enc.feintSeen && g.t >= g.enc.feintAt) {
            g.enc.feintSeen = true;
            tone(1568, 0.08, 0, "square", 0.07);
            tone(1568, 0.08, 0.1, "square", 0.07);
          }
          if (g.t >= g.enc.biteAt) {
            g.phase = "bite";
            g.phaseStart = g.t;
            tone(1319, 0.1, 0, "square", 0.09);
            tone(1319, 0.12, 0.12, "square", 0.09);
            navigator.vibrate?.(25);
          }
        } else if (g.phase === "bite") {
          const held = g.t - g.phaseStart;
          const stage = stageOf(held);
          if (stage > g.enc.stageSeen) {
            g.enc.stageSeen = stage;
            tone(stage === 1 ? 988 : 1319, 0.1, 0, "triangle", 0.12);
          }
          if (held > g.enc.escapeAfter) {
            escape("にげられた… えさ-1");
          }
        } else if (
          (g.phase === "caught" && g.t - g.phaseStart > 780) ||
          (g.phase === "escaped" && g.t - g.phaseStart > 650)
        ) {
          if (g.bait <= 0) {
            setBuying(true); // えさ切れ: 買うか終わるかの2択へ
          } else {
            g.enc = newEncounter(g.t, elapsed);
            g.phase = "wait";
            g.phaseStart = g.t;
          }
        }
      }
      setTick((v) => v + 1);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [buying, escape, finish, paused, screen, tone]);

  /* タイトルでも魚を泳がせる */
  useEffect(() => {
    if (screen !== "title") return;
    const id = setInterval(() => setTick((v) => v + 1), 80);
    return () => clearInterval(id);
  }, [screen]);

  /* 結果のスコアを数え上げる */
  useEffect(() => {
    if (screen !== "result") return;
    const target = gameRef.current.score;
    const started = performance.now();
    const id = setInterval(() => {
      const p = Math.min(1, (performance.now() - started) / 900);
      setShownScore(Math.round(target * (1 - Math.pow(1 - p, 3))));
      if (p >= 1) clearInterval(id);
    }, 30);
    return () => clearInterval(id);
  }, [screen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (screen === "play" && !buying && (e.code === "KeyP" || e.code === "Escape")) {
        if (!e.repeat) setPaused((v) => !v);
        return;
      }
      if (e.code !== "Space" && e.code !== "Enter") return;
      if (e.repeat) {
        e.preventDefault(); // 長押しの繰り返し（ボタンのEnter連打含む）で誤爆しない
        return;
      }
      // ボタンにフォーカスがあるときは、そのボタンの標準動作に任せる
      const onButton =
        e.target instanceof HTMLElement && e.target.closest("button") !== null;
      if (onButton) return;
      e.preventDefault();
      if (screen === "play") {
        if (buying) return; // 2択はボタンで選ぶ
        if (paused) setPaused(false);
        else reel();
      } else start(); // タイトル: はじめる / 結果: もういちど
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [buying, paused, reel, screen, start]);

  const copyChallenge = useCallback(async () => {
    const g = gameRef.current;
    const caught = KINDS.reduce((a, k) => a + g.counts[k], 0);
    const text = `つりぼり ${g.score}点（${rankFor(g.score)}ランク）えさ10個で${caught}匹つれた。超えてみて！`;
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("done");
      window.setTimeout(() => setCopyState("idle"), 2000);
    } catch {
      setCopyText(text);
      setCopyState("fallback");
    }
  }, []);

  const g = gameRef.current;
  const secLeft = Math.ceil(g.timeLeft / 1000);
  const sunset = screen === "play" && GAME_MS - g.timeLeft >= SUNSET_AT;
  const biteStage = g.phase === "bite" ? stageOf(g.t - g.phaseStart) : 0;
  const bestData = best.data?.best ?? null;
  const caughtTotal = KINDS.reduce((a, k) => a + g.counts[k], 0);
  const next = nextRankFor(g.score);
  const cost = buyCost(g.buys);

  const bigButton =
    "w-full touch-manipulation rounded-[12px] border-4 border-[var(--ink)] bg-[var(--coral)] py-3.5 text-[22px] font-black text-[var(--paper)] shadow-[0_6px_0_var(--ink)] active:translate-y-1 active:shadow-[0_2px_0_var(--ink)] [@media(max-height:660px)]:py-2.5";

  return (
    <div
      className="mx-auto flex h-[100dvh] w-full max-w-[430px] flex-col overflow-hidden bg-[var(--paper)] text-[var(--ink)] select-none"
      onContextMenu={(e) => e.preventDefault()}
    >
      <SafeAreaTopScrim backgroundColor={PAPER} />

      {screen === "title" && (
        <>
          <div className="px-5 pt-3 text-center [@media(max-height:660px)]:pt-2">
            <h1 className="text-[32px] leading-none font-black tracking-wide">つりぼり</h1>
            <p className="mt-1.5 text-[22px] leading-tight font-black text-[var(--coral)]">
              えさは10個だけ。
            </p>
            <p className="mt-0.5 text-[14px]">60びょう、！でタップ。まつほど大物、でも逃げる。</p>
          </div>
          <div className="relative min-h-0 flex-1">
            <Scene game={null} idle />
          </div>
          <div className="px-5 pb-safe">
            <div className="pointer-events-none mb-3 grid grid-cols-3 gap-2 text-center text-[14px] leading-tight [@media(max-height:660px)]:mb-2">
              <div className="rounded-[12px] border-4 border-[var(--ink)] bg-[var(--paper)] px-1 py-2 [@media(max-height:660px)]:py-1">
                <svg viewBox="-52 -30 104 60" className="mx-auto h-9 w-16 [@media(max-height:660px)]:h-6" aria-hidden>
                  <FishShape kind="oo" color={INK} opacity={0.38} silhouette />
                </svg>
                かげが
                <br />
                ちかづく
              </div>
              <div className="rounded-[12px] border-4 border-[var(--ink)] bg-[var(--paper)] px-1 py-2 [@media(max-height:660px)]:py-1">
                <div className="text-[32px] leading-9 font-black text-[var(--coral)] [@media(max-height:660px)]:leading-6">
                  !
                </div>
                でたらタップ
                <br />
                まつと大物
              </div>
              <div className="rounded-[12px] border-4 border-[var(--ink)] bg-[var(--paper)] px-1 py-2 [@media(max-height:660px)]:py-1">
                <div className="flex h-9 flex-wrap content-center items-center justify-center gap-1 px-2 [@media(max-height:660px)]:h-6" aria-hidden>
                  {Array.from({ length: BAIT_START }).map((_, i) => (
                    <span key={i} className="inline-block h-2.5 w-2.5 rounded-full border-2 border-[var(--ink)] bg-[var(--coral)]" />
                  ))}
                </div>
                小魚・外しで
                <br />
                えさ-1
              </div>
            </div>
            {bestData && (
              <p className="mb-2 text-center text-[17px]">
                ベスト <span className="text-[22px] font-black">{bestData.score}</span> てん（
                {bestData.rank}）
              </p>
            )}
            <button
              type="button"
              className={bigButton}
              onPointerDown={(e) => {
                e.preventDefault();
                start();
              }}
              onClick={(e) => {
                if (e.detail === 0) start(); // キーボード操作用
              }}
            >
              はじめる
            </button>
            <div className="mt-1 flex items-center justify-between pb-1 text-[14px]">
              <button
                type="button"
                aria-label="おとの切り替え"
                className="min-h-11 touch-manipulation rounded-[12px] px-4 py-2 underline decoration-4 underline-offset-4"
                onPointerDown={(e) => {
                  e.preventDefault();
                  setSoundOn((v) => !v);
                }}
                onClick={(e) => {
                  if (e.detail === 0) setSoundOn((v) => !v);
                }}
              >
                おと {soundOn ? "あり" : "なし"}
              </button>
              <button
                type="button"
                className="min-h-11 touch-manipulation rounded-[12px] px-4 py-2 underline decoration-4 underline-offset-4"
                onPointerDown={(e) => {
                  e.preventDefault();
                  const r = runSelfTest();
                  setTestResult(r.ok ? `じこテスト ぜんぶOK（${r.total}こ）` : `NG: ${r.fails.join("、")}`);
                }}
                onClick={(e) => {
                  if (e.detail !== 0) return;
                  const r = runSelfTest();
                  setTestResult(r.ok ? `じこテスト ぜんぶOK（${r.total}こ）` : `NG: ${r.fails.join("、")}`);
                }}
              >
                じこテスト
              </button>
            </div>
            {testResult && (
              <p role="status" className="pb-2 text-center text-[14px]">
                {testResult}
              </p>
            )}
          </div>
        </>
      )}

      {screen === "play" && (
        <>
          <div className="px-4 pt-2">
            {/* HUDは秒と点とえさ残数が主役 */}
            <div className="flex items-end justify-between gap-2">
              <div className="text-[14px] leading-none">
                のこり{" "}
                <span className={`text-[32px] font-black ${secLeft <= 10 ? "text-[var(--coral)]" : ""}`}>
                  {secLeft}
                </span>
              </div>
              <div className="text-center" aria-label={`えさ のこり${g.bait}こ`}>
                <div className="text-[14px] leading-none">
                  えさ{" "}
                  <span
                    className={`text-[32px] font-black ${g.bait <= 3 ? "anim-wiggle inline-block text-[var(--coral)]" : ""}`}
                  >
                    {g.bait}
                  </span>
                </div>
                <div className="mt-1 flex justify-center gap-[3px]" aria-hidden>
                  {Array.from({ length: Math.max(BAIT_START, g.bait) }).map((_, i) => (
                    <span
                      key={i}
                      className={`inline-block h-2.5 w-2.5 rounded-full border-2 border-[var(--ink)] ${
                        i < g.bait ? "bg-[var(--coral)]" : "bg-[var(--paper)] opacity-50"
                      }`}
                    />
                  ))}
                </div>
              </div>
              <div className="text-right text-[14px] leading-none">
                <span className="text-[32px] font-black">{g.score}</span> てん
              </div>
            </div>
            <div className="mt-2 h-4 overflow-hidden rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--paper)]">
              <div
                className={`h-full ${secLeft <= 10 ? "bg-[var(--coral)]" : "bg-[var(--pond)]"}`}
                style={{ width: `${(g.timeLeft / GAME_MS) * 100}%` }}
              />
            </div>
            <div className="mt-1.5 flex h-9 items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[14px]">
                {g.combo >= 2 ? (
                  <span className="font-black text-[var(--coral)]">れんぞく ×{g.combo}</span>
                ) : (
                  <span>つれた {caughtTotal}ひき</span>
                )}
                {sunset && (
                  <span className="rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--coral)] px-2 py-0.5 font-black text-[var(--paper)]">
                    ゆうまずめ
                  </span>
                )}
              </div>
              {/* 待つ判断の目安: 段階ドット */}
              <div className="flex items-center gap-1.5" aria-hidden>
                {g.phase === "bite" && (
                  <>
                    <span className="text-[12px]">まつほど大物</span>
                    {[0, 1, 2].map((i) => (
                      <span
                        key={i}
                        className={`inline-block rounded-full border-[3px] border-[var(--ink)] ${
                          i <= biteStage ? "bg-[var(--coral)]" : "bg-[var(--paper)]"
                        }`}
                        style={{ width: 12 + i * 4, height: 12 + i * 4 }}
                      />
                    ))}
                  </>
                )}
              </div>
              <button
                type="button"
                aria-label="一時停止"
                className="h-9 touch-manipulation rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--paper)] px-3 text-[14px] font-black"
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!buying) setPaused(true);
                }}
                onClick={(e) => {
                  if (e.detail === 0 && !buying) setPaused(true);
                }}
              >
                やすむ
              </button>
            </div>
          </div>

          <div
            className="relative min-h-0 flex-1 touch-none"
            onPointerDown={(e) => {
              // 2本目の指でも取りこぼさない（同時押しの誤爆はフェーズ側で吸収する）
              e.preventDefault();
              reel();
            }}
            role="button"
            aria-label="池をタップしてあげる"
            tabIndex={-1}
          >
            <Scene game={g} idle={false} />
            {g.message && g.t < g.message.until && !buying && (
              <div className="pointer-events-none absolute top-[4%] left-1/2 -translate-x-1/2">
                <div
                  key={g.message.text + String(g.message.until)}
                  className="anim-pop rounded-[12px] border-4 border-[var(--ink)] bg-[var(--paper)] px-4 py-1 text-[22px] font-black whitespace-nowrap"
                >
                  {g.message.text}
                </div>
              </div>
            )}
            {paused && !buying && (
              <div
                className="absolute inset-0 flex items-center justify-center bg-[var(--paper)]/80"
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation(); // 池タップとして誤爆しない
                }}
              >
                <div className="rounded-[12px] border-4 border-[var(--ink)] bg-[var(--paper)] px-6 py-4 text-center">
                  <p className="mb-3 text-[22px] font-black">やすんでるよ</p>
                  <button
                    type="button"
                    className="touch-manipulation rounded-[12px] border-4 border-[var(--ink)] bg-[var(--coral)] px-8 py-3 text-[22px] font-black text-[var(--paper)] shadow-[0_5px_0_var(--ink)] active:translate-y-1 active:shadow-[0_2px_0_var(--ink)]"
                    onPointerDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setPaused(false);
                    }}
                    onClick={(e) => {
                      if (e.detail === 0) setPaused(false);
                    }}
                  >
                    つづける
                  </button>
                </div>
              </div>
            )}
            {buying && (
              <div
                className="absolute inset-0 flex items-center justify-center bg-[var(--paper)]/85 px-5"
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation(); // 池タップとして誤爆しない
                }}
              >
                <div className="w-full max-w-[340px] rounded-[12px] border-4 border-[var(--ink)] bg-[var(--paper)] px-5 py-4 text-center">
                  <p className="text-[22px] font-black">えさが なくなった！</p>
                  <p className="mt-1 text-[14px]">
                    のこり{secLeft}びょう ・ {g.score}てん
                  </p>
                  <button
                    type="button"
                    disabled={g.score < cost}
                    className="mt-4 w-full touch-manipulation rounded-[12px] border-4 border-[var(--ink)] bg-[var(--coral)] px-4 py-3.5 text-[22px] font-black text-[var(--paper)] shadow-[0_5px_0_var(--ink)] active:translate-y-1 active:shadow-[0_2px_0_var(--ink)] disabled:opacity-45 disabled:shadow-none"
                    onPointerDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      buyBait();
                    }}
                    onClick={(e) => {
                      if (e.detail === 0) buyBait();
                    }}
                  >
                    {cost}てんで えさ5こ かう
                  </button>
                  {g.score < cost && (
                    <p className="mt-1.5 text-[12px]">あと{cost - g.score}てん たりない</p>
                  )}
                  <button
                    type="button"
                    className="mt-3 w-full touch-manipulation rounded-[12px] border-4 border-[var(--ink)] bg-[var(--paper)] px-4 py-3 text-[22px] font-black"
                    onPointerDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      finish();
                    }}
                    onClick={(e) => {
                      if (e.detail === 0) finish();
                    }}
                  >
                    おわる
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="px-5 pb-safe">
            <button
              type="button"
              className={`${bigButton} mb-3 ${g.phase === "bite" && biteStage === 2 ? "bg-[var(--sun)] text-[var(--ink)]" : ""}`}
              style={{ touchAction: "none" }} // なぞってもスクロールに横取りされない
              onPointerDown={(e) => {
                e.preventDefault();
                reel();
              }}
              onClick={(e) => {
                if (e.detail === 0) reel(); // キーボード操作用
              }}
            >
              あげる！
            </button>
          </div>
        </>
      )}

      {screen === "result" && (
        <>
          <div className="relative min-h-0 flex-1">
            <Scene
              game={g}
              idle
              moodOverride={
                caughtTotal === 0 || rankFor(g.score) === "D"
                  ? "sad"
                  : rankFor(g.score) === "S" || rankFor(g.score) === "A"
                    ? "happy"
                    : "normal"
              }
            />
          </div>
          <div className="overflow-y-auto px-5 pb-safe">
            <div className="flex items-center justify-center gap-4">
              <div className="anim-pop flex h-[72px] w-[72px] items-center justify-center rounded-full border-4 border-[var(--ink)] bg-[var(--sun)] text-[32px] leading-none font-black">
                {rankFor(g.score)}
              </div>
              <div>
                <div className="text-[14px] leading-none">とくてん</div>
                <div className="text-[32px] leading-tight font-black">{shownScore}</div>
                {isNewBest ? (
                  <div className="anim-wiggle inline-block rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--coral)] px-2 py-0.5 text-[14px] font-black text-[var(--paper)]">
                    ベストこうしん！
                  </div>
                ) : (
                  bestData && (
                    <div className="text-[14px]">ベスト {Math.max(bestData.score, g.score)} てん</div>
                  )
                )}
              </div>
            </div>
            <p className="mt-1.5 text-center text-[17px] font-black">
              {next
                ? `あと${next.need}てんで ${next.rank}ランク`
                : "さいこうランク！"}
            </p>

            {/* 釣った魚の図鑑 */}
            <p className="mt-2 text-center text-[14px]">きょうの ずかん</p>
            <div className="pointer-events-none mt-1 flex items-end justify-center gap-x-3">
              {KINDS.map((k) => (
                <div key={k} className="text-center">
                  <svg viewBox="-52 -34 104 68" className="h-9 w-[54px]" aria-hidden>
                    <FishShape
                      kind={k}
                      color={g.counts[k] > 0 ? FISH[k].color : INK}
                      opacity={g.counts[k] > 0 ? 1 : 0.22}
                      silhouette={g.counts[k] === 0}
                    />
                  </svg>
                  <div className="-mt-1 text-[12px] leading-tight">
                    {g.counts[k] > 0 ? (
                      <>
                        {FISH[k].name}
                        <br />×{g.counts[k]}
                      </>
                    ) : (
                      "？？？"
                    )}
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-1.5 text-center text-[14px]">
              {caughtTotal}ひき ・ さいだい れんぞく ×{g.maxCombo} ・ えさのこり {g.bait}こ
            </p>

            {saveState === "saving" && (
              <p role="status" className="mt-1 text-center text-[14px]">
                ほぞんちゅう…
              </p>
            )}
            {saveState === "error" && (
              <div className="mt-2 flex items-center justify-center gap-3">
                <p role="alert" className="text-[14px] font-black text-[var(--coral)]">
                  ほぞんできなかった
                </p>
                <button
                  type="button"
                  className="min-h-11 touch-manipulation rounded-[12px] border-4 border-[var(--ink)] bg-[var(--sun)] px-4 py-1.5 text-[17px] font-black"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    attemptSave();
                  }}
                  onClick={(e) => {
                    if (e.detail === 0) attemptSave();
                  }}
                >
                  もういちどほぞん
                </button>
              </div>
            )}

            <button
              type="button"
              className={`${bigButton} mt-3`}
              onPointerDown={(e) => {
                e.preventDefault();
                start();
              }}
              onClick={(e) => {
                if (e.detail === 0) start();
              }}
            >
              もういちど
            </button>
            <div className="mt-2.5 flex gap-2.5">
              <button
                type="button"
                className="min-h-11 flex-1 touch-manipulation rounded-[12px] border-4 border-[var(--ink)] bg-[var(--paper)] py-2 text-[17px] font-black"
                onPointerDown={(e) => {
                  e.preventDefault();
                  void copyChallenge();
                }}
                onClick={(e) => {
                  if (e.detail === 0) void copyChallenge();
                }}
              >
                {copyState === "done" ? "コピーした！" : "挑戦状をコピー"}
              </button>
              <button
                type="button"
                className="min-h-11 flex-1 touch-manipulation rounded-[12px] border-4 border-[var(--ink)] bg-[var(--paper)] py-2 text-[17px] font-black"
                onPointerDown={(e) => {
                  e.preventDefault();
                  setScreen("title");
                }}
                onClick={(e) => {
                  if (e.detail === 0) setScreen("title");
                }}
              >
                タイトルへ
              </button>
            </div>
            {copyState === "fallback" && (
              <p className="mt-2 rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--paper)] px-3 py-2 text-center text-[14px] select-text">
                {copyText}
              </p>
            )}
            <p className="mt-2.5 pb-3 text-center text-[12px]">
              隣の店：さかなすくい ／ ヨーヨーつり（あおまる商店街）
            </p>
          </div>
        </>
      )}
    </div>
  );
}
