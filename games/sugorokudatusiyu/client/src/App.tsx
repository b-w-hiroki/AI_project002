import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";

/* ---------- 型紙: 6色だけ ---------- */
const PAPER = "#FFF6E3";
const INK = "#22304A";
const BLUE = "#2E7CD6";
const YELLOW = "#FFC93C";
const RED = "#E84A3C";
const GREEN = "#3FA66A";

/* ---------- 盤面(固定ステージ) ---------- */
type EventKind = "normal" | "coin" | "star" | "rocket" | "banana" | "clock" | "mystery";
const BOARD = 30;
const COLS = 5;
const EVENTS: EventKind[] = [
  "normal", "normal", "coin", "normal", "star", // 0-4
  "banana", "coin", "normal", "rocket", "coin", // 5-9
  "normal", "clock", "coin", "normal", "star", // 10-14
  "normal", "mystery", "coin", "banana", "normal", // 15-19
  "rocket", "coin", "normal", "star", "clock", // 20-24
  "coin", "normal", "mystery", "coin", "normal", // 25-29
];
const squareAt = (pos: number) => ((pos % BOARD) + BOARD) % BOARD;
function cellXY(i: number): { row: number; col: number } {
  const fromBottom = Math.floor(i / COLS);
  const within = i % COLS;
  const col = fromBottom % 2 === 0 ? within : COLS - 1 - within;
  return { row: 5 - fromBottom, col };
}
function rankOf(score: number): "S" | "A" | "B" | "C" | "D" {
  if (score >= 5000) return "S";
  if (score >= 3500) return "A";
  if (score >= 2200) return "B";
  if (score >= 1200) return "C";
  return "D";
}
const RANK_COLOR: Record<string, string> = { S: YELLOW, A: RED, B: BLUE, C: GREEN, D: INK };

/* 目は順番に回る。ランダムに跳ぶと狙って止められないため */
function nextFace(face: number, fever: boolean): number {
  if (fever) return face < 3 || face >= 6 ? 3 : face + 1;
  return (face % 6) + 1;
}
function rollInterval(elapsedSec: number, fever: boolean, wave = 1): number {
  return fever ? 140 : Math.max(120, 170 - elapsedSec * 0.85 - (wave - 1) * 16);
}
/* 起伏3波: 通常 → 加速(のこり40) → ラスト(のこり20、1マスの点が2ばい) */
function waveOf(timeLeft: number): 1 | 2 | 3 {
  return timeLeft > 40 ? 1 : timeLeft > 20 ? 2 : 3;
}
function stepPoints(timeLeft: number, fever: boolean): number {
  return (waveOf(timeLeft) === 3 ? 20 : 10) * (fever ? 2 : 1);
}
/* 挑戦状: ベスト到達+5マス。記録がなければ2しゅう */
function challengeTarget(bestDistance: number | null): number {
  return bestDistance === null ? BOARD * 2 : bestDistance + 5;
}
const isTrap = (kind: EventKind) => kind === "banana";
function buzz(pattern: number | number[]) {
  try { navigator.vibrate?.(pattern); } catch { /* 振動なしでも遊べる */ }
}

/* ---------- 絵 ---------- */
function Bird({ size = 44, hopKey = 0, hopping = false }: { size?: number | string; hopKey?: number; hopping?: boolean }) {
  return (
    <svg
      key={hopKey}
      className={hopping ? "anim-hop" : undefined}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      role="img"
      aria-label="青い鳥"
      style={{ display: "block", overflow: "visible" }}
    >
      <path d="M18 62 Q4 58 6 44 Q16 46 24 52 Z" fill={BLUE} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      <ellipse cx="52" cy="56" rx="34" ry="32" fill={BLUE} stroke={INK} strokeWidth="4" />
      <ellipse cx="60" cy="68" rx="19" ry="16" fill={PAPER} />
      <path d="M34 52 Q20 66 34 78 Q46 66 42 50 Z" fill={BLUE} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      <path d="M46 26 Q44 12 56 8 Q56 20 62 24 Q52 30 46 26Z" fill={BLUE} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      <circle cx="66" cy="46" r="5" fill={INK} />
      <circle cx="68" cy="44" r="1.8" fill={PAPER} />
      <path d="M82 52 L98 58 L82 65 Z" fill={YELLOW} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      <circle cx="76" cy="60" r="6" fill={RED} opacity="0.85" />
      <path d="M44 88 L44 96 M62 88 L62 96" stroke={INK} strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

function DiceFace({ face, size = 84 }: { face: number; size?: number }) {
  const pips: Record<number, [number, number][]> = {
    1: [[50, 50]],
    2: [[30, 30], [70, 70]],
    3: [[28, 28], [50, 50], [72, 72]],
    4: [[30, 30], [70, 30], [30, 70], [70, 70]],
    5: [[28, 28], [72, 28], [50, 50], [28, 72], [72, 72]],
    6: [[30, 26], [70, 26], [30, 50], [70, 50], [30, 74], [70, 74]],
  };
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={`サイコロの目 ${face}`} style={{ display: "block" }}>
      <rect x="5" y="5" width="90" height="90" rx="18" fill={PAPER} stroke={INK} strokeWidth="5" />
      {(pips[face] ?? pips[1]!).map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r={face === 1 ? 13 : 9.5} fill={face === 1 ? RED : INK} />
      ))}
    </svg>
  );
}

function EventIcon({ kind, size = 30 }: { kind: EventKind; size?: number | string }) {
  const common = { width: size, height: size, viewBox: "0 0 100 100", style: { display: "block" } } as const;
  switch (kind) {
    case "coin":
      return (
        <svg {...common} role="img" aria-label="コイン">
          <circle cx="50" cy="50" r="36" fill={YELLOW} stroke={INK} strokeWidth="6" />
          <circle cx="50" cy="50" r="24" fill="none" stroke={INK} strokeWidth="4" />
          <path d="M50 34 L50 66 M40 42 L50 54 L60 42" stroke={INK} strokeWidth="6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "star":
      return (
        <svg {...common} role="img" aria-label="ほし">
          <path d="M50 8 L62 38 L94 40 L69 60 L78 92 L50 73 L22 92 L31 60 L6 40 L38 38 Z" fill={YELLOW} stroke={INK} strokeWidth="6" strokeLinejoin="round" />
        </svg>
      );
    case "rocket":
      return (
        <svg {...common} role="img" aria-label="ロケット">
          <path d="M50 6 Q72 30 70 58 L30 58 Q28 30 50 6Z" fill={PAPER} stroke={INK} strokeWidth="6" strokeLinejoin="round" />
          <circle cx="50" cy="38" r="10" fill={BLUE} stroke={INK} strokeWidth="5" />
          <path d="M30 52 L14 78 L34 72 M70 52 L86 78 L66 72" fill={RED} stroke={INK} strokeWidth="5" strokeLinejoin="round" />
          <path d="M42 66 Q50 92 58 66Z" fill={YELLOW} stroke={INK} strokeWidth="5" strokeLinejoin="round" />
        </svg>
      );
    case "banana":
      return (
        <svg {...common} role="img" aria-label="バナナ">
          <path d="M18 22 Q22 72 82 84 Q84 92 74 92 Q14 78 10 28 Q10 18 18 22Z" fill={YELLOW} stroke={INK} strokeWidth="6" strokeLinejoin="round" />
          <path d="M24 34 Q34 66 72 78" fill="none" stroke={INK} strokeWidth="4" strokeLinecap="round" />
        </svg>
      );
    case "clock":
      return (
        <svg {...common} role="img" aria-label="とけい">
          <circle cx="50" cy="54" r="38" fill={PAPER} stroke={INK} strokeWidth="6" />
          <path d="M50 54 L50 32 M50 54 L66 62" stroke={INK} strokeWidth="7" strokeLinecap="round" />
          <path d="M36 14 L64 14" stroke={INK} strokeWidth="7" strokeLinecap="round" />
        </svg>
      );
    case "mystery":
      return (
        <svg {...common} role="img" aria-label="はてな">
          <circle cx="50" cy="50" r="38" fill={BLUE} stroke={INK} strokeWidth="6" />
          <text x="50" y="68" textAnchor="middle" fontSize="52" fontWeight="800" fill={PAPER}>?</text>
        </svg>
      );
    default:
      return null;
  }
}

const EVENT_FILL: Record<EventKind, string> = {
  normal: PAPER,
  coin: PAPER,
  star: PAPER,
  rocket: BLUE,
  banana: PAPER,
  clock: GREEN,
  mystery: PAPER,
};
const EVENT_LABEL: Record<EventKind, string> = {
  normal: "",
  coin: "コイン",
  star: "ほし",
  rocket: "ロケット",
  banana: "バナナ",
  clock: "とけい",
  mystery: "はてな",
};

/* ---------- 音 ---------- */
let audioCtx: AudioContext | null = null;
function tone(freq: number, dur = 0.09, delay = 0, type: OscillatorType = "triangle", vol = 0.12) {
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    const t0 = audioCtx.currentTime + delay;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  } catch {
    /* 音が出なくても遊べる */
  }
}

/* ---------- ゲーム状態 ---------- */
type Screen = "title" | "play" | "result";
type Phase = "rolling" | "moving" | "event";
interface GameState {
  pos: number;
  face: number;
  phase: Phase;
  score: number;
  stars: number;
  combo: number;
  coins: number;
  rolls: number;
  fever: boolean;
  timeLeft: number;
  banner: { text: string; color: string; key: number } | null;
  hopKey: number;
  maxPos: number;
  challenge: number;
  trail: Record<number, number>;
}
const freshGame = (): GameState => ({
  pos: 0, face: 1, phase: "rolling", score: 0, stars: 0, combo: 0,
  coins: 0, rolls: 0, fever: false, timeLeft: 60, banner: null, hopKey: 0,
  maxPos: 0, challenge: BOARD * 2, trail: { 0: 1 },
});

/* 誤爆防止の受付停止(100msティック数)。時計もティック駆動にして一時停止で止まる */
const START_LOCK_TICKS = 5;
const RESTOP_LOCK_TICKS = 3;
const TITLE_LOCK_TICKS = 4;
const RESULT_LOCK_TICKS = 6;

export function App() {
  const [screen, setScreen] = useState<Screen>("title");
  const [g, setG] = useState<GameState>(freshGame);
  const [paused, setPaused] = useState(false);
  const [sound, setSound] = useState(true);
  const [saved, setSaved] = useState<{ rank: string; isBest: boolean; bestScore: number } | null>(null);
  const [saveError, setSaveError] = useState(false);

  const gRef = useRef<GameState>(freshGame());
  const timers = useRef<number[]>([]);
  const feverLeft = useRef(0);
  const savedOnce = useRef(false);
  const bannerTicks = useRef(0);
  const lapPending = useRef(false);
  const soundRef = useRef(true);
  soundRef.current = sound;
  const screenRef = useRef<Screen>("title");
  screenRef.current = screen;
  const pausedRef = useRef(false);
  const lockTicks = useRef(0);
  const guardTicks = useRef(99);
  const lastSaveArgs = useRef<{ score: number; distance: number; laps: number } | null>(null);

  const queryClient = useQueryClient();
  const best = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}), retry: 1 });
  const save = useMutation({
    mutationFn: (args: { score: number; distance: number; laps: number }) => api.saveScore(args),
    onSuccess: (r) => {
      setSaved(r);
      void queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: () => setSaveError(true),
  });
  const saveRef = useRef(save);
  saveRef.current = save;
  const bestRef = useRef(best);
  bestRef.current = best;

  const sync = useCallback(() => setG({ ...gRef.current }), []);
  /* 一時停止中は予約を進めない。再開するまで後ろへずらし続ける */
  const later = useCallback(function laterFn(fn: () => void, ms: number): number {
    const id = window.setTimeout(() => {
      if (pausedRef.current) {
        laterFn(fn, 150);
        return;
      }
      fn();
    }, ms);
    timers.current.push(id);
    return id;
  }, []);
  const clearTimers = useCallback(() => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
  }, []);
  const beep = useCallback((freq: number, dur?: number, delay?: number, type?: OscillatorType) => {
    if (soundRef.current) tone(freq, dur, delay, type);
  }, []);
  const showBanner = useCallback((text: string, color: string) => {
    gRef.current.banner = { text, color, key: Math.random() };
    bannerTicks.current = 9;
  }, []);

  const pauseGame = useCallback(() => {
    if (screenRef.current !== "play" || pausedRef.current) return;
    pausedRef.current = true;
    setPaused(true);
  }, []);

  const resumeGame = useCallback(() => {
    if (!pausedRef.current) return;
    pausedRef.current = false;
    setPaused(false);
    sync();
  }, [sync]);

  const finish = useCallback(() => {
    clearTimers();
    pausedRef.current = false;
    setPaused(false);
    guardTicks.current = 0;
    const s = gRef.current;
    setScreen("result");
    if (!savedOnce.current) {
      savedOnce.current = true;
      const args = {
        score: s.score,
        distance: s.maxPos,
        laps: Math.floor(s.maxPos / BOARD),
      };
      lastSaveArgs.current = args;
      saveRef.current.mutate(args);
    }
  }, [clearTimers]);

  const expired = useCallback(() => gRef.current.timeLeft <= 0, []);

  const startRolling = useCallback(() => {
    const s = gRef.current;
    if (expired()) { finish(); return; }
    s.phase = "rolling";
    s.banner = null; // 狙っている間は盤面を覆わない
    s.face = nextFace(s.face, s.fever); // 同じ目を連打で止め続ける抜け道をふさぐ
    lockTicks.current = Math.max(lockTicks.current, 4); // 狙う時間を最低限つくる
    sync();
    const step = () => {
      const st = gRef.current;
      if (st.phase !== "rolling") return;
      if (st.timeLeft <= 0) { finish(); return; }
      const elapsed = Math.max(0, 60 - st.timeLeft);
      st.face = nextFace(st.face, st.fever);
      sync();
      later(step, rollInterval(elapsed, st.fever, waveOf(st.timeLeft)));
    };
    /* 進めた目を1拍見せてから回す */
    const elapsed0 = Math.max(0, 60 - s.timeLeft);
    later(step, rollInterval(elapsed0, s.fever, waveOf(s.timeLeft)));
  }, [expired, finish, later, sync]);

  const resolveEvent = useCallback(() => {
    const s = gRef.current;
    s.phase = "event";
    const kind = EVENTS[squareAt(s.pos)] ?? "normal";
    const mult = s.fever ? 2 : 1;
    let extraMove = 0;
    let good = false;
    let bannerText = "";
    let bannerColor = INK;
    const setBanner = (text: string, color: string) => {
      bannerText = text;
      bannerColor = color;
    };

    if (kind === "coin") {
      const pts = 100 * mult;
      s.score += pts; s.coins += 1; good = true;
      setBanner(`コイン +${pts}`, YELLOW);
      beep(880, 0.09); beep(1320, 0.14, 0.07);
    } else if (kind === "star") {
      good = true;
      if (s.fever) {
        s.score += 150;
        setBanner("ほし +150", YELLOW);
      } else {
        s.stars += 1;
        s.score += 50;
        setBanner(`ほし ${s.stars}こめ`, YELLOW);
        if (s.stars >= 3) {
          s.stars = 0;
          s.fever = true;
          feverLeft.current = 10;
          setBanner("フィーバー！", RED);
          buzz([25, 40, 25, 40, 60]);
          [523, 659, 784, 1046].forEach((f, i) => beep(f, 0.14, i * 0.09, "square", ));
        }
      }
      beep(1046, 0.12); beep(1568, 0.16, 0.08);
    } else if (kind === "rocket") {
      good = true;
      extraMove = 3;
      setBanner("ロケット +3マス", BLUE);
      beep(392, 0.25, 0, "sawtooth");
      beep(784, 0.25, 0.12, "sawtooth");
    } else if (kind === "banana") {
      extraMove = -2;
      s.combo = 0;
      setBanner("罠だ！すべった -2マス", RED);
      buzz([40, 50, 40]);
      beep(700, 0.3, 0, "sine");
      beep(300, 0.3, 0.15, "sine");
    } else if (kind === "clock") {
      good = true;
      s.timeLeft += 3;
      s.score += 30 * mult;
      setBanner("じかん +3びょう", GREEN);
      beep(660, 0.1); beep(660, 0.1, 0.14);
    } else if (kind === "mystery") {
      const r = Math.random();
      if (r < 0.4) {
        good = true;
        const pts = 200 * mult;
        s.score += pts; s.coins += 2;
        setBanner(`あたり！ +${pts}`, BLUE);
        beep(880, 0.1); beep(1174, 0.16, 0.08);
      } else if (r < 0.7) {
        good = true;
        extraMove = 2;
        setBanner("ワープ +2マス", BLUE);
        beep(523, 0.2, 0, "sawtooth");
      } else {
        extraMove = -1;
        s.combo = 0;
        setBanner("はずれ… -1マス", INK);
        beep(330, 0.25, 0, "sine");
      }
    } else {
      s.combo = 0;
    }

    if (good) {
      s.combo += 1;
      if (s.combo >= 2) {
        const bonus = s.combo * 20;
        s.score += bonus;
        if (bannerText) bannerText += `・${s.combo}れんぞく+${bonus}`;
        else setBanner(`${s.combo}れんぞく +${bonus}`, RED);
      }
    }
    if (lapPending.current) {
      lapPending.current = false;
      if (bannerText) bannerText = `1しゅう！ ${bannerText}`;
      else setBanner("1しゅう！ +300", GREEN);
    }
    if (bannerText) showBanner(bannerText, bannerColor);
    sync();

    const after = () => {
      if (expired()) { finish(); return; }
      startRolling();
    };
    if (extraMove !== 0) {
      later(() => {
        let left = Math.abs(extraMove);
        const dir = extraMove > 0 ? 1 : -1;
        const hopExtra = () => {
          if (left <= 0) { later(after, 160); return; }
          left -= 1;
          s.pos = Math.max(0, s.pos + dir);
          s.maxPos = Math.max(s.maxPos, s.pos);
          s.trail[squareAt(s.pos)] = (s.trail[squareAt(s.pos)] ?? 0) + 1;
          if (dir > 0) s.score += stepPoints(s.timeLeft, s.fever);
          if (dir > 0 && s.pos === s.challenge) {
            showBanner("挑戦状 達成！", RED);
            buzz([25, 40, 25, 40, 80]);
          }
          s.hopKey += 1;
          beep(dir > 0 ? 740 : 420, 0.07);
          sync();
          later(hopExtra, 115);
        };
        hopExtra();
      }, 380);
    } else {
      later(after, kind === "normal" ? 90 : 420);
    }
  }, [beep, expired, finish, later, showBanner, startRolling, sync]);

  const stopDice = useCallback(() => {
    const s = gRef.current;
    if (s.phase !== "rolling" || expired() || pausedRef.current) return;
    if (lockTicks.current > 0) return; // 開始直後・二度押しの誤爆防止
    lockTicks.current = RESTOP_LOCK_TICKS;
    clearTimers();
    s.phase = "moving";
    s.rolls += 1;
    s.banner = null;
    buzz(12);
    beep(220, 0.08, 0, "square");
    sync();
    let left = s.face;
    let stepNo = 0;
    const hop = () => {
      if (left <= 0) { resolveEvent(); return; }
      left -= 1;
      stepNo += 1;
      const before = Math.floor(s.pos / BOARD);
      s.pos += 1;
      s.maxPos = Math.max(s.maxPos, s.pos);
      s.trail[squareAt(s.pos)] = (s.trail[squareAt(s.pos)] ?? 0) + 1;
      s.score += stepPoints(s.timeLeft, s.fever);
      if (s.pos === s.challenge) {
        showBanner("挑戦状 達成！", RED);
        buzz([25, 40, 25, 40, 80]);
        [784, 988, 1175, 1568].forEach((f, i) => beep(f, 0.14, i * 0.08, "square"));
      }
      s.hopKey += 1;
      beep(520 + stepNo * 70, 0.07);
      if (Math.floor(s.pos / BOARD) > before && s.pos > 0) {
        s.score += 300;
        lapPending.current = true;
        showBanner("1しゅう！ +300", GREEN);
        [659, 880, 1108].forEach((f, i) => beep(f, 0.13, i * 0.08));
      }
      sync();
      later(hop, 120);
    };
    later(hop, 70);
  }, [beep, clearTimers, expired, later, resolveEvent, showBanner, sync]);

  const startGame = useCallback(() => {
    /* タイトルへ戻った直後の二度押しで勝手に始まらないように */
    if (screenRef.current === "title" && guardTicks.current < TITLE_LOCK_TICKS) return;
    /* 結果表示直後の二度押しで勝手に再開しないように */
    if (screenRef.current === "result" && guardTicks.current < RESULT_LOCK_TICKS) return;
    clearTimers();
    pausedRef.current = false;
    setPaused(false);
    gRef.current = freshGame();
    gRef.current.challenge = challengeTarget(bestRef.current.data?.best?.distance ?? null);
    savedOnce.current = false;
    lapPending.current = false;
    lastSaveArgs.current = null;
    setSaved(null);
    setSaveError(false);
    feverLeft.current = 0;
    lockTicks.current = START_LOCK_TICKS;
    setScreen("play");
    sync();
    beep(659, 0.1); beep(880, 0.14, 0.1);
    startRolling();
  }, [beep, clearTimers, startRolling, sync]);

  const quitToTitle = useCallback(() => {
    /* 結果表示直後の二度押しで勝手にタイトルへ戻らないように */
    if (screenRef.current === "result" && guardTicks.current < RESULT_LOCK_TICKS) return;
    clearTimers();
    pausedRef.current = false;
    setPaused(false);
    guardTicks.current = 0;
    setScreen("title");
  }, [clearTimers]);

  /* 時計: 100msティックで進める。一時停止中は進まない */
  useEffect(() => {
    const id = window.setInterval(() => {
      if (screenRef.current !== "play") {
        guardTicks.current += 1;
        return;
      }
      if (pausedRef.current) return;
      const s = gRef.current;
      s.timeLeft = Math.max(0, s.timeLeft - 0.1);
      if (lockTicks.current > 0) lockTicks.current -= 1;
      if (s.fever) {
        feverLeft.current -= 0.1;
        if (feverLeft.current <= 0) {
          s.fever = false;
          /* 狙っている最中に盤面を覆わない */
          if (s.phase !== "rolling") showBanner("フィーバーおわり", INK);
        }
      }
      if (s.banner) {
        bannerTicks.current -= 1;
        if (bannerTicks.current <= 0) s.banner = null;
      }
      sync();
      if (s.timeLeft <= 0 && s.phase === "rolling") finish();
    }, 100);
    return () => window.clearInterval(id);
  }, [finish, showBanner, sync]);

  /* タブ非表示・フォーカス喪失で自動一時停止（タイマーを進めない） */
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) pauseGame();
    };
    const onBlur = () => pauseGame();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
    };
  }, [pauseGame]);

  /* キーボード: スペース/Enterで止める・始める、Esc/Pで一時停止 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.code === "Escape" || e.code === "KeyP") {
        if (screen === "play") {
          e.preventDefault();
          if (pausedRef.current) resumeGame();
          else pauseGame();
        }
        return;
      }
      if (e.code !== "Space" && e.code !== "Enter") return;
      const el = document.activeElement as HTMLElement | null;
      if (el?.dataset?.action) return; // ボタンにフォーカス中はそちら優先（つづける等）
      if (pausedRef.current) return; // 一時停止中はボタンかEsc/Pで再開
      e.preventDefault();
      if (screen === "play") stopDice();
      else if (screen === "result" && guardTicks.current < RESULT_LOCK_TICKS) return;
      else startGame();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [screen, startGame, stopDice, pauseGame, resumeGame]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  /* 自己テスト */
  const isSelfTest = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("selftest");
  if (isSelfTest) return <SelfTest />;

  const target = squareAt(g.pos + g.face);
  const laps = Math.floor(g.pos / BOARD);
  const rank = rankOf(g.score);
  const bestScore = best.data?.best?.score ?? null;

  const board = (interactive: boolean) => (
    <div
      className="board-fit relative grid"
      style={{
        gridTemplateColumns: `repeat(${COLS}, 1fr)`,
        gap: 6,
        pointerEvents: "none",
      }}
      aria-label="すごろく盤"
    >
      {Array.from({ length: BOARD }, (_, i) => {
        const { row, col } = cellXY(i);
        const kind = EVENTS[i] ?? "normal";
        const isBird = interactive && squareAt(g.pos) === i;
        const isTarget = interactive && g.phase === "rolling" && target === i;
        const dist = (i - squareAt(g.pos) + BOARD) % BOARD;
        const isPath = interactive && g.phase === "rolling" && dist > 0 && dist < g.face;
        const visits = interactive ? (g.trail[i] ?? 0) : 0;
        const trapTarget = isTarget && isTrap(kind);
        return (
          <div
            key={i}
            className={trapTarget ? "anim-trap" : isTarget ? "anim-target" : undefined}
            style={{
              gridRow: row + 1,
              gridColumn: col + 1,
              aspectRatio: "1",
              borderRadius: 14,
              border: `3px solid ${isTarget || isTrap(kind) ? RED : INK}`,
              background: trapTarget ? RED : isTarget ? YELLOW : EVENT_FILL[kind],
              boxShadow: isPath ? `inset 0 0 0 4px ${BLUE}` : undefined,
              position: "relative",
              display: "grid",
              placeItems: "center",
              zIndex: isTarget ? 2 : 1,
            }}
          >
            <span style={{ position: "absolute", top: 2, left: 5, fontSize: 10, fontWeight: 800, color: kind === "rocket" || kind === "clock" ? PAPER : INK, opacity: 0.5 }}>
              {i + 1}
            </span>
            {i === 0 ? (
              <span style={{ fontSize: "clamp(8px, 2.8vw, 11px)", fontWeight: 800, lineHeight: 1.15, textAlign: "center" }}>
                スタート
                <br />
                ゴール
              </span>
            ) : kind !== "normal" ? (
              <EventIcon kind={kind} size="62%" />
            ) : (
              <span style={{ width: 8, height: 8, borderRadius: 999, background: INK, opacity: 0.25 }} />
            )}
            {visits > 0 && !isBird && (
              <span aria-hidden="true" style={{ position: "absolute", inset: 0, background: BLUE, opacity: Math.min(0.34, 0.13 + visits * 0.07), borderRadius: 11 }} />
            )}
            {visits > 0 && (
              <span aria-hidden="true" className="anim-foot" key={visits} style={{ position: "absolute", bottom: 3, right: 5, display: "flex", gap: 2, zIndex: 2 }}>
                {Array.from({ length: Math.min(3, visits) }, (_, k) => (
                  <span key={k} style={{ width: 6, height: 8, borderRadius: "50% 50% 45% 45%", background: BLUE, border: `1.5px solid ${INK}`, transform: `rotate(${k % 2 ? 18 : -18}deg)` }} />
                ))}
              </span>
            )}
            {trapTarget && (
              <span aria-hidden="true" style={{ position: "absolute", top: -9, right: -6, zIndex: 4, width: 24, height: 24, borderRadius: 999, background: PAPER, border: `3px solid ${RED}`, color: RED, fontWeight: 800, fontSize: 15, display: "grid", placeItems: "center", lineHeight: 1 }}>!</span>
            )}
            {isBird && (
              <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", zIndex: 3 }}>
                <Bird size="84%" hopKey={g.hopKey} hopping={g.phase !== "rolling"} />
              </div>
            )}
          </div>
        );
      })}
      {!interactive && (
        <div style={{ position: "absolute", left: "2%", bottom: "1%", zIndex: 3 }} className="anim-bob">
          <Bird size={58} />
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-dvh" style={{ background: PAPER, color: INK }}>
      <SafeAreaTopScrim backgroundColor={PAPER} />
      <main className="mx-auto flex h-dvh w-full max-w-[430px] flex-col px-3 pb-safe pt-safe">
        {screen === "title" && (
          <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto py-3">
            <div className="text-center">
              <h1 className="text-4xl font-extrabold tracking-wide">すごろくダッシュ</h1>
              <p className="mt-1 text-base font-bold">サイコロを止めるのは君だ。罠マスに注意。</p>
              <p
                className="anim-stamp mx-auto mt-2 inline-block px-3 py-1 text-base font-extrabold"
                style={{ borderRadius: 10, border: `3px solid ${RED}`, color: RED, background: PAPER }}
              >
                挑戦状 {challengeTarget(best.data?.best?.distance ?? null)}マス到達
              </p>
            </div>

            <div className="board-wrap flex min-h-[120px] w-full flex-1 items-center justify-center py-2">{board(false)}</div>

            <div className="w-full">
              <div className="mb-2 flex items-end justify-center gap-2 text-center text-sm font-bold">
                <div className="flex flex-col items-center gap-1">
                  <div className="anim-dice"><DiceFace face={5} size={46} /></div>
                  <span>目が順に回る</span>
                </div>
                <span className="pb-6 text-2xl font-extrabold">→</span>
                <div className="flex flex-col items-center gap-1">
                  <div
                    className="anim-target grid place-items-center"
                    style={{ width: 46, height: 46, borderRadius: 14, border: `3px solid ${RED}`, background: YELLOW }}
                  >
                    <EventIcon kind="coin" size={30} />
                  </div>
                  <span>光るマスで止める</span>
                </div>
                <span className="pb-6 text-2xl font-extrabold">→</span>
                <div className="flex flex-col items-center gap-1">
                  <Bird size={46} />
                  <span>鳥が進む</span>
                </div>
              </div>

              <div className="mb-2 flex flex-wrap justify-center gap-x-3 gap-y-1 text-sm font-bold">
                {(["coin", "star", "rocket", "banana", "clock", "mystery"] as EventKind[]).map((k) => (
                  <span key={k} className="flex items-center gap-1">
                    <EventIcon kind={k} size={22} />
                    {EVENT_LABEL[k]}
                  </span>
                ))}
              </div>
              <p className="mb-2 text-center text-sm font-bold">ほし3こでフィーバー・のこり20びょうは点2ばい</p>

              <button
                type="button"
                onClick={startGame}
                className="w-full text-2xl font-extrabold"
                style={{ height: 64, borderRadius: 14, border: `3px solid ${INK}`, background: RED, color: PAPER, boxShadow: `0 5px 0 ${INK}` }}
              >
                スタート
              </button>
              <div className="mt-3 flex items-center justify-center gap-4 text-base font-bold">
                {best.isError ? (
                  <span className="flex items-center gap-2">
                    記録を読めませんでした
                    <button
                      type="button"
                      data-action="best-retry"
                      onClick={() => void best.refetch()}
                      className="px-3 py-2 text-sm font-bold"
                      style={{ borderRadius: 14, border: `3px solid ${INK}`, background: YELLOW, minHeight: 40 }}
                    >
                      再読み込み
                    </button>
                  </span>
                ) : (
                  <span>{bestScore !== null ? `ベスト ${bestScore}てん` : "まだ記録なし"}</span>
                )}
                <button
                  type="button"
                  data-action="sound"
                  aria-label="音のオンオフ"
                  onClick={() => setSound((v) => !v)}
                  className="px-4 py-2 text-sm font-bold"
                  style={{ borderRadius: 14, border: `3px solid ${INK}`, background: sound ? YELLOW : PAPER }}
                >
                  おと {sound ? "あり" : "なし"}
                </button>
              </div>
            </div>
          </div>
        )}

        {screen === "play" && (
          <div
            className="relative flex min-h-0 flex-1 flex-col py-2"
            style={{ touchAction: "none" }}
            onPointerDown={() => stopDice()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <div className="flex items-center gap-2">
              <div
                className="relative flex-1 overflow-hidden"
                style={{ height: 26, borderRadius: 14, border: `3px solid ${INK}`, background: PAPER }}
                aria-label={`のこり ${Math.ceil(g.timeLeft)}びょう`}
              >
                <div
                  style={{
                    height: "100%",
                    width: `${Math.min(100, (g.timeLeft / 60) * 100)}%`,
                    background: g.timeLeft <= 10 ? RED : GREEN,
                    transition: "width 0.1s linear",
                  }}
                />
                <span className="absolute inset-0 grid place-items-center font-extrabold" style={{ whiteSpace: "nowrap", fontSize: 13 }}>
                  のこり {Math.ceil(g.timeLeft)}びょう{waveOf(g.timeLeft) === 2 ? "・加速！" : waveOf(g.timeLeft) === 3 ? "・ラスト！" : ""}
                </span>
              </div>
              <div
                className={g.fever ? "anim-fever" : undefined}
                style={{ borderRadius: 14, border: `3px solid ${INK}`, padding: "2px 6px", fontWeight: 800, fontSize: 15, minWidth: 76, textAlign: "center", whiteSpace: "nowrap" }}
              >
                {g.fever ? "フィーバー " : ""}{g.score}てん
              </div>
              <button
                type="button"
                data-action="pause"
                aria-label="一時停止"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={pauseGame}
                className="px-3 text-sm font-extrabold"
                style={{ borderRadius: 14, border: `3px solid ${INK}`, background: PAPER, minHeight: 40, whiteSpace: "nowrap" }}
              >
                一時停止
              </button>
              <button
                type="button"
                data-action="quit"
                aria-label="やめてタイトルへ戻る"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={quitToTitle}
                className="px-3 text-sm font-extrabold"
                style={{ borderRadius: 14, border: `3px solid ${INK}`, background: PAPER, minHeight: 40 }}
              >
                やめる
              </button>
            </div>

            <div className="mt-2 flex items-center justify-between text-base font-extrabold">
              <span>{g.pos}マス目{laps > 0 ? `・${laps}しゅう` : ""}</span>
              <span className="flex items-center gap-1" aria-label={`ほし ${g.stars}こ`}>
                {[0, 1, 2].map((i) => (
                  <span key={i} style={{ opacity: g.fever || i < g.stars ? 1 : 0.25 }}>
                    <EventIcon kind="star" size={24} />
                  </span>
                ))}
              </span>
              <span className="flex items-center gap-1">
                <EventIcon kind="coin" size={24} />×{g.coins}
              </span>
            </div>

            <div className="mt-1 flex items-center gap-2" aria-label={`挑戦状 ${g.challenge}マスまであと ${Math.max(0, g.challenge - g.maxPos)}マス`}>
              <span className="text-sm font-extrabold" style={{ color: g.maxPos >= g.challenge ? RED : INK, whiteSpace: "nowrap" }}>
                {g.maxPos >= g.challenge ? "挑戦状 達成！" : `挑戦状 ${g.challenge}マス`}
              </span>
              <div className="relative flex-1 overflow-hidden" style={{ height: 12, borderRadius: 999, border: `2.5px solid ${INK}`, background: PAPER }}>
                <div style={{ height: "100%", width: `${Math.min(100, (g.maxPos / g.challenge) * 100)}%`, background: g.maxPos >= g.challenge ? YELLOW : BLUE, transition: "width 0.15s ease-out" }} />
              </div>
              <span className="text-sm font-extrabold" style={{ whiteSpace: "nowrap" }}>{g.maxPos}/{g.challenge}</span>
            </div>

            <div className="board-wrap relative flex min-h-0 w-full flex-1 items-center justify-center py-2">
              {board(true)}
              {g.banner && (
                <div
                  key={g.banner.key}
                  className="anim-banner pointer-events-none absolute z-10 px-4 py-2 font-extrabold"
                  style={{
                    fontSize: g.banner.text.length > 12 ? 20 : 24,
                    lineHeight: 1.2,
                    textAlign: "center",
                    maxWidth: "94%",
                    borderRadius: 14,
                    border: `3px solid ${INK}`,
                    background: g.banner.color,
                    color: g.banner.color === INK || g.banner.color === RED || g.banner.color === BLUE || g.banner.color === GREEN ? PAPER : INK,
                    boxShadow: `0 4px 0 ${INK}`,
                  }}
                  role="status"
                >
                  {g.banner.text}
                </div>
              )}
            </div>

            <div className="flex items-stretch gap-3 pb-1">
              <button
                type="button"
                aria-label="サイコロを止める"
                onClick={stopDice}
                aria-disabled={g.phase !== "rolling"}
                className="grid place-items-center"
                style={{ borderRadius: 14, border: `3px solid ${INK}`, background: g.fever ? YELLOW : PAPER, padding: 6, boxShadow: `0 4px 0 ${INK}` }}
              >
                <div key={g.rolls} className={g.phase === "rolling" ? "anim-dice" : "anim-dice-stop"}>
                  <DiceFace face={g.face} size={76} />
                </div>
              </button>
              <button
                type="button"
                onClick={stopDice}
                aria-disabled={g.phase !== "rolling"}
                className="flex-1 text-3xl font-extrabold"
                style={{
                  borderRadius: 14,
                  border: `3px solid ${INK}`,
                  background: g.phase === "rolling" ? (isTrap(EVENTS[target] ?? "normal") ? INK : RED) : PAPER,
                  color: g.phase === "rolling" ? PAPER : INK,
                  boxShadow: `0 5px 0 ${INK}`,
                  opacity: g.phase === "rolling" ? 1 : 0.6,
                }}
              >
                {g.timeLeft <= 0 ? "おわり！" : g.phase === "rolling" ? (isTrap(EVENTS[target] ?? "normal") ? "罠だ！" : "とめる！") : "すすむ…"}
              </button>
            </div>
            <p className="pb-1 text-center text-sm font-bold">画面のどこを押しても止まるよ</p>

            {paused && (
              <div
                className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 px-6"
                style={{ background: "rgba(255, 246, 227, 0.94)" }}
                onPointerDown={(e) => e.stopPropagation()}
                role="dialog"
                aria-label="一時停止中"
              >
                <p className="text-3xl font-extrabold">一時停止中</p>
                <p className="text-base font-bold">
                  のこり {Math.ceil(g.timeLeft)}びょう・{g.score}てん
                </p>
                <button
                  type="button"
                  data-action="resume"
                  onClick={resumeGame}
                  className="w-full max-w-[320px] text-2xl font-extrabold"
                  style={{ height: 64, borderRadius: 14, border: `3px solid ${INK}`, background: RED, color: PAPER, boxShadow: `0 5px 0 ${INK}` }}
                >
                  つづける
                </button>
                <button
                  type="button"
                  data-action="quit-paused"
                  onClick={quitToTitle}
                  className="w-full max-w-[320px] text-lg font-extrabold"
                  style={{ height: 52, borderRadius: 14, border: `3px solid ${INK}`, background: PAPER, boxShadow: `0 4px 0 ${INK}` }}
                >
                  やめてタイトルへ
                </button>
              </div>
            )}
          </div>
        )}

        {screen === "result" && (
          <div
            className="relative flex min-h-0 flex-1 flex-col items-center overflow-y-auto py-2 text-center"
            style={{ justifyContent: "safe center" }}
          >
            {(rank === "S" || rank === "A" || saved?.isBest) && <Confetti />}
            <p className="text-2xl font-extrabold">おわり！</p>
            <div
              className="anim-rank my-2 grid shrink-0 place-items-center"
              style={{
                width: "min(150px, 16dvh)", height: "min(150px, 16dvh)", borderRadius: 999,
                border: `5px solid ${INK}`,
                background: RANK_COLOR[rank],
                color: rank === "S" ? INK : PAPER,
                boxShadow: `0 6px 0 ${INK}`,
              }}
              aria-label={`ランク ${rank}`}
            >
              <span style={{ fontSize: "min(92px, 10dvh)", fontWeight: 800, lineHeight: 1 }}>{rank}</span>
            </div>
            <p className="font-extrabold" style={{ fontSize: "min(48px, 6dvh)", lineHeight: 1.1 }}>{g.score}<span className="text-2xl">てん</span></p>
            <p
              className="anim-stamp mt-2 px-3 py-1 text-lg font-extrabold"
              style={{ borderRadius: 10, border: `3px solid ${RED}`, color: RED, background: PAPER }}
            >
              {g.maxPos >= g.challenge ? `挑戦状 ${g.challenge}マス 達成！` : `挑戦状まであと ${g.challenge - g.maxPos}マス`}
            </p>
            {saved?.isBest && (
              <p className="mt-2 px-3 py-1 text-lg font-extrabold" style={{ borderRadius: 14, border: `3px solid ${INK}`, background: YELLOW }}>
                ベスト更新！
              </p>
            )}
            {save.isPending && !saved && <p className="mt-2 text-sm font-bold">記録を保存中…</p>}
            {saveError && (
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                <p className="text-sm font-bold">記録を保存できませんでした</p>
                <button
                  type="button"
                  data-action="save-retry"
                  disabled={save.isPending}
                  onClick={() => {
                    const args = lastSaveArgs.current;
                    if (!args) return;
                    setSaveError(false);
                    save.mutate(args);
                  }}
                  className="px-5 py-2 text-base font-extrabold"
                  style={{ borderRadius: 14, border: `3px solid ${INK}`, background: YELLOW, boxShadow: `0 4px 0 ${INK}`, minHeight: 44 }}
                >
                  記録を保存しなおす
                </button>
              </div>
            )}

            <div className="mt-3 grid w-full max-w-[340px] grid-cols-2 gap-2 text-lg font-extrabold">
              <Stat label="到達マス" value={`${g.maxPos}`} />
              <Stat label="しゅう回" value={`${Math.floor(g.maxPos / BOARD)}`} />
              <Stat label="コイン" value={`${g.coins}`} />
              <Stat label="振った回数" value={`${g.rolls}`} />
            </div>
            <p className="mt-2 text-base font-bold">
              ベスト {saved ? saved.bestScore : bestScore ?? g.score}てん
              {best.data && best.data.plays > 0 ? `・${best.data.plays}回プレイ` : ""}
            </p>

            <button
              type="button"
              onClick={startGame}
              className="mt-3 w-full max-w-[340px] shrink-0 text-2xl font-extrabold"
              style={{ height: 60, borderRadius: 14, border: `3px solid ${INK}`, background: RED, color: PAPER, boxShadow: `0 5px 0 ${INK}` }}
            >
              もう一回
            </button>
            <button
              type="button"
              onClick={quitToTitle}
              className="mt-2 w-full max-w-[340px] shrink-0 text-lg font-extrabold"
              style={{ height: 50, borderRadius: 14, border: `3px solid ${INK}`, background: PAPER, boxShadow: `0 4px 0 ${INK}` }}
            >
              タイトルへ
            </button>
            <div className="result-bird anim-bob mt-3 shrink-0">
              <Bird size={56} />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ borderRadius: 14, border: `3px solid ${INK}`, padding: "5px 4px", background: PAPER }}>
      <div className="text-sm font-bold">{label}</div>
      <div className="text-2xl font-extrabold" style={{ lineHeight: 1.15 }}>{value}</div>
    </div>
  );
}

function Confetti() {
  const colors = [BLUE, YELLOW, RED, GREEN];
  const pieces = Array.from({ length: 36 }, (_, i) => ({
    left: (i * 37) % 100,
    delay: (i % 12) * 0.14,
    color: colors[i % 4]!,
    round: i % 3 === 0,
  }));
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      {pieces.map((p, i) => (
        <span
          key={i}
          style={{
            position: "absolute",
            top: 0,
            left: `${p.left}%`,
            width: 10,
            height: 14,
            background: p.color,
            borderRadius: p.round ? 999 : 2,
            animation: `confettiFall 2.6s ease-in ${p.delay}s both`,
          }}
        />
      ))}
    </div>
  );
}

/* ---------- 自己テスト (?selftest) ---------- */
function SelfTest() {
  const tests: [string, boolean][] = [
    ["盤面は30マス", EVENTS.length === BOARD],
    ["スタートは左下", cellXY(0).row === 5 && cellXY(0).col === 0],
    ["5マス目は右端から折り返す", cellXY(5).row === 4 && cellXY(5).col === 4],
    ["最後のマスは左上", cellXY(29).row === 0 && cellXY(29).col === 0],
    ["1周すると0に戻る", squareAt(30) === 0 && squareAt(31) === 1],
    ["マイナス位置も正しく丸める", squareAt(-1) === 29],
    ["着地マス計算", squareAt(28 + 5) === 3],
    ["コインマスがある", EVENTS.filter((e) => e === "coin").length >= 6],
    ["ほしは3マス", EVENTS.filter((e) => e === "star").length === 3],
    ["バナナは2マス", EVENTS.filter((e) => e === "banana").length === 2],
    ["ランクS境界", rankOf(5000) === "S" && rankOf(4999) === "A"],
    ["ランクD境界", rankOf(1199) === "D" && rankOf(1200) === "C"],
    ["目は順番に回る", nextFace(1, false) === 2 && nextFace(6, false) === 1],
    ["フィーバーは3〜6を順に回る", nextFace(2, true) === 3 && nextFace(5, true) === 6 && nextFace(6, true) === 3],
    ["回転速度は狙える範囲", rollInterval(0, false) === 170 && rollInterval(60, false) === 120 && rollInterval(0, true) === 140],
    ["開始直後の誤爆防止", START_LOCK_TICKS >= 4],
    ["二度押し防止は最速の再停止を邪魔しない", RESTOP_LOCK_TICKS * 100 < 70 + 120 + 90 + 100],
    ["3波の境界", waveOf(41) === 1 && waveOf(40) === 2 && waveOf(21) === 2 && waveOf(20) === 3],
    ["ラストは1マス20点・フィーバーで40点", stepPoints(10, false) === 20 && stepPoints(10, true) === 40 && stepPoints(50, false) === 10],
    ["挑戦状はベスト+5・初回は2しゅう", challengeTarget(null) === 60 && challengeTarget(37) === 42],
    ["罠はバナナ", isTrap("banana") && !isTrap("coin") && !isTrap("mystery")],
    ["加速しても狙える下限を割らない", rollInterval(60, false, 3) === 120 && rollInterval(0, false, 2) < rollInterval(0, false, 1)],
  ];
  const passed = tests.filter(([, ok]) => ok).length;
  return (
    <div className="min-h-dvh p-6" style={{ background: PAPER, color: INK }}>
      <h1 className="text-2xl font-extrabold">自己テスト {passed}/{tests.length}</h1>
      <ul className="mt-4 space-y-2 text-lg font-bold">
        {tests.map(([name, ok]) => (
          <li key={name}>{ok ? "○" : "×"} {name}</li>
        ))}
      </ul>
      <p className="mt-4 font-extrabold">{passed === tests.length ? "ぜんぶ合格" : "不合格あり"}</p>
    </div>
  );
}
