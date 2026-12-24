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

/* あおまる基準v2（ゲーム色 #3f9fd8）透過PNGをbase64埋め込み。外部リクエストなし。 */
const AOMARU = {
  side: "data:image/png;base64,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",
} as const;

function Bird({ mood, size = 92 }: { mood: BirdMood; size?: number }) {
  return (
    <div aria-hidden="true" style={{ width: size, height: size, position: "relative" }}>
      <img
        src={AOMARU.side}
        alt=""
        draggable={false}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "contain",
          display: "block",
          filter: mood === "black" ? "brightness(0.22) saturate(0.3)" : undefined,
          transform: mood === "shock" ? "rotate(-7deg) scale(1.05)" : undefined,
        }}
      />
      {mood === "black" && (
        <svg viewBox="0 0 120 120" aria-hidden="true" style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}>
          <path d="M77 51 L89 63 M89 51 L77 63" stroke={WHITE} strokeWidth="5" strokeLinecap="round" />
        </svg>
      )}
    </div>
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
