import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen, SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";

/* 型紙: 色6色 / 角丸10px / 枠は3pxか無し / 丸ゴシック / 絵で伝える */
const INK = "#14324f";
const BLUE = "#2e9bff";
const YELLOW = "#ffc93c";
const RED = "#ff6b5e";
const GREEN = "#2fbf71";
const SKY = "#e8f4ff";
const WHITE = "#ffffff";

const W = 360;
const H = 460;
const COLS = 8;
const ROWS = 6;
const BLOCK_TOP = 46;
const BLOCK_GAP = 6;
const BLOCK_MARGIN = 14;
const BLOCK_W = (W - BLOCK_MARGIN * 2 - BLOCK_GAP * (COLS - 1)) / COLS;
const BLOCK_H = 24;
const ROW_COLORS = [INK, RED, YELLOW, GREEN, BLUE, RED];
const PADDLE_W = 86;
const PADDLE_H = 14;
const PADDLE_Y = H - 34;
const BALL_R = 9;
const GAME_SECONDS = 60;
const GAMBLE_COUNT = 6; // 「？」ブロック。壊すとカプセルが落ちる
const TREASURE_COUNT = 3; // 隠しブロック。となりを壊すと現れる
const EFFECT_SECONDS = 8; // 賭けの効果は1つだけ・8秒
const MISS_PENALTY = 3;
const CLEAR_BONUS = 1000;

type BlockKind = "normal" | "hard" | "gamble" | "treasure";
type Block = {
  x: number;
  y: number;
  col: number;
  row: number;
  kind: BlockKind;
  hp: number;
  alive: boolean;
  trace: boolean; // 壊した跡。盤面に残る
};
type Capsule = { x: number; y: number; vy: number };
type EffectKind = "wide" | "narrow" | "pierce" | "fast" | null;
type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
};
type FloatText = { x: number; y: number; text: string; life: number };
type Mood = "normal" | "party" | "sad";
type Screen = "title" | "playing" | "result";

type Game = {
  ball: { x: number; y: number; vx: number; vy: number };
  paddleX: number;
  blocks: Block[];
  particles: Particle[];
  floats: FloatText[];
  score: number;
  broken: number;
  combo: number;
  maxCombo: number;
  elapsed: number;
  wave: number;
  capsules: Capsule[];
  effect: EffectKind;
  effectLeft: number;
  discovered: number;
  gambleWin: number;
  gambleTotal: number;
  trail: { x: number; y: number }[];
  paddleSquash: number;
  timeLeft: number;
  stage: number;
  speed: number;
  freeze: number;
  launchAngle: number;
  launches: number;
  shake: number;
  message: string;
  mood: Mood;
  finished: boolean;
  keys: Set<string>;
};

function makeBlocks(seed = Math.random() * 1e9): Block[] {
  let state = Math.floor(seed) % 2147483647;
  if (state <= 0) state += 2147483646;
  const rand = () => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
  // 2段目より下から、？と隠しをばらまく（毎回場所が変わる＝発見）
  const pool: number[] = [];
  for (let i = COLS; i < COLS * ROWS; i++) pool.push(i);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = pool[i] ?? 0;
    pool[i] = pool[j] ?? 0;
    pool[j] = tmp;
  }
  const gambleAt = new Set(pool.slice(0, GAMBLE_COUNT));
  const treasureAt = new Set(pool.slice(GAMBLE_COUNT, GAMBLE_COUNT + TREASURE_COUNT));
  const blocks: Block[] = [];
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const idx = row * COLS + col;
      const kind: BlockKind =
        row === 0 ? "hard" : gambleAt.has(idx) ? "gamble" : treasureAt.has(idx) ? "treasure" : "normal";
      blocks.push({
        x: BLOCK_MARGIN + col * (BLOCK_W + BLOCK_GAP),
        y: BLOCK_TOP + row * (BLOCK_H + BLOCK_GAP),
        col,
        row,
        kind,
        hp: kind === "hard" ? 2 : 1,
        alive: kind !== "treasure",
        trace: false,
      });
    }
  }
  return blocks;
}

/** 壊したブロックのとなりにある隠しブロックを現す。現れた数を返す */
export function revealNeighbors(blocks: Block[], broken: Block): number {
  let found = 0;
  for (const b of blocks) {
    if (b.kind !== "treasure" || b.alive || b.trace) continue;
    if (Math.abs(b.col - broken.col) + Math.abs(b.row - broken.row) === 1) {
      b.alive = true;
      found += 1;
    }
  }
  return found;
}

function newGame(): Game {
  return {
    ball: { x: W / 2, y: PADDLE_Y - BALL_R - 2, vx: 0, vy: 0 },
    paddleX: W / 2,
    blocks: makeBlocks(),
    particles: [],
    floats: [],
    score: 0,
    broken: 0,
    combo: 0,
    maxCombo: 0,
    elapsed: 0,
    wave: 1,
    capsules: [],
    effect: null,
    effectLeft: 0,
    discovered: 0,
    gambleWin: 0,
    gambleTotal: 0,
    trail: [],
    paddleSquash: 0,
    timeLeft: GAME_SECONDS,
    stage: 1,
    speed: 400,
    freeze: 0.9,
    launchAngle: -0.45,
    launches: 0,
    shake: 0,
    message: "いくよー！",
    mood: "normal",
    finished: false,
    keys: new Set(),
  };
}

/* ---- 純粋ロジック（じぶんテストでも使う） ---- */
export function rankFor(score: number): "S" | "A" | "B" | "C" | "D" {
  if (score >= 4500) return "S";
  if (score >= 3400) return "A";
  if (score >= 2400) return "B";
  if (score >= 1400) return "C";
  return "D";
}
/** offset: -1（左端）〜1（右端）→ 跳ね返る角度（真上から何ラジアン傾くか） */
export function paddleAngle(offset: number): number {
  const clamped = Math.max(-1, Math.min(1, offset));
  return clamped * 1.05;
}
/** 起伏は3波（残り時間基準＝ミスしても必ず3波くる）。
    残り40秒まで みつける / 20秒まで ？が光る / 20秒から ラスト2倍 */
export function waveFor(timeLeft: number): number {
  if (timeLeft <= 20) return 3;
  if (timeLeft <= 40) return 2;
  return 1;
}
export type GambleOutcome = "wide" | "pierce" | "time" | "narrow" | "fast" | "minus";
const GAMBLE_OUTCOMES: GambleOutcome[] = ["wide", "pierce", "time", "narrow", "fast", "minus"];
/** 賭けは半分あたり・半分はずれ。取るか、よけるかは指しだい */
export function gambleOutcome(roll: number): GambleOutcome {
  const i = Math.max(0, Math.min(5, Math.floor(roll * 6)));
  return GAMBLE_OUTCOMES[i] ?? "wide";
}
export function isWinOutcome(o: GambleOutcome): boolean {
  return o === "wide" || o === "pierce" || o === "time";
}
export function paddleWidth(effect: EffectKind): number {
  if (effect === "wide") return PADDLE_W + 44;
  if (effect === "narrow") return PADDLE_W - 34;
  return PADDLE_W;
}
export function scoreMultiplier(wave: number, effect: EffectKind): number {
  return (wave >= 3 ? 2 : 1) * (effect === "pierce" ? 2 : 1);
}
/** カプセルをパドルで受けたか（少し甘め＝触り心地優先） */
export function capsuleCaught(c: Capsule, paddleX: number, effect: EffectKind): boolean {
  return (
    c.y >= PADDLE_Y - 12 &&
    c.y <= PADDLE_Y + PADDLE_H + 8 &&
    Math.abs(c.x - paddleX) <= paddleWidth(effect) / 2 + 12
  );
}
/** 指の移動量（画面px）をパドルの新しい位置に変換する。指でパドルを隠さない相対操作 */
export function dragPaddleX(
  current: number,
  dxPx: number,
  rectWidth: number,
  width: number = PADDLE_W,
): number {
  const scale = rectWidth > 0 ? W / rectWidth : 1;
  return Math.max(width / 2, Math.min(W - width / 2, current + dxPx * scale));
}
/** ブロックに1回当てる。壊れたら true */
export function hitBlock(block: Block): boolean {
  block.hp -= 1;
  if (block.hp <= 0) {
    block.alive = false;
    block.trace = true;
    return true;
  }
  return false;
}
/** 直前の位置から、ブロックのどの面に当たったか */
export function bounceAxis(
  prevX: number,
  prevY: number,
  block: { x: number; y: number },
): "x" | "y" {
  const wasAbove = prevY + BALL_R <= block.y + 2;
  const wasBelow = prevY - BALL_R >= block.y + BLOCK_H - 2;
  const wasLeft = prevX + BALL_R <= block.x + 2;
  const wasRight = prevX - BALL_R >= block.x + BLOCK_W - 2;
  if (wasAbove || wasBelow) return "y";
  if (wasLeft || wasRight) return "x";
  return "y";
}

function runSelfTest(): { label: string; ok: boolean }[] {
  const hard: Block = { x: 0, y: 0, col: 0, row: 0, kind: "hard", hp: 2, alive: true, trace: false };
  const stage = makeBlocks(42);
  const neighbor: Block = { x: 0, y: 0, col: 3, row: 3, kind: "normal", hp: 1, alive: false, trace: true };
  const hidden: Block = { x: 0, y: 0, col: 4, row: 3, kind: "treasure", hp: 1, alive: false, trace: false };
  const revealed = revealNeighbors([hidden], neighbor);
  const firstHit = hitBlock(hard);
  const secondHit = hitBlock(hard);
  return [
    { label: "パドルの真ん中 → まっすぐ上へ", ok: paddleAngle(0) === 0 },
    {
      label: "パドルの端 → ななめに跳ねる",
      ok: paddleAngle(1) > 0.9 && paddleAngle(-1) < -0.9,
    },
    {
      label: "ブロックの下から当たる → 下へ跳ね返る",
      ok: bounceAxis(50, 200, { x: 30, y: 100 }) === "y",
    },
    {
      label: "ブロックの横から当たる → 横へ跳ね返る",
      ok: bounceAxis(10, 110, { x: 30, y: 100 }) === "x",
    },
    { label: "かたいブロックは2回で壊れる", ok: !firstHit && secondHit },
    {
      label: "賭けは半分あたり・半分はずれ",
      ok: [0, 0.2, 0.4].every((r) => isWinOutcome(gambleOutcome(r))) &&
        [0.55, 0.75, 0.95].every((r) => !isWinOutcome(gambleOutcome(r))),
    },
    {
      label: "？は6個・隠しは3個（最初は見えない）",
      ok: stage.filter((b) => b.kind === "gamble").length === GAMBLE_COUNT &&
        stage.filter((b) => b.kind === "treasure" && !b.alive).length === TREASURE_COUNT,
    },
    { label: "となりを壊すと隠しが現れる", ok: revealed === 1 && hidden.alive },
    { label: "壊した跡が残る", ok: hard.trace },
    {
      label: "起伏は3波（残り40秒・20秒で切り替わる）",
      ok: waveFor(60) === 1 && waveFor(40) === 2 && waveFor(20) === 3,
    },
    {
      label: "ラスト波は2倍・貫通と重なると4倍",
      ok: scoreMultiplier(3, null) === 2 && scoreMultiplier(3, "pierce") === 4 && scoreMultiplier(1, null) === 1,
    },
    {
      label: "カプセルは受けても、よけてもいい",
      ok: capsuleCaught({ x: 180, y: PADDLE_Y, vy: 0 }, 180, null) &&
        !capsuleCaught({ x: 60, y: PADDLE_Y, vy: 0 }, 280, null),
    },
    {
      label: "ランク判定 S・A・B・C・D",
      ok:
        rankFor(4500) === "S" &&
        rankFor(3400) === "A" &&
        rankFor(2400) === "B" &&
        rankFor(1400) === "C" &&
        rankFor(0) === "D",
    },
    {
      label: "固定ステージは48個",
      ok: makeBlocks().length === COLS * ROWS,
    },
    {
      label: "指をずらした分だけパドルが動く",
      ok: dragPaddleX(180, 36, 360) === 216,
    },
    {
      label: "パドルは画面の端で止まる",
      ok:
        dragPaddleX(330, 100, 360) === W - PADDLE_W / 2 &&
        dragPaddleX(50, -100, 360) === PADDLE_W / 2,
    },
  ];
}

/* ---- 青い鳥 ---- */
function Bird({ mood, size }: { mood: Mood; size: number }) {
  const cls = mood === "party" ? "bird-party" : mood === "sad" ? "" : "bird-hop";
  return (
    <svg
      className={`pointer-events-none ${cls}`}
      width={size}
      height={size * 0.92}
      viewBox="0 0 120 110"
      role="img"
      aria-label="青い鳥"
    >
      <ellipse cx="60" cy="62" rx="42" ry="38" fill={BLUE} />
      <ellipse cx="60" cy="80" rx="23" ry="18" fill={WHITE} />
      <circle cx="48" cy="24" r="7" fill={BLUE} />
      <circle cx="62" cy="19" r="8" fill={BLUE} />
      {mood === "party" ? (
        <>
          <ellipse cx="16" cy="42" rx="9" ry="20" fill={BLUE} transform="rotate(-38 16 42)" />
          <ellipse cx="104" cy="42" rx="9" ry="20" fill={BLUE} transform="rotate(38 104 42)" />
        </>
      ) : (
        <ellipse cx="24" cy="66" rx="10" ry="20" fill={BLUE} transform="rotate(18 24 66)" />
      )}
      {mood === "sad" ? (
        <>
          <path d="M68 48 q7 -6 14 0" stroke={INK} strokeWidth="4" fill="none" strokeLinecap="round" />
          <path d="M92 62 L104 68 L92 72 Z" fill={YELLOW} />
        </>
      ) : mood === "party" ? (
        <>
          <path d="M66 50 q8 -9 16 0" stroke={INK} strokeWidth="4.5" fill="none" strokeLinecap="round" />
          <path d="M90 60 L106 66 L90 74 Z" fill={YELLOW} />
        </>
      ) : (
        <>
          <circle cx="76" cy="48" r="9" fill={WHITE} />
          <circle cx="79" cy="48" r="4.5" fill={INK} />
          <path d="M90 58 L106 64 L90 72 Z" fill={YELLOW} />
        </>
      )}
      <circle cx="66" cy="64" r="6" fill={RED} opacity="0.75" />
      <path d="M48 100 v7 M72 100 v7" stroke={YELLOW} strokeWidth="5" strokeLinecap="round" />
    </svg>
  );
}

type Hud = {
  time: number;
  score: number;
  combo: number;
  wave: number;
  effect: EffectKind;
  effectLeft: number;
  discovered: number;
  message: string;
  mood: Mood;
  stage: number;
};

export function App() {
  const queryClient = useQueryClient();
  const [screen, setScreen] = useState<Screen>("title");
  const [paused, setPaused] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
  const [showTest, setShowTest] = useState(false);
  const [testResults, setTestResults] = useState<{ label: string; ok: boolean }[]>([]);
  const [result, setResult] = useState<{
    score: number;
    broken: number;
    maxCombo: number;
    stage: number;
    discovered: number;
    gambleWin: number;
    gambleTotal: number;
  } | null>(null);
  const [isRecord, setIsRecord] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [shownScore, setShownScore] = useState(0);
  const [hud, setHud] = useState<Hud>({
    time: GAME_SECONDS,
    score: 0,
    combo: 0,
    wave: 1,
    effect: null,
    effectLeft: 0,
    discovered: 0,
    message: "いくよー！",
    mood: "normal",
    stage: 1,
  });

  const gameRef = useRef<Game>(newGame());
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<AudioContext | null>(null);
  const soundRef = useRef(true);
  soundRef.current = soundOn;
  const hudKeyRef = useRef("");
  const dragRef = useRef<{ pointers: Map<number, number>; primary: number | null }>({
    pointers: new Map(),
    primary: null,
  });
  const lastStartRef = useRef(0);

  const bestQuery = useQuery({
    queryKey: ["best"],
    queryFn: () => api.getBest({}),
  });
  const best = bestQuery.data?.best ?? null;

  const saveScore = useMutation({
    mutationFn: (args: { score: number; broken: number; maxCombo: number }) =>
      api.saveScore(args),
    onSuccess: (data) => {
      setSaveFailed(false);
      setIsRecord(data.isRecord);
      queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: () => setSaveFailed(true),
  });
  const saveRef = useRef(saveScore.mutate);
  saveRef.current = saveScore.mutate;

  const beep = useCallback((freq: number, dur = 0.07, delay = 0) => {
    if (!soundRef.current) return;
    try {
      audioRef.current ??= new AudioContext();
      const ctx = audioRef.current;
      if (ctx.state === "suspended") void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.value = freq;
      const t = ctx.currentTime + delay;
      gain.gain.setValueAtTime(0.12, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + dur);
    } catch {
      /* 音が出なくてもゲームは続く */
    }
  }, []);

  const startGame = useCallback(() => {
    const now = performance.now();
    if (now - lastStartRef.current < 300) return;
    lastStartRef.current = now;
    gameRef.current = newGame();
    dragRef.current = { pointers: new Map(), primary: null };
    hudKeyRef.current = "";
    setResult(null);
    setIsRecord(false);
    setSaveFailed(false);
    setPaused(false);
    setScreen("playing");
    beep(660, 0.09);
    beep(880, 0.12, 0.1);
  }, [beep]);

  /* 結果のスコアを数え上げる */
  useEffect(() => {
    if (screen !== "result" || !result) return;
    setShownScore(0);
    let started: number | null = null;
    let raf = 0;
    const tick = (now: number) => {
      started ??= now;
      const p = Math.max(0, Math.min(1, (now - started) / 700));
      setShownScore(Math.round(result.score * p));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [screen, result]);

  /* キーボード操作 */
  useEffect(() => {
    if (screen !== "playing") return;
    const down = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight" ||
        e.key === "a" ||
        e.key === "d"
      ) {
        gameRef.current.keys.add(e.key);
        e.preventDefault();
      }
      if (e.key === " ") {
        /* ボタンにfocusがあるときはボタンのclickに任せる（二重判定防止） */
        if ((e.target as HTMLElement | null)?.closest?.("button")) return;
        setPaused((p) => !p);
        e.preventDefault();
      }
    };
    const up = (e: KeyboardEvent) => gameRef.current.keys.delete(e.key);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      gameRef.current.keys.clear();
    };
  }, [screen]);

  /* 画面を離れたら自動でひとやすみ（戻ったときにボールが落ちていないように） */
  useEffect(() => {
    if (screen !== "playing") return;
    const stop = () => {
      gameRef.current.keys.clear();
      dragRef.current = { pointers: new Map(), primary: null };
      setPaused(true);
    };
    const onVisibility = () => {
      if (document.hidden) stop();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", stop);
    window.addEventListener("pagehide", stop);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", stop);
      window.removeEventListener("pagehide", stop);
    };
  }, [screen]);

  /* ゲームループ */
  useEffect(() => {
    if (screen !== "playing" || paused) return;
    let raf = 0;
    let last = performance.now();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const burst = (g: Game, x: number, y: number, color: string) => {
      const n = reduced ? 4 : 10;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + Math.random() * 0.6;
        const sp = 60 + Math.random() * 130;
        g.particles.push({
          x,
          y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp - 40,
          size: 4 + Math.random() * 5,
          color,
          life: 0.55,
        });
      }
    };

    const resetBall = (g: Game, freeze: number) => {
      g.launches += 1;
      const angles = [-0.45, 0.45, -0.3, 0.55, -0.55, 0.3];
      g.launchAngle = angles[g.launches % angles.length] ?? -0.45;
      g.freeze = freeze;
      g.ball.vx = 0;
      g.ball.vy = 0;
    };

    const finish = (g: Game) => {
      g.finished = true;
      setResult({
        score: g.score,
        broken: g.broken,
        maxCombo: g.maxCombo,
        stage: g.stage,
        discovered: g.discovered,
        gambleWin: g.gambleWin,
        gambleTotal: g.gambleTotal,
      });
      saveRef.current({
        score: g.score,
        broken: g.broken,
        maxCombo: g.maxCombo,
      });
      beep(523, 0.12);
      beep(659, 0.12, 0.12);
      beep(784, 0.2, 0.24);
      setScreen("result");
    };

    const effSpeed = (g: Game) => g.speed * (g.effect === "fast" ? 1.28 : 1);
    const rescaleBall = (g: Game) => {
      const mag = Math.hypot(g.ball.vx, g.ball.vy);
      if (mag > 0) {
        const k = effSpeed(g) / mag;
        g.ball.vx *= k;
        g.ball.vy *= k;
      }
    };
    const applyGamble = (g: Game) => {
      const outcome = gambleOutcome(Math.random());
      const win = isWinOutcome(outcome);
      g.gambleTotal += 1;
      if (win) g.gambleWin += 1;
      // 効果は1つだけ。新しい賭けが前を上書きする（制限性）
      g.effect = null;
      g.effectLeft = 0;
      if (outcome === "time") {
        g.timeLeft += 5;
        g.message = "あたり！ +5びょう";
        g.floats.push({ x: g.paddleX, y: PADDLE_Y - 26, text: "+5びょう", life: 0.9 });
      } else if (outcome === "minus") {
        g.timeLeft = Math.max(0, g.timeLeft - 2);
        g.message = "はずれ… -2びょう";
        g.floats.push({ x: g.paddleX, y: PADDLE_Y - 26, text: "-2びょう", life: 0.9 });
      } else {
        g.effect = outcome;
        g.effectLeft = EFFECT_SECONDS;
        g.message =
          outcome === "wide" ? "あたり！ ながい！" :
          outcome === "pierce" ? "あたり！ 貫通2倍！" :
          outcome === "narrow" ? "はずれ… ちいさい" : "はずれ… はやい！";
      }
      g.mood = win ? "party" : "sad";
      burst(g, g.paddleX, PADDLE_Y - 8, win ? YELLOW : INK);
      if (win) { beep(784, 0.1); beep(1047, 0.16, 0.09); }
      else { beep(330, 0.12); beep(220, 0.18, 0.12); }
      rescaleBall(g);
      if (g.timeLeft <= 0) finish(g);
    };

    const step = (g: Game, dt: number) => {
      g.timeLeft -= dt;
      if (g.timeLeft <= 0) {
        g.timeLeft = 0;
        finish(g);
        return;
      }
      g.elapsed += dt;
      const wave = Math.max(g.wave, waveFor(g.timeLeft)); // +5秒でも波は戻らない
      if (wave !== g.wave) {
        g.wave = wave;
        g.message = wave === 2 ? "？が光ってる！" : "ラスト！ 2倍だよ！";
        g.mood = "party";
        beep(659, 0.1); beep(880, 0.14, 0.1);
      }
      if (g.effectLeft > 0) {
        g.effectLeft -= dt;
        if (g.effectLeft <= 0) {
          g.effectLeft = 0;
          g.effect = null;
          rescaleBall(g);
          if (g.mood !== "sad") g.mood = "normal";
        }
      }
      if (g.shake > 0) g.shake = Math.max(0, g.shake - dt * 3);
      if (g.paddleSquash > 0) g.paddleSquash = Math.max(0, g.paddleSquash - dt * 6);

      /* 賭けカプセル: 受けるか、よけるか */
      for (const c of g.capsules) c.y += c.vy * dt;
      const kept: Capsule[] = [];
      for (const c of g.capsules) {
        if (capsuleCaught(c, g.paddleX, g.effect)) {
          applyGamble(g);
          if (g.finished) return;
        } else if (c.y > H + 16) {
          g.message = "よけた。安全だね";
          if (g.mood === "sad") g.mood = "normal";
        } else kept.push(c);
      }
      g.capsules = kept;

      /* パドル（キー） */
      const keySpeed = 540;
      if (g.keys.has("ArrowLeft") || g.keys.has("a")) g.paddleX -= keySpeed * dt;
      if (g.keys.has("ArrowRight") || g.keys.has("d")) g.paddleX += keySpeed * dt;
      const pw = paddleWidth(g.effect);
      g.paddleX = Math.max(pw / 2, Math.min(W - pw / 2, g.paddleX));

      /* パーティクル・浮き文字 */
      for (const p of g.particles) {
        p.life -= dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 520 * dt;
      }
      g.particles = g.particles.filter((p) => p.life > 0);
      for (const f of g.floats) {
        f.life -= dt;
        f.y -= 42 * dt;
      }
      g.floats = g.floats.filter((f) => f.life > 0);

      /* 発射待ち */
      if (g.freeze > 0) {
        g.freeze -= dt;
        g.ball.x = g.paddleX;
        g.ball.y = PADDLE_Y - BALL_R - 2;
        if (g.freeze <= 0) {
          g.ball.vx = Math.sin(g.launchAngle) * effSpeed(g);
          g.ball.vy = -Math.cos(g.launchAngle) * effSpeed(g);
          if (g.mood === "sad") g.mood = "normal";
        }
        return;
      }

      g.trail.push({ x: g.ball.x, y: g.ball.y });
      if (g.trail.length > 12) g.trail.shift();

      /* ボール移動（サブステップで抜け防止） */
      const sub = 4;
      const sdt = dt / sub;
      for (let s = 0; s < sub; s++) {
        const prevX = g.ball.x;
        const prevY = g.ball.y;
        g.ball.x += g.ball.vx * sdt;
        g.ball.y += g.ball.vy * sdt;
        const pierce = g.effect === "pierce";
        const r = pierce ? BALL_R + 3 : BALL_R;

        if (g.ball.x < r) {
          g.ball.x = r;
          g.ball.vx = Math.abs(g.ball.vx);
          beep(200, 0.04);
        }
        if (g.ball.x > W - r) {
          g.ball.x = W - r;
          g.ball.vx = -Math.abs(g.ball.vx);
          beep(200, 0.04);
        }
        if (g.ball.y < r) {
          g.ball.y = r;
          g.ball.vy = Math.abs(g.ball.vy);
          beep(200, 0.04);
        }

        /* パドル */
        if (
          g.ball.vy > 0 &&
          g.ball.y + r >= PADDLE_Y &&
          g.ball.y + r <= PADDLE_Y + PADDLE_H + 10 &&
          Math.abs(g.ball.x - g.paddleX) <= paddleWidth(g.effect) / 2 + r * 0.6
        ) {
          const offset = (g.ball.x - g.paddleX) / (paddleWidth(g.effect) / 2);
          const angle = paddleAngle(offset);
          g.ball.y = PADDLE_Y - r;
          g.ball.vx = Math.sin(angle) * effSpeed(g);
          g.ball.vy = -Math.cos(angle) * effSpeed(g);
          g.combo = 0;
          g.paddleSquash = 1;
          beep(260, 0.05);
        }

        /* ブロック */
        for (const block of g.blocks) {
          if (!block.alive) continue;
          const hit =
            g.ball.x + r > block.x &&
            g.ball.x - r < block.x + BLOCK_W &&
            g.ball.y + r > block.y &&
            g.ball.y - r < block.y + BLOCK_H;
          if (!hit) continue;

          const brokenNow = hitBlock(block);
          if (!pierce) {
            const axis = bounceAxis(prevX, prevY, block);
            if (axis === "y") {
              g.ball.vy = prevY < block.y ? -Math.abs(g.ball.vy) : Math.abs(g.ball.vy);
              g.ball.y = prevY < block.y ? block.y - r : block.y + BLOCK_H + r;
            } else {
              g.ball.vx = prevX < block.x ? -Math.abs(g.ball.vx) : Math.abs(g.ball.vx);
              g.ball.x = prevX < block.x ? block.x - r : block.x + BLOCK_W + r;
            }
          }
          if (brokenNow) {
            g.broken += 1;
            g.combo += 1;
            g.maxCombo = Math.max(g.maxCombo, g.combo);
            const base = block.kind === "treasure" ? 500 : block.kind === "hard" ? 200 : 100;
            const gained = base * scoreMultiplier(g.wave, g.effect);
            g.score += gained;
            g.speed = Math.min(580, g.speed + 4);
            const color = block.kind === "treasure" ? YELLOW : (ROW_COLORS[block.row] ?? BLUE);
            burst(g, block.x + BLOCK_W / 2, block.y + BLOCK_H / 2, color);
            g.floats.push({
              x: block.x + BLOCK_W / 2,
              y: block.y,
              text: block.kind === "treasure" ? `★+${gained}` : `+${gained}`,
              life: 0.7,
            });
            beep(500 + Math.min(g.combo, 12) * 45, 0.06);
            const found = revealNeighbors(g.blocks, block);
            if (found > 0) {
              g.discovered += found;
              g.message = "はっけん！ ★だ！";
              g.mood = "party";
              for (const b of g.blocks) {
                if (b.kind === "treasure" && b.alive && Math.abs(b.col - block.col) + Math.abs(b.row - block.row) === 1) {
                  burst(g, b.x + BLOCK_W / 2, b.y + BLOCK_H / 2, YELLOW);
                }
              }
              beep(988, 0.1); beep(1319, 0.16, 0.09);
            } else if (block.kind === "gamble") {
              g.capsules.push({
                x: block.x + BLOCK_W / 2,
                y: block.y + BLOCK_H,
                vy: g.wave >= 2 ? 185 : 150,
              });
              g.message = "？だ！ 受ける？よける？";
            } else if (block.kind === "treasure") {
              g.message = "★ゲット！";
              g.mood = "party";
            } else if (g.combo >= 4) {
              g.message = "いいぞいいぞ！";
            } else if (g.timeLeft <= 10) {
              g.message = "あと少し！";
            }
            if (g.blocks.every((b) => !b.alive && !(b.kind === "treasure" && !b.trace))) {
              g.score += CLEAR_BONUS;
              g.stage += 1;
              g.blocks = makeBlocks();
              g.capsules = [];
              g.speed = Math.min(600, 400 + (g.stage - 1) * 45);
              g.message = `ぜんぶ壊した！ +${CLEAR_BONUS}`;
              g.mood = "party";
              beep(659, 0.1);
              beep(784, 0.1, 0.1);
              beep(1047, 0.18, 0.2);
              resetBall(g, 1.1);
              return;
            }
          } else {
            g.message = "かたい！ もう1回！";
            beep(320, 0.06);
          }
          break;
        }

        /* 落下: ボールは1つ。落とすと時間と効果を失う */
        if (g.ball.y - r > H) {
          g.timeLeft = Math.max(0, g.timeLeft - MISS_PENALTY);
          g.combo = 0;
          g.effect = null;
          g.effectLeft = 0;
          g.trail = [];
          g.shake = reduced ? 0 : 1;
          g.message = `あーっ！ -${MISS_PENALTY}びょう`;
          g.mood = "sad";
          beep(392, 0.12);
          beep(262, 0.18, 0.12);
          if (g.timeLeft <= 0) {
            finish(g);
            return;
          }
          resetBall(g, 0.9);
          return;
        }
      }
    };

    const draw = (g: Game) => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      ctx.setTransform(2, 0, 0, 2, 0, 0);
      ctx.fillStyle = WHITE;
      ctx.fillRect(0, 0, W, H);
      if (g.shake > 0) {
        ctx.translate((Math.random() - 0.5) * 8 * g.shake, (Math.random() - 0.5) * 8 * g.shake);
      }
      const pierce = g.effect === "pierce";
      // 背景は空気: ゆっくり流れる雲だけ
      ctx.fillStyle = SKY;
      for (let i = 0; i < 4; i++) {
        const cx = ((i * 97 + g.elapsed * (6 + i * 2)) % (W + 90)) - 45;
        const cy = 262 + i * 48;
        ctx.beginPath();
        ctx.ellipse(cx, cy, 34, 12, 0, 0, Math.PI * 2);
        ctx.ellipse(cx + 24, cy + 3, 24, 10, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (pierce || g.wave >= 3) {
        ctx.strokeStyle = pierce ? YELLOW : RED;
        ctx.lineWidth = 10;
        ctx.strokeRect(5, 5, W - 10, H - 10);
      }

      /* ブロック（壊した跡は薄く残る） */
      for (const block of g.blocks) {
        if (!block.alive) {
          if (block.trace) {
            ctx.save();
            ctx.globalAlpha = 0.32;
            ctx.strokeStyle = block.kind === "treasure" ? YELLOW : (ROW_COLORS[block.row] ?? BLUE);
            ctx.lineWidth = 2.5;
            ctx.setLineDash([5, 4]);
            ctx.beginPath();
            ctx.roundRect(block.x + 1, block.y + 1, BLOCK_W - 2, BLOCK_H - 2, 6);
            ctx.stroke();
            ctx.restore();
            ctx.save();
            ctx.globalAlpha = 0.4;
            ctx.fillStyle = INK;
            ctx.beginPath();
            ctx.arc(block.x + BLOCK_W / 2, block.y + BLOCK_H / 2, 2.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
          continue;
        }
        const cracked = block.kind === "hard" && block.hp === 1;
        const glow = block.kind === "gamble" && g.wave >= 2;
        const pulse = glow && !reduced ? 1 + Math.sin(g.elapsed * 6 + block.col) * 0.06 : 1;
        const bw = BLOCK_W * pulse;
        const bh = BLOCK_H * pulse;
        const bx = block.x - (bw - BLOCK_W) / 2;
        const by = block.y - (bh - BLOCK_H) / 2;
        ctx.fillStyle =
          block.kind === "treasure" ? YELLOW :
          cracked ? RED : (ROW_COLORS[block.row] ?? BLUE);
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, bh, 6);
        ctx.fill();
        if (glow) {
          ctx.strokeStyle = YELLOW;
          ctx.lineWidth = 3;
          ctx.stroke();
        }
        if (block.kind === "hard" && !cracked) {
          ctx.fillStyle = WHITE;
          for (const dx of [9, BLOCK_W - 9]) {
            ctx.beginPath();
            ctx.arc(block.x + dx, block.y + BLOCK_H / 2, 3, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        if (block.kind === "gamble") {
          ctx.fillStyle = WHITE;
          ctx.font = "900 17px 'Hiragino Maru Gothic ProN','M PLUS Rounded 1c',sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("？", block.x + BLOCK_W / 2, block.y + BLOCK_H / 2 + 1);
        }
        if (block.kind === "treasure") {
          ctx.fillStyle = INK;
          ctx.font = "900 16px 'Hiragino Maru Gothic ProN','M PLUS Rounded 1c',sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("★", block.x + BLOCK_W / 2, block.y + BLOCK_H / 2 + 1);
        }
        if (cracked) {
          ctx.strokeStyle = WHITE;
          ctx.lineWidth = 3;
          ctx.lineJoin = "round";
          ctx.beginPath();
          ctx.moveTo(block.x + 6, block.y + 5);
          ctx.lineTo(block.x + BLOCK_W * 0.4, block.y + BLOCK_H * 0.55);
          ctx.lineTo(block.x + BLOCK_W * 0.6, block.y + 6);
          ctx.lineTo(block.x + BLOCK_W - 6, block.y + BLOCK_H - 5);
          ctx.stroke();
        }
      }

      /* 賭けカプセル */
      for (const c of g.capsules) {
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(reduced ? 0 : Math.sin(g.elapsed * 7 + c.x) * 0.25);
        ctx.fillStyle = YELLOW;
        ctx.beginPath();
        ctx.roundRect(-16, -10, 32, 20, 10);
        ctx.fill();
        ctx.fillStyle = RED;
        ctx.beginPath();
        ctx.roundRect(0, -10, 16, 20, 10);
        ctx.fill();
        ctx.fillRect(0, -10, 6, 20);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.roundRect(-16, -10, 32, 20, 10);
        ctx.stroke();
        ctx.fillStyle = INK;
        ctx.font = "900 14px 'Hiragino Maru Gothic ProN','M PLUS Rounded 1c',sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("？", 0, 1);
        ctx.restore();
      }

      /* パーティクル */
      for (const p of g.particles) {
        ctx.globalAlpha = Math.max(0, p.life / 0.55);
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      }
      ctx.globalAlpha = 1;

      /* 発射の向き */
      if (g.freeze > 0) {
        ctx.fillStyle = INK;
        for (let i = 1; i <= 4; i++) {
          const d = i * 20;
          ctx.beginPath();
          ctx.arc(
            g.ball.x + Math.sin(g.launchAngle) * d,
            g.ball.y - Math.cos(g.launchAngle) * d,
            3.5,
            0,
            Math.PI * 2,
          );
          ctx.fill();
        }
      }

      /* パドル（賭けで長さが変わる・当たると少しつぶれる） */
      const pw = paddleWidth(g.effect) * (1 + g.paddleSquash * 0.08);
      const ph = PADDLE_H * (1 - g.paddleSquash * 0.3);
      ctx.fillStyle = g.effect === "narrow" ? RED : BLUE;
      ctx.beginPath();
      ctx.roundRect(g.paddleX - pw / 2, PADDLE_Y + (PADDLE_H - ph), pw, ph, 7);
      ctx.fill();
      ctx.fillStyle = YELLOW;
      ctx.beginPath();
      ctx.roundRect(g.paddleX - 14, PADDLE_Y + 3, 28, Math.max(4, ph - 6), 4);
      ctx.fill();

      /* ボールの軌跡 */
      if (!reduced) {
        g.trail.forEach((t, i) => {
          ctx.save();
          ctx.globalAlpha = (i / g.trail.length) * 0.22;
          ctx.fillStyle = pierce ? YELLOW : RED;
          ctx.beginPath();
          ctx.arc(t.x, t.y, BALL_R * (0.4 + (i / g.trail.length) * 0.5), 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        });
      }

      /* ボールは1つ */
      const r = pierce ? BALL_R + 3 : BALL_R;
      ctx.fillStyle = pierce ? YELLOW : RED;
      ctx.beginPath();
      ctx.arc(g.ball.x, g.ball.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = WHITE;
      ctx.beginPath();
      ctx.arc(g.ball.x - r * 0.35, g.ball.y - r * 0.35, r * 0.32, 0, Math.PI * 2);
      ctx.fill();

      /* 浮き文字 */
      ctx.font = "800 15px 'Hiragino Maru Gothic ProN','M PLUS Rounded 1c',sans-serif";
      ctx.textAlign = "center";
      for (const f of g.floats) {
        ctx.globalAlpha = Math.max(0, f.life / 0.7);
        ctx.fillStyle = INK;
        ctx.fillText(f.text, f.x, f.y);
      }
      ctx.globalAlpha = 1;
    };

    const frame = (now: number) => {
      const g = gameRef.current;
      const dt = Math.max(0, Math.min(0.033, (now - last) / 1000));
      last = now;
      if (!g.finished) step(g, dt);
      draw(g);
      const nextHud: Hud = {
        time: Math.ceil(g.timeLeft),
        score: g.score,
        combo: g.combo,
        wave: g.wave,
        effect: g.effect,
        effectLeft: Math.ceil(g.effectLeft),
        discovered: g.discovered,
        message: g.message,
        mood: g.mood,
        stage: g.stage,
      };
      const key = JSON.stringify(nextHud);
      if (key !== hudKeyRef.current) {
        hudKeyRef.current = key;
        setHud(nextHud);
      }
      if (!g.finished) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [screen, paused, beep]);

  const movePaddle = (clientX: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * W;
    const pw = paddleWidth(gameRef.current.effect);
    gameRef.current.paddleX = Math.max(pw / 2, Math.min(W - pw / 2, x));
  };

  /* 操作: 画面のどこでも指をずらすと、その分だけパドルが動く（指で隠れない）。
     マウスはカーソル位置にそのまま追従する。 */
  const onPlayPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (paused) return;
    if ((e.target as HTMLElement).closest("button")) return;
    if (e.pointerType === "mouse") {
      if (dragRef.current.pointers.size > 0) return;
      movePaddle(e.clientX);
      return;
    }
    e.preventDefault();
    const drag = dragRef.current;
    drag.pointers.set(e.pointerId, e.clientX);
    if (drag.primary === null) drag.primary = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* キャプチャできなくても画面内のなぞりは続く */
    }
  };
  const onPlayPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (e.pointerType === "mouse") {
      if (drag.pointers.size > 0) return;
      movePaddle(e.clientX);
      return;
    }
    const lastX = drag.pointers.get(e.pointerId);
    if (lastX === undefined) return;
    drag.pointers.set(e.pointerId, e.clientX);
    if (drag.primary !== e.pointerId) return;
    const rectWidth = canvasRef.current?.getBoundingClientRect().width ?? W;
    gameRef.current.paddleX = dragPaddleX(
      gameRef.current.paddleX,
      e.clientX - lastX,
      rectWidth,
      paddleWidth(gameRef.current.effect),
    );
  };
  const onPlayPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    drag.pointers.delete(e.pointerId);
    if (drag.primary === e.pointerId) {
      /* 残っている指へ、その位置から跳ばずに引き継ぐ */
      drag.primary = drag.pointers.keys().next().value ?? null;
    }
  };

  const rank = result ? rankFor(result.score) : "D";
  const rankColor =
    rank === "S" ? YELLOW : rank === "A" ? RED : rank === "B" ? BLUE : rank === "C" ? GREEN : INK;

  return (
    <div style={{ background: SKY, color: INK }}>
      <SafeAreaTopScrim backgroundColor={SKY} />
      <OneScreen maxWidth={430} className="px-4">
        {screen === "title" && (
          <>
          <OneScreen.Fill scroll>
          <div className="flex min-h-full flex-col items-center justify-center py-4">
            <h1 className="text-center text-[44px] font-black leading-tight tracking-wide">
              ブロック
              <br />
              くずし
            </h1>
            <p className="mt-1 text-lg font-black">ボールは1つ。？は、賭け。</p>

            {/* 絵で伝える: ブロック壁・ボール・パドル・鳥 */}
            <div className="pointer-events-none relative mt-5 w-full max-w-[340px]" aria-hidden="true">
              <div className="rounded-[10px] bg-white p-3">
                {ROW_COLORS.map((color, row) => (
                  <div key={row} className="mb-1.5 flex gap-1.5 last:mb-0">
                    {Array.from({ length: COLS }).map((_, col) => (
                      <div
                        key={col}
                        className="flex h-[18px] flex-1 items-center justify-center rounded-[5px] text-[12px] font-black"
                        style={{
                          background:
                            row === 2 && col === 3 ? WHITE :
                            row === 3 && col === 5 ? YELLOW : color,
                          color: row === 3 && col === 5 ? INK : WHITE,
                          border: row === 2 && col === 3 ? `2px dashed ${BLUE}` : undefined,
                        }}
                      >
                        {(row === 1 && col === 2) || (row === 4 && col === 6) ? "？" :
                         row === 3 && col === 5 ? "★" : ""}
                      </div>
                    ))}
                  </div>
                ))}
                <div className="relative mt-3 h-[64px]">
                  <div
                    className="absolute flex h-[20px] w-[38px] items-center justify-center rounded-full border-2 text-[13px] font-black"
                    style={{ background: `linear-gradient(90deg, ${YELLOW} 50%, ${RED} 50%)`, borderColor: INK, color: INK, left: "18%", top: 6, transform: "rotate(-14deg)" }}
                  >
                    ？
                  </div>
                  <div
                    className="absolute h-[18px] w-[18px] rounded-full"
                    style={{ background: RED, left: "52%", top: 2 }}
                  />
                  <div
                    className="absolute bottom-1 h-[12px] w-[92px] rounded-full"
                    style={{ background: BLUE, left: "38%" }}
                  />
                  <div
                    className="absolute bottom-[5px] h-[6px] w-[30px] rounded-full"
                    style={{ background: YELLOW, left: "47%" }}
                  />
                </div>
              </div>
              <div className="absolute -right-2 -top-9">
                <Bird mood="party" size={92} />
              </div>
            </div>

            <div className="mt-5 w-full max-w-[340px] space-y-2 text-[15px] font-bold">
              <p className="flex items-center gap-3">
                <span className="inline-block h-[14px] w-[54px] shrink-0 rounded-full" style={{ background: BLUE }} aria-hidden="true" />
                なぞって動かす。それだけ
              </p>
              <p className="flex items-center gap-3">
                <span className="flex h-[20px] w-[54px] shrink-0 items-center justify-center rounded-full border-2 text-[13px] font-black" style={{ background: `linear-gradient(90deg, ${YELLOW} 50%, ${RED} 50%)`, borderColor: INK, color: INK }} aria-hidden="true">？</span>
                受ける＝賭け（半分あたり）／よける＝安全
              </p>
              <p className="flex items-center gap-3">
                <span className="flex h-[20px] w-[54px] shrink-0 items-center justify-center rounded-[5px] text-[14px] font-black" style={{ background: YELLOW, color: INK }} aria-hidden="true">★</span>
                空きのとなりを壊すと、隠しが出る
              </p>
              <p className="flex items-center gap-3">
                <span className="inline-block h-[18px] w-[18px] shrink-0 rounded-full" style={{ background: RED, marginLeft: 18, marginRight: 18 }} aria-hidden="true" />
                落とすと -{MISS_PENALTY}びょう・効果も消える
              </p>
            </div>

            {best && (
              <p className="mt-5 rounded-[10px] bg-white px-4 py-2 text-base font-black">
                ベスト {best.score.toLocaleString()} 点
                <span className="ml-2 text-sm font-bold">
                  ランク {rankFor(best.score)}
                </span>
              </p>
            )}

          </div>
          </OneScreen.Fill>
          <div className="flex shrink-0 flex-col items-center pb-3 pt-1">
            <button
              type="button"
              onClick={startGame}
              className="mt-2 w-full max-w-[340px] rounded-[10px] border-[3px] py-4 text-2xl font-black active:translate-y-1"
              style={{
                background: YELLOW,
                borderColor: INK,
                boxShadow: `0 5px 0 ${INK}`,
              }}
            >
              スタート
            </button>
            <button
              type="button"
              onClick={() => {
                setTestResults(runSelfTest());
                setShowTest(true);
              }}
              className="mt-1 px-4 py-2 text-sm font-bold underline underline-offset-4"
            >
              じぶんテスト
            </button>
          </div>
          </>
        )}

        {screen === "playing" && (
          <div
            className="flex min-h-0 flex-1 touch-none select-none flex-col overscroll-none py-2 [-webkit-touch-callout:none]"
            onPointerDown={onPlayPointerDown}
            onPointerMove={onPlayPointerMove}
            onPointerUp={onPlayPointerEnd}
            onPointerCancel={onPlayPointerEnd}
            onLostPointerCapture={onPlayPointerEnd}
            onContextMenu={(e) => e.preventDefault()}
          >
            {/* 鳥の応援 */}
            <div className="flex items-end gap-2">
              <Bird mood={hud.mood} size={58} />
              <p
                key={hud.message}
                className="bubble-pop pointer-events-none relative mb-2 rounded-[10px] bg-white px-3 py-2 text-[15px] font-black"
                role="status"
              >
                {hud.message}
              </p>
              <div className="ml-auto mb-1 flex gap-2">
                <button
                  type="button"
                  aria-label={soundOn ? "音を消す" : "音を出す"}
                  onClick={() => setSoundOn((s) => !s)}
                  className="rounded-[10px] border-[3px] bg-white px-2.5 py-1 text-sm font-black"
                  style={{ borderColor: INK }}
                >
                  {soundOn ? "音あり" : "音なし"}
                </button>
                <button
                  type="button"
                  aria-label={paused ? "再開する" : "一時停止する"}
                  onClick={() => setPaused((p) => !p)}
                  className="rounded-[10px] border-[3px] bg-white px-2.5 py-1 text-sm font-black"
                  style={{ borderColor: INK }}
                >
                  {paused ? "再開" : "休む"}
                </button>
              </div>
            </div>

            {/* スコアと時間 */}
            <div className="mt-2 flex items-center gap-3">
              <p className="text-sm font-black">
                のこり{" "}
                <span
                  className="text-[28px] leading-none"
                  style={{ color: hud.time <= 10 ? RED : INK }}
                >
                  {hud.time}
                </span>
              </p>
              <div className="pointer-events-none h-[14px] flex-1 overflow-hidden rounded-full bg-white" aria-hidden="true">
                <div
                  className="h-full rounded-full transition-[width] duration-200"
                  style={{
                    width: `${(hud.time / GAME_SECONDS) * 100}%`,
                    background: hud.time <= 10 ? RED : BLUE,
                  }}
                />
              </div>
              <p className="text-right text-sm font-black">
                スコア{" "}
                <span className="text-[22px] leading-none">
                  {hud.score.toLocaleString()}
                </span>
              </p>
            </div>

            {/* 波と賭けの効果 */}
            <div className="mt-2 flex items-center gap-2">
              <div className="pointer-events-none flex items-center gap-1" aria-label={`第${hud.wave}波`}>
                {[1, 2, 3].map((w) => (
                  <span
                    key={w}
                    className="inline-block rounded-full"
                    style={{
                      width: w === hud.wave ? 26 : 14,
                      height: 14,
                      background: w <= hud.wave ? (hud.wave >= 3 ? RED : YELLOW) : WHITE,
                      transition: "width 200ms",
                    }}
                  />
                ))}
              </div>
              <p className="text-sm font-black" style={{ color: hud.wave >= 3 ? RED : INK }}>
                {hud.wave >= 3 ? "ラスト2倍！" : hud.wave === 2 ? "？が光る" : "みつけよう"}
              </p>
              {hud.effect && (
                <p
                  className="rounded-full px-2.5 py-0.5 text-sm font-black"
                  style={{
                    background: hud.effect === "narrow" || hud.effect === "fast" ? RED : YELLOW,
                    color: hud.effect === "narrow" || hud.effect === "fast" ? WHITE : INK,
                  }}
                >
                  {hud.effect === "wide" ? "ながい" : hud.effect === "pierce" ? "貫通2倍" : hud.effect === "narrow" ? "ちいさい" : "はやい"}
                  {" "}{hud.effectLeft}
                </p>
              )}
              <div className="ml-auto flex shrink-0 items-center gap-2">
                {hud.discovered > 0 && (
                  <p className="text-sm font-black">★×{hud.discovered}</p>
                )}
                {hud.combo >= 2 && (
                  <p className="text-sm font-black" style={{ color: RED }}>
                    {hud.combo}コンボ！
                  </p>
                )}
                {hud.stage >= 2 && (
                  <p className="text-sm font-black">ステージ{hud.stage}</p>
                )}
              </div>
            </div>

            <div className="mt-2 flex min-h-0 flex-1 items-center justify-center [container-type:size]">
            <div
              className="relative w-[min(100%,360px)]"
              style={{ width: `min(100cqw, calc(100cqh * ${W / H}))` }}
            >
              <canvas
                ref={canvasRef}
                width={W * 2}
                height={H * 2}
                aria-label="ブロックくずしの盤面。画面をなぞるとパドルが動きます"
                className="block h-auto w-full rounded-[10px] border-[3px] bg-white"
                style={{ borderColor: INK }}
              />
              {paused && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 rounded-[10px] bg-white/85">
                  <Bird mood="normal" size={84} />
                  <p className="text-2xl font-black">ひとやすみ</p>
                  <button
                    type="button"
                    onClick={() => setPaused(false)}
                    className="rounded-[10px] border-[3px] px-8 py-3 text-xl font-black active:translate-y-1"
                    style={{
                      background: YELLOW,
                      borderColor: INK,
                      boxShadow: `0 5px 0 ${INK}`,
                    }}
                  >
                    つづける
                  </button>
                  <button
                    type="button"
                    onClick={() => setScreen("title")}
                    className="px-4 py-2 text-base font-bold underline underline-offset-4"
                  >
                    タイトルへ戻る
                  </button>
                </div>
              )}
            </div>
            </div>
            <p className="mt-2 shrink-0 pb-1 text-center text-sm font-bold">
              なぞるだけ。？は受ける？よける？
            </p>
          </div>
        )}

        {screen === "result" && result && (
          <>
          <OneScreen.Fill scroll>
          <div className="flex min-h-full flex-col items-center justify-center py-4">
            <div className="flex items-end gap-2">
              <Bird mood={rank === "S" || rank === "A" ? "party" : "normal"} size={96} />
              <p className="bubble-pop pointer-events-none mb-3 rounded-[10px] bg-white px-3 py-2 text-base font-black">
                {rank === "S"
                  ? "すごい！ぜんぶ壊す勢い！"
                  : rank === "A"
                    ? "やったね！あと少しでS！"
                    : rank === "B"
                      ? "いい感じ！その調子！"
                      : rank === "C"
                        ? "おつかれさま！次いこう！"
                        : "ドンマイ！もう1回いこう！"}
              </p>
            </div>

            <div
              className="pop-in mt-4 flex h-[128px] w-[128px] items-center justify-center rounded-full border-[3px]"
              style={{ background: rankColor, borderColor: INK }}
              aria-label={`ランク ${rank}`}
            >
              <span
                className="text-[76px] font-black leading-none"
                style={{ color: rank === "S" ? INK : WHITE }}
              >
                {rank}
              </span>
            </div>

            <p className="mt-4 text-lg font-black">
              スコア{" "}
              <span className="text-[40px] leading-none">
                {shownScore.toLocaleString()}
              </span>{" "}
              点
            </p>
            {isRecord && (
              <p
                className="pop-in mt-2 rounded-[10px] border-[3px] px-4 py-1.5 text-lg font-black"
                style={{ background: YELLOW, borderColor: INK }}
              >
                ベスト更新！
              </p>
            )}
            {saveFailed && (
              <div className="mt-2 flex items-center gap-3">
                <p className="text-sm font-bold" style={{ color: RED }}>
                  ベストを保存できませんでした
                </p>
                <button
                  type="button"
                  disabled={saveScore.isPending}
                  onClick={() =>
                    saveScore.mutate({
                      score: result.score,
                      broken: result.broken,
                      maxCombo: result.maxCombo,
                    })
                  }
                  className="rounded-[10px] border-[3px] bg-white px-3 py-1.5 text-sm font-black disabled:opacity-50"
                  style={{ borderColor: INK }}
                >
                  {saveScore.isPending ? "保存中…" : "もう一度保存"}
                </button>
              </div>
            )}

            <div className="mt-5 grid w-full max-w-[340px] grid-cols-3 gap-2 text-center">
              {[
                { label: "壊した数", value: `${result.broken}個` },
                { label: "発見 ★", value: `${result.discovered}個` },
                {
                  label: "賭け あたり",
                  value: result.gambleTotal > 0 ? `${result.gambleWin}/${result.gambleTotal}` : "0回",
                },
              ].map((item) => (
                <div key={item.label} className="rounded-[10px] bg-white px-2 py-3">
                  <p className="text-[22px] font-black leading-none">{item.value}</p>
                  <p className="mt-1.5 text-[13px] font-bold">{item.label}</p>
                </div>
              ))}
            </div>

            {best && (
              <p className="mt-4 text-base font-black">
                ベスト {best.score.toLocaleString()} 点（{best.plays}回プレイ）
              </p>
            )}

          </div>
          </OneScreen.Fill>
          <div className="flex shrink-0 flex-col items-center pb-3 pt-1">
            <button
              type="button"
              onClick={startGame}
              className="mt-2 w-full max-w-[340px] rounded-[10px] border-[3px] py-4 text-2xl font-black active:translate-y-1"
              style={{
                background: YELLOW,
                borderColor: INK,
                boxShadow: `0 5px 0 ${INK}`,
              }}
            >
              もういっかい
            </button>
            <button
              type="button"
              onClick={() => setScreen("title")}
              className="mt-1 px-4 py-2 text-base font-bold underline underline-offset-4"
            >
              タイトルへ
            </button>
          </div>
          </>
        )}

        {showTest && (
          <div
            className="fixed inset-0 z-10 flex items-center justify-center p-4"
            style={{ background: "rgba(20,50,79,0.55)" }}
            role="dialog"
            aria-label="じぶんテストの結果"
          >
            <div className="max-h-full w-full max-w-[360px] overflow-y-auto rounded-[10px] border-[3px] bg-white p-5" style={{ borderColor: INK }}>
              <div className="flex items-center gap-3">
                <Bird mood="party" size={52} />
                <h2 className="text-xl font-black">じぶんテスト</h2>
              </div>
              <ul className="mt-4 space-y-2.5">
                {testResults.map((t) => (
                  <li key={t.label} className="flex items-start gap-2.5 text-[15px] font-bold">
                    <span
                      className="mt-0.5 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full text-sm font-black text-white"
                      style={{ background: t.ok ? GREEN : RED }}
                      aria-hidden="true"
                    >
                      {t.ok ? "✓" : "×"}
                    </span>
                    {t.label}
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-center text-base font-black">
                {testResults.every((t) => t.ok)
                  ? "ぜんぶOK！あそべるよ"
                  : "直すところがあるみたい"}
              </p>
              <button
                type="button"
                onClick={() => setShowTest(false)}
                className="mt-4 w-full rounded-[10px] border-[3px] py-3 text-lg font-black active:translate-y-1"
                style={{
                  background: YELLOW,
                  borderColor: INK,
                  boxShadow: `0 5px 0 ${INK}`,
                }}
              >
                とじる
              </button>
            </div>
          </div>
        )}
      </OneScreen>
    </div>
  );
}
