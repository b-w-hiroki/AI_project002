import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";

/* ---------- ルール（純粋関数：自己テスト対象） ---------- */

type Rank = "S" | "A" | "B" | "C" | "D";
type ItemKind = "egg" | "golden" | "bomb";

const GAME_SECONDS = 60;
const CATCH_Y = 86; // 巣のふち（ステージ高さ%）
const GROUND_Y = 94;
const NEST_HALF = 11.5; // 巣の半分の幅（ステージ幅%）
const NEST_CAPACITY = 10; // 巣は満杯になる
const HATCH_BONUS = 300;
const BOMB_PENALTY = 200;
const BOMB_SPILL = 3; // 爆弾で巣からこぼれる卵
const FEVER_SECONDS = 8;

function rankFor(score: number): Rank {
  if (score >= 8500) return "S";
  if (score >= 6500) return "A";
  if (score >= 4500) return "B";
  if (score >= 2500) return "C";
  return "D";
}

function pointsFor(kind: ItemKind, fever: boolean): number {
  const base = kind === "golden" ? 300 : kind === "egg" ? 100 : 0;
  return fever ? base * 2 : base;
}

/** 巣がたまるほど受け口は広がるが、重くて動きは少し鈍る（リスクとリターン） */
function catchHalf(nestFill: number): number {
  return NEST_HALF + nestFill * 0.14;
}
function moveLerp(nestFill: number): number {
  return 15 - nestFill * 0.55;
}

function isCatch(itemX: number, birdX: number, nestFill = 0): boolean {
  return Math.abs(itemX - birdX) <= catchHalf(nestFill);
}

/** 卵を巣へ。満杯で孵化し、余りは次の巣へ持ち越す */
function nestAfterCatch(
  fill: number,
  kind: ItemKind,
): { fill: number; hatched: boolean } {
  const next = fill + (kind === "golden" ? 2 : 1);
  if (next >= NEST_CAPACITY) return { fill: next - NEST_CAPACITY, hatched: true };
  return { fill: next, hatched: false };
}

function nestAfterBomb(fill: number): number {
  return Math.max(0, fill - BOMB_SPILL);
}

/** 連続キャッチで育つ称号 */
const TITLES: { combo: number; name: string }[] = [
  { combo: 0, name: "ひよっこ親鳥" },
  { combo: 5, name: "かけだし親鳥" },
  { combo: 10, name: "巣の番人" },
  { combo: 15, name: "たまご名人" },
  { combo: 25, name: "伝説の親鳥" },
];

function titleForCombo(maxCombo: number): string {
  let name = TITLES[0]?.name ?? "";
  for (const t of TITLES) if (maxCombo >= t.combo) name = t.name;
  return name;
}

function nextTitle(maxCombo: number): { combo: number; name: string } | null {
  return TITLES.find((t) => t.combo > maxCombo) ?? null;
}

/** 鳥の目標位置はステージ幅の 10〜90% に収める */
function clampTargetX(x: number): number {
  return Math.max(10, Math.min(90, x));
}

function applyBomb(score: number): number {
  return Math.max(0, score - BOMB_PENALTY);
}

function pickKind(r: number, bombP: number, goldenP = 0.05): ItemKind {
  if (r < bombP) return "bomb";
  if (r < bombP + goldenP) return "golden";
  return "egg";
}

/** 起伏3波：序盤は巣をためる → ラッシュ → 爆弾まつり */
function waveFor(elapsed: number): 0 | 1 | 2 {
  if (elapsed >= 40) return 2;
  if (elapsed >= 20) return 1;
  return 0;
}

const WAVES = [
  { spawnMs: 780, fallSpeed: 28, bombP: 0.12, goldenP: 0.05 },
  { spawnMs: 540, fallSpeed: 36, bombP: 0.18, goldenP: 0.06 },
  { spawnMs: 520, fallSpeed: 44, bombP: 0.3, goldenP: 0.09 },
] as const;

function difficulty(elapsed: number) {
  return WAVES[waveFor(elapsed)];
}

function runSelfTest(): { passed: number; total: number } {
  const checks: boolean[] = [
    rankFor(8500) === "S" && rankFor(8499) === "A" && rankFor(0) === "D",
    rankFor(6500) === "A" && rankFor(4500) === "B" && rankFor(2500) === "C",
    isCatch(50, 50) && isCatch(61.5, 50) && !isCatch(62, 50),
    isCatch(62.5, 50, 10) && catchHalf(10) > catchHalf(0) && moveLerp(10) < moveLerp(0),
    applyBomb(500) === 300 && applyBomb(100) === 0,
    pointsFor("egg", false) === 100 &&
      pointsFor("egg", true) === 200 &&
      pointsFor("golden", true) === 600,
    pickKind(0.01, 0.2) === "bomb" &&
      pickKind(0.22, 0.2) === "golden" &&
      pickKind(0.9, 0.2) === "egg",
    waveFor(0) === 0 && waveFor(20) === 1 && waveFor(40) === 2 &&
      difficulty(45).bombP > difficulty(5).bombP &&
      difficulty(25).spawnMs < difficulty(5).spawnMs,
    nestAfterCatch(9, "egg").hatched && nestAfterCatch(9, "egg").fill === 0 &&
      nestAfterCatch(9, "golden").fill === 1 && !nestAfterCatch(3, "egg").hatched,
    nestAfterBomb(8) === 5 && nestAfterBomb(2) === 0,
    titleForCombo(0) === "ひよっこ親鳥" && titleForCombo(10) === "巣の番人" &&
      titleForCombo(99) === "伝説の親鳥" && nextTitle(10)?.combo === 15 &&
      nextTitle(25) === null,
    clampTargetX(-20) === 10 && clampTargetX(50) === 50 && clampTargetX(140) === 90,
  ];
  return { passed: checks.filter(Boolean).length, total: checks.length };
}

/* ---------- 絵（SVG、6色のみ） ---------- */

const INK = "#24313d";
const BLUE = "#2b7cd3";
const YELLOW = "#ffc93c";
const BROWN = "#8a5a2b";
const WHITE = "#fffdf5";

function EggSvg({ golden = false }: { golden?: boolean }) {
  return (
    <svg viewBox="0 0 40 50" className="h-full w-full" aria-hidden="true">
      <path
        d="M20 3 C29 3 36 18 36 30 C36 42 29 47 20 47 C11 47 4 42 4 30 C4 18 11 3 20 3 Z"
        fill={golden ? YELLOW : WHITE}
        stroke={INK}
        strokeWidth="3.5"
      />
      {golden ? (
        <path
          d="M20 15 l3.2 6.6 7.3 1 -5.3 5.1 1.3 7.2 -6.5 -3.4 -6.5 3.4 1.3 -7.2 -5.3 -5.1 7.3 -1 Z"
          fill={WHITE}
          stroke={INK}
          strokeWidth="2"
          strokeLinejoin="round"
        />
      ) : (
        <>
          <circle cx="14" cy="24" r="2.6" fill={BLUE} />
          <circle cx="26" cy="33" r="2.2" fill={BLUE} />
          <circle cx="17" cy="39" r="1.8" fill={BLUE} />
        </>
      )}
    </svg>
  );
}

function BombSvg() {
  return (
    <svg viewBox="0 0 48 52" className="h-full w-full" aria-hidden="true">
      <path
        d="M28 12 C32 4 38 3 42 7"
        fill="none"
        stroke={INK}
        strokeWidth="3.5"
        strokeLinecap="round"
      />
      <path
        d="M42 1 l1.8 4.2 4.2 -1.8 -2.6 3.8 3.8 2.6 -4.5.6.6 4.5 -3.3 -3 -3.3 3 .6 -4.5 -4.5 -.6 3.8 -2.6 -2.6 -3.8 4.2 1.8 Z"
        fill={YELLOW}
        stroke={INK}
        strokeWidth="1.8"
        strokeLinejoin="round"
        transform="translate(-3 -1) scale(0.92)"
      />
      <rect x="19" y="10" width="12" height="8" rx="2" fill={BROWN} stroke={INK} strokeWidth="3" />
      <circle cx="24" cy="34" r="17" fill={INK} />
      <circle cx="17" cy="27" r="4.5" fill={WHITE} />
    </svg>
  );
}

function BirdSvg({
  mood,
  eggsInNest,
}: {
  mood: "normal" | "happy" | "dizzy";
  eggsInNest: number;
}) {
  return (
    <svg viewBox="0 0 170 150" className="h-full w-full" aria-hidden="true">
      {/* とさか */}
      <path d="M70 22 C64 8 54 4 46 8 C56 12 58 20 58 28 Z" fill={BLUE} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
      <path d="M86 18 C86 4 78 -2 70 0 C78 6 78 14 76 22 Z" fill={BLUE} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" transform="translate(6 4)" />
      {/* 体 */}
      <ellipse cx="85" cy="66" rx="50" ry="46" fill={BLUE} stroke={INK} strokeWidth="4" />
      <ellipse cx="85" cy="84" rx="30" ry="26" fill={WHITE} />
      {/* 羽 */}
      <path d="M40 62 C26 72 26 92 40 100 C48 88 48 74 40 62 Z" fill={BLUE} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
      <path d="M130 62 C144 72 144 92 130 100 C122 88 122 74 130 62 Z" fill={BLUE} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
      {/* 目 */}
      {mood === "dizzy" ? (
        <>
          <path d="M58 48 l14 14 M72 48 L58 62" stroke={INK} strokeWidth="5" strokeLinecap="round" />
          <path d="M98 48 l14 14 M112 48 L98 62" stroke={INK} strokeWidth="5" strokeLinecap="round" />
          <path d="M30 30 l2 5 5 -2 -4 4 4 4 -5 -1 -1 5 -3 -5 -5 1 4 -4 -4 -4 5 1 Z" fill={YELLOW} stroke={INK} strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M138 24 l2 5 5 -2 -4 4 4 4 -5 -1 -1 5 -3 -5 -5 1 4 -4 -4 -4 5 1 Z" fill={YELLOW} stroke={INK} strokeWidth="1.6" strokeLinejoin="round" />
        </>
      ) : mood === "happy" ? (
        <>
          <path d="M56 56 C61 48 70 48 75 56" fill="none" stroke={INK} strokeWidth="5" strokeLinecap="round" />
          <path d="M95 56 C100 48 109 48 114 56" fill="none" stroke={INK} strokeWidth="5" strokeLinecap="round" />
        </>
      ) : (
        <>
          <circle cx="65" cy="54" r="9" fill={WHITE} stroke={INK} strokeWidth="3" />
          <circle cx="105" cy="54" r="9" fill={WHITE} stroke={INK} strokeWidth="3" />
          <circle cx="66" cy="55" r="4" fill={INK} />
          <circle cx="106" cy="55" r="4" fill={INK} />
          <circle cx="67.5" cy="53.5" r="1.4" fill={WHITE} />
          <circle cx="107.5" cy="53.5" r="1.4" fill={WHITE} />
        </>
      )}
      {/* ほっぺ・くちばし */}
      <circle cx="50" cy="72" r="6" fill={YELLOW} />
      <circle cx="120" cy="72" r="6" fill={YELLOW} />
      <path
        d={mood === "dizzy" ? "M76 74 h18 l-9 10 Z" : "M74 70 h22 l-11 13 Z"}
        fill={YELLOW}
        stroke={INK}
        strokeWidth="3.5"
        strokeLinejoin="round"
      />
      {/* 巣の中の卵：たまるほど山になる（下段6・上段4で満杯） */}
      {Array.from({ length: Math.min(NEST_CAPACITY, eggsInNest) }).map((_, i) => {
        const top = i >= 6;
        const col = top ? i - 6 : i;
        return (
          <ellipse
            key={i}
            cx={top ? 52 + col * 22 : 40 + col * 18}
            cy={top ? 92 : 104}
            rx="9"
            ry="11"
            fill={WHITE}
            stroke={INK}
            strokeWidth="3"
          />
        );
      })}
      {/* 巣 */}
      <path
        d="M22 108 L148 108 C142 134 118 146 85 146 C52 146 28 134 22 108 Z"
        fill={BROWN}
        stroke={INK}
        strokeWidth="4"
        strokeLinejoin="round"
      />
      <path d="M34 122 C58 114 112 114 136 122" fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" />
      <path d="M46 134 C68 127 102 127 124 134" fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" />
      <path d="M52 110 l10 12 M85 110 v14 M118 110 l-10 12" stroke={INK} strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/** 孵化したひな。地面に残って見守る */
function ChickSvg() {
  return (
    <svg viewBox="0 0 60 56" className="h-full w-full" aria-hidden="true">
      <path d="M30 10 C28 3 23 1 19 3 C24 5 25 9 25 13 Z" fill={YELLOW} stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
      <ellipse cx="30" cy="32" rx="21" ry="19" fill={YELLOW} stroke={INK} strokeWidth="3" />
      <circle cx="23" cy="29" r="2.8" fill={INK} />
      <circle cx="37" cy="29" r="2.8" fill={INK} />
      <path d="M25 35 h10 l-5 6 Z" fill={BROWN} stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M22 51 v4 M38 51 v4" stroke={INK} strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

function StarBurst({ color = YELLOW }: { color?: string }) {
  return (
    <svg viewBox="0 0 100 100" className="h-full w-full" aria-hidden="true">
      <path
        d="M50 2 L59 32 L88 16 L70 42 L98 46 L72 60 L90 84 L62 72 L56 98 L44 72 L16 86 L30 60 L2 52 L28 40 L12 16 L40 30 Z"
        fill={color}
        stroke={INK}
        strokeWidth="3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CrackSvg() {
  return (
    <svg viewBox="0 0 60 34" className="h-full w-full" aria-hidden="true">
      <ellipse cx="30" cy="27" rx="22" ry="6" fill={YELLOW} stroke={INK} strokeWidth="3" />
      <path d="M12 24 l7 -12 6 7 6 -11 6 8 6 -6 5 14 Z" fill={WHITE} stroke={INK} strokeWidth="3" strokeLinejoin="round" />
    </svg>
  );
}

function Clouds() {
  return (
    <svg
      viewBox="0 0 390 560"
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-0 h-full w-full"
      aria-hidden="true"
    >
      <g fill={WHITE} opacity="0.55">
        <ellipse cx="58" cy="96" rx="36" ry="14" />
        <ellipse cx="82" cy="88" rx="24" ry="12" />
        <ellipse cx="336" cy="170" rx="38" ry="15" />
        <ellipse cx="312" cy="162" rx="22" ry="11" />
      </g>
      {/* 上の枝（背景は空気：細く、端だけ） */}
      <path d="M-6 22 C48 8 96 12 132 34" fill="none" stroke={BROWN} strokeWidth="10" strokeLinecap="round" />
      <path d="M396 18 C348 6 304 10 270 30" fill="none" stroke={BROWN} strokeWidth="10" strokeLinecap="round" />
    </svg>
  );
}

/* ---------- ゲーム状態 ---------- */

interface Item {
  id: number;
  kind: ItemKind;
  x: number;
  y: number;
  speed: number;
  sway: number;
}
interface FloatText {
  id: number;
  x: number;
  y: number;
  text: string;
  big: boolean;
  born: number;
}
interface Burst {
  id: number;
  x: number;
  y: number;
  kind: "boom" | "crack" | "spark";
  born: number;
}

interface Game {
  timeLeft: number;
  elapsed: number;
  score: number;
  combo: number;
  maxCombo: number;
  caught: number;
  avoided: number;
  birdX: number;
  targetX: number;
  tilt: number;
  items: Item[];
  floats: FloatText[];
  bursts: Burst[];
  spawnIn: number;
  nextId: number;
  nestFill: number;
  hatches: number;
  wave: 0 | 1 | 2;
  feverGauge: number;
  feverLeft: number;
  bannerText: string;
  bannerAt: number;
  stunLeft: number;
  happyLeft: number;
  shakeAt: number;
}

function freshGame(): Game {
  return {
    timeLeft: GAME_SECONDS,
    elapsed: 0,
    score: 0,
    combo: 0,
    maxCombo: 0,
    caught: 0,
    avoided: 0,
    birdX: 50,
    targetX: 50,
    tilt: 0,
    items: [],
    floats: [],
    bursts: [],
    spawnIn: 350,
    nextId: 1,
    nestFill: 0,
    hatches: 0,
    wave: 0,
    feverGauge: 0,
    feverLeft: 0,
    bannerText: "",
    bannerAt: -10,
    stunLeft: 0,
    happyLeft: 0,
    shakeAt: -10,
  };
}

type Screen = "title" | "playing" | "result";

export function App() {
  const queryClient = useQueryClient();
  const [screen, setScreen] = useState<Screen>("title");
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(
    () => typeof localStorage !== "undefined" && localStorage.getItem("tamago-muted") === "1",
  );
  const [testResult, setTestResult] = useState(runSelfTest);
  const [resultScoreShown, setResultScoreShown] = useState(0);
  const [, setFrame] = useState(0);

  const gameRef = useRef<Game>(freshGame());
  const pausedRef = useRef(false);
  const savedRef = useRef(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const activePointerRef = useRef<number | null>(null);
  // 触れている全ての指。主の指が離れたら残りの指へ引き継ぐ（二本指・置き直し対策）
  const pointersRef = useRef(
    new Map<number, { x: number; anchorX: number; anchorTarget: number; mode: "absolute" | "relative" }>(),
  );
  const lastSaveRef = useRef<{ score: number; caught: number; maxCombo: number; rank: Rank } | null>(null);
  const keysRef = useRef<Set<string>>(new Set());
  const audioRef = useRef<AudioContext | null>(null);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  const bestQuery = useQuery({
    queryKey: ["best"],
    queryFn: () => api.getBest({}),
  });
  const saveMutation = useMutation({
    mutationFn: (args: { score: number; caught: number; maxCombo: number; rank: Rank }) =>
      api.saveResult(args),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["best"] }),
    onError: () => {},
  });

  const tone = useCallback(
    (from: number, to: number, dur: number, type: OscillatorType = "sine", delay = 0) => {
      if (mutedRef.current) return;
      try {
        audioRef.current ??= new AudioContext();
        const ctx = audioRef.current;
        if (ctx.state === "suspended") void ctx.resume();
        const t0 = ctx.currentTime + delay;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(from, t0);
        osc.frequency.exponentialRampToValueAtTime(Math.max(30, to), t0 + dur);
        gain.gain.setValueAtTime(0.16, t0);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + dur);
      } catch {
        /* 音が出なくても遊べる */
      }
    },
    [],
  );

  const startGame = useCallback(() => {
    gameRef.current = freshGame();
    savedRef.current = false;
    pausedRef.current = false;
    activePointerRef.current = null;
    pointersRef.current.clear();
    keysRef.current.clear();
    setPaused(false);
    saveMutation.reset();
    setScreen("playing");
    tone(523, 784, 0.14, "triangle");
    tone(784, 1046, 0.16, "triangle", 0.1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tone]);

  const finishGame = useCallback(() => {
    const g = gameRef.current;
    setScreen("result");
    setResultScoreShown(0);
    tone(659, 659, 0.14, "triangle");
    tone(784, 784, 0.14, "triangle", 0.13);
    tone(1046, 1318, 0.3, "triangle", 0.26);
    if (!savedRef.current) {
      savedRef.current = true;
      lastSaveRef.current = {
        score: g.score,
        caught: g.caught,
        maxCombo: g.maxCombo,
        rank: rankFor(g.score),
      };
      saveMutation.mutate(lastSaveRef.current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tone]);

  /* メインループ */
  useEffect(() => {
    if (screen !== "playing") return;
    let raf = 0;
    let last: number | null = null;
    const step = (now: number) => {
      raf = requestAnimationFrame(step);
      const dt = last === null ? 0 : Math.max(0, Math.min(0.05, (now - last) / 1000));
      last = now;
      if (pausedRef.current) return;
      const g = gameRef.current;
      g.elapsed += dt;
      g.timeLeft -= dt;
      if (g.timeLeft <= 0) {
        g.timeLeft = 0;
        setFrame((f) => f + 1);
        finishGame();
        return;
      }
      const diff = difficulty(g.elapsed);
      const wave = waveFor(g.elapsed);
      if (wave !== g.wave) {
        g.wave = wave;
        g.bannerText = wave === 1 ? "たまごラッシュ！" : "爆弾まつり！";
        g.bannerAt = g.elapsed;
        tone(wave === 1 ? 784 : 330, wave === 1 ? 1174 : 196, 0.28, "triangle");
      }
      const fever = g.feverLeft > 0;
      if (fever) {
        g.feverLeft -= dt;
        g.feverGauge = Math.max(0, (g.feverLeft / FEVER_SECONDS) * 100);
      }
      g.stunLeft = Math.max(0, g.stunLeft - dt);
      g.happyLeft = Math.max(0, g.happyLeft - dt);

      // キーボード押しっぱなし移動（毎秒 85%）
      const keys = keysRef.current;
      const keyDir =
        (keys.has("ArrowRight") || keys.has("d") ? 1 : 0) -
        (keys.has("ArrowLeft") || keys.has("a") ? 1 : 0);
      if (keyDir !== 0) {
        g.targetX = clampTargetX(g.targetX + keyDir * 85 * dt);
      }

      // 鳥の移動（巣が重いほど少し鈍る）
      if (g.stunLeft <= 0) {
        const dx = g.targetX - g.birdX;
        g.birdX += dx * Math.min(1, dt * moveLerp(g.nestFill));
        g.tilt = Math.max(-14, Math.min(14, dx * 0.9));
      } else {
        g.tilt *= 0.9;
      }

      // 出現
      g.spawnIn -= dt * 1000;
      if (g.spawnIn <= 0) {
        g.spawnIn = diff.spawnMs * (fever ? 0.62 : 1) * (0.85 + Math.random() * 0.3);
        const kind = pickKind(
          Math.random(),
          fever ? diff.bombP / 2 : diff.bombP,
          fever ? diff.goldenP + 0.04 : diff.goldenP,
        );
        g.items.push({
          id: g.nextId++,
          kind,
          x: 9 + Math.random() * 82,
          y: -4,
          speed: diff.fallSpeed * (0.9 + Math.random() * 0.25) * (kind === "golden" ? 1.22 : 1),
          sway: Math.random() * Math.PI * 2,
        });
      }

      // 落下と判定
      const remaining: Item[] = [];
      for (const item of g.items) {
        const prevY = item.y;
        item.y += item.speed * dt;
        if (prevY < CATCH_Y && item.y >= CATCH_Y && isCatch(item.x, g.birdX, g.nestFill)) {
          if (item.kind === "bomb") {
            const spilled = Math.min(BOMB_SPILL, g.nestFill);
            g.score = applyBomb(g.score);
            g.combo = 0;
            g.nestFill = nestAfterBomb(g.nestFill);
            g.stunLeft = 0.9;
            g.shakeAt = g.elapsed;
            g.feverGauge = fever ? g.feverGauge : Math.max(0, g.feverGauge - 35);
            g.bursts.push({ id: g.nextId++, x: g.birdX, y: CATCH_Y - 4, kind: "boom", born: g.elapsed });
            g.floats.push({
              id: g.nextId++,
              x: g.birdX,
              y: CATCH_Y - 12,
              text: spilled > 0 ? `-${BOMB_PENALTY} 巣-${spilled}` : `-${BOMB_PENALTY}`,
              big: true,
              born: g.elapsed,
            });
            tone(200, 40, 0.45, "sawtooth");
          } else {
            const pts = pointsFor(item.kind, fever);
            g.score += pts;
            g.caught += 1;
            g.combo += 1;
            g.maxCombo = Math.max(g.maxCombo, g.combo);
            g.happyLeft = 0.35;
            g.bursts.push({ id: g.nextId++, x: item.x, y: CATCH_Y - 3, kind: "spark", born: g.elapsed });
            g.floats.push({ id: g.nextId++, x: item.x, y: CATCH_Y - 10, text: `+${pts}`, big: item.kind === "golden", born: g.elapsed });
            if (item.kind === "golden") {
              tone(880, 880, 0.1, "triangle");
              tone(1174, 1174, 0.1, "triangle", 0.08);
              tone(1568, 1568, 0.18, "triangle", 0.16);
            } else {
              tone(620 + Math.min(g.combo, 20) * 24, 940 + Math.min(g.combo, 20) * 24, 0.12, "triangle");
            }
            if (g.combo > 0 && g.combo % 10 === 0) {
              const bonus = fever ? 400 : 200;
              g.score += bonus;
              g.floats.push({ id: g.nextId++, x: 50, y: 34, text: `${g.combo}コンボ +${bonus}`, big: true, born: g.elapsed });
              tone(1046, 1568, 0.22, "triangle");
            }
            // 称号：連続の節目で名乗る
            const earned = TITLES.find((t) => t.combo === g.combo && t.combo > 0);
            if (earned) {
              g.bannerText = `称号「${earned.name}」`;
              g.bannerAt = g.elapsed;
            }
            // 巣へたまる。満杯で孵化し、ひなが地面に残る
            const nest = nestAfterCatch(g.nestFill, item.kind);
            g.nestFill = nest.fill;
            if (nest.hatched) {
              g.hatches += 1;
              const bonus = fever ? HATCH_BONUS * 2 : HATCH_BONUS;
              g.score += bonus;
              g.happyLeft = 0.7;
              g.bursts.push({ id: g.nextId++, x: g.birdX, y: CATCH_Y - 8, kind: "spark", born: g.elapsed });
              g.floats.push({ id: g.nextId++, x: 50, y: 42, text: `満杯！ひな誕生 +${bonus}`, big: true, born: g.elapsed });
              if (!fever) g.feverGauge += 25;
              tone(659, 659, 0.11, "triangle", 0.05);
              tone(880, 880, 0.11, "triangle", 0.16);
              tone(1174, 1568, 0.26, "triangle", 0.27);
            }
            if (!fever) {
              g.feverGauge += item.kind === "golden" ? 18 : 11;
              if (g.feverGauge >= 100) {
                g.feverGauge = 100;
                g.feverLeft = FEVER_SECONDS;
                g.bannerText = "フィーバー！";
                g.bannerAt = g.elapsed;
                tone(784, 784, 0.12, "square");
                tone(988, 988, 0.12, "square", 0.11);
                tone(1318, 1568, 0.3, "square", 0.22);
              }
            }
          }
          continue;
        }
        if (item.y >= GROUND_Y) {
          if (item.kind === "bomb") {
            g.avoided += 1;
            g.score += 30;
            if (!fever) g.feverGauge = Math.min(99, g.feverGauge + 4);
            g.floats.push({ id: g.nextId++, x: item.x, y: GROUND_Y - 8, text: "よけた +30", big: false, born: g.elapsed });
            tone(440, 660, 0.1, "sine");
          } else {
            g.combo = 0;
            if (!fever) g.feverGauge = Math.max(0, g.feverGauge - 8);
            g.bursts.push({ id: g.nextId++, x: item.x, y: GROUND_Y, kind: "crack", born: g.elapsed });
            tone(300, 140, 0.18, "sine");
          }
          continue;
        }
        remaining.push(item);
      }
      g.items = remaining;
      g.floats = g.floats.filter((f) => g.elapsed - f.born < 0.85);
      g.bursts = g.bursts.filter((b) => g.elapsed - b.born < 0.55);
      setFrame((f) => f + 1);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [screen, finishGame, tone]);

  /* 結果スコアのカウントアップ */
  useEffect(() => {
    if (screen !== "result") return;
    const target = gameRef.current.score;
    let started: number | null = null;
    let raf = 0;
    const tick = (now: number) => {
      started ??= now;
      const p = Math.max(0, Math.min(1, (now - started) / 900));
      setResultScoreShown(Math.round(target * (1 - (1 - p) * (1 - p))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [screen]);

  const moveBirdTo = useCallback((clientX: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    gameRef.current.targetX = clampTargetX(pct);
  }, []);

  const setPausedBoth = useCallback((value: boolean) => {
    pausedRef.current = value;
    setPaused(value);
    if (value) keysRef.current.clear();
    // 再開時は指の状態を捨てる（非表示中に離れた指が残って次の操作を塞がないように）
    if (!value) {
      activePointerRef.current = null;
      pointersRef.current.clear();
    }
  }, []);

  /* キーボード: ←→/AD 押しっぱなし移動、Esc/P 一時停止、Enter/Space 開始 */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat && !(screen === "playing" && ["ArrowLeft", "ArrowRight", "a", "d", "A", "D"].includes(e.key))) return;
      if (screen === "playing") {
        if (e.key === "Escape" || e.key === "p" || e.key === "P") {
          setPausedBoth(!pausedRef.current);
          e.preventDefault();
          return;
        }
        if (pausedRef.current) return;
        if (["ArrowLeft", "ArrowRight", "a", "d", "A", "D"].includes(e.key)) {
          keysRef.current.add(e.key.toLowerCase() === "a" || e.key.toLowerCase() === "d" ? e.key.toLowerCase() : e.key);
          e.preventDefault();
        }
      } else if (e.key === "Enter" || e.key === " ") {
        // ボタンにフォーカスがあるときはボタン自身のクリックに任せる（二重開始防止）
        if ((e.target as HTMLElement | null)?.closest?.("button")) return;
        e.preventDefault();
        startGame();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.key);
      keysRef.current.delete(e.key.toLowerCase());
    };
    const onBlur = () => keysRef.current.clear();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      keysRef.current.clear();
    };
  }, [screen, setPausedBoth, startGame]);

  /* 別アプリ／別タブへ移ったら自動で一時停止（戻ったときに卵が落ち切っていないように） */
  useEffect(() => {
    if (screen !== "playing") return;
    const onVisibility = () => {
      if (document.hidden && !pausedRef.current) setPausedBoth(true);
    };
    const onHide = () => {
      if (!pausedRef.current) setPausedBoth(true);
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onHide);
    window.addEventListener("pagehide", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onHide);
      window.removeEventListener("pagehide", onHide);
    };
  }, [screen, setPausedBoth]);


  // 指が離れたら、残っている別の指へ操作を引き継ぐ（跳ばないよう基準を取り直す）
  const endPointer = useCallback((pointerId: number) => {
    pointersRef.current.delete(pointerId);
    if (activePointerRef.current !== pointerId) return;
    const next = pointersRef.current.entries().next();
    if (next.done) {
      activePointerRef.current = null;
      return;
    }
    const [nextId, rec] = next.value;
    rec.anchorX = rec.x;
    rec.anchorTarget = gameRef.current.targetX;
    rec.mode = "relative";
    activePointerRef.current = nextId;
  }, []);

  const toggleMute = () => {
    setMuted((m) => {
      localStorage.setItem("tamago-muted", m ? "0" : "1");
      return !m;
    });
  };

  const g = gameRef.current;
  const fever = g.feverLeft > 0;
  const best = saveMutation.data?.best ?? bestQuery.data?.best ?? null;
  const mood = g.stunLeft > 0 ? "dizzy" : g.happyLeft > 0 ? "happy" : "normal";
  const shaking = screen === "playing" && g.elapsed - g.shakeAt < 0.45;
  const showBanner = screen === "playing" && g.bannerText !== "" && g.elapsed - g.bannerAt < 1.4;

  const chip =
    "rounded-2xl border-[3px] border-[var(--ink)] bg-[var(--white)] px-3 py-1 shadow-[0_3px_0_var(--ink)]";
  const bigButton =
    "rounded-2xl border-[3px] border-[var(--ink)] bg-[var(--yellow)] px-10 py-3 text-lg text-[var(--ink)] shadow-[0_5px_0_var(--ink)]";
  const subButton =
    "rounded-2xl border-[3px] border-[var(--ink)] bg-[var(--white)] px-6 py-2 text-base text-[var(--ink)] shadow-[0_4px_0_var(--ink)]";

  return (
    <OneScreen maxWidth="27rem" className="px-3 py-3">
      <OneScreen.Fill>
        <div
          ref={stageRef}
          role="application"
          aria-label="たまごキャッチのステージ"
          className={`relative h-full w-full touch-none overflow-hidden rounded-2xl border-[3px] border-[var(--ink)] select-none [-webkit-touch-callout:none] ${
            shaking ? "anim-shake" : ""
          }`}
          style={{ background: fever && screen === "playing" ? YELLOW : "var(--sky)" }}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            if (screen !== "playing" || paused) return;
            // ボタン上のタップはボタンに任せる（キャプチャすると click がステージへ逸れる）
            const onButton = !!(e.target as HTMLElement).closest?.("button");
            if (onButton) return;
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              /* キャプチャできなくても通常の move で追える */
            }
            const rect = stageRef.current?.getBoundingClientRect();
            const yPct = rect && rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0;
            // 鳥より上で触れたらその位置へ即移動（指に鳥が隠れない）。
            // 鳥の近くから始めたら相対ドラッグ（鳥が指の下へ跳ばない）。
            const mode =
              e.pointerType === "mouse" || yPct < 0.68 ? "absolute" : "relative";
            pointersRef.current.set(e.pointerId, {
              x: e.clientX,
              anchorX: e.clientX,
              anchorTarget: gameRef.current.targetX,
              mode,
            });
            if (activePointerRef.current !== null) return; // 二本目は控え（主が離れたら引き継ぐ）
            activePointerRef.current = e.pointerId;
            if (mode === "absolute") moveBirdTo(e.clientX);
          }}
          onPointerMove={(e) => {
            if (screen !== "playing" || paused) return;
            const rec = pointersRef.current.get(e.pointerId);
            if (rec) rec.x = e.clientX;
            if (activePointerRef.current === null) {
              if (e.pointerType === "mouse") moveBirdTo(e.clientX); // ホバー追従
              return;
            }
            if (e.pointerId !== activePointerRef.current || !rec) return;
            if (rec.mode === "absolute") {
              moveBirdTo(e.clientX);
            } else {
              const rect = stageRef.current?.getBoundingClientRect();
              if (!rect || rect.width <= 0) return;
              const deltaPct = ((e.clientX - rec.anchorX) / rect.width) * 100;
              gameRef.current.targetX = clampTargetX(rec.anchorTarget + deltaPct);
            }
          }}
          onPointerUp={(e) => endPointer(e.pointerId)}
          onPointerCancel={(e) => endPointer(e.pointerId)}
          onLostPointerCapture={(e) => endPointer(e.pointerId)}
        >
          <Clouds />
          {/* 地面 */}
          <div className="pointer-events-none absolute right-0 bottom-0 left-0 h-[6%] border-t-[3px] border-[var(--ink)] bg-[var(--brown)]">
            <div className="flex h-full items-center justify-around" aria-hidden="true">
              {Array.from({ length: 7 }).map((_, i) => (
                <span key={i} className="block h-2 w-2 rounded-full bg-[var(--yellow)]" />
              ))}
            </div>
          </div>

          {screen === "title" && (
            <div className="absolute inset-0 flex touch-pan-y flex-col items-center justify-between gap-2 overflow-y-auto px-4 pt-6 pb-[10%] [@media(max-height:720px)]:pt-3 [@media(max-height:720px)]:pb-[5%]">
              <div className="text-center">
                <h1
                  className="text-2xl leading-none text-[var(--blue)] [@media(max-height:720px)]:text-xl"
                  style={{ textShadow: `3px 3px 0 ${WHITE}, 6px 6px 0 ${INK}` }}
                >
                  たまご
                  <br />
                  キャッチ
                </h1>
                <p className="mt-3 inline-block rounded-2xl [@media(max-height:720px)]:mt-2 border-[3px] border-[var(--ink)] bg-[var(--white)] px-4 py-1 text-base shadow-[0_3px_0_var(--ink)]">
                  巣は満杯になる。爆弾をよけろ
                </p>
              </div>

              <div className="relative flex flex-col items-center">
                <div className="anim-drop-hint mb-1 h-12 w-10 [@media(max-height:720px)]:h-8 [@media(max-height:720px)]:w-7" aria-hidden="true">
                  <EggSvg />
                </div>
                <div className="anim-bob w-36 [@media(max-height:720px)]:w-24" aria-hidden="true">
                  <BirdSvg mood="happy" eggsInNest={8} />
                </div>
                <p className="mt-2 text-center text-base" aria-label="指をすべらせるか、左右キーで鳥を動かす">
                  <span aria-hidden="true">◀ 指をすべらせる ▶</span>
                </p>
              </div>

              <div className="flex w-full flex-col items-center gap-3 [@media(max-height:720px)]:gap-2">
                <div className="flex items-stretch justify-center gap-2">
                  <div className={`${chip} flex items-center gap-1`}>
                    <span className="h-8 w-7" aria-hidden="true"><EggSvg /></span>
                    <span className="text-base">+100</span>
                  </div>
                  <div className={`${chip} flex items-center gap-1`}>
                    <span className="h-8 w-7" aria-hidden="true"><EggSvg golden /></span>
                    <span className="text-base">+300</span>
                  </div>
                  <div className={`${chip} flex items-center gap-1`}>
                    <span className="h-8 w-8" aria-hidden="true"><BombSvg /></span>
                    <span className="text-base whitespace-nowrap">よけて！</span>
                  </div>
                </div>
                <p className={`${chip} flex items-center gap-2 text-sm`}>
                  <span className="h-7 w-7" aria-hidden="true"><ChickSvg /></span>
                  巣が満杯で孵化 +{HATCH_BONUS}
                </p>

                <button type="button" className={bigButton} onClick={startGame}>
                  スタート
                </button>

                <div className="flex flex-wrap items-center justify-center gap-2 text-sm whitespace-nowrap">
                  {best && (
                    <span className={chip}>
                      ベスト {best.score.toLocaleString()}（{best.rank}）
                    </span>
                  )}
                  <button
                    type="button"
                    className={`${chip} min-h-11 px-4`}
                    aria-label={muted ? "音を出す" : "音を消す"}
                    onClick={toggleMute}
                  >
                    {muted ? "音なし" : "音あり"}
                  </button>
                  <button
                    type="button"
                    className={`${chip} min-h-11 px-4`}
                    aria-label="自己テストをもう一度やる"
                    onClick={() => setTestResult(runSelfTest())}
                  >
                    テスト {testResult.passed === testResult.total ? "✓" : "✗"}{" "}
                    {testResult.passed}/{testResult.total}
                  </button>
                </div>
              </div>
            </div>
          )}

          {screen !== "title" && (
            <>
              {/* 落ちてくるもの */}
              {screen === "playing" &&
                g.items.map((item) => (
                  <div
                    key={item.id}
                    className="pointer-events-none absolute"
                    style={{
                      left: `${item.x}%`,
                      top: `${item.y}%`,
                      width: item.kind === "bomb" ? "12%" : "10.5%",
                      transform: `translate(-50%, -100%) rotate(${Math.sin(g.elapsed * 4 + item.sway) * 10}deg)`,
                    }}
                    aria-hidden="true"
                  >
                    {item.kind === "bomb" ? (
                      <BombSvg />
                    ) : (
                      <EggSvg golden={item.kind === "golden"} />
                    )}
                  </div>
                ))}

              {/* 破裂・割れ・きらめき */}
              {screen === "playing" &&
                g.bursts.map((b) =>
                  b.kind === "crack" ? (
                    <div
                      key={b.id}
                      className="pointer-events-none absolute w-[15%]"
                      style={{ left: `${b.x}%`, top: `${b.y}%`, transform: "translate(-50%, -90%)" }}
                      aria-hidden="true"
                    >
                      <CrackSvg />
                    </div>
                  ) : (
                    <div
                      key={b.id}
                      className="anim-star pointer-events-none absolute"
                      style={{
                        left: `${b.x}%`,
                        top: `${b.y}%`,
                        width: b.kind === "boom" ? "34%" : "17%",
                        transform: "translate(-50%, -50%)",
                      }}
                      aria-hidden="true"
                    >
                      <StarBurst color={b.kind === "boom" ? YELLOW : WHITE} />
                    </div>
                  ),
                )}

              {/* 孵化したひなは地面に残る */}
              {g.hatches > 0 && (
                <div
                  className="pointer-events-none absolute right-1 bottom-[4.5%] left-1 flex items-end justify-between"
                  aria-label={`孵化したひな ${g.hatches} 羽`}
                >
                  {Array.from({ length: Math.min(8, g.hatches) }).map((_, i) => (
                    <span
                      key={i}
                      className="anim-bob block w-[9%]"
                      style={{ animationDelay: `${i * 0.18}s` }}
                      aria-hidden="true"
                    >
                      <ChickSvg />
                    </span>
                  ))}
                </div>
              )}

              {/* 鳥（受けとめるとぷにっと潰れる） */}
              <div
                className="pointer-events-none absolute w-[36%]"
                style={{
                  left: `${screen === "result" ? 50 : g.birdX}%`,
                  top: `${CATCH_Y}%`,
                  transform: `translate(-50%, -72%) rotate(${screen === "result" ? 0 : g.tilt}deg) scale(${
                    screen === "playing" && g.happyLeft > 0 ? "1.07, 0.92" : "1, 1"
                  })`,
                  transformOrigin: "50% 90%",
                }}
                aria-hidden="true"
              >
                <BirdSvg
                  mood={screen === "result" ? "happy" : mood}
                  eggsInNest={g.nestFill}
                />
              </div>

              {/* 得点の浮き文字 */}
              {screen === "playing" &&
                g.floats.map((f) => (
                  <div
                    key={f.id}
                    className={`anim-float-up pointer-events-none absolute whitespace-nowrap ${
                      f.big ? "text-lg" : "text-base"
                    }`}
                    style={{
                      left: `${f.x}%`,
                      top: `${f.y}%`,
                      color: WHITE,
                      textShadow: `2px 2px 0 ${INK}, -1px -1px 0 ${INK}, 1px -1px 0 ${INK}, -1px 1px 0 ${INK}`,
                    }}
                    aria-hidden="true"
                  >
                    {f.text}
                  </div>
                ))}

              {showBanner && (
                <div className="pointer-events-none absolute inset-x-0 top-[30%] flex justify-center px-4" aria-hidden="true">
                  <span
                    key={g.bannerAt}
                    className="anim-fever text-center text-xl text-[var(--blue)]"
                    style={{ textShadow: `3px 3px 0 ${WHITE}, 5px 5px 0 ${INK}` }}
                  >
                    {g.bannerText}
                  </span>
                </div>
              )}
            </>
          )}

          {screen === "playing" && (
            <>
              {/* HUD */}
              <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-3">
                <div className={`${chip} min-w-24 text-center`} aria-label={`スコア ${g.score}`}>
                  <div className="text-sm leading-none">スコア</div>
                  <div className="text-lg leading-tight">{g.score.toLocaleString()}</div>
                </div>
                <div className="flex flex-col items-center gap-1">
                  <div
                    className={`${chip} text-center ${g.timeLeft <= 10 ? "anim-wiggle bg-[var(--yellow)]" : ""}`}
                    aria-label={`のこり ${Math.ceil(g.timeLeft)} 秒`}
                  >
                    <span className="text-lg leading-tight">{Math.ceil(g.timeLeft)}</span>
                    <span className="text-sm"> 秒</span>
                  </div>
                  <div className="h-3 w-28 overflow-hidden rounded-2xl border-[3px] border-[var(--ink)] bg-[var(--white)]" aria-hidden="true">
                    <div
                      className="h-full"
                      style={{
                        width: `${(g.timeLeft / GAME_SECONDS) * 100}%`,
                        background: g.timeLeft <= 10 ? YELLOW : BLUE,
                      }}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  className={`${chip} pointer-events-auto min-h-11 px-4 text-base`}
                  aria-label="一時停止"
                  onClick={() => setPausedBoth(true)}
                >
                  とめる
                </button>
              </div>

              {/* コンボとフィーバーゲージ */}
              <div className="pointer-events-none absolute inset-x-0 top-24 flex flex-col items-center gap-1 px-6">
                {g.combo >= 2 && (
                  <div
                    key={g.combo}
                    className="anim-pop-in text-lg text-[var(--blue)]"
                    style={{ textShadow: `2px 2px 0 ${WHITE}` }}
                    aria-label={`${g.combo} コンボ`}
                  >
                    {g.combo} コンボ！
                  </div>
                )}
                <div className="flex w-full max-w-56 items-center gap-2" aria-label={fever ? "フィーバー中、得点2倍" : "フィーバーゲージ"}>
                  <span className="h-7 w-6 shrink-0" aria-hidden="true">
                    <EggSvg golden />
                  </span>
                  <div className="h-4 flex-1 overflow-hidden rounded-2xl border-[3px] border-[var(--ink)] bg-[var(--white)]" aria-hidden="true">
                    <div className="h-full bg-[var(--yellow)]" style={{ width: `${g.feverGauge}%` }} />
                  </div>
                  <span className="text-sm">{fever ? "2倍！" : "フィーバー"}</span>
                </div>
                <div
                  className="flex items-center gap-1"
                  aria-label={`巣の卵 ${g.nestFill} / ${NEST_CAPACITY}`}
                >
                  <span className="text-sm" aria-hidden="true">巣</span>
                  {Array.from({ length: NEST_CAPACITY }).map((_, i) => (
                    <span
                      key={i}
                      className="block h-3 w-3 rounded-full border-2 border-[var(--ink)]"
                      style={{ background: i < g.nestFill ? WHITE : "transparent" }}
                      aria-hidden="true"
                    />
                  ))}
                  {g.hatches > 0 && (
                    <span className="text-sm" aria-hidden="true">ひな×{g.hatches}</span>
                  )}
                </div>
              </div>

              {paused && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-[var(--sky)] px-6">
                  <p className="text-xl">ひとやすみ</p>
                  <button
                    type="button"
                    className={bigButton}
                    onClick={() => setPausedBoth(false)}
                  >
                    つづける
                  </button>
                  <button
                    type="button"
                    className={subButton}
                    onClick={() => {
                      setPausedBoth(false);
                      setScreen("title");
                    }}
                  >
                    タイトルへ
                  </button>
                </div>
              )}
            </>
          )}

          {screen === "result" && (
            <div className="absolute inset-0 flex touch-pan-y flex-col items-center overflow-y-auto px-4 pt-6 pb-[30%] [@media(max-height:720px)]:pt-3 [@media(max-height:720px)]:pb-[20%]">
              <div className="text-base leading-none">ランク</div>
              <div className="relative flex items-center justify-center">
                <div className="anim-pop-in h-32 w-32 [@media(max-height:720px)]:h-24 [@media(max-height:720px)]:w-24" aria-hidden="true">
                  <StarBurst />
                </div>
                <div className="absolute text-2xl leading-none text-[var(--blue)]" aria-label={`ランク ${rankFor(g.score)}`}>
                  {rankFor(g.score)}
                </div>
              </div>

              <div className="mt-1 text-center" aria-label={`スコア ${g.score}`}>
                <span className="text-2xl leading-none [@media(max-height:720px)]:text-xl">{resultScoreShown.toLocaleString()}</span>
                <span className="text-base"> 点</span>
              </div>

              <p
                className="anim-pop-in mt-2 rounded-2xl border-[3px] border-[var(--ink)] bg-[var(--white)] px-4 py-1 text-base shadow-[0_3px_0_var(--ink)]"
                aria-label={`称号 ${titleForCombo(g.maxCombo)}`}
              >
                称号「{titleForCombo(g.maxCombo)}」
              </p>
              {nextTitle(g.maxCombo) ? (
                <p className="mt-1 text-sm">
                  あと{(nextTitle(g.maxCombo)?.combo ?? 0) - g.maxCombo}連続で「
                  {nextTitle(g.maxCombo)?.name}」
                </p>
              ) : (
                <p className="mt-1 text-sm">称号コンプリート！</p>
              )}

              {saveMutation.data?.isNewBest && (
                <p className="anim-pop-in mt-2 rounded-2xl border-[3px] border-[var(--ink)] bg-[var(--yellow)] px-4 py-1 text-base shadow-[0_3px_0_var(--ink)]">
                  ベスト更新！
                </p>
              )}
              {saveMutation.isError && (
                <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                  <p className="rounded-2xl border-[3px] border-[var(--ink)] bg-[var(--white)] px-4 py-1 text-sm">
                    ベストを保存できませんでした
                  </p>
                  <button
                    type="button"
                    className={`${chip} min-h-11 px-4 text-base`}
                    disabled={saveMutation.isPending}
                    onClick={() => {
                      if (lastSaveRef.current) saveMutation.mutate(lastSaveRef.current);
                    }}
                  >
                    {saveMutation.isPending ? "保存中…" : "もう一度保存"}
                  </button>
                </div>
              )}

              <div className="mt-3 grid w-full max-w-72 grid-cols-2 gap-2">
                <div className={`${chip} flex items-center justify-center gap-1`} aria-label={`受けとめた卵 ${g.caught} 個`}>
                  <span className="h-8 w-7" aria-hidden="true"><EggSvg /></span>
                  <span className="text-lg">{g.caught}</span>
                </div>
                <div className={`${chip} flex items-center justify-center gap-2 whitespace-nowrap`} aria-label={`最大コンボ ${g.maxCombo}`}>
                  <span className="text-sm">最大コンボ</span>
                  <span className="text-lg">{g.maxCombo}</span>
                </div>
                <div className={`${chip} flex items-center justify-center gap-1`} aria-label={`よけた爆弾 ${g.avoided} 個`}>
                  <span className="h-8 w-8" aria-hidden="true"><BombSvg /></span>
                  <span className="text-lg">{g.avoided}</span>
                </div>
                <div className={`${chip} flex items-center justify-center gap-1`} aria-label={`孵化したひな ${g.hatches} 羽`}>
                  <span className="h-8 w-8" aria-hidden="true"><ChickSvg /></span>
                  <span className="text-lg">{g.hatches}</span>
                </div>
              </div>

              {best && !saveMutation.data?.isNewBest && (
                <p className="mt-3 text-base">
                  ベスト {best.score.toLocaleString()}（{best.rank}）
                </p>
              )}

              <div className="mt-5 flex items-center gap-3 [@media(max-height:720px)]:mt-3">
                <button type="button" className={subButton} onClick={() => setScreen("title")}>
                  タイトル
                </button>
                <button type="button" className={bigButton} onClick={startGame}>
                  もう一度
                </button>
              </div>
            </div>
          )}
        </div>
      </OneScreen.Fill>
    </OneScreen>
  );
}
