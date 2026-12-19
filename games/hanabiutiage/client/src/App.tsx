import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

// 紙色＋墨＋鳥青が軸。強い色は花火の瞬間だけ。
const INK = "#23202B";
const PAPER = "#FFF6E5";
const BIRD = "#2E9BE6";
const RED = "#FF4D5E";
const YELLOW = "#FFC93C";
const SKY = "#4A5484"; // 弱い夜空（背景は空気）

const LW = 390;
const GAME_SECONDS = 60;
const SLOTS = 6;
const MAX_TIER = 6;
// 育てるほど指数的に大きい（ぴったりの点）
const POINTS = [0, 60, 180, 450, 1100, 2600, 6000];
const SHAPES = ["", "牡丹", "菊", "柳", "ハート", "星", "虹輪"] as const;
const SHAPE_IDS = ["", "botan", "kiku", "yanagi", "heart", "hoshi", "nijiwa"] as const;
// ひび割れまでの秒数（大きい玉ほど急ぐ＝保持が賭け）
const CRACK_LIFE = [0, 0, 0, 0, 14, 11, 9];

// 色は原色ビットの足し算：赤1 黄2 青4 → 橙3 紫5 緑6 虹7
type ColorId = "red" | "yellow" | "blue" | "orange" | "purple" | "green" | "rainbow" | "gold";
const BITS_COLOR: Record<number, ColorId> = {
  1: "red", 2: "yellow", 4: "blue", 3: "orange", 5: "purple", 6: "green", 7: "rainbow",
};
const COLOR_HEX: Record<ColorId, string> = {
  red: "#FF4D5E", yellow: "#FFC93C", blue: "#2E9BE6", orange: "#FF8A3D",
  purple: "#9B5DE5", green: "#3DBE7A", rainbow: "#FF8A3D", gold: "#E8B33D",
};
const COLOR_LABEL: Record<ColorId, string> = {
  red: "赤", yellow: "黄", blue: "青", orange: "橙", purple: "紫", green: "緑", rainbow: "虹", gold: "金",
};
const RAINBOW_HEX = ["#FF4D5E", "#FF8A3D", "#FFC93C", "#3DBE7A", "#2E9BE6", "#9B5DE5"];

const ZUKAN_KEY = "gameharness.hanabiutiage.zukan2";
const ZUKAN: { id: string; label: string; hex?: string }[] = [
  ...(Object.keys(COLOR_LABEL) as ColorId[]).map((c) => ({ id: `c-${c}`, label: COLOR_LABEL[c], hex: COLOR_HEX[c] })),
  ...SHAPES.slice(1).map((s, i) => ({ id: `s-${SHAPE_IDS[i + 1]}`, label: s })),
];

type Phase = "title" | "play" | "result";
type Rank = "S" | "A" | "B" | "C" | "D";
function rankOf(score: number): Rank {
  if (score >= 6000) return "S";
  if (score >= 4200) return "A";
  if (score >= 2600) return "B";
  if (score >= 1400) return "C";
  return "D";
}
const RANK_NEXT: Record<Rank, { rank: Rank; at: number } | null> = {
  S: null, A: { rank: "S", at: 6000 }, B: { rank: "A", at: 4200 },
  C: { rank: "B", at: 2600 }, D: { rank: "C", at: 1400 },
};
const RANK_WORD: Record<Rank, string> = {
  S: "夜空いっぱいの大輪！", A: "すごい花火師！", B: "きれいに育った！",
  C: "いい音がしたね", D: "つぎはもっと育てよう",
};

interface Ball { id: number; tier: number; bits: number; gold: boolean; age: number }
function colorOf(b: { bits: number; gold: boolean }): ColorId {
  return b.gold ? "gold" : (BITS_COLOR[b.bits] ?? "red");
}
function ballLabel(b: Ball): string {
  return `${COLOR_LABEL[colorOf(b)]}の${SHAPES[b.tier]}（${b.tier}段）`;
}

interface Particle {
  x: number; y: number; vx: number; vy: number; life: number; maxLife: number;
  color: string; size: number; kind: "spark" | "smoke"; grav: number;
}
interface Floater { x: number; y: number; text: string; color: string; t: number; size: number }
interface Shell {
  x: number; y: number; targetY: number; starX: number; ball: Ball; vx: number; finale: boolean;
}
interface Order { bits: number; tier: number; label: string; hex: string }

function windAt(t: number) {
  if (t < 12) return 0;
  if (t < 22) return 30;
  if (t < 32) return 0;
  if (t < 42) return -38;
  if (t < 50) return 42;
  return -25;
}

interface Game {
  timeLeft: number; elapsed: number; score: number; hits: number; combo: number;
  perfects: number; maxTier: number; biggest: string; biggestBits: number; biggestGold: boolean;
  balls: (Ball | null)[]; next: Ball[]; selected: number; supplyCd: number;
  cartX: number; cartDir: number; shell: Shell | null;
  star: { x: number; y: number } | null; respawn: number;
  order: Order | null; orderAt: number;
  finale: boolean; finaleQueue: Ball[]; finaleTimer: number; ending: boolean;
  particles: Particle[]; floaters: Floater[];
  judge: { text: string; color: string; t: number } | null;
  birdMood: "normal" | "happy" | "sad" | "panic"; birdT: number;
  idleTimer: number; shake: number; sootT: number; saved: boolean;
  newFinds: string[]; nextId: number; hint: string;
}

let seedId = 1;
function makeBall(tier: number, bits: number, gold = false): Ball {
  return { id: seedId++, tier, bits, gold, age: 0 };
}
function randomSupply(elapsed: number): Ball {
  const primaries = [1, 2, 4];
  const bits = primaries[Math.floor(Math.random() * 3)] ?? 1;
  if (elapsed > 18 && Math.random() < 0.08) return makeBall(1, bits, true); // 金玉
  if (elapsed > 25 && Math.random() < 0.12) return makeBall(2, bits); // たまに2段
  return makeBall(1, bits);
}

function freshGame(seconds: number): Game {
  // 最初は赤・赤・黄：すぐ合体できて、橙の発見も近い
  const balls: (Ball | null)[] = [makeBall(1, 1), makeBall(1, 1), makeBall(1, 2), null, null, null];
  return {
    timeLeft: seconds, elapsed: 0, score: 0, hits: 0, combo: 0, perfects: 0,
    maxTier: 1, biggest: "赤の牡丹（1段）", biggestBits: 1, biggestGold: false,
    balls, next: [randomSupply(0), randomSupply(0)], selected: -1, supplyCd: 0,
    cartX: LW / 2, cartDir: 1, shell: null, star: null, respawn: 0,
    order: null, orderAt: 15, finale: false, finaleQueue: [], finaleTimer: 0, ending: false,
    particles: [], floaters: [], judge: null, birdMood: "normal", birdT: 0,
    idleTimer: 0.4, shake: 0, sootT: 0, saved: false, newFinds: [], nextId: 100,
    hint: "同じ大きさを合わせて育てよう",
  };
}

const BG_STARS = Array.from({ length: 34 }, (_, i) => ({
  x: ((i * 137.5) % 380) + 5, y: ((i * 89.3) % 380) + 8,
  r: 0.8 + ((i * 7) % 3) * 0.5, ph: i * 0.7,
}));

function starPath(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, rot = -Math.PI / 2) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.48;
    const a = rot + (i * Math.PI) / 5;
    const px = x + Math.cos(a) * rad;
    const py = y + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
}
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef({ scale: 1, lh: 420 });
  const gameRef = useRef<Game>(freshGame(GAME_SECONDS));
  const phaseRef = useRef<Phase>("title");
  const audioRef = useRef<AudioContext | null>(null);
  const [phase, setPhaseState] = useState<Phase>("title");
  const [muted, setMuted] = useState(false);
  const mutedRef = useRef(false);
  const [paused, setPausedState] = useState(false);
  const pausedRef = useRef(false);
  const [copied, setCopied] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const resultAtRef = useRef(0);
  const launchLockUntilRef = useRef(0);
  const savePayloadRef = useRef<{ score: number; stars: number; maxCombo: number; perfects: number; rank: Rank } | null>(null);
  const queryClient = useQueryClient();

  const params = new URLSearchParams(window.location.search);
  const testMode = params.get("test") === "1";
  const duration = testMode ? 10 : GAME_SECONDS;
  const t60 = useCallback((g: Game) => (g.elapsed * GAME_SECONDS) / duration, [duration]);

  const [zukan, setZukan] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(ZUKAN_KEY) ?? "[]") as unknown;
      return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
    } catch { return []; }
  });
  const zukanRef = useRef(zukan);

  interface Hud {
    time: number; score: number; combo: number; hint: string; wind: number;
    balls: (Ball | null)[]; next: Ball[]; selected: number; supplyReady: boolean;
    order: Order | null; finale: boolean; launchPts: number; canLaunch: boolean; full: boolean;
  }
  const hudInit: Hud = {
    time: GAME_SECONDS, score: 0, combo: 0, hint: "", wind: 0,
    balls: [null, null, null, null, null, null], next: [], selected: -1,
    supplyReady: true, order: null, finale: false, launchPts: 0, canLaunch: false, full: false,
  };
  const [hud, setHud] = useState<Hud>(hudInit);
  const hudRef = useRef(hudInit);
  const [result, setResult] = useState({
    score: 0, rank: "D" as Rank, maxTier: 1, biggest: "", biggestBits: 1, biggestGold: false, hits: 0, perfects: 0,
    isNewBest: false, newFinds: [] as string[],
  });

  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const saveMutation = useMutation({
    mutationFn: (v: { score: number; stars: number; maxCombo: number; perfects: number; rank: Rank }) => api.saveScore(v),
    onSuccess: (data) => {
      setSaveFailed(false);
      if (data.isNewBest) setResult((r) => ({ ...r, isNewBest: true }));
      queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: () => setSaveFailed(true),
  });
  const saveRef = useRef(saveMutation.mutate);
  saveRef.current = saveMutation.mutate;

  const setPhase = useCallback((p: Phase) => { phaseRef.current = p; setPhaseState(p); }, []);
  const setPaused = useCallback((v: boolean) => { pausedRef.current = v; setPausedState(v); }, []);

  const syncHud = useCallback(() => {
    const g = gameRef.current;
    const sel = g.selected >= 0 ? g.balls[g.selected] : null;
    const largest = g.balls.reduce<Ball | null>((a, b) => (b && (!a || b.tier > a.tier) ? b : a), null);
    const target = sel ?? largest;
    const next: Hud = {
      time: Math.ceil(g.timeLeft), score: g.score, combo: g.combo, hint: g.hint,
      wind: windAt(t60(g)),
      balls: g.balls.map((b) => (b ? { ...b } : null)),
      next: g.next.map((b) => ({ ...b })),
      selected: g.selected,
      supplyReady: g.supplyCd <= 0 && g.balls.some((b) => !b) && !g.ending,
      order: g.order, finale: g.finale,
      launchPts: target ? (POINTS[target.tier] ?? 0) * (target.gold ? 3 : 1) : 0,
      canLaunch: !!target && !g.shell && !!g.star && !g.ending && g.timeLeft > 0,
      full: g.balls.every((b) => b),
    };
    hudRef.current = next;
    setHud(next);
  }, [t60]);

  // ---- 音 ----
  const ensureAudio = useCallback(() => {
    if (!audioRef.current) {
      try {
        audioRef.current = new (window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
      } catch { /* 音なしでも遊べる */ }
    }
    if (audioRef.current?.state === "suspended") void audioRef.current.resume();
  }, []);
  const tone = useCallback((freq: number, dur: number, type: OscillatorType, gain = 0.12, slideTo?: number, delay = 0) => {
    const ac = audioRef.current;
    if (!ac || mutedRef.current) return;
    const t0 = ac.currentTime + delay;
    const osc = ac.createOscillator();
    const gn = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    gn.gain.setValueAtTime(gain, t0);
    gn.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gn).connect(ac.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }, []);
  const boom = useCallback((big: boolean) => {
    const ac = audioRef.current;
    if (!ac || mutedRef.current) return;
    const dur = big ? 0.6 : 0.35;
    const buffer = ac.createBuffer(1, Math.floor(ac.sampleRate * dur), ac.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
    const src = ac.createBufferSource();
    src.buffer = buffer;
    const filter = ac.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(big ? 900 : 600, ac.currentTime);
    filter.frequency.exponentialRampToValueAtTime(80, ac.currentTime + dur);
    const gn = ac.createGain();
    gn.gain.setValueAtTime(big ? 0.5 : 0.3, ac.currentTime);
    gn.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + dur);
    src.connect(filter).connect(gn).connect(ac.destination);
    src.start();
    tone(big ? 140 : 110, dur, "sine", 0.22, 45);
  }, [tone]);

  // ---- 発見（図鑑） ----
  const discover = useCallback((g: Game, ball: Ball) => {
    const ids = [`c-${colorOf(ball)}`, `s-${SHAPE_IDS[ball.tier]}`];
    for (const id of ids) {
      if (!zukanRef.current.includes(id)) {
        zukanRef.current = [...zukanRef.current, id];
        setZukan(zukanRef.current);
        try { localStorage.setItem(ZUKAN_KEY, JSON.stringify(zukanRef.current)); } catch { /* 保存できなくても遊べる */ }
        const label = ZUKAN.find((z) => z.id === id)?.label ?? id;
        if (!g.newFinds.includes(label)) g.newFinds.push(label);
        g.floaters.push({ x: LW / 2, y: 64, text: `新発見「${label}」！`, color: YELLOW, t: 0, size: 22 });
        tone(1318, 0.3, "sine", 0.14);
        tone(1760, 0.4, "sine", 0.12, undefined, 0.1);
      }
    }
  }, [tone]);

  // ---- 花火の形 ----
  const explode = useCallback((g: Game, x: number, y: number, ball: Ball, weak = false) => {
    const tier = ball.tier;
    const cid = colorOf(ball);
    const base = COLOR_HEX[cid];
    const pick = (i: number) => (cid === "rainbow" || tier >= 6 ? (RAINBOW_HEX[i % RAINBOW_HEX.length] ?? base) : base);
    const push = (vx: number, vy: number, i: number, life: number, grav: number, size: number) => {
      g.particles.push({
        x, y, vx, vy, life: 0, maxLife: life * (0.85 + Math.random() * 0.3),
        color: weak ? PAPER : pick(i), size, kind: "spark", grav,
      });
    };
    const scale = 0.7 + tier * 0.22;
    if (tier === 4) {
      // ハート
      for (let i = 0; i < 64; i++) {
        const t = (i / 64) * Math.PI * 2;
        const hx = 16 * Math.pow(Math.sin(t), 3);
        const hy = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
        push(hx * 6.2 * scale, -hy * 6.2 * scale, i, 1.15, 26, 3);
      }
    } else if (tier === 5) {
      // 星
      for (let i = 0; i < 70; i++) {
        const seg = Math.floor(i / 14);
        const f = (i % 14) / 14;
        const a1 = -Math.PI / 2 + (seg * 4 * Math.PI) / 5;
        const a2 = -Math.PI / 2 + ((seg + 1) * 4 * Math.PI) / 5;
        const px = (Math.cos(a1) + (Math.cos(a2) - Math.cos(a1)) * f) * 105 * scale;
        const py = (Math.sin(a1) + (Math.sin(a2) - Math.sin(a1)) * f) * 105 * scale;
        push(px * 1.15, py * 1.15, i, 1.2, 30, 3);
      }
    } else if (tier === 3) {
      // 柳：垂れる
      for (let i = 0; i < 56; i++) {
        const a = (i / 56) * Math.PI * 2;
        const sp = 95 * scale * (0.6 + Math.random() * 0.5);
        push(Math.cos(a) * sp, Math.sin(a) * sp - 30, i, 1.7, 150, 2.6);
      }
    } else {
      // 牡丹・菊・虹輪
      const n = tier >= 6 ? 110 : tier === 2 ? 60 : 40;
      const rings = tier >= 6 ? [1, 0.62] : [1];
      let idx = 0;
      for (const ring of rings) {
        for (let i = 0; i < n; i++, idx++) {
          const a = (i / n) * Math.PI * 2 + Math.random() * 0.06;
          const sp = (tier === 2 ? 150 : 120) * scale * ring * (0.9 + Math.random() * 0.2);
          push(Math.cos(a) * sp, Math.sin(a) * sp, idx, tier === 2 ? 1.35 : 1.05, 70, tier >= 6 ? 3.6 : 3);
        }
      }
    }
    for (let i = 0; i < 6; i++) {
      g.particles.push({
        x: x + (Math.random() - 0.5) * 26, y: y + (Math.random() - 0.5) * 26,
        vx: (Math.random() - 0.5) * 22, vy: -12 - Math.random() * 16,
        life: 0, maxLife: 1.1, color: PAPER, size: 7 + Math.random() * 6, kind: "smoke", grav: 0,
      });
    }
  }, []);

  const spawnStar = useCallback((g: Game) => {
    const lh = viewRef.current.lh;
    g.star = { x: 52 + Math.random() * (LW - 104), y: 76 + Math.random() * Math.max(50, lh * 0.3) };
  }, []);

  const newOrder = useCallback((g: Game) => {
    const t = t60(g);
    const options: Order[] = [
      { bits: 3, tier: 0, label: "橙色", hex: COLOR_HEX.orange },
      { bits: 6, tier: 0, label: "緑色", hex: COLOR_HEX.green },
      { bits: 5, tier: 0, label: "紫色", hex: COLOR_HEX.purple },
      { bits: 0, tier: 3, label: "柳（3段）", hex: BIRD },
      { bits: 0, tier: 4, label: "ハート（4段）", hex: RED },
    ];
    if (t > 35) options.push({ bits: 7, tier: 0, label: "虹色", hex: COLOR_HEX.orange });
    g.order = options[Math.floor(Math.random() * options.length)] ?? options[0] ?? null;
    g.orderAt = g.elapsed + 14;
    g.hint = `注文「${g.order?.label}」で+50%`;
    tone(988, 0.15, "sine", 0.1);
  }, [t60, tone]);

  // ---- 操作：もらう／合わせる／うちあげる ----
  const supply = useCallback(() => {
    const g = gameRef.current;
    if (phaseRef.current !== "play" || pausedRef.current || g.ending) return;
    const slot = g.balls.findIndex((b) => !b);
    if (slot < 0) {
      g.hint = "満杯！ 合わせるか、うちあげよう";
      g.judge = { text: "満杯！", color: PAPER, t: 0 };
      tone(220, 0.2, "sine", 0.1, 170);
      syncHud();
      return;
    }
    if (g.supplyCd > 0) return;
    ensureAudio();
    const ball = g.next.shift() ?? randomSupply(g.elapsed);
    g.next.push(randomSupply(t60(g)));
    ball.age = 0;
    g.balls[slot] = ball;
    g.supplyCd = g.finale ? 0.55 : 1.0;
    if (ball.gold) {
      g.judge = { text: "金玉きた！", color: YELLOW, t: 0 };
      g.birdMood = "happy"; g.birdT = 0;
      discover(g, ball);
    }
    tone(659, 0.1, "sine", 0.09);
    syncHud();
  }, [discover, ensureAudio, syncHud, t60, tone]);

  const tapBall = useCallback((i: number) => {
    const g = gameRef.current;
    if (phaseRef.current !== "play" || pausedRef.current || g.ending) return;
    ensureAudio();
    const ball = g.balls[i];
    if (!ball) { g.selected = -1; syncHud(); return; }
    if (g.selected === i) { g.selected = -1; g.hint = "同じ大きさを合わせて育てよう"; syncHud(); return; }
    if (g.selected >= 0) {
      const a = g.balls[g.selected];
      if (a && a.tier === ball.tier) {
        if (ball.tier >= MAX_TIER) {
          g.hint = "最大の玉！ うちあげよう";
          g.judge = { text: "最大！", color: YELLOW, t: 0 };
          syncHud();
          return;
        }
        // 合体：大きさ+1段、色は足し算
        const merged = makeBall(ball.tier + 1, a.bits | ball.bits, a.gold || ball.gold);
        g.balls[i] = merged;
        g.balls[g.selected] = null;
        g.selected = i;
        g.score += merged.tier * 10;
        if (merged.tier > g.maxTier) { g.maxTier = merged.tier; g.biggest = ballLabel(merged); g.biggestBits = merged.bits; g.biggestGold = merged.gold; }
        g.judge = { text: `${ballLabel(merged)}！`, color: COLOR_HEX[colorOf(merged)], t: 0 };
        g.hint = merged.tier >= 4 ? "ひびが入る前に、うちあげる？" : "育った！ もっと合わせる？";
        g.birdMood = "happy"; g.birdT = 0;
        discover(g, merged);
        tone(523 + merged.tier * 110, 0.16, "sine", 0.13);
        tone(784 + merged.tier * 110, 0.24, "sine", 0.13, undefined, 0.08);
        syncHud();
        return;
      }
      if (a) g.hint = "同じ大きさ同士だけ合体できるよ";
    }
    g.selected = i;
    g.hint = `${ballLabel(ball)}・${((POINTS[ball.tier] ?? 0) * (ball.gold ? 3 : 1)).toLocaleString()}点`;
    tone(740, 0.07, "sine", 0.07);
    syncHud();
  }, [discover, ensureAudio, syncHud, tone]);

  const launch = useCallback(() => {
    const g = gameRef.current;
    if (phaseRef.current !== "play" || pausedRef.current || g.ending) return;
    if (performance.now() < launchLockUntilRef.current) return;
    if (g.shell || !g.star || g.timeLeft <= 0) return;
    let idx = g.selected;
    if (idx < 0 || !g.balls[idx]) {
      // 未選択なら一番大きい玉
      idx = g.balls.reduce((best, b, i) => (b && (best < 0 || b.tier > (g.balls[best]?.tier ?? 0)) ? i : best), -1);
    }
    const ball = idx >= 0 ? g.balls[idx] : null;
    if (!ball) {
      g.hint = "玉がない！「もらう」で補給";
      syncHud();
      return;
    }
    ensureAudio();
    g.balls[idx] = null;
    g.selected = -1;
    const lh = viewRef.current.lh;
    // 大きい玉ほど風に流される
    const drift = windAt(t60(g)) * (0.7 + ball.tier * 0.22);
    g.shell = { x: g.cartX, y: lh - 66, targetY: g.star.y, starX: g.star.x, ball, vx: drift, finale: false };
    g.hint = ball.tier >= 4 ? "大物、いくよ…！" : "いくよ！";
    tone(520, 0.36, "sine", 0.07, 1500);
    for (let i = 0; i < 6; i++) {
      g.particles.push({
        x: g.cartX + (Math.random() - 0.5) * 18, y: lh - 52,
        vx: (Math.random() - 0.5) * 50, vy: 6 + Math.random() * 16,
        life: 0, maxLife: 0.7, color: PAPER, size: 6 + Math.random() * 5, kind: "smoke", grav: 0,
      });
    }
    syncHud();
  }, [ensureAudio, syncHud, t60, tone]);

  const judgeShell = useCallback((g: Game, shell: Shell) => {
    const ball = shell.ball;
    const basePts = (POINTS[ball.tier] ?? 0) * (ball.gold ? 3 : 1);
    if (shell.finale) {
      // フィナーレの自動打ち上げは半額（手動ぴったりが一番おいしい）
      const gained = Math.round(basePts * 0.5);
      explode(g, shell.x, shell.targetY, ball);
      boom(ball.tier >= 4);
      g.shake = 2 + ball.tier;
      g.score += gained;
      g.hits += 1;
      g.floaters.push({ x: shell.x, y: shell.targetY - 30, text: `+${gained.toLocaleString()}`, color: YELLOW, t: 0, size: 24 });
      discover(g, ball);
      syncHud();
      return;
    }
    const dist = Math.abs(shell.x - shell.starX);
    // 大きい玉ほど判定が厳しい
    const perfectR = Math.max(7, 17 - ball.tier * 1.6);
    const goodR = perfectR * 2.4;
    const grazeR = perfectR * 4;
    g.star = null;
    g.respawn = 0.3;
    let rate = 0;
    if (dist <= perfectR) {
      rate = 1;
      g.perfects += 1;
      g.combo += 1;
      g.judge = { text: ball.tier >= 5 ? "大輪ぴったり！！" : "ぴったり！", color: YELLOW, t: 0 };
      tone(880, 0.16, "sine", 0.14); tone(1174, 0.16, "sine", 0.14, undefined, 0.08); tone(1568, 0.3, "sine", 0.16, undefined, 0.16);
    } else if (dist <= goodR) {
      rate = 0.55;
      g.combo += 1;
      g.judge = { text: "いいね！", color: "#3DBE7A", t: 0 };
      tone(784, 0.18, "sine", 0.13); tone(1046, 0.26, "sine", 0.13, undefined, 0.09);
    } else if (dist <= grazeR) {
      rate = 0.18;
      g.judge = { text: "かすった！", color: PAPER, t: 0 };
      tone(587, 0.2, "sine", 0.1);
    } else {
      // 笑える失敗：育てた玉がしゅん…あおまる真っ黒
      explode(g, shell.x, shell.targetY, ball, true);
      for (let i = 0; i < 8 + ball.tier * 2; i++) {
        g.particles.push({
          x: shell.x + (Math.random() - 0.5) * 44, y: shell.targetY + (Math.random() - 0.5) * 26,
          vx: -30 - Math.random() * 40, vy: 26 + Math.random() * 30,
          life: 0, maxLife: 1.3, color: PAPER, size: 10 + Math.random() * 9, kind: "smoke", grav: 0,
        });
      }
      g.sootT = 1 + ball.tier * 0.25;
      g.combo = 0;
      g.judge = { text: ball.tier >= 4 ? "大物、しゅん…" : "しゅん…", color: PAPER, t: 0 };
      g.hint = "おっと。次いこ、相棒！";
      g.birdMood = "sad"; g.birdT = 0;
      tone(220, 0.3, "sine", 0.1, 160);
    }
    if (rate > 0) {
      explode(g, shell.x, shell.targetY, ball);
      g.birdMood = "happy"; g.birdT = 0;
      g.hits += 1;
      let gained = Math.round(basePts * rate) + g.combo * 10;
      // 注文に合えば+50%
      const o = g.order;
      if (o && rate >= 0.55 && ((o.bits > 0 && ball.bits === o.bits && !ball.gold) || (o.tier > 0 && ball.tier === o.tier))) {
        const bonus = Math.round(gained * 0.5);
        gained += bonus;
        g.floaters.push({ x: shell.starX, y: shell.targetY - 66, text: `注文ぴったり +${bonus.toLocaleString()}`, color: YELLOW, t: 0, size: 19 });
        g.order = null;
        g.orderAt = g.elapsed + 3;
      }
      g.score += gained;
      g.floaters.push({
        x: shell.starX, y: shell.targetY - 34, text: `+${gained.toLocaleString()}`,
        color: ball.gold ? YELLOW : PAPER, t: 0, size: rate === 1 ? 30 : 24,
      });
      discover(g, ball);
    }
    boom(rate >= 0.55 && ball.tier >= 3);
    g.shake = rate === 1 ? 4 + ball.tier : rate > 0 ? 2.5 : 1.5;
    syncHud();
  }, [boom, discover, explode, syncHud, tone]);

  const startGame = useCallback(() => {
    if (phaseRef.current === "result" && performance.now() - resultAtRef.current < 600) return;
    ensureAudio();
    setCopied(false);
    setSaveFailed(false);
    setPaused(false);
    launchLockUntilRef.current = performance.now() + 400;
    const g = freshGame(duration);
    gameRef.current = g;
    spawnStar(g);
    if (g.star) g.star.x = 110;
    setPhase("play");
    syncHud();
    tone(659, 0.12, "sine", 0.12);
    tone(988, 0.2, "sine", 0.12, undefined, 0.1);
  }, [duration, ensureAudio, setPaused, setPhase, spawnStar, syncHud, tone]);

  const quitToTitle = useCallback(() => {
    setPaused(false);
    gameRef.current = freshGame(duration);
    setPhase("title");
    syncHud();
  }, [duration, setPaused, setPhase, syncHud]);

  const finishGame = useCallback((g: Game) => {
    setPaused(false);
    resultAtRef.current = performance.now();
    const rank = rankOf(g.score);
    setResult({
      score: g.score, rank, maxTier: g.maxTier, biggest: g.biggest, biggestBits: g.biggestBits, biggestGold: g.biggestGold,
      hits: g.hits, perfects: g.perfects, isNewBest: false, newFinds: [...g.newFinds],
    });
    setPhase("result");
    if (!testMode && !g.saved) {
      g.saved = true;
      savePayloadRef.current = { score: g.score, stars: g.hits, maxCombo: g.maxTier, perfects: g.perfects, rank };
      saveRef.current(savePayloadRef.current);
    }
    for (let i = 0; i < 4; i++) {
      explode(g, 60 + i * 90, 80 + (i % 2) * 60, makeBall(2 + (i % 3), [1, 2, 4, 7][i] ?? 1));
    }
    boom(true);
    tone(784, 0.2, "sine", 0.13); tone(988, 0.2, "sine", 0.13, undefined, 0.14); tone(1318, 0.45, "sine", 0.15, undefined, 0.28);
  }, [boom, explode, setPaused, setPhase, testMode, tone]);

  // ---- 描画 ----
  const draw = useCallback((ctx: CanvasRenderingContext2D, now: number) => {
    const g = gameRef.current;
    const lh = viewRef.current.lh;
    const groundY = lh - 40;
    ctx.save();
    if (g.shake > 0.2) ctx.translate((Math.random() - 0.5) * g.shake, (Math.random() - 0.5) * g.shake);
    ctx.fillStyle = SKY;
    ctx.fillRect(-10, -10, LW + 20, lh + 20);
    for (const s of BG_STARS) {
      ctx.globalAlpha = 0.25 + 0.3 * Math.abs(Math.sin(now / 900 + s.ph));
      ctx.fillStyle = PAPER;
      ctx.beginPath();
      ctx.arc(s.x, (s.y / 390) * lh * 0.8, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    // 月（弱く）
    ctx.globalAlpha = 0.75;
    ctx.fillStyle = YELLOW;
    ctx.beginPath(); ctx.arc(LW - 42, 44, 19, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = SKY;
    ctx.beginPath(); ctx.arc(LW - 32, 37, 16, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;

    // 家のシルエット（弱く）
    const house = (x: number, w: number, h: number) => {
      ctx.fillStyle = "rgba(255,246,229,0.14)";
      roundRect(ctx, x, groundY - h, w, h, 4); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x - 6, groundY - h + 3);
      ctx.lineTo(x + w / 2, groundY - h - 20);
      ctx.lineTo(x + w + 6, groundY - h + 3);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = "rgba(255,201,60,0.55)";
      roundRect(ctx, x + w / 2 - 7, groundY - h + 13, 14, 12, 3); ctx.fill();
    };
    house(4, 66, 52);
    house(LW - 70, 66, 52);
    ctx.fillStyle = "rgba(61,190,122,0.22)";
    ctx.fillRect(-10, groundY, LW + 20, lh - groundY + 10);
    ctx.fillStyle = "rgba(255,246,229,0.5)";
    for (let x = 8; x < LW; x += 26) { roundRect(ctx, x, groundY + 16, 14, 4, 2); ctx.fill(); }

    // 的の星
    if (phaseRef.current === "play" && g.star && !g.ending) {
      const s = g.star;
      const pulse = 1 + Math.sin(now / 220) * 0.1;
      ctx.strokeStyle = PAPER;
      ctx.globalAlpha = 0.3;
      ctx.lineWidth = 3;
      ctx.setLineDash([2, 10]);
      ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(s.x, s.y + 28); ctx.lineTo(s.x, groundY + 12); ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = PAPER;
      ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(s.x, s.y, 28 * pulse, 0, Math.PI * 2); ctx.stroke();
      starPath(ctx, s.x, s.y, 18 * pulse, -Math.PI / 2 + Math.sin(now / 500) * 0.12);
      ctx.fillStyle = YELLOW; ctx.fill();
      ctx.strokeStyle = INK; ctx.lineWidth = 3; ctx.stroke();
      const w = windAt(t60(g));
      if (w !== 0) {
        ctx.fillStyle = PAPER;
        ctx.font = "900 15px 'Hiragino Maru Gothic ProN', sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(w > 0 ? "風 →" : "← 風", s.x, s.y - 40);
      }
    }

    // 飛んでいる玉
    if (g.shell) {
      const sh = g.shell;
      const r = 7 + sh.ball.tier * 2.4;
      ctx.strokeStyle = YELLOW;
      ctx.lineWidth = 3;
      ctx.lineCap = "round";
      for (let i = 0; i < 5; i++) {
        ctx.globalAlpha = 0.8 - i * 0.15;
        ctx.beginPath();
        ctx.moveTo(sh.x + (Math.random() - 0.5) * 6, sh.y + r + i * 9);
        ctx.lineTo(sh.x + (Math.random() - 0.5) * 10, sh.y + r + 8 + i * 9);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = COLOR_HEX[colorOf(sh.ball)];
      ctx.beginPath(); ctx.arc(sh.x, sh.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = INK; ctx.lineWidth = 3; ctx.stroke();
      starPath(ctx, sh.x, sh.y, r * 0.55);
      ctx.fillStyle = PAPER; ctx.fill();
    }

    // 打ち上げ台（選択中の玉を載せる）
    if (phaseRef.current === "play") {
      const cx = g.cartX;
      const cy = groundY + 10;
      ctx.strokeStyle = INK; ctx.lineWidth = 3;
      ctx.fillStyle = RED;
      roundRect(ctx, cx - 13, cy - 38, 26, 32, 6); ctx.fill(); ctx.stroke();
      ctx.fillStyle = YELLOW;
      roundRect(ctx, cx - 13, cy - 38, 26, 9, 4); ctx.fill(); ctx.stroke();
      const sel = g.selected >= 0 ? g.balls[g.selected] : null;
      if (sel && !g.shell) {
        const r = 6 + sel.tier * 2.2;
        ctx.fillStyle = COLOR_HEX[colorOf(sel)];
        ctx.beginPath(); ctx.arc(cx, cy - 38 - r + 4, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        starPath(ctx, cx, cy - 38 - r + 4, r * 0.55);
        ctx.fillStyle = PAPER; ctx.fill();
      }
      ctx.fillStyle = BIRD;
      roundRect(ctx, cx - 26, cy - 8, 52, 14, 6); ctx.fill(); ctx.stroke();
      for (const wx of [cx - 15, cx + 15]) {
        ctx.fillStyle = PAPER;
        ctx.beginPath(); ctx.arc(wx, cy + 10, 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = INK;
        ctx.beginPath(); ctx.arc(wx, cy + 10, 3, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = YELLOW;
      ctx.beginPath();
      const tx = cx + g.cartDir * 38;
      ctx.moveTo(tx + g.cartDir * 8, cy - 1);
      ctx.lineTo(tx - g.cartDir * 4, cy - 8);
      ctx.lineTo(tx - g.cartDir * 4, cy + 6);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = INK; ctx.lineWidth = 2.5; ctx.stroke();
    }

    // あおまる（屋根で見物）
    const crackWarn = g.balls.some((b) => b && b.tier >= 4 && b.age > (CRACK_LIFE[b.tier] ?? 99) * 0.55);
    const mood = crackWarn && g.birdMood === "normal" ? "panic" : g.birdMood;
    const jump = mood === "happy" ? Math.abs(Math.sin(g.birdT * 10)) * 11 * Math.max(0, 1 - g.birdT) : 0;
    const bx = 38 + (mood === "panic" ? Math.sin(now / 45) * 2.5 : 0);
    const by = groundY - 52 - 20 - 15 - jump + Math.sin(now / 600) * 1.5;
    ctx.save();
    ctx.translate(bx, by);
    if (mood === "sad") ctx.rotate(0.14);
    ctx.strokeStyle = INK; ctx.lineWidth = 3;
    ctx.fillStyle = BIRD;
    ctx.beginPath(); ctx.moveTo(-15, 6); ctx.lineTo(-28, 13); ctx.lineTo(-13, 15); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(0, 0, 20, 18, 0, 0, Math.PI * 2);
    ctx.fillStyle = BIRD; ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(5, 7, 11, 9, 0, 0, Math.PI * 2);
    ctx.fillStyle = PAPER; ctx.fill();
    const flap = mood === "happy" || mood === "panic" ? Math.sin(now / 60) * 0.7 - 0.6 : 0.25;
    ctx.save();
    ctx.translate(-6, 0); ctx.rotate(flap);
    ctx.beginPath(); ctx.ellipse(-8, 4, 12, 7, 0.5, 0, Math.PI * 2);
    ctx.fillStyle = BIRD; ctx.fill(); ctx.stroke();
    ctx.restore();
    ctx.fillStyle = RED;
    ctx.beginPath(); ctx.arc(12, 2, 4.2, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = INK; ctx.lineWidth = 3; ctx.lineCap = "round";
    if (mood === "happy") {
      ctx.beginPath(); ctx.arc(8, -6, 4.2, Math.PI * 1.05, Math.PI * 1.95); ctx.stroke();
    } else if (mood === "sad") {
      ctx.beginPath(); ctx.arc(8, -2, 4.2, Math.PI * 0.1, Math.PI * 0.9); ctx.stroke();
    } else if (mood === "panic") {
      ctx.fillStyle = PAPER;
      ctx.beginPath(); ctx.arc(8, -6, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = INK;
      ctx.beginPath(); ctx.arc(8, -6, 2, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.fillStyle = INK;
      ctx.beginPath(); ctx.arc(8, -6, 3, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = PAPER;
      ctx.beginPath(); ctx.arc(9.2, -7.2, 1.1, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = YELLOW;
    ctx.beginPath(); ctx.moveTo(16, -4); ctx.lineTo(26, -1); ctx.lineTo(16, 3); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.strokeStyle = BIRD; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(-2, -16); ctx.quadraticCurveTo(-4, -24, -9, -25); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(3, -17); ctx.quadraticCurveTo(4, -25, -1, -28); ctx.stroke();
    ctx.strokeStyle = YELLOW; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(-4, 17); ctx.lineTo(-4, 23); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(6, 17); ctx.lineTo(6, 23); ctx.stroke();
    if (g.sootT > 0) {
      ctx.globalAlpha = Math.min(0.75, g.sootT);
      ctx.fillStyle = INK;
      ctx.beginPath(); ctx.ellipse(4, -2, 18, 16, 0, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = PAPER;
      ctx.beginPath(); ctx.arc(8, -6, 4.4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = INK;
      ctx.beginPath(); ctx.arc(8, -6, 2.1, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
    if (crackWarn && phaseRef.current === "play" && g.sootT <= 0) {
      ctx.fillStyle = PAPER;
      ctx.font = "900 14px 'Hiragino Maru Gothic ProN', sans-serif";
      ctx.textAlign = "left";
      ctx.fillText("ひび！ 早く！", 66, by - 16);
    }

    for (const p of g.particles) {
      const k = p.life / p.maxLife;
      if (p.kind === "spark") {
        ctx.globalAlpha = 1 - k;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size * (1 - k * 0.6);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.045, p.y - p.vy * 0.045);
        ctx.stroke();
      } else {
        ctx.globalAlpha = 0.16 * (1 - k);
        ctx.fillStyle = PAPER;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (1 + k), 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    if (g.judge && phaseRef.current === "play") {
      const t = g.judge.t;
      const scale = t < 0.14 ? 0.5 + (t / 0.14) * 0.65 : 1.15 - Math.min(0.15, (t - 0.14) * 0.5);
      ctx.save();
      ctx.translate(LW / 2, lh * 0.4);
      ctx.scale(scale, scale);
      ctx.globalAlpha = t > 0.75 ? Math.max(0, 1 - (t - 0.75) / 0.3) : 1;
      ctx.font = "900 38px 'Hiragino Maru Gothic ProN', 'M PLUS Rounded 1c', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineWidth = 9;
      ctx.strokeStyle = INK;
      ctx.strokeText(g.judge.text, 0, 0);
      ctx.fillStyle = g.judge.color;
      ctx.fillText(g.judge.text, 0, 0);
      ctx.restore();
      ctx.globalAlpha = 1;
    }
    for (const f of g.floaters) {
      ctx.globalAlpha = Math.max(0, 1 - f.t / 0.95);
      ctx.font = `900 ${f.size}px 'Hiragino Maru Gothic ProN', sans-serif`;
      ctx.textAlign = "center";
      ctx.lineWidth = 6;
      ctx.strokeStyle = INK;
      const y = f.y - f.t * 44;
      ctx.strokeText(f.text, f.x, y);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, y);
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }, [t60]);

  // ---- メインループ ----
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let hudTimer = 0;
    const step = (now: number) => {
      raf = requestAnimationFrame(step);
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (pausedRef.current) {
        last = now;
        if (canvas && ctx) {
          ctx.setTransform(viewRef.current.scale, 0, 0, viewRef.current.scale, 0, 0);
          draw(ctx, now);
        }
        return;
      }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const g = gameRef.current;
      const phaseNow = phaseRef.current;
      const lh = viewRef.current.lh;

      for (const p of g.particles) {
        p.life += dt;
        if (p.kind === "spark") {
          p.vy += p.grav * dt;
          p.vx *= 1 - 1.5 * dt;
          p.vy *= 1 - 0.55 * dt;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
      }
      g.particles = g.particles.filter((p) => p.life < p.maxLife);
      for (const f of g.floaters) f.t += dt;
      g.floaters = g.floaters.filter((f) => f.t < 1);
      if (g.judge) { g.judge.t += dt; if (g.judge.t > 1.1) g.judge = null; }
      g.birdT += dt;
      g.sootT = Math.max(0, g.sootT - dt);
      if (g.birdT > 1.1 && g.birdMood !== "normal") g.birdMood = "normal";
      g.shake = Math.max(0, g.shake - dt * 16);

      if (phaseNow === "title" || phaseNow === "result") {
        g.idleTimer -= dt;
        if (g.idleTimer <= 0) {
          g.idleTimer = 1 + Math.random() * 1;
          explode(g, 60 + Math.random() * (LW - 120), 70 + Math.random() * lh * 0.3,
            makeBall(1 + Math.floor(Math.random() * 4), [1, 2, 4, 3, 6, 5][Math.floor(Math.random() * 6)] ?? 1));
        }
      }

      if (phaseNow === "play") {
        const t = t60(g);
        // カート
        const speed = Math.min(400, 215 + t * 2.6);
        g.cartX += g.cartDir * speed * dt;
        if (g.cartX > LW - 38) { g.cartX = LW - 38; g.cartDir = -1; }
        if (g.cartX < 38) { g.cartX = 38; g.cartDir = 1; }

        // 飛んでいる玉
        if (g.shell) {
          const sh = g.shell;
          sh.y -= 600 * dt;
          sh.x += sh.vx * dt;
          if (Math.random() < 0.7) {
            g.particles.push({
              x: sh.x + (Math.random() - 0.5) * 6, y: sh.y + 10,
              vx: (Math.random() - 0.5) * 30, vy: 40,
              life: 0, maxLife: 0.4, color: YELLOW, size: 2.2, kind: "spark", grav: 0,
            });
          }
          if (sh.y <= sh.targetY) { g.shell = null; judgeShell(g, sh); }
        }

        if (!g.ending) {
          g.elapsed += dt;
          g.timeLeft -= dt;
          if (g.supplyCd > 0) g.supplyCd -= dt;
          if (!g.star && !g.shell) {
            g.respawn -= dt;
            if (g.respawn <= 0) spawnStar(g);
          }
          // ひび割れ：大きい玉は置きっぱなしで割れる
          for (let i = 0; i < SLOTS; i++) {
            const b = g.balls[i];
            if (!b) continue;
            b.age += dt;
            const life = CRACK_LIFE[b.tier] ?? 0;
            if (life > 0 && b.age >= life) {
              g.balls[i] = null;
              if (g.selected === i) g.selected = -1;
              g.sootT = 1.4;
              g.combo = 0;
              g.judge = { text: "ひび割れて、しゅん…", color: PAPER, t: 0 };
              g.hint = "育てすぎ注意！ 次は早めに";
              g.birdMood = "sad"; g.birdT = 0;
              tone(220, 0.35, "sine", 0.11, 150);
              syncHud();
            }
          }
          // 注文
          if (!g.order && t >= 15 && g.elapsed >= g.orderAt && g.timeLeft > 12) newOrder(g);
          if (g.order && g.elapsed > g.orderAt) { g.order = null; g.orderAt = g.elapsed + 4; }
          // フィナーレ突入
          if (!g.finale && g.timeLeft <= duration / 6) {
            g.finale = true;
            g.judge = { text: "フィナーレ！", color: YELLOW, t: 0 };
            g.hint = "最後は残った玉が全部あがる（半額）";
            tone(659, 0.14, "square", 0.06); tone(880, 0.14, "square", 0.06, undefined, 0.1); tone(1318, 0.34, "square", 0.07, undefined, 0.2);
            syncHud();
          }
          if (g.timeLeft <= 0) {
            g.timeLeft = 0;
            g.ending = true;
            g.selected = -1;
            // 残った玉を小さい順に全部打ち上げる決着
            g.finaleQueue = g.balls.filter((b): b is Ball => !!b).sort((a, b) => a.tier - b.tier);
            g.balls = [null, null, null, null, null, null];
            g.finaleTimer = g.shell ? 0.6 : 0.15;
            g.judge = { text: "全部うちあげ！", color: YELLOW, t: 0 };
            syncHud();
          }
        } else {
          // フィナーレ自動打ち上げ
          if (!g.shell && g.finaleQueue.length > 0) {
            g.finaleTimer -= dt;
            if (g.finaleTimer <= 0) {
              const ball = g.finaleQueue.shift();
              if (ball) {
                g.finaleTimer = 0.5;
                const x = 70 + Math.random() * (LW - 140);
                g.shell = {
                  x, y: lh - 66, targetY: 80 + Math.random() * lh * 0.28,
                  starX: x, ball, vx: 0, finale: true,
                };
                tone(520, 0.3, "sine", 0.06, 1400);
              }
            }
          } else if (!g.shell && g.finaleQueue.length === 0) {
            g.finaleTimer -= dt;
            if (g.finaleTimer <= -0.9) finishGame(g);
          }
        }

        hudTimer -= dt;
        if (hudTimer <= 0) { hudTimer = 0.12; syncHud(); }
      }

      if (canvas && ctx) {
        ctx.setTransform(viewRef.current.scale, 0, 0, viewRef.current.scale, 0, 0);
        draw(ctx, now);
      }
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [draw, duration, explode, finishGame, judgeShell, newOrder, spawnStar, syncHud, t60, tone]);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ro = new ResizeObserver(() => {
      const rect = wrap.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      viewRef.current = { scale: (rect.width / LW) * dpr, lh: (LW * rect.height) / Math.max(1, rect.width) };
      const g = gameRef.current;
      const lh = viewRef.current.lh;
      if (g.star) g.star.y = Math.min(g.star.y, Math.max(76, lh - 130));
      if (g.shell) {
        g.shell.targetY = Math.min(g.shell.targetY, Math.max(76, lh - 130));
        g.shell.y = Math.min(g.shell.y, lh - 60);
      }
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const autoPause = () => { if (phaseRef.current === "play") setPaused(true); };
    const onVis = () => { if (document.hidden) autoPause(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", autoPause);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("blur", autoPause);
    };
  }, [setPaused]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Escape" || e.code === "KeyP") {
        if (phaseRef.current === "play") setPaused(!pausedRef.current);
        return;
      }
      if (e.repeat) return;
      const tgt = e.target as HTMLElement | null;
      if (tgt?.closest("button, input, select, textarea, a")) return;
      if (e.code === "Space" || e.code === "Enter") {
        e.preventDefault();
        if (pausedRef.current) { setPaused(false); return; }
        if (phaseRef.current === "play") launch();
        else startGame();
      } else if (e.code === "KeyM" && phaseRef.current === "play") {
        supply();
      } else if (/^Digit[1-6]$/.test(e.code) && phaseRef.current === "play") {
        tapBall(Number(e.code.slice(5)) - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [launch, setPaused, startGame, supply, tapBall]);

  // 自己テスト用フック
  useEffect(() => {
    const w = window as unknown as { __hanabi?: unknown };
    w.__hanabi = {
      start: startGame, supply, tapBall, launch, setPaused,
      snapshot: () => {
        const g = gameRef.current;
        return {
          phase: phaseRef.current, score: g.score, hits: g.hits, perfects: g.perfects,
          maxTier: g.maxTier, biggest: g.biggest, timeLeft: Math.round(g.timeLeft * 10) / 10,
          balls: g.balls.map((b) => (b ? { tier: b.tier, bits: b.bits, gold: b.gold, color: colorOf(b) } : null)),
          selected: g.selected, order: g.order?.label ?? null, finale: g.finale, ending: g.ending,
          zukan: zukanRef.current, newFinds: g.newFinds, paused: pausedRef.current,
        };
      },
      perfectLaunch: () => {
        const g = gameRef.current;
        if (g.star) g.cartX = g.star.x;
        launch();
      },
      fillShelf: () => {
        const g = gameRef.current;
        for (let i = 0; i < SLOTS; i++) if (!g.balls[i]) g.balls[i] = makeBall(1, [1, 2, 4][i % 3] ?? 1);
        syncHud();
      },
      ageBalls: (sec: number) => {
        for (const b of gameRef.current.balls) if (b) b.age += sec;
      },
    };
    if (testMode) {
      const timer = setInterval(() => {
        const g = gameRef.current;
        if (phaseRef.current === "title") startGame();
        else if (phaseRef.current === "play" && !g.ending) {
          // 合体できるペアがあれば合体、なければ補給か発射
          let merged = false;
          for (let i = 0; i < SLOTS && !merged; i++) {
            for (let j = i + 1; j < SLOTS; j++) {
              const a = g.balls[i]; const b = g.balls[j];
              if (a && b && a.tier === b.tier && a.tier < 4) { tapBall(i); tapBall(j); merged = true; break; }
            }
          }
          if (!merged) {
            if (g.balls.some((b) => !b) && Math.random() < 0.6) supply();
            else if (g.star && !g.shell) { g.cartX = g.star.x; launch(); }
          }
        }
      }, 420);
      return () => clearInterval(timer);
    }
  }, [launch, setPaused, startGame, supply, syncHud, tapBall, testMode]);

  const best = bestQuery.data?.best ?? null;
  const toggleMute = () => setMuted((m) => { mutedRef.current = !m; return !m; });

  const ballVisual = (b: Ball, size: number) => {
    const cid = colorOf(b);
    const bg = cid === "rainbow"
      ? `conic-gradient(${RAINBOW_HEX.join(",")}, ${RAINBOW_HEX[0]})`
      : COLOR_HEX[cid];
    const crackLife = CRACK_LIFE[b.tier] ?? 0;
    const crackK = crackLife > 0 ? b.age / crackLife : 0;
    return (
      <span className="relative block rounded-full" style={{
        width: size, height: size, background: bg,
        border: `3px solid ${INK}`,
        boxShadow: "inset -4px -6px 0 rgba(35,32,43,0.18)",
      }}>
        <svg viewBox="0 0 24 24" className="absolute inset-0 m-auto" width={size * 0.52} height={size * 0.52} aria-hidden="true">
          <path d="M12 2l2.9 6.3 6.9.8-5.1 4.7 1.4 6.8L12 17.2 5.9 20.6l1.4-6.8L2.2 9.1l6.9-.8z" fill={PAPER} />
        </svg>
        {crackK > 0.45 && (
          <svg viewBox="0 0 40 40" className="absolute inset-0 h-full w-full" aria-hidden="true">
            <path d="M20 2 L16 12 L24 18 L17 27 L22 38" fill="none" stroke={INK} strokeWidth={crackK > 0.75 ? 3 : 2} strokeLinecap="round" />
            {crackK > 0.75 && <path d="M4 16 L14 20 L10 30" fill="none" stroke={INK} strokeWidth="2.4" strokeLinecap="round" />}
          </svg>
        )}
      </span>
    );
  };

  const zukanRow = (compact: boolean) => (
    <div className="flex flex-wrap items-center justify-center gap-1" aria-label="花火図鑑">
      <span className="text-xs font-black">図鑑</span>
      {ZUKAN.map((z) => {
        const got = zukan.includes(z.id);
        return (
          <span key={z.id} className={`whitespace-nowrap rounded-full font-black ${compact ? "px-1.5 py-0.5 text-[11px]" : "px-2 py-0.5 text-xs"}`}
            style={got
              ? { background: z.hex ?? YELLOW, color: z.hex && z.id !== "c-yellow" && z.id !== "c-gold" ? PAPER : INK, border: `2px solid ${INK}` }
              : { background: "transparent", color: "inherit", border: `2px dashed currentColor`, opacity: 0.45 }}>
            {got ? z.label : "？"}
          </span>
        );
      })}
    </div>
  );

  const ladder = (withPoints: boolean) => (
    <div className="flex items-end justify-center gap-1" aria-label="進化の階段">
      {[1, 2, 3, 4, 5, 6].map((tier) => (
        <span key={tier} className="flex items-end gap-1">
          {tier > 1 && <span className="pb-1 text-xs font-black opacity-60">→</span>}
          <span className="flex flex-col items-center gap-0.5">
            {ballVisual({ id: -tier, tier, bits: [1, 3, 6, 5, 7, 7][tier - 1] ?? 1, gold: false, age: 0 }, 14 + tier * 5)}
            <span className="text-[10px] font-black leading-none">{SHAPES[tier]}</span>
            {withPoints && <span className="text-[10px] font-bold leading-none opacity-70">{(POINTS[tier] ?? 0).toLocaleString()}</span>}
          </span>
        </span>
      ))}
    </div>
  );

  return (
    <div
      className="mx-auto flex h-[100dvh] w-full max-w-[430px] flex-col overflow-hidden touch-manipulation"
      style={{ background: PAPER, color: INK }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* HUD */}
      <div className="pt-safe" style={{ background: PAPER, color: INK }}>
        <div className="flex items-center gap-2 px-3 pt-2">
          <div className="relative flex min-w-0 flex-1 items-center gap-x-1">
            <span className="text-2xl font-black tabular-nums" aria-label={`得点 ${hud.score}`}>
              {hud.score.toLocaleString()}
            </span>
            <span className="text-sm font-bold">点</span>
            {hud.combo >= 2 && phase === "play" && (
              <span className="pop-in ml-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-black"
                style={{ background: RED, color: PAPER }} key={hud.combo}>
                {hud.combo}れんぞく！
              </span>
            )}
            {hud.finale && phase === "play" && (
              <span className="wiggle ml-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-black"
                style={{ background: YELLOW, color: INK }}>
                フィナーレ
              </span>
            )}
          </div>
          <div className="rounded-full px-2.5 py-1 text-lg font-black tabular-nums"
            style={{
              background: phase === "play" && hud.time <= 10 ? RED : PAPER, border: `3px solid ${INK}`,
              color: phase === "play" && hud.time <= 10 ? PAPER : INK,
            }}
            aria-label={`のこり ${hud.time}秒`}>
            {phase === "title" ? GAME_SECONDS : hud.time}
            <span className="text-xs">秒</span>
          </div>
          <button type="button" onClick={toggleMute} aria-label={muted ? "音を出す" : "音を消す"}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
            style={{ background: PAPER, color: INK, border: `3px solid ${INK}` }}>
            {muted ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                <path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" stroke="none" />
                <path d="M16 9l6 6M22 9l-6 6" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                <path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" stroke="none" />
                <path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" />
              </svg>
            )}
          </button>
        </div>
        <div className="mx-3 mt-1.5 h-2.5 overflow-hidden rounded-full" style={{ background: "rgba(35,32,43,0.15)" }}>
          <div className="h-full rounded-full transition-[width] duration-150 ease-linear"
            style={{
              width: `${phase === "title" ? 100 : (hud.time / duration) * 100}%`,
              background: phase === "play" && hud.time <= 10 ? RED : YELLOW,
            }} />
        </div>
      </div>

      {/* ステージ */}
      <div ref={wrapRef} className="relative min-h-0 flex-1">
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full"
          role="img" aria-label="夜空のステージ。青い鳥が屋根の上で花火を見ています" />

        {phase === "title" && (
          <div className="absolute inset-0 flex flex-col items-center overflow-hidden px-5 pt-4 [@media(max-height:700px)]:pt-1">
            <h1 className="text-center text-[clamp(34px,8dvh,50px)] font-black leading-[1.08] tracking-wide"
              style={{ color: PAPER, textShadow: `4px 4px 0 ${RED}` }}>
              はなび
              <br />
              うちあげ
            </h1>
            <p className="mt-2 rounded-full px-4 py-1 text-base font-black" style={{ background: YELLOW, color: INK }}>
              育てて、ドカン。
            </p>
            <div className="mt-auto w-full pb-2">
              <div className="mb-2 flex items-stretch justify-center gap-2 text-center">
                {[
                  { label: "合わせる", balls: [{ tier: 1, bits: 1 }, { tier: 1, bits: 2 }] },
                  { label: "育つ", balls: [{ tier: 3, bits: 3 }] },
                  { label: "うちあげる", balls: [{ tier: 5, bits: 7 }] },
                ].map((s) => (
                  <div key={s.label} className="flex w-[104px] flex-col items-center justify-end gap-1 rounded-2xl px-2 py-2"
                    style={{ background: PAPER, color: INK }}>
                    <span className="flex items-end gap-1">
                      {s.balls.map((b, i) => (
                        <span key={i}>{ballVisual({ id: -i, tier: b.tier, bits: b.bits, gold: false, age: 0 }, 20 + b.tier * 5)}</span>
                      ))}
                    </span>
                    <span className="text-sm font-black">{s.label}</span>
                  </div>
                ))}
              </div>
              <div className="rounded-2xl px-2 py-2" style={{ background: PAPER, color: INK }}>
                {ladder(true)}
                <p className="mt-1.5 text-center text-xs font-bold">
                  色も混ざる：赤+黄=橙・黄+青=緑・赤+青=紫・3色=虹
                </p>
                <div className="mt-1.5">{zukanRow(true)}</div>
              </div>
              {best && (
                <p className="mt-1.5 text-center text-sm font-bold">
                  ベスト {best.score.toLocaleString()}点（{best.rank}ランク）
                </p>
              )}
            </div>
          </div>
        )}

        {phase === "play" && paused && (
          <div className="absolute inset-0 z-20 flex items-center justify-center px-6"
            style={{ background: "rgba(35,32,43,0.72)" }}>
            <div className="pop-in w-full max-w-[280px] rounded-3xl p-5 text-center"
              style={{ background: PAPER, color: INK, border: `4px solid ${INK}` }}>
              <p className="text-2xl font-black">いちじていし</p>
              <button type="button" onClick={() => setPaused(false)}
                className="mt-4 w-full rounded-full py-3 text-2xl font-black active:translate-y-1"
                style={{ background: RED, color: PAPER, border: `4px solid ${INK}`, boxShadow: `0 5px 0 ${INK}` }}>
                つづける
              </button>
            </div>
          </div>
        )}

        {phase === "result" && (
          <div className="absolute inset-0 flex overflow-y-auto px-5 py-3">
            <div className="pop-in m-auto w-full max-w-[330px] rounded-3xl p-5 text-center [@media(max-height:700px)]:p-3"
              style={{ background: PAPER, color: INK, border: `4px solid ${INK}` }}>
              <p className="text-lg font-black">できあがり！</p>
              <div className="mt-1 flex items-center justify-center gap-3">
                {ballVisual({ id: -9, tier: result.maxTier, bits: result.biggestBits, gold: result.biggestGold, age: 0 }, 30 + result.maxTier * 7)}
                <div className="text-left">
                  <p className="text-sm font-black">最大の玉</p>
                  <p className="text-base font-black">{result.biggest}</p>
                  <p className="text-4xl font-black leading-none" style={{ color: RED }} aria-label={`${result.rank}ランク`}>
                    {result.rank}<span className="text-base" style={{ color: INK }}>ランク</span>
                  </p>
                </div>
              </div>
              <p className="mt-1 text-base font-black">{RANK_WORD[result.rank]}</p>
              <p className="mt-0.5 text-4xl font-black tabular-nums">
                {result.score.toLocaleString()}<span className="text-lg">点</span>
              </p>
              {result.isNewBest && (
                <p className="pop-in mx-auto mt-1.5 w-fit rounded-full px-3 py-0.5 text-sm font-black"
                  style={{ background: RED, color: PAPER }}>ベスト更新！</p>
              )}
              <div className="mx-auto mt-2 grid max-w-[240px] grid-cols-3 gap-2 text-center">
                <div><p className="text-2xl font-black tabular-nums">{result.maxTier}段</p><p className="text-xs font-bold">最大</p></div>
                <div><p className="text-2xl font-black tabular-nums">{result.hits}</p><p className="text-xs font-bold">あがった玉</p></div>
                <div><p className="text-2xl font-black tabular-nums">{result.perfects}</p><p className="text-xs font-bold">ぴったり</p></div>
              </div>
              {result.newFinds.length > 0 && (
                <p className="mt-2 text-sm font-black" style={{ color: RED }}>
                  新発見：{result.newFinds.join("・")}！
                </p>
              )}
              {best && !result.isNewBest && (
                <p className="mt-1.5 text-sm font-bold">ベスト {best.score.toLocaleString()}点（{best.rank}ランク）</p>
              )}
              {(() => {
                const next = RANK_NEXT[result.rank];
                return (
                  <p className="mt-0.5 text-sm font-black" style={{ color: RED }}>
                    {next
                      ? `あと${(next.at - result.score).toLocaleString()}点で${next.rank}ランク！`
                      : best && !result.isNewBest
                        ? `ベストまであと${Math.max(0, best.score - result.score).toLocaleString()}点`
                        : "最高ランク到達！"}
                  </p>
                );
              })()}
              <div className="mt-2">{zukanRow(true)}</div>
              <button type="button"
                onClick={() => {
                  const text = `はなびうちあげ ${result.score.toLocaleString()}点（${result.rank}ランク）／最大は${result.biggest}。育ててドカン、超えてみて！ #あおまる商店街`;
                  const done = () => setCopied(true);
                  if (navigator.clipboard?.writeText) {
                    navigator.clipboard.writeText(text).then(done).catch(() => {
                      const ta = document.createElement("textarea");
                      ta.value = text; document.body.appendChild(ta); ta.select();
                      try { document.execCommand("copy"); done(); } catch { /* コピー不可でも遊べる */ }
                      ta.remove();
                    });
                  }
                }}
                className="mt-3 rounded-full px-4 py-2 text-sm font-black active:translate-y-0.5"
                style={{ background: BIRD, color: PAPER, border: `3px solid ${INK}` }}>
                {copied ? "コピーしたよ！" : "挑戦状をコピー"}
              </button>
              <p className="mt-2.5 text-xs font-bold">あおまる商店街：わなげ屋 ／ くじびき堂</p>
              {saveFailed && (
                <div className="mt-2">
                  <p className="text-xs font-bold" style={{ color: RED }}>ベストの保存に失敗しました</p>
                  <button type="button" disabled={saveMutation.isPending}
                    onClick={() => { if (savePayloadRef.current) saveRef.current(savePayloadRef.current); }}
                    className="mt-1.5 rounded-full px-4 py-2 text-sm font-black active:translate-y-0.5 disabled:opacity-60"
                    style={{ background: RED, color: PAPER, border: `3px solid ${INK}` }}>
                    {saveMutation.isPending ? "保存中…" : "保存しなおす"}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 棚（置き場6枠）＋操作 */}
      <div className="pb-safe" style={{ background: PAPER, color: INK }}>
        {phase === "play" && (
          <div className="px-3 pt-2">
            <div className="flex min-h-6 items-center gap-2">
              {hud.order ? (
                <span className="pop-in whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-black"
                  style={{ background: hud.order.hex, color: PAPER, border: `2px solid ${INK}` }}
                  aria-label={`注文 ${hud.order.label} で50パーセントボーナス`}>
                  注文「{hud.order.label}」+50%
                </span>
              ) : (
                <span className="text-xs font-black opacity-60">注文まち…</span>
              )}
              <span className="min-w-0 flex-1 truncate text-right text-xs font-black" aria-live="polite">
                {hud.hint}
              </span>
            </div>
            <div className="mt-1 grid grid-cols-6 gap-1.5" role="group" aria-label="花火玉の棚">
              {hud.balls.map((b, i) => {
                const selBall = hud.selected >= 0 ? hud.balls[hud.selected] : null;
                const mergeable = !!(b && selBall && hud.selected !== i && b.tier === selBall.tier && b.tier < MAX_TIER);
                const crackLife = b ? (CRACK_LIFE[b.tier] ?? 0) : 0;
                return (
                  <button key={i} type="button" onClick={() => tapBall(i)}
                    aria-label={b ? `${i + 1}番 ${ballLabel(b)}${hud.selected === i ? "（選択中）" : ""}${mergeable ? "。タップで合体" : ""}` : `${i + 1}番 あき`}
                    aria-pressed={hud.selected === i}
                    className="relative flex h-[74px] flex-col items-center justify-end rounded-2xl pb-1.5 transition-transform"
                    style={{
                      background: hud.selected === i ? "#FFE9A8" : "rgba(35,32,43,0.06)",
                      border: mergeable ? `3px solid ${RED}` : hud.selected === i ? `3px solid ${INK}` : "3px solid transparent",
                      transform: hud.selected === i ? "translateY(-4px)" : undefined,
                    }}>
                    {b ? (
                      <>
                        <span className={mergeable ? "bob block" : "block"}>
                          {ballVisual(b, 20 + b.tier * 6)}
                        </span>
                        <span className="mt-0.5 flex gap-0.5" aria-hidden="true">
                          {Array.from({ length: b.tier }, (_, k) => (
                            <span key={k} className="block h-1.5 w-1.5 rounded-full" style={{ background: INK }} />
                          ))}
                        </span>
                        {crackLife > 0 && (
                          <span className="mt-0.5 block h-1.5 w-10 overflow-hidden rounded-full" style={{ background: "rgba(35,32,43,0.15)" }} aria-hidden="true">
                            <span className="block h-full rounded-full" style={{
                              width: `${Math.max(0, 100 - (b.age / crackLife) * 100)}%`,
                              background: b.age / crackLife > 0.55 ? RED : YELLOW,
                            }} />
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="mb-4 block h-9 w-9 rounded-full" style={{ border: "3px dashed rgba(35,32,43,0.25)" }} aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>
            <div className="mt-1 h-2 rounded-full" style={{ background: "#C98B4B", border: `2px solid ${INK}` }} aria-hidden="true" />
          </div>
        )}

        <div className="px-4 pb-3 pt-2">
          {phase === "title" && (
            <button type="button" onClick={startGame}
              className="w-full rounded-full py-4 text-3xl font-black active:translate-y-1 [@media(max-height:700px)]:py-2.5 [@media(max-height:700px)]:text-2xl"
              style={{ background: RED, color: PAPER, border: `4px solid ${INK}`, boxShadow: `0 6px 0 ${INK}` }}>
              はじめる！
            </button>
          )}
          {phase === "play" && (
            <div className="flex items-stretch gap-2">
              <div className="flex shrink-0 flex-col gap-1.5">
                <button type="button" onClick={() => setPaused(!paused)}
                  aria-label={paused ? "再開する" : "一時停止する"}
                  className="flex flex-1 items-center justify-center rounded-full px-3 active:translate-y-0.5"
                  style={{ background: PAPER, color: INK, border: `3px solid ${INK}` }}>
                  {paused ? (
                    <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4l14 8-14 8z" fill="currentColor" /></svg>
                  ) : (
                    <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="4" width="5" height="16" rx="1.5" fill="currentColor" /><rect x="14" y="4" width="5" height="16" rx="1.5" fill="currentColor" /></svg>
                  )}
                </button>
                <button type="button" onClick={quitToTitle} aria-label="やめてタイトルへ戻る"
                  className="flex flex-1 items-center justify-center rounded-full px-3 text-xs font-black active:translate-y-0.5"
                  style={{ background: PAPER, color: INK, border: `3px solid ${INK}` }}>
                  やめる
                </button>
              </div>
              <button type="button" onClick={supply}
                aria-label={hud.full ? "棚が満杯" : `材料玉をもらう。次は${hud.next[0] ? ballLabel(hud.next[0]) : ""}`}
                className="flex shrink-0 flex-col items-center justify-center gap-0.5 rounded-3xl px-3 py-2 active:translate-y-0.5"
                style={{
                  background: hud.supplyReady ? BIRD : "rgba(35,32,43,0.12)",
                  color: hud.supplyReady ? PAPER : INK,
                  border: `3px solid ${INK}`,
                  opacity: hud.supplyReady ? 1 : 0.65,
                }}>
                <span className="flex items-end gap-1">
                  {hud.next[0] && ballVisual(hud.next[0], 26)}
                  {hud.next[1] && <span className="opacity-50">{ballVisual(hud.next[1], 18)}</span>}
                </span>
                <span className="text-sm font-black leading-none">{hud.full ? "満杯！" : "もらう"}</span>
              </button>
              <button type="button" onClick={launch}
                aria-label={hud.launchPts > 0 ? `花火を打ち上げる。ぴったり${hud.launchPts}点` : "打ち上げる玉がない"}
                className="min-w-0 flex-1 rounded-full py-3 text-2xl font-black leading-tight active:translate-y-1"
                style={{
                  background: hud.canLaunch ? RED : "rgba(35,32,43,0.12)",
                  color: hud.canLaunch ? PAPER : INK,
                  border: `4px solid ${INK}`,
                  boxShadow: `0 5px 0 ${INK}`,
                }}>
                うちあげ！
                {hud.launchPts > 0 && (
                  <span className="block text-xs font-black">ぴったり {hud.launchPts.toLocaleString()}点</span>
                )}
              </button>
            </div>
          )}
          {phase === "result" && (
            <div className="flex gap-3">
              <button type="button" onClick={startGame}
                className="flex-1 rounded-full py-4 text-2xl font-black active:translate-y-1 [@media(max-height:700px)]:py-2.5"
                style={{ background: RED, color: PAPER, border: `4px solid ${INK}`, boxShadow: `0 6px 0 ${INK}` }}>
                もう一回！
              </button>
              <button type="button"
                onClick={() => {
                  if (performance.now() - resultAtRef.current < 600) return;
                  setPhase("title");
                }}
                className="rounded-full px-5 py-4 text-xl font-black active:translate-y-1 [@media(max-height:700px)]:py-2.5"
                style={{ background: PAPER, color: INK, border: `4px solid ${INK}`, boxShadow: `0 6px 0 ${INK}` }}>
                タイトルへ
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
