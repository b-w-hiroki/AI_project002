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
/* あおまる基準v2（ゲーム色 #3f9fd8）透過PNGをbase64埋め込み。外部リクエストなし。 */
const AOMARU = {
  side: "data:image/png;base64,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",
} as const;

function Bird({ size = 44, hopKey = 0, hopping = false }: { size?: number | string; hopKey?: number; hopping?: boolean }) {
  return (
    <img
      key={hopKey}
      src={AOMARU.side}
      alt="青い鳥"
      draggable={false}
      className={hopping ? "anim-hop" : undefined}
      style={{ width: size, height: size, objectFit: "contain", display: "block" }}
    />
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
