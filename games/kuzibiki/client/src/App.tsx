import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";

/* ============ 純粋ロジック（じぶんテスト対象） ============
   フック「引き直しは有料」：はずした直後に、あきらめるか
   点を払って引き直すかの2択。価格は同ラウンド内で値上がりし、
   引き直すと連続倍率はリセットされる。 */

const STICKS = 6;
const GAME_SECONDS = 60;
const SOUND_KEY = "gameharness.kuzibiki.sound";
const REDRAW_PRICES = [50, 80, 120, 180, 260];

type Rank = "S" | "A" | "B" | "C" | "D";

function rankOf(score: number): Rank {
  if (score >= 1800) return "S";
  if (score >= 1300) return "A";
  if (score >= 900) return "B";
  if (score >= 500) return "C";
  return "D";
}

const NEXT_RANK: Record<Rank, [number, Rank] | null> = {
  D: [500, "C"],
  C: [900, "B"],
  B: [1300, "A"],
  A: [1800, "S"],
  S: null,
};

/** n = このラウンドで既に引き直した回数。半額タイムは半額（端数切り上げ） */
function redrawPrice(n: number, half: boolean): number {
  const base = REDRAW_PRICES[Math.min(n, REDRAW_PRICES.length - 1)] ?? 260;
  return half ? Math.round(base * 0.5) : base;
}

/** combo = この当たりの前の連続数。金のくじ3倍、ラスト15秒1.5倍 */
function pointsFor(combo: number, gold: boolean, lastSpurt: boolean): number {
  return Math.round((100 + Math.min(combo, 5) * 20) * (gold ? 3 : 1) * (lastSpurt ? 1.5 : 1));
}

function difficulty(elapsedSec: number): { swaps: number; swapMs: number; showMs: number } {
  if (elapsedSec < 20) return { swaps: 3, swapMs: 340, showMs: 950 };
  if (elapsedSec < 40) return { swaps: 4, swapMs: 280, showMs: 800 };
  return { swaps: 5, swapMs: 230, showMs: 650 };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Swap = [number, number];

function makeSwaps(rng: () => number, count: number): Swap[] {
  const swaps: Swap[] = [];
  let prev = "";
  while (swaps.length < count) {
    const a = Math.floor(rng() * STICKS);
    let b = Math.floor(rng() * STICKS);
    if (b === a) b = (b + 1 + Math.floor(rng() * (STICKS - 1))) % STICKS;
    const key = `${Math.min(a, b)}-${Math.max(a, b)}`;
    if (key === prev) continue; // 同じ入れ替えの連続は無意味なので避ける
    prev = key;
    swaps.push([a, b]);
  }
  return swaps;
}

const MISS_LINES = [
  "はずれ！でも飴ちゃん +10点",
  "おしい！店主は見てたよ",
  "はずれ…引き直す？有料だよ",
  "その棒、昨日もはずれだった",
];

function runSelfTest(): { label: string; ok: boolean }[] {
  const t: { label: string; ok: boolean }[] = [];
  const ok = (label: string, cond: boolean) => t.push({ label, ok: cond });
  ok(
    "引き直し価格が値上がり",
    redrawPrice(0, false) === 50 && redrawPrice(1, false) === 80 &&
      redrawPrice(2, false) === 120 && redrawPrice(3, false) === 180 &&
      redrawPrice(9, false) === 260,
  );
  ok("半額タイム", redrawPrice(0, true) === 25 && redrawPrice(1, true) === 40);
  ok(
    "金のくじ3倍・ラスト1.5倍",
    pointsFor(0, true, false) === 300 && pointsFor(0, false, true) === 150 &&
      pointsFor(5, false, false) === 200,
  );
  ok(
    "ランクとあと◯点",
    rankOf(1800) === "S" && rankOf(499) === "D" && NEXT_RANK.B?.[0] === 1300,
  );
  const swaps = makeSwaps(mulberry32(7), 30);
  const order = [0, 1, 2, 3, 4, 5];
  for (const [a, b] of swaps) {
    const va = order[a] ?? 0;
    order[a] = order[b] ?? 0;
    order[b] = va;
  }
  ok("まぜても6本のまま", [...order].sort((x, y) => x - y).join(",") === "0,1,2,3,4,5");
  ok("制限時間60秒", GAME_SECONDS === 60);
  return t;
}

/* ============ 絵：あおまる（青い鳥の店員） ============ */

function Bird({ size = 104, hop = false }: { size?: number; hop?: boolean }) {
  return (
    <svg
      className="kuji-bird"
      width={size}
      height={size}
      viewBox="0 0 120 120"
      role="img"
      aria-label="青い鳥の店員あおまる"
      style={{
        width: "100%",
        height: "auto",
        display: "block",
        transition: "transform 0.25s ease",
        transform: hop ? "translateY(-12px) rotate(-4deg)" : "none",
      }}
    >
      <path d="M24 72q-14 4-16 16 12 2 20-6M96 72q14 4 16 16-12 2-20-6" fill="var(--blue2)" stroke="var(--ink)" strokeWidth="3" strokeLinejoin="round" />
      <ellipse cx="60" cy="68" rx="38" ry="34" fill="var(--blue)" stroke="var(--ink)" strokeWidth="3" />
      <ellipse cx="60" cy="80" rx="21" ry="18" fill="var(--paper)" />
      <circle cx="47" cy="58" r="5" fill="var(--ink)" />
      <circle cx="73" cy="58" r="5" fill="var(--ink)" />
      <path d="M52 68h16l-8 9z" fill="var(--yellow)" stroke="var(--ink)" strokeWidth="2" strokeLinejoin="round" />
      <path d="M48 36q4-14 14-16M62 34q8-12 18-12" stroke="var(--blue2)" strokeWidth="5" fill="none" strokeLinecap="round" />
    </svg>
  );
}

/* ============ 本体 ============ */

type Screen = "title" | "play" | "result";
type Phase = "idle" | "show" | "shuffle" | "pick" | "choice" | "reveal";

interface GameState {
  screen: Screen;
  phase: Phase;
  paused: boolean;
  score: number;
  combo: number;
  bestCombo: number;
  timeLeftMs: number;
  order: number[]; // order[pos] = stickId
  atari: number; // stickId
  gold: boolean;
  half: boolean;
  halfUsed: boolean;
  redraws: number; // このラウンドの引き直し回数
  totalRedraws: number;
  hits: number;
  misses: number;
  picked: Set<number>; // stickId
  phaseT: number;
  swaps: Swap[];
  swapIdx: number;
  swapMs: number;
  locked: boolean;
  lastAnnounced: boolean;
  msg: string;
  sub: string;
  float: { text: string; color: string; key: number } | null;
  hop: boolean;
  sound: boolean;
  runId: number;
}

function readSound(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) !== "0";
  } catch {
    return true;
  }
}

declare global {
  interface Window {
    __GAME__?: unknown;
  }
}

export function App() {
  const queryClient = useQueryClient();
  const [isNewBest, setIsNewBest] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [copyLabel, setCopyLabel] = useState("挑戦状をコピー");
  const best = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const savedRunRef = useRef(-1);
  const save = useMutation({
    mutationFn: (args: { score: number; hits: number; rank: Rank; runId: number }) =>
      api.saveResult({ score: args.score, hits: args.hits, rank: args.rank }),
    onSuccess: (r, args) => {
      if (args.runId === savedRunRef.current) {
        setIsNewBest(r.isNewBest);
        setSaveFailed(false);
      }
      queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: (_e, args) => {
      if (args.runId === savedRunRef.current) setSaveFailed(true);
    },
  });
  const saveMutate = save.mutate;

  const [, force] = useReducer((x: number) => x + 1, 0);
  const renderGame = useCallback(() => force(), []);

  const stateRef = useRef<GameState>({
    screen: "title",
    phase: "idle",
    paused: false,
    score: 0,
    combo: 0,
    bestCombo: 0,
    timeLeftMs: GAME_SECONDS * 1000,
    order: [0, 1, 2, 3, 4, 5],
    atari: 2,
    gold: false,
    half: false,
    halfUsed: false,
    redraws: 0,
    totalRedraws: 0,
    hits: 0,
    misses: 0,
    picked: new Set(),
    phaseT: 0,
    swaps: [],
    swapIdx: 0,
    swapMs: 340,
    locked: false,
    lastAnnounced: false,
    msg: "あたりを おぼえて！",
    sub: "",
    float: null,
    hop: false,
    sound: readSound(),
    runId: 0,
  });
  const S = stateRef.current;
  const audioRef = useRef<AudioContext | null>(null);
  const floatTimerRef = useRef<number | null>(null);
  const hopTimerRef = useRef<number | null>(null);

  const beep = useCallback(
    (freq: number, dur = 0.09, type: OscillatorType = "sine") => {
      if (!stateRef.current.sound) return;
      try {
        audioRef.current ??= new AudioContext();
        const ctx = audioRef.current;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.12, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
        osc.connect(gain).connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + dur);
      } catch {
        /* 音が出なくても遊べる */
      }
    },
    [],
  );

  const say = useCallback((msg: string, sub = "") => {
    stateRef.current.msg = msg;
    stateRef.current.sub = sub;
  }, []);

  const newRound = useCallback(() => {
    const s = stateRef.current;
    const rng = Math.random;
    const elapsed = GAME_SECONDS - s.timeLeftMs / 1000;
    const diff = difficulty(elapsed);
    const slow = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    s.atari = Math.floor(rng() * STICKS);
    s.order = [0, 1, 2, 3, 4, 5];
    s.picked = new Set();
    s.redraws = 0;
    s.locked = false;
    s.float = null;
    // 驚きの波：中盤以降、金のくじ（3倍・シャッフル1回増）と
    // 店主の気まぐれ（引き直し半額、1回だけ）
    s.gold = elapsed >= 25 && rng() < 0.22;
    if (!s.halfUsed && elapsed >= 20 && rng() < 0.3) {
      s.half = true;
      s.halfUsed = true;
    } else {
      s.half = false;
    }
    s.phase = "show";
    s.phaseT = Math.round(diff.showMs * (slow ? 1.4 : 1));
    s.swapMs = Math.round(diff.swapMs * (slow ? 1.6 : 1));
    s.swaps = makeSwaps(rng, diff.swaps + (s.gold ? 1 : 0));
    s.swapIdx = 0;
    say(
      s.gold ? "金のくじ！3倍だよ" : s.half ? "店主の気まぐれ：引き直し半額！" : "★の棒を おぼえて！",
      s.timeLeftMs <= 15000 ? "ラストスパート！点1.5倍、★がうっすら光る" : "",
    );
  }, [say]);

  const finish = useCallback(() => {
    const s = stateRef.current;
    if (s.screen !== "play") return;
    s.screen = "result";
    s.phase = "idle";
    s.paused = false;
    s.float = null;
    setCopyLabel("挑戦状をコピー");
    beep(784, 0.15);
    if (savedRunRef.current !== s.runId) {
      savedRunRef.current = s.runId;
      setIsNewBest(false);
      setSaveFailed(false);
      saveMutate({ score: s.score, hits: s.hits, rank: rankOf(s.score), runId: s.runId });
    }
    renderGame();
  }, [beep, renderGame, saveMutate]);

  const start = useCallback(() => {
    const s = stateRef.current;
    s.screen = "play";
    s.score = 0;
    s.combo = 0;
    s.bestCombo = 0;
    s.timeLeftMs = GAME_SECONDS * 1000;
    s.totalRedraws = 0;
    s.hits = 0;
    s.misses = 0;
    s.halfUsed = false;
    s.paused = false;
    s.lastAnnounced = false;
    s.runId += 1;
    setIsNewBest(false);
    setSaveFailed(false);
    beep(660);
    newRound();
    renderGame();
  }, [beep, newRound, renderGame]);

  const pick = useCallback(
    (pos: number) => {
      const s = stateRef.current;
      if (s.screen !== "play" || s.phase !== "pick" || s.paused || s.locked) return;
      const stickId = s.order[pos] ?? -1;
      if (stickId < 0 || s.picked.has(stickId)) return;
      s.locked = true;
      s.picked.add(stickId);
      if (stickId === s.atari) {
        const pts = pointsFor(s.combo, s.gold, s.timeLeftMs <= 15000);
        s.score += pts;
        s.combo += 1;
        s.bestCombo = Math.max(s.bestCombo, s.combo);
        s.hits += 1;
        say("当たり！", `+${pts}点${s.redraws > 0 ? "（引き直して正解！）" : ""}`);
        s.float = { text: `+${pts}`, color: "var(--blue2)", key: Date.now() };
        if (floatTimerRef.current !== null) window.clearTimeout(floatTimerRef.current);
        floatTimerRef.current = window.setTimeout(() => {
          stateRef.current.float = null;
          renderGame();
        }, 950);
        beep(880, 0.12);
        window.setTimeout(() => beep(1320, 0.14), 90);
        s.hop = true;
        if (hopTimerRef.current !== null) window.clearTimeout(hopTimerRef.current);
        hopTimerRef.current = window.setTimeout(() => {
          stateRef.current.hop = false;
          renderGame();
        }, 350);
        navigator.vibrate?.(40);
        s.phase = "reveal";
        s.phaseT = 750;
      } else {
        // はずれ：飴ちゃん+10点。そして有料引き直しの2択へ
        s.misses += 1;
        s.score += 10;
        const price = redrawPrice(s.redraws, s.half);
        const line = MISS_LINES[Math.floor(Math.random() * MISS_LINES.length)] ?? MISS_LINES[0] ?? "";
        say(
          line,
          s.score < price
            ? `点が足りない…あきらめるしかない（引き直しは${price}点）`
            : `残り${STICKS - s.picked.size}本に★がいる。追う？止める？`,
        );
        beep(220, 0.15, "triangle");
        navigator.vibrate?.([30, 40, 30]);
        s.phase = "choice";
        s.locked = false;
      }
      renderGame();
    },
    [beep, renderGame, say],
  );

  const redraw = useCallback(() => {
    const s = stateRef.current;
    if (s.screen !== "play" || s.phase !== "choice" || s.paused) return;
    const price = redrawPrice(s.redraws, s.half);
    if (s.score < price) return; // 残高不足はボタン無効＋理由表示済み
    s.score -= price;
    s.redraws += 1;
    s.totalRedraws += 1;
    s.combo = 0; // 引き直しで連続倍率リセット
    say(`引き直し！ −${price}点`, `次は −${redrawPrice(s.redraws, s.half)}点。値上がりするよ`);
    beep(520);
    navigator.vibrate?.(25);
    s.phase = "pick";
    renderGame();
  }, [beep, renderGame, say]);

  const giveup = useCallback(() => {
    const s = stateRef.current;
    if (s.screen !== "play" || s.phase !== "choice" || s.paused) return;
    s.combo = 0;
    say("見切りも腕のうち");
    s.phase = "reveal";
    s.phaseT = 450;
    renderGame();
  }, [renderGame, say]);

  const advance = useCallback(
    (dtMs: number) => {
      const s = stateRef.current;
      if (s.screen !== "play" || s.paused) return;
      s.timeLeftMs = Math.max(0, s.timeLeftMs - dtMs);
      if (s.timeLeftMs <= 15000 && !s.lastAnnounced) {
        s.lastAnnounced = true;
        if (s.phase === "pick") say("ラストスパート！", "点1.5倍、★がうっすら光る");
      }
      if (s.timeLeftMs <= 0) {
        finish();
        return;
      }
      s.phaseT -= dtMs;
      if (s.phase === "show" && s.phaseT <= 0) {
        s.phase = "shuffle";
        s.phaseT = s.swapMs;
        say("まぜるよ…", "目で追って！");
      } else if (s.phase === "shuffle" && s.phaseT <= 0) {
        const swap = s.swaps[s.swapIdx];
        if (swap) {
          s.swapIdx += 1;
          const [a, b] = swap;
          const va = s.order[a] ?? 0;
          s.order[a] = s.order[b] ?? 0;
          s.order[b] = va;
          s.phaseT = s.swapMs;
          beep(440, 0.04);
        } else {
          s.phase = "pick";
          s.locked = false;
          say("どれだと思う？", "棒をタップ");
        }
      } else if (s.phase === "reveal" && s.phaseT <= 0) {
        newRound();
      }
      renderGame();
    },
    [beep, finish, newRound, renderGame, say],
  );

  const setPaused = useCallback(
    (p: boolean) => {
      const s = stateRef.current;
      if (s.screen !== "play") return;
      s.paused = p;
      renderGame();
    },
    [renderGame],
  );

  const toTitle = useCallback(() => {
    const s = stateRef.current;
    s.screen = "title";
    s.phase = "idle";
    s.paused = false;
    s.float = null;
    s.order = [0, 1, 2, 3, 4, 5];
    s.atari = 2;
    s.picked = new Set();
    say("あたりを おぼえて！");
    renderGame();
  }, [renderGame, say]);

  // ゲームループ（rAF）。一時停止・タイトル・結果では進まない
  const advanceRef = useRef(advance);
  advanceRef.current = advance;
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      advanceRef.current(Math.min(100, now - last));
      last = now;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  // タブを離れたら自動で一時停止
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) setPaused(true);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [setPaused]);

  // キーボード：1〜6で引く
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (/^[1-6]$/.test(e.key)) pick(Number(e.key) - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pick]);

  // 検証用フック（?selftest=1 で自己テスト結果も出す）
  useEffect(() => {
    window.__GAME__ = {
      state: () => ({
        screen: S.screen,
        phase: S.phase,
        paused: S.paused,
        score: S.score,
        combo: S.combo,
        timeLeft: S.timeLeftMs,
        atariPos: S.order.indexOf(S.atari),
        redraws: S.redraws,
        price: redrawPrice(S.redraws, S.half),
        picked: [...S.picked],
      }),
      start,
      pick,
      redraw,
      giveup,
      advance,
      finish,
      pause: () => setPaused(true),
      resume: () => setPaused(false),
      selfTestResult: new URLSearchParams(window.location.search).has("selftest")
        ? (() => {
            const log = runSelfTest();
            return {
              pass: log.filter((x) => x.ok).length,
              fail: log.filter((x) => !x.ok).length,
              log: log.map((x) => `${x.ok ? "PASS" : "FAIL"} ${x.label}`),
            };
          })()
        : null,
    };
  });

  const toggleSound = () => {
    S.sound = !S.sound;
    try {
      localStorage.setItem(SOUND_KEY, S.sound ? "1" : "0");
    } catch {
      /* 保存できなくても切り替えは効く */
    }
    renderGame();
  };

  const resultTitle =
    S.totalRedraws >= 5
      ? "引き直し名人"
      : S.bestCombo >= 5
        ? "当たり屋"
        : S.totalRedraws === 0 && S.score >= 900
          ? "一発屋"
          : S.misses >= 6
            ? "飴ちゃんコレクター"
            : "くじ屋の常連";
  const rank = rankOf(S.score);
  const nextRank = NEXT_RANK[rank];
  const price = redrawPrice(S.redraws, S.half);
  const canRedraw = S.score >= price;
  const lastSpurt = S.timeLeftMs <= 15000;

  const copyChallenge = async () => {
    const text = `くじびき ${S.score}点（${rank}ランク・${resultTitle}）引き直しは有料。当たりを追うか、止めるか。 #あおまる商店街`;
    try {
      await navigator.clipboard.writeText(text);
      setCopyLabel("コピーした！");
    } catch {
      setCopyLabel(text);
    }
  };

  const bigBtn: React.CSSProperties = {
    minHeight: 60,
    borderRadius: 12,
    border: "3px solid var(--ink)",
    fontSize: 19,
    fontWeight: 900,
    background: "#ffffff",
    color: "var(--ink)",
    padding: "0 18px",
  };
  const primaryBtn: React.CSSProperties = {
    ...bigBtn,
    background: "var(--blue2)",
    color: "#ffffff",
    boxShadow: "0 5px 0 var(--ink)",
  };

  return (
    <OneScreen maxWidth={430} style={{ background: "var(--paper)", color: "var(--ink)" }}>
      <div className="pt-safe" />
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* 商店街シルエット（背景は空気） */}
        <svg
          className="pointer-events-none absolute inset-x-0 bottom-0 w-full"
          style={{ height: 120, opacity: 0.16 }}
          viewBox="0 0 430 120"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            d="M0 120V60h60v60M70 120V40h70v80M150 120V70h60v50M220 120V45h75v75M305 120V65h55v55M370 120V50h60v70"
            fill="var(--blue2)"
          />
        </svg>

        {/* HUD */}
        <header className="relative z-10 flex shrink-0 items-start justify-between gap-2 px-4 pt-3">
          <div>
            <span className="block text-xs font-bold" style={{ color: "var(--muted)" }}>のこり</span>
            <span className="text-[32px] font-black leading-none tabular-nums">
              {Math.ceil(S.timeLeftMs / 1000)}
            </span>
          </div>
          <div className="text-center">
            <span className="block text-xs font-bold" style={{ color: "var(--muted)" }}>
              {S.combo >= 2 ? `${S.combo}れんぞく！` : "れんぞく"}
            </span>
            <span className="text-[32px] font-black leading-none tabular-nums">
              ×{(1 + Math.min(S.combo, 5) * 0.2).toFixed(1).replace(".0", "")}
            </span>
          </div>
          <div className="text-right">
            <span className="block text-xs font-bold" style={{ color: "var(--muted)" }}>てん</span>
            <span className="text-[32px] font-black leading-none tabular-nums">{S.score}</span>
          </div>
          <button
            type="button"
            aria-label="一時停止"
            disabled={S.screen !== "play"}
            onClick={() => setPaused(true)}
            className="font-black disabled:opacity-40"
            style={{
              width: 44, height: 44, fontSize: 17,
              border: "2px solid var(--ink)", borderRadius: 12, background: "var(--paper)",
            }}
          >
            ‖
          </button>
        </header>

        <div
          className="relative z-10 mx-4 mt-2 shrink-0 overflow-hidden"
          style={{ height: 8, borderRadius: 4, background: "#eadfc9" }}
          role="progressbar"
          aria-label="のこり時間"
          aria-valuenow={Math.ceil(S.timeLeftMs / 1000)}
          aria-valuemin={0}
          aria-valuemax={GAME_SECONDS}
        >
          <div
            style={{
              height: "100%",
              width: `${(S.timeLeftMs / (GAME_SECONDS * 1000)) * 100}%`,
              background: lastSpurt ? "var(--red)" : "var(--blue)",
              transition: "width 0.2s linear",
            }}
          />
        </div>

        <p
          className="relative z-10 shrink-0 px-3 pt-3 text-center text-[22px] font-black leading-tight"
          style={{ minHeight: 40 }}
          role="status"
        >
          {S.msg}
        </p>
        <p
          className="relative z-10 shrink-0 px-3 text-center text-sm font-bold"
          style={{ minHeight: 20, color: "var(--muted)" }}
        >
          {S.sub}
        </p>

        {/* 場面：あおまる・棒・箱 */}
        <OneScreen.Fill className="relative">
          <div
            className="pointer-events-none absolute right-2 top-0 z-10"
            style={{ width: "clamp(76px, 24vw, 104px)" }}
          >
            <Bird hop={S.hop} />
          </div>

          {/* くじ棒 */}
          <div
            className="absolute left-1/2"
            style={{
              width: "min(330px, 94%)",
              height: "clamp(168px, 32dvh, 215px)",
              bottom: "calc(clamp(84px, 13dvh, 96px) + clamp(92px, 15dvh, 118px) - 34px)",
              transform: "translateX(-50%)",
            }}
          >
            {Array.from({ length: STICKS }, (_, stickId) => {
              const pos = S.order.indexOf(stickId);
              const isAtari = stickId === S.atari;
              const isPicked = S.picked.has(stickId);
              const showAtari = isAtari && S.phase === "show";
              const glow = isAtari && S.phase === "pick" && lastSpurt;
              const pulled = isPicked && isAtari;
              const missed = isPicked && !isAtari;
              return (
                <button
                  key={stickId}
                  type="button"
                  aria-label={`${pos + 1}ばんのくじ棒を引く`}
                  disabled={S.screen !== "play" || S.phase !== "pick" || isPicked || S.paused}
                  onPointerDown={(e) => {
                    if (e.button > 0) return;
                    pick(pos);
                  }}
                  onClick={(e) => {
                    if (e.detail !== 0) return; // ポインタ分は pointerdown で判定済み
                    pick(pos);
                  }}
                  onContextMenu={(e) => e.preventDefault()}
                  className="kuji-stick-btn absolute bottom-0 top-0 focus-visible:outline-4 focus-visible:-outline-offset-4 focus-visible:outline-[var(--blue2)]"
                  style={{
                    left: `calc(${pos} * 100% / ${STICKS})`,
                    width: `calc(100% / ${STICKS})`,
                    transition: "left 0.26s ease",
                    background: "transparent",
                    border: "none",
                    padding: 0,
                    touchAction: "none",
                    WebkitTouchCallout: "none",
                    zIndex: pos + 1,
                  }}
                >
                  <span
                    className="kuji-stick-body absolute bottom-0 left-1/2 block overflow-hidden"
                    style={{
                      width: 34,
                      height: "100%",
                      background: "var(--stick)",
                      border: "2px solid var(--ink)",
                      borderRadius: "12px 12px 4px 4px",
                      boxShadow: glow ? "0 0 0 4px rgba(246,183,60,0.55)" : "none",
                      opacity: missed ? 0.45 : 1,
                      transform: pulled
                        ? "translate(-50%, -64px)"
                        : missed
                          ? "translate(-50%, -30px) rotate(7deg)"
                          : "translate(-50%, 0)",
                      transition: "transform 0.22s ease, opacity 0.22s ease",
                    }}
                  >
                    <span
                      className="flex items-center justify-center font-black"
                      style={{
                        height: 44,
                        fontSize: 20,
                        background: showAtari ? "var(--yellow)" : "var(--stick-tip)",
                        borderBottom: "2px solid var(--ink)",
                        borderRadius: "10px 10px 0 0",
                        color: "var(--ink)",
                      }}
                    >
                      {showAtari ? (
                        <span className="anim-star-pop">{S.gold ? "金" : "★"}</span>
                      ) : isPicked ? (
                        isAtari ? "★" : "×"
                      ) : (
                        ""
                      )}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* 得点フロート */}
          {S.float && (
            <span
              key={S.float.key}
              className="anim-float-up pointer-events-none absolute z-20 font-black"
              style={{ left: "50%", top: "34%", fontSize: 30, color: S.float.color }}
            >
              {S.float.text}
            </span>
          )}

          {/* くじ箱 */}
          <div
            className="pointer-events-none absolute left-1/2 flex items-center justify-center font-black text-white"
            style={{
              width: "min(330px, 94%)",
              height: "clamp(92px, 15dvh, 118px)",
              bottom: "clamp(84px, 13dvh, 96px)",
              transform: "translateX(-50%)",
              background: "var(--blue2)",
              border: "3px solid var(--ink)",
              borderRadius: 12,
              fontSize: 32,
              letterSpacing: "0.14em",
              textIndent: "0.14em",
              boxShadow: "0 8px 0 rgba(43,33,24,0.18)",
              zIndex: 5,
            }}
            aria-hidden="true"
          >
            <span
              className="absolute"
              style={{
                top: -16, left: -8, right: -8, height: 20,
                background: "var(--blue)", border: "3px solid var(--ink)", borderRadius: 12,
              }}
            />
            くじびき
          </div>

          {/* はずれ直後の2択：あきらめる／引き直す（有料） */}
          {S.screen === "play" && S.phase === "choice" && (
            <div className="absolute inset-x-4 z-20 flex gap-3" style={{ bottom: 14 }}>
              <button
                type="button"
                onClick={giveup}
                className="flex-1 active:translate-y-[3px]"
                style={{ ...bigBtn, padding: "0 8px", fontSize: 18, whiteSpace: "nowrap" }}
              >
                あきらめる
              </button>
              <button
                type="button"
                onClick={redraw}
                disabled={!canRedraw}
                aria-label={
                  canRedraw
                    ? `引き直す、${price}点払う`
                    : `引き直す、${price}点必要で点が足りない`
                }
                className="flex-1 active:translate-y-[3px] disabled:opacity-40"
                style={{
                  ...bigBtn,
                  background: "var(--yellow)",
                  padding: "0 8px",
                  fontSize: 18,
                  whiteSpace: "nowrap",
                }}
              >
                引き直す −{price}点{S.half ? "（半額！）" : ""}
              </button>
            </div>
          )}
        </OneScreen.Fill>

        {/* タイトル */}
        {S.screen === "title" && (
          <section
            className="absolute inset-0 z-30 flex flex-col items-center justify-center px-6 text-center"
            style={{ background: "var(--paper)" }}
          >
            <div style={{ width: 130 }}>
              <Bird size={130} />
            </div>
            <h1 className="font-black" style={{ fontSize: 44, letterSpacing: "0.06em" }}>
              くじびき
            </h1>
            <p className="font-black" style={{ fontSize: 22, color: "var(--red)", marginTop: 10 }}>
              引き直しは有料。
            </p>
            <p
              className="font-bold"
              style={{ fontSize: 15, color: "var(--muted)", lineHeight: 1.7, margin: "12px 0 20px" }}
            >
              ★の棒をおぼえて、まぜたあとに引く。
              <br />
              はずしたら…点を払えば、もう1本引ける。
              <br />
              当たりを追うか、止めるか。
            </p>
            <button
              type="button"
              onClick={start}
              className="active:translate-y-[3px]"
              style={{ ...primaryBtn, width: "min(320px, 86%)" }}
            >
              はじめる（60秒）
            </button>
            <button
              type="button"
              onClick={toggleSound}
              className="font-bold"
              style={{
                marginTop: 14, border: "none", background: "none",
                fontSize: 14, color: "var(--muted)", minHeight: 44,
              }}
            >
              音：{S.sound ? "あり" : "なし"}
            </button>
            {best.data && best.data.plays > 0 && (
              <p className="font-bold tabular-nums" style={{ fontSize: 14, color: "var(--muted)" }}>
                ベスト {best.data.score}点（{best.data.rank}ランク・{best.data.plays}かい遊んだ）
              </p>
            )}
            {best.isError && (
              <div className="flex items-center gap-3">
                <p className="font-bold" style={{ fontSize: 14, color: "var(--red)" }}>
                  ベストをよめなかったよ
                </p>
                <button
                  type="button"
                  disabled={best.isFetching}
                  onClick={() => void best.refetch()}
                  className="font-black disabled:opacity-50"
                  style={{
                    padding: "6px 16px", fontSize: 14,
                    background: "var(--yellow)", color: "var(--ink)",
                    border: "2px solid var(--ink)", borderRadius: 12,
                  }}
                >
                  よみなおす
                </button>
              </div>
            )}
            <p className="font-bold" style={{ marginTop: 18, fontSize: 13, color: "var(--muted)" }}>
              あおまる商店街 ／ 隣は <span style={{ color: "var(--blue2)" }}>わなげ屋</span>
            </p>
          </section>
        )}

        {/* 結果 */}
        {S.screen === "result" && (
          <section
            className="anim-rise absolute inset-0 z-30 flex flex-col items-center justify-center px-6 text-center"
            style={{ background: "var(--paper)" }}
          >
            <div
              className="anim-star-pop font-black leading-none"
              style={{ fontSize: 76, color: "var(--blue2)" }}
              aria-label={`${rank}ランク`}
            >
              {rank}
            </div>
            <div className="font-black" style={{ fontSize: 24, marginTop: 6 }}>
              {resultTitle}
            </div>
            <div className="font-black tabular-nums" style={{ fontSize: 40 }}>
              {S.score}点
            </div>
            <p
              className="font-black"
              style={{ fontSize: 16, color: "var(--red)", margin: "8px 0 4px", minHeight: 22 }}
            >
              {nextRank ? `あと${nextRank[0] - S.score}点で ${nextRank[1]}ランク` : "最高ランク！"}
            </p>
            <p className="font-bold tabular-nums" style={{ fontSize: 14, color: "var(--muted)" }}>
              当たり{S.hits}かい ・ 最高{S.bestCombo}れんぞく ・ 引き直し{S.totalRedraws}回
            </p>
            {isNewBest && S.score > 0 ? (
              <p className="font-black" style={{ fontSize: 16, color: "var(--blue2)", marginTop: 4 }}>
                ベスト更新！
              </p>
            ) : (
              best.data &&
              best.data.plays > 0 && (
                <p className="font-bold tabular-nums" style={{ fontSize: 14, color: "var(--muted)", marginTop: 4 }}>
                  ベスト {best.data.score}点（{best.data.rank}）
                </p>
              )
            )}
            {saveFailed && (
              <div className="mt-2 flex items-center gap-3">
                <p className="font-bold" style={{ fontSize: 14, color: "var(--red)" }}>
                  きろくできなかったよ
                </p>
                <button
                  type="button"
                  disabled={save.isPending}
                  onClick={() =>
                    saveMutate({ score: S.score, hits: S.hits, rank, runId: S.runId })
                  }
                  className="font-black disabled:opacity-50"
                  style={{
                    padding: "6px 16px", fontSize: 14,
                    background: "var(--yellow)", color: "var(--ink)",
                    border: "2px solid var(--ink)", borderRadius: 12,
                  }}
                >
                  きろくしなおす
                </button>
              </div>
            )}
            <div className="mt-5 flex gap-3" style={{ width: "min(340px, 92%)" }}>
              <button
                type="button"
                onClick={start}
                className="flex-1 active:translate-y-[3px]"
                style={primaryBtn}
              >
                もう一回
              </button>
              <button
                type="button"
                onClick={toTitle}
                className="flex-1 active:translate-y-[3px]"
                style={bigBtn}
              >
                タイトルへ
              </button>
            </div>
            <button
              type="button"
              onClick={() => void copyChallenge()}
              className="mt-3 active:translate-y-[3px]"
              style={{ ...bigBtn, width: "min(340px, 92%)", fontSize: 16, overflowWrap: "anywhere" }}
            >
              {copyLabel}
            </button>
            <p className="font-bold" style={{ marginTop: 22, fontSize: 13, color: "var(--muted)" }}>
              あおまる商店街 ／ 隣は <span style={{ color: "var(--blue2)" }}>わなげ屋</span>
              「輪は10個だけ」
            </p>
          </section>
        )}

        {/* 一時停止 */}
        {S.paused && S.screen === "play" && (
          <section
            className="absolute inset-0 z-40 flex flex-col items-center justify-center px-6 text-center"
            style={{ background: "rgba(255,250,240,0.97)" }}
            role="dialog"
            aria-label="一時停止中"
          >
            <h2 className="font-black" style={{ fontSize: 32 }}>
              ひとやすみ
            </h2>
            <p className="font-bold" style={{ fontSize: 15, color: "var(--muted)", margin: "12px 0 20px" }}>
              時間は止まってるよ
            </p>
            <button
              type="button"
              onClick={() => setPaused(false)}
              className="active:translate-y-[3px]"
              style={{ ...primaryBtn, width: "min(320px, 86%)" }}
            >
              つづける
            </button>
            <button
              type="button"
              onClick={toTitle}
              className="mt-3 active:translate-y-[3px]"
              style={{ ...bigBtn, width: "min(320px, 86%)" }}
            >
              タイトルへ
            </button>
          </section>
        )}
      </div>
      <div className="pb-safe" />
    </OneScreen>
  );
}
