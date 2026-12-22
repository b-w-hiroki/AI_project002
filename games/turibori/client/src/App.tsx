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

/* あおまる基準v2（ゲーム色 #3f9fd8）透過PNGをbase64埋め込み。外部リクエストなし。 */
const AOMARU = {
  side: "data:image/png;base64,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",
} as const;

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
      {/* あおまるv2横向きPNG（足元は従来の254に合わせる） */}
      <image href={AOMARU.side} x={22} y={116} width={129} height={140} />
      {/* 麦わら帽子（衣装1点。横向きPNGの頭に合わせて重ねる） */}
      <g transform={mood === "sad" ? "rotate(-7 99 142)" : undefined}>
        <path d="M74,140 Q98,112 124,140Z" fill={SUN} stroke={INK} strokeWidth={4} strokeLinejoin="round" />
        <ellipse cx={99} cy={142} rx={42} ry={8.4} fill={SUN} stroke={INK} strokeWidth={4} />
        <path d="M78,136 Q99,127 120,136" fill="none" stroke={CORAL} strokeWidth={6} />
      </g>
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
