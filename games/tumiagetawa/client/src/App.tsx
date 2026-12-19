import { Fragment, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

/* つみあげタワー — 左右に動く荷物をタップで落として積むミニゲーム
   あおまる商店街の共通型紙（リッチ版）:
   - 色の配分: 支配色60-70%＝紙色（低彩度・大面積）/ 副色20-30%＝鳥青（塔・荷物・UI主面、
     大面積ほど彩度を落とす）/ アクセント10%以下＝黄（ぴったり・旗・小ハイライトだけ）。
     墨は青み黒、副次文字は同系の薄墨。光は暖かく・影は冷たく色相を10-20°ずらし、
     文字のコントラストは4.5:1以上（黄地は墨文字）。意味色は意味のある時だけ出す
   - 背景は空気: 遠景・中景・前景は薄く静かに、視差も弱く。リッチさは塔とぴったり/崩落演出に寄せる。グラデーション・ぼかし影は使わず、影は硬い面影1種
   - 素材は描き分けで示す: 木箱は板目と釘、布は縫い目、紙は貼り紙、のれんは布の揺れ
   - 枠は 0 / 2 / 3px の墨線。角丸12px。文字は 12 / 14 / 17 / 22 / 32。余白は 4/8/12/16/24/32
   - 鳥はシンプルな青い鳥＋黄のマフラー。表情は部品の組み替え、動きは羽ばたきと跳ねで作る */

const W = 360; // logical stage width
const BH = 30; // block height
const BASE_OFF = 196; // 塔の基準位置。下の操作部（次の一手＋2択＋落とす）に荷物が隠れない高さ。判定はxの重なりだけなので不変
const INIT_W = 188;
const MAX_W = 198;
const PERFECT_TOL = 7;
const RECOVER = 10;
const FONT =
  '"Hiragino Maru Gothic ProN", "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", "Meiryo", sans-serif';

/* 色の型紙（配分は上のコメント参照） */
const INK = "#26303A"; // 墨＝青み黒（輪郭・主文字）
const DIM = "#5A6B78"; // 副次文字（墨と同系の薄墨。紙地で4.5:1以上）
const PAPER = "#F7F0DF"; // 紙色＝支配色。背景の大面積はこの低彩度で占める
const PAPER_LIGHT = "#FDF9EF"; // 紙の明部（荷物の明面・札・おなか。小面積だけ）
const PAPER_DEEP = "#EADFC6"; // 紙の影部（地面・紙の荷物の面。暖かい影）
const BLUE = "#3A7CA5"; // 鳥青（塔・荷物・鳥の主面。文字は乗せない）
const BLUE_DEEP = "#2E6FA8"; // 鳥青の濃部（UI主面・ボタン。紙文字で4.5:1以上）
const BLUE_PALE = "#C3D5DF"; // 鳥青の淡部（大面積ほど彩度を落とす: 荷物の明面・遠景）
const BLUE_MIST = "#E2EAF0"; // 鳥青の最淡部（結果の理由欄など静かな面）
const YELLOW = "#F2B33D"; // 黄＝アクセント10%以下（ぴったり・旗・小ハイライトだけ。黄地は墨文字）
const VERMILION = YELLOW; // 旧名の互換（旗の小面だけ）
const WOOD = "#BFA27E"; // 木の茶は彩度を落として脇役に（台座・看板・手前の箱。墨文字で4.5:1以上）
const WARM_LIGHT = "#F3DFA8"; // 暖かい光の面（太陽・窓・提灯。黄の原色ではなく淡く）
const HEAVY_FILL = "#2C4A5E"; // 重い荷物は黄の大面にせず、濃い青灰＋黄の小帯で示す
/* 青い鳥は鳥青2色＋紙色＋黄の小面だけで作る */
const BIRD_BLUE = BLUE;
const BIRD_BLUE_DEEP = BLUE_DEEP;
const BIRD_BELLY = PAPER_LIGHT;
const BIRD_CHEEK = "#C98A5E"; // ほっぺだけ暖かい薄茶（意味のある時だけの色・小面）
const BIRD_FOOT = YELLOW;

/* 荷物は鳥青・淡青・濃青・紙の繰り返し。副色は塔に集め、黄は塔に使わない */
const PALETTE = [BLUE, BLUE_PALE, BLUE_DEEP, PAPER_DEEP];

type Phase = "title" | "playing" | "gameover" | "result";
type BlockKind = "normal" | "heavy" | "nest" | "flag";
type Cargo = "safe" | "risky";
function riskyLabel(level:number){return ["スイカ","金庫","まるい樽","大きな壺"][level%4]??"スイカ";}
function kindFor(level:number):BlockKind{ if(level>0&&level%9===6) return "nest"; if(level>0&&level%9===0) return "flag"; if(level>=5&&level%4===1) return "heavy"; return "normal"; }
/* 終わった理由（判定は変えず、表示のためだけに記録する） */
type EndReason = "" | "miss-left" | "miss-right" | "time" | "flag";
function endReasonText(r: EndReason): string {
  if (r === "miss-right") return "右にずれて落ちた";
  if (r === "miss-left") return "左にずれて落ちた";
  if (r === "time") return "60秒おわり";
  if (r === "flag") return "旗で完成";
  return "落ちて終わった";
}
function titleFor(h:number,perfects:number,heavy:number){ if(h>=25) return "塔の名人"; if(h>=17) return "空に近い積み手"; if(heavy>=3) return "重いの専門"; if(perfects>=5) return "ぴったり職人"; if(h<=4) return "崩し屋"; return "まるっと積み手"; }
/* 鳥の表情: 0通常 1喜び 2驚き 3悔しさ（集中は運搬中に自動で出る） */
type BirdMood = 0 | 1 | 2 | 3;

interface Block { x: number; w: number; level: number; kind?: BlockKind; cargo?: Cargo; round?: boolean; cracked?: boolean; heavyPerfect?: boolean }
/* 重さが塔に残る（第2周）: 下半分の重い荷物は重し（ぴったりで最大）、
   上1/3は頭でっかち。塔が伸びるほど昔の重い荷物が重しに変わる */
function weightProfile(blocks: Block[]) {
  const height = blocks.length - 1;
  let ballast = 0, ballastCount = 0, topHeavy = 0, topHeavyCount = 0;
  const ballastLevels = new Set<number>();
  for (const b of blocks) {
    if (b.kind !== "heavy" || height < 6) continue;
    if (b.level * 2 <= height) { ballast += b.heavyPerfect ? 1 : 0.6; ballastCount += 1; ballastLevels.add(b.level); }
    else if (b.level * 3 > height * 2 && height >= 9) { topHeavy += b.heavyPerfect ? 0.5 : 1; topHeavyCount += 1; }
  }
  return { ballast, ballastCount, topHeavy, topHeavyCount, ballastLevels };
}
function isRoundRisky(level: number) { return level % 4 !== 1; } // スイカ・まるい樽・大きな壺（金庫は四角）
interface Falling {
  x: number; y: number; w: number; vy: number; vx: number;
  rot: number; vr: number; color: string; alpha: number;
}
interface Particle {
  x: number; y: number; vx: number; vy: number;
  life: number; maxLife: number; color: string; size: number; grav: number;
  shape: 0 | 1 | 2; // 0紙吹雪 1星 2ほこり
}
interface FloatText {
  x: number; y: number; text: string; life: number; color: string; size: number;
}

interface GameState {
  phase: Phase;
  blocks: Block[];
  moving: { x: number; w: number; dir: number; kind: BlockKind; cargo: Cargo; vx: number } | null;
  sway: number; gravity: number; danger: number; timeLeft: number; elapsed: number;
  choiceMade: boolean; gustWarnUntil: number; gustUntil: number; nextGustAt: number; gustDir: number;
  perchUntil: number; lastPerch: number; flagFinale: boolean; finaleGustAt: number; finaleGustDone: boolean; swayPhase: number;
  endReason: EndReason; lastEvent: string;
  score: number; heavyPlaced: number; retries: number; undo: {blocks:Block[];perfects:number;combo:number;score:number;heavyPlaced:number;movingW:number;finaleGustDone:boolean}|null; wind: number;
  falling: Falling[];
  particles: Particle[];
  texts: FloatText[];
  camera: number;
  perfects: number;
  combo: number;
  maxCombo: number;
  lockUntil: number;
  overAt: number;
  flash: number;
  shake: number;
  time: number;
  /* --- ステージ演出（レイヤー）用 --- */
  camVel: number; // カメラ上昇速度（前景の流れに使う）
  birdX: number;
  birdY: number;
  birdVX: number;
  birdReact: BirdMood;
  birdReactUntil: number;
  lastPlacedLevel: number;
  lastPlacedAt: number;
  reduced: boolean;
}

function colorFor(level: number): string {
  return PALETTE[level % PALETTE.length] ?? VERMILION;
}

function rankFor(height: number): { rank: string; label: string; color: string } {
  if (height >= 25) return { rank: "S", label: "空まで届くタワー職人！", color: BLUE_DEEP };
  if (height >= 17) return { rank: "A", label: "かなり高い！あと少しで空", color: BLUE_DEEP };
  if (height >= 10) return { rank: "B", label: "いい積みっぷり", color: BLUE_DEEP };
  return { rank: "C", label: "まずは土台から、もう一回！", color: DIM };
}

/* ---------- sound (WebAudio, generated) ---------- */
class Sfx {
  ctx: AudioContext | null = null;
  enabled = true;

  ensure() {
    try {
    if (!this.ctx) {
      const AC = window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx?.state === "suspended") void this.ctx.resume();
    } catch { return null; }
    return this.ctx;
  }

  tone(freq: number, dur: number, type: OscillatorType, vol: number, delay = 0, slideTo?: number) {
    if (!this.enabled) return;
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  noise(dur: number, vol: number, freq: number) {
    if (!this.enabled) return;
    const ctx = this.ensure();
    if (!ctx) return;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.value = vol;
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start();
  }

  start() { this.tone(523, 0.12, "triangle", 0.16); this.tone(784, 0.16, "triangle", 0.16, 0.09); }
  place() { this.tone(190, 0.1, "triangle", 0.22, 0, 120); this.noise(0.05, 0.05, 900); }
  cut() { this.place(); this.noise(0.16, 0.12, 500); }
  perfect(combo: number) {
    const scale = [523, 587, 659, 784, 880, 1047, 1175, 1319];
    const f = scale[Math.min(combo - 1, scale.length - 1)] ?? 523;
    this.tone(f, 0.18, "sine", 0.22);
    this.tone(f * 2, 0.22, "sine", 0.1, 0.05);
    if (combo >= 3) {
      this.tone(1568, 0.25, "sine", 0.12, 0.1);
      this.tone(2093, 0.3, "sine", 0.08, 0.16);
    }
  }
  gameOver() {
    this.tone(392, 0.25, "triangle", 0.18, 0, 330);
    this.tone(330, 0.3, "triangle", 0.18, 0.18, 262);
    this.tone(262, 0.45, "triangle", 0.18, 0.38, 196);
  }
  record() {
    [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.22, "triangle", 0.18, i * 0.11));
    this.tone(1319, 0.4, "triangle", 0.16, 0.46);
  }
}

function freshGame(demo: boolean): GameState {
  const blocks: Block[] = [{ x: (W - INIT_W) / 2, w: INIT_W, level: 0 }];
  if (demo) {
    const offsets = [0, 6, -5, 7, -6, 5, -4];
    offsets.forEach((off, i) => {
      const w = 172 - i * 7;
      blocks.push({ x: (W - w) / 2 + off, w, level: i + 1, kind: kindFor(i+1) });
    });
  }
  return {
    phase: demo ? "title" : "playing",
    blocks,
    moving: { x: 0, w: demo ? 112 : INIT_W, dir: 1, kind: demo ? "flag" : kindFor(1), cargo: "safe", vx: 0 },
    sway: 0, gravity: 0, danger: 0, timeLeft: 60, elapsed: 0, choiceMade: false,
    gustWarnUntil: 0, gustUntil: 0, nextGustAt: 14, gustDir: 1, perchUntil: 0, lastPerch: 0, flagFinale: false, finaleGustAt: 0, finaleGustDone: false, swayPhase: 0,
    endReason: "", lastEvent: "",
    score: 0, heavyPlaced: 0, retries: 2, undo: null, wind: 0,
    falling: [],
    particles: [],
    texts: [],
    camera: 0,
    perfects: 0,
    combo: 0,
    maxCombo: 0,
    lockUntil: 0,
    overAt: 0,
    flash: 0,
    shake: 0,
    time: 0,
    camVel: 0,
    birdX: W / 2,
    birdY: 180,
    birdVX: 0,
    birdReact: 0,
    birdReactUntil: 0,
    lastPlacedLevel: -1,
    lastPlacedAt: 0,
    reduced: false,
  };
}

export function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const sizeRef = useRef({ w: W, h: 640, scale: 1 });
  const gameRef = useRef<GameState>(freshGame(true));
  const sfxRef = useRef(new Sfx());
  const submittedRef = useRef(false);
  const reducedRef = useRef(
    typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  const [phase, setPhase] = useState<Phase>("title");
  const [hud, setHud] = useState({ height: 0, perfects: 0, combo: 0, score: 0, retries: 2, wind: 0, kind: "normal" as BlockKind, gravity:0, danger:0, timeLeft:60, cargo:"safe" as Cargo, choiceMade:false, gustWarn:false, gust:false, perch:false, level:1, endReason:"" as EndReason, lastEvent:"", ballast:0, topHeavy:0 });
  const [copied,setCopied]=useState(false);
  const [soundOn, setSoundOn] = useState(() => {
    try { return localStorage.getItem("tumiage-sound") !== "off"; } catch { return true; }
  });
  const [result, setResult] = useState<{
    height: number; perfects: number; maxCombo: number; isNewRecord: boolean; score:number; heavyPlaced:number; endReason: EndReason;
  } | null>(null);
  const [paused, setPaused] = useState(false);
  /* 操作ガード類: 画面遷移直後の二度押し・復帰直後のタップ・複数指の
     同時押しで落下や再開が誤爆しないための時刻と押下中ポインタ */
  const pausedRef = useRef(false);
  const pausedAtRef = useRef(0);
  const dropGuardUntilRef = useRef(0);
  const transitionGuardUntilRef = useRef(0);
  const pendingFinishRef = useRef(false);
  const activePointersRef = useRef(new Map<number, { at: number; type: string }>());
  const [localBest, setLocalBest] = useState(() => {
    try { return Number(localStorage.getItem("tumiage-best") ?? 0) || 0; } catch { return 0; }
  });

  const queryClient = useQueryClient();
  const stats = useQuery({ queryKey: ["stats"], queryFn: () => api.getStats({}) });
  const best = Math.max(stats.data?.bestHeight ?? 0, localBest);

  const submit = useMutation({
    mutationFn: (args: { height: number; perfects: number }) => api.submitResult(args),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["stats"] }),
    /* 失敗は結果パネル内の「保存できませんでした／再試行」で表示する */
    onError: () => {},
  });
  const submitRef = useRef(submit.mutate);
  submitRef.current = submit.mutate;
  const submitResetRef = useRef(submit.reset);
  submitResetRef.current = submit.reset;

  useEffect(() => {
    gameRef.current.reduced = reducedRef.current;
  }, []);

  useEffect(() => {
    sfxRef.current.enabled = soundOn;
    try { localStorage.setItem("tumiage-sound", soundOn ? "on" : "off"); } catch { /* ignore */ }
  }, [soundOn]);

  const spawnParticles = useCallback(
    (x: number, y: number, colors: string[], n: number, power = 1, shape: 0 | 1 | 2 = 0) => {
      const g = gameRef.current;
      const count = reducedRef.current ? Math.ceil(n / 3) : n;
      for (let i = 0; i < count; i++) {
        const ang = Math.random() * Math.PI * 2;
        const sp = (40 + Math.random() * 160) * power;
        g.particles.push({
          x, y,
          vx: Math.cos(ang) * sp,
          vy: Math.sin(ang) * sp - 90 * power,
          life: 0, maxLife: 0.55 + Math.random() * 0.6,
          color: colors[i % colors.length] ?? YELLOW,
          size: 2.5 + Math.random() * 4,
          grav: shape === 2 ? 60 : 520,
          shape,
        });
      }
    },
    [],
  );

  /* 着地のほこり: 接地面の左右へ低く広がる */
  const spawnDust = useCallback((x: number, y: number, w: number) => {
    const g = gameRef.current;
    const count = reducedRef.current ? 4 : 18;
    for (let i = 0; i < count; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      g.particles.push({
        x: x + (Math.random() - 0.5) * w * 0.8,
        y,
        vx: side * (26 + Math.random() * 95),
        vy: -(6 + Math.random() * 38),
        life: 0, maxLife: 0.55 + Math.random() * 0.55,
        color: i % 4 === 0 ? WARM_LIGHT : PAPER_DEEP,
        size: 2.6 + Math.random() * 6.5,
        grav: -30,
        shape: 2,
      });
    }
  }, []);

  /* 壁時計で持っている期限（落下ロック・終了・鳥の反応・着地演出）を
     一時停止やタブ非表示の分だけ後ろへずらし、時間が進んだ扱いにしない */
  const shiftDeadlines = useCallback((ms: number) => {
    if (ms <= 0) return;
    const g = gameRef.current;
    if (g.lockUntil > 0) g.lockUntil += ms;
    if (g.overAt > 0) g.overAt += ms;
    if (g.birdReactUntil > 0) g.birdReactUntil += ms;
    if (g.lastPlacedAt > 0) g.lastPlacedAt += ms;
  }, []);

  const pauseGame = useCallback(() => {
    if (pausedRef.current || gameRef.current.phase !== "playing") return;
    pausedRef.current = true;
    pausedAtRef.current = performance.now();
    setPaused(true);
  }, []);

  const resumeGame = useCallback(() => {
    if (!pausedRef.current) return;
    pausedRef.current = false;
    setPaused(false);
    shiftDeadlines(performance.now() - pausedAtRef.current);
    /* 再開ボタンの二度押しや復帰タップでそのまま落とさない */
    dropGuardUntilRef.current = performance.now() + 300;
  }, [shiftDeadlines]);

  const startGame = useCallback(() => {
    const now = performance.now();
    /* 結果表示直後・タイトルへ戻った直後の二度押しでは開始しない */
    if (now < transitionGuardUntilRef.current) return;
    gameRef.current = freshGame(false);
    gameRef.current.reduced = reducedRef.current;
    submittedRef.current = false;
    pendingFinishRef.current = false;
    pausedRef.current = false;
    setPaused(false);
    submitResetRef.current();
    setResult(null);
    setHud({ height: 0, perfects: 0, combo: 0, score:0, retries:2, wind:0, kind:kindFor(1), gravity:0, danger:0, timeLeft:60, cargo:"safe", choiceMade:false, gustWarn:false, gust:false, perch:false, level:1, endReason:"", lastEvent:"", ballast:0, topHeavy:0 }); setCopied(false);
    setPhase("playing");
    /* スタートの二度押しの2回目が最初の落下にならないよう少しだけ待つ */
    dropGuardUntilRef.current = now + 350;
    sfxRef.current.ensure();
    sfxRef.current.start();
  }, []);

  const toTitle = useCallback(() => {
    const now = performance.now();
    if (now < transitionGuardUntilRef.current) return;
    gameRef.current = freshGame(true);
    gameRef.current.reduced = reducedRef.current;
    pendingFinishRef.current = false;
    pausedRef.current = false;
    setPaused(false);
    submitResetRef.current();
    setResult(null);
    setPhase("title");
    /* タイトルへボタンの二度押しがスタートに化けないよう待つ */
    transitionGuardUntilRef.current = now + 350;
  }, []);

  const finishGame = useCallback(() => {
    const g = gameRef.current;
    if (g.phase === "result") return;
    /* 非表示・一時停止中に結果へ進めない。戻ってから表示する */
    if (pausedRef.current || document.hidden) {
      pendingFinishRef.current = true;
      return;
    }
    pendingFinishRef.current = false;
    g.phase = "result";
    /* 結果が出た直後の連打で「もう一回／タイトルへ」を踏まない */
    transitionGuardUntilRef.current = performance.now() + 400;
    const height = g.blocks.length - 1;
    const prevBest = Math.max(
      Number((() => { try { return localStorage.getItem("tumiage-best") ?? 0; } catch { return 0; } })()) || 0,
      0,
    );
    const knownBest = Math.max(prevBest, bestRef.current);
    const isNewRecord = height > knownBest && height > 0;
    if (height > prevBest) {
      try { localStorage.setItem("tumiage-best", String(height)); } catch { /* ignore */ }
      setLocalBest(height);
    }
    setResult({ height, perfects: g.perfects, maxCombo: g.maxCombo, isNewRecord, score:g.score, heavyPlaced:g.heavyPlaced, endReason:g.endReason });
    setPhase("result");
    if (!submittedRef.current) {
      submittedRef.current = true;
      submitRef.current({ height, perfects: g.perfects });
    }
    if (isNewRecord) {
      sfxRef.current.record();
      const { h } = sizeRef.current;
      spawnParticles(W / 2, h * 0.3, PALETTE, 70, 1.6);
      spawnParticles(W * 0.25, h * 0.42, PALETTE, 40, 1.3, 1);
      spawnParticles(W * 0.75, h * 0.42, PALETTE, 40, 1.3, 1);
    }
  }, [spawnParticles]);

  const bestRef = useRef(best);
  bestRef.current = best;
  const finishRef = useRef(finishGame);
  finishRef.current = finishGame;

  const syncHud=useCallback(()=>{const g=gameRef.current; const now=performance.now(); setHud({height:g.blocks.length-1,perfects:g.perfects,combo:g.combo,score:g.score,retries:g.retries,wind:Math.round(Math.abs(g.wind)),kind:g.moving?.kind??"normal",gravity:g.gravity,danger:g.danger,timeLeft:Math.max(0,Math.ceil(g.timeLeft)),cargo:g.moving?.cargo??"safe",choiceMade:g.choiceMade,gustWarn:now<g.gustWarnUntil,gust:now<g.gustUntil,perch:now<g.perchUntil,level:g.blocks.length,endReason:g.endReason,lastEvent:g.lastEvent,ballast:weightProfile(g.blocks).ballastCount,topHeavy:weightProfile(g.blocks).topHeavyCount});},[]);
  useEffect(()=>{const id=window.setInterval(()=>{if(gameRef.current.phase==="playing")syncHud();},120);return()=>window.clearInterval(id);},[syncHud]);
  const chooseCargo=useCallback((cargo:Cargo)=>{const g=gameRef.current; if(g.phase!=="playing"||!g.moving||g.choiceMade||pausedRef.current)return; const m=g.moving; const cx=m.x+m.w/2; m.cargo=cargo; m.w=cargo==="safe"?Math.min(MAX_W,m.w+16):Math.max(34,m.w-30); m.x=Math.max(0,Math.min(W-m.w,cx-m.w/2)); g.choiceMade=true; g.lastEvent=cargo==="safe"?"安全なみかん箱を選んだ（幅が広く、揺れは小さい）":`高得点の${riskyLabel(g.blocks.length)}を選んだ（細くて、よく揺れる）`; syncHud();},[syncHud]);
  const drop = useCallback(() => {
    const g = gameRef.current;
    if (g.phase !== "playing" || !g.moving) return;
    if (pausedRef.current || document.hidden) return;
    const now = performance.now();
    if (now < g.lockUntil || now < dropGuardUntilRef.current || now < g.perchUntil) return;
    const top = g.blocks[g.blocks.length - 1];
    if (!top) return;
    const m = g.moving;
    const level = g.blocks.length;
    const { h } = sizeRef.current;
    const blockTopY = h - BASE_OFF + g.camera - level * BH;
    const ex = m.x + g.sway;
    const dx = ex - top.x;
    g.undo={blocks:g.blocks.map(b=>({...b})),perfects:g.perfects,combo:g.combo,score:g.score,heavyPlaced:g.heavyPlaced,movingW:m.w,finaleGustDone:g.finaleGustDone};
    const tol=(m.kind==="nest"?PERFECT_TOL+9:PERFECT_TOL)+(top.kind==="nest"?4:0); // 巣の真上はぴったり判定が少し広い
    const roundBonus=top.round?2:0; // まるい荷物の真上でぴったりなら追加ボーナス
    const gain=(m.cargo==="risky"?4:1)+(m.kind==="heavy"?3:m.kind==="flag"?2:m.kind==="nest"?1:0);

    // ぴったり！
    if (Math.abs(dx) <= tol) {
      const newW = Math.min(MAX_W, m.w + RECOVER);
      const newX = Math.max(0, Math.min(W - newW, top.x - (newW - m.w) / 2));
      g.blocks.push({ x: newX, w: newW, level, kind:m.kind, cargo:m.cargo, round:m.cargo==="risky"&&isRoundRisky(level), heavyPerfect:m.kind==="heavy" }); g.score+=gain+1+roundBonus; g.lastEvent=`ぴったり！幅が広がった（+${gain+1+roundBonus}点）${m.kind==="heavy"?"。重い荷物は圧迫なしで、重し最大":""}${roundBonus?"。まるい荷物の上で決めた":""}`; if(m.kind==="heavy"){g.heavyPlaced+=1; if(!reducedRef.current)g.shake=Math.max(g.shake,5);}
      if(roundBonus)g.texts.push({x:W/2,y:blockTopY-58,text:"まるいの上でぴったり！+2点",life:0,color:INK,size:17});
      afterPlace(g, level, blockTopY);
      g.lastPlacedLevel = level;
      g.lastPlacedAt = now;
      g.birdReact = 1;
      g.birdReactUntil = now + 750;
      g.perfects += 1;
      g.combo += 1;
      g.maxCombo = Math.max(g.maxCombo, g.combo);
      g.flash = 1;
      const fever = g.combo >= 3;
      g.texts.push({
        x: W / 2, y: blockTopY - 30,
        text: fever ? `フィーバー！ ${g.combo}連続ぴったり` : g.combo >= 2 ? `${g.combo}連続ぴったり！` : "ぴったり！",
        life: 0, color: INK, size: 22,
      });
      spawnParticles(newX + newW / 2, blockTopY, [YELLOW, PAPER, colorFor(level)], fever ? 40 : 20, fever ? 1.4 : 1, 1);
      spawnDust(newX + newW / 2, blockTopY + BH, newW);
      sfxRef.current.perfect(g.combo);
      g.moving = nextMoving(g, newW);
      if(g.flagFinale){g.endReason="flag";g.moving=null;g.phase="gameover";g.overAt=now;g.birdReact=1;g.birdReactUntil=now+1200;g.texts.push({x:W/2,y:200,text:"旗が立った！",life:0,color:INK,size:22});setPhase("gameover");window.setTimeout(()=>{if(gameRef.current.phase==="gameover")finishRef.current();},1000);}
      g.lockUntil = now + 200;
      syncHud();
      return;
    }

    const overlapL = Math.max(ex, top.x);
    const overlapR = Math.min(ex + m.w, top.x + top.w);
    const overlap = overlapR - overlapL;

    // 全部はずれた → 落下して終了
    if (overlap <= 0) {
      g.endReason = dx > 0 ? "miss-right" : "miss-left";
      g.lastEvent = endReasonText(g.endReason);
      g.falling.push({
        x: ex, y: blockTopY, w: m.w, vy: 30, vx: m.dir * (m.cargo==="risky"?110:40),
        rot: 0, vr: m.dir * 2.4, color: colorFor(level), alpha: 1,
      });
      g.moving = null;
      // 崩落: 塔の上部も笑えるくらい崩れる
      for(let i=0;i<Math.min(3,g.blocks.length-1);i++){const b=g.blocks[g.blocks.length-1-i]; if(b) g.falling.push({x:b.x,y:blockTopY+(i+1)*BH,w:b.w,vy:10+i*30,vx:(i%2?1:-1)*(45+i*25),rot:0,vr:(i%2?1:-1)*(2+i),color:colorFor(b.level),alpha:1});}
      spawnParticles(W/2,blockTopY+BH,PALETTE,46,1.5);
      g.texts.push({x:W/2,y:Math.max(150,blockTopY-70),text:"おっと。次いこ、相棒！",life:0,color:INK,size:22});
      g.birdReact = 2;
      g.birdReactUntil = now + 1400;
      g.phase = "gameover";
      g.overAt = now;
      g.combo = 0;
      if (!reducedRef.current) g.shake = 11;
      sfxRef.current.noise(0.25, 0.14, 400);
      sfxRef.current.gameOver();
      setPhase("gameover");
      window.setTimeout(() => {
        if (gameRef.current.phase === "gameover") finishRef.current();
      }, 1150);
      syncHud();
      return;
    }

    // はみ出しを切り落とす
    const cutW = m.w - overlap;
    const cutX = dx > 0 ? overlapR : ex;
    g.falling.push({
      x: cutX, y: blockTopY, w: cutW, vy: 20, vx: (dx > 0 ? 1 : -1) * 55,
      rot: 0, vr: (dx > 0 ? 1 : -1) * 3.2, color: colorFor(level), alpha: 1,
    });
    g.blocks.push({ x: overlapL, w: overlap, level, kind:m.kind, cargo:m.cargo, round:m.cargo==="risky"&&isRoundRisky(level) }); g.score+=gain; g.lastEvent=`${dx>0?"右":"左"}にはみ出した分が切れて、塔が細くなった（+${gain}点）`; if(m.kind==="heavy")g.heavyPlaced+=1; if(m.kind==="heavy"&&!reducedRef.current)g.shake=Math.max(g.shake,5);
    if(m.kind==="heavy"){ // ずれた重さで真下がきしむ: 少し細り、ひびが残る（即死はしない）
      const shrink=Math.min(8,Math.max(0,top.w-28)); top.x+=shrink/2; top.w-=shrink; top.cracked=true;
      g.texts.push({x:W/2,y:blockTopY-34,text:"きしんだ…ひびが残った",life:0,color:INK,size:17});
      sfxRef.current.tone(140,0.28,"sawtooth",0.07,0,90); sfxRef.current.noise(0.18,0.06,700);
      g.lastEvent+="。重さで真下がきしんで少し細り、ひびが残った";
    }
    afterPlace(g, level, blockTopY);
    g.lastPlacedLevel = level;
    g.lastPlacedAt = now;
    if (cutW > 26) {
      g.birdReact = 2;
      g.birdReactUntil = now + 500;
    }
    g.combo = 0;
    if (!reducedRef.current) g.shake = Math.min(4, cutW / 18);
    spawnDust(overlapL + overlap / 2, blockTopY + BH, overlap);
    spawnParticles(cutX + cutW / 2, blockTopY + BH / 2, [colorFor(level), PAPER], 9, 0.65, 0);
    sfxRef.current.cut();
    g.moving = nextMoving(g, overlap);
      if(g.flagFinale){g.endReason="flag";g.moving=null;g.phase="gameover";g.overAt=now;g.birdReact=1;g.birdReactUntil=now+1200;g.texts.push({x:W/2,y:200,text:"旗が立った！",life:0,color:INK,size:22});setPhase("gameover");window.setTimeout(()=>{if(gameRef.current.phase==="gameover")finishRef.current();},1000);}
    g.lockUntil = now + 200;
    syncHud();
  }, [spawnParticles, spawnDust, syncHud]);

  /* 積んだ直後の「重さが残る」知らせ: 重し化・頭でっかち・巣の安定 */
  function afterPlace(g: GameState, level: number, y: number) {
    const height = g.blocks.length - 1;
    const became = g.blocks.find((b) => b.kind === "heavy" && b.level * 2 === height);
    if (became) g.texts.push({ x: W / 2, y: Math.max(150, y - 88), text: "重い荷物が重しになった！", life: 0, color: INK, size: 17 });
    const placed = g.blocks[g.blocks.length - 1];
    if (placed?.kind === "heavy" && height >= 9 && level * 3 > height * 2)
      g.texts.push({ x: W / 2, y: Math.max(150, y - 88), text: "頭でっかち！揺れが増える", life: 0, color: INK, size: 17 });
    if (placed?.kind === "nest")
      g.texts.push({ x: W / 2, y: Math.max(150, y - 88), text: "巣の上は安定する", life: 0, color: INK, size: 17 });
  }
  function nextMoving(g: GameState, w: number) {
    const fromLeft = Math.random() < 0.5;
    g.choiceMade=false;
    const height=g.blocks.length-1;
    if((height===8||height===16)&&g.lastPerch!==height){g.lastPerch=height;g.perchUntil=performance.now()+1500;g.texts.push({x:W/2,y:200,text:"あおまるが止まった！",life:0,color:INK,size:22});}
    return { x: fromLeft ? 0 : W - w, w, dir: fromLeft ? 1 : -1, kind: kindFor(g.blocks.length), cargo: "safe" as Cargo, vx: 0 };
  }
  const undoDrop=useCallback(()=>{const g=gameRef.current; if(g.phase!=="playing"||!g.undo||g.retries<=0) return; g.blocks=g.undo.blocks; g.perfects=g.undo.perfects; g.combo=g.undo.combo; g.score=g.undo.score; g.heavyPlaced=g.undo.heavyPlaced; g.finaleGustDone=g.undo.finaleGustDone; const mw=g.undo.movingW; g.retries-=1; g.undo=null; g.lastEvent="1段戻した。荷物を選び直して落とそう"; const top=g.blocks[g.blocks.length-1]; if(top) g.moving=nextMoving(g,mw); g.lockUntil=performance.now()+250; dropGuardUntilRef.current=performance.now()+250; g.texts.push({x:W/2,y:220,text:`落とし直し 残り${g.retries}回`,life:0,color:INK,size:22}); syncHud();},[syncHud]);

  /* canvas sizing + main loop */
  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;
    const resize = () => {
      const rect = stage.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      const scale = rect.width / W;
      sizeRef.current = { w: W, h: rect.height / scale, scale: scale * dpr };
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(stage);

    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const rawDt = (now - last) / 1000;
      last = now;
      if (pausedRef.current) {
        /* 一時停止中は進めない（描画だけ。期限のずれは再開時に直す） */
        try { draw(canvas, gameRef.current, sizeRef.current); } catch { /* 次フレームで再試行 */ }
        return;
      }
      let dt = Math.min(0.05, rawDt);
      if (rawDt > 1) {
        /* 1秒を超える停止明け（タブ非表示は自動一時停止が先に効くので、
           これは画面外・長時間の固まり明けの保険）: その分は進めず、
           期限もずらし、復帰直後のタップでは落とさない。
           短いフレーム落ちでは通常どおり dt を丸めて進める
           （毎フレーム止めると低速環境でゲームが凍ってしまう） */
        shiftDeadlines(rawDt * 1000);
        dt = 0;
        if (gameRef.current.phase === "playing") {
          dropGuardUntilRef.current = now + 250;
        }
      }
      // self-heal if the canvas backing store was reset (e.g. by a resize
      // while hidden) so a frame is never left blank
      if (canvas.clientWidth > 10 && canvas.width < canvas.clientWidth * 0.9) resize();
      try {
        step(gameRef.current, dt, sizeRef.current.h, now, () => finishRef.current());
        draw(canvas, gameRef.current, sizeRef.current);
      } catch {
        /* keep the loop alive; next frame retries */
      }
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [shiftDeadlines]);

  /* keyboard: 長押しの自動リピートで落とし続けたり、結果画面を
     見ないまま再開したりしないよう、リピートは無視する。
     ボタンにフォーカスがある時の Space/Enter はボタン側に任せ、
     落下や開始と二重に発火させない */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.code === "Escape" || e.code === "KeyP") {
        if (pausedRef.current) resumeGame();
        else pauseGame();
        return;
      }
      if (e.code === "Digit1") { chooseCargo("safe"); return; }
      if (e.code === "Digit2") { chooseCargo("risky"); return; }
      if (e.code === "Space" || e.code === "Enter" || e.code === "ArrowDown") {
        const target = e.target as HTMLElement | null;
        if (e.code !== "ArrowDown" && target?.closest?.("button")) return;
        e.preventDefault();
        if (pausedRef.current) {
          if (e.code !== "ArrowDown") resumeGame();
          return;
        }
        const p = gameRef.current.phase;
        if (p === "playing") drop();
        else if ((p === "title" || p === "result") && e.code !== "ArrowDown") startGame();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drop, startGame, pauseGame, resumeGame, chooseCargo]);

  /* タブ非表示・ウィンドウのフォーカス喪失では自動で一時停止し、
     戻ってきたら再開操作を待つ（復帰タップで落とさない）。
     押下中ポインタの記録は、離した・キャンセル・非表示で必ず消す */
  useEffect(() => {
    const clearPointer = (e: PointerEvent) => {
      activePointersRef.current.delete(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      /* 画面外で離して pointerup を取りこぼしたマウスを掃除する */
      if (e.pointerType === "mouse" && e.buttons === 0) {
        activePointersRef.current.delete(e.pointerId);
      }
    };
    const onVisibility = () => {
      activePointersRef.current.clear();
      if (document.hidden) {
        pauseGame();
      } else if (pendingFinishRef.current && !pausedRef.current) {
        window.setTimeout(() => finishRef.current(), 350);
      }
    };
    const onBlur = () => {
      activePointersRef.current.clear();
      pauseGame();
    };
    window.addEventListener("pointerup", clearPointer);
    window.addEventListener("pointercancel", clearPointer);
    window.addEventListener("pointermove", onMove);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerup", clearPointer);
      window.removeEventListener("pointercancel", clearPointer);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
    };
  }, [pauseGame]);

  /* 押下中ポインタの整理。マウス／ペンは同時に2つ押せないので、
     同種の古い記録は離し忘れとして消す。古すぎる記録も消す */
  const prunePointers = (e: ReactPointerEvent) => {
    const now = performance.now();
    for (const [id, rec] of activePointersRef.current) {
      if (now - rec.at > 2000) activePointersRef.current.delete(id);
      else if (e.pointerType !== "touch" && rec.type === e.pointerType) {
        activePointersRef.current.delete(id);
      }
    }
  };

  /* タップ操作はステージの外側（デスクトップの余白）でも効かせる。
     既に別の指・マウスが押されている間、二本目の指、右クリック、
     ボタン上のタップ、一時停止中では落とさない。長押しは押した
     瞬間の1回だけ（離す・押し続けるでは何も起きない）。
     タイトルでは空や塔のタップで開始（説明パネル上のタップは除く） */
  const handlePointerDown = (e: ReactPointerEvent) => {
    prunePointers(e);
    const alreadyDown = activePointersRef.current.size > 0;
    activePointersRef.current.set(e.pointerId, { at: performance.now(), type: e.pointerType });
    if (alreadyDown || !e.isPrimary) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (pausedRef.current) return;
    const target = e.target as HTMLElement;
    if (target.closest("button")) return;
    const p = gameRef.current.phase;
    if (p === "playing") drop();
    else if (p === "title" && !target.closest("[data-panel]")) startGame();
  };

  /* 「落とす」ボタン専用。画面タップと同じ複数指ガードを通す
     （外側のハンドラはボタン上を素通りするため、ここで判定する） */
  const handleDropButtonDown = (e: ReactPointerEvent) => {
    e.preventDefault();
    prunePointers(e);
    if (activePointersRef.current.size > 0 || !e.isPrimary) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    drop();
  };

  const fever = hud.combo >= 3;
  const rank = result ? rankFor(result.height) : null;
  return (
    <div
      className="flex h-[100dvh] touch-none select-none items-center justify-center bg-[#F7F0DF] [-webkit-touch-callout:none]"
      onPointerDown={handlePointerDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        ref={stageRef}
        className="relative h-full w-full max-w-[430px] touch-none select-none overflow-hidden sm:max-h-[820px] sm:rounded-[12px] sm:border-2 sm:border-[#26303A]"
        role="application"
        aria-label="つみあげタワー。タップでブロックを落として積み上げます"
      >
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />

        {/* HUD: 段数・点・秒だけ大きく。他は小さな1行か、危ない時だけ */}
        {(phase === "playing" || phase === "gameover") && (
          <div className="pointer-events-none absolute inset-x-0 top-0 px-3 pt-safe">
            <div className="flex items-start gap-2 pt-2">
              <div className="flex flex-1 items-end gap-4 text-[#26303A]">
                <div><span className="text-[32px] font-black leading-none">{hud.height}</span><span className="text-sm font-black">段</span></div>
                <div><span className="text-[32px] font-black leading-none">{hud.score}</span><span className="text-sm font-black">点</span></div>
                <div className={`rounded-[12px] px-2 py-0.5 ${hud.timeLeft <= 10 ? "bg-[#F2B33D]" : ""}`}>
                  <span className={`text-[32px] font-black leading-none ${hud.timeLeft <= 10 && phase === "playing" ? "anim-fever inline-block" : ""}`}>{hud.timeLeft}</span><span className="text-sm font-black">秒</span>
                </div>
              </div>
              <div className="flex shrink-0 gap-2">
                {phase === "playing" && !paused && (
                  <button type="button" aria-label="一時停止"
                    onPointerDown={(e) => { if (e.pointerType === "mouse" && e.button !== 0) return; e.preventDefault(); pauseGame(); }}
                    onClick={(e) => { if (e.detail === 0) pauseGame(); e.currentTarget.blur(); }}
                    className="pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full border-2 border-[#26303A]/40 bg-[#F7F0DF]/80 text-[#26303A] active:translate-y-0.5">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="4" width="5" height="16" rx="1.5" /><rect x="14" y="4" width="5" height="16" rx="1.5" /></svg>
                  </button>
                )}
                <SoundButton soundOn={soundOn} onToggle={() => setSoundOn((v) => !v)} />
              </div>
            </div>
            <div className="mt-1 flex items-center gap-2 text-xs font-bold text-[#5A6B78]">
              <span>ベスト {best}段</span>
              {hud.combo >= 2 && <span className={`rounded-full px-2 py-0.5 font-black ${fever ? "anim-fever bg-[#F2B33D] text-[#26303A]" : "bg-[#2E6FA8] text-[#F7F0DF]"}`}>{hud.combo}連続ぴったり</span>}
              {hud.ballast > 0 && <span className="rounded-full bg-[#2E6FA8] px-2 py-0.5 font-black text-[#F7F0DF]">重し×{hud.ballast}</span>}
              {hud.topHeavy > 0 && phase === "playing" && <span className="rounded-full bg-[#F3DFA8] px-2 py-0.5 font-black text-[#26303A]">頭でっかち</span>}
              {hud.danger > 0.35 && phase === "playing" && <span className={`rounded-full px-2 py-0.5 font-black ${hud.danger > 0.65 ? "anim-fever bg-[#F2B33D] text-[#26303A]" : "bg-[#F3DFA8] text-[#26303A]"}`}>{hud.danger > 0.65 ? "あぶない！" : "揺れてる"}</span>}
            </div>
          </div>
        )}

        {phase === "title" && (
          <div className="absolute right-4 top-0 pt-safe"><div className="pt-3"><SoundButton soundOn={soundOn} onToggle={() => setSoundOn((v) => !v)} /></div></div>
        )}

        {phase==="playing"&&(hud.gustWarn||hud.gust||hud.perch)&&(
          <div className="pointer-events-none absolute inset-x-0 top-[110px] text-center"><span className="anim-pop inline-block rounded-full bg-[#F2B33D] px-4 py-1 text-[17px] font-black text-[#26303A]">{hud.perch?"休憩中…":hud.gustWarn?"突風が来る！":"突風！"}</span></div>
        )}

        {/* 操作部: 2択と落とすだけ。違いはボタン内の短い言葉で */}
        {phase === "playing" && !paused && (
          <div className="absolute inset-x-0 bottom-0 flex flex-col items-center px-3 pb-safe">
            <div className="mb-2 grid w-full max-w-[356px] grid-cols-2 gap-2" role="group" aria-label="次の荷物を選ぶ。安全か高得点か">
              <button type="button" disabled={hud.choiceMade} aria-label="安全なみかん箱を選ぶ。幅が広く揺れが小さい、1点"
                onClick={(e) => { e.currentTarget.blur(); chooseCargo("safe"); }}
                className={`rounded-[12px] border-2 px-3 py-2 text-left ${hud.choiceMade && hud.cargo === "safe" ? "border-[#26303A] bg-[#2E6FA8] text-[#F7F0DF]" : hud.choiceMade ? "border-[#26303A]/30 bg-[#F7F0DF]/70 text-[#26303A] opacity-50" : "border-[#26303A] bg-[#F7F0DF] text-[#26303A]"}`}>
                <span className="text-[17px] font-black">みかん箱 <span className="text-sm">1点</span></span>
                <span className="block text-xs font-bold opacity-80">安全・広い</span>
              </button>
              <button type="button" disabled={hud.choiceMade} aria-label={`高得点の${riskyLabel(hud.level)}を選ぶ。細くてよく揺れる、4点`}
                onClick={(e) => { e.currentTarget.blur(); chooseCargo("risky"); }}
                className={`rounded-[12px] border-2 px-3 py-2 text-left ${hud.choiceMade && hud.cargo === "risky" ? "border-[#26303A] bg-[#2E6FA8] text-[#F7F0DF]" : hud.choiceMade ? "border-[#26303A]/30 bg-[#F7F0DF]/70 text-[#26303A] opacity-50" : "border-[#26303A] bg-[#F7F0DF] text-[#26303A]"}`}>
                <span className="text-[17px] font-black">{riskyLabel(hud.level)} <span className="text-sm">4点</span></span>
                <span className="block text-xs font-bold opacity-80">高得点・細い</span>
              </button>
            </div>
            <div className="mb-3 flex w-full max-w-[356px] items-stretch gap-2">
              <button type="button" aria-label={`落とし直す。残り${hud.retries}回`} disabled={hud.height === 0 || hud.retries <= 0} onClick={(e) => { e.currentTarget.blur(); undoDrop(); }} className="shrink-0 rounded-[12px] border-2 border-[#26303A]/40 bg-[#F7F0DF]/80 px-3 text-sm font-black text-[#26303A] disabled:opacity-40">↩ {hud.retries}</button>
              <button type="button" aria-label="ブロックを落とす" onPointerDown={handleDropButtonDown}
                onClick={(e) => { if (e.detail === 0) drop(); e.currentTarget.blur(); }}
                className="flex-1 rounded-[12px] border-2 border-[#26303A] bg-[#2E6FA8] px-8 py-3 text-[22px] font-black text-[#F7F0DF] transition active:translate-y-1">落とす</button>
            </div>
          </div>
        )}
        {phase === "gameover" && (
          <div className="anim-pop pointer-events-none absolute inset-x-0 top-[26%] px-4 text-center text-[#26303A]">
            <div className="text-[32px] font-black">{hud.endReason === "flag" ? "旗が立った！" : hud.endReason === "time" ? "時間切れ！" : "あーっ、落ちた！"}</div>
          </div>
        )}

        {/* 一時停止: ブロックは止まったまま。再開タップで落とさない */}
        {paused && phase === "playing" && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#26303A]/40 px-4 pb-safe pt-safe">
            <div data-panel className="anim-pop w-full max-w-[320px] rounded-[12px] border-2 border-[#26303A] bg-[#F7F0DF] p-4 text-center">
              <div className="text-[22px] font-black text-[#26303A]">一時停止中</div>
              <button
                type="button"
                onClick={(e) => { e.currentTarget.blur(); resumeGame(); }}
                className="mt-4 w-full rounded-[12px] border-2 border-[#26303A] bg-[#2E6FA8] py-3 text-[22px] font-black text-[#F7F0DF] transition active:translate-y-1"
              >
                再開
              </button>
              <button
                type="button"
                onClick={(e) => { e.currentTarget.blur(); toTitle(); }}
                className="mt-2 w-full rounded-[12px] border-2 border-[#26303A] bg-[#F7F0DF] py-2 text-sm font-black text-[#26303A] active:translate-y-0.5"
              >
                タイトルへ
              </button>
            </div>
          </div>
        )}

        {/* title overlay: 1文で目的、絵の3手順で遊び方。塔と鳥は真ん中で動く */}
        {phase === "title" && (
          <>
            <div className="pointer-events-none absolute left-3 top-0 pt-safe">
              <div className="pt-4">
                <h1 className="text-[32px] font-black leading-tight tracking-tight text-[#26303A]">
                  つみあげタワー
                </h1>
                <p className="mt-1 text-[17px] font-black text-[#26303A]">揺れる荷物を落として高く積む</p>
              </div>
            </div>
            <div className="absolute inset-x-0 bottom-0 px-3 pb-safe">
              <div data-panel className="anim-pop mb-3 rounded-[12px] border-2 border-[#26303A] bg-[#F7F0DF] p-3">
                <HowToSteps />
                <button
                  type="button"
                  onClick={(e) => { e.currentTarget.blur(); startGame(); }}
                  className="mt-3 w-full rounded-[12px] border-2 border-[#26303A] bg-[#2E6FA8] py-3 text-[22px] font-black text-[#F7F0DF] transition active:translate-y-1"
                >
                  スタート
                </button>
                {best > 0 && <p className="mt-2 text-center text-xs font-bold text-[#5A6B78]">ベスト {best}段</p>}
              </div>
            </div>
          </>
        )}

        {/* result overlay */}
        {phase === "result" && result && rank && (
          <div className="absolute inset-x-0 bottom-0 px-4 pb-safe">
            <div data-panel className="anim-pop relative mb-4 rounded-[12px] border-2 border-[#26303A] bg-[#F7F0DF] p-4 text-center">
              <div
                aria-label={`ランク${rank.rank}`}
                className="anim-stamp pointer-events-none absolute -top-8 right-4 flex h-[72px] w-[72px] items-center justify-center rounded-full border-2 bg-[#F7F0DF] text-[32px] font-black"
                style={{ borderColor: rank.color, color: rank.color }}
              >
                {rank.rank}
              </div>
              {result.isNewRecord && (
                <div className="anim-record pointer-events-none mb-2 inline-block rounded-[12px] border-2 border-[#26303A] bg-[#F2B33D] px-4 py-1 text-sm font-black text-[#26303A]">
                  新記録！
                </div>
              )}
              <div className="text-left">
                <div className="flex items-end gap-4 text-[#26303A]">
                  <div>
                    <div className="text-xs font-black">高さ</div>
                    <div className="text-[32px] font-black leading-none">
                      {result.height}
                      <span className="ml-1 text-[22px]">段</span>
                    </div>
                  </div>
                  <div>
                    <div className="text-xs font-black">点数</div>
                    <div className="text-[32px] font-black leading-none">
                      {result.score}
                      <span className="ml-1 text-[22px]">点</span>
                    </div>
                  </div>
                </div>
                <p className="mt-1 text-sm font-black text-[#26303A]">「{titleFor(result.height,result.perfects,result.heavyPlaced)}」・{endReasonText(result.endReason)}{result.isNewRecord ? "・ベスト更新！" : ""}</p>
              </div>
              <div className="mt-3 grid grid-cols-3 border-y-2 border-[#26303A] py-3 text-center">
                <div>
                  <div className="text-xs font-bold text-[#5A6B78]">ぴったり</div>
                  <div className="text-[22px] font-black text-[#26303A]">{result.perfects}回</div>
                </div>
                <div className="border-x-2 border-[#26303A]">
                  <div className="text-xs font-bold text-[#5A6B78]">最大連続</div>
                  <div className="text-[22px] font-black text-[#26303A]">{result.maxCombo}回</div>
                </div>
                <div>
                  <div className="text-xs font-bold text-[#5A6B78]">ベスト</div>
                  <div className="text-[22px] font-black text-[#26303A]">{Math.max(best, result.height)}段</div>
                </div>
              </div>
              {submit.isPending && (
                <p className="mt-2 text-left text-xs font-bold text-[#5A6B78]">記録を保存中…</p>
              )}
              {submit.isError && (
                <div className="mt-2 flex items-center justify-between gap-3 rounded-[12px] border-2 border-[#26303A] px-3 py-2">
                  <span className="text-left text-xs font-black text-[#26303A]">
                    記録を保存できませんでした
                  </span>
                  <button
                    type="button"
                    disabled={submit.isPending}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      submit.mutate({ height: result.height, perfects: result.perfects });
                    }}
                    className="shrink-0 rounded-[12px] border-2 border-[#26303A] bg-[#F7F0DF] px-4 py-1 text-sm font-black text-[#26303A] active:translate-y-0.5 disabled:opacity-50"
                  >
                    再試行
                  </button>
                </div>
              )}
              <button type="button" onClick={async(e)=>{e.currentTarget.blur(); const tiles="■".repeat(Math.min(10,result.height))+(result.height>10?"…":""); const text=`つみあげタワー ${result.height}段・${result.score}点「${titleFor(result.height,result.perfects,result.heavyPlaced)}」${tiles} あと1段で崩れる。どこまで積む？ #あおまる商店街`; try{await navigator.clipboard.writeText(text);setCopied(true);}catch{setCopied(false);}}} className="mt-3 w-full rounded-[12px] border-2 border-[#26303A] bg-[#F7F0DF] py-2 text-sm font-black text-[#26303A]">{copied?"挑戦状をコピーした！":"挑戦状をコピー"}</button>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={(e) => { e.currentTarget.blur(); startGame(); }}
                  className="rounded-[12px] border-2 border-[#26303A] bg-[#2E6FA8] py-3 text-[17px] font-black text-[#F7F0DF] transition active:translate-y-0.5"
                >
                  もう一回
                </button>
                <button
                  type="button"
                  onClick={(e) => { e.currentTarget.blur(); toTitle(); }}
                  className="rounded-[12px] border-2 border-[#26303A] bg-[#F7F0DF] py-3 text-[17px] font-black text-[#26303A] active:translate-y-0.5"
                >
                  タイトルへ
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* 絵で3手順: 選ぶ → 落とす → ずらさない。文字は12px以上、色は型紙の6色だけ */
function HowToSteps() {
  const steps = [
    {
      verb: "選ぶ",
      sub: "広い1点／細い4点",
      art: (
        <svg viewBox="0 0 96 72" className="h-[60px] w-full" aria-hidden="true">
          <rect x="8" y="8" width="80" height="20" rx="6" fill={BLUE_DEEP} stroke={INK} strokeWidth="2.4" />
          <text x="48" y="22" textAnchor="middle" fontSize="13" fontWeight="900" fill={PAPER}>安全・1点</text>
          <text x="48" y="45" textAnchor="middle" fontSize="12" fontWeight="900" fill={INK}>高得点</text>
          <rect x="28" y="48" width="40" height="20" rx="6" fill={BLUE_DEEP} stroke={INK} strokeWidth="2.4" />
          <rect x="28" y="48" width="40" height="5" rx="2.5" fill={YELLOW} />
          <text x="48" y="64" textAnchor="middle" fontSize="13" fontWeight="900" fill={PAPER}>4点</text>
        </svg>
      ),
    },
    {
      verb: "落とす",
      sub: "真上でタップ",
      art: (
        <svg viewBox="0 0 96 72" className="h-[60px] w-full" aria-hidden="true">
          <rect x="18" y="4" width="60" height="16" rx="6" fill={BLUE} stroke={INK} strokeWidth="2.4" />
          <line x1="18" y1="22" x2="18" y2="52" stroke={INK} strokeWidth="2" strokeDasharray="4 4" opacity="0.55" />
          <line x1="78" y1="22" x2="78" y2="52" stroke={INK} strokeWidth="2" strokeDasharray="4 4" opacity="0.55" />
          <line x1="48" y1="24" x2="48" y2="42" stroke={INK} strokeWidth="3.4" strokeLinecap="round" />
          <path d="M39 35 L48 46 L57 35" fill="none" stroke={INK} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="18" y="52" width="60" height="14" rx="6" fill={PAPER_DEEP} stroke={INK} strokeWidth="2.4" />
        </svg>
      ),
    },
    {
      verb: "ずらさない",
      sub: "はみ出しは切れる",
      art: (
        <svg viewBox="0 0 96 72" className="h-[60px] w-full" aria-hidden="true">
          <line x1="42" y1="2" x2="42" y2="70" stroke={BLUE_DEEP} strokeWidth="2" strokeDasharray="4 4" opacity="0.6" />
          <rect x="12" y="24" width="60" height="14" rx="6" fill={BLUE} stroke={INK} strokeWidth="2.4" />
          <rect x="12" y="40" width="60" height="14" rx="6" fill={BLUE_PALE} stroke={INK} strokeWidth="2.4" />
          <rect x="12" y="56" width="60" height="14" rx="6" fill={BLUE_DEEP} stroke={INK} strokeWidth="2.4" />
          <g transform="rotate(20 84 47)">
            <rect x="78" y="40" width="13" height="14" rx="4" fill={PAPER_DEEP} stroke={INK} strokeWidth="2" strokeDasharray="4 3" />
          </g>
          <circle cx="76" cy="14" r="11" fill={BLUE_DEEP} stroke={INK} strokeWidth="2.4" />
          <path d="M70 14 L74.5 18.5 L82 9.5" fill="none" stroke={PAPER} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ),
    },
  ];
  return (
    <ol className="grid grid-cols-[1fr_auto_1fr_auto_1fr] items-start gap-1" aria-label="遊び方。1 選ぶ、安全は広く1点、高得点は細く4点。2 落とす、塔の真上でタップ。3 ずらさない、はみ出しは切れる">
      {steps.map((step, i) => (
        <Fragment key={step.verb}>
          {i > 0 && (
            <span aria-hidden="true" className="pt-8 text-[22px] font-black text-[#26303A]">›</span>
          )}
          <li className="relative min-w-0 text-center">
            <span className="absolute left-0 top-0 z-10 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[#26303A] bg-[#2E6FA8] text-xs font-black text-[#F7F0DF]">{i + 1}</span>
            {step.art}
            <div className="mt-1 whitespace-nowrap text-[17px] font-black text-[#26303A]">{step.verb}</div>
            <p className="mt-0.5 text-xs font-bold leading-snug text-[#5A6B78]">{step.sub}</p>
          </li>
        </Fragment>
      ))}
    </ol>
  );
}

/* 音ボタン: 絵文字ではなく、太さをそろえた線アイコン */
function SoundButton({ soundOn, onToggle }: { soundOn: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-label={soundOn ? "音を消す" : "音を出す"}
      onClick={(e) => { e.currentTarget.blur(); onToggle(); }}
      className="pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full border-2 border-[#26303A]/40 bg-[#F7F0DF]/80 text-[#26303A] active:translate-y-0.5"
    >
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4z"
          fill="currentColor"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        {soundOn ? (
          <>
            <path d="M15.5 9.5a3.6 3.6 0 0 1 0 5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
            <path d="M18 7a7 7 0 0 1 0 10" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          </>
        ) : (
          <>
            <path d="M15.5 9.5l5 5M20.5 9.5l-5 5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          </>
        )}
      </svg>
    </button>
  );
}

/* ---------- simulation ---------- */
function step(g: GameState, dt: number, h: number, now: number, onFinish: () => void) {
  g.time += dt;
  const height = g.blocks.length - 1;

  // 重心：各段の中心の加重平均。細い塔・偏った塔ほど危険
  { let sw=0,sx=0; for(const b of g.blocks){const wt=b.w*(1+b.level*0.06);sw+=wt;sx+=(b.x+b.w/2)*wt;}
    const base=g.blocks[0]; const center=base?base.x+base.w/2:W/2;
    g.gravity=sw?Math.max(-1.2,Math.min(1.2,((sx/sw)-center)/70)):0;
    const topW=g.blocks[g.blocks.length-1]?.w??INIT_W;
    const wp=weightProfile(g.blocks);
    g.danger=Math.max(0,Math.min(1,Math.abs(g.gravity)*0.85+Math.max(0,(70-topW)/90)+wp.topHeavy*0.13-wp.ballast*0.07)); }
  if(g.phase==="playing"){
    g.elapsed+=dt; g.timeLeft-=dt;
    if(g.timeLeft<=8&&g.timeLeft>0&&g.moving&&!g.flagFinale){g.flagFinale=true;g.moving.kind="flag";g.finaleGustAt=g.elapsed+1.8;g.finaleGustDone=false;g.texts.push({x:W/2,y:190,text:"最後は旗を立てる！",life:0,color:INK,size:22});}
    if(g.timeLeft<=0&&g.moving){ g.timeLeft=0; g.endReason="time"; g.lastEvent=endReasonText("time"); const top=g.blocks[g.blocks.length-1]; if(top){g.falling.push({x:g.moving.x+g.sway,y:h-BASE_OFF+g.camera-g.blocks.length*BH,w:g.moving.w,vy:30,vx:g.moving.dir*90,rot:0,vr:g.moving.dir*3,color:colorFor(g.blocks.length),alpha:1});} g.moving=null; g.phase="gameover"; g.overAt=now; g.birdReact=2; g.birdReactUntil=now+1400; if(!g.reduced)g.shake=11; }
    if(height>=5&&g.elapsed>=g.nextGustAt&&now>=g.gustUntil&&!g.flagFinale){g.gustDir=Math.random()<0.5?-1:1;g.gustWarnUntil=now+1200;g.gustUntil=now+3000;g.nextGustAt=g.elapsed+11+Math.random()*5;}
    // 最後の8秒: 警告つき突風が1回だけ。重し2個以上で弱まる
    if(g.flagFinale&&!g.finaleGustDone&&g.elapsed>=g.finaleGustAt&&g.moving){g.finaleGustDone=true;g.gustDir=Math.random()<0.5?-1:1;g.gustWarnUntil=now+1200;g.gustUntil=now+3200;const bc=weightProfile(g.blocks).ballastCount;g.texts.push({x:W/2,y:228,text:bc>=2?"重しが突風を弱める！":"最後の突風が来る！",life:0,color:INK,size:17});}
  }
  if (g.moving && (g.phase === "playing" || g.phase === "title")) {
    const wave=g.elapsed<15?0.82:g.elapsed<35?1.28:g.elapsed<48?0.9:1.18;
    const speed = g.phase === "title" ? 95 : Math.min(460,(150 + height * 9)*wave);
    const gusting=now>=g.gustWarnUntil&&now<g.gustUntil;
    const wp=weightProfile(g.blocks);
    const gustFactor=Math.max(0.4,Math.min(1.3,(1-0.18*wp.ballast+0.12*wp.topHeavy)*(g.flagFinale&&wp.ballastCount>=2?0.55:1)));
    g.wind = g.phase==="playing"&&height>=7 ? Math.sin(g.time*0.9+height)*Math.min(80,(height-6)*8) : 0;
    if(gusting) g.wind+=g.gustDir*190*gustFactor;
    const perched=now<g.perchUntil;
    const targetV=perched?0:g.moving.dir*speed+g.wind;
    g.moving.vx+=(targetV-g.moving.vx)*Math.min(1,dt*3.2); // 慣性で少し流れる
    g.moving.x += g.moving.vx * dt;
    const maxX = W - g.moving.w;
    if (g.moving.x >= maxX) { g.moving.x = maxX; g.moving.dir = -1; }
    if (g.moving.x <= 0) { g.moving.x = 0; g.moving.dir = 1; }
    const topBlock=g.blocks[g.blocks.length-1];
    const longRope=height>12; // 12段超でロープが長く、周期はゆっくり振幅は大きく
    let swayAmp=(g.moving.cargo==="risky"?13:7)+(g.moving.kind==="heavy"?7:0)+g.danger*10+(gusting?16*gustFactor:0);
    swayAmp*=Math.max(0.55,Math.min(1.45,1-0.13*wp.ballast+0.16*wp.topHeavy));
    if(topBlock?.kind==="nest")swayAmp*=0.55; // 巣の真上1段は揺れが弱い
    if(topBlock?.round)swayAmp*=1.45; // まるい荷物の次1段は揺れが増える
    if(longRope)swayAmp*=1.35;
    g.swayPhase+=dt*(longRope?1.55:2.3);
    g.sway=g.reduced?0:Math.sin(g.swayPhase+height)*swayAmp;
  } else g.sway=0;

  // camera follows the tower top upward
  const level = g.blocks.length;
  const target = g.phase === "title"
    ? BASE_OFF - h * 0.4 // 題字と下パネルの間に塔が収まる高さ
    : Math.max(0, level * BH - (h - BASE_OFF - h * 0.44));
  const prevCamera = g.camera;
  g.camera += (target - g.camera) * Math.min(1, dt * 4.5);
  if (Math.abs(target - g.camera) < 0.1) g.camera = target;
  // カメラ速度（前景レイヤーの流れ・速度感に使う）
  const instVel = dt > 0 ? (g.camera - prevCamera) / dt : 0;
  g.camVel += (instVel - g.camVel) * Math.min(1, dt * 6);

  /* 鳥キャラ：運んでいるブロックの上を、少し遅れて追いかける（バネ追従） */
  if (now > g.birdReactUntil && g.phase !== "gameover" && g.phase !== "result") {
    g.birdReact = 0;
  }
  // 落とした直後は驚き、少し置いて悔しさに変わる
  if (g.phase === "gameover" && now - g.overAt > 320) g.birdReact = 3;
  const baseTop = h - BASE_OFF + g.camera;
  let birdTX = W / 2;
  let birdTY = baseTop - level * BH - (height > 12 ? 84 : 58); // 12段超はロープが長く鳥が高い
  if (now < g.perchUntil) {
    const top=g.blocks[g.blocks.length-1]; birdTX=top?top.x+top.w/2:W/2; birdTY=baseTop-(level-1)*BH-42;
  } else if (g.moving) {
    birdTX = g.moving.x + g.sway + g.moving.w / 2;
    if(g.danger>0.65&&g.phase==="playing"){g.birdReact=2;g.birdReactUntil=now+300;}
  } else if (g.phase === "gameover" || g.phase === "result") {
    // 落としたら驚いて右上へ逃げる／結果画面では塔の横で見守る
    birdTX = g.phase === "gameover" ? W - 48 : 64;
    birdTY = g.phase === "gameover"
      ? Math.max(150, baseTop - level * BH - 96)
      : Math.min(Math.max(150, baseTop - level * BH - 96), h * 0.34);
  }
  if (g.reduced) {
    g.birdX = birdTX;
    g.birdY = birdTY;
    g.birdVX = 0;
  } else {
    const bob = Math.sin(g.time * 6.2) * 3.2;
    const ax = (birdTX - g.birdX) * 26 - g.birdVX * 7.5;
    g.birdVX += ax * dt;
    g.birdX += g.birdVX * dt;
    g.birdY += (birdTY + bob - g.birdY) * Math.min(1, dt * 7);
  }

  for (const f of g.falling) {
    f.vy += 1500 * dt;
    f.y += f.vy * dt;
    f.x += f.vx * dt;
    f.rot += f.vr * dt;
    if (f.y > h - 40) f.alpha = Math.max(0, f.alpha - dt * 2.2);
  }
  g.falling = g.falling.filter((f) => f.y < h + 160 && f.alpha > 0);

  for (const p of g.particles) {
    p.life += dt;
    p.vy += p.grav * dt;
    p.vx *= p.shape === 2 ? Math.max(0, 1 - dt * 2.4) : 1;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
  }
  g.particles = g.particles.filter((p) => p.life < p.maxLife);

  for (const t of g.texts) { t.life += dt; t.y -= 34 * dt; }
  g.texts = g.texts.filter((t) => t.life < 1.05);

  g.flash = Math.max(0, g.flash - dt * 3.2);
  g.shake = Math.max(0, g.shake - dt * 26);

  if (g.phase === "gameover" && now - g.overAt > 1050) {
    onFinish();
  }
}

/* ---------- rendering ---------- */
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/* 荷物: 上面に光・下面に影の面を置き、素材を描き分ける。
   木箱=板目と釘 / 布包み=縫い目 / 紙箱=貼り紙。影は硬い面影を右下へ1枚だけ。
   重い荷物は濃い青灰の面＋黄の小帯（黄の大面にしない）。上面は暖かい光、
   下面は冷たい影で、色相をずらして立体にする */
function drawBlock(
  ctx: CanvasRenderingContext2D, x: number, y: number, w: number,
  color: string, glow: boolean, time: number, squash = 0, _seed = 0, _elevated = false,
  flags?: { ballast?: boolean; cracked?: boolean },
) {
  const kind = kindFor(_seed);
  const fill = kind === "heavy" ? HEAVY_FILL : color;
  if (squash !== 0) {
    ctx.save();
    ctx.translate(x + w / 2, y + BH);
    ctx.scale(1 + squash * 0.07, 1 - squash * 0.18);
    ctx.translate(-(x + w / 2), -(y + BH));
  }
  if (glow) {
    ctx.save();
    ctx.globalAlpha = 0.55 + Math.sin(time * 10) * 0.2;
    roundRect(ctx, x - 5, y - 5, w + 10, BH + 10, 12);
    ctx.strokeStyle = YELLOW;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();
  }
  // 硬い面影（右下へずらした墨の面。ぼかさない）
  ctx.save();
  ctx.globalAlpha = 0.16;
  ctx.fillStyle = INK;
  roundRect(ctx, x + 4, y + 5, w, BH, 12);
  ctx.fill();
  ctx.restore();
  roundRect(ctx, x, y, w, BH, 12);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.save();
  roundRect(ctx, x, y, w, BH, 12);
  ctx.clip();
  // 上面の光と下面の影（面の明暗で立体にする。グラデーションなし）
  ctx.globalAlpha = 0.38; ctx.fillStyle = "#FFF0D2"; ctx.fillRect(x, y, w, 7); // 暖かい光（色相を暖側へ）
  ctx.globalAlpha = 0.2; ctx.fillStyle = "#20384C"; ctx.fillRect(x, y + BH - 7, w, 7); // 冷たい影（色相を冷側へ）
  ctx.globalAlpha = 1;
  // 素材の描き分け（段ごとに循環。判定には一切関わらない）
  const mat = ((Math.round(_seed) % 3) + 3) % 3;
  if (w > 44 && mat === 0) {
    // 木箱: 横板の継ぎ目2本と四隅の釘
    ctx.save(); ctx.globalAlpha = 0.42; ctx.strokeStyle = INK; ctx.lineWidth = 2.4;
    for (const fy of [y + 10, y + 20]) { ctx.beginPath(); ctx.moveTo(x + 3, fy); ctx.lineTo(x + w - 3, fy); ctx.stroke(); }
    ctx.save(); ctx.globalAlpha = 0.5; ctx.lineWidth = 1.8;
    for (let gi = 0; gi < 3; gi++) { const gy = y + 5 + gi * 10; ctx.beginPath(); ctx.moveTo(x + 12, gy); ctx.quadraticCurveTo(x + w / 2, gy + (gi % 2 ? -2 : 2), x + w - 12, gy); ctx.stroke(); }
    ctx.restore();
    ctx.restore();
    ctx.fillStyle = INK;
    for (const nx of [x + 8, x + w - 8]) for (const ny of [y + 6, y + BH - 6]) {
      ctx.beginPath(); ctx.arc(nx, ny, 1.8, 0, Math.PI * 2); ctx.fill();
    }
  } else if (w > 44 && mat === 1) {
    // 布包み: 縫い目の破線と結び目
    ctx.strokeStyle = INK; ctx.globalAlpha = 0.45; ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(x + 5, y + BH / 2); ctx.lineTo(x + w - 5, y + BH / 2); ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha = 1;
    ctx.fillStyle = YELLOW; ctx.strokeStyle = INK; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x + w / 2, y + BH / 2, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  } else if (w > 52) {
    // 紙箱: 貼り紙の札（紙色の面＋墨の2px枠）
    const lw = Math.min(46, w - 30);
    roundRect(ctx, x + (w - lw) / 2, y + 7, lw, BH - 14, 4);
    ctx.fillStyle = PAPER_LIGHT; ctx.fill();
    ctx.strokeStyle = INK; ctx.lineWidth = 2; ctx.stroke();
    // 札の中は空ける（荷物名・「重」の文字がここに乗る）
  }
  ctx.restore();
  // 縦の紐（荷物を縛る紐。結び目の位置が素材で変わる）
  if (w > 56) {
    ctx.save();
    ctx.globalAlpha = 0.4;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.4;
    for (const fx of [x + 14, x + w - 14]) {
      ctx.beginPath();
      ctx.moveTo(fx, y + 2);
      ctx.lineTo(fx, y + BH - 2);
      ctx.stroke();
    }
    ctx.restore();
  }
  if (kind === "heavy" && w > 34) { ctx.fillStyle = YELLOW; ctx.fillRect(x + w / 2 - 16, y + 3, 32, 5); ctx.fillStyle = PAPER_LIGHT; ctx.font = `900 14px ${FONT}`; ctx.textAlign = "center"; ctx.fillText("重", x + w / 2, y + 23); ctx.textAlign = "left"; }
  if (kind === "nest" && w > 40) { ctx.strokeStyle = INK; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(x + w / 2, y + 8, 13, 0.15 * Math.PI, 0.85 * Math.PI); ctx.stroke(); ctx.fillStyle = PAPER_LIGHT; ctx.beginPath(); ctx.ellipse(x + w / 2, y + 5, 7, 5, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
  if (kind === "flag" && w > 34) { ctx.strokeStyle = INK; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x + w / 2, y); ctx.lineTo(x + w / 2, y - 24); ctx.stroke(); ctx.fillStyle = YELLOW; ctx.beginPath(); ctx.moveTo(x + w / 2, y - 24); ctx.lineTo(x + w / 2 + 22, y - 18); ctx.lineTo(x + w / 2, y - 11); ctx.closePath(); ctx.fill(); ctx.stroke(); }
  if (flags?.cracked && w > 30) { // ひび: 折れ線が残る
    ctx.save(); ctx.strokeStyle = INK; ctx.globalAlpha = 0.65; ctx.lineWidth = 2; ctx.lineJoin = "round";
    ctx.beginPath();
    const cx0 = x + w * 0.62;
    ctx.moveTo(cx0, y + 3); ctx.lineTo(cx0 - 5, y + 11); ctx.lineTo(cx0 + 3, y + 18); ctx.lineTo(cx0 - 3, y + BH - 3);
    ctx.moveTo(cx0 - 5, y + 11); ctx.lineTo(cx0 - 13, y + 15);
    ctx.stroke(); ctx.restore();
  }
  if (flags?.ballast && w > 40) { // 重しの目印: 小さな錨印（黄の小面だけ）
    ctx.save();
    ctx.fillStyle = YELLOW; ctx.strokeStyle = INK; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x + 15, y + BH / 2, 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.lineWidth = 2.2; ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x + 15, y + BH / 2 - 4.5); ctx.lineTo(x + 15, y + BH / 2 + 3.5);
    ctx.moveTo(x + 11.5, y + BH / 2 - 1); ctx.lineTo(x + 18.5, y + BH / 2 - 1);
    ctx.moveTo(x + 10.5, y + BH / 2 + 1); ctx.quadraticCurveTo(x + 15, y + BH / 2 + 6, x + 19.5, y + BH / 2 + 1);
    ctx.stroke(); ctx.restore();
  }
  roundRect(ctx, x + 1, y + 1, Math.max(0, w - 2), BH - 2, 12);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2;
  ctx.stroke();
  if (squash !== 0) ctx.restore();
}

/* 背景は紙色＋薄い黄の円1つ＋地面の帯だけ。装飾を削って塔を主役にする */

function wrap(v: number, span: number): number {
  return ((v % span) + span) % span;
}

/* 4方向に尖った星（喜び・紙吹雪の小さな印だけに使う） */
function drawSparkle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.quadraticCurveTo(x, y, x, y + r);
  ctx.quadraticCurveTo(x, y, x - r, y);
  ctx.quadraticCurveTo(x, y, x, y - r);
  ctx.closePath();
  ctx.fill();
}

function drawFarLayer(ctx: CanvasRenderingContext2D, g: GameState, h: number, _height: number) {
  // 遠景: 紙色の空・太陽の円・雲・遠い屋根並み。カメラの0.15倍だけ流れて奥行きを作る
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, h);
  const par = g.camera * 0.06;
  const t = g.reduced ? 0 : g.time;
  // 太陽（塔の背後の薄い黄の円。光源はここ1つ）
  ctx.save();
  ctx.globalAlpha = 0.16;
  ctx.fillStyle = WARM_LIGHT;
  const topY = h - BASE_OFF + g.camera - (_height + 1) * BH;
  const cy = Math.max(h * 0.32, Math.min(h * 0.58, topY + 90));
  ctx.beginPath();
  ctx.arc(W / 2 + 52, cy - par * 0.4, 88, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 0.2;
  ctx.beginPath();
  ctx.arc(W / 2 + 52, cy - par * 0.4, 52, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  // 雲（紙色の面＋下側だけ墨の影面。ゆっくり流れる）
  for (let i = 0; i < 3; i++) {
    const cx = wrap(i * 118 + t * (5 + i * 2), W + 160) - 80;
    const cyy = 92 + i * 74 + par * (0.5 + i * 0.14);
    if (cyy > h - 60) continue;
    ctx.save();
    ctx.globalAlpha = 0.18; ctx.fillStyle = BLUE_PALE;
    ctx.beginPath(); ctx.ellipse(cx + 4, cyy + 7, 40, 13, 0, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 0.14; ctx.fillStyle = BLUE_PALE;
    ctx.beginPath();
    ctx.ellipse(cx, cyy, 42, 14, 0, 0, Math.PI * 2);
    ctx.ellipse(cx - 24, cyy + 4, 26, 10, 0, 0, Math.PI * 2);
    ctx.ellipse(cx + 26, cyy + 4, 28, 11, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.5; ctx.fillStyle = PAPER_LIGHT;
    ctx.beginPath();
    ctx.ellipse(cx - 4, cyy - 5, 34, 11, 0, 0, Math.PI * 2);
    ctx.ellipse(cx + 20, cyy - 2, 22, 9, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // 遠い屋根並み（濃い青の薄い面。塔が伸びるとゆっくり下へ沈む）
  const roofBase = h - BASE_OFF + par + BH + 34;
  if (roofBase > 120) {
    ctx.save();
    ctx.globalAlpha = 0.07;
    ctx.fillStyle = BLUE; // 遠景の大面は彩度を落とす
    const roofs: Array<[number, number, number]> = [[-16, 54, 66], [44, 44, 92], [94, 58, 58], [158, 46, 104], [210, 60, 70], [276, 48, 96], [326, 56, 62]];
    for (const [rx, rw, rh] of roofs) {
      ctx.fillRect(rx, roofBase - rh, rw, rh + 60);
      ctx.beginPath();
      ctx.moveTo(rx - 4, roofBase - rh); ctx.lineTo(rx + rw / 2, roofBase - rh - 18); ctx.lineTo(rx + rw + 4, roofBase - rh);
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }
}

/* 中景: あおまる商店街の店先。カメラの0.45倍で流れる。
   左右の店だけ描き、中央の塔と文字の背後は静かに保つ。
   提灯の光はぴったり連続で強くなる（成功が街に伝わる）。 */
function drawMidLayer(ctx: CanvasRenderingContext2D, g: GameState, h: number) {
  const groundY = h - BASE_OFF + g.camera * 0.22 + BH + 18;
  if (groundY < 150) return;
  const t = g.reduced ? 0 : g.time;
  const lit = Math.min(1, 0.45 + g.combo * 0.18);
  // 石畳の地面（木の茶の薄い面＋継ぎ目の線）
  ctx.save();
  ctx.globalAlpha = 0.45; ctx.fillStyle = PAPER_DEEP;
  ctx.fillRect(0, groundY, W, h - groundY);
  ctx.globalAlpha = 0.15; ctx.strokeStyle = WOOD; ctx.lineWidth = 2;
  for (let i = 0; i < 5; i++) {
    const y = groundY + 14 + i * 22;
    if (y > h) break;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  }
  ctx.restore();
  const shops: Array<{ x: number; w: number; sign: string; awn: string }> = [
    { x: -34, w: 104, sign: "みかん", awn: BLUE_PALE },
    { x: W - 70, w: 104, sign: "つみ木", awn: BLUE },
  ];
  for (const shop of shops) {
    const top = groundY - 196;
    ctx.save();
    // 店の壁（紙色の面＋右下の硬い影）
    ctx.globalAlpha = 0.06; ctx.fillStyle = INK;
    ctx.fillRect(shop.x + 5, top + 5, shop.w, 196);
    ctx.globalAlpha = 0.5; ctx.fillStyle = PAPER_LIGHT;
    ctx.fillRect(shop.x, top, shop.w, 196);
    ctx.globalAlpha = 0.35; ctx.strokeStyle = INK; ctx.lineWidth = 2;
    ctx.strokeRect(shop.x + 1, top + 1, shop.w - 2, 194);
    // 瓦屋根（濃い青の面＋瓦の縦線）
    ctx.globalAlpha = 0.3; ctx.fillStyle = BLUE; // 屋根は薄く
    ctx.beginPath();
    ctx.moveTo(shop.x - 8, top + 6); ctx.lineTo(shop.x + shop.w / 2, top - 30); ctx.lineTo(shop.x + shop.w + 8, top + 6);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.save(); ctx.globalAlpha = 0.4; ctx.strokeStyle = INK; ctx.lineWidth = 2;
    for (let i = 1; i < 5; i++) {
      const vx = shop.x + (shop.w / 5) * i;
      ctx.beginPath(); ctx.moveTo(vx, top + 2); ctx.lineTo(shop.x + shop.w / 2 + (vx - shop.x - shop.w / 2) * 0.3, top - 22); ctx.stroke();
    }
    ctx.restore();
    // 窓（暖かい光。連続成功で明るくなる）
    ctx.save();
    ctx.globalAlpha = 0.18 + lit * 0.22; ctx.fillStyle = WARM_LIGHT; // 窓の光は淡い暖色
    ctx.fillRect(shop.x + 14, top + 26, shop.w - 28, 44);
    ctx.restore();
    ctx.globalAlpha = 0.3; ctx.strokeStyle = INK; ctx.lineWidth = 2;
    ctx.strokeRect(shop.x + 14, top + 26, shop.w - 28, 44);
    ctx.beginPath();
    ctx.moveTo(shop.x + shop.w / 2, top + 26); ctx.lineTo(shop.x + shop.w / 2, top + 70);
    ctx.moveTo(shop.x + 14, top + 48); ctx.lineTo(shop.x + shop.w - 14, top + 48);
    ctx.stroke();
    // ひさし（布の縞。店ごとに色を変える）
    ctx.globalAlpha = 0.4;
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = i % 2 ? PAPER_LIGHT : shop.awn;
      const ax = shop.x + 6 + i * ((shop.w - 12) / 6);
      ctx.beginPath();
      ctx.moveTo(ax, top + 84); ctx.lineTo(ax + (shop.w - 12) / 6, top + 84);
      ctx.lineTo(ax + (shop.w - 12) / 6 - 3, top + 104); ctx.lineTo(ax + 3, top + 104);
      ctx.closePath(); ctx.fill();
    }
    ctx.strokeStyle = INK; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(shop.x + 4, top + 84); ctx.lineTo(shop.x + shop.w - 4, top + 84); ctx.stroke();
    // のれん（布3枚。風で裾が揺れる）
    for (let i = 0; i < 3; i++) {
      const nx = shop.x + 12 + i * ((shop.w - 24) / 3);
      const nw = (shop.w - 24) / 3 - 4;
      const sway = Math.sin(t * 2.6 + i * 1.3 + shop.x) * 3.5 + Math.max(-6, Math.min(6, g.wind * 0.03));
      ctx.globalAlpha = 0.35; ctx.fillStyle = BLUE; // のれんは薄く
      ctx.beginPath();
      ctx.moveTo(nx, top + 112); ctx.lineTo(nx + nw, top + 112);
      ctx.lineTo(nx + nw + sway, top + 156); ctx.quadraticCurveTo(nx + nw / 2 + sway, top + 162, nx + sway, top + 156);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = INK; ctx.lineWidth = 2.2; ctx.stroke();
    }
    ctx.restore();
  }
  // 提灯の列（店先の上を渡る紐＋提灯。光は硬い円の面で、ぼかさない）
  ctx.save();
  ctx.globalAlpha = 0.3; ctx.strokeStyle = INK; ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-6, groundY - 232);
  ctx.quadraticCurveTo(W / 2, groundY - 204, W + 6, groundY - 232);
  ctx.stroke();
  for (let i = 0; i < 5; i++) {
    const lx = 36 + i * 72;
    const ly = groundY - 228 + Math.sin((i / 4) * Math.PI) * 22 + Math.sin(t * 2.2 + i * 1.7) * 2.4;
    ctx.save();
    ctx.globalAlpha = 0.1 + lit * 0.12; ctx.fillStyle = WARM_LIGHT;
    ctx.beginPath(); ctx.arc(lx, ly + 13, 21, 0, Math.PI * 2); ctx.fill();
    if (g.combo >= 2) { ctx.globalAlpha = 0.12 + lit * 0.16; ctx.beginPath(); ctx.arc(lx, ly + 13, 21 + g.combo * 4, 0, Math.PI * 2); ctx.fill(); }
    ctx.restore();
    ctx.strokeStyle = INK; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(lx, ly - 4); ctx.lineTo(lx, ly + 2); ctx.stroke();
    ctx.globalAlpha = 0.55; ctx.fillStyle = i % 2 ? PAPER_LIGHT : WARM_LIGHT;
    ctx.beginPath(); ctx.ellipse(lx, ly + 13, 11, 13, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = INK; ctx.lineWidth = 2.2; ctx.stroke();
    ctx.save(); ctx.globalAlpha = 0.45; ctx.lineWidth = 1.6;
    for (const off of [-6, 0, 6]) {
      ctx.beginPath(); ctx.ellipse(lx + off * 0.4, ly + 13, Math.max(2, 11 - Math.abs(off)), 13, 0, -Math.PI / 2, Math.PI / 2); ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

/* ---------- 鳥キャラ（近景の主役） ----------
   基準の1枚: 青い丸い体、白いおなか、大きな目、小さな黄色いくちばし、
   ほっぺの赤み、短い羽、頭に小さな羽、太い輪郭線。描き込みは足さない。
   表情は部品（目・眉・くちばし・ほっぺ・羽の角度）の組み替えだけで作る。
   通常 / 集中（運搬中）/ 喜び（ぴったり）/ 驚き（大きく切れた・落とした）/
   悔しさ（落とした後・結果が振るわないとき） */
function drawBird(ctx: CanvasRenderingContext2D, g: GameState, fever: boolean, height: number) {
  const x = g.birdX;
  const y = g.birdY;
  let mood: "normal" | "focus" | "joy" | "surprise" | "frustrated" = "normal";
  if (g.phase === "result") {
    mood = height >= 17 ? "joy" : height >= 10 ? "normal" : "frustrated";
  } else if (g.birdReact === 1) mood = "joy";
  else if (g.birdReact === 2) mood = "surprise";
  else if (g.birdReact === 3) mood = "frustrated";
  else if (g.phase === "playing" && g.moving) mood = "focus";

  const flapSpeed = mood === "joy" ? 26 : mood === "surprise" ? 30 : fever ? 24 : 16;
  const flap = g.reduced ? 0.15 : Math.sin(g.time * flapSpeed);
  const tilt = g.reduced
    ? 0
    : Math.max(-0.3, Math.min(0.3, g.birdVX * 0.0011)) + (mood === "frustrated" ? 0.08 : 0);
  const hop = mood === "joy" && !g.reduced ? Math.abs(Math.sin(g.time * 18)) * -8 : 0;
  const droop = mood === "frustrated" ? 5 : 0;
  const blink = !g.reduced && (mood === "normal" || mood === "focus") && g.time % 3.4 > 3.26;

  ctx.save();
  ctx.translate(x, y + hop + droop);
  ctx.rotate(tilt);
  ctx.scale(1.15, 1.15);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // 尾羽は小さな三角1枚
  ctx.fillStyle = BIRD_BLUE_DEEP;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(-20, 8);
  ctx.lineTo(-33, 14);
  ctx.lineTo(-19, 17);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // 短い羽（左右の丸いしずく。筋は描かない）
  const wingBase = mood === "joy" ? -0.8 : mood === "frustrated" ? 0.7 : mood === "surprise" ? -0.5 : 0.1;
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * 21, 2);
    ctx.rotate(side * (wingBase + flap * (mood === "frustrated" ? 0.08 : 0.65)));
    ctx.fillStyle = BIRD_BLUE_DEEP;
    ctx.beginPath();
    ctx.ellipse(side * 7, 2, 12, 7, side * 0.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3;
    ctx.stroke();
    // 羽の筋2本（羽ばたきで面が読める）
    ctx.save();
    ctx.globalAlpha = 0.45; ctx.lineWidth = 2;
    for (const off of [-2.5, 2]) {
      ctx.beginPath();
      ctx.moveTo(side * 1, off);
      ctx.quadraticCurveTo(side * 8, off + 2.5, side * 15, off + 1);
      ctx.stroke();
    }
    ctx.restore();
    ctx.restore();
  }

  // 青い丸い体（平塗り＋太い輪郭）
  ctx.fillStyle = BIRD_BLUE;
  ctx.beginPath();
  ctx.ellipse(0, 0, 27, 24.5, 0, 0, Math.PI * 2);
  ctx.fill();
  // 白いおなか（面だけ、模様なし。下に寄せて顔の青を残す）
  ctx.fillStyle = BIRD_BELLY;
  ctx.beginPath();
  ctx.ellipse(0, 12, 14.5, 10.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.ellipse(0, 0, 27, 24.5, 0, 0, Math.PI * 2);
  ctx.stroke();

  // おなかの下側の影面（光は上から。硬い面影だけ）
  ctx.save();
  ctx.globalAlpha = 0.14; ctx.fillStyle = INK;
  ctx.beginPath(); ctx.ellipse(0, 17, 13, 6.5, 0, 0, Math.PI); ctx.fill();
  ctx.restore();
  // 黄のマフラー（布。尾は速度と風でなびく＝動きが見える）
  {
    const flutter = g.reduced ? 0 : Math.sin(g.time * 9) * 3 - g.birdVX * 0.02;
    ctx.fillStyle = YELLOW; ctx.strokeStyle = INK; ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(-12, 14);
    ctx.quadraticCurveTo(-32, 15 + flutter, -44, 8 + flutter * 1.7);
    ctx.lineTo(-41, 19 + flutter * 1.7);
    ctx.quadraticCurveTo(-26, 23 + flutter, -11, 20);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.save(); ctx.lineWidth = 2;
    for (const fx of [-40, -36]) { ctx.beginPath(); ctx.moveTo(fx, 12 + flutter * 1.7); ctx.lineTo(fx + 2, 19 + flutter * 1.7); ctx.stroke(); }
    ctx.restore();
    ctx.beginPath(); ctx.ellipse(0, 16.5, 14.5, 4.2, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.arc(-13, 16.5, 4.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  // 頭の小さな羽1枚（シンプルな葉形）
  const featherTilt = mood === "frustrated" ? 0.7 : mood === "joy" ? -0.15 : 0.28;
  const sway = g.reduced ? 0 : Math.sin(g.time * 5.2) * 0.07 - g.birdVX * 0.00045;
  ctx.save();
  ctx.translate(2, -22);
  ctx.rotate(featherTilt + sway);
  ctx.fillStyle = BIRD_BLUE_DEEP;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(-6, -10, 2, -17);
  ctx.quadraticCurveTo(9, -9, 4.5, -1);
  ctx.quadraticCurveTo(2, 2, 0, 0);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();

  // ほっぺの赤み（薄い丸だけ）
  for (const side of [-1, 1]) {
    ctx.fillStyle = BIRD_CHEEK;
    ctx.globalAlpha = mood === "joy" ? 0.4 : 0.28;
    ctx.beginPath();
    ctx.ellipse(side * 17, 3.5, 6, 4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // 眉（集中・悔しさだけ、短い線）
  if (mood === "focus" || mood === "frustrated") {
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.8;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      if (mood === "focus") {
        ctx.moveTo(side * 13, -12);
        ctx.lineTo(side * 6, -10.5);
      } else {
        ctx.moveTo(side * 13, -9.5);
        ctx.lineTo(side * 5, -12.5);
      }
      ctx.stroke();
    }
  }

  // 大きな目（集中のときだけ視線を下のブロックへ）
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
  for (const side of [-1, 1]) {
    const ex = side * 10;
    if (mood === "joy") {
      ctx.lineWidth = 3.8;
      ctx.beginPath();
      ctx.arc(ex, -2, 5.4, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
    } else if (mood === "surprise") {
      ctx.fillStyle = PAPER;
      ctx.beginPath();
      ctx.arc(ex, -5, 6.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 2.8;
      ctx.stroke();
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.arc(ex, -5, 2.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (blink || mood === "frustrated") {
      ctx.lineWidth = 3.6;
      ctx.beginPath();
      if (mood === "frustrated") {
        ctx.moveTo(ex - 5.2, -5);
        ctx.quadraticCurveTo(ex, -2.2, ex + 5.2, -5);
      } else {
        ctx.moveTo(ex - 4.8, -5);
        ctx.lineTo(ex + 4.8, -5);
      }
      ctx.stroke();
    } else {
      const ey = mood === "focus" ? -3.4 : -5;
      ctx.beginPath();
      ctx.arc(ex, ey, 5.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = PAPER;
      ctx.beginPath();
      ctx.arc(ex - 1.7, ey - 1.9, 1.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = INK;
    }
  }

  // 小さな黄色いくちばし
  ctx.fillStyle = YELLOW;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.8;
  if (mood === "surprise") {
    ctx.beginPath();
    ctx.ellipse(0, 5, 4, 5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (mood === "joy") {
    ctx.beginPath();
    ctx.moveTo(-5.5, 1);
    ctx.lineTo(5.5, 1);
    ctx.quadraticCurveTo(0, 11, -5.5, 1);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (mood === "frustrated") {
    // 悔しさは、くちばしをぎゅっと閉じた線
    ctx.strokeStyle = BIRD_FOOT;
    ctx.beginPath();
    ctx.moveTo(-4.5, 4);
    ctx.quadraticCurveTo(0, 1.8, 4.5, 4);
    ctx.lineWidth = 3.2;
    ctx.stroke();
  } else {
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(-6, 0.5);
    ctx.lineTo(6, 0.5);
    ctx.lineTo(0, 7.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // 足は短い線と指2本だけ（爪なし）
  for (const side of [-1, 1]) {
    const fx = side * 8;
    ctx.strokeStyle = BIRD_FOOT;
    ctx.lineWidth = 4.4;
    ctx.beginPath();
    ctx.moveTo(fx, 21);
    ctx.lineTo(fx, 28);
    ctx.stroke();
    ctx.lineWidth = 3.6;
    for (const toe of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(fx, 28);
      ctx.lineTo(fx + toe * 4.5, 32.5);
      ctx.stroke();
    }
  }

  if (mood === "surprise" && !g.reduced) {
    ctx.fillStyle = BLUE;
    for (const side of [-1, 1]) {
      const dy = wrap(g.time * 52 + (side > 0 ? 13 : 0), 26);
      ctx.beginPath();
      ctx.ellipse(side * 30, -16 + dy, 3, 4.4, side * 0.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (mood === "joy" && !g.reduced) {
    ctx.fillStyle = YELLOW;
    for (let i = 0; i < 3; i++) {
      const a = g.time * 3.4 + i * 2.1;
      drawSparkle(ctx, Math.cos(a) * 36, -14 + Math.sin(a) * 12, 5);
    }
  }
  ctx.restore();
}

/* ---------- レイヤー3：近景（台座・塔・ブロック・鳥） ---------- */
function drawNearLayer(
  ctx: CanvasRenderingContext2D, g: GameState, h: number, height: number, fever: boolean,
) {
  const baseTop = h - BASE_OFF + g.camera;

  // 台座: 木の台（板目＋上面の光）と地面への硬い影
  if (baseTop < h + 80) {
    ctx.save();
    ctx.globalAlpha = 0.2; ctx.fillStyle = INK;
    ctx.beginPath(); ctx.ellipse(W / 2 + 8, baseTop + BH + 22, 138, 13, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    roundRect(ctx, 24, baseTop + BH - 2, W - 48, 18, 12);
    ctx.fillStyle = WOOD;
    ctx.fill();
    ctx.save();
    roundRect(ctx, 24, baseTop + BH - 2, W - 48, 18, 12); ctx.clip();
    ctx.globalAlpha = 0.4; ctx.fillStyle = "#FFF0D2"; ctx.fillRect(24, baseTop + BH - 2, W - 48, 6);
    ctx.globalAlpha = 0.5; ctx.strokeStyle = INK; ctx.lineWidth = 2;
    for (let i = 1; i < 6; i++) {
      const vx = 24 + ((W - 48) / 6) * i;
      ctx.beginPath(); ctx.moveTo(vx, baseTop + BH); ctx.lineTo(vx, baseTop + BH + 14); ctx.stroke();
    }
    ctx.restore();
    roundRect(ctx, 24, baseTop + BH - 2, W - 48, 18, 12);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  // 高さマーカー（10段ごと）
  ctx.font = `900 12px ${FONT}`;
  for (let lv = 10; g.phase !== "title" && lv <= height + 1; lv += 10) {
    const y = baseTop - lv * BH;
    if (y < -20 || y > h + 20) continue;
    ctx.strokeStyle = "rgba(38,48,58,0.28)";
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(44, y);
    ctx.lineTo(W - 8, y);
    ctx.stroke();
    ctx.setLineDash([]);
    roundRect(ctx, 6, y - 11, 34, 20, 12);
    ctx.fillStyle = INK;
    ctx.fill();
    ctx.fillStyle = PAPER_LIGHT;
    ctx.textAlign = "center";
    ctx.fillText(`${lv}段`, 23, y + 3.5);
    ctx.textAlign = "left";
    // マーカーの旗
    ctx.fillStyle = VERMILION;
    ctx.beginPath();
    ctx.moveTo(40, y - 11);
    ctx.lineTo(52, y - 7.5);
    ctx.lineTo(40, y - 4);
    ctx.closePath();
    ctx.fill();
  }

  // 塔（着地でつぶれて伸び戻り、塔全体がわずかにしなる）
  const sincePlaced = performance.now() - g.lastPlacedAt;
  const wobbleAmp = !g.reduced && sincePlaced < 720 && height > 2
    ? (1 - sincePlaced / 720) * Math.min(3.2, 0.7 + height * 0.14)
    : 0;
  for (const b of g.blocks) {
    const y = baseTop - b.level * BH;
    if (y > h + BH || y < -BH * 2) continue;
    const isTop = b.level === height && g.phase === "playing";
    let squash = 0;
    if (!g.reduced && b.level === g.lastPlacedLevel) {
      if (sincePlaced < 240) squash = Math.sin((sincePlaced / 240) * Math.PI);
      else if (sincePlaced < 470) squash = -0.42 * Math.sin(((sincePlaced - 240) / 230) * Math.PI);
    } else if (!g.reduced && b.level === g.lastPlacedLevel - 1 && sincePlaced > 55 && sincePlaced < 340) {
      // 下の段にも遅れて重さが伝わる
      squash = 0.45 * Math.sin(((sincePlaced - 55) / 285) * Math.PI);
    }
    const dangerSway=!g.reduced&&g.phase==="playing"?Math.sin(g.time*(2+g.danger*5))*g.danger*7*(b.level/Math.max(1,height)):0;
    const wobbleX = (wobbleAmp > 0
      ? Math.sin(sincePlaced / 58 - b.level * 0.55) * wobbleAmp * (b.level / Math.max(1, height))
      : 0)+dangerSway;
    drawBlock(ctx, b.x + wobbleX, y, b.w, colorFor(b.level), fever && isTop, g.time, squash, b.level, false, { ballast: weightProfile(g.blocks).ballastLevels.has(b.level), cracked: b.cracked });
  }

  // ぴったりの閃光リング
  if (g.flash > 0) {
    const top = g.blocks[g.blocks.length - 1];
    if (top) {
      const y = baseTop - top.level * BH;
      ctx.save();
      ctx.globalAlpha = g.flash * 0.9;
      ctx.strokeStyle = YELLOW;
      ctx.lineWidth = 4;
      const grow = (1 - g.flash) * 28;
      roundRect(ctx, top.x - grow, y - grow * 0.4, top.w + grow * 2, BH + grow * 0.8, 8);
      ctx.stroke();
      ctx.globalAlpha = g.flash * 0.55;
      ctx.lineWidth = 3;
      const grow2 = grow * 1.9 + 6;
      roundRect(ctx, top.x - grow2, y - grow2 * 0.4, top.w + grow2 * 2, BH + grow2 * 0.8, 12);
      ctx.stroke();
      // 成功の閃き（四隅の星）
      ctx.globalAlpha = g.flash;
      ctx.fillStyle = YELLOW;
      for (const [fx, fy] of [[top.x - 10, y - 8], [top.x + top.w + 10, y - 8], [top.x + top.w / 2, y - 18]] as Array<[number, number]>)
        drawSparkle(ctx, fx, fy, 7 * g.flash + 2);
      ctx.restore();
    }
  }

  // 運んでいるブロック＋ガイド＋吊り紐＋鳥
  if (g.moving && (g.phase === "playing" || g.phase === "title")) {
    const level = g.blocks.length;
    const y = baseTop - level * BH;
    const top = g.blocks[g.blocks.length - 1];
    if (g.phase === "playing" && top) {
      const topY = baseTop - top.level * BH;
      // 落下影（塔の上面に落ちる硬い影。重なり具合が影で読める）
      ctx.save();
      ctx.globalAlpha = 0.28; ctx.fillStyle = INK;
      const shX = Math.max(top.x, Math.min(g.moving.x + g.sway, top.x + top.w - 12));
      ctx.beginPath();
      ctx.ellipse(shX + Math.min(g.moving.w, top.w) / 2, topY + 4, Math.min(g.moving.w, top.w) / 2, 6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      // 重なる範囲の帯（落としどころが読める）
      ctx.fillStyle = fever ? "rgba(242,179,61,0.22)" : "rgba(58,124,165,0.14)";
      ctx.fillRect(top.x, y + BH, top.w, topY - (y + BH));
      ctx.save();
      ctx.strokeStyle = fever ? YELLOW : "rgba(38,48,58,0.45)";
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 6]);
      for (const gx of [g.moving.x+g.sway, g.moving.x+g.sway + g.moving.w]) {
        ctx.beginPath();
        ctx.moveTo(gx, y + BH + 3);
        ctx.lineTo(gx, topY);
        ctx.stroke();
      }
      ctx.restore();
    }
    // 吊られているブロックは鳥の動きでわずかに傾く
    const sway = g.reduced ? 0 : Math.max(-0.09, Math.min(0.09, g.sway*0.004 + g.birdVX * 0.00007));
    ctx.save();
    ctx.translate(g.moving.x+g.sway + g.moving.w / 2, y);
    ctx.rotate(sway);
    ctx.translate(-(g.moving.x+g.sway + g.moving.w / 2), -y);
    const cargoFace=g.moving.cargo==="risky"?BLUE_DEEP:colorFor(level);
    drawBlock(ctx, g.moving.x+g.sway, y, g.moving.w, cargoFace, fever, g.time, 0, level, true);
    // 荷物の顔・印（みかん箱／丸い高得点物が一目で分かる）。
    // 高得点は黄の大面にせず、黄の小帯＋紙文字で示す。面が明るい時だけ墨文字
    if(g.moving.cargo==="risky"&&g.moving.w>44){ctx.fillStyle=YELLOW;ctx.fillRect(g.moving.x+g.sway+g.moving.w/2-26,y+3,52,5);}
    ctx.fillStyle=(cargoFace===BLUE_PALE||cargoFace===PAPER_DEEP)?INK:PAPER_LIGHT;ctx.font=`900 14px ${FONT}`;ctx.textAlign="center";
    if(g.moving.w>44)ctx.fillText(g.moving.cargo==="risky"?riskyLabel(level):"みかん",g.moving.x+g.sway+g.moving.w/2,y+21);
    ctx.textAlign="left";
    ctx.restore();
    // 吊り紐（鳥の足からブロック両端へ、少し垂れる）＋結び目
    ctx.save();
    ctx.lineCap = "round";
    for (const side of [-1, 1]) {
      const bx = side < 0 ? g.moving.x+g.sway + 9 : g.moving.x+g.sway + g.moving.w - 9;
      const footX = g.birdX + side * 9;
      const footY = g.birdY + 34;
      const sag = 5 + Math.min(7, Math.abs(g.birdVX) * 0.012);
      const ropePath = () => {
        ctx.beginPath();
        ctx.moveTo(footX, footY);
        ctx.quadraticCurveTo((footX + bx) / 2, (footY + y) / 2 + sag, bx, y + 3);
      };
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.8;
      ropePath();
      ctx.stroke();
      // 結び目と金具
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.arc(bx, y + 3, 3.6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    drawBird(ctx, g, fever, height);
  } else {
    // ゲームオーバー／結果では見守る鳥
    drawBird(ctx, g, fever, height);
  }

  // 切り落とされた破片
  for (const f of g.falling) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, f.alpha);
    ctx.translate(f.x + f.w / 2, f.y + BH / 2);
    ctx.rotate(f.rot);
    drawBlock(ctx, -f.w / 2, -BH / 2, f.w, f.color, false, g.time, 0, Math.round(f.w), true);
    ctx.restore();
  }
}

/* ---------- レイヤー4：前景エフェクト ---------- */
function drawForegroundLayer(
  ctx: CanvasRenderingContext2D, g: GameState, h: number, fever: boolean,
) {
  const t = g.reduced ? 0 : g.time;
  // 前景は舞う紙片だけ（薄く少なく。塔の邪魔をしない）
  if (!g.reduced) {
    ctx.save();
    for (let i = 0; i < 4; i++) {
      const px = wrap(i * 83 + t * (10 + i * 3), W + 30) - 15;
      const py = wrap(i * 149 + t * 18, h + 30) - 15;
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = i % 2 === 0 ? BLUE_PALE : PAPER_LIGHT;
      ctx.save(); ctx.translate(px, py); ctx.rotate(t * 2 + i);
      ctx.fillRect(-5, -3, 10, 6);
      ctx.restore();
    }
    ctx.restore();
  }
  if(Math.abs(g.wind)>18&&g.phase==="playing"){ctx.save();ctx.strokeStyle="rgba(46,111,168,0.3)";ctx.lineWidth=3;ctx.lineCap="round";for(let i=0;i<5;i++){const y=150+i*72+Math.sin(t*3+i)*8;const x=wrap(i*91+t*(g.wind>0?260:-260),W+120)-60;ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+(g.wind>0?46:-46),y);ctx.stroke();}ctx.restore();}
  if (fever) {
    const pulse = g.reduced ? 0.85 : 0.65 + Math.sin(g.time * 7) * 0.35;
    ctx.save();
    ctx.globalAlpha = pulse;
    ctx.strokeStyle = YELLOW;
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, W - 4, h - 4);
    ctx.restore();
    if (!g.reduced) {
      ctx.fillStyle = YELLOW;
      for (let i = 0; i < 14; i++) {
        const sx = wrap(i * 83.7 + Math.sin(t * 2 + i) * 12, W);
        const sy = h - wrap(i * 127 + t * 140, h + 40);
        ctx.globalAlpha = 0.4 + 0.5 * Math.abs(Math.sin(t * 5 + i * 1.3));
        if (i % 3 === 0) drawSparkle(ctx, sx, sy, 5);
        else ctx.fillRect(sx, sy, 3, 3);
      }
      ctx.globalAlpha = 1;
    }
  }
  // パーティクル（紙吹雪・星・ほこりは丸1つ）
  for (const p of g.particles) {
    const a = Math.max(0, 1 - p.life / p.maxLife);
    ctx.save();
    ctx.fillStyle = p.color === PAPER || p.color === PAPER_DEEP ? BLUE_PALE : p.color;
    ctx.globalAlpha = p.shape === 2 ? a * 0.4 : a;
    ctx.translate(p.x, p.y);
    if (p.shape === 2) {
      const grow = 1.6 - a * 0.6;
      ctx.beginPath();
      ctx.ellipse(0, 0, p.size * grow * 1.3, p.size * grow * 0.75, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (p.shape === 1) {
      ctx.rotate(p.life * 5);
      drawSparkle(ctx, 0, 0, p.size * 1.5);
    } else {
      ctx.rotate(p.life * 6);
      ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.62);
    }
    ctx.restore();
  }
  ctx.textAlign = "center";
  for (const tx of g.texts) {
    const a = tx.life < 0.12 ? tx.life / 0.12 : Math.max(0, 1 - (tx.life - 0.55) / 0.5);
    const pop = tx.life < 0.16 ? 0.7 + (tx.life / 0.16) * 0.3 : 1;
    ctx.save();
    ctx.globalAlpha = Math.min(1, a);
    ctx.translate(tx.x, tx.y);
    ctx.scale(pop, pop);
    ctx.font = `900 ${tx.size}px ${FONT}`;
    ctx.fillStyle = INK;
    ctx.fillText(tx.text, 0, 0);
    ctx.restore();
  }
  ctx.textAlign = "left";
}

function draw(canvas: HTMLCanvasElement, g: GameState, size: { h: number; scale: number }) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const h = size.h;
  ctx.setTransform(size.scale, 0, 0, size.scale, 0, 0);
  const height = g.blocks.length - 1;
  const fever = g.combo >= 3 && g.phase === "playing";

  drawFarLayer(ctx, g, h, height); // 遠景（空・雲・遠い屋根）
  drawMidLayer(ctx, g, h); // 中景（商店街の店先・のれん・提灯）

  // レイヤー3 近景（着地の揺れは近景だけに効かせて奥行きを出す）
  ctx.save();
  if (g.shake > 0 && !g.reduced) {
    ctx.translate((Math.random() - 0.5) * g.shake, (Math.random() - 0.5) * g.shake);
  }
  drawNearLayer(ctx, g, h, height, fever); // 塔・荷物・鳥
  ctx.restore();

  drawForegroundLayer(ctx, g, h, fever); // 前景エフェクト
}
