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
function Bird({ size, facing, fever, squash }: { size: number; facing: 1 | -1; fever: boolean; squash: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" aria-hidden="true" style={{ transform: `scaleX(${facing}) scaleY(${squash})`, transformOrigin: "50% 92%", display: "block" }}>
      {/* しっぽ */}
      <path d="M22 74 L4 62 L14 82 L2 84 L20 94 Z" fill={BLUE} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      {/* 足 */}
      <path d="M48 104 L46 114 M40 114 L52 114 M72 104 L74 114 M66 114 L80 114" stroke={CORAL} strokeWidth="5" strokeLinecap="round" fill="none" />
      {/* 体 */}
      <ellipse cx="60" cy="66" rx="42" ry="40" fill={BLUE} stroke={INK} strokeWidth="4" />
      {/* おなか */}
      <ellipse cx="72" cy="80" rx="24" ry="22" fill={PAPER} />
      {/* 羽 */}
      <path d="M34 58 Q14 74 30 94 Q48 92 50 70 Q46 56 34 58 Z" fill={BLUE} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      {/* 頭の羽 */}
      <path d="M56 28 Q50 10 38 8 Q48 22 46 30 M64 26 Q64 8 54 4 Q62 18 58 28" fill="none" stroke={INK} strokeWidth="4" strokeLinecap="round" />
      {/* フィーバーの鉢巻き */}
      {fever && (
        <g>
          <path d="M24 44 Q60 26 96 44 L94 56 Q60 40 26 56 Z" fill={CORAL} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
          <circle cx="60" cy="42" r="7" fill={PAPER} stroke={INK} strokeWidth="3" />
          <path d="M26 50 L8 62 L18 68 L28 60 Z" fill={CORAL} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
        </g>
      )}
      {/* 目・ほっぺ・くちばし */}
      <circle cx="76" cy="56" r="6" fill={INK} />
      <circle cx="78.5" cy="53.5" r="2.2" fill={PAPER} />
      <circle cx="64" cy="70" r="7" fill={CORAL} opacity="0.75" />
      <path d="M92 60 L112 67 L92 76 Q88 67 92 60 Z" fill={SUN} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
    </svg>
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
