import {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen, SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";

// 紙色＋墨＋鳥青。黄は金風船だけの差し色、赤は警告と賭けの印だけ
const INK = "#2b2118";
const PAPER = "#fffaf0";
const WHITE = "#ffffff";
const BLUE = "#3f9fd8";
const BLUE2 = "#2f7fb8";
const PALE = "#dceef7";
const YELLOW = "#f6b73c";
const RED = "#d93a2b";
const MUTED = "#8a7a68";

const GAME_SECONDS = 60;
const MAX_BALLOONS = 18;
const LIVES = 3;
// ライフは得点で買い戻す。選択は爆弾を割った直後の大きな2択だけ
const LIFE_COST = 200;
const GOLD_POINTS = 50;
const GOLD_LIFE_SEC = 2.4;
// 金風船は中盤以降、決まった時刻に一瞬だけ現れる
const GOLD_TIMES = [21, 34, 47, 54];
// 突風は羽ばたきの予告（1.2秒）のあと1.8秒吹く
const GUST_TIMES = [27, 43];
const GUST_WARN_SEC = 1.2;
const GUST_SEC = 1.8;
// タップの指ぶれで隣を割らない距離。これを超えて動いたら「なぞり」として判定する
const DRAG_THRESHOLD_PX = 10;
// 結果表示直後の連打で「もういちど」を誤って押さないための待ち時間
const RESULT_GUARD_MS = 600;
// 買い戻しの2択も、なぞりの指が離れる前に押せないよう少し待つ
const CHOICE_GUARD_MS = 400;

type Rank = "S" | "A" | "B" | "C" | "D";
type Kind = "normal" | "gold" | "bomb";
type Screen = "title" | "playing" | "result";
type PhaseKey = "early" | "breath" | "late" | "rush";

interface Balloon {
  id: number;
  kind: Kind;
  color: string;
  x: number; // % of stage width
  y: number; // % of stage height (top)
  size: number; // px width
  speed: number; // % per second upward
  phase: number;
  expiresAt: number | null; // 金風船が消える時刻（経過秒）
}

interface Particle {
  id: number;
  x: number;
  y: number;
  color: string;
  text: string | null;
  danger?: boolean;
}

export function rankFor(score: number): Rank {
  if (score >= 800) return "S";
  if (score >= 600) return "A";
  if (score >= 420) return "B";
  if (score >= 250) return "C";
  return "D";
}

export function nextRankInfo(score: number): { next: Rank; need: number } | null {
  const steps: { rank: Rank; at: number }[] = [
    { rank: "C", at: 250 },
    { rank: "B", at: 420 },
    { rank: "A", at: 600 },
    { rank: "S", at: 800 },
  ];
  for (const s of steps) {
    if (score < s.at) return { next: s.rank, need: s.at - score };
  }
  return null;
}

/**
 * 爆弾のそばの風船ほど高得点。安全な風船だけでは点が伸びない。
 * 距離はステージ%座標（縦は画面が長いぶん重みを付ける）。
 */
export function riskBonusFor(b: Balloon, balloons: Balloon[]): number {
  if (b.kind === "bomb") return 0;
  let nearest = Infinity;
  for (const q of balloons) {
    if (q.kind !== "bomb") continue;
    const d = Math.hypot(b.x - q.x, (b.y - q.y) * 1.4);
    if (d < nearest) nearest = d;
  }
  if (nearest <= 16) return 30;
  if (nearest <= 26) return 15;
  return 0;
}

export function pointsFor(kind: Kind, riskBonus = 0): number {
  const base = kind === "gold" ? GOLD_POINTS : 10;
  return base + riskBonus;
}

export function canBuyLife(score: number): boolean {
  return score >= LIFE_COST;
}

export function shareTextFor(score: number, rank: Rank): string {
  const nr = nextRankInfo(score);
  const tail = nr ? `あと${nr.need}点で${nr.next}ランク。` : "最高ランク！";
  return `ふうせんわり ${score}点（${rank}ランク）金風船は一瞬だけ。爆弾のそばを狙える？${tail} #あおまる商店街`;
}

/** 時間波：序盤ゆるやか→中盤ほっと一息→終盤速く小さい→ラスト10秒ラッシュ */
export function phaseFor(elapsed: number): {
  key: PhaseKey;
  spawn: number;
  speedMul: number;
  sizeMin: number;
  sizeMax: number;
  bombRate: number;
} {
  if (elapsed < 15)
    return { key: "early", spawn: 0.74, speedMul: 0.82, sizeMin: 64, sizeMax: 86, bombRate: 0.1 };
  if (elapsed < 30)
    return { key: "breath", spawn: 0.68, speedMul: 0.76, sizeMin: 78, sizeMax: 100, bombRate: 0.08 };
  if (elapsed < 50)
    return { key: "late", spawn: 0.46, speedMul: 1.28, sizeMin: 50, sizeMax: 68, bombRate: 0.16 };
  return { key: "rush", spawn: 0.3, speedMul: 1.42, sizeMin: 54, sizeMax: 74, bombRate: 0.14 };
}

/** 突風の状態。予告中はあおまるが羽ばたく */
export function gustAt(elapsed: number): { state: "warn" | "gust"; dir: 1 | -1 } | null {
  for (let i = 0; i < GUST_TIMES.length; i++) {
    const t = GUST_TIMES[i] ?? 0;
    const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;
    if (elapsed >= t - GUST_WARN_SEC && elapsed < t) return { state: "warn", dir };
    if (elapsed >= t && elapsed < t + GUST_SEC) return { state: "gust", dir };
  }
  return null;
}

/**
 * 指の位置 (px, ステージ左上原点) が風船に当たっているか。
 * 当たっていれば中心への近さ（0=中心, 1=縁）を、はずれれば null を返す。
 * 見た目より一回り大きく判定して指で隠れても取りこぼさない。
 * ただし、なぞり中の爆弾だけは判定をほぼ見た目どおりにし、
 * 指の下に隠れた爆弾を巻き込んで割る理不尽を減らす。
 */
export function balloonHit(
  b: Balloon,
  px: number,
  py: number,
  stageW: number,
  stageH: number,
  swayX: number,
  drag: boolean,
): number | null {
  const cx = (b.x / 100) * stageW + swayX;
  const cy = (b.y / 100) * stageH;
  const pad = drag && b.kind === "bomb" ? 2 : 16;
  const rx = b.size / 2 + pad;
  const ry = (b.size * (b.kind === "bomb" ? 1.25 : 1.38)) / 2 + pad;
  const d = ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2;
  return d <= 1 ? d : null;
}

const RANK_COMMENT: Record<Rank, string> = {
  S: "すごい！ふうせんマスター！",
  A: "めちゃくちゃ上手！",
  B: "いい調子！",
  C: "その調子！",
  D: "もう一回いこう！",
};

const NORMAL_COLORS = [BLUE, "#7fc8e8", WHITE, BLUE2, BLUE];

function mkBalloon(partial: Partial<Balloon>): Balloon {
  return {
    id: 0,
    kind: "normal",
    color: BLUE,
    x: 50,
    y: 50,
    size: 60,
    speed: 0,
    phase: 0,
    expiresAt: null,
    ...partial,
  };
}

function runSelfTests(): { name: string; ok: boolean }[] {
  const bomb = mkBalloon({ id: 1, kind: "bomb", color: INK });
  const near = mkBalloon({ id: 2, x: 58, y: 50 });
  const mid = mkBalloon({ id: 3, x: 72, y: 50 });
  const far = mkBalloon({ id: 4, x: 95, y: 50 });
  return [
    { name: "800点でランクS / 799点でA", ok: rankFor(800) === "S" && rankFor(799) === "A" },
    { name: "あと◯点で次のランク", ok: nextRankInfo(790)?.need === 10 && nextRankInfo(800) === null },
    { name: "通常10点・金50点", ok: pointsFor("normal") === 10 && pointsFor("gold") === 50 },
    {
      name: "爆弾のそばほど高得点",
      ok:
        riskBonusFor(near, [bomb, near]) === 30 &&
        riskBonusFor(mid, [bomb, mid]) === 15 &&
        riskBonusFor(far, [bomb, far]) === 0,
    },
    { name: "ライフは3つ・買い戻し200点", ok: LIVES === 3 && canBuyLife(200) && !canBuyLife(199) },
    {
      name: "時間波の4段階",
      ok:
        phaseFor(5).key === "early" &&
        phaseFor(20).key === "breath" &&
        phaseFor(40).key === "late" &&
        phaseFor(55).key === "rush",
    },
    {
      name: "中盤は大きい・終盤は速く小さい",
      ok: phaseFor(20).sizeMin > phaseFor(40).sizeMin && phaseFor(40).speedMul > phaseFor(20).speedMul,
    },
    { name: "金風船は中盤以降に一瞬だけ", ok: (GOLD_TIMES[0] ?? 0) >= 20 && GOLD_LIFE_SEC <= 3 },
    {
      name: "突風は予告つき",
      ok: gustAt(26)?.state === "warn" && gustAt(27.5)?.state === "gust" && gustAt(30) === null,
    },
    { name: "制限時間は60秒・同時18こまで", ok: GAME_SECONDS === 60 && MAX_BALLOONS === 18 },
    {
      name: "なぞり判定は見た目より広い",
      ok: (() => {
        const b = mkBalloon({});
        return balloonHit(b, 242, 300, 400, 600, 0, true) !== null && balloonHit(b, 260, 300, 400, 600, 0, true) === null;
      })(),
    },
    {
      name: "なぞり中の爆弾は巻き込まない",
      ok: balloonHit(bomb, 242, 300, 400, 600, 0, false) !== null && balloonHit(bomb, 242, 300, 400, 600, 0, true) === null,
    },
    { name: "挑戦状に点とフックが入る", ok: shareTextFor(500, "B").includes("500点") && shareTextFor(500, "B").includes("金風船は一瞬だけ") },
    { name: "結果・2択ボタンは誤爆防止つき", ok: RESULT_GUARD_MS === 600 && CHOICE_GUARD_MS === 400 },
  ];
}

function BalloonSvg({
  kind,
  color,
  size,
  className,
}: {
  kind: Kind;
  color: string;
  size: number;
  className?: string;
}) {
  if (kind === "bomb") {
    return (
      <svg width={size} height={size * 1.25} viewBox="0 0 80 100" aria-hidden="true" className={className}>
        <path d="M40 22 Q52 8 64 12" fill="none" stroke={INK} strokeWidth="4" strokeLinecap="round" />
        <path d="M64 2 L68 10 L76 8 L70 14 L76 20 L67 19 L64 27 L61 19 L52 20 L58 14 L52 8 L60 10 Z" fill={YELLOW} stroke={INK} strokeWidth="3" strokeLinejoin="round" />
        <circle cx="40" cy="56" r="32" fill={INK} />
        <circle cx="29" cy="52" r="5" fill={WHITE} />
        <circle cx="51" cy="52" r="5" fill={WHITE} />
        <path d="M30 70 Q40 62 50 70" fill="none" stroke={WHITE} strokeWidth="4" strokeLinecap="round" />
        <ellipse cx="28" cy="40" rx="7" ry="11" fill={WHITE} opacity="0.35" transform="rotate(-18 28 40)" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size * 1.38} viewBox="0 0 80 110" aria-hidden="true" className={className}>
      <path d="M40 82 Q30 92 40 100 Q48 106 42 110" fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" />
      <polygon points="34,74 46,74 40,84" fill={color} stroke={INK} strokeWidth="3" strokeLinejoin="round" />
      <ellipse cx="40" cy="38" rx="30" ry="37" fill={color} stroke={INK} strokeWidth="4" />
      <ellipse cx="28" cy="24" rx="7" ry="13" fill={WHITE} opacity="0.85" transform="rotate(-16 28 24)" />
      {kind === "gold" && (
        <path d="M40 26 L44 36 L55 37 L46 44 L49 55 L40 48 L31 55 L34 44 L25 37 L36 36 Z" fill={WHITE} stroke={INK} strokeWidth="3" strokeLinejoin="round" />
      )}
    </svg>
  );
}

type BirdMood = "normal" | "cheer" | "shock" | "flap" | "black";

function Bird({ mood, size = 92 }: { mood: BirdMood; size?: number }) {
  const body = mood === "black" ? INK : BLUE;
  const belly = mood === "black" ? "#4a3f35" : WHITE;
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
      <path d="M52 22 Q48 8 38 6 Q50 16 50 24 Q56 10 68 8 Q58 18 60 26" fill={body} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      <ellipse cx="60" cy="68" rx="40" ry="38" fill={body} stroke={INK} strokeWidth="4" />
      <ellipse cx="66" cy="82" rx="22" ry="20" fill={belly} />
      {mood === "cheer" || mood === "flap" ? (
        <>
          <path d="M26 62 Q4 44 8 24 Q28 30 34 52 Z" fill={body} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
          {mood === "flap" && (
            <path d="M94 62 Q114 46 110 28 Q92 34 86 54 Z" fill={body} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
          )}
        </>
      ) : (
        <path d="M28 60 Q10 74 18 92 Q34 86 36 68 Z" fill={body} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      )}
      <polygon points="92,58 112,66 92,76" fill={mood === "black" ? MUTED : YELLOW} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      {mood === "black" ? (
        <>
          <path d="M63 47 L77 61 M77 47 L63 61" stroke={WHITE} strokeWidth="5" strokeLinecap="round" />
          <path d="M80 84 Q88 78 96 84" fill="none" stroke={WHITE} strokeWidth="4" strokeLinecap="round" />
        </>
      ) : mood === "shock" ? (
        <>
          <circle cx="70" cy="54" r="9" fill={WHITE} stroke={INK} strokeWidth="3" />
          <circle cx="70" cy="54" r="3" fill={INK} />
          <ellipse cx="88" cy="84" rx="6" ry="8" fill={INK} />
        </>
      ) : (
        <>
          <circle cx="70" cy="54" r="5" fill={INK} />
          <circle cx="72" cy="52" r="2" fill={WHITE} />
          <path d="M80 78 Q88 84 96 78" fill="none" stroke={INK} strokeWidth="4" strokeLinecap="round" />
        </>
      )}
      {mood !== "black" && <circle cx="52" cy="70" r="7" fill={RED} opacity="0.55" />}
      <path d="M48 106 L48 114 M72 106 L72 114" stroke={INK} strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

function Heart({ filled }: { filled: boolean }) {
  return (
    <svg width="26" height="24" viewBox="0 0 26 24" aria-hidden="true">
      <path
        d="M13 22 C4 15 1 10.5 1 6.8 C1 3.4 3.6 1 6.8 1 C9.3 1 11.8 2.5 13 4.6 C14.2 2.5 16.7 1 19.2 1 C22.4 1 25 3.4 25 6.8 C25 10.5 22 15 13 22 Z"
        fill={filled ? RED : WHITE}
        stroke={INK}
        strokeWidth="2.4"
        strokeLinejoin="round"
        opacity={filled ? 1 : 0.45}
      />
    </svg>
  );
}

function Clouds() {
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden="true">
      <div className="absolute left-[4%] top-[10%] h-8 w-24 rounded-full bg-white opacity-70" />
      <div className="absolute left-[12%] top-[7%] h-10 w-14 rounded-full bg-white opacity-70" />
      <div className="absolute right-[5%] top-[18%] h-7 w-20 rounded-full bg-white opacity-60" />
      <div className="absolute right-[14%] top-[15%] h-9 w-12 rounded-full bg-white opacity-60" />
    </div>
  );
}

interface GameState {
  balloons: Balloon[];
  score: number;
  combo: number;
  maxCombo: number;
  popped: number;
  bombs: number;
  lives: number;
  timeLeft: number;
  elapsed: number;
  spawnIn: number;
  shake: number;
  phrase: string;
  phraseUntil: number;
  shockUntil: number;
  phaseKey: PhaseKey;
  goldIdx: number;
  choice: boolean;
  ended: boolean;
  endedByBomb: boolean;
  nextId: number;
  colorIdx: number;
}

function freshGame(): GameState {
  return {
    balloons: [],
    score: 0,
    combo: 0,
    maxCombo: 0,
    popped: 0,
    bombs: 0,
    lives: LIVES,
    timeLeft: GAME_SECONDS,
    elapsed: 0,
    spawnIn: 0,
    shake: 0,
    phrase: "わるよー！",
    phraseUntil: 0,
    shockUntil: 0,
    phaseKey: "early",
    goldIdx: 0,
    choice: false,
    ended: false,
    endedByBomb: false,
    nextId: 1,
    colorIdx: 0,
  };
}

export function App() {
  const queryClient = useQueryClient();
  const [screen, setScreen] = useState<Screen>("title");
  const [particles, setParticles] = useState<Particle[]>([]);
  const [soundOn, setSoundOn] = useState(true);
  const [showTests, setShowTests] = useState(false);
  const [resultInfo, setResultInfo] = useState<{ isNewBest: boolean; bestScore: number } | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [countUp, setCountUp] = useState(0);
  const [paused, setPaused] = useState(false);
  const [choiceOpen, setChoiceOpen] = useState(false);
  const [choiceReady, setChoiceReady] = useState(false);
  const [resultReady, setResultReady] = useState(false);
  const [copyLabel, setCopyLabel] = useState("挑戦状をコピー");
  const [copyFallback, setCopyFallback] = useState<string | null>(null);
  const [, force] = useReducer((n: number) => n + 1, 0);
  const g = useRef<GameState>(freshGame());
  const savedRef = useRef(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  // 押している指ごとの位置。二本指でも互いに奪い合わない
  const pointersRef = useRef(
    new Map<number, { x: number; y: number; startX: number; startY: number; dragging: boolean }>(),
  );
  const pauseStartRef = useRef<number | null>(null);
  const audioRef = useRef<AudioContext | null>(null);
  const soundRef = useRef(true);
  soundRef.current = soundOn;

  const best = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const save = useMutation({
    mutationFn: (args: { score: number; popped: number; maxCombo: number; rank: Rank }) =>
      api.saveScore(args),
    onSuccess: (data) => {
      setResultInfo(data);
      setSaveFailed(false);
      queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: () => setSaveFailed(true),
  });

  const beep = useCallback((freqFrom: number, freqTo: number, dur: number, type: OscillatorType, vol = 0.16) => {
    if (!soundRef.current) return;
    try {
      audioRef.current ??= new AudioContext();
      const ctx = audioRef.current;
      if (ctx.state === "suspended") void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqFrom, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, freqTo), ctx.currentTime + dur);
      gain.gain.setValueAtTime(vol, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + dur);
    } catch {
      // 音が出なくてもゲームは続く
    }
  }, []);

  // 止まっている間はタイマーも風船も進めない。再開時に吹き出し等の期限もずらす
  const freezeClock = useCallback(() => {
    if (pauseStartRef.current === null) pauseStartRef.current = Date.now();
    pointersRef.current.clear();
  }, []);
  const resumeClock = useCallback(() => {
    if (pauseStartRef.current !== null) {
      const shift = Date.now() - pauseStartRef.current;
      pauseStartRef.current = null;
      const s = g.current;
      if (s.phraseUntil > 0) s.phraseUntil += shift;
      if (s.shockUntil > 0) s.shockUntil += shift;
    }
  }, []);

  const setPause = useCallback(
    (next: boolean) => {
      if (g.current.choice) return; // 2択の間はすでに止まっている
      if (next) freezeClock();
      else resumeClock();
      setPaused(next);
    },
    [freezeClock, resumeClock],
  );

  const spawn = useCallback((startY?: number) => {
    const s = g.current;
    const phase = phaseFor(s.elapsed);
    const kind: Kind = Math.random() < phase.bombRate ? "bomb" : "normal";
    const color =
      kind === "bomb" ? INK : (NORMAL_COLORS[s.colorIdx++ % NORMAL_COLORS.length] ?? BLUE);
    const size =
      kind === "bomb" ? 56 : phase.sizeMin + Math.random() * (phase.sizeMax - phase.sizeMin);
    s.balloons.push({
      id: s.nextId++,
      kind,
      color,
      x: 14 + Math.random() * 72,
      y: startY ?? 106,
      size,
      speed: (11 + Math.random() * 3.5) * phase.speedMul * (kind === "bomb" ? 0.9 : 1),
      phase: Math.random() * Math.PI * 2,
      expiresAt: null,
    });
  }, []);

  const spawnGold = useCallback(() => {
    const s = g.current;
    s.balloons.push({
      id: s.nextId++,
      kind: "gold",
      color: YELLOW,
      x: 20 + Math.random() * 60,
      y: 34 + Math.random() * 26,
      size: 46,
      speed: 5.5,
      phase: Math.random() * Math.PI * 2,
      expiresAt: s.elapsed + GOLD_LIFE_SEC,
    });
    s.phrase = "金風船！いまだ！";
    s.phraseUntil = Date.now() + 1500;
    beep(1175, 1568, 0.16, "triangle", 0.16);
  }, [beep]);

  const finish = useCallback(() => {
    const s = g.current;
    if (s.ended) return;
    s.ended = true;
    s.choice = false;
    s.balloons = [];
    pointersRef.current.clear();
    pauseStartRef.current = null;
    setPaused(false);
    setChoiceOpen(false);
    setScreen("result");
    if (!savedRef.current) {
      savedRef.current = true;
      save.mutate({
        score: s.score,
        popped: s.popped,
        maxCombo: s.maxCombo,
        rank: rankFor(s.score),
      });
    }
    // save は安定した参照として扱う
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (screen !== "playing" || paused || choiceOpen) return;
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const s = g.current;
      const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
      last = now;
      s.elapsed += dt;
      s.timeLeft -= dt;
      if (s.shake > 0) s.shake = Math.max(0, s.shake - dt * 2.6);

      const phase = phaseFor(s.elapsed);
      if (phase.key !== s.phaseKey) {
        s.phaseKey = phase.key;
        if (phase.key === "breath") {
          s.phrase = "ほっと一息";
          s.phraseUntil = Date.now() + 1800;
        } else if (phase.key === "late") {
          s.phrase = "速くなるよ！";
          s.phraseUntil = Date.now() + 1800;
          beep(520, 780, 0.14, "triangle", 0.13);
        } else if (phase.key === "rush") {
          s.phrase = "ラッシュ！";
          s.phraseUntil = Date.now() + 1600;
          beep(660, 1100, 0.18, "triangle", 0.16);
        }
      }

      while (s.goldIdx < GOLD_TIMES.length && s.elapsed >= (GOLD_TIMES[s.goldIdx] ?? Infinity)) {
        s.goldIdx += 1;
        spawnGold();
      }

      const gust = gustAt(s.elapsed);
      s.spawnIn -= dt;
      while (s.spawnIn <= 0) {
        if (s.balloons.length < MAX_BALLOONS) spawn();
        s.spawnIn += phase.spawn * (0.7 + Math.random() * 0.6);
      }

      s.balloons = s.balloons.filter((b) => {
        b.y -= b.speed * dt;
        if (gust?.state === "gust") {
          b.x = Math.max(8, Math.min(92, b.x + gust.dir * 17 * dt));
        }
        if (b.kind === "gold" && b.expiresAt !== null && s.elapsed >= b.expiresAt) {
          s.phrase = "金、にげちゃった…";
          s.phraseUntil = Date.now() + 1400;
          return false;
        }
        if (b.y < -18) {
          if (b.kind === "normal") {
            if (s.combo >= 8) {
              s.phrase = "にげちゃった…";
              s.phraseUntil = Date.now() + 1400;
            }
            s.combo = 0;
          }
          return false;
        }
        return true;
      });

      if (s.timeLeft <= 0) {
        s.timeLeft = 0;
        force();
        finish();
        return;
      }
      force();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [screen, paused, choiceOpen, spawn, spawnGold, finish, beep]);

  // タブ非表示・ウィンドウが外れたら自動で一時停止し、時間を失わない
  useEffect(() => {
    if (screen !== "playing") return;
    const onVisibility = () => {
      if (document.hidden) setPause(true);
    };
    const onBlur = () => setPause(true);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("pagehide", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pagehide", onBlur);
    };
  }, [screen, setPause]);

  useEffect(() => {
    if (screen !== "playing") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key.toLowerCase() === "p") setPause(!paused);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [screen, paused, setPause]);

  useEffect(() => {
    if (!choiceOpen) return;
    setChoiceReady(false);
    const id = window.setTimeout(() => setChoiceReady(true), CHOICE_GUARD_MS);
    return () => window.clearTimeout(id);
  }, [choiceOpen]);

  useEffect(() => {
    if (screen !== "result") return;
    const target = g.current.score;
    setCountUp(0);
    setResultReady(false);
    setCopyLabel("挑戦状をコピー");
    setCopyFallback(null);
    const guard = window.setTimeout(() => setResultReady(true), RESULT_GUARD_MS);
    const started = performance.now();
    const id = window.setInterval(() => {
      const p = Math.min(1, (performance.now() - started) / 700);
      setCountUp(Math.round(target * p));
      if (p >= 1) window.clearInterval(id);
    }, 30);
    return () => {
      window.clearInterval(id);
      window.clearTimeout(guard);
    };
  }, [screen]);

  const start = () => {
    g.current = freshGame();
    savedRef.current = false;
    pointersRef.current.clear();
    pauseStartRef.current = null;
    setPaused(false);
    setChoiceOpen(false);
    setResultInfo(null);
    setSaveFailed(false);
    setParticles([]);
    setShowTests(false);
    for (let i = 0; i < 5; i++) spawn(88 - i * 17);
    g.current.spawnIn = 0.4;
    setScreen("playing");
    beep(660, 990, 0.14, "triangle", 0.14);
  };

  const addParticle = (p: Omit<Particle, "id">) => {
    const id = g.current.nextId++;
    setParticles((prev) => [...prev.slice(-14), { ...p, id }]);
    window.setTimeout(() => setParticles((prev) => prev.filter((q) => q.id !== id)), 720);
  };

  const openChoice = () => {
    g.current.choice = true;
    freezeClock();
    setChoiceOpen(true);
  };

  const popBalloon = (b: Balloon) => {
    const s = g.current;
    if (screen !== "playing" || paused || s.choice || s.ended) return;
    if (!s.balloons.some((q) => q.id === b.id)) return;
    const risk = riskBonusFor(b, s.balloons);
    s.balloons = s.balloons.filter((q) => q.id !== b.id);
    if (b.kind === "bomb") {
      s.lives -= 1;
      s.combo = 0;
      s.bombs += 1;
      s.shake = 1;
      s.phrase = "あぶない！";
      s.phraseUntil = Date.now() + 1600;
      s.shockUntil = Date.now() + 900;
      addParticle({ x: b.x, y: b.y, color: INK, text: "ライフ−1", danger: true });
      beep(160, 40, 0.35, "sawtooth", 0.2);
      navigator.vibrate?.(90);
      force();
      if (canBuyLife(s.score)) {
        openChoice();
      } else if (s.lives <= 0) {
        s.endedByBomb = true;
        finish();
      }
      return;
    }
    const pts = pointsFor(b.kind, risk);
    s.score += pts;
    s.combo += 1;
    s.maxCombo = Math.max(s.maxCombo, s.combo);
    s.popped += 1;
    addParticle({ x: b.x, y: b.y, color: b.color, text: `+${pts}`, danger: risk > 0 });
    if (b.kind === "gold") {
      s.phrase = "金ゲット！";
      s.phraseUntil = Date.now() + 1500;
      beep(1047, 1568, 0.18, "triangle", 0.18);
    } else {
      beep(520 + Math.min(s.combo, 30) * 18, 980 + Math.min(s.combo, 30) * 18, 0.09, "square", 0.1);
      if (risk >= 30) {
        s.phrase = "きわどい！";
        s.phraseUntil = Date.now() + 1200;
      } else if (s.combo === 10 || s.combo === 20 || s.combo === 30) {
        s.phrase = `${s.combo}れんぞく！すごい！`;
        s.phraseUntil = Date.now() + 1600;
      }
    }
    force();
  };

  const buyLife = () => {
    const s = g.current;
    if (!s.choice || !canBuyLife(s.score)) return;
    s.score -= LIFE_COST;
    s.lives += 1;
    s.choice = false;
    s.phrase = "たすかった！";
    s.phraseUntil = Date.now() + 1500;
    resumeClock();
    setChoiceOpen(false);
    beep(784, 1175, 0.16, "triangle", 0.16);
    force();
  };

  const declineLife = () => {
    const s = g.current;
    if (!s.choice) return;
    s.choice = false;
    setChoiceOpen(false);
    if (s.lives <= 0) {
      s.endedByBomb = true;
      pauseStartRef.current = null;
      finish();
      return;
    }
    s.phrase = "そのままいくよ";
    s.phraseUntil = Date.now() + 1300;
    resumeClock();
    force();
  };

  const quit = () => {
    g.current = freshGame();
    pointersRef.current.clear();
    pauseStartRef.current = null;
    setPaused(false);
    setChoiceOpen(false);
    setParticles([]);
    setScreen("title");
  };

  const retrySave = () => {
    if (save.isPending || resultInfo) return;
    const s = g.current;
    save.mutate({
      score: s.score,
      popped: s.popped,
      maxCombo: s.maxCombo,
      rank: rankFor(s.score),
    });
  };

  const copyChallenge = async () => {
    const s = g.current;
    const text = shareTextFor(s.score, rankFor(s.score));
    try {
      await navigator.clipboard.writeText(text);
      setCopyLabel("コピーした！");
      setCopyFallback(null);
    } catch {
      setCopyLabel("挑戦状をコピー");
      setCopyFallback(text);
    }
  };

  // ---- タップ／なぞり判定（ステージ全体で受ける。装飾や鳥に遮られない） ----
  const stagePoint = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return { x: clientX - rect.left, y: clientY - rect.top, w: rect.width, h: rect.height };
  };

  const hitAt = (x: number, y: number, w: number, h: number, drag: boolean) => {
    const s = g.current;
    const hits: { b: Balloon; d: number }[] = [];
    for (const b of s.balloons) {
      const swayX = Math.sin(s.elapsed * 2.2 + b.phase) * 10;
      const d = balloonHit(b, x, y, w, h, swayX, drag);
      if (d !== null) hits.push({ b, d });
    }
    return hits;
  };

  const onStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (screen !== "playing" || paused || g.current.choice) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // やめる／とめる／おと等のボタンは通常のクリックに任せる（キャプチャで奪わない）
    if ((e.target as HTMLElement).closest("[data-control]")) return;
    e.preventDefault();
    // 指がステージ外へ出ても動きと離しを追えるようキャプチャする
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // キャプチャできなくてもステージ内の判定は続く
    }
    const pt = stagePoint(e.clientX, e.clientY);
    if (!pt) return;
    pointersRef.current.set(e.pointerId, {
      x: pt.x,
      y: pt.y,
      startX: pt.x,
      startY: pt.y,
      dragging: false,
    });
    // pointerdown 即判定。重なっているときは中心にいちばん近い1こだけ割る
    const hits = hitAt(pt.x, pt.y, pt.w, pt.h, false).sort((a, b) => a.d - b.d);
    const first = hits[0];
    if (first) popBalloon(first.b);
  };

  const onStagePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (screen !== "playing" || paused || g.current.choice) return;
    const entry = pointersRef.current.get(e.pointerId);
    if (!entry) return;
    e.preventDefault();
    // 高速なぞりでも軌跡が途切れないよう、間引かれた座標もすべて使う
    const coalesced =
      typeof e.nativeEvent.getCoalescedEvents === "function"
        ? e.nativeEvent.getCoalescedEvents()
        : [];
    const points = coalesced.length > 0 ? coalesced : [e.nativeEvent];
    for (const p of points) {
      const pt = stagePoint(p.clientX, p.clientY);
      if (!pt) continue;
      if (!entry.dragging) {
        const moved = Math.hypot(pt.x - entry.startX, pt.y - entry.startY);
        if (moved <= DRAG_THRESHOLD_PX) {
          entry.x = pt.x;
          entry.y = pt.y;
          continue;
        }
        entry.dragging = true;
      }
      // 前回位置から今回位置までの線分上を細かく刻んで判定する（高速フリック対策）
      const dist = Math.hypot(pt.x - entry.x, pt.y - entry.y);
      const steps = Math.max(1, Math.min(120, Math.ceil(dist / 6)));
      const found = new Map<number, { b: Balloon; order: number }>();
      for (let i = 0; i <= steps; i++) {
        const x = entry.x + ((pt.x - entry.x) * i) / steps;
        const y = entry.y + ((pt.y - entry.y) * i) / steps;
        for (const hit of hitAt(x, y, pt.w, pt.h, true)) {
          if (!found.has(hit.b.id)) found.set(hit.b.id, { b: hit.b, order: i });
        }
      }
      // 軌跡に触れた順に割る（途中の爆弾でコンボとライフが切れる順序も正しくなる）
      for (const { b } of [...found.values()].sort((a, b) => a.order - b.order)) {
        popBalloon(b);
      }
      entry.x = pt.x;
      entry.y = pt.y;
    }
  };

  const onStagePointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    // 指の置き直しで前の位置から線が引かれないよう、離したら忘れる
    pointersRef.current.delete(e.pointerId);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // すでに解放済みなら何もしない
    }
  };

  const s = g.current;
  const gust = screen === "playing" ? gustAt(s.elapsed) : null;
  const rank = rankFor(s.score);
  const nextRank = nextRankInfo(s.score);
  const failed = s.endedByBomb || rank === "D";
  const phrase =
    screen === "title"
      ? "わるよー！"
      : screen === "result"
        ? failed
          ? "まっくろ…"
          : RANK_COMMENT[rank]
        : paused
          ? "とまってるよ"
          : gust?.state === "warn"
            ? "かぜがくる！"
            : gust?.state === "gust"
              ? "突風だ！"
              : Date.now() < s.phraseUntil
                ? s.phrase
                : s.combo >= 5
                  ? `${s.combo}れんぞく！`
                  : "わるよー！";
  const mood: BirdMood =
    screen === "result" && failed
      ? "black"
      : screen === "playing" && !paused && gust
        ? "flap"
        : screen === "playing" && !paused && Date.now() < s.shockUntil
          ? "shock"
          : !paused && (screen === "result" || s.combo >= 10)
            ? "cheer"
            : "normal";
  const tests = runSelfTests();
  const timePct = Math.max(0, (s.timeLeft / GAME_SECONDS) * 100);
  const shakeX = s.shake > 0 ? Math.sin(s.elapsed * 70) * 9 * s.shake : 0;
  const rushBanner = screen === "playing" && s.elapsed >= 50 && s.elapsed < 51.4 && !choiceOpen;

  const chip = "rounded-[12px] border-[3px] bg-white px-3 font-black leading-tight";
  const primaryBtn =
    "touch-manipulation rounded-[12px] border-[3px] font-black text-white shadow-[0_5px_0_#2b2118] transition-transform active:translate-y-1 active:shadow-[0_1px_0_#2b2118] disabled:opacity-60";
  const plainBtn =
    "min-h-11 touch-manipulation rounded-[12px] border-[3px] bg-white font-black shadow-[0_4px_0_#2b2118] transition-transform active:translate-y-1 active:shadow-[0_1px_0_#2b2118] disabled:opacity-60";

  return (
    <OneScreen maxWidth="462px" className="overflow-hidden bg-[#fffaf0] px-2 pt-2 pb-2 sm:px-4 sm:pt-4 sm:pb-4">
      <SafeAreaTopScrim backgroundColor="#fffaf0" />
      <OneScreen.Fill className="flex items-center justify-center">
        <div
          ref={stageRef}
          onPointerDown={onStagePointerDown}
          onPointerMove={onStagePointerMove}
          onPointerUp={onStagePointerEnd}
          onPointerCancel={onStagePointerEnd}
          onContextMenu={(e) => e.preventDefault()}
          className={`relative h-full max-h-[820px] w-full max-w-[430px] select-none overflow-hidden rounded-[12px] border-[3px] ${screen === "playing" ? "touch-none" : "touch-manipulation"}`}
          style={{
            borderColor: INK,
            background: `linear-gradient(180deg, ${PALE} 0%, #eef6fa 55%, ${PAPER} 100%)`,
            transform: `translateX(${shakeX}px)`,
            WebkitTouchCallout: "none",
            overscrollBehavior: "none",
          }}
        >
          <Clouds />
          {/* 地面の丘 */}
          <div className="pointer-events-none absolute -bottom-16 left-[-10%] z-10 h-32 w-[120%] rounded-[50%] bg-[#fffaf0]" aria-hidden="true" />

          {gust?.state === "gust" && screen === "playing" && (
            <div className="pointer-events-none absolute inset-0 z-[25] overflow-hidden" aria-hidden="true">
              {[18, 34, 50, 66].map((top, i) => (
                <div
                  key={top}
                  className="anim-wind absolute left-0 h-1 w-28 rounded-full bg-white opacity-80"
                  style={{
                    top: `${top}%`,
                    animationDelay: `${i * 0.14}s`,
                    animationDirection: gust.dir === 1 ? "normal" : "reverse",
                  }}
                />
              ))}
            </div>
          )}

          {screen === "playing" && (
            <>
              {/* HUD：点・ライフ・秒が主役 */}
              <div className="pointer-events-none absolute inset-x-3 top-3 z-40">
                <div className="flex items-start justify-between gap-2">
                  <div className={chip} style={{ borderColor: INK, fontSize: 32 }} aria-label={`スコア ${s.score}`}>
                    {s.score}
                  </div>
                  <div
                    className="flex items-center gap-1 rounded-[12px] border-[3px] bg-white px-2 py-1.5"
                    style={{ borderColor: INK }}
                    aria-label={`ライフ ${Math.max(0, s.lives)}`}
                  >
                    {[0, 1, 2].map((i) => (
                      <Heart key={i} filled={i < s.lives} />
                    ))}
                  </div>
                  <div
                    className={chip}
                    style={{ borderColor: INK, fontSize: 32, color: s.timeLeft <= 10 ? RED : INK }}
                    aria-label={`のこり ${Math.ceil(s.timeLeft)}びょう`}
                  >
                    {Math.ceil(s.timeLeft)}
                  </div>
                </div>
                <div className="mt-2 h-3 overflow-hidden rounded-[12px] border-[3px] bg-white" style={{ borderColor: INK }}>
                  <div
                    className="h-full"
                    style={{ width: `${timePct}%`, backgroundColor: s.timeLeft <= 10 ? RED : BLUE }}
                  />
                </div>
                {s.combo >= 3 && (
                  <span
                    className="mt-2 inline-block rounded-[12px] border-[3px] bg-white px-2 py-0.5 font-black"
                    style={{ borderColor: INK, fontSize: 14 }}
                  >
                    {s.combo}れんぞく
                  </span>
                )}
              </div>

              {rushBanner && (
                <div className="pointer-events-none absolute inset-x-0 top-[30%] z-40 text-center">
                  <span
                    className="anim-wiggle inline-block font-black"
                    style={{
                      fontSize: 32,
                      color: RED,
                      textShadow: `3px 3px 0 ${WHITE}, -3px 3px 0 ${WHITE}, 3px -3px 0 ${WHITE}, -3px -3px 0 ${WHITE}`,
                    }}
                  >
                    ラスト10秒 ラッシュ！
                  </span>
                </div>
              )}

              {s.balloons.map((b) => {
                const risk = riskBonusFor(b, s.balloons);
                const goldLeft = b.kind === "gold" && b.expiresAt !== null ? b.expiresAt - s.elapsed : null;
                return (
                  <button
                    key={b.id}
                    type="button"
                    aria-label={
                      b.kind === "bomb"
                        ? "爆弾"
                        : b.kind === "gold"
                          ? "金の風船 50点"
                          : risk > 0
                            ? `爆弾のそばの風船 ${10 + risk}点`
                            : "風船"
                    }
                    // 指・マウスはステージ側で pointerdown 即判定する。
                    // click はキーボード操作（detail=0）のときだけ受ける（二重判定・二度押し誤爆防止）
                    onClick={(e) => {
                      if (e.detail === 0) popBalloon(b);
                    }}
                    className="absolute z-20 touch-none p-2"
                    style={{
                      left: `${b.x}%`,
                      top: `${b.y}%`,
                      opacity: goldLeft !== null && goldLeft < 0.8 ? (Math.floor(s.elapsed * 10) % 2 === 0 ? 0.45 : 1) : 1,
                      transform: `translate(-50%,-50%) translateX(${Math.sin(s.elapsed * 2.2 + b.phase) * (gust?.state === "gust" ? 18 : 10)}px) rotate(${Math.sin(s.elapsed * 2.2 + b.phase) * (gust?.state === "gust" ? 14 : 6)}deg)`,
                    }}
                  >
                    <span className="relative block">
                      {b.kind === "gold" && (
                        <span
                          className="anim-goldpulse pointer-events-none absolute left-1/2 top-[38%] block -translate-x-1/2 -translate-y-1/2 rounded-full border-4 border-dashed"
                          style={{ width: b.size + 22, height: b.size + 22, borderColor: YELLOW }}
                          aria-hidden="true"
                        />
                      )}
                      <BalloonSvg kind={b.kind} color={b.color} size={b.size} />
                      {b.kind === "gold" && (
                        <span
                          className="absolute -left-3 -top-2 rounded-[12px] border-[3px] px-1.5 font-black leading-tight"
                          style={{ borderColor: INK, backgroundColor: YELLOW, fontSize: 12 }}
                          aria-hidden="true"
                        >
                          +50
                        </span>
                      )}
                      {risk > 0 && (
                        <span
                          className="absolute -right-3 -top-2 rounded-[12px] border-[3px] px-1.5 font-black leading-tight text-white"
                          style={{ borderColor: INK, backgroundColor: RED, fontSize: 12 }}
                          aria-hidden="true"
                        >
                          +{10 + risk}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}

              {particles.map((p) => (
                <div
                  key={p.id}
                  className="pointer-events-none absolute z-30"
                  style={{ left: `${p.x}%`, top: `${p.y}%`, transform: "translate(-50%,-50%)" }}
                  aria-hidden="true"
                >
                  <svg className="anim-popout" width="72" height="72" viewBox="0 0 72 72">
                    <path
                      d="M36 2 L42 26 L66 12 L48 32 L70 38 L46 44 L58 66 L40 48 L34 70 L28 46 L8 60 L22 40 L2 34 L26 28 L14 6 L32 24 Z"
                      fill={p.color}
                      stroke={INK}
                      strokeWidth="3"
                      strokeLinejoin="round"
                    />
                  </svg>
                  {p.text && (
                    <div
                      className="anim-floatup absolute left-1/2 top-0 -translate-x-1/2 whitespace-nowrap font-black"
                      style={{
                        fontSize: 22,
                        color: p.danger ? RED : WHITE,
                        textShadow: `2px 2px 0 ${INK}, -2px 2px 0 ${INK}, 2px -2px 0 ${INK}, -2px -2px 0 ${INK}`,
                      }}
                    >
                      {p.text}
                    </div>
                  )}
                </div>
              ))}
            </>
          )}

          {screen === "title" && (
            <div className="absolute inset-0 z-30 flex flex-col items-center overflow-y-auto px-5 pt-10 pb-28 [@media(max-height:680px)]:pt-4 [@media(max-height:680px)]:pb-24">
              <div className="anim-bob pointer-events-none absolute left-[5%] top-[12%]" aria-hidden="true">
                <BalloonSvg kind="normal" color={BLUE} size={54} />
              </div>
              <div className="anim-bob pointer-events-none absolute right-[6%] top-[16%]" style={{ animationDelay: "0.7s" }} aria-hidden="true">
                <BalloonSvg kind="gold" color={YELLOW} size={42} />
              </div>
              <div className="anim-bob pointer-events-none absolute right-[8%] top-[64%]" style={{ animationDelay: "1s" }} aria-hidden="true">
                <BalloonSvg kind="normal" color={WHITE} size={46} />
              </div>

              <h1 className="text-center font-black leading-tight" style={{ fontSize: 32, color: INK }}>
                ふうせんわり
              </h1>
              <p className="mt-2 text-center font-black" style={{ fontSize: 22, color: BLUE2 }}>
                金風船は、一瞬だけ。
              </p>
              <p className="mt-1 font-bold" style={{ fontSize: 14, color: MUTED }}>
                60秒、タップとなぞりで割ろう
              </p>

              <div
                className="mt-6 w-full max-w-[330px] rounded-[12px] border-[3px] bg-white px-4 py-2 [@media(max-height:680px)]:mt-3"
                style={{ borderColor: INK }}
              >
                <div className="flex items-center gap-3 py-1.5">
                  <BalloonSvg kind="normal" color={BLUE} size={28} />
                  <span className="font-black" style={{ fontSize: 14 }}>風船を割る</span>
                  <span className="ml-auto font-black" style={{ fontSize: 17, color: BLUE2 }}>+10</span>
                </div>
                <div className="flex items-center gap-3 py-1.5">
                  <BalloonSvg kind="bomb" color={INK} size={28} />
                  <span className="font-black" style={{ fontSize: 14 }}>爆弾のそばほど高得点</span>
                  <span className="ml-auto font-black" style={{ fontSize: 17, color: RED }}>最大+40</span>
                </div>
                <div className="flex items-center gap-3 py-1.5">
                  <BalloonSvg kind="gold" color={YELLOW} size={28} />
                  <span className="font-black" style={{ fontSize: 14 }}>金風船は一瞬だけ</span>
                  <span className="ml-auto font-black" style={{ fontSize: 17, color: BLUE2 }}>+50</span>
                </div>
              </div>
              <p className="mt-3 flex items-center gap-1.5 whitespace-nowrap font-bold" style={{ fontSize: 14, color: INK }}>
                爆弾でライフ−1
                <Heart filled />
                <Heart filled />
                <Heart filled />
                <span style={{ color: MUTED }}>{LIFE_COST}点で買い戻し</span>
              </p>

              <button
                type="button"
                onClick={start}
                className={`${primaryBtn} mt-6 px-14 py-3 [@media(max-height:680px)]:mt-4`}
                style={{ backgroundColor: BLUE2, borderColor: INK, fontSize: 22 }}
              >
                スタート
              </button>

              {best.data?.bestScore != null && (
                <p
                  className="mt-4 rounded-[12px] border-[3px] bg-white px-3 py-0.5 font-black [@media(max-height:680px)]:mt-3"
                  style={{ borderColor: INK, fontSize: 14 }}
                >
                  ベスト {best.data.bestScore}点
                  {best.data.bestRank ? `（${best.data.bestRank}）` : ""}・{best.data.plays}回 あそんだ
                </p>
              )}
            </div>
          )}

          {screen === "result" && (
            <div className="absolute inset-0 z-30 flex flex-col items-center overflow-y-auto px-5 pt-6 pb-28 [@media(max-height:680px)]:pt-3 [@media(max-height:680px)]:pb-24">
              <p className="font-black" style={{ fontSize: 22, color: INK }}>
                {s.endedByBomb ? "ライフが なくなった" : "おわり！"}
              </p>
              <div className="relative mt-3">
                <div
                  className="anim-stamp flex h-20 w-20 items-center justify-center rounded-full border-[3px] bg-white font-black leading-none"
                  style={{ borderColor: INK, color: rank === "S" ? RED : BLUE2, fontSize: 32 }}
                  aria-label={`ランク ${rank}`}
                >
                  {rank}
                </div>
                {resultInfo?.isNewBest && (
                  <span
                    className="anim-wiggle absolute -right-16 top-0 whitespace-nowrap rounded-[12px] border-[3px] px-2 py-0.5 font-black"
                    style={{ backgroundColor: YELLOW, borderColor: INK, fontSize: 14 }}
                  >
                    ベスト更新！
                  </span>
                )}
              </div>
              <p className="mt-2 font-black leading-none" style={{ fontSize: 32, color: INK }}>
                {countUp}
                <span style={{ fontSize: 17 }}>点</span>
              </p>
              {nextRank ? (
                <p
                  className="mt-2 rounded-[12px] border-[3px] px-3 py-0.5 font-black"
                  style={{ borderColor: INK, backgroundColor: YELLOW, fontSize: 17 }}
                >
                  あと{nextRank.need}点で{nextRank.next}ランク
                </p>
              ) : (
                <p
                  className="mt-2 rounded-[12px] border-[3px] px-3 py-0.5 font-black"
                  style={{ borderColor: INK, backgroundColor: YELLOW, fontSize: 17 }}
                >
                  最高ランク！
                </p>
              )}

              <div
                className="mt-4 w-full max-w-[330px] rounded-[12px] border-[3px] bg-white px-4 py-2 font-black [@media(max-height:680px)]:mt-3"
                style={{ borderColor: INK, fontSize: 14 }}
              >
                <div className="flex justify-between py-0.5">
                  <span>わった風船</span>
                  <span>{s.popped}こ</span>
                </div>
                <div className="flex justify-between py-0.5">
                  <span>さいこう れんぞく</span>
                  <span>{s.maxCombo}</span>
                </div>
                <div className="flex justify-between py-0.5">
                  <span>ばくだん／のこりライフ</span>
                  <span>
                    {s.bombs}こ／{Math.max(0, s.lives)}
                  </span>
                </div>
                <div className="flex justify-between py-0.5">
                  <span>ベスト</span>
                  <span>{resultInfo ? `${resultInfo.bestScore}点` : saveFailed ? "—" : "…"}</span>
                </div>
              </div>
              {saveFailed && (
                <div className="mt-2 flex items-center gap-2">
                  <p className="font-bold" style={{ fontSize: 14, color: RED }}>
                    ベストを保存できなかったよ
                  </p>
                  <button
                    type="button"
                    onClick={retrySave}
                    disabled={save.isPending}
                    className={`${plainBtn} px-3 py-1`}
                    style={{ borderColor: INK, fontSize: 14 }}
                  >
                    {save.isPending ? "保存中…" : "もういちど保存"}
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={start}
                disabled={!resultReady}
                className={`${primaryBtn} mt-5 w-full max-w-[330px] py-3 [@media(max-height:680px)]:mt-3`}
                style={{ backgroundColor: BLUE2, borderColor: INK, fontSize: 22 }}
              >
                もういちど
              </button>
              <div className="mt-3 flex w-full max-w-[330px] gap-2">
                <button
                  type="button"
                  onClick={() => void copyChallenge()}
                  disabled={!resultReady}
                  className={`${plainBtn} flex-1 px-2 py-1.5`}
                  style={{ borderColor: INK, fontSize: 14 }}
                >
                  {copyLabel}
                </button>
                <button
                  type="button"
                  onClick={() => setScreen("title")}
                  disabled={!resultReady}
                  className={`${plainBtn} flex-1 px-2 py-1.5`}
                  style={{ borderColor: INK, fontSize: 14 }}
                >
                  タイトルへ
                </button>
              </div>
              {copyFallback && (
                <p
                  className="mt-2 w-full max-w-[330px] select-text rounded-[12px] border-[3px] bg-white px-3 py-2 font-bold"
                  style={{ borderColor: INK, fontSize: 12 }}
                >
                  {copyFallback}
                </p>
              )}
              <p className="mt-4 text-center font-bold" style={{ fontSize: 12, color: MUTED }}>
                あおまる商店街 ／ 隣は{" "}
                <span style={{ color: BLUE2 }}>かたぬき屋</span>・
                <span style={{ color: BLUE2 }}>ヨーヨーつり屋</span>
              </p>
            </div>
          )}

          {/* 青い鳥あおまると吹き出し */}
          <div
            className={`pointer-events-none absolute bottom-2 left-3 origin-bottom-left [@media(max-height:680px)]:scale-[0.78] ${screen === "playing" ? "z-[15]" : "z-40"}`}
            aria-hidden="true"
          >
            <div
              className="relative mb-1 ml-10 inline-block rounded-[12px] border-[3px] bg-white px-3 py-1 font-black"
              style={{ borderColor: INK, fontSize: 14 }}
            >
              {phrase}
              <span
                className="absolute -bottom-[9px] left-5 h-4 w-4 rotate-45 border-b-[3px] border-r-[3px] bg-white"
                style={{ borderColor: INK }}
              />
            </div>
            <div className={mood === "cheer" || mood === "flap" ? "anim-cheer" : undefined}>
              <Bird mood={mood} size={92} />
            </div>
          </div>

          {screen === "playing" && choiceOpen && (
            <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-white/70 px-5">
              <p className="text-center font-black" style={{ fontSize: 22, color: INK }}>
                {s.lives <= 0 ? "ライフが なくなった" : "ライフを 買い戻す？"}
              </p>
              <div className="mt-2 flex items-center gap-1" aria-label={`ライフ ${Math.max(0, s.lives)}`}>
                {[0, 1, 2].map((i) => (
                  <Heart key={i} filled={i < s.lives} />
                ))}
                <span className="ml-2 font-black" style={{ fontSize: 17 }}>
                  {s.score}点
                </span>
              </div>
              <button
                type="button"
                data-control
                onClick={buyLife}
                disabled={!choiceReady}
                className={`${primaryBtn} mt-5 w-full max-w-[330px] py-4`}
                style={{ backgroundColor: BLUE2, borderColor: INK, fontSize: 22 }}
              >
                {LIFE_COST}点で ライフ+1
              </button>
              <button
                type="button"
                data-control
                onClick={declineLife}
                disabled={!choiceReady}
                className={`${plainBtn} mt-3 w-full max-w-[330px] py-3`}
                style={{ borderColor: INK, fontSize: 17 }}
              >
                {s.lives <= 0 ? "おわる" : "そのまま 進む"}
              </button>
            </div>
          )}

          {screen === "playing" && paused && (
            <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-white/70 px-5">
              <p className="font-black" style={{ fontSize: 22, color: INK }}>
                とまってるよ
              </p>
              <button
                type="button"
                data-control
                onClick={() => setPause(false)}
                className={`${primaryBtn} mt-5 px-12 py-3`}
                style={{ backgroundColor: BLUE2, borderColor: INK, fontSize: 22 }}
              >
                つづける
              </button>
              <button
                type="button"
                data-control
                onClick={quit}
                className={`${plainBtn} mt-3 px-8 py-1.5`}
                style={{ borderColor: INK, fontSize: 17 }}
              >
                タイトルへ
              </button>
            </div>
          )}

          <div className="absolute bottom-3 right-3 z-40 flex gap-2">
            {screen === "playing" && !paused && !choiceOpen && (
              <>
                <button
                  type="button"
                  data-control
                  aria-label="一時停止する"
                  onClick={() => setPause(true)}
                  className="min-h-11 touch-manipulation rounded-[12px] border-[3px] bg-white px-3 py-1 font-black"
                  style={{ borderColor: INK, fontSize: 14 }}
                >
                  とめる
                </button>
                <button
                  type="button"
                  data-control
                  aria-label="ゲームをやめてタイトルへ戻る"
                  onClick={quit}
                  className="min-h-11 touch-manipulation rounded-[12px] border-[3px] bg-white px-3 py-1 font-black"
                  style={{ borderColor: INK, fontSize: 14 }}
                >
                  やめる
                </button>
              </>
            )}
            <button
              type="button"
              data-control
              aria-label={soundOn ? "音を消す" : "音を出す"}
              onClick={() => setSoundOn((v) => !v)}
              className="min-h-11 touch-manipulation rounded-[12px] border-[3px] bg-white px-3 py-1 font-black"
              style={{ borderColor: INK, fontSize: 14 }}
            >
              おと {soundOn ? "あり" : "なし"}
            </button>
            {screen === "title" && (
              <button
                type="button"
                data-control
                aria-label="自己テストを開く"
                onClick={() => setShowTests(true)}
                className="min-h-11 touch-manipulation rounded-[12px] border-[3px] bg-white px-3 py-1 font-black"
                style={{ borderColor: INK, fontSize: 14 }}
              >
                テスト
              </button>
            )}
          </div>

          {showTests && screen === "title" && (
            <div className="absolute inset-0 z-50 flex items-center justify-center bg-white/70 px-5 py-4">
              <div
                className="max-h-full w-full max-w-[330px] overflow-y-auto rounded-[12px] border-[3px] bg-white px-4 py-3"
                style={{ borderColor: INK }}
              >
                <p className="font-black" style={{ fontSize: 17 }}>
                  自己テスト
                </p>
                <ul className="mt-2 space-y-1.5 font-bold" style={{ fontSize: 14 }}>
                  {tests.map((t) => (
                    <li key={t.name} className="flex items-center gap-2">
                      <span
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-[3px] font-black text-white"
                        style={{ borderColor: INK, backgroundColor: t.ok ? BLUE2 : RED, fontSize: 12 }}
                      >
                        {t.ok ? "✓" : "✕"}
                      </span>
                      {t.name}
                    </li>
                  ))}
                </ul>
                <p className="mt-3 font-black" style={{ fontSize: 14 }}>
                  {tests.every((t) => t.ok) ? "ぜんぶ OK！" : "直すところがあるよ"}
                </p>
                <button
                  type="button"
                  onClick={() => setShowTests(false)}
                  className={`${primaryBtn} mt-3 w-full py-2`}
                  style={{ backgroundColor: BLUE2, borderColor: INK, fontSize: 17 }}
                >
                  とじる
                </button>
              </div>
            </div>
          )}
        </div>
      </OneScreen.Fill>
    </OneScreen>
  );
}
