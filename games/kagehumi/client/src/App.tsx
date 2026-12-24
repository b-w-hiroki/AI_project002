import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";

/* かげふみ — 鬼の影を踏め。踏み返されたら終わり。
   60秒、動く影をタップして青い鳥が踏む。操作はタップ1つだけ。
   連続で踏むほど称号が上がり、足あとが盤面に残る。
   色は6色だけ（theme.css）。グラデーション・薄い枠・英語キッカーなし。 */

const INK = "#22303e";
const PAPER = "#fff6e3";
const BLUE = "#2e9bd6";
const SHADOW = "#46586b";
const SUN = "#ffc93c";
const CORAL = "#ff6b4a";

const GAME_SECONDS = 60;
const FEVER_SECONDS = 8;

type Screen = "title" | "countdown" | "play" | "result";
type Rank = "S" | "A" | "B" | "C" | "D";
type ShadowKind = "maru" | "usagi" | "neko" | "gold";

interface ShadowEnt {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  kind: ShadowKind;
  phase: number;
  dyingAt: number | null;
}

interface Particle {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  born: number;
  color: string;
  size: number;
  star: boolean;
}

interface ScorePop {
  id: number;
  x: number;
  y: number;
  text: string;
  color: string;
  born: number;
}

/* 鬼の影: 期限内に踏まないと踏み返されて終わる */
interface OniEnt {
  x: number;
  y: number;
  r: number;
  spawnedAt: number;
  deadline: number;
  stompedAt: number | null;
}

/* 盤面に残る足あと */
interface Footprint {
  id: number;
  x: number;
  y: number;
  rot: number;
  big: boolean;
  faint: boolean;
}

const KIND_INFO: Record<ShadowKind, { r: number; points: number; speed: number }> = {
  maru: { r: 36, points: 10, speed: 1 },
  usagi: { r: 31, points: 20, speed: 1.45 },
  neko: { r: 27, points: 30, speed: 1.9 },
  gold: { r: 29, points: 50, speed: 1.6 },
};

export function rankOf(score: number): Rank {
  if (score >= 1100) return "S";
  if (score >= 850) return "A";
  if (score >= 600) return "B";
  if (score >= 350) return "C";
  return "D";
}

/* 称号は連続（コンボ）で上がる。深さはここだけ、操作は増やさない */
const TITLES: { at: number; name: string }[] = [
  { at: 30, name: "伝説の影ふみ師" },
  { at: 20, name: "鬼影ハンター" },
  { at: 15, name: "影の追跡者" },
  { at: 10, name: "かげふみ名人" },
  { at: 5, name: "かげふみ見習い" },
  { at: 0, name: "影にあそばれ隊" },
];

export function titleOf(combo: number): { name: string; nextAt: number | null } {
  const cur = TITLES.find((t) => combo >= t.at) ?? TITLES[TITLES.length - 1]!;
  const higher = TITLES.filter((t) => t.at > combo).sort((a, b) => a.at - b.at)[0];
  return { name: cur.name, nextAt: higher ? higher.at : null };
}

/* 起伏3波: ゆったり → にぎやか → ラストスパート */
export function waveOf(elapsed: number): 0 | 1 | 2 {
  if (elapsed >= 40) return 2;
  if (elapsed >= 20) return 1;
  return 0;
}
const WAVE_TARGET = [3, 5, 6];
const WAVE_SPEED = [0.9, 1.1, 1.35];
const WAVE_POP = ["", "にぎやかになってきた！", "ラストスパート！"];

/* 鬼の影の登場（経過秒）と、踏み返されるまでの猶予（ms）。
   大きな的＋長い予告で、触り心地を壊さず緊張だけ足す */
const ONI_POINTS = 100;
const ONI_SCHEDULE = [
  { at: 15, window: 2400 },
  { at: 32, window: 2000 },
  { at: 48, window: 1700 },
];

const RANK_WORD: Record<Rank, string> = {
  S: "影の達人！ 鳥もびっくり",
  A: "すごい足さばき！",
  B: "いい調子、その調子",
  C: "影は手ごわいね",
  D: "影に遊ばれちゃった",
};

function hitShadow(shadows: ShadowEnt[], x: number, y: number): ShadowEnt | null {
  let best: ShadowEnt | null = null;
  let bestDist = Infinity;
  for (const s of shadows) {
    if (s.dyingAt !== null) continue;
    const d = Math.hypot(s.x - x, s.y - y);
    if (d <= s.r + 20 && d < bestDist) {
      best = s;
      bestDist = d;
    }
  }
  return best;
}

function pointsFor(kind: ShadowKind, fever: boolean): number {
  return KIND_INFO[kind].points * (fever ? 2 : 1);
}

/* ---------- 自己テスト ---------- */
interface TestRow {
  name: string;
  ok: boolean;
}
function runSelfTest(): TestRow[] {
  const rows: TestRow[] = [];
  rows.push({ name: "ランク判定（1100点でS・349点でD）", ok: rankOf(1100) === "S" && rankOf(349) === "D" && rankOf(600) === "B" });
  rows.push({ name: "称号は連続で上がる（5で見習い・30で伝説）", ok: titleOf(4).name === "影にあそばれ隊" && titleOf(5).name === "かげふみ見習い" && titleOf(30).name === "伝説の影ふみ師" && titleOf(30).nextAt === null && titleOf(10).nextAt === 15 });
  rows.push({ name: "起伏3波（20秒・40秒で切り替わる）", ok: waveOf(0) === 0 && waveOf(19.9) === 0 && waveOf(20) === 1 && waveOf(40) === 2 && WAVE_TARGET[2]! > WAVE_TARGET[0]! });
  rows.push({ name: "鬼の影は100点・猶予はだんだん短く", ok: ONI_POINTS === 100 && ONI_SCHEDULE[0]!.window > ONI_SCHEDULE[2]!.window && ONI_SCHEDULE[2]!.window >= 1500 });
  const fake: ShadowEnt = { id: 1, x: 100, y: 100, vx: 0, vy: 0, r: 36, kind: "maru", phase: 0, dyingAt: null };
  rows.push({ name: "影の当たり判定（中心は当たる・遠くは外れる）", ok: hitShadow([fake], 104, 98)?.id === 1 && hitShadow([fake], 300, 300) === null });
  rows.push({ name: "フィーバーで点が2倍", ok: pointsFor("neko", true) === 60 && pointsFor("maru", false) === 10 });
  rows.push({ name: "金の影は50点", ok: pointsFor("gold", false) === 50 });
  rows.push({ name: "制限時間は60秒", ok: GAME_SECONDS === 60 });
  rows.push({ name: "影の大きさと速さの順番", ok: KIND_INFO.maru.r > KIND_INFO.neko.r && KIND_INFO.neko.speed > KIND_INFO.maru.speed });
  rows.push({ name: "ふんだ影は二重に当たらない", ok: hitShadow([{ ...fake, dyingAt: 1 }], 100, 100) === null });
  rows.push({ name: "フィーバー中の金の影は100点", ok: pointsFor("gold", true) === 100 });
  return rows;
}

/* ---------- 絵 ---------- */
/* あおまる基準v2（ゲーム色 #3f9fd8）透過PNGをbase64埋め込み。外部リクエストなし。 */
const AOMARU = {
  side: "data:image/png;base64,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",
} as const;

function Bird({ size, facing, fever, squash }: { size: number; facing: 1 | -1; fever: boolean; squash: number }) {
  return (
    <div
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        position: "relative",
        transform: `scaleX(${facing}) scaleY(${squash})`,
        transformOrigin: "50% 92%",
      }}
    >
      <img src={AOMARU.side} alt="" draggable={false} style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }} />
      {/* フィーバーの鉢巻き（衣装1点。横向きPNGの頭に合わせて重ねる） */}
      {fever && (
        <svg viewBox="0 0 120 120" aria-hidden="true" style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}>
          <path d="M36 46 Q64 30 94 42 L92 55 Q64 43 38 58 Z" fill={CORAL} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
          <circle cx="64" cy="44" r="6.5" fill={PAPER} stroke={INK} strokeWidth="3" />
          <path d="M38 54 L20 68 L30 72 L42 62 Z" fill={CORAL} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
        </svg>
      )}
    </div>
  );
}

function ShadowFigure({ kind, size, lookX }: { kind: ShadowKind; size: number; lookX: number }) {
  const body = kind === "gold" ? SUN : SHADOW;
  const eye = kind === "gold" ? INK : PAPER;
  const ex = Math.max(-3, Math.min(3, lookX * 3));
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" style={{ display: "block" }}>
      {kind === "usagi" && (
        <g fill={body}>
          <ellipse cx="36" cy="16" rx="8" ry="17" transform="rotate(-12 36 16)" />
          <ellipse cx="62" cy="14" rx="8" ry="18" transform="rotate(10 62 14)" />
        </g>
      )}
      {kind === "neko" && (
        <g fill={body}>
          <path d="M26 38 L22 14 L46 28 Z" />
          <path d="M74 38 L78 14 L54 28 Z" />
        </g>
      )}
      {kind === "gold" && (
        <g stroke={CORAL} strokeWidth="4" strokeLinecap="round">
          <path d="M50 4 L50 14 M18 16 L25 24 M82 16 L75 24" />
        </g>
      )}
      {/* 足あとみたいな足 */}
      <ellipse cx="34" cy="90" rx="11" ry="5" fill={body} />
      <ellipse cx="66" cy="90" rx="11" ry="5" fill={body} />
      {/* 体（下が平らな影） */}
      <path d="M14 86 Q10 34 50 30 Q90 34 86 86 Q50 94 14 86 Z" fill={body} />
      <circle cx={40 + ex} cy="58" r="4.5" fill={eye} />
      <circle cx={60 + ex} cy="58" r="4.5" fill={eye} />
      <path d={`M44 72 Q50 ${kind === "gold" ? 78 : 68} 56 72`} fill="none" stroke={eye} strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/* 鬼の影: 墨色の大きな体に珊瑚の角と目。強い色はこの瞬間だけ */
function OniFigure({ size, menace }: { size: number; menace: number }) {
  /* menace 0→1 で目が細く、口が開く */
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" aria-hidden="true" style={{ display: "block" }}>
      {/* 角 */}
      <path d="M30 34 Q14 22 16 4 Q30 12 40 26 Z" fill={CORAL} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      <path d="M90 34 Q106 22 104 4 Q90 12 80 26 Z" fill={CORAL} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      {/* 足 */}
      <ellipse cx="38" cy="110" rx="15" ry="6" fill={INK} />
      <ellipse cx="82" cy="110" rx="15" ry="6" fill={INK} />
      {/* 体 */}
      <path d="M14 106 Q8 36 60 30 Q112 36 106 106 Q60 116 14 106 Z" fill={INK} />
      {/* 目（にらむ） */}
      <path d={`M32 ${58 - menace * 4} L52 ${64 - menace * 2}`} stroke={CORAL} strokeWidth="6" strokeLinecap="round" />
      <path d={`M88 ${58 - menace * 4} L68 ${64 - menace * 2}`} stroke={CORAL} strokeWidth="6" strokeLinecap="round" />
      <circle cx="43" cy="70" r="5" fill={CORAL} />
      <circle cx="77" cy="70" r="5" fill={CORAL} />
      {/* 牙のある口 */}
      <path d={`M42 92 Q60 ${92 + menace * 10} 78 92 Q60 ${86 + menace * 4} 42 92 Z`} fill={PAPER} />
      <path d="M48 90 L52 100 L56 91 M64 91 L68 100 L72 90" fill={PAPER} />
    </svg>
  );
}

/* 盤面に残る足あと */
function FootprintMark({ big, faint }: { big: boolean; faint: boolean }) {
  const s = big ? 64 : 34;
  return (
    <svg width={s} height={s} viewBox="0 0 40 40" aria-hidden="true" style={{ display: "block" }}>
      <g fill={INK} opacity={faint ? 0.13 : big ? 0.34 : 0.22}>
        <ellipse cx="20" cy="25" rx="8" ry="11" />
        <circle cx="9" cy="13" r="4" />
        <circle cx="20" cy="9" r="4.4" />
        <circle cx="31" cy="13" r="4" />
      </g>
    </svg>
  );
}

function Sun({ size, spin }: { size: number; spin?: boolean }) {
  const rays = Array.from({ length: 12 }, (_, i) => (i * 360) / 12);
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" aria-hidden="true" className={spin ? "anim-sun-spin" : undefined} style={{ display: "block" }}>
      {rays.map((deg) => (
        <line key={deg} x1="60" y1="6" x2="60" y2="22" stroke={SUN} strokeWidth="7" strokeLinecap="round" transform={`rotate(${deg} 60 60)`} />
      ))}
      <circle cx="60" cy="60" r="30" fill={SUN} />
      <circle cx="50" cy="56" r="3.5" fill={INK} />
      <circle cx="70" cy="56" r="3.5" fill={INK} />
      <path d="M50 68 Q60 76 70 68" fill="none" stroke={INK} strokeWidth="3.5" strokeLinecap="round" />
    </svg>
  );
}

function Ground() {
  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 390 560" preserveAspectRatio="none" aria-hidden="true">
      <ellipse cx="60" cy="580" rx="260" ry="150" fill={BLUE} opacity="0.16" />
      <ellipse cx="350" cy="600" rx="280" ry="170" fill={SHADOW} opacity="0.14" />
      {[
        [40, 470], [110, 520], [190, 480], [270, 530], [340, 475], [70, 545], [230, 545], [320, 545], [150, 430], [300, 425],
      ].map(([cx = 0, cy = 0], i) => (
        <circle key={i} cx={cx} cy={cy} r="5" fill={INK} opacity="0.14" />
      ))}
      {/* 草 */}
      {[[36, 500], [352, 512], [196, 540]].map(([x = 0, y = 0], i) => (
        <path key={i} d={`M${x} ${y} q-4 -16 -10 -20 M${x} ${y} q0 -18 4 -24 M${x} ${y} q6 -14 12 -17`} stroke={BLUE} strokeWidth="4" fill="none" strokeLinecap="round" opacity="0.55" />
      ))}
    </svg>
  );
}

/* ---------- 音 ---------- */
function useSound(enabled: boolean) {
  const ctxRef = useRef<AudioContext | null>(null);
  return useCallback(
    (kind: "stomp" | "miss" | "fever" | "tick" | "finish" | "gold" | "oni" | "boom" | "title") => {
      if (!enabled) return;
      try {
        ctxRef.current ??= new AudioContext();
        const ac = ctxRef.current;
        if (ac.state === "suspended") void ac.resume();
        const tone = (freqFrom: number, freqTo: number, dur: number, delay = 0, type: OscillatorType = "sine", vol = 0.16) => {
          const osc = ac.createOscillator();
          const gain = ac.createGain();
          const t = ac.currentTime + delay;
          osc.type = type;
          osc.frequency.setValueAtTime(freqFrom, t);
          osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqTo), t + dur);
          gain.gain.setValueAtTime(vol, t);
          gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
          osc.connect(gain).connect(ac.destination);
          osc.start(t);
          osc.stop(t + dur + 0.02);
        };
        if (kind === "stomp") { tone(520, 140, 0.14, 0, "triangle", 0.22); tone(900, 1300, 0.09, 0.03); }
        if (kind === "gold") { tone(880, 880, 0.1); tone(1174, 1174, 0.1, 0.08); tone(1568, 1568, 0.16, 0.16); }
        if (kind === "miss") tone(220, 150, 0.16, 0, "triangle", 0.1);
        if (kind === "fever") { [523, 659, 784, 1046].forEach((f, i) => tone(f, f, 0.14, i * 0.07, "triangle", 0.18)); }
        if (kind === "tick") tone(1000, 1000, 0.06, 0, "sine", 0.08);
        if (kind === "finish") { [784, 659, 523, 784].forEach((f, i) => tone(f, f, 0.2, i * 0.13, "triangle", 0.18)); }
        if (kind === "oni") { tone(140, 70, 0.35, 0, "triangle", 0.3); tone(140, 70, 0.35, 0.28, "triangle", 0.3); }
        if (kind === "boom") { tone(180, 45, 0.55, 0, "triangle", 0.38); tone(90, 40, 0.7, 0.05, "sine", 0.3); }
        if (kind === "title") { [659, 880, 1318].forEach((f, i) => tone(f, f, 0.16, i * 0.09, "triangle", 0.18)); }
      } catch {
        /* 音が出なくてもゲームは続く */
      }
    },
    [enabled],
  );
}

/* ---------- 本体 ---------- */
export function App() {
  const queryClient = useQueryClient();
  const [screen, setScreen] = useState<Screen>("title");
  const [count, setCount] = useState(3);
  const [paused, setPaused] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
  const [showTest, setShowTest] = useState(false);
  const playSound = useSound(soundOn);

  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const [localBest, setLocalBest] = useState<number>(() => {
    try { return Number(localStorage.getItem("kagehumi-best") ?? 0) || 0; } catch { return 0; }
  });
  const serverBest = bestQuery.data?.best?.score ?? 0;
  const best = Math.max(serverBest, localBest);

  const [result, setResult] = useState<{ score: number; stomps: number; maxCombo: number; rank: Rank; isNewBest: boolean; oniStomps: number; endedByOni: boolean } | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const submit = useMutation({
    mutationFn: (r: { score: number; stomps: number; maxCombo: number; rank: Rank }) => api.submitScore(r),
    onSuccess: (data) => {
      setSaveFailed(false);
      queryClient.invalidateQueries({ queryKey: ["best"] });
      setResult((prev) => (prev ? { ...prev, isNewBest: prev.isNewBest || data.isNewBest } : prev));
    },
    onError: () => setSaveFailed(true),
  });

  /* ゲーム状態（毎フレーム更新するものは ref） */
  const stageRef = useRef<HTMLDivElement | null>(null);
  const sizeRef = useRef({ w: 390, h: 520 });
  const shadowsRef = useRef<ShadowEnt[]>([]);
  const particlesRef = useRef<Particle[]>([]);
  const popsRef = useRef<ScorePop[]>([]);
  const oniRef = useRef<OniEnt | null>(null);
  const printsRef = useRef<Footprint[]>([]);
  const birdRef = useRef({ x: 195, y: 400, fromX: 195, fromY: 400, toX: 195, toY: 400, hopStart: 0, facing: 1 as 1 | -1, landAt: 0 });
  const gameRef = useRef({ score: 0, stomps: 0, combo: 0, maxCombo: 0, gauge: 0, feverUntil: 0, endAt: 0, startedAt: 0, lastTickSec: GAME_SECONDS, oniStomps: 0, oniIndex: 0, endingAt: 0, waveShown: 0 });
  const idRef = useRef(1);
  /* キーボード操作の照準 */
  const aimRef = useRef({ x: 195, y: 260 });
  const [keyboardAim, setKeyboardAim] = useState(false);
  const [, setFrame] = useState(0);
  const [hud, setHud] = useState({ score: 0, combo: 0, timeLeft: GAME_SECONDS, gauge: 0, fever: false });

  /* イベントハンドラから最新の画面状態を読むための ref */
  const screenRef = useRef<Screen>("title");
  const pausedRef = useRef(false);
  useEffect(() => { screenRef.current = screen; }, [screen]);
  useEffect(() => { pausedRef.current = paused; }, [paused]);
  const begunRef = useRef(false);
  /* 二度押し誤爆防止: 画面が切り替わった直後のタップを受け付けない */
  const transitionAtRef = useRef(-Infinity);
  const resumedAtRef = useRef(-Infinity);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      sizeRef.current = { w: rect.width, h: rect.height };
      /* 回転・リサイズで鳥・照準・影が画面外に取り残されないように寄せる */
      const clamp = (v: number, max: number) => Math.max(16, Math.min(Math.max(16, max - 16), v));
      const b = birdRef.current;
      b.x = clamp(b.x, rect.width); b.y = clamp(b.y, rect.height);
      b.fromX = clamp(b.fromX, rect.width); b.fromY = clamp(b.fromY, rect.height);
      b.toX = clamp(b.toX, rect.width); b.toY = clamp(b.toY, rect.height);
      aimRef.current = { x: clamp(aimRef.current.x, rect.width), y: clamp(aimRef.current.y, rect.height) };
      for (const s of shadowsRef.current) {
        s.x = Math.max(s.r + 4, Math.min(Math.max(s.r + 4, rect.width - s.r - 4), s.x));
        s.y = Math.max(s.r + 26, Math.min(Math.max(s.r + 26, rect.height - s.r - 6), s.y));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const spawnShadow = useCallback((elapsed: number, forceKind?: ShadowKind) => {
    const { w, h } = sizeRef.current;
    const wave = waveOf(elapsed);
    const roll = Math.random();
    /* 波が進むほど小さい・速い影と金の影が増える */
    const goldP = [0.04, 0.06, 0.1][wave]!;
    const nekoP = goldP + [0.18, 0.28, 0.34][wave]!;
    const usagiP = nekoP + [0.3, 0.3, 0.28][wave]!;
    const kind: ShadowKind = forceKind ?? (roll < goldP ? "gold" : roll < nekoP ? "neko" : roll < usagiP ? "usagi" : "maru");
    const info = KIND_INFO[kind];
    const angle = Math.random() * Math.PI * 2;
    const speed = (58 + elapsed * 1.7) * WAVE_SPEED[wave]! * info.speed * (0.85 + Math.random() * 0.4);
    const margin = info.r + 8;
    shadowsRef.current.push({
      id: idRef.current++,
      x: margin + Math.random() * Math.max(10, w - margin * 2),
      y: margin + 30 + Math.random() * Math.max(10, h - margin * 2 - 30),
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed * 0.75,
      r: info.r,
      kind,
      phase: Math.random() * Math.PI * 2,
      dyingAt: null,
    });
  }, []);

  const startGame = useCallback(() => {
    /* タイトルへ戻った直後・開始直後の二度押しで始まらないように */
    if (performance.now() - transitionAtRef.current < 350) return;
    transitionAtRef.current = performance.now();
    setSaveFailed(false);
    submit.reset();
    shadowsRef.current = [];
    particlesRef.current = [];
    popsRef.current = [];
    oniRef.current = null;
    printsRef.current = [];
    const { w, h } = sizeRef.current;
    const birdY = Math.max(60, h - 90);
    birdRef.current = { x: w / 2, y: birdY, fromX: w / 2, fromY: birdY, toX: w / 2, toY: birdY, hopStart: 0, facing: 1, landAt: 0 };
    aimRef.current = { x: w / 2, y: h / 2 };
    gameRef.current = { score: 0, stomps: 0, combo: 0, maxCombo: 0, gauge: 0, feverUntil: 0, endAt: 0, startedAt: 0, lastTickSec: GAME_SECONDS, oniStomps: 0, oniIndex: 0, endingAt: 0, waveShown: 0 };
    setHud({ score: 0, combo: 0, timeLeft: GAME_SECONDS, gauge: 0, fever: false });
    setResult(null);
    pausedRef.current = false;
    setPaused(false);
    begunRef.current = false;
    setCount(3);
    screenRef.current = "countdown";
    setScreen("countdown");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* カウントダウン終了（タップ／キーで飛ばしたときもここ）。二重開始しない */
  const beginPlay = useCallback(() => {
    if (begunRef.current || screenRef.current !== "countdown") return;
    begunRef.current = true;
    const now = performance.now();
    gameRef.current.startedAt = now;
    gameRef.current.endAt = now + GAME_SECONDS * 1000;
    for (let i = 0; i < 3; i++) spawnShadow(0, i === 0 ? "maru" : undefined);
    screenRef.current = "play";
    setScreen("play");
  }, [spawnShadow]);

  const cancelToTitle = useCallback(() => {
    transitionAtRef.current = performance.now();
    shadowsRef.current = [];
    particlesRef.current = [];
    popsRef.current = [];
    oniRef.current = null;
    printsRef.current = [];
    begunRef.current = false;
    pausedRef.current = false;
    setPaused(false);
    screenRef.current = "title";
    setScreen("title");
  }, []);

  /* プレイ開始時にステージへフォーカスを移し、キーボードですぐ操作できるように */
  useEffect(() => {
    if (screen === "play") stageRef.current?.focus({ preventScroll: true });
  }, [screen]);

  /* カウントダウン。画面が見えていない間は始めない（戻ってきたら開始） */
  useEffect(() => {
    if (screen !== "countdown") return;
    if (count === 0) {
      if (!document.hidden) {
        beginPlay();
        return;
      }
      const t = setTimeout(() => { if (!document.hidden) beginPlay(); }, 300);
      const iv = setInterval(() => { if (!document.hidden) beginPlay(); }, 300);
      return () => { clearTimeout(t); clearInterval(iv); };
    }
    playSound("tick");
    const t = setTimeout(() => setCount((c) => Math.max(0, c - 1)), 520);
    return () => clearTimeout(t);
  }, [screen, count, beginPlay, playSound]);

  const finishGame = useCallback((endedByOni = false) => {
    if (screenRef.current !== "play") return;
    const g = gameRef.current;
    const rank = rankOf(g.score);
    const isNewBest = g.score > best;
    if (isNewBest) {
      setLocalBest(g.score);
      try { localStorage.setItem("kagehumi-best", String(g.score)); } catch { /* 保存できなくても続行 */ }
    }
    setResult({ score: g.score, stomps: g.stomps, maxCombo: g.maxCombo, rank, isNewBest, oniStomps: g.oniStomps, endedByOni });
    screenRef.current = "result";
    setScreen("result");
    playSound("finish");
    submit.mutate({ score: g.score, stomps: g.stomps, maxCombo: g.maxCombo, rank });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [best, playSound]);

  /* メインループ */
  useEffect(() => {
    if (screen !== "play" || paused) return;
    let raf = 0;
    let last = performance.now();
    const loop = () => {
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      const g = gameRef.current;
      const { w, h } = sizeRef.current;
      const elapsed = (now - g.startedAt) / 1000;
      const timeLeft = Math.min(GAME_SECONDS, Math.max(0, (g.endAt - now) / 1000));
      const fever = now < g.feverUntil;

      /* 踏み返された: 少し見せてから結果へ */
      if (g.endingAt > 0) {
        if (now - g.endingAt > 1000) {
          finishGame(true);
          return;
        }
      } else if (timeLeft <= 0) {
        finishGame();
        return;
      }

      /* 波の切り替えを知らせる（文字は一瞬だけ） */
      const wave = waveOf(elapsed);
      if (wave > g.waveShown) {
        g.waveShown = wave;
        popsRef.current.push({ id: idRef.current++, x: w / 2, y: 110, text: WAVE_POP[wave]!, color: INK, born: now });
        playSound("tick");
      }

      /* 鬼の影: 時刻が来たら登場。期限を過ぎたら踏み返される */
      const nextOni = ONI_SCHEDULE[g.oniIndex];
      if (!oniRef.current && nextOni && elapsed >= nextOni.at && g.endingAt === 0) {
        const r = 48;
        oniRef.current = {
          x: r + 20 + Math.random() * Math.max(10, w - (r + 20) * 2),
          y: r + 70 + Math.random() * Math.max(10, h - (r + 70) - r - 40),
          r,
          spawnedAt: now,
          deadline: now + nextOni.window,
          stompedAt: null,
        };
        g.oniIndex += 1;
        popsRef.current.push({ id: idRef.current++, x: oniRef.current.x, y: oniRef.current.y - r - 18, text: "鬼の影だ！ ふめ！", color: CORAL, born: now });
        playSound("oni");
        try { navigator.vibrate?.([40, 60, 40]); } catch { /* 非対応でも続行 */ }
      }
      const oni = oniRef.current;
      if (oni && oni.stompedAt !== null && now - oni.stompedAt > 320) oniRef.current = null;
      if (oni && oni.stompedAt === null && g.endingAt === 0 && now > oni.deadline + 150) {
        g.endingAt = now;
        printsRef.current.push({ id: idRef.current++, x: oni.x, y: oni.y + oni.r * 0.7, rot: -8, big: true, faint: false });
        popsRef.current.push({ id: idRef.current++, x: w / 2, y: h / 2 - 90, text: "ふみ返された！", color: CORAL, born: now });
        playSound("boom");
        try { navigator.vibrate?.([80, 60, 120]); } catch { /* 非対応でも続行 */ }
      }
      const sec = Math.ceil(timeLeft);
      if (sec !== g.lastTickSec) {
        g.lastTickSec = sec;
        if (sec <= 5) playSound("tick");
      }

      /* 影の移動 */
      for (const s of shadowsRef.current) {
        if (s.dyingAt !== null) continue;
        s.phase += dt * 6;
        /* たまに進路変更 */
        if (Math.random() < dt * 0.35) {
          const a = Math.atan2(s.vy, s.vx) + (Math.random() - 0.5) * 1.6;
          const sp = Math.hypot(s.vx, s.vy);
          s.vx = Math.cos(a) * sp;
          s.vy = Math.sin(a) * sp;
        }
        s.x += s.vx * dt;
        s.y += s.vy * dt + Math.sin(s.phase) * 14 * dt;
        if (s.x < s.r + 4) { s.x = s.r + 4; s.vx = Math.abs(s.vx); }
        if (s.x > w - s.r - 4) { s.x = w - s.r - 4; s.vx = -Math.abs(s.vx); }
        if (s.y < s.r + 26) { s.y = s.r + 26; s.vy = Math.abs(s.vy); }
        if (s.y > h - s.r - 6) { s.y = h - s.r - 6; s.vy = -Math.abs(s.vy); }
      }
      shadowsRef.current = shadowsRef.current.filter((s) => s.dyingAt === null || now - s.dyingAt < 260);

      /* 影の補充（波ごとに増える。鬼がいる間は増やさない＝鬼に集中できる） */
      const target = WAVE_TARGET[waveOf(elapsed)]! + (fever ? 1 : 0) - (oniRef.current && oniRef.current.stompedAt === null ? 1 : 0);
      const alive = shadowsRef.current.filter((s) => s.dyingAt === null).length;
      if (alive < target) spawnShadow(elapsed);

      /* 鳥のホップ */
      const b = birdRef.current;
      const hopT = Math.min(1, (now - b.hopStart) / 190);
      b.x = b.fromX + (b.toX - b.fromX) * hopT;
      b.y = b.fromY + (b.toY - b.fromY) * hopT;

      /* 粒子とスコア表示の掃除 */
      particlesRef.current = particlesRef.current.filter((p) => now - p.born < 560);
      popsRef.current = popsRef.current.filter((p) => now - p.born < 820);

      setHud({
        score: g.score,
        combo: g.combo,
        timeLeft,
        gauge: fever ? Math.max(0, ((g.feverUntil - now) / (FEVER_SECONDS * 1000)) * 100) : g.gauge,
        fever,
      });
      setFrame((f) => f + 1);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [screen, paused, finishGame, spawnShadow, playSound]);

  /* 一時停止で時間をずらす */
  const pauseStartRef = useRef(0);
  const togglePause = useCallback(() => {
    if (screenRef.current !== "play") return;
    if (!pausedRef.current) {
      pauseStartRef.current = performance.now();
      pausedRef.current = true;
      setPaused(true);
    } else {
      const shift = performance.now() - pauseStartRef.current;
      gameRef.current.endAt += shift;
      gameRef.current.startedAt += shift;
      if (gameRef.current.feverUntil > pauseStartRef.current) gameRef.current.feverUntil += shift;
      if (gameRef.current.endingAt > pauseStartRef.current) gameRef.current.endingAt += shift;
      const oni = oniRef.current;
      if (oni && oni.stompedAt === null) {
        oni.spawnedAt += shift;
        oni.deadline += shift;
      }
      resumedAtRef.current = performance.now();
      pausedRef.current = false;
      setPaused(false);
      stageRef.current?.focus({ preventScroll: true });
    }
  }, []);

  const burst = useCallback((x: number, y: number, colors: string[], n: number, star: boolean) => {
    const now = performance.now();
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.5;
      const sp = 60 + Math.random() * 130;
      particlesRef.current.push({
        id: idRef.current++,
        x, y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 70,
        born: now,
        color: colors[i % colors.length] ?? SUN,
        size: 6 + Math.random() * 8,
        star,
      });
    }
  }, []);

  /* 画面を離れたら自動で止める。戻ってきたら「つづける」で再開できる。
     カウントダウン中に離れたらタイトルに戻す（見ていない間に始まらない） */
  useEffect(() => {
    const leave = () => {
      if (screenRef.current === "play" && !pausedRef.current) {
        pauseStartRef.current = performance.now();
        pausedRef.current = true;
        setPaused(true);
      } else if (screenRef.current === "countdown") {
        cancelToTitle();
      }
    };
    const onVis = () => { if (document.hidden) leave(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", leave);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("blur", leave);
    };
  }, [cancelToTitle]);

  const stompAt = useCallback((x: number, y: number) => {
    if (screenRef.current !== "play" || pausedRef.current) return;
    const g = gameRef.current;
    if (g.endingAt > 0) return;
    aimRef.current = { x, y };
    const now = performance.now();
    const fever = now < g.feverUntil;

    /* 鳥が飛ぶ */
    const b = birdRef.current;
    b.fromX = b.x; b.fromY = b.y;
    b.toX = x; b.toY = y;
    b.hopStart = now;
    b.landAt = now + 190;
    if (Math.abs(x - b.x) > 6) b.facing = x >= b.x ? 1 : -1;

    const addPrint = (px: number, py: number, big: boolean, faint: boolean) => {
      printsRef.current.push({ id: idRef.current++, x: px, y: py, rot: (printsRef.current.length % 2 ? 16 : -14), big, faint });
      if (printsRef.current.length > 48) printsRef.current.splice(0, printsRef.current.length - 48);
    };
    const gainGauge = (amount: number) => {
      if (fever) return;
      g.gauge += amount;
      if (g.gauge >= 100) {
        g.gauge = 0;
        g.feverUntil = now + FEVER_SECONDS * 1000;
        popsRef.current.push({ id: idRef.current++, x: sizeRef.current.w / 2, y: 90, text: "フィーバー！ 点が2倍", color: CORAL, born: now });
        playSound("fever");
        try { navigator.vibrate?.([30, 50, 30]); } catch { /* 非対応でも続行 */ }
      }
    };
    const registerHit = () => {
      g.combo += 1;
      g.maxCombo = Math.max(g.maxCombo, g.combo);
      g.stomps += 1;
      /* 称号が上がった瞬間だけ大きく知らせる */
      if (TITLES.some((t) => t.at === g.combo && t.at > 0)) {
        popsRef.current.push({ id: idRef.current++, x: sizeRef.current.w / 2, y: 140, text: `称号「${titleOf(g.combo).name}」！`, color: CORAL, born: now });
        playSound("title");
      }
      return Math.floor(g.combo / 10) * 10;
    };

    /* 鬼の影を最優先で判定する（大きな的＋少しの猶予で触り心地を守る） */
    const oni = oniRef.current;
    if (oni && oni.stompedAt === null && now <= oni.deadline + 150 && Math.hypot(oni.x - x, oni.y - y) <= oni.r + 26) {
      oni.stompedAt = now;
      g.oniStomps += 1;
      const comboBonus = registerHit();
      const pts = ONI_POINTS * (fever ? 2 : 1) + comboBonus;
      g.score += pts;
      popsRef.current.push({ id: idRef.current++, x: oni.x, y: oni.y - oni.r - 10, text: `鬼をふんだ！ +${pts}`, color: CORAL, born: now });
      addPrint(oni.x, oni.y + oni.r * 0.65, true, false);
      burst(oni.x, oni.y, [CORAL, SUN, PAPER], 22, true);
      playSound("gold");
      try { navigator.vibrate?.([30, 40, 30]); } catch { /* 非対応でも続行 */ }
      gainGauge(40);
      setFrame((f) => f + 1);
      return;
    }

    const hit = hitShadow(shadowsRef.current, x, y);
    if (hit) {
      hit.dyingAt = now;
      const comboBonus = registerHit();
      const pts = pointsFor(hit.kind, fever) + comboBonus;
      g.score += pts;
      popsRef.current.push({
        id: idRef.current++, x: hit.x, y: hit.y - hit.r - 6,
        text: `+${pts}`, color: hit.kind === "gold" ? CORAL : INK, born: now,
      });
      addPrint(hit.x, hit.y + hit.r * 0.6, false, false);
      burst(hit.x, hit.y, hit.kind === "gold" ? [SUN, CORAL, PAPER] : [SHADOW, BLUE, SUN], hit.kind === "gold" ? 16 : 10, true);
      playSound(hit.kind === "gold" ? "gold" : "stomp");
      try { navigator.vibrate?.(hit.kind === "gold" ? [25, 40, 25] : 14); } catch { /* 非対応でも続行 */ }
      gainGauge(hit.kind === "gold" ? 30 : 13);
    } else {
      if (g.combo >= 5) {
        popsRef.current.push({ id: idRef.current++, x, y: y - 34, text: "スカッ…", color: SHADOW, born: now });
      }
      g.combo = 0;
      if (!fever) g.gauge = Math.max(0, g.gauge - 12);
      addPrint(x, y + 18, false, true);
      burst(x, y, [SHADOW], 6, false);
      playSound("miss");
    }
    setFrame((f) => f + 1);
  }, [burst, playSound]);

  const onStageTap = (e: React.PointerEvent<HTMLDivElement>) => {
    /* 右クリック・中クリックでは踏まない */
    if (e.pointerType === "mouse" && e.button !== 0) return;
    /* 一時停止などのボタン上のタップは踏みとして扱わない */
    if ((e.target as HTMLElement).closest("button")) return;
    if (screen === "countdown") {
      /* スタート／もういっかいの二度押しでカウントダウンを飛ばさない */
      if (performance.now() - transitionAtRef.current < 400) return;
      beginPlay();
      return;
    }
    if (screen !== "play" || paused) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    /* 「つづける」の二度押しがそのまま誤踏み（コンボ消滅）にならないように、
       再開直後だけボタンがあった中央付近のタップを受け付けない */
    if (
      performance.now() - resumedAtRef.current < 350 &&
      Math.abs(x - rect.width / 2) < 110 &&
      Math.abs(y - rect.height / 2) < 70
    ) return;
    setKeyboardAim(false);
    stompAt(x, y);
  };

  /* キーボードは画面全体で受ける（フォーカスがボタンや本文にあっても操作できる） */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const onButton = (e.target as HTMLElement | null)?.closest?.("button") != null;
      const scr = screenRef.current;

      if (key === "Escape" || key === "p") {
        if (scr === "play") {
          e.preventDefault();
          togglePause();
        } else if (scr === "countdown" && key === "Escape") {
          e.preventDefault();
          cancelToTitle();
        }
        return;
      }

      if (key === " " || key === "Enter") {
        /* ボタンにフォーカスがあるときはボタン側に任せる */
        if (onButton) return;
        if (scr === "title" || scr === "result") {
          e.preventDefault();
          if (!e.repeat) startGame();
        } else if (scr === "countdown") {
          e.preventDefault();
          if (!e.repeat) beginPlay();
        } else if (scr === "play" && !pausedRef.current) {
          e.preventDefault();
          if (!e.repeat) {
            setKeyboardAim(true);
            stompAt(aimRef.current.x, aimRef.current.y);
          }
        } else if (scr === "play" && pausedRef.current) {
          e.preventDefault();
          if (!e.repeat) togglePause();
        }
        return;
      }

      if (scr !== "play" || pausedRef.current) return;
      const step = e.shiftKey ? 56 : 28;
      const { w, h } = sizeRef.current;
      const aim = { ...aimRef.current };
      if (key === "ArrowLeft" || key === "a") aim.x -= step;
      else if (key === "ArrowRight" || key === "d") aim.x += step;
      else if (key === "ArrowUp" || key === "w") aim.y -= step;
      else if (key === "ArrowDown" || key === "s") aim.y += step;
      else return;
      e.preventDefault();
      aim.x = Math.max(16, Math.min(Math.max(16, w - 16), aim.x));
      aim.y = Math.max(16, Math.min(Math.max(16, h - 16), aim.y));
      aimRef.current = aim;
      setKeyboardAim(true);
      setFrame((f) => f + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [beginPlay, cancelToTitle, startGame, stompAt, togglePause]);

  const now = performance.now();
  const bird = birdRef.current;
  const hopT = Math.min(1, (now - bird.hopStart) / 190);
  const hopLift = Math.sin(hopT * Math.PI) * 46;
  const sinceLand = now - bird.landAt;
  const birdSquash = sinceLand >= 0 && sinceLand < 160 ? 0.78 : 1;
  const feverNow = screen === "play" && now < gameRef.current.feverUntil;
  const endingAt = gameRef.current.endingAt;
  const shakeAmp = screen === "play" && endingAt > 0 ? Math.max(0, 1 - (now - endingAt) / 520) : 0;
  const shakeX = Math.sin(now / 26) * 8 * shakeAmp;
  const shakeY = Math.cos(now / 31) * 6 * shakeAmp;
  const oniNow = oniRef.current;

  return (
    <OneScreen maxWidth="430px" className="px-3" style={{ background: PAPER }}>
      {/* 上の帯 */}
      <div className="flex items-center justify-between gap-2 pb-2 pt-2">
        {screen === "play" || screen === "countdown" ? (
          <>
            <div className="min-w-[104px]">
              <div className="text-[13px] leading-none" style={{ color: SHADOW }}>てんすう</div>
              <div className="text-[34px] font-black leading-none tabular-nums">{hud.score}</div>
            </div>
            <div className="flex-1 px-1">
              <div
                className="h-[18px] w-full overflow-hidden rounded-full"
                style={{ border: `3px solid ${INK}`, background: PAPER }}
                role="progressbar"
                aria-label="のこり時間"
                aria-valuenow={Math.ceil(hud.timeLeft)}
                aria-valuemin={0}
                aria-valuemax={GAME_SECONDS}
              >
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${(hud.timeLeft / GAME_SECONDS) * 100}%`,
                    background: hud.timeLeft <= 10 ? CORAL : BLUE,
                    transition: "width 120ms linear",
                  }}
                />
              </div>
              <div className="mt-1 text-center text-[15px] font-black tabular-nums" style={{ color: hud.timeLeft <= 10 ? CORAL : INK }}>
                のこり {Math.ceil(hud.timeLeft)} びょう
              </div>
            </div>
            <button
              type="button"
              onClick={screen === "countdown" ? cancelToTitle : togglePause}
              aria-label={screen === "countdown" ? "やめてタイトルにもどる" : paused ? "再開する" : "いったん止める"}
              className="rounded-full px-3 py-2 text-[14px]"
              style={{ border: `3px solid ${INK}`, background: PAPER, color: INK }}
            >
              {screen === "countdown" ? "やめる" : paused ? "▶" : "止める"}
            </button>
          </>
        ) : (
          <>
            <div className="text-[15px]" style={{ color: SHADOW }}>
              {best > 0 ? <>ベスト <span className="text-[20px] font-black tabular-nums" style={{ color: INK }}>{best}</span> 点</> : "60びょうで影をふもう"}
            </div>
            <button
              type="button"
              onClick={() => setSoundOn((s) => !s)}
              aria-label={soundOn ? "音を消す" : "音を出す"}
              className="rounded-full px-3 py-1.5 text-[14px]"
              style={{ border: `3px solid ${INK}`, background: soundOn ? SUN : PAPER, color: INK }}
            >
              おと {soundOn ? "あり" : "なし"}
            </button>
          </>
        )}
      </div>

      {/* フィーバーゲージ */}
      {(screen === "play" || screen === "countdown") && (
        <div className="flex items-center gap-2 pb-2">
          <span className="text-[14px] font-black" style={{ color: hud.fever ? CORAL : SHADOW }}>
            {hud.fever ? "フィーバー！" : "フィーバーまで"}
          </span>
          <div className="h-[14px] flex-1 overflow-hidden rounded-full" style={{ border: `3px solid ${INK}`, background: PAPER }}>
            <div className="h-full rounded-full" style={{ width: `${Math.min(100, hud.gauge)}%`, background: hud.fever ? CORAL : SUN, transition: "width 150ms" }} />
          </div>
          <span className="min-w-[76px] text-right text-[15px] font-black tabular-nums" style={{ color: hud.combo >= 10 ? CORAL : INK }}>
            {hud.combo >= 2 ? `${hud.combo} れんぞく` : ""}
          </span>
        </div>
      )}

      <OneScreen.Fill>
        <div
          ref={stageRef}
          onPointerDown={onStageTap}
          onContextMenu={(e) => e.preventDefault()}
          tabIndex={screen === "play" ? 0 : -1}
          role={screen === "play" ? "application" : undefined}
          aria-label={screen === "play" ? "ステージ。動く影をタップして踏む。鬼の影は踏み返される前に踏む。キーボードは矢印キーで照準を動かし、スペースで踏む。Pキーで一時停止" : undefined}
          className="game-stage relative h-full w-full overflow-hidden outline-none focus-visible:ring-4 focus-visible:ring-[#2e9bd6]"
          style={{
            border: `4px solid ${feverNow || (screen === "play" && oniNow && oniNow.stompedAt === null) ? CORAL : INK}`,
            borderRadius: 28,
            background: PAPER,
            transform: shakeAmp > 0 ? `translate(${shakeX}px, ${shakeY}px)` : undefined,
            /* プレイ中だけスクロールを止める。タイトル／結果は低い画面でもスクロールしてボタンを押せるように */
            touchAction: (screen === "play" && !paused) || screen === "countdown" ? "none" : "auto",
          }}
        >
          <Ground />
          <div className="pointer-events-none absolute right-3 top-3" aria-hidden="true" style={{ transform: feverNow ? "scale(1.25)" : "scale(1)", transition: "transform 300ms" }}>
            <Sun size={feverNow ? 92 : 76} spin={feverNow} />
          </div>

          {screen === "title" && <TitleScene onStart={startGame} best={best} bestCombo={bestQuery.data?.best?.maxCombo ?? 0} onTest={() => setShowTest((s) => !s)} showTest={showTest} />}
          {screen === "result" && result && (
            <ResultScene
              result={result}
              best={best}
              onRetry={startGame}
              onTitle={cancelToTitle}
              saveFailed={saveFailed}
              savePending={submit.isPending}
              onSaveRetry={() => {
                if (!submit.isPending) {
                  submit.mutate({ score: result.score, stomps: result.stomps, maxCombo: result.maxCombo, rank: result.rank });
                }
              }}
            />
          )}

          {(screen === "play" || screen === "countdown") && (
            <>
              {/* 盤面に残る足あと */}
              {printsRef.current.map((p) => (
                <div
                  key={p.id}
                  className="absolute"
                  style={{
                    left: p.x - (p.big ? 32 : 17),
                    top: p.y - (p.big ? 32 : 17),
                    transform: `rotate(${p.rot}deg)`,
                    pointerEvents: "none",
                  }}
                >
                  <FootprintMark big={p.big} faint={p.faint} />
                </div>
              ))}

              {/* 影たち */}
              {shadowsRef.current.map((s) => {
                const dying = s.dyingAt !== null;
                const dieT = dying ? Math.min(1, (now - (s.dyingAt ?? now)) / 260) : 0;
                const bob = Math.abs(Math.sin(s.phase)) * 7;
                return (
                  <div
                    key={s.id}
                    className="absolute"
                    style={{
                      left: s.x - s.r,
                      top: s.y - s.r - bob,
                      width: s.r * 2,
                      height: s.r * 2,
                      transform: `scale(${1 + dieT * 0.25}, ${1 - dieT * 0.72})`,
                      transformOrigin: "50% 92%",
                      opacity: 1 - dieT,
                      pointerEvents: "none",
                    }}
                  >
                    <ShadowFigure kind={s.kind} size={s.r * 2} lookX={s.vx >= 0 ? 1 : -1} />
                  </div>
                );
              })}

              {/* 鬼の影と、縮む期限の輪 */}
              {oniNow && (() => {
                const span = Math.max(1, oniNow.deadline - oniNow.spawnedAt);
                const prog = Math.min(1, Math.max(0, (now - oniNow.spawnedAt) / span));
                const stomped = oniNow.stompedAt !== null;
                const dieT = stomped ? Math.min(1, (now - (oniNow.stompedAt ?? now)) / 320) : 0;
                const slamT = endingAt > 0 ? Math.min(1, (now - endingAt) / 180) : 0;
                const ringR = oniNow.r + 8 + (1 - prog) * 46;
                const tremble = !stomped && prog > 0.65 && endingAt === 0 ? Math.sin(now / 30) * 3 : 0;
                const size = oniNow.r * 2;
                return (
                  <>
                    {!stomped && endingAt === 0 && (
                      <svg
                        className="absolute"
                        style={{ left: oniNow.x - ringR - 6, top: oniNow.y - ringR - 6, pointerEvents: "none", zIndex: 3 }}
                        width={(ringR + 6) * 2}
                        height={(ringR + 6) * 2}
                        viewBox={`0 0 ${(ringR + 6) * 2} ${(ringR + 6) * 2}`}
                        aria-hidden="true"
                      >
                        <circle cx={ringR + 6} cy={ringR + 6} r={ringR} fill="none" stroke={CORAL} strokeWidth="6" strokeDasharray="14 10" opacity={0.55 + prog * 0.45} />
                      </svg>
                    )}
                    <div
                      className="absolute"
                      style={{
                        left: oniNow.x - oniNow.r + tremble,
                        top: oniNow.y - oniNow.r - prog * 12 + slamT * 16,
                        width: size,
                        height: size,
                        transform: stomped
                          ? `scale(${1 + dieT * 0.3}, ${1 - dieT * 0.75})`
                          : `scale(${1 + prog * 0.14 + slamT * 0.28}, ${1 + prog * 0.18 - slamT * 0.38})`,
                        transformOrigin: "50% 94%",
                        opacity: stomped ? 1 - dieT : 1,
                        pointerEvents: "none",
                        zIndex: 4,
                      }}
                    >
                      <OniFigure size={size} menace={prog} />
                    </div>
                  </>
                );
              })()}

              {/* 鳥の影（着地点） */}
              <div
                className="absolute rounded-full"
                style={{
                  left: bird.x - 30,
                  top: bird.y + 34,
                  width: 60,
                  height: 16,
                  background: SHADOW,
                  opacity: 0.35 - hopLift / 300,
                  pointerEvents: "none",
                }}
              />
              {/* 青い鳥 */}
              <div
                className="absolute"
                style={{
                  left: bird.x - 44,
                  top: bird.y - 52 - hopLift,
                  width: 88,
                  height: 88,
                  pointerEvents: "none",
                  zIndex: 5,
                }}
              >
                <Bird size={88} facing={bird.facing} fever={feverNow} squash={birdSquash} />
              </div>

              {/* 粒子 */}
              {particlesRef.current.map((p) => {
                const age = (now - p.born) / 1000;
                const px = p.x + p.vx * age;
                const py = p.y + p.vy * age + 320 * age * age;
                return p.star ? (
                  <svg key={p.id} className="absolute" style={{ left: px - p.size / 2, top: py - p.size / 2, pointerEvents: "none", opacity: 1 - age * 1.6 }} width={p.size} height={p.size} viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 1 L15 9 L23 9 L17 14 L19 22 L12 17 L5 22 L7 14 L1 9 L9 9 Z" fill={p.color} />
                  </svg>
                ) : (
                  <div key={p.id} className="absolute rounded-full" style={{ left: px - p.size / 2, top: py - p.size / 2, width: p.size, height: p.size, background: p.color, opacity: 0.4 * (1 - age * 1.6), pointerEvents: "none" }} />
                );
              })}

              {/* スコア表示 */}
              {popsRef.current.map((p) => (
                <div
                  key={p.id}
                  className="anim-score-pop absolute whitespace-nowrap text-[24px] font-black"
                  style={{ left: p.x, top: p.y, color: p.color, pointerEvents: "none", zIndex: 6, textShadow: `2px 2px 0 ${PAPER}` }}
                >
                  {p.text}
                </div>
              ))}

              {/* キーボード操作の照準 */}
              {screen === "play" && keyboardAim && !paused && (
                <svg
                  className="absolute"
                  style={{ left: aimRef.current.x - 26, top: aimRef.current.y - 26, pointerEvents: "none", zIndex: 7 }}
                  width="52"
                  height="52"
                  viewBox="0 0 52 52"
                  aria-hidden="true"
                >
                  <circle cx="26" cy="26" r="17" fill="none" stroke={CORAL} strokeWidth="4" />
                  <circle cx="26" cy="26" r="4" fill={CORAL} />
                  <path d="M26 1 v10 M26 41 v10 M1 26 h10 M41 26 h10" stroke={CORAL} strokeWidth="4" strokeLinecap="round" />
                </svg>
              )}

              {screen === "countdown" && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center" style={{ background: "rgba(255,246,227,0.55)" }}>
                  <div key={count} className="anim-pop text-[110px] font-black leading-none" style={{ color: INK }}>
                    {count}
                  </div>
                  <div className="mt-2 text-[20px] font-black">影をタップして ふもう！</div>
                  <div className="mt-1 text-[15px] font-black" style={{ color: CORAL }}>鬼の影は、ふみ返される前に！</div>
                </div>
              )}

              {paused && (
                <div className="scene-scroll absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 py-4" style={{ background: "rgba(255,246,227,0.88)" }}>
                  <div className="text-[34px] font-black">ひとやすみ</div>
                  <button
                    type="button"
                    onClick={togglePause}
                    className="rounded-full px-8 py-3 text-[22px] font-black"
                    style={{ background: CORAL, color: PAPER, border: `4px solid ${INK}`, boxShadow: `0 5px 0 ${INK}` }}
                  >
                    つづける
                  </button>
                  <div className="flex flex-wrap items-center justify-center gap-2 px-3">
                    <button
                      type="button"
                      onClick={startGame}
                      className="rounded-full px-5 py-2 text-[17px]"
                      style={{ background: PAPER, color: INK, border: `3px solid ${INK}` }}
                    >
                      やりなおす
                    </button>
                    <button
                      type="button"
                      onClick={() => setSoundOn((s) => !s)}
                      aria-label={soundOn ? "音を消す" : "音を出す"}
                      className="rounded-full px-5 py-2 text-[17px]"
                      style={{ background: soundOn ? SUN : PAPER, color: INK, border: `3px solid ${INK}` }}
                    >
                      おと {soundOn ? "あり" : "なし"}
                    </button>
                    <button
                      type="button"
                      onClick={cancelToTitle}
                      className="rounded-full px-5 py-2 text-[17px]"
                      style={{ background: PAPER, color: INK, border: `3px solid ${INK}` }}
                    >
                      タイトルにもどる
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </OneScreen.Fill>

      <div className="pb-2 pt-2 text-center text-[14px]" style={{ color: SHADOW }}>
        {screen === "play"
          ? "影をタップ！ 鬼の影は先にふめ（100点）"
          : screen === "title"
            ? "うさぎ20・ねこ30・金50・鬼100点"
            : " "}
      </div>
    </OneScreen>
  );
}

/* ---------- タイトル ---------- */
function TitleScene({ onStart, best, bestCombo, onTest, showTest }: { onStart: () => void; best: number; bestCombo: number; onTest: () => void; showTest: boolean }) {
  const tests = showTest ? runSelfTest() : [];
  return (
    <div className="scene-scroll absolute inset-0 flex flex-col items-center px-5 pt-4">
      <h1 className="title-h1 pr-10 text-center text-[58px] font-black leading-none tracking-wide" style={{ color: INK }}>
        かげ<span style={{ color: BLUE }}>ふみ</span>
      </h1>
      <p className="mt-2 text-center text-[17px] font-black" style={{ color: SHADOW }}>
        鬼の影をふめ。ふみ返されたら<span style={{ color: CORAL }}>終わり</span>！
      </p>

      {/* 絵で説明 */}
      <div className="title-hero pointer-events-none relative mt-1 h-[168px] w-full max-w-[330px]" aria-hidden="true">
        {/* 足あと */}
        <svg className="absolute inset-0 h-full w-full" viewBox="0 0 330 168" aria-hidden="true">
          {[[70, 138], [118, 122], [168, 140], [216, 120]].map(([cx = 0, cy = 0], i) => (
            <g key={i} fill={INK} opacity="0.22" transform={`rotate(${i % 2 ? 18 : -14} ${cx} ${cy})`}>
              <ellipse cx={cx} cy={cy} rx="7" ry="10" />
              <circle cx={cx - 8} cy={cy - 11} r="3.4" />
              <circle cx={cx} cy={cy - 14} r="3.4" />
              <circle cx={cx + 8} cy={cy - 11} r="3.4" />
            </g>
          ))}
          <path d="M238 52 h34 M246 70 h26 M238 88 h32" stroke={SHADOW} strokeWidth="5" strokeLinecap="round" opacity="0.5" />
        </svg>
        <div className="anim-float absolute" style={{ left: 18, top: 6 }}>
          <Bird size={118} facing={1} fever={false} squash={1} />
        </div>
        <div className="anim-wiggle absolute" style={{ right: 2, top: 30 }}>
          <OniFigure size={104} menace={0.55} />
        </div>
        <div className="absolute" style={{ left: 150, top: 96 }}>
          <ShadowFigure kind="maru" size={56} lookX={1} />
        </div>
      </div>

      {/* 遊び方（絵＋短い言葉） */}
      <div className="title-steps pointer-events-none flex w-full max-w-[340px] items-start justify-between gap-2 text-center">
        <div className="flex w-[104px] flex-col items-center">
          <svg width="52" height="52" viewBox="0 0 52 52" aria-hidden="true">
            <circle cx="26" cy="26" r="10" fill={CORAL} />
            <circle cx="26" cy="26" r="18" fill="none" stroke={CORAL} strokeWidth="4" />
            <path d="M26 2 v8 M26 42 v8 M2 26 h8 M42 26 h8" stroke={CORAL} strokeWidth="4" strokeLinecap="round" />
          </svg>
          <div className="mt-1 whitespace-nowrap text-[15px] font-black leading-tight">影をタップ</div>
        </div>
        <div className="pt-3 text-[24px] font-black" style={{ color: SHADOW }}>→</div>
        <div className="flex w-[104px] flex-col items-center">
          <Bird size={52} facing={1} fever={false} squash={0.85} />
          <div className="mt-1 whitespace-nowrap text-[15px] font-black leading-tight">鳥がふむ</div>
        </div>
        <div className="pt-3 text-[24px] font-black" style={{ color: SHADOW }}>→</div>
        <div className="flex w-[104px] flex-col items-center">
          <div className="flex h-[52px] items-center whitespace-nowrap text-[30px] font-black tabular-nums">60<span className="text-[16px]">びょう</span></div>
          <div className="mt-1 whitespace-nowrap text-[14px] font-black leading-tight">たくさんふもう</div>
        </div>
      </div>

      <button
        type="button"
        onClick={onStart}
        className="title-start mt-4 rounded-full px-12 py-3.5 text-[28px] font-black active:translate-y-1"
        style={{ background: CORAL, color: PAPER, border: `4px solid ${INK}`, boxShadow: `0 6px 0 ${INK}` }}
      >
        スタート
      </button>
      {best > 0 && (
        <div className="mt-3 text-center text-[16px] font-black" style={{ color: SHADOW }}>
          ベスト <span className="tabular-nums" style={{ color: INK }}>{best}</span> 点（ランク{rankOf(best)}）
          {bestCombo >= 5 && <div className="mt-0.5 text-[15px]">称号「<span style={{ color: CORAL }}>{titleOf(bestCombo).name}</span>」</div>}
        </div>
      )}

      <div className="pointer-events-none absolute bottom-16 left-5 opacity-90" aria-hidden="true">
        <ShadowFigure kind="neko" size={62} lookX={1} />
      </div>
      <div className="pointer-events-none absolute bottom-24 right-6 opacity-90" aria-hidden="true">
        <ShadowFigure kind="gold" size={54} lookX={-1} />
      </div>

      <button
        type="button"
        onClick={onTest}
        aria-expanded={showTest}
        className="mt-auto mb-3 rounded-full px-4 py-1.5 text-[13px]"
        style={{ border: `3px solid ${INK}`, background: PAPER, color: SHADOW }}
      >
        じこテスト {showTest ? "を閉じる" : ""}
      </button>
      {showTest && (
        <div className="anim-pop absolute inset-x-4 bottom-14 z-20 max-h-[70%] overflow-y-auto rounded-[20px] p-4" style={{ background: PAPER, border: `4px solid ${INK}` }} role="status">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="text-[17px] font-black">じこテスト結果</div>
            <button
              type="button"
              onClick={onTest}
              aria-label="じこテスト結果を閉じる"
              className="rounded-full px-3 py-1 text-[14px]"
              style={{ border: `3px solid ${INK}`, background: PAPER, color: INK }}
            >
              閉じる
            </button>
          </div>
          <ul className="space-y-1.5">
            {tests.map((t) => (
              <li key={t.name} className="flex items-center gap-2 text-[14px] font-bold">
                <span
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[14px] font-black"
                  style={{ background: t.ok ? BLUE : CORAL, color: PAPER }}
                >
                  {t.ok ? "○" : "×"}
                </span>
                {t.name}
              </li>
            ))}
          </ul>
          <div className="mt-2 text-[14px] font-black" style={{ color: tests.every((t) => t.ok) ? BLUE : CORAL }}>
            {tests.every((t) => t.ok) ? "全部OK。遊べます！" : "直すところがあります"}
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- 結果 ---------- */
function ResultScene({
  result,
  best,
  onRetry,
  onTitle,
  saveFailed,
  savePending,
  onSaveRetry,
}: {
  result: { score: number; stomps: number; maxCombo: number; rank: Rank; isNewBest: boolean; oniStomps: number; endedByOni: boolean };
  best: number;
  onRetry: () => void;
  onTitle: () => void;
  saveFailed: boolean;
  savePending: boolean;
  onSaveRetry: () => void;
}) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const start = performance.now();
    let raf = 0;
    const step = () => {
      const t = Math.min(1, Math.max(0, (performance.now() - start) / 900));
      setShown(Math.round(result.score * (1 - (1 - t) * (1 - t))));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [result.score]);

  const rankColor = result.rank === "S" ? CORAL : result.rank === "A" ? BLUE : SHADOW;
  return (
    <div className="scene-scroll absolute inset-0 flex flex-col items-center px-5 pt-5">
      <div className="text-[22px] font-black" style={{ color: result.endedByOni ? CORAL : SHADOW }}>
        {result.endedByOni ? "鬼にふみ返された！" : "おしまい！"}
      </div>

      <div className="result-bird pointer-events-none relative mt-1">
        <div className="anim-float">
          <Bird size={104} facing={1} fever={result.rank === "S"} squash={1} />
        </div>
        {/* ランクの判子 */}
        <div
          className="anim-stamp absolute flex items-center justify-center rounded-full"
          style={{
            right: -82, top: -8, width: 92, height: 92,
            border: `6px solid ${rankColor}`, color: rankColor,
            background: "rgba(255,246,227,0.75)",
          }}
          aria-label={`ランク${result.rank}`}
        >
          <span className="text-[56px] font-black leading-none">{result.rank}</span>
        </div>
        <div className="absolute" style={{ left: -58, bottom: -6 }}>
          <ShadowFigure kind="maru" size={54} lookX={-1} />
        </div>
      </div>

      <div className="mt-2 text-[19px] font-black">{RANK_WORD[result.rank]}</div>
      <div className="anim-pop mt-1 text-center text-[17px] font-black">
        称号「<span style={{ color: CORAL }}>{titleOf(result.maxCombo).name}</span>」
        {result.oniStomps > 0 && <span style={{ color: SHADOW }}>（鬼ふみ{result.oniStomps}回）</span>}
        {titleOf(result.maxCombo).nextAt !== null && (
          <div className="mt-0.5 text-[13px]" style={{ color: SHADOW }}>
            あと{titleOf(result.maxCombo).nextAt! - result.maxCombo}連続で次の称号
          </div>
        )}
      </div>
      <div className="result-score mt-1 text-[64px] font-black leading-none tabular-nums">
        {shown}
        <span className="text-[24px]"> 点</span>
      </div>
      {result.isNewBest && result.score > 0 && (
        <div className="anim-pop mt-2 rounded-full px-4 py-1 text-[17px] font-black" style={{ background: SUN, border: `3px solid ${INK}` }}>
          ベスト更新！
        </div>
      )}

      <div className="result-tight mt-4 flex gap-6 text-center">
        <div>
          <div className="text-[30px] font-black leading-none tabular-nums">{result.stomps}</div>
          <div className="mt-1 text-[14px] font-black" style={{ color: SHADOW }}>ふんだ影</div>
        </div>
        <div>
          <div className="text-[30px] font-black leading-none tabular-nums">{result.maxCombo}</div>
          <div className="mt-1 text-[14px] font-black" style={{ color: SHADOW }}>れんぞく最大</div>
        </div>
        <div>
          <div className="text-[30px] font-black leading-none tabular-nums">{Math.max(best, result.score)}</div>
          <div className="mt-1 text-[14px] font-black" style={{ color: SHADOW }}>ベスト</div>
        </div>
      </div>

      {/* ランクの目安 */}
      <div className="result-tight mt-4 flex items-center gap-1.5 text-[13px] font-black" aria-label="ランクの目安。Sは1100点、Aは850点、Bは600点、Cは350点">
        {(["D", "C", "B", "A", "S"] as Rank[]).map((r) => (
          <span
            key={r}
            className="flex h-8 w-8 items-center justify-center rounded-full"
            style={
              r === result.rank
                ? { background: rankColor, color: PAPER, border: `3px solid ${INK}` }
                : { background: PAPER, color: SHADOW, border: `3px solid ${SHADOW}` }
            }
          >
            {r}
          </span>
        ))}
        <span className="ml-1" style={{ color: SHADOW }}>Sは1100点から</span>
      </div>

      <div className="pointer-events-none absolute bottom-36 left-5" aria-hidden="true">
        <ShadowFigure kind="usagi" size={58} lookX={1} />
      </div>
      <div className="pointer-events-none absolute bottom-44 right-6" aria-hidden="true">
        <ShadowFigure kind="neko" size={52} lookX={-1} />
      </div>

      {saveFailed && (
        <div className="anim-pop mt-3 flex items-center gap-2 rounded-full px-4 py-1.5" style={{ background: PAPER, border: `3px solid ${CORAL}` }} role="alert">
          <span className="text-[14px] font-black" style={{ color: CORAL }}>スコアを保存できませんでした</span>
          <button
            type="button"
            onClick={onSaveRetry}
            disabled={savePending}
            className="rounded-full px-4 py-1 text-[15px] font-black disabled:opacity-50"
            style={{ background: CORAL, color: PAPER, border: `3px solid ${INK}` }}
          >
            {savePending ? "保存中…" : "再試行"}
          </button>
        </div>
      )}

      <div className="result-actions mt-auto mb-5 flex flex-col items-center gap-3">
        <button
          type="button"
          onClick={onRetry}
          className="rounded-full px-10 py-3.5 text-[26px] font-black active:translate-y-1"
          style={{ background: CORAL, color: PAPER, border: `4px solid ${INK}`, boxShadow: `0 6px 0 ${INK}` }}
        >
          もういっかい
        </button>
        <button
          type="button"
          onClick={onTitle}
          className="rounded-full px-6 py-2 text-[17px]"
          style={{ background: PAPER, color: INK, border: `3px solid ${INK}` }}
        >
          タイトルにもどる
        </button>
      </div>
    </div>
  );
}
