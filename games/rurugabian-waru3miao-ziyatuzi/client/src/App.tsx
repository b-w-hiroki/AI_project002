import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import {
BookOpen,
Check,
Crown,
Eye,
Flame,
Home,
Palette,
Pause,
Play,
RefreshCw,
RotateCcw,
Timer,
Trophy,
Volume2,
VolumeX,
X,
} from "lucide-react";
import { api } from "./api";

/* ------------------------------------------------------------------ */
/* Game constants                                                      */
/* ------------------------------------------------------------------ */

type ColorId = "red" | "blue" | "green" | "yellow";
type Rule = "meaning" | "ink";
type Phase = "start" | "playing" | "result";
type Mode = "question" | "feedback" | "switch" | "quirk" | "done";

/** 鳥のクセ：1プレイごとに1つ。発言履歴ドットから読める傾向。 */
type QuirkKind = "fav" | "lieColor" | "alternate" | "streak";
interface Quirk { kind: QuirkKind; target: ColorId | null; }
interface HistoryEntry { id: number; says: ColorId; lie: boolean; }

interface ColorDef {
  id: ColorId;
  kanji: string;
  hex: string;
  textOn: string;
  shape: string;
}

const COLOR_ORDER: ColorId[] = ["red", "blue", "green", "yellow"];
const COLORS: Record<ColorId, ColorDef> = {
  red: { id: "red", kanji: "赤", hex: "#e63946", textOn: "#ffffff", shape: "●" },
  blue: { id: "blue", kanji: "青", hex: "#2563eb", textOn: "#ffffff", shape: "■" },
  green: { id: "green", kanji: "緑", hex: "#12a150", textOn: "#ffffff", shape: "▲" },
  yellow: { id: "yellow", kanji: "黄", hex: "#f5b301", textOn: "#4a3200", shape: "★" },
};

const GAME_MS = 60_000;
const QUESTION_MS = 3_000;
const AFTER_SWITCH_MS = 3_500;
const FEVER_MS = 5_000;
const FEVER_COMBO = 8;

interface Question {
  index: number;
  word: ColorId;
  ink: ColorId;
  rule: Rule;
  limitMs: number;
  /** あおまるが吹き出しで言う色。正解とは限らない（嘘をつく）。 */
  birdSays: ColorId;
  birdLie: boolean;
  /** 大声問題：嘘を大きく叫ぶ。制限2秒、正解で得点2倍。 */
  shout: boolean;
}

interface Feedback {
  id: number;
  kind: "correct" | "wrong" | "timeout";
  points: number;
  correctId: ColorId;
  chosenId: ColorId | null;
  feverStarted: boolean;
  /** 鳥の言う色をそのまま押して間違えた（騙された）。 */
  followedBird: boolean;
  /** 鳥の嘘を見破って正解した。 */
  sawThrough: boolean;
  sawStreak: number;
  bonus: number;
}

interface Particle {
  id: number;
  dx: number;
  dy: number;
  size: number;
  color: string;
  round: boolean;
}

interface GameState {
  score: number;
  combo: number;
  maxCombo: number;
  correct: number;
  total: number;
  reactionSumMs: number;
  meaningMisses: number;
  inkMisses: number;
  meaningTotal: number;
  inkTotal: number;
  fooled: number;
  sawThrough: number;
  sawStreak: number;
  maxSawStreak: number;
  quirk: Quirk;
  firstQuirk: Quirk;
  quirkChanged: boolean;
  history: HistoryEntry[];
  historyDividerAfterId: number | null;
  rule: Rule;
  blockIndex: number;
  blockLength: number;
  questionsInBlock: number;
  question: Question;
  questionStartedAt: number;
  questionEndsAt: number;
  cappedByGameEnd: boolean;
  gameEndsAt: number;
  feverEndsAt: number;
  mode: Mode;
  feedback: Feedback | null;
  particles: Particle[];
}

interface FinalResult {
  score: number;
  correct: number;
  total: number;
  avgReactionMs: number;
  maxCombo: number;
  meaningMisses: number;
  inkMisses: number;
  meaningTotal: number;
  inkTotal: number;
  fooled: number;
  sawThrough: number;
  maxSawStreak: number;
  quirkFirst: string;
  quirkSecond: string | null;
  isNewBest: boolean | null;
  previousBest: number | null;
  bestScore: number | null;
}

function correctOf(q: Question): ColorId {
  return q.rule === "meaning" ? q.word : q.ink;
}

function comboMultiplier(combo: number): number {
  return 1 + Math.min(Math.max(combo - 1, 0), 10) * 0.1;
}

/** First four blocks switch every 5 questions; later blocks are 3–5. */
function blockLengthFor(blockIndex: number): number {
  if (blockIndex < 4) return 5;
  return 3 + Math.floor(Math.random() * 3);
}

function pickQuirk(exclude?: Quirk): Quirk {
  const kinds: QuirkKind[] = ["fav", "lieColor", "alternate", "streak"];
  for (let i = 0; i < 20; i++) {
    const kind = kinds[Math.floor(Math.random() * kinds.length)] ?? "alternate";
    const target =
      kind === "fav" || kind === "lieColor"
        ? (COLOR_ORDER[Math.floor(Math.random() * COLOR_ORDER.length)] ?? "blue")
        : null;
    if (exclude && exclude.kind === kind && exclude.target === target) continue;
    return { kind, target };
  }
  return { kind: "alternate", target: null };
}

function quirkLabel(q: Quirk): string {
  if (q.kind === "fav" && q.target) return `${COLORS[q.target].kanji}と言ったら本当`;
  if (q.kind === "lieColor" && q.target) return `${COLORS[q.target].kanji}と言ったら嘘`;
  if (q.kind === "alternate") return "本当と嘘が交互";
  return "嘘も本当も続く";
}

function makeQuestion(
  index: number,
  rule: Rule,
  limitMs: number,
  prev: Question | null,
  quirk: Quirk,
  prevLie: boolean | null,
): Question {
  // Congruent (word = ink) questions are common early, rare late.
  const congruentChance = index <= 8 ? 0.4 : index <= 20 ? 0.2 : 0.08;
  for (let attempt = 0; attempt < 12; attempt++) {
    const word =
      COLOR_ORDER[Math.floor(Math.random() * COLOR_ORDER.length)] ?? "red";
    let ink: ColorId;
    if (Math.random() < congruentChance) {
      ink = word;
    } else {
      const others = COLOR_ORDER.filter((c) => c !== word);
      ink = others[Math.floor(Math.random() * others.length)] ?? "blue";
    }
    if (prev && prev.word === word && prev.ink === ink) continue;
    // 鳥の言う色：最初の2問は正直。あとはクセの傾向で嘘が混ざる。
    const correct = rule === "meaning" ? word : ink;
    const other = rule === "meaning" ? ink : word;
    let lieChance: number;
    if (index <= 2) lieChance = 0;
    else if (quirk.kind === "fav") lieChance = correct === quirk.target ? 0.05 : 0.55;
    else if (quirk.kind === "lieColor") lieChance = correct === quirk.target ? 0.3 : 0.65;
    else if (quirk.kind === "alternate")
      lieChance = prevLie === null ? 0.35 : prevLie ? 0.2 : 0.75;
    else lieChance = prevLie === null ? 0.35 : prevLie ? 0.75 : 0.2;
    const shout = index > 12 && Math.random() < 0.12;
    const lies = shout || Math.random() < lieChance;
    let birdSays = correct;
    if (lies) {
      if (quirk.kind === "lieColor" && quirk.target && correct !== quirk.target) {
        // 嘘は決まった色で言う → その色のドットは割れて並ぶ。
        birdSays = quirk.target;
      } else if (quirk.kind === "fav" && quirk.target && other === quirk.target) {
        // 好きな色では嘘を言わない → その色のドットは塗りつぶしで並ぶ。
        const rest = COLOR_ORDER.filter((c) => c !== correct && c !== quirk.target);
        birdSays = rest[Math.floor(Math.random() * rest.length)] ?? "blue";
      } else if (other !== correct) birdSays = other;
      else {
        const rest = COLOR_ORDER.filter(
          (c) => c !== correct && !(quirk.kind === "fav" && c === quirk.target),
        );
        birdSays = rest[Math.floor(Math.random() * rest.length)] ?? "blue";
      }
    }
    return {
      index, word, ink, rule, birdSays, birdLie: birdSays !== correct, shout,
      limitMs: shout ? Math.min(limitMs, 2000) : limitMs,
    };
  }
  return { index, word: "red", ink: "blue", rule, limitMs, birdSays: "red", birdLie: rule !== "meaning", shout: false };
}

function rankFor(score: number): { rank: string; title: string; color: string } {
  if (score >= 12000) return { rank: "S", title: "切り替え名人", color: "#ffd60a" };
  if (score >= 8500) return { rank: "A", title: "反射の達人", color: "#e63946" };
  if (score >= 5500) return { rank: "B", title: "頭の切り替え上手", color: "#2563eb" };
  if (score >= 2800) return { rank: "C", title: "ウォームアップ完了", color: "#12a150" };
  return { rank: "D", title: "鳥に騙されまくり", color: "#8a7f6d" };
}

const RANK_STEPS = [
  { rank: "S", at: 12000 }, { rank: "A", at: 8500 },
  { rank: "B", at: 5500 }, { rank: "C", at: 2800 },
];
function nextRankGap(score: number): { rank: string; gap: number } | null {
  for (const step of [...RANK_STEPS].reverse()) {
    if (score < step.at) return { rank: step.rank, gap: step.at - score };
  }
  return null;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("ja-JP", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/* ------------------------------------------------------------------ */
/* Sound: tiny chiptune beeps via WebAudio                             */
/* ------------------------------------------------------------------ */

interface ToneOpts {
  dur?: number;
  type?: OscillatorType;
  gain?: number;
  delay?: number;
  slideTo?: number;
}

class SoundBox {
  private ctx: AudioContext | null = null;
  enabled = true;

  ensure() {
    if (!this.enabled) return;
    try {
      if (!this.ctx) {
        const AC =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
      }
      if (this.ctx.state === "suspended") void this.ctx.resume();
    } catch {
      this.ctx = null;
    }
  }

  private tone(freq: number, opts: ToneOpts = {}) {
    if (!this.enabled) return;
    this.ensure();
    if (!this.ctx) return;
    const { dur = 0.09, type = "square", gain = 0.04, delay = 0, slideTo } = opts;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const amp = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    amp.gain.setValueAtTime(gain, t0);
    amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(amp).connect(this.ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  start() {
    [440, 659.25, 880].forEach((f, i) =>
      this.tone(f, { delay: i * 0.07, dur: 0.1 }),
    );
  }

  correct(combo: number) {
    const scale = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51];
    const step = Math.min(Math.max(combo - 1, 0), scale.length - 3);
    [0, 1, 2].forEach((i) => {
      const f = scale[step + i] ?? 880;
      this.tone(f, { delay: i * 0.05, dur: 0.09, gain: 0.038 });
    });
  }

  wrong() {
    this.tone(196, { dur: 0.26, type: "sawtooth", gain: 0.032, slideTo: 98 });
    this.tone(146.83, { delay: 0.09, dur: 0.2, type: "sawtooth", gain: 0.026, slideTo: 73.42 });
  }

  ruleSwitch() {
    [659.25, 880, 1318.51].forEach((f, i) =>
      this.tone(f, { delay: i * 0.08, dur: 0.12, gain: 0.045 }),
    );
    this.tone(1760, { delay: 0.26, dur: 0.16, gain: 0.04 });
  }

  quirkChange() {
    [880, 659.25, 880, 1318.51].forEach((f, i) =>
      this.tone(f, { delay: i * 0.08, dur: 0.12, gain: 0.045 }),
    );
  }

  fever() {
    [523.25, 659.25, 783.99, 1046.5, 1318.51].forEach((f, i) =>
      this.tone(f, { delay: i * 0.07, dur: 0.13, gain: 0.045 }),
    );
  }

  result(newBest: boolean) {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
      this.tone(f, { delay: i * 0.11, dur: 0.14, gain: 0.042 }),
    );
    if (newBest) {
      [1318.51, 1567.98, 2093].forEach((f, i) =>
        this.tone(f, { delay: 0.48 + i * 0.1, dur: 0.16, gain: 0.045 }),
      );
    }
  }
}

/* ------------------------------------------------------------------ */
/* Small pieces                                                        */
/* ------------------------------------------------------------------ */

/** あおまる：青い丸体・白いおなか・黄くちばし・ほっぺ・頭の羽1枚。 */
function Bird({ mood = "normal", size = 72 }: {
  mood?: "normal" | "laugh" | "happy" | "shout";
  size?: number;
}) {
  const ink = "#2b2620";
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" role="img"
      aria-label="あおまる" className={mood === "laugh" ? "bird-laugh" : "bird-bob"}>
      <path d="M50 14 Q56 2 66 4 Q58 10 56 18 Z" fill="#2a729f" stroke={ink} strokeWidth="3" strokeLinejoin="round" />
      <circle cx="50" cy="54" r="38" fill="#3d9bd6" stroke={ink} strokeWidth="3.5" />
      <ellipse cx="50" cy="70" rx="21" ry="17" fill="#fffaf0" />
      <circle cx="27" cy="60" r="6" fill="#f4a7b9" opacity="0.85" />
      <circle cx="73" cy="60" r="6" fill="#f4a7b9" opacity="0.85" />
      {mood === "laugh" ? (
        <>
          <path d="M30 46 Q36 40 42 46" fill="none" stroke={ink} strokeWidth="3.5" strokeLinecap="round" />
          <path d="M58 46 Q64 40 70 46" fill="none" stroke={ink} strokeWidth="3.5" strokeLinecap="round" />
        </>
      ) : mood === "happy" ? (
        <>
          <circle cx="36" cy="44" r="4" fill={ink} />
          <circle cx="64" cy="44" r="4" fill={ink} />
          <path d="M28 34 L44 38 M72 34 L56 38" stroke={ink} strokeWidth="3.5" strokeLinecap="round" />
        </>
      ) : (
        <>
          <circle cx="36" cy="45" r="4.2" fill={ink} />
          <circle cx="64" cy="45" r="4.2" fill={ink} />
        </>
      )}
      {mood === "shout" || mood === "laugh" ? (
        <path d="M40 54 L60 54 L50 68 Z" fill="#f5b301" stroke={ink} strokeWidth="3" strokeLinejoin="round" />
      ) : (
        <path d="M41 53 L59 53 L50 63 Z" fill="#f5b301" stroke={ink} strokeWidth="3" strokeLinejoin="round" />
      )}
    </svg>
  );
}

/** 発言履歴ドット：本当は塗りつぶし、嘘は割れた輪。 */
function HistoryDot({ says, lie, size = 24 }: { says: ColorId; lie: boolean; size?: number }) {
  const c = COLORS[says];
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" role="img"
      aria-label={`${c.kanji}と言って${lie ? "嘘" : "本当"}`}>
      {lie ? (
        <>
          <circle cx="12" cy="12" r="9" fill="#fffaf0" stroke={c.hex} strokeWidth="3.4"
            strokeDasharray="11 5.5" strokeLinecap="round" transform="rotate(35 12 12)" />
          <path d="M7 17 L11 11 L9.5 8 L14 5" fill="none" stroke={c.hex} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="10" fill={c.hex} stroke="#2b2620" strokeWidth="1.6" />
          <text x="12" y="15.5" textAnchor="middle" fontSize="9" fontWeight="800" fill={c.textOn}>{c.shape}</text>
        </>
      )}
    </svg>
  );
}

function SoundToggle({
  on,
  onToggle,
}: {
  on: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault();
      }}
      aria-label={on ? "音をオフにする" : "音をオンにする"}
      aria-pressed={on}
      className="btn-press flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--border)]"
    >
      {on ? <Volume2 size={20} /> : <VolumeX size={20} className="opacity-60" />}
    </button>
  );
}

function RuleBanner({ rule }: { rule: Rule }) {
  const meaning = rule === "meaning";
  return (
    <div
      className={`flex items-center justify-center gap-2 px-3 py-3 text-[1.42rem] font-extrabold whitespace-nowrap [@media(max-height:600px)]:py-1.5 [@media(max-height:600px)]:text-xl ${
        meaning ? "rounded-full" : "rounded-2xl"
      }`}
      style={{
        backgroundColor: meaning ? "#2563eb" : "#ffd60a",
        color: meaning ? "#ffffff" : "#2a2100",
        boxShadow: meaning
          ? "0 5px 0 #173a8a"
          : "0 5px 0 #b8860b",
        border: meaning ? "3px solid #ffffff" : "3px dashed #2a2100",
      }}
    >
      {meaning ? (
        <BookOpen size={28} strokeWidth={2.6} aria-hidden className="shrink-0" />
      ) : (
        <Palette size={28} strokeWidth={2.6} aria-hidden className="shrink-0" />
      )}
      <span>{meaning ? "文字の意味を答えろ" : "文字の色を答えろ"}</span>
      <span
        className="shrink-0 rounded-lg px-2 py-0.5 text-base"
        style={{
          backgroundColor: meaning ? "#ffffff" : "#2a2100",
          color: meaning ? "#2563eb" : "#ffd60a",
        }}
      >
        {meaning ? "意味" : "色"}
      </span>
    </div>
  );
}

function useCountUp(value: number, active: boolean): number {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (!active) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(value);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.max(0, Math.min((t - t0) / 750, 1));
      setShown(Math.max(0, Math.round(value * (1 - Math.pow(1 - p, 3)))));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, active]);
  return shown;
}

/* ------------------------------------------------------------------ */
/* App                                                                 */
/* ------------------------------------------------------------------ */

export function App() {
  const queryClient = useQueryClient();
  const stats = useQuery({
    queryKey: ["game-stats"],
    queryFn: () => api.getStats({}),
  });

  const [phase, setPhase] = useState<Phase>("start");
  const [paused, setPaused] = useState(false);
  const [now, setNow] = useState(() => performance.now());
  const [result, setResult] = useState<FinalResult | null>(null);
  const [soundOn, setSoundOn] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("rule-judge-sound") !== "off";
    } catch {
      return true;
    }
  });

  const gameRef = useRef<GameState | null>(null);
  const soundRef = useRef<SoundBox | null>(null);
  if (!soundRef.current) soundRef.current = new SoundBox();
  const timerRef = useRef<number | null>(null);
  const timerCbRef = useRef<(() => void) | null>(null);
  const timerEndsAtRef = useRef(0);
  const pendingTimerRef = useRef<{ cb: () => void; remainingMs: number } | null>(null);
  const pausedRef = useRef(false);
  const pausedAtRef = useRef(0);
  // Cross-screen double-tap guards: the second tap of a double-tap on
  // スタート/もう一回 lands where the answer buttons appear, and the
  // second tap of the final answer lands where もう一回/タイトル appear.
  // Ignore those activations for a beat after each screen change.
  const answerGuardUntilRef = useRef(0);
  const resultGuardUntilRef = useRef(0);
  const titleGuardUntilRef = useRef(0);
  const phaseRef = useRef<Phase>("start");
  const savedRunRef = useRef(0);
  const runIdRef = useRef(0);
  const feedbackSeqRef = useRef(0);
  const particleSeqRef = useRef(0);

  useEffect(() => {
    if (soundRef.current) soundRef.current.enabled = soundOn;
    try {
      window.localStorage.setItem("rule-judge-sound", soundOn ? "on" : "off");
    } catch {
      /* storage unavailable; toggle still works for this session */
    }
  }, [soundOn]);

  const saveMutation = useMutation({
    mutationFn: (r: FinalResult) =>
      api.saveResult({
        score: r.score,
        correct: r.correct,
        total: r.total,
        avgReactionMs: r.avgReactionMs,
        maxCombo: r.maxCombo,
        meaningMisses: r.meaningMisses,
        inkMisses: r.inkMisses,
        meaningTotal: r.meaningTotal,
        inkTotal: r.inkTotal,
      }),
    onSuccess: (data) => {
      setResult((prev) =>
        prev
          ? {
              ...prev,
              isNewBest: data.isNewBest,
              previousBest: data.previousBest,
              bestScore: data.bestScore,
            }
          : prev,
      );
      if (data.isNewBest && data.previousBest !== null) {
        soundRef.current?.result(true);
      }
      void queryClient.invalidateQueries({ queryKey: ["game-stats"] });
    },
    onError: () => {},
  });
  const saveRef = useRef(saveMutation.mutate);
  saveRef.current = saveMutation.mutate;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    timerCbRef.current = null;
    pendingTimerRef.current = null;
  }, []);

  // Feedback / rule-switch pauses go through here so pausing the game can
  // freeze the pending advance and resume it with its remaining time.
  const scheduleTimer = useCallback((cb: () => void, delayMs: number) => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerCbRef.current = cb;
    timerEndsAtRef.current = performance.now() + delayMs;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      timerCbRef.current = null;
      cb();
    }, delayMs);
  }, []);

  const pauseGame = useCallback(() => {
    const g = gameRef.current;
    if (!g || g.mode === "done" || pausedRef.current) return;
    const t = performance.now();
    pausedAtRef.current = t;
    pausedRef.current = true;
    if (timerRef.current !== null && timerCbRef.current) {
      pendingTimerRef.current = {
        cb: timerCbRef.current,
        remainingMs: Math.max(0, timerEndsAtRef.current - t),
      };
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
      timerCbRef.current = null;
    }
    setNow(t);
    setPaused(true);
  }, []);

  const resumeGame = useCallback(() => {
    const g = gameRef.current;
    if (!pausedRef.current) return;
    const t = performance.now();
    const delta = t - pausedAtRef.current;
    if (g && g.mode !== "done") {
      g.gameEndsAt += delta;
      g.questionStartedAt += delta;
      if (g.mode === "question") g.questionEndsAt += delta;
      if (g.feverEndsAt > pausedAtRef.current) g.feverEndsAt += delta;
    }
    pausedRef.current = false;
    setPaused(false);
    setNow(t);
    const pending = pendingTimerRef.current;
    pendingTimerRef.current = null;
    if (pending) scheduleTimer(pending.cb, pending.remainingMs);
  }, [scheduleTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  const finish = useCallback(() => {
    const g = gameRef.current;
    if (!g || g.mode === "done") return;
    g.mode = "done";
    pausedRef.current = false;
    setPaused(false);
    clearTimer();
    const final: FinalResult = {
      score: g.score,
      correct: g.correct,
      total: g.total,
      avgReactionMs: g.total > 0 ? Math.round(g.reactionSumMs / g.total) : 0,
      maxCombo: g.maxCombo,
      meaningMisses: g.meaningMisses,
      inkMisses: g.inkMisses,
      meaningTotal: g.meaningTotal,
      inkTotal: g.inkTotal,
      fooled: g.fooled,
      sawThrough: g.sawThrough,
      maxSawStreak: g.maxSawStreak,
      quirkFirst: quirkLabel(g.firstQuirk),
      quirkSecond: g.quirkChanged ? quirkLabel(g.quirk) : null,
      isNewBest: null,
      previousBest: null,
      bestScore: null,
    };
    setResult(final);
    resultGuardUntilRef.current = performance.now() + 400;
    setPhase("result");
    soundRef.current?.result(false);
    if (savedRunRef.current !== runIdRef.current) {
      savedRunRef.current = runIdRef.current;
      saveRef.current(final);
    }
  }, [clearTimer]);

  const nextQuestion = useCallback(
    (baseLimitMs: number) => {
      const g = gameRef.current;
      if (!g) return;
      const t = performance.now();
      const remaining = g.gameEndsAt - t;
      if (remaining <= 900) {
        finish();
        return;
      }
      // 時間の波：残り12秒から制限が締まり、6秒からは2秒勝負。
      const effectiveBase =
        remaining <= 6000 ? Math.min(baseLimitMs, 2000)
        : remaining <= 12000 ? Math.min(baseLimitMs, 2400)
        : baseLimitMs;
      const limitMs = Math.min(effectiveBase, remaining);
      g.question = makeQuestion(g.total + 1, g.rule, limitMs, g.question, g.quirk, g.history[g.history.length - 1]?.lie ?? null);
      g.cappedByGameEnd = limitMs < effectiveBase;
      g.questionStartedAt = t;
      g.questionEndsAt = t + g.question.limitMs;
      g.feedback = null;
      g.mode = "question";
      setNow(t);
    },
    [finish],
  );

  const advance = useCallback(() => {
    const g = gameRef.current;
    if (!g || g.mode === "done") return;
    const t = performance.now();
    if (t >= g.gameEndsAt) {
      finish();
      return;
    }
    if (!g.quirkChanged && g.gameEndsAt - t <= 20_500 && g.gameEndsAt - t > 3_000) {
      // 残り約20秒で一度だけクセが変わる。履歴は残るので、境目に線を引く。
      g.quirk = pickQuirk(g.quirk);
      g.quirkChanged = true;
      g.historyDividerAfterId = g.history[g.history.length - 1]?.id ?? null;
      g.mode = "quirk";
      g.feedback = null;
      soundRef.current?.quirkChange();
      setNow(t);
      scheduleTimer(() => nextQuestion(QUESTION_MS), 950);
      return;
    }
    if (g.questionsInBlock >= g.blockLength) {
      // Rule switch: big interstitial. The 60-second clock keeps running;
      // the first question after a switch gets a gentler 3.5s limit.
      g.rule = g.rule === "meaning" ? "ink" : "meaning";
      g.blockIndex += 1;
      g.blockLength = blockLengthFor(g.blockIndex);
      g.questionsInBlock = 0;
      g.mode = "switch";
      g.feedback = null;
      const pause = 750;
      soundRef.current?.ruleSwitch();
      setNow(t);
      scheduleTimer(() => nextQuestion(AFTER_SWITCH_MS), pause);
      return;
    }
    nextQuestion(QUESTION_MS);
  }, [finish, nextQuestion, scheduleTimer]);

  const settle = useCallback(
    (chosenId: ColorId | null) => {
      const g = gameRef.current;
      if (!g || g.mode !== "question" || pausedRef.current) return;
      const t = performance.now();
      if (t < answerGuardUntilRef.current) return;
      const q = g.question;
      const correctId = correctOf(q);
      const isCorrect = chosenId !== null && chosenId === correctId;

      g.total += 1;
      if (q.rule === "meaning") g.meaningTotal += 1;
      else g.inkTotal += 1;
      g.questionsInBlock += 1;
      g.reactionSumMs +=
        chosenId === null ? q.limitMs : Math.max(0, t - g.questionStartedAt);

      // 発言履歴は盤面に残る（直近8件）。
      g.history = [...g.history, { id: q.index, says: q.birdSays, lie: q.birdLie }].slice(-8);
      let points = 0;
      let feverStarted = false;
      let bonus = 0;
      if (isCorrect) {
        g.correct += 1;
        g.combo += 1;
        g.maxCombo = Math.max(g.maxCombo, g.combo);
        const timeBonus = Math.round(
          (Math.max(0, g.questionEndsAt - t) / q.limitMs) * 100,
        );
        const feverActive = t < g.feverEndsAt;
        const sawThrough = q.birdSays !== correctId;
        if (sawThrough) {
          g.sawThrough += 1;
          g.sawStreak += 1;
          g.maxSawStreak = Math.max(g.maxSawStreak, g.sawStreak);
          bonus = 50 * Math.min(g.sawStreak, 5);
        }
        points = Math.round(
          ((100 + timeBonus) * comboMultiplier(g.combo) + bonus) *
            (feverActive ? 2 : 1) *
            (q.shout ? 2 : 1),
        );
        g.score += points;
        if (g.combo % FEVER_COMBO === 0) {
          g.feverEndsAt = t + FEVER_MS;
          feverStarted = true;
        }
        soundRef.current?.correct(g.combo);
        if (feverStarted) {
          window.setTimeout(() => soundRef.current?.fever(), 140);
        }
        // Particles burst from the question card.
        if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          const burst: Particle[] = Array.from({ length: 16 }, () => {
            const angle = Math.random() * Math.PI * 2;
            const dist = 70 + Math.random() * 110;
            const cid =
              COLOR_ORDER[Math.floor(Math.random() * COLOR_ORDER.length)] ??
              "red";
            return {
              id: ++particleSeqRef.current,
              dx: Math.cos(angle) * dist,
              dy: Math.sin(angle) * dist - 30,
              size: 7 + Math.random() * 8,
              color: COLORS[cid].hex,
              round: Math.random() > 0.45,
            };
          });
          g.particles = [...g.particles, ...burst];
          const ids = new Set(burst.map((p) => p.id));
          window.setTimeout(() => {
            const cur = gameRef.current;
            if (cur) cur.particles = cur.particles.filter((p) => !ids.has(p.id));
          }, 650);
        }
      } else {
        if (chosenId !== null && chosenId === q.birdSays && q.birdSays !== correctId) {
          g.fooled += 1;
          g.sawStreak = 0; // 騙されると見破りボーナス段階がリセット
        }
        g.combo = 0;
        if (q.rule === "meaning") g.meaningMisses += 1;
        else g.inkMisses += 1;
        soundRef.current?.wrong();
      }

      g.feedback = {
        id: ++feedbackSeqRef.current,
        kind: chosenId === null ? "timeout" : isCorrect ? "correct" : "wrong",
        points,
        correctId,
        chosenId,
        feverStarted,
        followedBird:
          chosenId !== null && chosenId === q.birdSays && q.birdSays !== correctId,
        sawThrough: isCorrect && q.birdSays !== correctId,
        sawStreak: g.sawStreak,
        bonus,
      };
      g.mode = "feedback";
      // Feedback time is part of the 60 seconds: the clock never pauses,
      // so a run is always a true 60-second score attack.
      const pause = isCorrect ? 200 : 750;
      setNow(t);
      scheduleTimer(advance, pause);
    },
    [advance, scheduleTimer],
  );

  const settleRef = useRef(settle);
  settleRef.current = settle;

  // Frame loop: drives timer bars and the per-question deadline.
  useEffect(() => {
    if (phase !== "playing") return;
    let raf = 0;
    const loop = () => {
      if (pausedRef.current) {
        raf = requestAnimationFrame(loop);
        return;
      }
      const t = performance.now();
      setNow(t);
      const g = gameRef.current;
      if (g && g.mode === "question" && t >= g.questionEndsAt) {
        if (g.cappedByGameEnd) {
          finish();
          return;
        }
        settleRef.current(null);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [phase, finish]);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  const startGame = useCallback(() => {
    const guardNow = performance.now();
    if (
      guardNow < resultGuardUntilRef.current ||
      guardNow < titleGuardUntilRef.current
    ) {
      return;
    }
    answerGuardUntilRef.current = guardNow + 280;
    pausedRef.current = false;
    setPaused(false);
    clearTimer();
    runIdRef.current += 1;
    const t = performance.now();
    const quirk = pickQuirk();
    const first = makeQuestion(1, "meaning", QUESTION_MS, null, quirk, null);
    gameRef.current = {
      score: 0,
      combo: 0,
      maxCombo: 0,
      correct: 0,
      total: 0,
      reactionSumMs: 0,
      meaningMisses: 0,
      inkMisses: 0,
      meaningTotal: 0,
      inkTotal: 0,
      fooled: 0,
      sawThrough: 0,
      sawStreak: 0,
      maxSawStreak: 0,
      quirk,
      firstQuirk: quirk,
      quirkChanged: false,
      history: [],
      historyDividerAfterId: null,
      rule: "meaning",
      blockIndex: 0,
      blockLength: blockLengthFor(0),
      questionsInBlock: 0,
      question: first,
      questionStartedAt: t,
      questionEndsAt: t + QUESTION_MS,
      cappedByGameEnd: false,
      gameEndsAt: t + GAME_MS,
      feverEndsAt: 0,
      mode: "question",
      feedback: null,
      particles: [],
    };
    setResult(null);
    setNow(t);
    setPhase("playing");
    soundRef.current?.ensure();
    soundRef.current?.start();
  }, [clearTimer]);

  const quitToTitle = useCallback(() => {
    if (
      phaseRef.current === "result" &&
      performance.now() < resultGuardUntilRef.current
    ) {
      return;
    }
    titleGuardUntilRef.current = performance.now() + 400;
    pausedRef.current = false;
    setPaused(false);
    clearTimer();
    if (gameRef.current) gameRef.current.mode = "done";
    setPhase("start");
  }, [clearTimer]);

  // Keyboard: 1–4 answer in button order, Esc/P pauses, M toggles sound,
  // Enter starts / retries. Key repeat and modifier combos are ignored so
  // holding a key down cannot answer the next question by accident.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const targetIsButton =
        e.target instanceof HTMLElement && e.target.closest("button") !== null;
      if (phase === "playing") {
        if (e.key === "Escape" || e.key.toLowerCase() === "p") {
          if (pausedRef.current) resumeGame();
          else pauseGame();
          return;
        }
        if (pausedRef.current) {
          if (e.key === "Enter" && !targetIsButton) resumeGame();
          return;
        }
        if (e.key.toLowerCase() === "m") {
          setSoundOn((v) => !v);
          return;
        }
        const idx = ["1", "2", "3", "4"].indexOf(e.key);
        if (idx >= 0) {
          const cid = COLOR_ORDER[idx];
          if (cid) settleRef.current(cid);
        }
      } else if (e.key === "Enter" && !targetIsButton) {
        startGame();
      } else if (phase === "result" && e.key === "Escape") {
        quitToTitle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, pauseGame, resumeGame, startGame, quitToTitle]);

  // Leaving the tab (notification, app switch) must not burn the run:
  // auto-pause, and let the player resume deliberately.
  useEffect(() => {
    if (phase !== "playing") return;
    const onVisibility = () => {
      if (document.hidden) pauseGame();
    };
    // blur/pagehide cover cases visibilitychange misses (notification
    // shade, incoming call, app switcher) so the clock never runs unseen.
    const onBlur = () => pauseGame();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("pagehide", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pagehide", onBlur);
    };
  }, [phase, pauseGame]);

  const bestScore = stats.data?.bestScore ?? null;
  const history = stats.data?.history ?? [];
  const g = gameRef.current;

  return (
    <OneScreen
      maxWidth="30rem"
      className="game-surface stage-dots relative bg-[var(--bg)] text-[var(--text)]"
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
    >
      {phase === "start" && (
        <StartScreen
          bestScore={bestScore}
          playCount={stats.data?.playCount ?? 0}
          history={history}
          statsError={stats.isError}
          onRetryStats={() => void stats.refetch()}
          soundOn={soundOn}
          onToggleSound={() => setSoundOn((v) => !v)}
          onStart={startGame}
        />
      )}
      {phase === "playing" && g && (
        <PlayScreen
          g={g}
          now={now}
          soundOn={soundOn}
          onToggleSound={() => setSoundOn((v) => !v)}
          onPointerAnswer={(cid) => settleRef.current(cid)}
          onClickAnswer={(cid) => settleRef.current(cid)}
          onPause={pauseGame}
        />
      )}
      {phase === "result" && result && (
        <ResultScreen
          result={result}
          saving={saveMutation.isPending}
          saveError={saveMutation.isError}
          onRetrySave={() => {
            if (!saveMutation.isPending) saveMutation.mutate(result);
          }}
          soundOn={soundOn}
          onToggleSound={() => setSoundOn((v) => !v)}
          onRetry={startGame}
          onTitle={quitToTitle}
        />
      )}
      {phase === "playing" && paused && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="一時停止中"
          className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#f6efe0]/95 px-6"
        >
          <p className="text-4xl font-extrabold">一時停止中</p>
          <p className="mb-2 text-base font-bold text-[var(--dim)]">
            時間は止まっています
          </p>
          <button
            type="button"
            onClick={resumeGame}
            autoFocus
            className="btn-press flex h-16 w-full max-w-xs items-center justify-center gap-2 rounded-3xl bg-[#2a729f] text-2xl font-extrabold text-white shadow-[0_7px_0_#1c4e6e]"
          >
            <Play size={26} fill="currentColor" aria-hidden />
            つづける
          </button>
          <button
            type="button"
            onClick={startGame}
            className="btn-press flex h-14 w-full max-w-xs items-center justify-center gap-2 rounded-3xl bg-[var(--surface)] text-lg font-extrabold ring-1 ring-[var(--border)]"
          >
            <RotateCcw size={22} aria-hidden />
            最初からやり直す
          </button>
          <button
            type="button"
            onClick={quitToTitle}
            className="btn-press flex h-14 w-full max-w-xs items-center justify-center gap-2 rounded-3xl bg-[var(--surface)] text-lg font-extrabold ring-1 ring-[var(--border)]"
          >
            <Home size={22} aria-hidden />
            タイトルに戻る
          </button>
          <div className="mt-1 flex items-center gap-2 text-base font-bold text-[var(--dim)]">
            音
            <SoundToggle on={soundOn} onToggle={() => setSoundOn((v) => !v)} />
          </div>
        </div>
      )}
    </OneScreen>
  );
}

/* ------------------------------------------------------------------ */
/* Start screen                                                        */
/* ------------------------------------------------------------------ */

function StartScreen({
  bestScore,
  playCount,
  history,
  statsError,
  onRetryStats,
  soundOn,
  onToggleSound,
  onStart,
}: {
  bestScore: number | null;
  playCount: number;
  history: { id: number; score: number; correct: number; total: number; playedAt: string }[];
  statsError: boolean;
  onRetryStats: () => void;
  soundOn: boolean;
  onToggleSound: () => void;
  onStart: () => void;
}) {
  return (
    <>
      <div className="relative z-10 flex shrink-0 items-center justify-between px-4 pt-3">
        <div className="flex items-center gap-2 rounded-full bg-[var(--surface)] py-2 pr-4 pl-3 ring-1 ring-[var(--border)]">
          <Trophy size={18} className="text-[#c98a00]" aria-hidden />
          <span className="text-sm font-bold text-[var(--dim)]">ベスト</span>
          <span className="text-lg font-extrabold tabular-nums">
            {bestScore !== null ? bestScore.toLocaleString() : "—"}
          </span>
          {playCount > 0 && (
            <span className="text-[0.8125rem] font-bold text-[var(--dim)]">
              {playCount}回プレイ
            </span>
          )}
        </div>
        <SoundToggle on={soundOn} onToggle={onToggleSound} />
      </div>

      <OneScreen.Fill scroll className="relative z-10 px-4">
        <div className="rise-in pt-2 pb-4">
          <p className="text-center text-sm font-extrabold tracking-wide text-[var(--dim)]">
            あおまる商店街・看板屋
          </p>
          <h1 className="mt-1 text-center text-[2.1rem] leading-[1.2] font-extrabold sm:text-[2.5rem]">
            ルールが変わる<br /><span className="text-[#2a729f]">3秒</span>ジャッジ
          </h1>
          {/* フック：鳥が色を言う。でも嘘。 */}
          <div className="mt-3 flex items-end justify-center gap-2">
            <Bird mood="shout" size={104} />
            <div className="relative mb-6 rounded-2xl bg-white px-4 py-2 shadow-[0_4px_0_rgba(43,38,32,0.25)] ring-2 ring-[#2b2620]">
              <span className="text-3xl font-extrabold" style={{ color: COLORS.blue.hex }}>
                赤！
              </span>
              <span aria-hidden className="absolute bottom-3 -left-[9px] h-4 w-4 rotate-45 bg-white ring-2 ring-[#2b2620] [clip-path:polygon(0_0,0_100%,100%_100%)]" />
            </div>
            <span aria-hidden className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-white text-5xl font-extrabold shadow-[0_5px_0_rgba(43,38,32,0.3)] ring-1 ring-[var(--border)]" style={{ color: COLORS.blue.hex }}>
              赤
            </span>
          </div>
          <p className="text-center text-[1.7rem] leading-tight font-extrabold">
            鳥のクセを読め。
            <br />
            嘘は<span className="text-[#e63946]">盤面に残る</span>。
          </p>
          <p className="mt-2 text-center text-base font-bold text-[var(--dim)]">
            意味か、色か。3秒で押す。60秒。
          </p>
          <div className="mt-3 flex items-center justify-center gap-4 text-sm font-extrabold text-[var(--dim)]">
            <span className="flex items-center gap-1.5">
              <HistoryDot says="blue" lie={false} /> 本当
            </span>
            <span className="flex items-center gap-1.5">
              <HistoryDot says="red" lie /> 嘘
            </span>
            <span>直近8件が残る</span>
          </div>
          <ul className="mx-auto mt-4 max-w-sm space-y-1.5 text-[0.9375rem] font-bold text-[var(--dim)]">
            <li className="flex items-center gap-2">
              <RefreshCw size={16} className="shrink-0 text-[#2a729f]" aria-hidden />
              ルールは途中で切り替わる。後半はいつ変わるか分からない
            </li>
            <li className="flex items-center gap-2">
              <Eye size={16} className="shrink-0 text-[#e63946]" aria-hidden />
              クセは毎回変わる。見破るほどボーナス上昇、騙されるとリセット
            </li>
            <li className="flex items-center gap-2">
              <Flame size={16} className="shrink-0 text-[#e63946]" aria-hidden />
              残り20秒でクセが変わる。大声2倍・8コンボでフィーバー
            </li>
          </ul>

          {statsError && (
            <p className="mt-4 flex items-center justify-center gap-2 text-sm font-bold text-[#ff8fa3]">
              記録を読み込めませんでした。ゲームはそのまま遊べます。
              <button
                type="button"
                onClick={onRetryStats}
                className="btn-press rounded-full bg-[var(--surface)] px-3 py-1.5 font-extrabold text-[var(--text)] ring-1 ring-[var(--border)]"
              >
                再読み込み
              </button>
            </p>
          )}

          {history.length > 0 && (
            <div className="mx-auto mt-4 max-w-sm sm:mt-5">
              <h2 className="mb-2 flex items-center gap-1.5 text-base font-extrabold text-[var(--dim)]">
                <Eye size={15} aria-hidden /> 最近の記録
              </h2>
              <ul className="divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4 ring-1 ring-[var(--border)]">
                {history.slice(0, 5).map((h) => (
                  <li
                    key={h.id}
                    className="flex items-center justify-between gap-2 py-2 text-[0.9375rem] font-bold sm:py-2.5"
                  >
                    <span className="text-[var(--dim)]">{formatDate(h.playedAt)}</span>
                    <span className="tabular-nums">
                      {h.score.toLocaleString()} 点
                    </span>
                    <span className="text-[var(--dim)] tabular-nums">
                      正解率 {h.total > 0 ? Math.round((h.correct / h.total) * 100) : 0}%
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </OneScreen.Fill>

      <div className="relative z-10 shrink-0 px-4 pt-2 pb-4">
        <button
          type="button"
          onClick={onStart}
          className="btn-press flex h-16 w-full items-center justify-center gap-2 rounded-3xl bg-[#2a729f] text-[1.65rem] font-extrabold text-white shadow-[0_7px_0_#1c4e6e] sm:h-[4.25rem] sm:text-3xl"
        >
          <Play size={30} fill="currentColor" aria-hidden />
          スタート
        </button>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Play screen                                                         */
/* ------------------------------------------------------------------ */

function PlayScreen({
  g,
  now,
  soundOn,
  onToggleSound,
  onPointerAnswer,
  onClickAnswer,
  onPause,
}: {
  g: GameState;
  now: number;
  soundOn: boolean;
  onToggleSound: () => void;
  onPointerAnswer: (cid: ColorId) => void;
  onClickAnswer: (cid: ColorId) => void;
  onPause: () => void;
}) {
  const q = g.question;
  const gameRemaining = Math.max(0, g.gameEndsAt - now);
  const questionRemaining =
    g.mode === "question" ? Math.max(0, g.questionEndsAt - now) : 0;
  const questionFrac =
    g.mode === "question" ? questionRemaining / q.limitMs : 0;
  const feverActive = now < g.feverEndsAt;
  const feverFrac = feverActive
    ? Math.min(1, (g.feverEndsAt - now) / FEVER_MS)
    : 0;
  const fb = g.feedback;
  const heat = Math.min(g.combo, 12);
  const untilSwitch = g.blockLength - g.questionsInBlock;

  // Correct-answer announcement (points / fever) is display-only: it rides
  // the top edge of the question card and outlives the 200ms feedback pause
  // so it stays readable, without covering the question glyph or changing
  // any game timing.
  const [announce, setAnnounce] = useState<{
    id: number;
    points: number;
    fever: boolean;
    sawThrough: boolean;
    sawStreak: number;
  } | null>(null);
  const announceTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (fb?.kind !== "correct") return;
    setAnnounce({ id: fb.id, points: fb.points, fever: fb.feverStarted, sawThrough: fb.sawThrough, sawStreak: fb.sawStreak });
    if (announceTimerRef.current !== null) {
      window.clearTimeout(announceTimerRef.current);
    }
    announceTimerRef.current = window.setTimeout(
      () => setAnnounce(null),
      fb.feverStarted ? 1400 : 650,
    );
  }, [fb]);
  useEffect(
    () => () => {
      if (announceTimerRef.current !== null) {
        window.clearTimeout(announceTimerRef.current);
      }
    },
    [],
  );

  return (
    <>
      {/* HUD */}
      <div className="relative z-10 px-4 pt-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-28">
            <div className="text-[0.8125rem] font-extrabold tracking-wide text-[var(--dim)]">
              スコア
            </div>
            <div
              key={g.score}
              className="combo-thump inline-block text-3xl leading-none font-extrabold tabular-nums [@media(max-height:600px)]:text-2xl"
            >
              {g.score.toLocaleString()}
            </div>
          </div>
          <div
            className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 ring-1 ${
              gameRemaining <= 10_000
                ? "bg-[#e63946] text-white ring-[#e63946]"
                : "bg-[var(--surface)] ring-[var(--border)]"
            }`}
          >
            <Timer size={18} aria-hidden />
            <span className="text-xl font-extrabold tabular-nums">
              {Math.ceil(gameRemaining / 1000)}
            </span>
            <span className="text-[0.8125rem] font-extrabold">秒</span>
          </div>
          <div className="flex items-center gap-2">
            <SoundToggle on={soundOn} onToggle={onToggleSound} />
            <button
              type="button"
              onClick={onPause}
              aria-label="一時停止する"
              className="btn-press flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--border)]"
            >
              <Pause size={20} />
            </button>
          </div>
        </div>
        {/* Overall 60s bar */}
        <div
          aria-hidden
          className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface)]"
        >
          <div
            className="h-full rounded-full"
            style={{
              width: `${(gameRemaining / GAME_MS) * 100}%`,
              backgroundColor: gameRemaining <= 10_000 ? "#e63946" : "#12a150",
            }}
          />
        </div>
      </div>

      {/* Rule banner */}
      <div className="relative z-10 px-4 pt-3">
        <div key={`${g.rule}-${g.blockIndex}`} className="banner-flip">
          <RuleBanner rule={g.rule} />
        </div>
        <div className="mt-2.5 flex min-h-9 items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              key={g.combo}
              className={`combo-thump inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-base font-extrabold whitespace-nowrap ${
                g.combo >= 3
                  ? "bg-[#e63946] text-white"
                  : "bg-[var(--surface)] text-[var(--dim)] ring-1 ring-[var(--border)]"
              }`}
            >
              <Flame size={17} aria-hidden />
              {g.combo} コンボ
              {g.combo >= 2 && (
                <span className="text-sm">
                  ×{comboMultiplier(g.combo).toFixed(1)}
                </span>
              )}
            </span>
            {feverActive && (
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#ffd60a] px-3 py-1 text-base font-extrabold whitespace-nowrap text-[#2a2100]">
                フィーバー ×2
                <span aria-hidden className="h-2 w-10 overflow-hidden rounded-full bg-[#2a2100]/25">
                  <span
                    className="block h-full bg-[#e63946]"
                    style={{ width: `${feverFrac * 100}%` }}
                  />
                </span>
              </span>
            )}
          </div>
          <div className="text-right text-sm font-extrabold whitespace-nowrap text-[var(--dim)]">
            {gameRemaining <= 12000 && g.mode !== "switch" && (
              <span className="mr-2 text-[#e63946]">ラスト！制限が締まる</span>
            )}
            {g.mode === "quirk" ? (
            <div
              role="alert"
              className="switch-slam pointer-events-none absolute top-0 left-1/2 z-10 -translate-x-1/2 -translate-y-1/2"
            >
              <span className="flex items-center gap-2 rounded-full bg-[#e63946] px-5 py-2 text-2xl font-extrabold whitespace-nowrap text-white shadow-[0_5px_0_rgba(0,0,0,0.4)] ring-4 ring-white">
                <Eye size={26} strokeWidth={2.8} aria-hidden />
                クセが変わった！
              </span>
            </div>
          ) : g.mode === "switch" ? (
              <span className="hidden text-[var(--text)] min-[430px]:inline">
                {g.rule === "meaning"
                  ? "色に惑わされず読み方で！"
                  : "意味は無視、インクの色で！"}
              </span>
            ) : (
              <>
                Q{q.index}
                <span className="ml-2 hidden font-bold min-[430px]:inline">
                  {g.blockIndex < 4
                    ? `あと${untilSwitch}問で切り替え`
                    : "いつ変わるか分からない！"}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* 発言履歴：嘘は盤面に残る（直近8件） */}
      <div className="relative z-10 flex items-center justify-between gap-2 px-4 pt-1">
        <span className="shrink-0 text-[0.8125rem] font-extrabold text-[var(--dim)]">
          鳥の発言
        </span>
        <div
          className="flex items-center gap-1"
          role="img"
          aria-label={
            g.history.length === 0
              ? "発言履歴はまだありません"
              : `直近の発言履歴：${g.history.map((h) => `${COLORS[h.says].kanji}は${h.lie ? "嘘" : "本当"}`).join("、")}`
          }
        >
          {Array.from({ length: Math.max(0, 8 - g.history.length) }, (_, i) => (
            <span key={`empty-${i}`} aria-hidden className="h-[22px] w-[22px] rounded-full ring-2 ring-[var(--border)]" />
          ))}
          {g.history.map((h) => (
            <span key={h.id} className="flex items-center gap-1">
              <span className={h.id === g.history[g.history.length - 1]?.id ? "pop-in block" : "block"}>
                <HistoryDot says={h.says} lie={h.lie} size={22} />
              </span>
              {g.historyDividerAfterId === h.id && (
                <span aria-hidden className="h-7 w-0.5 rounded bg-[#e63946]" />
              )}
            </span>
          ))}
        </div>
        <span
          className={`shrink-0 rounded-full px-2.5 py-1 text-[0.8125rem] font-extrabold whitespace-nowrap ${
            g.sawStreak >= 1
              ? "bg-[#12a150] text-white"
              : "bg-[var(--surface)] text-[var(--dim)] ring-1 ring-[var(--border)]"
          }`}
        >
          見破り×{g.sawStreak}
          {g.sawStreak >= 1 && (
            <span className="hidden min-[430px]:inline">
              {" "}次+{50 * Math.min(g.sawStreak + 1, 5)}
            </span>
          )}
        </span>
      </div>

      {/* Question card */}
      <OneScreen.Fill className="relative z-10 flex items-center px-4 pt-4 pb-4">
        <div
          key={fb && fb.kind !== "correct" ? `shake-${fb.id}` : "card"}
          className={`relative mx-auto flex aspect-[4/3] max-h-full w-full max-w-sm items-center justify-center rounded-[2rem] bg-white ${
            fb && fb.kind !== "correct" ? "shake-x" : ""
          } ${feverActive ? "fever-frame" : ""}`}
          style={{
            boxShadow: feverActive
              ? undefined
              : `0 8px 0 rgba(0,0,0,0.35), 0 0 ${heat * 3.5}px rgba(255,159,26,${heat * 0.045})`,
          }}
        >
          <span
            key={`q-${q.index}`}
            className="pop-in text-[clamp(5.5rem,20vh,9.5rem)] leading-none font-extrabold"
            style={{ color: COLORS[q.ink].hex }}
            aria-label={`問題：${COLORS[q.word].kanji}という文字が${COLORS[q.ink].kanji}色`}
            role="img"
          >
            {COLORS[q.word].kanji}
          </span>

          {/* あおまるの吹き出し：言う色は正解とは限らない */}
          <div aria-hidden className="pointer-events-none absolute bottom-2 left-2 z-10 flex items-end">
            <Bird
              size={q.shout ? 76 : 62}
              mood={
                fb?.followedBird ? "laugh"
                : fb?.sawThrough ? "happy"
                : q.shout ? "shout" : "normal"
              }
            />
            <span
              key={`bird-${q.index}`}
              className={`pop-in mb-8 -ml-2 rounded-xl bg-white font-extrabold whitespace-nowrap shadow-[0_3px_0_rgba(43,38,32,0.3)] ${
                q.shout ? "px-3 py-1 text-3xl ring-[3px] ring-[#e63946]" : "px-2.5 py-0.5 text-2xl ring-2 ring-[#2b2620]"
              }`}
              style={{ color: COLORS[q.birdSays].hex }}
            >
              {COLORS[q.birdSays].kanji}{q.shout ? "ーー！" : "！"}
            </span>
          </div>

          {/* Particles */}
          <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center">
            {g.particles.map((p) => (
              <span
                key={p.id}
                className="particle absolute"
                style={
                  {
                    width: p.size,
                    height: p.size,
                    backgroundColor: p.color,
                    borderRadius: p.round ? "50%" : "2px",
                    "--dx": `${p.dx}px`,
                    "--dy": `${p.dy}px`,
                  } as React.CSSProperties
                }
              />
            ))}
          </div>

          {/* Announcements ride the card's top/bottom edge as compact pills,
              so they never cover the question glyph. */}
          {g.mode === "switch" ? (
            <div
              role="alert"
              className="switch-slam pointer-events-none absolute top-0 left-1/2 z-10 -translate-x-1/2 -translate-y-1/2"
            >
              <span className="flex items-center gap-2 rounded-full bg-white px-5 py-2 text-2xl font-extrabold whitespace-nowrap text-[#2b2620] shadow-[0_5px_0_rgba(0,0,0,0.4)] ring-4 ring-[#ffd60a]">
                <RefreshCw size={26} strokeWidth={2.8} className="text-[#e63946]" aria-hidden />
                ルール変更！
              </span>
            </div>
          ) : (
            announce && (
              <div
                key={`announce-${announce.id}`}
                aria-hidden
                className="pointer-events-none absolute top-0 left-1/2 z-10 -translate-x-1/2 -translate-y-1/2"
              >
                <span
                  className={`pop-in flex items-center gap-1.5 rounded-full px-4 py-1.5 text-lg font-extrabold whitespace-nowrap shadow-[0_4px_0_rgba(0,0,0,0.35)] ${
                    announce.fever
                      ? "bg-[#ffd60a] text-[#2a2100]"
                      : "bg-[#12a150] text-white"
                  }`}
                >
                  <Check size={20} strokeWidth={3.4} />
                  +{announce.points}
                  {announce.sawThrough && (
                    <span>見破った！{announce.sawStreak >= 2 ? `×${announce.sawStreak}` : ""}</span>
                  )}
                  {announce.fever && <span>フィーバー突入！</span>}
                </span>
              </div>
            )
          )}
          {fb && fb.kind !== "correct" && (
            <div
              key={`fb-${fb.id}`}
              className="pointer-events-none absolute bottom-0 left-1/2 z-10 -translate-x-1/2 translate-y-1/2"
            >
              <span className="pop-in flex items-center gap-2 rounded-full bg-[#2b2620] py-1.5 pr-4 pl-3 text-lg font-extrabold whitespace-nowrap text-white shadow-[0_4px_0_rgba(0,0,0,0.4)]">
                <X size={20} strokeWidth={3.2} className="text-[#ff8fa3]" aria-hidden />
                {fb.kind === "timeout" ? "時間切れ！" : fb.followedBird ? "騙された！" : "ざんねん！"} 正解は
                <span
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-xl"
                  style={{
                    backgroundColor: COLORS[fb.correctId].hex,
                    color: COLORS[fb.correctId].textOn,
                  }}
                >
                  {COLORS[fb.correctId].kanji}
                </span>
              </span>
            </div>
          )}
        </div>
      </OneScreen.Fill>

      {/* Question timer */}
      <div className="relative z-10 px-4">
        <div className="flex items-center gap-2">
          <div
            aria-hidden
            className="h-3.5 flex-1 overflow-hidden rounded-full bg-[var(--surface)] ring-1 ring-[var(--border)]"
          >
            <div
              className="h-full rounded-full"
              style={{
                width: `${questionFrac * 100}%`,
                backgroundColor:
                  questionRemaining <= 1000 && g.mode === "question"
                    ? "#e63946"
                    : "#ffd60a",
              }}
            />
          </div>
          <span className="shrink-0 text-right text-sm font-extrabold whitespace-nowrap tabular-nums text-[var(--dim)]">
            残り{(questionRemaining / 1000).toFixed(1)}秒
          </span>
        </div>
      </div>

      {/* Answer buttons */}
      <div className="relative z-10 grid grid-cols-2 gap-3 px-4 pt-3 pb-4">
        {COLOR_ORDER.map((cid, i) => {
          const c = COLORS[cid];
          const isCorrectBtn = fb !== null && fb.correctId === cid;
          const isChosenWrong =
            fb !== null && fb.chosenId === cid && fb.kind !== "correct";
          return (
            <button
              key={cid}
              type="button"
              // Not `disabled` while locked: disabling drops keyboard
              // focus every question and swallows the press entirely.
              // settle() ignores answers outside question mode, and the
              // dimming below shows the lock.
              aria-disabled={g.mode !== "question"}
              onPointerDown={(e) => {
                // Judge on press, not release: waiting for click feels
                // unresponsive and a sliding finger loses the answer.
                if (e.button > 0) return;
                e.preventDefault();
                onPointerAnswer(cid);
              }}
              onKeyDown={(e) => {
                // Holding Enter must not answer question after question.
                if (e.repeat && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                }
              }}
              onClick={(e) => {
                // Pointer answers already judged on pointerdown; the
                // release click (detail >= 1) must never answer again —
                // not after a long press held into the next question,
                // not from a second finger. Keyboard / assistive clicks
                // have detail 0 and still count.
                if (e.detail !== 0) return;
                onClickAnswer(cid);
              }}
              aria-label={`${c.kanji}で答える`}
              className="btn-press relative flex h-20 items-center justify-center rounded-3xl text-5xl font-extrabold aria-disabled:cursor-default [@media(max-height:600px)]:h-14 [@media(max-height:600px)]:text-4xl"
              style={{
                backgroundColor: c.hex,
                color: c.textOn,
                boxShadow: "0 6px 0 rgba(0,0,0,0.4)",
                // While input is locked (feedback / rule switch) dim every
                // button except the correct one, so a tap that does
                // nothing reads as "locked", not "broken".
                opacity:
                  isChosenWrong || (g.mode !== "question" && !isCorrectBtn)
                    ? 0.45
                    : 1,
                outline: isCorrectBtn && fb?.kind !== "correct" ? "4px solid #ffffff" : undefined,
                outlineOffset: 2,
                transform:
                  isCorrectBtn && fb?.kind === "correct" ? "scale(1.05)" : undefined,
              }}
            >
              <span aria-hidden className="absolute top-2 left-3 text-base opacity-80">
                {c.shape}
              </span>
              {c.kanji}
              <span aria-hidden className="absolute right-3 bottom-2 text-[0.8125rem] font-extrabold opacity-80">
                {i + 1}
              </span>
            </button>
          );
        })}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Result screen                                                       */
/* ------------------------------------------------------------------ */

function ResultScreen({
  result,
  saving,
  saveError,
  onRetrySave,
  soundOn,
  onToggleSound,
  onRetry,
  onTitle,
}: {
  result: FinalResult;
  saving: boolean;
  saveError: boolean;
  onRetrySave: () => void;
  soundOn: boolean;
  onToggleSound: () => void;
  onRetry: () => void;
  onTitle: () => void;
}) {
  const shownScore = useCountUp(result.score, true);
  const { rank, title, color } = rankFor(result.score);
  const accuracy =
    result.total > 0 ? Math.round((result.correct / result.total) * 100) : 0;
  const maxMisses = Math.max(result.meaningMisses, result.inkMisses, 1);
  const newBest = result.isNewBest === true && result.previousBest !== null;
  const gap = nextRankGap(result.score);
  const [copied, setCopied] = useState(false);
  const [showChallenge, setShowChallenge] = useState(false);
  const challengeText = `「ルールが変わる3秒ジャッジ」で${result.score.toLocaleString()}点（${rank}ランク「${title}」）。鳥のクセを読め。嘘は盤面に残る。見破り最大${result.maxSawStreak}連続、騙された${result.fooled}回。超えられる？ #あおまる商店街`;
  const copyChallenge = async () => {
    try {
      await navigator.clipboard.writeText(challengeText);
      setCopied(true);
    } catch {
      setShowChallenge(true);
    }
  };
  const firstRecord = result.isNewBest === true && result.previousBest === null;

  const confetti = Array.from({ length: 26 }, (_, i) => ({
    left: `${(i * 37) % 100}%`,
    delay: `${(i % 7) * 0.09}s`,
    color: COLORS[COLOR_ORDER[i % 4] ?? "red"].hex,
    size: 7 + (i % 3) * 3,
    round: i % 2 === 0,
  }));

  return (
    <>
      <div className="relative z-10 flex items-center justify-between px-4 pt-3">
        <span className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-extrabold ring-1 ring-[var(--border)]">
          結果発表
        </span>
        <SoundToggle on={soundOn} onToggle={onToggleSound} />
      </div>

      <OneScreen.Fill scroll className="relative z-10 px-4">
        <div className="relative pt-3 pb-4">
          {(newBest || firstRecord) && (
            <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-40 overflow-hidden">
              {confetti.map((c, i) => (
                <span
                  key={i}
                  className="confetti-piece absolute top-0"
                  style={{
                    left: c.left,
                    width: c.size,
                    height: c.size,
                    backgroundColor: c.color,
                    borderRadius: c.round ? "50%" : "2px",
                    animationDelay: c.delay,
                  }}
                />
              ))}
            </div>
          )}

          <div className="rise-in flex flex-col items-center text-center">
            <div
              className="pop-in flex h-28 w-28 flex-col items-center justify-center rounded-[2rem] shadow-[0_7px_0_rgba(0,0,0,0.4)]"
              style={{ backgroundColor: color, color: rank === "S" ? "#2a2100" : "#ffffff" }}
              aria-label={`ランク ${rank}`}
              role="img"
            >
              <span aria-hidden className="text-[0.8125rem] font-extrabold tracking-[0.25em]">
                ランク
              </span>
              <span
                aria-hidden
                className="text-[4.2rem] leading-[1.02] font-extrabold uppercase"
                style={{
                  fontFamily:
                    '"Hiragino Maru Gothic ProN", "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", "Meiryo", sans-serif',
                }}
              >
                {rank}
              </span>
            </div>
            <div className="mt-1 flex items-end gap-1">
              <Bird mood={result.fooled >= 3 ? "laugh" : "happy"} size={64} />
              <p className="mb-2 rounded-xl bg-white px-3 py-1 text-base font-extrabold ring-2 ring-[#2b2620]">
                {result.fooled >= 3
                  ? `へへ、${result.fooled}回騙した！`
                  : result.sawThrough >= 3
                    ? "見破りすぎ…相棒！"
                    : "まるっと、いこう！"}
              </p>
            </div>
            <p className="mt-2 text-2xl font-extrabold">「{title}」</p>
            <p className="mt-1 text-[0.9375rem] font-bold text-[var(--dim)]">スコア</p>
            <p className="text-6xl leading-none font-extrabold tabular-nums">
              {shownScore.toLocaleString()}
            </p>

            {(newBest || firstRecord) && (
              <p className="celebrate mt-3 flex items-center gap-2 rounded-full bg-[#ffd60a] px-5 py-2 text-xl font-extrabold text-[#2a2100] shadow-[0_5px_0_#b8860b]">
                <Crown size={24} aria-hidden />
                {newBest ? "ベストスコア更新！" : "初記録を保存！"}
              </p>
            )}
            {gap && (
              <p className="mt-2 text-lg font-extrabold text-[#e63946]">
                {gap.rank}ランクまであと{gap.gap.toLocaleString()}点
              </p>
            )}
            {result.bestScore !== null && !newBest && !firstRecord && (
              <p className="mt-3 flex items-center gap-1.5 text-base font-extrabold text-[var(--dim)]">
                <Trophy size={17} className="text-[#c98a00]" aria-hidden />
                ベスト {result.bestScore.toLocaleString()} 点
              </p>
            )}
            {saving && (
              <p className="mt-3 text-[0.9375rem] leading-relaxed font-bold text-[var(--dim)]">記録を保存中…</p>
            )}
            {saveError && (
              <p className="mt-3 flex items-center gap-2 text-sm font-bold text-[#ff8fa3]">
                記録を保存できませんでした
                <button
                  type="button"
                  onClick={onRetrySave}
                  disabled={saving}
                  className="btn-press rounded-full bg-[var(--surface)] px-3 py-1.5 font-extrabold text-[var(--text)] ring-1 ring-[var(--border)] disabled:opacity-50"
                >
                  もう一度保存
                </button>
              </p>
            )}
          </div>

          {/* Stats grid */}
          <div className="mx-auto mt-6 grid max-w-sm grid-cols-2 gap-2.5">
            {[
              { label: "正解数", value: `${result.correct} / ${result.total} 問` },
              { label: "正解率", value: `${accuracy}%` },
              {
                label: "平均反応時間",
                value: `${(result.avgReactionMs / 1000).toFixed(2)} 秒`,
              },
              { label: "最大コンボ", value: `${result.maxCombo} コンボ` },
              { label: "騙された", value: `${result.fooled} 回` },
              { label: "嘘を見破った", value: `${result.sawThrough} 回` },
              { label: "見破り最大連続", value: `${result.maxSawStreak} 連続` },
            ].map((s, i) => (
              <div
                key={s.label}
                className={`rise-in rounded-2xl bg-[var(--surface)] p-3.5 text-center ring-1 ring-[var(--border)] ${i === 6 ? "col-span-2" : ""}`}
                style={{ animationDelay: `${0.08 + i * 0.07}s` }}
              >
                <div className="text-[0.8125rem] font-extrabold text-[var(--dim)]">{s.label}</div>
                <div className="mt-0.5 text-2xl font-extrabold tabular-nums">{s.value}</div>
              </div>
            ))}
          </div>

          {/* 鳥のクセ答え合わせ */}
          <div className="mx-auto mt-4 max-w-sm rounded-2xl bg-[var(--surface)] p-4 text-center ring-1 ring-[var(--border)]">
            <h2 className="flex items-center justify-center gap-1.5 text-base font-extrabold">
              <Eye size={17} className="text-[#e63946]" aria-hidden />
              鳥のクセはこれだった
            </h2>
            <p className="mt-2 text-xl font-extrabold">
              {result.quirkFirst}
              {result.quirkSecond && (
                <>
                  <span className="mx-2 text-[#e63946]">→</span>
                  {result.quirkSecond}
                </>
              )}
            </p>
            {result.quirkSecond && (
              <p className="mt-1 text-sm font-bold text-[var(--dim)]">
                残り20秒で変わっていた。次は別のクセ。
              </p>
            )}
          </div>

          {/* Miss breakdown by rule */}
          <div className="mx-auto mt-4 max-w-sm rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
            <h2 className="mb-3 text-base font-extrabold">どちらのルールで間違えた？</h2>
            <div className="space-y-3">
              <div>
                <div className="mb-1 flex items-center justify-between text-[0.9375rem] font-extrabold">
                  <span className="flex items-center gap-1.5">
                    <BookOpen size={16} className="text-[#7aa5ff]" aria-hidden />
                    意味ルールで {result.meaningMisses} 回
                  </span>
                  <span className="font-bold text-[var(--dim)]">
                    {result.meaningTotal}問中
                  </span>
                </div>
                <div aria-hidden className="h-3 overflow-hidden rounded-full bg-[var(--bg)]">
                  <div
                    className="h-full rounded-full bg-[#2563eb]"
                    style={{ width: `${(result.meaningMisses / maxMisses) * 100}%` }}
                  />
                </div>
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between text-[0.9375rem] font-extrabold">
                  <span className="flex items-center gap-1.5">
                    <Palette size={16} className="text-[#ffd60a]" aria-hidden />
                    色ルールで {result.inkMisses} 回
                  </span>
                  <span className="font-bold text-[var(--dim)]">
                    {result.inkTotal}問中
                  </span>
                </div>
                <div aria-hidden className="h-3 overflow-hidden rounded-full bg-[var(--bg)]">
                  <div
                    className="h-full rounded-full bg-[#ffd60a]"
                    style={{ width: `${(result.inkMisses / maxMisses) * 100}%` }}
                  />
                </div>
              </div>
            </div>
            <p className="mt-3 text-[0.9375rem] leading-relaxed font-bold text-[var(--dim)]">
              {result.meaningMisses === 0 && result.inkMisses === 0
                ? "ノーミス！ 切り替えを完全に制した。"
                : result.inkMisses > result.meaningMisses
                  ? "色ルールでつまずき気味。文字の意味を無視する練習を。"
                  : result.meaningMisses > result.inkMisses
                    ? "意味ルールでつまずき気味。色に引っ張られていないか確認を。"
                    : "両ルールで同じくらい。切り替え直後が勝負どころ。"}
            </p>
          </div>

          <div className="mx-auto mt-4 max-w-sm text-center">
            <button
              type="button"
              onClick={() => void copyChallenge()}
              className="btn-press min-h-11 rounded-2xl bg-[var(--surface)] px-5 text-base font-extrabold text-[#2a729f] ring-2 ring-[#2a729f]"
            >
              {copied ? "挑戦状をコピーした！" : "挑戦状をコピー"}
            </button>
            {showChallenge && (
              <textarea
                readOnly
                aria-label="挑戦状のテキスト"
                value={challengeText}
                rows={3}
                onFocus={(e) => e.target.select()}
                className="mt-2 w-full rounded-2xl bg-white p-2 text-sm font-bold ring-1 ring-[var(--border)]"
              />
            )}
            <p className="mt-4 text-sm font-bold text-[var(--dim)]">
              となりの店：ぴったりストップ ／ おみせやさん
            </p>
          </div>
        </div>
      </OneScreen.Fill>

      <div className="relative z-10 flex shrink-0 gap-3 px-4 pt-2 pb-4">
        <button
          type="button"
          onClick={onTitle}
          className="btn-press flex h-16 items-center justify-center gap-2 rounded-3xl bg-[var(--surface)] px-5 text-lg font-extrabold ring-1 ring-[var(--border)]"
        >
          <Home size={22} aria-hidden />
          タイトル
        </button>
        <button
          type="button"
          onClick={onRetry}
          className="btn-press flex h-16 flex-1 items-center justify-center gap-2 rounded-3xl bg-[#2a729f] text-2xl font-extrabold text-white shadow-[0_7px_0_#1c4e6e]"
        >
          <RotateCcw size={26} strokeWidth={2.8} aria-hidden />
          もう一回
        </button>
      </div>
    </>
  );
}
