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
/* あおまる基準v2（ゲーム色 #3f9fd8）透過PNGをbase64埋め込み。外部リクエストなし。 */
const AOMARU = {
  side: "data:image/png;base64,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",
} as const;

function Bird({ mood, size }: { mood: Mood; size: number }) {
  const cls = mood === "party" ? "bird-party" : mood === "sad" ? "" : "bird-hop";
  return (
    <img
      src={AOMARU.side}
      alt="青い鳥"
      draggable={false}
      className={`pointer-events-none ${cls}`}
      style={{
        width: size,
        height: size * 0.92,
        objectFit: "contain",
        display: "block",
        filter: mood === "sad" ? "saturate(0.45)" : undefined,
      }}
    />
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
