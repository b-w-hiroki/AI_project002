import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";
import { AOMARU } from "./aomaru";

type Phase = "title" | "playing" | "result";
type Rank = "S" | "A" | "B" | "C";

interface RunResult {
  finalMs: number;
  rawMs: number;
  penaltyMs: number;
  bonusMs: number;
  mistakes: number;
  maxCombo: number;
  rank: Rank;
  splits: number[];
  board: number[];
  ink: Record<number, number>;
  feathers: number[];
  isNewRecord: boolean;
  isFirstRecord: boolean;
  previousBestMs: number | null;
  bestMs: number | null;
}

interface Floater {
  id: number;
  index: number;
  text: string;
  kind: "penalty" | "bonus";
}

const PENALTY_MS = 1000;
const BONUS_MS = 1000;
const CHAIN_BONUS_AT = 10;
const CHAIN_WINDOW_MS = 1500;
const FEATHER_MIN_CHAIN = 4;

const PAPER = "#f7f1e3";
const INK = "#26221c";
const BLUE = "#2e7cc2";
const BLUE_DEEP = "#1d5f9e";
const YELLOW = "#f2c230";

function rankFor(finalMs: number): Rank {
  if (finalMs <= 18_000) return "S";
  if (finalMs <= 25_000) return "A";
  if (finalMs <= 35_000) return "B";
  return "C";
}

function fmt(ms: number): string {
  return (ms / 1000).toFixed(2);
}

function shuffledBoard(): number[] {
  const nums = Array.from({ length: 25 }, (_, i) => i + 1);
  for (let i = nums.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const a = nums[i] ?? 0;
    nums[i] = nums[j] ?? 0;
    nums[j] = a;
  }
  return nums;
}

/** Trail segment by step time: gold flew, pale blue searched, ink hunted. */
function segmentStyle(ms: number): { color: string; width: number; opacity: number } {
  if (ms <= 550) return { color: "#e0a800", width: 2.2, opacity: 0.95 };
  if (ms <= 1100) return { color: BLUE, width: 1.8, opacity: 0.8 };
  if (ms <= 1800) return { color: "#7fb3dd", width: 1.5, opacity: 0.75 };
  return { color: INK, width: 1.5, opacity: 0.45 };
}

/** Center of a board cell in a 0-100 viewBox. */
function cellCenter(index: number): { x: number; y: number } {
  return { x: ((index % 5) + 0.5) * 20, y: (Math.floor(index / 5) + 0.5) * 20 };
}

function FeatherMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="none">
      <path
        d="M20 4c-6 0-12 4-14 11l-2 5 5-2C16 16 20 10 20 4z"
        fill={YELLOW}
        stroke={INK}
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path d="M5 19C8 13 13 8 19 5" stroke={INK} strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** あおまる基準v2 PNG：タイトル／結果の案内役（盤面の操作には重ねない）。 */
function AomaruGuide({ mood, size = 64 }: { mood: "normal" | "smile" | "worried"; size?: number }) {
  return (
    <img src={AOMARU[mood]} alt="案内役のあおまる" width={size} height={size} draggable={false}
      className="pointer-events-none shrink-0"
      style={{ width: size, height: size, maxWidth: "100%", objectFit: "contain" }} />
  );
}

export function App() {
  const queryClient = useQueryClient();
  const stats = useQuery({ queryKey: ["stats"], queryFn: () => api.getStats({}) });

  const [phase, setPhase] = useState<Phase>("title");
  const [board, setBoard] = useState<number[]>(() => shuffledBoard());
  const [cleared, setCleared] = useState<ReadonlySet<number>>(new Set());
  const [combo, setCombo] = useState(0);
  const [mistakes, setMistakes] = useState(0);
  const [penaltyMs, setPenaltyMs] = useState(0);
  const [bonusMs, setBonusMs] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [lastTapMs, setLastTapMs] = useState<number | null>(null);
  const [ink, setInk] = useState<Record<number, number>>({});
  const [featherTarget, setFeatherTarget] = useState<number | null>(null);
  const [feathersTaken, setFeathersTaken] = useState<ReadonlySet<number>>(new Set());
  const [wrong, setWrong] = useState<{ num: number; key: number } | null>(null);
  const [floaters, setFloaters] = useState<Floater[]>([]);
  const [banner, setBanner] = useState<{ key: number; text: string } | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [paused, setPaused] = useState(false);
  const [soundOn, setSoundOn] = useState<boolean>(() => {
    try {
      return localStorage.getItem("suuji-touch-sound") !== "off";
    } catch {
      return true;
    }
  });

  const startRef = useRef(0);
  const accumulatedRef = useRef(0);
  const tileGuardUntilRef = useRef(0);
  const wrongSeqRef = useRef(0);
  const splitsRef = useRef<number[]>([]);
  const audioRef = useRef<AudioContext | null>(null);
  const floaterIdRef = useRef(0);
  const runSeqRef = useRef(0);
  const finishedRunRef = useRef(0);
  const phaseChangedAtRef = useRef(0);
  const boardRef = useRef<number[]>(board);
  const pendingSaveRef = useRef<{
    runId: number;
    rawMs: number;
    penaltyMs: number;
    bonusMs: number;
    mistakes: number;
    maxCombo: number;
    splits: number[];
  } | null>(null);
  // Synchronous mirror: rapid / two-finger taps can fire before re-render.
  const gameRef = useRef({
    phase: "title" as Phase,
    paused: false,
    cleared: new Set<number>(),
    combo: 0,
    maxCombo: 0,
    mistakes: 0,
    penaltyMs: 0,
    bonusMs: 0,
    lastTapMs: null as number | null,
    ink: {} as Record<number, number>,
    featherTarget: null as number | null,
    feathersTaken: new Set<number>(),
  });

  const next = cleared.size + 1;
  const liveMs = Math.max(0, elapsedMs + penaltyMs - bonusMs);
  const chainAlive =
    phase === "playing" && lastTapMs !== null && elapsedMs - lastTapMs <= CHAIN_WINDOW_MS;
  const liveChain = chainAlive ? combo : 0;
  const chainRatio =
    lastTapMs === null ? 0 : Math.max(0, 1 - (elapsedMs - lastTapMs) / CHAIN_WINDOW_MS);

  function nowElapsedMs(): number {
    return accumulatedRef.current + (performance.now() - startRef.current);
  }

  function pauseGame() {
    const game = gameRef.current;
    if (game.phase !== "playing" || game.paused) return;
    accumulatedRef.current = nowElapsedMs();
    game.paused = true;
    setElapsedMs(accumulatedRef.current);
    setPaused(true);
    phaseChangedAtRef.current = performance.now();
  }

  function resumeGame() {
    const game = gameRef.current;
    if (game.phase !== "playing" || !game.paused) return;
    startRef.current = performance.now();
    game.paused = false;
    setPaused(false);
    phaseChangedAtRef.current = performance.now();
    tileGuardUntilRef.current = performance.now() + 300;
  }

  useEffect(() => {
    if (phase !== "playing" || paused) return;
    const id = window.setInterval(() => setElapsedMs(nowElapsedMs()), 31);
    return () => window.clearInterval(id);
  }, [phase, paused]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) pauseGame();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", pauseGame);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", pauseGame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = useMutation({
    mutationFn: (run: NonNullable<typeof pendingSaveRef.current>) => {
      const { runId: _runId, ...payload } = run;
      return api.saveResult(payload);
    },
    onSuccess: (data, variables) => {
      void queryClient.invalidateQueries({ queryKey: ["stats"] });
      if (variables.runId !== finishedRunRef.current) return;
      setSaveFailed(false);
      setResult((prev) =>
        prev
          ? {
              ...prev,
              finalMs: data.finalMs,
              rank: data.rank,
              isNewRecord: data.isNewRecord,
              isFirstRecord: data.isFirstRecord,
              previousBestMs: data.previousBestMs,
              bestMs: data.bestMs,
            }
          : prev,
      );
    },
    onError: (_error, variables) => {
      if (variables.runId === finishedRunRef.current && gameRef.current.phase === "result") {
        setSaveFailed(true);
      }
    },
  });

  /* ---------- sound ---------- */
  function tone(freq: number, dur: number, type: OscillatorType, delay = 0, slideTo?: number, gain = 0.16) {
    if (!soundOn) return;
    try {
      audioRef.current ??= new AudioContext();
      const ctx = audioRef.current;
      if (ctx.state === "suspended") void ctx.resume();
      const t0 = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
      g.gain.setValueAtTime(gain, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      osc.connect(g).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch {
      /* silent is fine */
    }
  }
  const soundCorrect = (num: number, c: number) => tone(Math.min(500 + num * 20 + c * 12, 1320), 0.12, "sine");
  const soundWrong = () => tone(175, 0.2, "sawtooth", 0, 82, 0.09);
  const soundBonus = () => [880, 1174, 1568].forEach((f, i) => tone(f, 0.16, "triangle", i * 0.07));
  const soundFeather = () => tone(1568, 0.22, "triangle", 0, 2093, 0.12);
  const soundFinish = () => [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.22, "triangle", i * 0.11));
  const soundStart = () => {
    tone(440, 0.12, "triangle");
    tone(660, 0.16, "triangle", 0.09);
  };

  function toggleSound() {
    setSoundOn((prev) => {
      const value = !prev;
      try {
        localStorage.setItem("suuji-touch-sound", value ? "on" : "off");
      } catch {
        /* preference just won't persist */
      }
      return value;
    });
  }

  /* ---------- flow ---------- */
  function resetPlay(nextPhase: Phase) {
    gameRef.current = {
      phase: nextPhase,
      paused: false,
      cleared: new Set(),
      combo: 0,
      maxCombo: 0,
      mistakes: 0,
      penaltyMs: 0,
      bonusMs: 0,
      lastTapMs: null,
      ink: {},
      featherTarget: null,
      feathersTaken: new Set(),
    };
    const fresh = shuffledBoard();
    boardRef.current = fresh;
    setBoard(fresh);
    setCleared(new Set());
    setCombo(0);
    setMistakes(0);
    setPenaltyMs(0);
    setBonusMs(0);
    setElapsedMs(0);
    setLastTapMs(null);
    setInk({});
    setFeatherTarget(null);
    setFeathersTaken(new Set());
    setWrong(null);
    setFloaters([]);
    setBanner(null);
    setPaused(false);
    accumulatedRef.current = 0;
    tileGuardUntilRef.current = 0;
    phaseChangedAtRef.current = performance.now();
    setPhase(nextPhase);
  }

  function start() {
    resetPlay("playing");
    setResult(null);
    setSaveFailed(false);
    finishedRunRef.current = 0;
    pendingSaveRef.current = null;
    splitsRef.current = [];
    runSeqRef.current += 1;
    startRef.current = performance.now();
    soundStart();
  }

  function quitToTitle() {
    resetPlay("title");
    setResult(null);
    setSaveFailed(false);
    finishedRunRef.current = 0;
    pendingSaveRef.current = null;
  }

  function guarded(action: () => void) {
    if (performance.now() - phaseChangedAtRef.current < 300) return;
    action();
  }

  function addFloater(index: number, text: string, kind: Floater["kind"]) {
    floaterIdRef.current += 1;
    const id = floaterIdRef.current;
    setFloaters((prev) => [...prev.slice(-5), { id, index, text, kind }]);
    window.setTimeout(() => setFloaters((prev) => prev.filter((f) => f.id !== id)), 850);
  }

  function showBanner(text: string) {
    const key = performance.now();
    setBanner({ key, text });
    window.setTimeout(() => setBanner((prev) => (prev?.key === key ? null : prev)), 1150);
  }

  function tap(num: number, index: number) {
    const game = gameRef.current;
    if (game.phase !== "playing" || game.paused || game.cleared.has(num)) return;
    if (performance.now() < tileGuardUntilRef.current) return;
    const now = nowElapsedMs();
    const nextNum = game.cleared.size + 1;

    if (num !== nextNum) {
      // Risk wave: +1s, chain cut, feather lost, ink blot stays on the tile.
      game.mistakes += 1;
      game.penaltyMs += PENALTY_MS;
      game.combo = 0;
      game.lastTapMs = null;
      game.ink = { ...game.ink, [num]: (game.ink[num] ?? 0) + 1 };
      const lostFeather = game.featherTarget !== null;
      game.featherTarget = null;
      setMistakes(game.mistakes);
      setPenaltyMs(game.penaltyMs);
      setCombo(0);
      setLastTapMs(null);
      setInk(game.ink);
      setFeatherTarget(null);
      wrongSeqRef.current += 1;
      const wrongKey = wrongSeqRef.current;
      setWrong({ num, key: wrongKey });
      window.setTimeout(() => setWrong((prev) => (prev?.key === wrongKey ? null : prev)), 420);
      addFloater(index, "+1秒", "penalty");
      if (lostFeather) showBanner("羽根が消えた…");
      soundWrong();
      navigator.vibrate?.(45);
      return;
    }

    // Time wave: the chain only lives inside a shrinking window.
    const inWindow = game.lastTapMs !== null && now - game.lastTapMs <= CHAIN_WINDOW_MS;
    const newCombo = inWindow ? game.combo + 1 : 1;
    const newMaxCombo = Math.max(game.maxCombo, newCombo);
    const newCleared = new Set(game.cleared);
    newCleared.add(num);
    game.cleared = newCleared;
    game.combo = newCombo;
    game.maxCombo = newMaxCombo;
    game.lastTapMs = now;
    splitsRef.current = [...splitsRef.current, Math.round(now)];
    setCleared(newCleared);
    setCombo(newCombo);
    setLastTapMs(now);
    setElapsedMs(now);
    soundCorrect(num, newCombo);

    let gained = 0;
    if (newCombo === CHAIN_BONUS_AT) {
      gained += BONUS_MS;
      showBanner("10つながり！-1秒");
      soundBonus();
      navigator.vibrate?.([30, 40, 30]);
    }

    // Surprise wave: a yellow feather lands ahead, twice a run. Reach it
    // while the chain is hot (≥4) for -1s; arrive cold and it fades.
    if (game.featherTarget === num) {
      game.featherTarget = null;
      setFeatherTarget(null);
      if (newCombo >= FEATHER_MIN_CHAIN) {
        gained += BONUS_MS;
        game.feathersTaken = new Set(game.feathersTaken).add(num);
        setFeathersTaken(game.feathersTaken);
        showBanner("羽根ゲット！-1秒");
        soundFeather();
        navigator.vibrate?.([25, 35, 55]);
      } else {
        showBanner("羽根が逃げた…");
      }
    }
    if (num === 6 || num === 15) {
      const target = num === 6 ? 11 + Math.floor(Math.random() * 4) : 20 + Math.floor(Math.random() * 4);
      game.featherTarget = target;
      setFeatherTarget(target);
      if (gained === 0) showBanner(`羽根は ${target}`);
      soundFeather();
    }

    if (gained > 0) {
      game.bonusMs += gained;
      setBonusMs(game.bonusMs);
      addFloater(index, `-${gained / 1000}秒`, "bonus");
    }

    if (num === 25) {
      const rawMs = Math.round(now);
      const finalMs = Math.max(1, rawMs + game.penaltyMs - game.bonusMs);
      const run: RunResult = {
        finalMs,
        rawMs,
        penaltyMs: game.penaltyMs,
        bonusMs: game.bonusMs,
        mistakes: game.mistakes,
        maxCombo: newMaxCombo,
        rank: rankFor(finalMs),
        splits: splitsRef.current,
        board: boardRef.current,
        ink: game.ink,
        feathers: [...game.feathersTaken],
        isNewRecord: false,
        isFirstRecord: false,
        previousBestMs: stats.data?.bestMs ?? null,
        bestMs: stats.data?.bestMs ?? null,
      };
      game.phase = "result";
      phaseChangedAtRef.current = performance.now();
      setResult(run);
      setPhase("result");
      soundFinish();
      navigator.vibrate?.([40, 60, 90]);
      finishedRunRef.current = runSeqRef.current;
      pendingSaveRef.current = {
        runId: runSeqRef.current,
        rawMs,
        penaltyMs: game.penaltyMs,
        bonusMs: game.bonusMs,
        mistakes: game.mistakes,
        maxCombo: newMaxCombo,
        splits: splitsRef.current,
      };
      save.mutate(pendingSaveRef.current);
    }
  }

  const bestMs = result?.bestMs ?? stats.data?.bestMs ?? null;
  const intervals = useMemo(() => {
    if (!result) return [];
    return result.splits.map((s, i) => s - (i === 0 ? 0 : (result.splits[i - 1] ?? 0)));
  }, [result]);
  const maxInterval = Math.max(1, ...intervals);
  const minInterval = intervals.length ? Math.min(...intervals) : 0;

  // The trail that stays on the board, coloured by each step's time.
  const trailSegments = useMemo(() => {
    const segs: { x1: number; y1: number; x2: number; y2: number; ms: number }[] = [];
    for (let n = 1; n < 25; n++) {
      if (!cleared.has(n) || !cleared.has(n + 1)) break;
      const a = cellCenter(board.indexOf(n));
      const b = cellCenter(board.indexOf(n + 1));
      const ms = (splitsRef.current[n] ?? 0) - (splitsRef.current[n - 1] ?? 0);
      segs.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, ms });
    }
    return segs;
  }, [board, cleared]);

  const resultSegments = useMemo(() => {
    if (!result) return [];
    return Array.from({ length: 24 }, (_, i) => {
      const a = cellCenter(result.board.indexOf(i + 1));
      const b = cellCenter(result.board.indexOf(i + 2));
      return { x1: a.x, y1: a.y, x2: b.x, y2: b.y, ms: (result.splits[i + 1] ?? 0) - (result.splits[i] ?? 0) };
    });
  }, [result]);
  const slowestStep = intervals.indexOf(maxInterval); // destination = index + 1
  const fastestStep = intervals.indexOf(minInterval);

  const pill =
    "rounded-full border-2 border-[#26221c]/15 bg-[#fffdf7] px-3 py-1.5 text-sm font-bold text-[#26221c]";

  return (
    <OneScreen maxWidth="30rem" className="px-4 pt-safe" >
      <div className="flex h-11 items-center justify-between">
        <p className={pill}>
          ベスト <span style={{ color: BLUE_DEEP }}>{bestMs !== null ? `${fmt(bestMs)}秒` : "—"}</span>
          {stats.data && stats.data.plays > 0 && (
            <span className="ml-2 text-xs font-normal text-[#6f6a5e]">{stats.data.plays}回</span>
          )}
        </p>
        <button
          type="button"
          onClick={toggleSound}
          aria-pressed={soundOn}
          aria-label={soundOn ? "音をオフにする" : "音をオンにする"}
          className={`${pill} flex items-center gap-1.5 active:scale-95`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" />
            {soundOn ? (
              <path d="M16 9c1.2 1.6 1.2 4.4 0 6M18.5 6.5c2.4 3.2 2.4 7.8 0 11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            ) : (
              <path d="M16 9l6 6M22 9l-6 6" stroke={INK} strokeWidth="2" strokeLinecap="round" />
            )}
          </svg>
          音 {soundOn ? "ON" : "OFF"}
        </button>
      </div>

      <OneScreen.Fill scroll className="flex justify-center py-2">
        <div
          className="my-auto shrink-0 rounded-[24px] border-2 border-[#26221c]/10 bg-[#fffdf7] p-3 shadow-[0_10px_28px_rgba(38,34,28,0.14)] [container-type:inline-size]"
          style={{ width: "min(100%, 440px, max(220px, calc(100dvh - 280px)))" }}
        >
          {/* HUD */}
          <div className="grid grid-cols-3 items-end px-1 pb-1" style={{ color: INK }}>
            <div>
              <p className="text-xs font-bold text-[#6f6a5e]">つぎ</p>
              <p
                key={phase === "playing" ? next : phase}
                className={`text-[clamp(20px,8.5cqw,36px)] leading-none font-black ${phase === "playing" ? "anim-next-pulse inline-block" : ""}`}
                style={{ color: phase === "playing" ? BLUE_DEEP : INK }}
              >
                {phase === "playing" ? next : phase === "result" ? "完" : "1→25"}
              </p>
            </div>
            <div className="text-center">
              <p className="text-xs font-bold text-[#6f6a5e]">タイム（秒）</p>
              <p className={`leading-none font-black whitespace-nowrap ${(phase === "result" && result ? result.finalMs : liveMs) >= 100_000 ? "text-[clamp(16px,6cqw,24px)]" : "text-[clamp(20px,8.5cqw,36px)]"}`}>
                {phase === "title" ? "0.00" : fmt(phase === "result" && result ? result.finalMs : liveMs)}
              </p>
            </div>
            <div className="text-right">
              <p className="text-xs font-bold text-[#6f6a5e]">つながり</p>
              <p
                className="text-[clamp(20px,8.5cqw,36px)] leading-none font-black"
                style={{ color: liveChain >= FEATHER_MIN_CHAIN ? BLUE_DEEP : INK, opacity: phase === "playing" && !chainAlive && combo > 0 ? 0.35 : 1 }}
              >
                {phase === "result" && result ? result.maxCombo : liveChain}
                <span className="text-base font-bold text-[#6f6a5e]"> 連</span>
              </p>
            </div>
          </div>

          {/* progress + chain window */}
          <div className="px-1 pt-1 pb-2">
            <div className="h-2 overflow-hidden rounded-full bg-[#26221c]/10" aria-hidden="true">
              <div
                className="h-full rounded-full transition-[width] duration-200"
                style={{ width: `${(cleared.size / 25) * 100}%`, backgroundColor: BLUE }}
              />
            </div>
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-[#26221c]/8" aria-hidden="true">
              <div
                className="h-full rounded-full"
                style={{ width: `${phase === "playing" ? chainRatio * 100 : 0}%`, backgroundColor: liveChain >= FEATHER_MIN_CHAIN ? "#e0a800" : "#7fb3dd" }}
              />
            </div>
            <div className="flex h-5 items-center justify-between pt-1 text-xs font-bold text-[#6f6a5e]">
              <span>ミス {mistakes}回{mistakes > 0 ? `（+${mistakes}秒）` : ""}</span>
              <span className="flex items-center gap-1">
                {featherTarget !== null && phase === "playing" ? (
                  <>
                    <FeatherMark className="h-4 w-4" />
                    <span style={{ color: INK }}>{featherTarget}を{FEATHER_MIN_CHAIN}連で -1秒</span>
                  </>
                ) : bonusMs > 0 ? (
                  <span style={{ color: BLUE_DEEP }}>ボーナス -{bonusMs / 1000}秒</span>
                ) : (
                  "速く繋ぐと軌跡が伸びる"
                )}
              </span>
            </div>
          </div>

          <div className="relative aspect-square w-full">
            {phase === "playing" && (
              <>
                <div
                  key={board.join("-")}
                  className="anim-board-in grid h-full grid-cols-5 gap-1.5"
                  onContextMenu={(e) => e.preventDefault()}
                >
                  {board.map((num, index) => {
                    const done = cleared.has(num);
                    const isWrong = wrong?.num === num;
                    const isFeather = featherTarget === num;
                    const taken = feathersTaken.has(num);
                    const blots = ink[num] ?? 0;
                    const isLast = done && num === cleared.size;
                    return (
                      <button
                        key={isWrong ? `${num}-${wrong.key}` : num}
                        type="button"
                        disabled={done}
                        onPointerDown={(e) => {
                          if (e.button > 0) return;
                          tap(num, index);
                        }}
                        onClick={(e) => {
                          if (e.detail === 0) tap(num, index);
                        }}
                        aria-label={done ? `${num}（済み）` : isFeather ? `数字 ${num}（黄の羽根）` : `数字 ${num}`}
                        className={`relative flex touch-none items-center justify-center rounded-2xl border-2 font-black select-none [-webkit-touch-callout:none] ${
                          done ? "anim-tile-pop" : "shadow-[0_3px_0_rgba(38,34,28,0.25)] transition-transform active:translate-y-0.5 active:scale-95 active:shadow-none"
                        } ${isWrong ? "anim-tile-shake" : ""} ${isFeather && !done ? "anim-feather-tile" : ""}`}
                        style={{
                          backgroundColor: taken ? YELLOW : done ? "#dcecf8" : isWrong ? INK : "#fffdf7",
                          borderColor: isLast ? YELLOW : done ? BLUE : isFeather ? YELLOW : "rgba(38,34,28,0.18)",
                          borderWidth: isLast || isFeather ? 3 : 2,
                          color: isWrong ? PAPER : done ? BLUE_DEEP : INK,
                          fontSize: done ? "clamp(13px,5.5cqw,22px)" : "clamp(16px,7cqw,30px)",
                        }}
                      >
                        {num}
                        {isFeather && <FeatherMark className="anim-feather-float pointer-events-none absolute -top-1.5 -right-1.5 h-6 w-6 drop-shadow" />}
                        {blots > 0 && (
                          <span aria-hidden="true" className="pointer-events-none absolute bottom-1 left-1 flex gap-0.5">
                            {Array.from({ length: Math.min(blots, 3) }, (_, i) => (
                              <span key={i} className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: INK, opacity: 0.75 }} />
                            ))}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
                {/* the trail stays on the board */}
                {trailSegments.length > 0 && (
                  <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 z-[5] h-full w-full" aria-hidden="true">
                    {trailSegments.map((seg, i) => {
                      const st = segmentStyle(seg.ms);
                      return <line key={i} x1={seg.x1} y1={seg.y1} x2={seg.x2} y2={seg.y2} stroke={st.color} strokeWidth={st.width} strokeLinecap="round" opacity={st.opacity} />;
                    })}
                  </svg>
                )}
                {cleared.size > 0 && (() => {
                  const c = cellCenter(board.indexOf(cleared.size));
                  return (
                    <span
                      key={cleared.size}
                      aria-hidden="true"
                      className="anim-ripple pointer-events-none absolute z-[6] aspect-square w-[17%] -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px]"
                      style={{ left: `${c.x}%`, top: `${c.y}%`, borderColor: "#e0a800" }}
                    />
                  );
                })()}
              </>
            )}

            {phase === "title" && (
              <div className="anim-board-in relative flex h-full flex-col items-center justify-center overflow-hidden rounded-3xl px-5 text-center" style={{ backgroundColor: PAPER, color: INK }}>
                <svg viewBox="0 0 100 46" className="pointer-events-none absolute top-0 left-1/2 w-3/5 -translate-x-1/2 opacity-70" aria-hidden="true">
                  <polyline points="6,38 26,14 46,30 66,8 88,24" fill="none" stroke={BLUE} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                  {[[6, 38], [26, 14], [46, 30], [66, 8], [88, 24]].map(([x, y], i) => (
                    <circle key={i} cx={x} cy={y} r={i === 4 ? 4 : 3} fill={i === 4 ? YELLOW : "#fffdf7"} stroke={i === 4 ? INK : BLUE} strokeWidth="1.6" />
                  ))}
                </svg>
                <p className="mt-16 text-[clamp(24px,10cqw,42px)] leading-tight font-black tracking-tight whitespace-nowrap">
                  すうじ<span style={{ color: BLUE }}>タッチ</span>25
                </p>
                <div className="mt-1 flex justify-center"><AomaruGuide mood="normal" size={60} /></div>
                <p className="mt-1 text-base font-bold">1→25を速く繋ぐほど、青い軌跡が盤面に残る。</p>
                <div className="mt-5 space-y-2 text-sm font-bold">
                  <p className="rounded-full bg-[#fffdf7] px-4 py-1.5 ring-2 ring-[#26221c]/10">
                    ミスは +1秒・つながりが切れる
                  </p>
                  <p className="flex items-center justify-center gap-1.5 rounded-full bg-[#fffdf7] px-4 py-1.5 ring-2 ring-[#26221c]/10">
                    <FeatherMark className="h-5 w-5" /> 黄の羽根を4連以上で取ると -1秒
                  </p>
                </div>
                <p className="mt-3 text-xs font-bold text-[#6f6a5e]">S：18秒以内　A：25秒以内　B：35秒以内</p>
              </div>
            )}

            {phase === "result" && result && (
              <div className="anim-board-in relative flex h-full flex-col overflow-hidden rounded-3xl px-4 py-3" style={{ backgroundColor: PAPER, color: INK }}>
                {(result.isNewRecord || result.isFirstRecord) &&
                  Array.from({ length: 18 }, (_, i) => (
                    <span
                      key={i}
                      aria-hidden="true"
                      className="confetti-piece pointer-events-none absolute top-0 h-2.5 w-1.5 rounded-sm"
                      style={{ left: `${(i * 53) % 100}%`, backgroundColor: [BLUE, YELLOW, "#7fb3dd"][i % 3], animationDelay: `${(i % 7) * 120}ms` }}
                    />
                  ))}
                <div className="flex items-center gap-3">
                  {/* your trail, kept as the symbol of the run */}
                  <div className="relative aspect-square w-[38%] shrink-0" role="img" aria-label="今回の軌跡">
                    <div className="grid h-full grid-cols-5 gap-[3px]">
                      {result.board.map((num) => (
                        <span
                          key={num}
                          className="relative flex items-center justify-center rounded-md text-[10px] font-black"
                          style={{
                            backgroundColor: result.feathers.includes(num) ? YELLOW : "#dcecf8",
                            color: BLUE_DEEP,
                          }}
                        >
                          {num}
                          {(result.ink[num] ?? 0) > 0 && (
                            <span aria-hidden="true" className="absolute bottom-[2px] left-[2px] h-1 w-1 rounded-full" style={{ backgroundColor: INK }} />
                          )}
                        </span>
                      ))}
                    </div>
                    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
                      {resultSegments.map((seg, i) => {
                        const st = segmentStyle(seg.ms);
                        return <line key={i} x1={seg.x1} y1={seg.y1} x2={seg.x2} y2={seg.y2} stroke={st.color} strokeWidth={st.width + 0.4} strokeLinecap="round" opacity={st.opacity} />;
                      })}
                      {slowestStep >= 0 && (() => { const c = cellCenter(result.board.indexOf(slowestStep + 1)); return <circle cx={c.x} cy={c.y} r="6" fill="none" stroke={INK} strokeWidth="1.8" />; })()}
                      {fastestStep >= 0 && (() => { const c = cellCenter(result.board.indexOf(fastestStep + 1)); return <circle cx={c.x} cy={c.y} r="3" fill={YELLOW} stroke={INK} strokeWidth="1" />; })()}
                    </svg>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className="anim-rank-stamp flex h-14 w-14 shrink-0 items-center justify-center rounded-full border-4 text-4xl font-black"
                        style={{ borderColor: YELLOW, color: BLUE_DEEP, backgroundColor: "#fffdf7" }}
                      >
                        {result.rank}
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#6f6a5e]">
                          {result.isNewRecord ? "新記録！" : result.isFirstRecord ? "初記録！" : `ベスト ${result.bestMs !== null ? `${fmt(result.bestMs)}秒` : "—"}`}
                        </p>
                        <p className={`leading-none font-black whitespace-nowrap ${result.finalMs >= 100_000 ? "text-[clamp(20px,7cqw,28px)]" : "text-[clamp(26px,9.5cqw,40px)]"}`}>
                          {fmt(result.finalMs)}<span className="text-lg">秒</span>
                        </p>
                      </div>
                    </div>
                    <div className="mt-1 flex items-center gap-2"><AomaruGuide mood={result.rank === "S" || result.rank === "A" ? "smile" : result.rank === "C" ? "worried" : "normal"} size={40} /><p className="text-xs font-bold text-[#6f6a5e]">最大{result.maxCombo}連・ミス{result.mistakes}回・羽根{result.feathers.length}枚</p></div>
                    <p className="text-xs font-bold text-[#6f6a5e]">
                      実{fmt(result.rawMs)}秒 ＋{fmt(result.penaltyMs)} －{fmt(result.bonusMs)}
                    </p>
                    <p className="text-xs font-bold text-[#6f6a5e]">軌跡：金＝速い・墨丸＝一番迷った</p>
                  </div>
                </div>

                <div className="mt-3 flex min-h-0 flex-1 flex-col">
                  <div className="flex items-baseline justify-between">
                    <p className="text-xs font-bold text-[#6f6a5e]">1タップごとの時間</p>
                    <p className="text-xs font-bold text-[#6f6a5e]">
                      最速 <span style={{ color: BLUE_DEEP }}>{fmt(minInterval)}秒</span>／最遅 {fmt(maxInterval)}秒
                    </p>
                  </div>
                  <div className="mt-1 flex min-h-0 flex-1 items-end gap-[3px]" role="img" aria-label={`1タップごとの時間のグラフ。最速${fmt(minInterval)}秒、最遅${fmt(maxInterval)}秒`}>
                    {intervals.map((ms, i) => (
                      <div
                        key={i}
                        className="min-w-0 flex-1 rounded-t-sm"
                        style={{
                          height: `${Math.max(6, (ms / maxInterval) * 100)}%`,
                          backgroundColor: ms === maxInterval ? INK : ms === minInterval ? YELLOW : BLUE,
                          opacity: ms === maxInterval ? 0.55 : 1,
                        }}
                      />
                    ))}
                  </div>
                  <div className="flex justify-between pt-1 text-xs font-bold text-[#6f6a5e]">
                    <span>1</span><span>13</span><span>25</span>
                  </div>
                </div>
                {saveFailed && (
                  <div role="status" className="flex items-center justify-center gap-2 pt-1">
                    <p className="text-xs font-bold">ベストの保存に失敗しました</p>
                    <button
                      type="button"
                      disabled={save.isPending}
                      onClick={() => {
                        if (pendingSaveRef.current) save.mutate(pendingSaveRef.current);
                      }}
                      className="rounded-full px-3 py-1 text-xs font-black text-white active:scale-95 disabled:opacity-50"
                      style={{ backgroundColor: BLUE }}
                    >
                      {save.isPending ? "保存中…" : "保存し直す"}
                    </button>
                  </div>
                )}
              </div>
            )}

            {phase === "playing" && paused && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 rounded-3xl px-5 text-center" style={{ backgroundColor: "rgba(247,241,227,0.97)", color: INK }}>
                <p className="text-3xl font-black">一時停止中</p>
                <p className="text-sm font-bold text-[#6f6a5e]">つぎは {next}・タイム {fmt(liveMs)}秒</p>
                <button type="button" onClick={() => guarded(resumeGame)} className="mt-2 h-14 w-52 max-w-full rounded-full text-xl font-black whitespace-nowrap text-white shadow-[0_6px_0_#1d5f9e] transition-transform select-none [-webkit-touch-callout:none] active:translate-y-1 active:shadow-none" style={{ backgroundColor: BLUE }}>
                  再開する
                </button>
                <button type="button" onClick={() => guarded(start)} className="h-12 w-52 max-w-full rounded-full bg-[#fffdf7] text-base font-black whitespace-nowrap ring-2 ring-[#26221c]/15 select-none [-webkit-touch-callout:none] active:scale-95">
                  最初から
                </button>
                <button type="button" onClick={() => guarded(quitToTitle)} className="h-12 w-52 max-w-full rounded-full bg-[#fffdf7] text-base font-black whitespace-nowrap ring-2 ring-[#26221c]/15 select-none [-webkit-touch-callout:none] active:scale-95">
                  タイトルへ
                </button>
              </div>
            )}

            {floaters.map((f) => (
              <span
                key={f.id}
                aria-hidden="true"
                className="anim-float-up pointer-events-none absolute z-10 -translate-x-1/2 rounded-full px-2 py-0.5 text-sm font-black"
                style={{
                  left: `${((f.index % 5) + 0.5) * 20}%`,
                  top: `${Math.floor(f.index / 5) * 20 + 2}%`,
                  backgroundColor: f.kind === "penalty" ? INK : YELLOW,
                  color: f.kind === "penalty" ? PAPER : INK,
                }}
              >
                {f.text}
              </span>
            ))}
            {banner && phase === "playing" && (
              <div key={banner.key} role="status" className="anim-banner-top pointer-events-none absolute inset-x-0 top-1.5 z-10 flex justify-center">
                <span className="rounded-full px-4 py-1.5 text-[clamp(15px,5.5cqw,22px)] font-black whitespace-nowrap shadow-[0_6px_18px_rgba(38,34,28,0.25)]" style={{ backgroundColor: YELLOW, color: INK }}>
                  {banner.text}
                </span>
              </div>
            )}
          </div>
        </div>
      </OneScreen.Fill>

      <div className="pb-safe select-none [-webkit-touch-callout:none]" onContextMenu={(e) => e.preventDefault()}>
        <div className="flex gap-2">
          {phase === "title" && (
            <button type="button" onClick={() => guarded(start)} className="h-14 flex-1 rounded-full text-2xl font-black text-white shadow-[0_6px_0_#1d5f9e] transition-transform active:translate-y-1 active:shadow-none" style={{ backgroundColor: BLUE }}>
              スタート
            </button>
          )}
          {phase === "playing" && (
            <>
              <button type="button" onClick={() => guarded(quitToTitle)} className="h-14 min-w-0 flex-1 rounded-full bg-[#fffdf7] text-lg font-black whitespace-nowrap ring-2 ring-[#26221c]/15 active:scale-95" style={{ color: INK }}>
                やめる
              </button>
              <button type="button" onClick={() => guarded(paused ? resumeGame : pauseGame)} aria-pressed={paused} className="h-14 min-w-0 flex-1 rounded-full bg-[#fffdf7] text-lg font-black whitespace-nowrap ring-2 ring-[#26221c]/15 active:scale-95" style={{ color: INK }}>
                {paused ? "再開" : "一時停止"}
              </button>
              <button type="button" onClick={() => guarded(start)} className="h-14 min-w-0 flex-1 rounded-full bg-[#fffdf7] text-lg font-black whitespace-nowrap ring-2 ring-[#26221c]/15 active:scale-95" style={{ color: INK }}>
                最初から
              </button>
            </>
          )}
          {phase === "result" && (
            <>
              <button type="button" onClick={() => guarded(quitToTitle)} className="h-14 flex-1 rounded-full bg-[#fffdf7] text-lg font-black ring-2 ring-[#26221c]/15 active:scale-95" style={{ color: INK }}>
                タイトルへ
              </button>
              <button type="button" onClick={() => guarded(start)} className="h-14 flex-[2] rounded-full text-2xl font-black text-white shadow-[0_6px_0_#1d5f9e] transition-transform active:translate-y-1 active:shadow-none" style={{ backgroundColor: BLUE }}>
                もう一回
              </button>
            </>
          )}
        </div>
      </div>
    </OneScreen>
  );
}
