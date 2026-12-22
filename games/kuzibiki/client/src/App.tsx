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

/* あおまる基準v2（ゲーム色#3f9fd8）透過PNG base64埋め込み。外部リクエストなし */
const AOMARU_HAT = "data:image/png;base64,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YHKd37Om88VQ1ido47e5YPCSVxjA5Kkw9IrTSY0ly+QuwQleJ+vcs+34uTA4HrqCwUseYQCTL8LWK7aTCuJUjzmqAd0xYJP/HcKQTYe9XfITA5h8J2FsXQTrvXzwg1fCEtBRDdh0GLoUFAxgCg4f95wOgs6hnArtjlIBbicVoCmpID3pcxEM1VwweCloGMAUSFHuFZN3GLoUZAxgCjyGMeWDE6ooLBjAFCpRmbxF+kjgJv9kT5dChgFM4XVszJi94/hhL5eigAFMkcHecbRxPJeihgFM0cTeceixtExRxwCmeEgtcRLsIQdOKmwN05zXlkjMZ+BSHDCAKb4Yyr5g2BK1YwATdcRQ1ophS2SPAUyUTYdQljFl+ZPjyidLBa1g2BLlhgFM5ETHHjOiG9BpA1YwZImUMYCJ3GQT0CIIId0xWFMYsETeYAATBYkV2B3/s2N4d9QxyFMkODv+9/EQ7YiBShQYDGAiIiIfJEBERESeYwATERH5gAFMRETkAwYwERGRDxjAREREPmAAExER+YABTERE5AMGMBERkQ8YwERERD5gABMREfmAAUxEROQDBjAREZEPGMBEREQ+YAATERH5gAFMRETkAwYwERGRDxjAREREPmAAExER+YABTERE5AMGMBERkQ8YwERERD5gABMREfmAAUxEROQDBjAREZEPGMBEREQ+YAATERH5gAFMRETkAwYwERGRDxjAREREPmAAExER+YABTERE5AMGMBERkQ8YwERERD5gABMREfmAAUxEROQDBjAREZEPGMBEREQ+YAATERH5gAFMRETkAwYwERGRD/5/AAAA//+EDHP/AAAABklEQVQDAFeygeszIuTxAAAAAElFTkSuQmCC";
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
      {/* 店員役: 帽子スロット版 */}
      <image href={AOMARU_HAT} x="12" y="6" width="96" height="104" />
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
