import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";

/* 型紙: 紙色+墨+鳥青、黄は差し色10%以下 / 枠3〜4px / 角丸12px / 文字12・14・17・22・32
   フック:「ポイは破れる前に使い切れ」— 耐久は有限、破れたら得点で買うか待つかの大きな2択 */
const C = {
  water: "#CDEAF2", // 池は薄く静かな空気（主役は魚とポイ）
  deep: "#7FC8DB",
  ink: "#1E3442",
  paper: "#FFFBEE",
  red: "#E4572E", // あかいさかな・危険・主ボタンだけの小さな面積
  yellow: "#F2C230",
  bird: "#2F7BD1",
} as const;

const GAME_SEC = 60;
const POI_MAX = 100;
const POI_REGEN = 5; // 休んだときだけ少し回復（有限が主役）
const POI_REGEN_WAIT = 1.0; // すくってから回復が始まるまで
const POI_PRICE = 400; // 破れたら新しいポイをこの得点で買える
const WAIT_DURABILITY = 55; // 無料で待つと半分ちょっとのポイ
const SCOOP_COOLDOWN = 0.38;
const MISS_COST = 6;
const TEAR_PENALTY = 2.2; // 待つ場合の交換時間
const COMBO_WINDOW = 3.5;
const FEVER_NEED = 10;
const FEVER_SEC = 6;
const KIN_TTL = 6; // 金の魚は短時間だけ

type FishKind = "ko" | "aka" | "ao" | "kin" | "oo";
type Rank = "S" | "A" | "B" | "C" | "D";
/* 時間波: 0序盤ゆるやか / 1小魚の群れで一息 / 2速い魚 / 3ラスト10秒の大漁 */
type Wave = 0 | 1 | 2 | 3;
function waveOf(elapsed: number): Wave {
  if (elapsed >= 50) return 3;
  if (elapsed >= 32) return 2;
  if (elapsed >= 18) return 1;
  return 0;
}
const WAVE_TARGET: Record<Wave, number> = { 0: 6, 1: 9, 2: 8, 3: 12 };
const WAVE_SPEED: Record<Wave, number> = { 0: 0.85, 1: 0.9, 2: 1.25, 3: 1.15 };

/* リスク波: 大きい魚は高得点だがポイが大きく傷む。小魚は安全 */
const FISH: Record<
  FishKind,
  { label: string; points: number; cost: number; r: number; speed: [number, number]; color: string }
> = {
  ko: { label: "こざかな", points: 50, cost: 3, r: 16, speed: [70, 105], color: C.deep },
  aka: { label: "あかいさかな", points: 100, cost: 8, r: 27, speed: [55, 90], color: C.red },
  ao: { label: "あおいさかな", points: 200, cost: 11, r: 20, speed: [125, 170], color: C.bird },
  oo: { label: "おおきいさかな", points: 300, cost: 30, r: 41, speed: [34, 52], color: C.paper },
  kin: { label: "きんのさかな", points: 500, cost: 18, r: 23, speed: [155, 200], color: C.yellow },
};
const FISH_ORDER: FishKind[] = ["ko", "aka", "ao", "oo", "kin"];

const RANK_AT: { rank: Rank; at: number }[] = [
  { rank: "S", at: 10000 },
  { rank: "A", at: 7500 },
  { rank: "B", at: 5500 },
  { rank: "C", at: 3500 },
  { rank: "D", at: 0 },
];
function rankOf(score: number): Rank {
  return RANK_AT.find((r) => score >= r.at)?.rank ?? "D";
}
function nextRankGap(score: number): { rank: Rank; gap: number } | null {
  const above = [...RANK_AT].reverse().find((r) => score < r.at);
  return above ? { rank: above.rank, gap: above.at - score } : null;
}

function pickKind(rand: () => number, wave: Wave, fever: boolean): FishKind {
  const x = rand();
  if (wave === 0) {
    // 序盤はゆるやか：あか中心、大きい魚はたまに、金はまだ出ない
    if (x < 0.1) return "oo";
    if (x < 0.35) return "ao";
    if (x < 0.5) return "ko";
    return "aka";
  }
  if (wave === 1) {
    // ほっと一息：小魚の群れ
    if (x < 0.55) return "ko";
    if (x < 0.8) return "aka";
    if (x < 0.95) return "ao";
    return "oo";
  }
  const kinW = fever ? 0.1 : wave === 3 ? 0.05 : 0.03;
  if (x < kinW) return "kin";
  if (x < kinW + 0.18) return "oo";
  if (x < kinW + 0.55) return "ao";
  if (x < kinW + 0.8) return "aka";
  return "ko";
}

/* ---------- 音 ---------- */
let audioCtx: AudioContext | null = null;
let muted = false;
function tone(freq: number, dur: number, type: OscillatorType, vol: number, slideTo?: number, delay = 0) {
  if (muted) return;
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    const t0 = audioCtx.currentTime + delay;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t0);
    osc.stop(t0 + dur);
  } catch {
    /* 音が出なくても遊べる */
  }
}
const sfx = {
  catchFish: () => tone(620, 0.14, "sine", 0.16, 1020),
  kin: () => [880, 1174, 1568].forEach((f, i) => tone(f, 0.16, "triangle", 0.14, undefined, i * 0.07)),
  miss: () => tone(300, 0.18, "sine", 0.1, 130),
  tear: () => tone(420, 0.45, "sawtooth", 0.08, 80),
  buy: () => [1046, 1318].forEach((f, i) => tone(f, 0.14, "triangle", 0.14, undefined, i * 0.08)),
  school: () => [784, 988].forEach((f, i) => tone(f, 0.14, "sine", 0.12, undefined, i * 0.09)),
  fever: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.18, "triangle", 0.15, undefined, i * 0.09)),
  start: () => tone(784, 0.2, "triangle", 0.15, 1046),
  finish: () => [659, 784, 1046].forEach((f, i) => tone(f, 0.28, "triangle", 0.15, undefined, i * 0.14)),
};

/* ---------- 絵: 青い鳥あおまる ---------- */
function Bird({ size = 72, mood = "normal" }: { size?: number; mood?: "normal" | "fever" | "sad" | "wet" }) {
  const wet = mood === "wet";
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" className={mood === "fever" ? "anim-dance" : wet ? "" : "anim-bob"}>
      <ellipse cx="50" cy="56" rx="34" ry="32" fill={wet ? C.deep : C.bird} stroke={C.ink} strokeWidth="4" />
      <ellipse cx="50" cy="68" rx="19" ry="16" fill={C.paper} />
      <path d={wet ? "M22 58 Q8 74 22 82 Q30 72 30 60 Z" : "M22 52 Q6 62 20 76 Q30 68 30 56 Z"} fill={wet ? C.deep : C.bird} stroke={C.ink} strokeWidth="4" strokeLinejoin="round" />
      <path d={wet ? "M78 58 Q92 74 78 82 Q70 72 70 60 Z" : "M78 52 Q94 62 80 76 Q70 68 70 56 Z"} fill={wet ? C.deep : C.bird} stroke={C.ink} strokeWidth="4" strokeLinejoin="round" />
      <path d={wet ? "M42 27 Q50 20 58 25 Q50 26 50 30 Z" : "M42 26 Q46 12 56 16 Q50 22 52 28 Z"} fill={wet ? C.deep : C.bird} stroke={C.ink} strokeWidth="4" strokeLinejoin="round" />
      {mood === "sad" ? (
        <>
          <path d="M34 44 l8 8 M42 44 l-8 8" stroke={C.ink} strokeWidth="4" strokeLinecap="round" />
          <path d="M58 44 l8 8 M66 44 l-8 8" stroke={C.ink} strokeWidth="4" strokeLinecap="round" />
        </>
      ) : wet ? (
        <>
          {/* びしょ濡れ：半目＋しずく */}
          <path d="M33 48 q5 4 10 0 M57 48 q5 4 10 0" fill="none" stroke={C.ink} strokeWidth="4" strokeLinecap="round" />
          <path d="M18 34 q4 7 0 10 q-4 -3 0 -10 M84 30 q4 7 0 10 q-4 -3 0 -10 M50 92 q4 6 0 8 q-4 -2 0 -8" fill={C.deep} stroke={C.ink} strokeWidth="2.5" strokeLinejoin="round" />
        </>
      ) : (
        <>
          <circle cx="38" cy="48" r="4.5" fill={C.ink} />
          <circle cx="62" cy="48" r="4.5" fill={C.ink} />
        </>
      )}
      <path d="M43 56 L57 56 L50 66 Z" fill={C.yellow} stroke={C.ink} strokeWidth="3.5" strokeLinejoin="round" />
      <circle cx="29" cy="58" r="5" fill={C.red} opacity="0.75" />
      <circle cx="71" cy="58" r="5" fill={C.red} opacity="0.75" />
      <path d="M40 88 v6 M34 94 h12 M60 88 v6 M54 94 h12" stroke={C.yellow} strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

/* ---------- 絵: さかな・ポイ（アイコン用） ---------- */
function FishIcon({ color, size = 56, spots = false }: { color: string; size?: number; spots?: boolean }) {
  return (
    <svg width={size} height={size * 0.72} viewBox="0 0 100 72" aria-hidden="true">
      <path d="M28 36 L6 16 Q14 36 6 56 Z" fill={color} stroke={C.ink} strokeWidth="4" strokeLinejoin="round" />
      <ellipse cx="58" cy="36" rx="36" ry="24" fill={color} stroke={C.ink} strokeWidth="4" />
      {spots && (
        <>
          <circle cx="48" cy="28" r="7" fill={C.red} />
          <circle cx="66" cy="44" r="6" fill={C.red} />
        </>
      )}
      <circle cx="76" cy="30" r="6" fill={C.paper} stroke={C.ink} strokeWidth="3" />
      <circle cx="78" cy="30" r="3" fill={C.ink} />
    </svg>
  );
}

function PoiIcon({ size = 44, torn = false, cracks = 0 }: { size?: number; torn?: boolean; cracks?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <line x1="62" y1="62" x2="94" y2="94" stroke={C.ink} strokeWidth="9" strokeLinecap="round" />
      <circle cx="42" cy="42" r="34" fill={C.paper} fillOpacity="0.85" stroke={C.ink} strokeWidth="5" />
      {torn && <path d="M14 30 L34 44 L26 56 L48 66 L40 78" fill="none" stroke={C.red} strokeWidth="5" strokeLinejoin="round" />}
      {cracks >= 1 && <path d="M24 24 L38 38" stroke={C.ink} strokeWidth="3" strokeLinecap="round" opacity="0.55" />}
      {cracks >= 2 && <path d="M58 20 L48 36 L58 46" fill="none" stroke={C.ink} strokeWidth="3" strokeLinejoin="round" opacity="0.55" />}
      {cracks >= 3 && <path d="M22 58 L36 52 L44 64" fill="none" stroke={C.ink} strokeWidth="3" strokeLinejoin="round" opacity="0.55" />}
    </svg>
  );
}

/* ---------- canvas 描画 ---------- */
interface Fish {
  id: number;
  kind: FishKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
  turn: number;
  flee: number;
  ttl: number; // 金の魚だけ有限（それ以外は Infinity）
}
interface Particle { x: number; y: number; vx: number; vy: number; t: number; color: string; r: number }
interface FloatText { x: number; y: number; t: number; text: string; color: string }
interface Ripple { x: number; y: number; t: number }

function drawFish(ctx: CanvasRenderingContext2D, f: Fish, now: number) {
  const spec = FISH[f.kind];
  const angle = Math.atan2(f.vy, f.vx);
  const wag = Math.sin(now * 9 + f.phase) * 0.35;
  ctx.save();
  ctx.translate(f.x, f.y);
  ctx.rotate(angle);
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = C.ink;
  ctx.lineJoin = "round";
  // しっぽ
  ctx.beginPath();
  ctx.moveTo(-spec.r * 0.8, 0);
  ctx.lineTo(-spec.r * 1.45, -spec.r * 0.62 + wag * spec.r * 0.5);
  ctx.quadraticCurveTo(-spec.r * 1.15, wag * spec.r * 0.4, -spec.r * 1.45, spec.r * 0.62 + wag * spec.r * 0.5);
  ctx.closePath();
  ctx.fillStyle = spec.color;
  ctx.fill();
  ctx.stroke();
  // 体
  ctx.beginPath();
  ctx.ellipse(0, 0, spec.r, spec.r * 0.64, 0, 0, Math.PI * 2);
  ctx.fillStyle = spec.color;
  ctx.fill();
  ctx.stroke();
  if (f.kind === "oo") {
    ctx.fillStyle = C.red;
    ctx.beginPath(); ctx.arc(-spec.r * 0.25, -spec.r * 0.2, spec.r * 0.22, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(spec.r * 0.3, spec.r * 0.28, spec.r * 0.18, 0, Math.PI * 2); ctx.fill();
  }
  // ひれ
  ctx.beginPath();
  ctx.ellipse(-spec.r * 0.05, spec.r * 0.3, spec.r * 0.3, spec.r * 0.16, 0.6, 0, Math.PI * 2);
  ctx.fillStyle = spec.color;
  ctx.fill();
  ctx.stroke();
  // 目
  ctx.beginPath();
  ctx.arc(spec.r * 0.52, -spec.r * 0.18, spec.r * 0.2, 0, Math.PI * 2);
  ctx.fillStyle = C.paper;
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(spec.r * 0.58, -spec.r * 0.18, spec.r * 0.1, 0, Math.PI * 2);
  ctx.fillStyle = C.ink;
  ctx.fill();
  ctx.restore();
}

function drawPoi(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  durability: number,
  torn: boolean,
) {
  const r = 46 * scale;
  ctx.save();
  ctx.translate(x, y);
  ctx.lineCap = "round";
  // 柄
  ctx.beginPath();
  ctx.moveTo(r * 0.68, r * 0.68);
  ctx.lineTo(r * 1.65, r * 1.65);
  ctx.strokeStyle = C.ink;
  ctx.lineWidth = 9 * scale;
  ctx.stroke();
  // 紙
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,251,238,0.65)";
  ctx.fill();
  ctx.strokeStyle = C.ink;
  ctx.lineWidth = 5 * scale;
  ctx.stroke();
  if (torn) {
    ctx.beginPath();
    ctx.moveTo(-r * 0.8, -r * 0.35);
    ctx.lineTo(-r * 0.25, 0);
    ctx.lineTo(-r * 0.5, r * 0.4);
    ctx.lineTo(r * 0.15, r * 0.65);
    ctx.strokeStyle = C.red;
    ctx.lineWidth = 5 * scale;
    ctx.lineJoin = "round";
    ctx.stroke();
  } else {
    ctx.strokeStyle = "rgba(30,52,66,0.55)";
    ctx.lineWidth = 3 * scale;
    if (durability < 72) {
      ctx.beginPath(); ctx.moveTo(-r * 0.55, -r * 0.55); ctx.lineTo(-r * 0.15, -r * 0.15); ctx.stroke();
    }
    if (durability < 48) {
      ctx.beginPath(); ctx.moveTo(r * 0.45, -r * 0.65); ctx.lineTo(r * 0.15, -r * 0.2); ctx.lineTo(r * 0.45, r * 0.1); ctx.stroke();
    }
    if (durability < 28) {
      ctx.beginPath(); ctx.moveTo(-r * 0.65, r * 0.45); ctx.lineTo(-r * 0.25, r * 0.25); ctx.lineTo(0, r * 0.6); ctx.stroke();
    }
  }
  ctx.restore();
}

function drawPondBase(ctx: CanvasRenderingContext2D, w: number, h: number, now: number) {
  // 背景は薄く静かな空気：主役の魚・ポイ・演出に濃さを使う
  ctx.fillStyle = C.water;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "rgba(47,123,209,0.10)";
  const blobs: [number, number, number][] = [
    [0.16, 0.2, 62], [0.82, 0.14, 48], [0.62, 0.55, 74], [0.2, 0.78, 56], [0.88, 0.84, 66],
  ];
  for (const [bx, by, br] of blobs) {
    ctx.beginPath();
    ctx.ellipse(bx * w, by * h, br, br * 0.55, 0.4, 0, Math.PI * 2);
    ctx.fill();
  }
  // あわ
  ctx.fillStyle = "rgba(255,251,238,0.55)";
  for (let i = 0; i < 10; i++) {
    const bx = ((i * 137.5) % 100) / 100 * w;
    const by = ((i * 89.3 + now * 14) % 100) / 100 * h;
    ctx.beginPath();
    ctx.arc(bx, h - by, 3 + (i % 3) * 2, 0, Math.PI * 2);
    ctx.fill();
  }
}

/* タップ座標を canvas の論理座標へ変換（表示サイズとずれた瞬間・ステージ外でも当たる） */
function pointerPos(
  clientX: number,
  clientY: number,
  el: HTMLCanvasElement,
  size: { w: number; h: number },
): { x: number; y: number } {
  const rect = el.getBoundingClientRect();
  const sx = rect.width > 0 ? size.w / rect.width : 1;
  const sy = rect.height > 0 ? size.h / rect.height : 1;
  return {
    x: Math.min(Math.max((clientX - rect.left) * sx, 0), size.w),
    y: Math.min(Math.max((clientY - rect.top) * sy, 0), size.h),
  };
}

const canvasStyle = (size: { w: number; h: number }): React.CSSProperties => ({
  width: size.w,
  height: size.h,
  display: "block",
  // 池の上ではスクロール・引っ張り更新・ダブルタップズームに横取りさせない
  touchAction: "none",
  userSelect: "none",
  WebkitUserSelect: "none",
  WebkitTouchCallout: "none",
  cursor: "pointer",
});

function useCanvasSize(ref: React.RefObject<HTMLDivElement | null>) {
  const [size, setSize] = useState({ w: 358, h: 420 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) setSize({ w: rect.width, h: rect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

function setupCanvas(canvas: HTMLCanvasElement, w: number, h: number) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext("2d");
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

let fishSeq = 0;
function spawnFish(w: number, h: number, wave: Wave, fever: boolean, kind?: FishKind): Fish {
  const k = kind ?? pickKind(Math.random, wave, fever);
  const spec = FISH[k];
  const fromLeft = Math.random() < 0.5;
  const speed = spec.speed[0] + Math.random() * (spec.speed[1] - spec.speed[0]);
  const dir = fromLeft ? 1 : -1;
  return {
    id: ++fishSeq,
    kind: k,
    x: fromLeft ? -spec.r - 6 : w + spec.r + 6,
    y: 50 + Math.random() * Math.max(60, h - 110),
    vx: dir * speed,
    vy: (Math.random() - 0.5) * speed * 0.5,
    phase: Math.random() * Math.PI * 2,
    turn: 1 + Math.random() * 2.5,
    flee: 0,
    ttl: k === "kin" ? KIN_TTL : Infinity,
  };
}

function updateFish(f: Fish, dt: number, w: number, h: number, now: number, speedMul = 1) {
  const spec = FISH[f.kind];
  f.turn -= dt;
  if (f.turn <= 0) {
    f.turn = 1 + Math.random() * 2.5;
    const ang = Math.atan2(f.vy, f.vx) + (Math.random() - 0.5) * 0.9;
    const sp = Math.hypot(f.vx, f.vy);
    f.vx = Math.cos(ang) * sp;
    f.vy = Math.sin(ang) * sp;
  }
  const boost = (1 + f.flee * 1.6) * speedMul;
  f.flee = Math.max(0, f.flee - dt * 1.4);
  f.x += f.vx * boost * dt;
  f.y += f.vy * boost * dt + Math.sin(f.phase + now * 2.4) * 14 * dt;
  const m = spec.r + 4;
  if (f.x < m && f.vx < 0) f.vx = Math.abs(f.vx);
  if (f.x > w - m && f.vx > 0) f.vx = -Math.abs(f.vx);
  if (f.y < m + 8 && f.vy < 0) f.vy = Math.abs(f.vy);
  if (f.y > h - m - 8 && f.vy > 0) f.vy = -Math.abs(f.vy);
  f.x = Math.min(Math.max(f.x, m), Math.max(m, w - m));
  f.y = Math.min(Math.max(f.y, m + 8), Math.max(m + 8, h - m - 8));
}

/* ---------- 自己テスト（ボットで60秒を回す） ---------- */
function runSelfTest(): { ok: boolean; score: number; rank: Rank; caught: number; tears: number } {
  let seed = 20261216;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  let t = 0;
  let durability = POI_MAX;
  let regenWait = 0;
  let score = 0;
  let caught = 0;
  let tears = 0;
  let combo = 0;
  let comboTimer = 0;
  let feverMeter = 0;
  let feverTime = 0;
  let tornTime = 0;
  // 破れたら大きな2択：残りが多く買えるなら買う、終盤・点が足りなければ待つ
  const onTear = () => {
    tears++;
    combo = 0;
    if (score >= POI_PRICE && GAME_SEC - t > 15) {
      score -= POI_PRICE;
      durability = POI_MAX;
    } else {
      tornTime = TEAR_PENALTY;
    }
  };
  while (t < GAME_SEC) {
    const dt = 0.1;
    t += dt;
    if (feverTime > 0) feverTime -= dt;
    if (comboTimer > 0) {
      comboTimer -= dt;
      if (comboTimer <= 0) combo = 0;
    }
    if (tornTime > 0) {
      tornTime -= dt;
      if (tornTime <= 0) durability = WAIT_DURABILITY;
      continue;
    }
    if (regenWait > 0) regenWait -= dt;
    else durability = Math.min(POI_MAX, durability + POI_REGEN * dt);
    // ボット: 0.7秒ごとに1回ねらう。弱ったポイでは大きい魚を避ける（リスク判断）
    if (Math.round(t * 10) % 7 !== 0) continue;
    let kind = pickKind(rand, waveOf(t), feverTime > 0);
    if (feverTime <= 0 && kind === "oo" && durability < 45) kind = "ko";
    const spec = FISH[kind];
    if (rand() < 0.15) {
      combo = 0;
      if (feverTime <= 0) {
        durability -= MISS_COST;
        regenWait = POI_REGEN_WAIT;
        if (durability <= 0) onTear();
      }
      continue;
    }
    caught++;
    combo++;
    comboTimer = COMBO_WINDOW;
    score += spec.points * (feverTime > 0 ? 2 : 1);
    if (feverTime <= 0) {
      durability -= spec.cost;
      regenWait = POI_REGEN_WAIT;
      feverMeter++;
      if (feverMeter >= FEVER_NEED) {
        feverMeter = 0;
        feverTime = FEVER_SEC;
      }
      // 使い切ってから破れる（最後の1匹はすくえる）
      if (durability <= 0) onTear();
    }
  }
  const rank = rankOf(score);
  const ok =
    caught > 15 && score > 2000 && tears >= 1 &&
    rankOf(10000) === "S" && rankOf(0) === "D" &&
    nextRankGap(9900)?.gap === 100 &&
    FISH.oo.cost > FISH.aka.cost * 3 && FISH.ko.cost < FISH.aka.cost &&
    FISH.kin.points > FISH.oo.points &&
    waveOf(5) === 0 && waveOf(20) === 1 && waveOf(40) === 2 && waveOf(55) === 3 &&
    WAVE_TARGET[3] > WAVE_TARGET[0];
  return { ok, score, rank, caught, tears };
}

/* ---------- タイトルの池 ---------- */
function TitlePond() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // 開始直後から矢印キー＋スペースで遊べるよう、池にフォーカスを移す
  useEffect(() => {
    const id = requestAnimationFrame(() => canvasRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, []);
  const size = useCanvasSize(wrapRef);
  const stateRef = useRef<{ fish: Fish[]; ripples: Ripple[]; nowSec: number }>({ fish: [], ripples: [], nowSec: 0 });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = setupCanvas(canvas, size.w, size.h);
    if (!ctx) return;
    const st = stateRef.current;
    if (st.fish.length === 0) {
      const kinds: FishKind[] = ["aka", "ao", "oo", "ko", "ko"];
      st.fish = kinds.map((k) => {
        const f = spawnFish(size.w, size.h, 0, false, k);
        f.x = 50 + Math.random() * Math.max(60, size.w - 100);
        return f;
      });
    }
    let raf = 0;
    let last = 0;
    const tick = (ts: number) => {
      const dt = last === 0 ? 0 : Math.min(0.05, (ts - last) / 1000);
      last = ts;
      const now = ts / 1000;
      st.nowSec = now;
      drawPondBase(ctx, size.w, size.h, now);
      st.ripples = st.ripples.filter((r) => now - r.t < 0.9);
      for (const r of st.ripples) {
        const p = (now - r.t) / 0.9;
        ctx.beginPath();
        ctx.arc(r.x, r.y, 8 + p * 44, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(47,123,209,${0.65 * (1 - p)})`;
        ctx.lineWidth = 4;
        ctx.stroke();
      }
      for (const f of st.fish) {
        updateFish(f, dt, size.w, size.h, now);
        drawFish(ctx, f, now);
      }
      // ポイがゆらゆら
      const px = size.w * 0.72;
      const py = size.h * 0.34 + Math.sin(now * 1.6) * 8;
      drawPoi(ctx, px, py, 0.95, 100, false);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [size]);

  return (
    <div
      ref={wrapRef}
      className="relative h-full w-full overflow-hidden"
      style={{ borderRadius: 12, border: `4px solid ${C.ink}` }}
    >
      <canvas
        ref={canvasRef}
        style={canvasStyle(size)}
        aria-label="泳ぐさかなの池。タップすると波紋が出ます"
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          e.preventDefault();
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 取れなくてもタップは効く */ }
          const { x, y } = pointerPos(e.clientX, e.clientY, e.currentTarget, size);
          stateRef.current.ripples.push({ x, y, t: stateRef.current.nowSec });
          for (const f of stateRef.current.fish) {
            if (Math.hypot(f.x - x, f.y - y) < 110) {
              f.flee = 1;
              f.vx = (f.x < x ? -1 : 1) * Math.abs(f.vx);
            }
          }
          sfx.miss();
        }}
        onPointerMove={(e) => {
          if (e.buttons === 0) return;
          const { x, y } = pointerPos(e.clientX, e.clientY, e.currentTarget, size);
          const last = stateRef.current.ripples[stateRef.current.ripples.length - 1];
          if (!last || Math.hypot(last.x - x, last.y - y) > 56) {
            stateRef.current.ripples.push({ x, y, t: stateRef.current.nowSec });
          }
        }}
      />
      <div className="pointer-events-none absolute left-2 top-1">
        <Bird size={76} />
      </div>
    </div>
  );
}

/* ---------- ゲーム画面 ---------- */
interface GameResult {
  score: number;
  caught: number;
  maxCombo: number;
  rank: Rank;
  counts: Record<FishKind, number>;
  tears: number;
}
interface Hud {
  timeLeft: number;
  score: number;
  combo: number;
  durability: number;
  fever: boolean;
  feverMeter: number;
  torn: boolean;
  choice: boolean; // 破れた直後の大きな2択（時計は止まる）
  wave: Wave;
  cheer: string;
  banner: string;
}

const CHEERS = ["いけー！", "その調子！", "ねらって、すくって！", "いい手つき！"];

function GameScreen({
  onFinish,
  onQuit,
  soundOn,
  onToggleSound,
}: {
  onFinish: (r: GameResult) => void;
  onQuit: () => void;
  soundOn: boolean;
  onToggleSound: () => void;
}) {
  const [confirmQuit, setConfirmQuit] = useState(false);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const quitPausedRef = useRef(false);
  const confirmAtRef = useRef(0);
  const setPause = useCallback((v: boolean) => {
    pausedRef.current = v;
    setPaused(v);
  }, []);
  useEffect(() => {
    if (!confirmQuit) return;
    const id = window.setTimeout(() => {
      setConfirmQuit(false);
      if (quitPausedRef.current) {
        quitPausedRef.current = false;
        setPause(false);
      }
    }, 6000);
    return () => window.clearTimeout(id);
  }, [confirmQuit, setPause]);
  // タブ非表示・画面を離れたら一時停止（タイマーを進めない）。戻ったらボタンで再開
  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === "hidden") setPause(true);
    };
    const onPageHide = () => setPause(true);
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [setPause]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const size = useCanvasSize(wrapRef);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const [hud, setHud] = useState<Hud>({
    timeLeft: GAME_SEC, score: 0, combo: 0, durability: POI_MAX,
    fever: false, feverMeter: 0, torn: false, choice: false, wave: 0, cheer: "いけー！", banner: "よーい…",
  });

  const g = useRef({
    phase: "count" as "count" | "play" | "done",
    countT: 0.9,
    doneT: 0,
    nowSec: 0,
    timeLeft: GAME_SEC,
    score: 0,
    caught: 0,
    combo: 0,
    maxCombo: 0,
    comboTimer: 0,
    durability: POI_MAX,
    regenWait: 0,
    feverMeter: 0,
    feverTime: 0,
    tornTime: 0,
    cooldown: 0,
    fish: [] as Fish[],
    particles: [] as Particle[],
    floats: [] as FloatText[],
    ripples: [] as Ripple[],
    poi: { x: 0, y: 0, t: -9, torn: false },
    cursor: { x: 0, y: 0, show: false },
    cheerIdx: 0,
    cheerTimer: 0,
    counts: { ko: 0, aka: 0, ao: 0, oo: 0, kin: 0 } as Record<FishKind, number>,
    tears: 0,
    choice: false,
    spawnTimer: 0,
    bannerText: "",
    bannerUntil: -9,
    // 驚き波の予約：小魚の群れ・金の魚・一斉方向転換・大漁
    events: { school: false, kin1: false, turn1: false, kin2: false, turn2: false, daigyo: false },
    finished: false,
    // クールダウン直前のタップを1回だけ覚えて、明けたらすぐすくう（高速タップの取りこぼし防止）
    queued: null as { x: number; y: number; until: number } | null,
    // 押している指ごと（pointerId → 最後にすくった位置）。二本指・置き直し・ステージ外でも追う
    pointers: new Map<number, { x: number; y: number }>(),
  });

  const scoop = useCallback((x: number, y: number) => {
    const s = g.current;
    const now = s.nowSec;
    if (pausedRef.current || s.choice) return;
    // すくえない場面でも無反応にしない：波紋と理由を返す
    if (s.phase === "done") return;
    if (s.phase === "count") {
      s.ripples.push({ x, y, t: now });
      return;
    }
    if (s.cooldown > 0) {
      // 明け際のタップは捨てずに予約（古い予約は上書き、長押しでは増えない）
      if (s.cooldown <= 0.2) s.queued = { x, y, until: now + 0.3 };
      s.ripples.push({ x, y, t: now });
      return;
    }
    if (s.tornTime > 0) {
      s.ripples.push({ x, y, t: now });
      const lastFloat = s.floats[s.floats.length - 1];
      if (!lastFloat || lastFloat.text !== "交換中…" || now - lastFloat.t > 0.6) {
        s.floats.push({ x, y: y - 40, t: now, text: "交換中…", color: C.ink });
      }
      return;
    }
    s.cooldown = SCOOP_COOLDOWN;
    s.poi = { x, y, t: now, torn: false };
    s.ripples.push({ x, y, t: now });
    const fever = s.feverTime > 0;
    // いちばん近いさかな
    let target: Fish | null = null;
    let bestDist = Infinity;
    for (const f of s.fish) {
      const d = Math.hypot(f.x - x, f.y - y);
      if (d < Math.max(FISH[f.kind].r + 18, 44) && d < bestDist) {
        bestDist = d;
        target = f;
      }
    }
    const cost = target ? FISH[target.kind].cost : MISS_COST;
    if (!target) {
      s.combo = 0;
      s.comboTimer = 0;
      for (const f of s.fish) {
        if (Math.hypot(f.x - x, f.y - y) < 120) {
          f.flee = 1;
          f.vx = (f.x < x ? -1 : 1) * Math.abs(f.vx);
        }
      }
      sfx.miss();
    } else {
      const spec = FISH[target.kind];
      const gained = spec.points * (fever ? 2 : 1);
      s.score += gained;
      s.caught++;
      s.counts[target.kind]++;
      s.combo++;
      s.maxCombo = Math.max(s.maxCombo, s.combo);
      s.comboTimer = COMBO_WINDOW;
      s.fish = s.fish.filter((f) => f.id !== target.id);
      s.floats.push({
        x: target.x, y: target.y - spec.r - 8, t: now,
        text: `+${gained}`, color: target.kind === "kin" ? C.yellow : C.ink,
      });
      // リスクの見える化：大きい魚でポイが大きく傷んだら言葉でも返す
      if (!fever && target.kind === "oo") {
        s.floats.push({ x: target.x, y: target.y + spec.r + 22, t: now, text: "ポイが傷んだ！", color: C.red });
      }
      for (let i = 0; i < 14; i++) {
        const ang = Math.random() * Math.PI * 2;
        const sp = 50 + Math.random() * 130;
        s.particles.push({
          x: target.x, y: target.y,
          vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp - 70,
          t: now, color: i % 3 === 0 ? spec.color : C.deep, r: 3 + Math.random() * 4,
        });
      }
      if (target.kind === "kin") sfx.kin();
      else sfx.catchFish();
      if (!fever) {
        s.feverMeter++;
        if (s.feverMeter >= FEVER_NEED) {
          s.feverMeter = 0;
          s.feverTime = FEVER_SEC;
          s.bannerText = "フィーバー！2ばい";
          s.bannerUntil = now + 1.4;
          sfx.fever();
        }
      }
    }
    // 制限性：耐久は有限。最後の1匹はすくえてから破れる（使い切れ）
    if (!fever) {
      s.durability -= cost;
      s.regenWait = POI_REGEN_WAIT;
      if (s.durability <= 0) {
        s.durability = 0;
        s.poi.torn = true;
        s.tears++;
        s.combo = 0;
        s.comboTimer = 0;
        s.queued = null;
        s.choice = true; // 大きな2択：得点で買う／待つ。選ぶまで時計は止まる
        s.floats.push({ x, y: y - 48, t: now, text: "やぶれた！", color: C.red });
        sfx.tear();
      }
    }
  }, []);

  const choosePoi = useCallback((buy: boolean) => {
    const s = g.current;
    if (!s.choice || pausedRef.current) return;
    if (buy) {
      if (s.score < POI_PRICE) return;
      s.score -= POI_PRICE;
      s.durability = POI_MAX;
      s.poi.torn = false;
      sfx.buy();
    } else {
      s.tornTime = TEAR_PENALTY; // 無料だが交換に時間、戻るポイは半分ちょっと
    }
    s.choice = false;
    canvasRef.current?.focus();
  }, []);

  // キーボード：池にフォーカスが無くても矢印＋スペースで遊べる
  // （ボタンにフォーカスがあるときはボタンのスペース操作を優先）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "BUTTON" || target === canvasRef.current)) return;
      if (e.code === "KeyP" || e.code === "Escape") {
        e.preventDefault();
        if (!e.repeat) setPause(!pausedRef.current);
        return;
      }
      if (pausedRef.current) return;
      const s = g.current;
      const { w, h } = sizeRef.current;
      const step = e.shiftKey ? 56 : 28;
      if (e.code.startsWith("Arrow")) {
        e.preventDefault();
        if (!s.cursor.show) s.cursor = { x: w / 2, y: h / 2, show: true };
        if (e.code === "ArrowLeft") s.cursor.x -= step;
        if (e.code === "ArrowRight") s.cursor.x += step;
        if (e.code === "ArrowUp") s.cursor.y -= step;
        if (e.code === "ArrowDown") s.cursor.y += step;
        s.cursor.x = Math.min(Math.max(s.cursor.x, 0), w);
        s.cursor.y = Math.min(Math.max(s.cursor.y, 0), h);
        return;
      }
      if (e.code === "Space" || e.code === "Enter") {
        e.preventDefault();
        if (e.repeat) return;
        if (s.cursor.show) {
          scoop(s.cursor.x, s.cursor.y);
          return;
        }
        let nearest: Fish | null = null;
        let bd = Infinity;
        for (const f of s.fish) {
          const d = Math.hypot(f.x - w / 2, f.y - h / 2);
          if (d < bd) { bd = d; nearest = f; }
        }
        if (nearest) scoop(nearest.x, nearest.y);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [scoop, setPause]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = setupCanvas(canvas, size.w, size.h);
    if (!ctx) return;
    const s = g.current;
    if (s.fish.length === 0) {
      for (let i = 0; i < WAVE_TARGET[0]; i++) {
        const f = spawnFish(size.w, size.h, 0, false);
        f.x = 50 + Math.random() * Math.max(60, size.w - 100);
        s.fish.push(f);
      }
    }
    let raf = 0;
    let last = 0;
    const tick = (ts: number) => {
      // 一時停止・タブ非表示中は時間を進めない（復帰時の大きなdtも上限で切る）
      const rawDt = last === 0 ? 0 : Math.min(0.05, (ts - last) / 1000);
      last = ts;
      const dt = pausedRef.current ? 0 : rawDt;
      // 破れた2択の間は時計だけ止める（魚は泳ぎ続けるが、読む時間で損しない）
      const playDt = s.choice ? 0 : dt;
      s.nowSec += dt;
      const now = s.nowSec;
      const { w, h } = sizeRef.current;

      if (s.phase === "count") {
        s.countT -= playDt;
        if (s.countT <= 0) {
          s.phase = "play";
          sfx.start();
        }
      } else if (s.phase === "play") {
        s.timeLeft -= playDt;
        if (s.timeLeft <= 0) {
          s.timeLeft = 0;
          s.phase = "done";
          s.doneT = 0.9;
          sfx.finish();
        }
      } else if (s.phase === "done") {
        s.doneT -= playDt;
        if (s.doneT <= 0 && !s.finished) {
          s.finished = true;
          onFinish({
            score: s.score,
            caught: s.caught,
            maxCombo: s.maxCombo,
            rank: rankOf(s.score),
            counts: { ...s.counts },
            tears: s.tears,
          });
        }
      }

      const elapsed = GAME_SEC - s.timeLeft;
      const wave = waveOf(elapsed);
      if (s.phase === "play") {
        s.cooldown = Math.max(0, s.cooldown - playDt);
        if (s.queued && s.cooldown <= 0) {
          const q = s.queued;
          s.queued = null;
          if (now <= q.until && s.tornTime <= 0 && !s.choice) scoop(q.x, q.y);
        }
        if (s.feverTime > 0) s.feverTime -= playDt;
        if (s.comboTimer > 0) {
          s.comboTimer -= playDt;
          if (s.comboTimer <= 0) s.combo = 0;
        }
        if (s.tornTime > 0) {
          s.tornTime -= playDt;
          if (s.tornTime <= 0) s.durability = WAIT_DURABILITY;
        } else if (!s.choice && s.regenWait > 0) {
          s.regenWait -= playDt;
        } else if (!s.choice) {
          s.durability = Math.min(POI_MAX, s.durability + POI_REGEN * playDt);
        }
        s.cheerTimer += playDt;
        if (s.cheerTimer > 6) {
          s.cheerTimer = 0;
          s.cheerIdx = (s.cheerIdx + 1) % CHEERS.length;
        }
        // 驚き波・時間波の予約イベント
        const showBanner = (text: string) => {
          s.bannerText = text;
          s.bannerUntil = now + 1.5;
        };
        if (elapsed >= 19 && !s.events.school) {
          s.events.school = true;
          const fromLeft = Math.random() < 0.5;
          const baseY = h * (0.3 + Math.random() * 0.4);
          for (let i = 0; i < 5; i++) {
            const f = spawnFish(w, h, 1, false, "ko");
            f.x = fromLeft ? 40 + i * 46 : w - 40 - i * 46;
            f.y = Math.min(h - 40, Math.max(40, baseY + (i % 2 === 0 ? -22 : 22)));
            f.vx = (fromLeft ? 1 : -1) * 95;
            f.vy = 0;
            s.fish.push(f);
          }
          showBanner("小魚の群れだ！");
          sfx.school();
        }
        if (elapsed >= 34 && !s.events.kin1) {
          s.events.kin1 = true;
          s.fish.push(spawnFish(w, h, 2, false, "kin"));
          showBanner("金の魚！");
          sfx.kin();
        }
        if (elapsed >= 38 && !s.events.turn1) {
          s.events.turn1 = true;
          for (const f of s.fish) {
            f.vx = -f.vx;
            s.ripples.push({ x: f.x, y: f.y, t: now });
          }
          showBanner("向きが変わった！");
          sfx.school();
        }
        if (elapsed >= 47 && !s.events.kin2) {
          s.events.kin2 = true;
          s.fish.push(spawnFish(w, h, 2, false, "kin"));
          showBanner("また金の魚！");
          sfx.kin();
        }
        if (elapsed >= 50 && !s.events.daigyo) {
          s.events.daigyo = true;
          showBanner("大漁タイム！");
          sfx.fever();
        }
        if (elapsed >= 54 && !s.events.turn2) {
          s.events.turn2 = true;
          for (const f of s.fish) {
            f.vx = -f.vx;
            s.ripples.push({ x: f.x, y: f.y, t: now });
          }
          showBanner("また向きが変わった！");
          sfx.school();
        }
        // 金の魚は短時間で逃げる
        for (const f of s.fish) {
          if (f.ttl !== Infinity) {
            f.ttl -= playDt;
            if (f.ttl <= 0) s.floats.push({ x: f.x, y: f.y - 30, t: now, text: "逃げた…", color: C.ink });
          }
        }
        s.fish = s.fish.filter((f) => f.ttl > 0);
        // 波ごとの匹数まで補充（ラスト10秒は大漁）
        s.spawnTimer -= playDt;
        if (s.fish.length < WAVE_TARGET[wave] && s.spawnTimer <= 0) {
          s.fish.push(spawnFish(w, h, wave, s.feverTime > 0));
          s.spawnTimer = wave === 3 ? 0.18 : 0.35;
        }
      }

      for (const f of s.fish) updateFish(f, dt, w, h, now, WAVE_SPEED[wave]);

      // 描画
      drawPondBase(ctx, w, h, now);
      s.ripples = s.ripples.filter((r) => now - r.t < 0.9);
      for (const r of s.ripples) {
        const p = (now - r.t) / 0.9;
        ctx.beginPath();
        ctx.arc(r.x, r.y, 10 + p * 52, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(47,123,209,${0.7 * (1 - p)})`;
        ctx.lineWidth = 4;
        ctx.stroke();
      }
      for (const f of [...s.fish].sort((a, b) => a.y - b.y)) drawFish(ctx, f, now);

      const poiAge = now - s.poi.t;
      if (s.tornTime > 0 || s.choice) {
        drawPoi(ctx, s.poi.x, s.poi.y, 1, 0, true);
      } else if (poiAge < 0.5) {
        const scale = poiAge < 0.12 ? 0.6 + (poiAge / 0.12) * 0.45 : 1.05 - (poiAge - 0.12) * 0.15;
        ctx.save();
        ctx.globalAlpha = poiAge > 0.38 ? 1 - (poiAge - 0.38) / 0.12 : 1;
        drawPoi(ctx, s.poi.x, s.poi.y, scale, s.durability, false);
        ctx.restore();
      }

      if (s.cursor.show && s.phase === "play") {
        ctx.save();
        ctx.globalAlpha = 0.85;
        drawPoi(ctx, s.cursor.x, s.cursor.y, 0.8, s.durability, s.tornTime > 0 || s.choice);
        ctx.restore();
      }

      s.particles = s.particles.filter((p) => now - p.t < 0.65);
      for (const p of s.particles) {
        const age = now - p.t;
        ctx.beginPath();
        ctx.arc(p.x + p.vx * age, p.y + p.vy * age + 260 * age * age, p.r, 0, Math.PI * 2);
        ctx.fillStyle = p.color;
        ctx.fill();
      }
      s.floats = s.floats.filter((f) => now - f.t < 1);
      ctx.textAlign = "center";
      ctx.font = "800 22px 'Hiragino Maru Gothic ProN','Yu Gothic UI',sans-serif";
      for (const f of s.floats) {
        const age = now - f.t;
        ctx.save();
        ctx.globalAlpha = age > 0.7 ? 1 - (age - 0.7) / 0.3 : 1;
        ctx.lineWidth = 5;
        ctx.strokeStyle = C.ink;
        ctx.strokeText(f.text, f.x, f.y - age * 46);
        ctx.fillStyle = f.color;
        ctx.fillText(f.text, f.x, f.y - age * 46);
        ctx.restore();
      }

      // HUD 同期（変わったときだけ）
      const fever = s.feverTime > 0;
      const cheer = s.choice
        ? "やぶれた〜！"
        : s.tornTime > 0
          ? "交換中…"
          : fever
            ? "フィーバー！2ばい！"
            : wave === 3 && s.phase === "play"
              ? "大漁だー！"
              : s.durability < 28
                ? "ポイ、あぶない！"
                : wave === 1 && s.phase === "play"
                  ? "小魚の群れだ"
                  : s.combo >= 6
                    ? "すごいすごい！"
                    : (CHEERS[s.cheerIdx] ?? CHEERS[0]!);
      const banner =
        s.phase === "count"
          ? "よーい…"
          : s.phase === "done"
            ? "おわり！"
            : now < s.bannerUntil
              ? s.bannerText
              : "";
      setHud((prev) => {
        const next: Hud = {
          timeLeft: Math.ceil(s.timeLeft),
          score: s.score,
          combo: s.combo,
          durability: Math.round(s.durability),
          fever,
          feverMeter: s.feverMeter,
          torn: s.tornTime > 0 || s.choice,
          choice: s.choice,
          wave,
          cheer,
          banner,
        };
        return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
      });

      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // size が変わったら canvas を張り替える
  }, [size, onFinish, scoop]);

  const lowPoi = hud.durability < 28 && !hud.fever;

  return (
    <div className="flex h-full flex-col" style={{ background: C.paper }}>
      {/* HUD */}
      <div className="flex items-end justify-between px-4 pb-1 pt-3">
        <div>
          <div className="text-[12px] leading-none" style={{ color: C.ink }}>のこり</div>
          <div
            className="text-[32px] leading-none tabular-nums"
            style={{ color: hud.timeLeft <= 10 ? C.red : C.ink }}
            aria-label={`のこり${hud.timeLeft}秒`}
          >
            {hud.timeLeft}
            <span className="text-[17px]">秒</span>
          </div>
        </div>
        <div className="flex min-w-[104px] justify-center" aria-live="polite">
          {hud.combo < 2 && hud.wave === 3 && (
            <div
              className="anim-pop px-3 py-1 text-[17px]"
              style={{ background: C.yellow, border: `3px solid ${C.ink}`, borderRadius: 12, color: C.ink }}
            >
              大漁タイム
            </div>
          )}
          {hud.combo >= 2 && (
            <div
              key={hud.combo}
              className="anim-pop px-3 py-1 text-[17px]"
              style={{
                background: hud.combo >= 6 ? C.yellow : C.paper,
                border: `3px solid ${C.ink}`,
                borderRadius: 12,
                color: C.ink,
              }}
            >
              {hud.combo}コンボ
            </div>
          )}
        </div>
        <div className="text-right">
          <div className="text-[12px] leading-none" style={{ color: C.ink }}>スコア</div>
          <div className="text-[32px] leading-none tabular-nums" style={{ color: C.ink }}>
            {hud.score.toLocaleString()}
          </div>
        </div>
      </div>

      {/* ポイ耐久が主役＋フィーバーは小さく */}
      <div className="flex items-center gap-2 px-4 pb-2">
        <PoiIcon size={38} torn={hud.torn} cracks={hud.durability < 28 ? 3 : hud.durability < 48 ? 2 : hud.durability < 72 ? 1 : 0} />
        <div className="shrink-0 leading-none">
          <div className="text-[12px]" style={{ color: C.ink }}>ポイ</div>
          <div
            className="text-[22px] leading-none tabular-nums"
            style={{ color: lowPoi || hud.choice ? C.red : C.ink }}
            aria-label={`ポイの耐久${hud.durability}`}
          >
            {hud.fever ? "∞" : hud.durability}
          </div>
        </div>
        <div
          className="h-[22px] flex-1 overflow-hidden"
          style={{ border: `3px solid ${C.ink}`, borderRadius: 12, background: C.paper }}
          role="meter"
          aria-label="ポイの強さ"
          aria-valuenow={hud.durability}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="h-full"
            style={{
              width: `${hud.fever ? 100 : hud.durability}%`,
              background: hud.fever ? C.yellow : lowPoi ? C.red : C.bird,
              transition: "width 120ms linear",
            }}
          />
        </div>
        <div className="flex gap-[3px]" aria-label={`フィーバーまであと${FEVER_NEED - hud.feverMeter}`}>
          {Array.from({ length: FEVER_NEED }, (_, i) => (
            <span
              key={i}
              className="inline-block h-[10px] w-[10px] rounded-full"
              style={{
                background: hud.fever || i < hud.feverMeter ? C.yellow : C.paper,
                border: `2.5px solid ${C.ink}`,
              }}
            />
          ))}
        </div>
      </div>

      {/* 池 */}
      <div className="relative min-h-0 flex-1 px-3 pb-2">
        <div
          ref={wrapRef}
          className="relative h-full w-full overflow-hidden"
          style={{
            borderRadius: 12,
            border: `4px solid ${hud.fever ? C.yellow : C.ink}`,
            background: C.water,
          }}
        >
          <canvas
            ref={canvasRef}
            tabIndex={0}
            autoFocus
            role="button"
            aria-label="池。さかなをタップしてすくう。矢印キーでポイを動かし、スペースキーですくえます"
            className="focus-visible:outline-[3px] focus-visible:outline-offset-[-3px]"
            style={{ ...canvasStyle(size), outlineColor: C.yellow }}
            onContextMenu={(e) => e.preventDefault()}
            onPointerDown={(e) => {
              e.preventDefault();
              e.currentTarget.focus();
              // 指がステージ外へ出ても追い続ける（離した・キャンセルを取りこぼさない）
              try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 取れなくてもタップは効く */ }
              const { x, y } = pointerPos(e.clientX, e.clientY, e.currentTarget, sizeRef.current);
              g.current.pointers.set(e.pointerId, { x, y });
              g.current.cursor.show = false;
              // pointerdown即判定：高速タップでも遅れない。長押しは1回だけ
              scoop(x, y);
            }}
            onPointerMove={(e) => {
              const s = g.current;
              const tracked = s.pointers.get(e.pointerId);
              if (!tracked) {
                // マウスのホバー：ポイを見せる（指では出ない）
                if (e.pointerType === "mouse" && e.buttons === 0 && !pausedRef.current) {
                  const p = pointerPos(e.clientX, e.clientY, e.currentTarget, sizeRef.current);
                  s.cursor = { x: p.x, y: p.y, show: true };
                }
                return;
              }
              // 高速フリックの途中経路も拾う
              const events = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
              for (const ev of events.length > 0 ? events : [e.nativeEvent]) {
                const p = pointerPos(ev.clientX, ev.clientY, e.currentTarget, sizeRef.current);
                // ドラッグ中はポイを指の上に出し、対象を指で隠さない
                const aimY = e.pointerType === "mouse" ? p.y : Math.max(24, p.y - 64);
                s.cursor = { x: p.x, y: aimY, show: true };
                // なぞり：前回すくった所から離れたら、クールダウン明けに続けてすくう
                if (Math.hypot(p.x - tracked.x, p.y - tracked.y) >= 64 && s.cooldown <= 0) {
                  tracked.x = p.x;
                  tracked.y = p.y;
                  scoop(p.x, aimY);
                }
              }
            }}
            onPointerUp={(e) => {
              const s = g.current;
              const tracked = s.pointers.get(e.pointerId);
              s.pointers.delete(e.pointerId);
              if (s.pointers.size === 0) s.cursor.show = false;
              // フリックの終点：離した位置が前回から離れていれば最後に1回すくう
              if (tracked && s.phase === "play" && s.cooldown <= 0) {
                const p = pointerPos(e.clientX, e.clientY, e.currentTarget, sizeRef.current);
                const aimY = e.pointerType === "mouse" ? p.y : Math.max(24, p.y - 64);
                if (Math.hypot(p.x - tracked.x, p.y - tracked.y) >= 64) scoop(p.x, aimY);
              }
            }}
            onPointerCancel={(e) => {
              g.current.pointers.delete(e.pointerId);
              if (g.current.pointers.size === 0) g.current.cursor.show = false;
            }}
            onPointerLeave={(e) => {
              if (e.pointerType === "mouse" && e.buttons === 0) g.current.cursor.show = false;
            }}
            onKeyDown={(e) => {
              if (e.code === "KeyP" || e.code === "Escape") {
                e.preventDefault();
                if (!e.repeat) setPause(!pausedRef.current);
                return;
              }
              if (pausedRef.current) return;
              const s = g.current;
              const { w, h } = sizeRef.current;
              const step = e.shiftKey ? 56 : 28;
              if (e.code.startsWith("Arrow")) {
                e.preventDefault();
                if (!s.cursor.show) {
                  s.cursor = { x: w / 2, y: h / 2, show: true };
                }
                if (e.code === "ArrowLeft") s.cursor.x -= step;
                if (e.code === "ArrowRight") s.cursor.x += step;
                if (e.code === "ArrowUp") s.cursor.y -= step;
                if (e.code === "ArrowDown") s.cursor.y += step;
                s.cursor.x = Math.min(Math.max(s.cursor.x, 0), w);
                s.cursor.y = Math.min(Math.max(s.cursor.y, 0), h);
                return;
              }
              if (e.code === "Space" || e.code === "Enter") {
                e.preventDefault();
                if (e.repeat) return;
                if (s.cursor.show) {
                  scoop(s.cursor.x, s.cursor.y);
                  return;
                }
                const cx = w / 2;
                const cy = h / 2;
                let nearest: Fish | null = null;
                let bd = Infinity;
                for (const f of s.fish) {
                  const d = Math.hypot(f.x - cx, f.y - cy);
                  if (d < bd) { bd = d; nearest = f; }
                }
                if (nearest) scoop(nearest.x, nearest.y);
              }
            }}
          />
          {/* 青い鳥の応援 */}
          <div aria-hidden="true" className="pointer-events-none absolute right-1 top-1 flex items-start">
            <div
              className="anim-pop mt-2 px-2.5 py-1 text-[14px]"
              key={hud.cheer}
              style={{ background: C.paper, border: `3px solid ${C.ink}`, borderRadius: 12, color: C.ink }}
            >
              {hud.cheer}
            </div>
            <Bird size={56} mood={hud.fever ? "fever" : hud.torn ? "wet" : "normal"} />
          </div>
          {hud.banner && !hud.choice && !paused && (
            <div role="status" className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span
                className="anim-pop px-6 py-2 text-[32px]"
                style={{ background: C.paper, border: `4px solid ${C.ink}`, borderRadius: 12, color: C.ink }}
              >
                {hud.banner}
              </span>
            </div>
          )}
          {hud.choice && !paused && (
            <div
              className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-5"
              style={{ background: "rgba(30,52,66,0.42)" }}
              role="alertdialog"
              aria-label="ポイが破れました。新しいポイを買うか、待つか選んでください"
            >
              <div
                className="anim-pop flex items-center gap-2 px-4 py-2"
                style={{ background: C.paper, border: `4px solid ${C.ink}`, borderRadius: 12 }}
              >
                <Bird size={52} mood="wet" />
                <span className="text-[22px]" style={{ color: C.ink }}>やぶれた！</span>
                <PoiIcon size={44} torn />
              </div>
              <div className="grid w-full max-w-[330px] grid-cols-2 gap-3">
                <button
                  type="button"
                  autoFocus={hud.score >= POI_PRICE}
                  disabled={hud.score < POI_PRICE}
                  onClick={() => choosePoi(true)}
                  className="flex flex-col items-center gap-1 px-2 py-3"
                  style={{
                    background: C.red, color: C.paper, border: `4px solid ${C.ink}`,
                    borderRadius: 12, boxShadow: `0 5px 0 ${C.ink}`,
                  }}
                >
                  <PoiIcon size={40} />
                  <span className="whitespace-nowrap text-[17px] leading-tight">新しいポイ</span>
                  <span className="text-[14px] leading-tight tabular-nums">
                    {hud.score >= POI_PRICE ? `−${POI_PRICE}点・すぐ満タン` : `${POI_PRICE}点いる`}
                  </span>
                </button>
                <button
                  type="button"
                  autoFocus={hud.score < POI_PRICE}
                  onClick={() => choosePoi(false)}
                  className="flex flex-col items-center gap-1 px-2 py-3"
                  style={{
                    background: C.paper, color: C.ink, border: `4px solid ${C.ink}`,
                    borderRadius: 12, boxShadow: `0 5px 0 ${C.ink}`,
                  }}
                >
                  <PoiIcon size={40} cracks={2} />
                  <span className="text-[17px] leading-tight">そのまま待つ</span>
                  <span className="text-[14px] leading-tight tabular-nums">
                    無料・{TEAR_PENALTY}秒で耐久{WAIT_DURABILITY}
                  </span>
                </button>
              </div>
              <span className="text-[12px]" style={{ color: C.paper }}>選ぶまで時計は止まっています</span>
            </div>
          )}
          {paused && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3" style={{ background: "rgba(30,52,66,0.45)" }}>
              <span
                className="anim-pop px-5 py-1.5 text-[22px]"
                style={{ background: C.paper, border: `4px solid ${C.ink}`, borderRadius: 12, color: C.ink }}
                role="status"
              >
                一時停止中
              </span>
              <button
                type="button"
                autoFocus
                onClick={() => {
                  quitPausedRef.current = false;
                  setConfirmQuit(false);
                  setPause(false);
                  canvasRef.current?.focus();
                }}
                className="px-6 py-2.5 text-[17px]"
                style={{
                  background: C.red, color: C.paper, border: `4px solid ${C.ink}`,
                  borderRadius: 12, boxShadow: `0 5px 0 ${C.ink}`,
                }}
              >
                つづける
              </button>
            </div>
          )}
          {hud.torn && !hud.choice && !paused && (
            <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center">
              <span
                className="anim-pop px-4 py-1.5 text-[17px]"
                style={{ background: C.red, border: `3px solid ${C.ink}`, borderRadius: 12, color: C.paper }}
              >
                ポイ交換中…
              </span>
            </div>
          )}
        </div>
      </div>

      {/* 下部操作：いつでも抜けられる・音も切れる */}
      <div className="flex items-center justify-between gap-3 px-4 pb-3">
        <button
          type="button"
          onClick={() => {
            if (confirmQuit) {
              // 二度押しの2回目で即終了しない（確認表示を見てから押せる間隔を空ける）
              if (performance.now() - confirmAtRef.current >= 400) onQuit();
            } else {
              confirmAtRef.current = performance.now();
              setConfirmQuit(true);
              if (!pausedRef.current) {
                quitPausedRef.current = true;
                setPause(true);
              }
            }
          }}
          className="whitespace-nowrap px-3 py-1 text-[14px]"
          style={{
            background: confirmQuit ? C.red : C.paper,
            color: confirmQuit ? C.paper : C.ink,
            border: `3px solid ${C.ink}`,
            borderRadius: 12,
          }}
        >
          {confirmQuit ? "ほんとにやめる？" : "やめる"}
        </button>
        <button
          type="button"
          onClick={() => {
            if (paused) {
              quitPausedRef.current = false;
              setConfirmQuit(false);
              setPause(false);
            } else {
              setPause(true);
            }
          }}
          aria-label={paused ? "ゲームを再開する" : "ゲームを一時停止する"}
          className="whitespace-nowrap px-3 py-1 text-[14px]"
          style={{ background: C.paper, border: `3px solid ${C.ink}`, borderRadius: 12, color: C.ink }}
        >
          {paused ? "つづける" : "とめる"}
        </button>
        <span className="hidden text-[12px] lg:block" style={{ color: C.ink }}>
          タップですくう／矢印キー＋スペース
        </span>
        <button
          type="button"
          onClick={onToggleSound}
          aria-label={soundOn ? "音を消す" : "音を出す"}
          className="whitespace-nowrap px-3 py-1 text-[14px]"
          style={{ background: C.paper, border: `3px solid ${C.ink}`, borderRadius: 12, color: C.ink }}
        >
          おと {soundOn ? "あり" : "なし"}
        </button>
      </div>
    </div>
  );
}

/* ---------- 結果画面 ---------- */
function ResultScreen({
  result,
  best,
  isNewBest,
  saveFailed,
  savePending,
  onRetrySave,
  onRetry,
  onTitle,
}: {
  result: GameResult;
  best: number | null;
  isNewBest: boolean;
  saveFailed: boolean;
  savePending: boolean;
  onRetrySave: () => void;
  onRetry: () => void;
  onTitle: () => void;
}) {
  const [shown, setShown] = useState(0);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  useEffect(() => {
    let t0 = 0;
    let raf = 0;
    const tick = (now: number) => {
      if (t0 === 0) t0 = now;
      const p = Math.min(1, Math.max(0, (now - t0) / 900));
      setShown(Math.max(0, Math.round(result.score * (1 - (1 - p) * (1 - p)))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [result.score]);

  const rankWord: Record<Rank, string> = {
    S: "屋台の名人！",
    A: "すくい上手！",
    B: "なかなかやるね",
    C: "びしょ濡れ…もう少し！",
    D: "びしょ濡れ…ポイと仲良くなろう",
  };
  const gap = nextRankGap(result.score);
  const wet = result.rank === "C" || result.rank === "D" || result.tears >= 3;

  const copyChallenge = async () => {
    const text =
      `さかなすくい ${result.score.toLocaleString()}点・${result.rank}ランク・${result.caught}匹` +
      `（ポイ破れ${result.tears}回）。ポイは破れる前に使い切れ。超えられる？`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      // クリップボードが使えない環境向けの控え
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        setCopied(ok);
        setCopyFailed(!ok);
      } catch {
        setCopyFailed(true);
      }
    }
  };

  return (
    <div className="short-pad flex h-full flex-col items-center overflow-y-auto px-5 pb-5 pt-5" style={{ background: C.paper }}>
      <div className="anim-rise short-bird flex items-center gap-3">
        <Bird size={64} mood={result.rank === "S" || result.rank === "A" ? "fever" : wet ? "wet" : "normal"} />
        <div
          className="px-3 py-1.5 text-[17px]"
          style={{ background: C.paper, border: `3px solid ${C.ink}`, borderRadius: 12, color: C.ink }}
        >
          {rankWord[result.rank]}
        </div>
      </div>

      <div className="mt-3 flex items-center gap-4">
        <div
          className="anim-pop short-rank flex h-[96px] w-[96px] shrink-0 items-center justify-center rounded-full"
          style={{ background: C.yellow, border: `4px solid ${C.ink}`, boxShadow: `0 6px 0 ${C.ink}` }}
          aria-label={`ランク${result.rank}`}
        >
          <span className="text-[32px] leading-none" style={{ color: C.ink }}>{result.rank}</span>
        </div>
        <div>
          <div className="text-[12px]" style={{ color: C.ink }}>スコア</div>
          <div className="short-score text-[32px] leading-tight tabular-nums" style={{ color: C.ink }}>
            {shown.toLocaleString()}
          </div>
          {isNewBest ? (
            <div
              className="anim-pop mt-1 inline-block px-3 py-0.5 text-[14px]"
              style={{ background: C.red, border: `3px solid ${C.ink}`, borderRadius: 12, color: C.paper }}
            >
              ベスト更新！
            </div>
          ) : (
            <div className="mt-1 text-[14px] tabular-nums" style={{ color: C.ink }}>
              {gap ? `あと${gap.gap.toLocaleString()}点で${gap.rank}ランク` : "最高ランク！"}
              {best !== null && `／ベスト${best.toLocaleString()}`}
            </div>
          )}
        </div>
      </div>

      <div className="short-row mt-4 flex w-full max-w-[340px] items-stretch justify-between gap-2">
        <div className="flex-1 px-2 py-2 text-center" style={{ border: `3px solid ${C.ink}`, borderRadius: 12 }}>
          <div className="flex justify-center"><FishIcon color={C.red} size={36} /></div>
          <div className="text-[22px] leading-tight tabular-nums" style={{ color: C.ink }}>{result.caught}匹</div>
          <div className="text-[12px]" style={{ color: C.ink }}>すくった</div>
        </div>
        <div className="flex-1 px-2 py-2 text-center" style={{ border: `3px solid ${C.ink}`, borderRadius: 12 }}>
          <div className="flex h-[26px] items-center justify-center text-[22px]" style={{ color: C.red }}>×{result.maxCombo}</div>
          <div className="text-[22px] leading-tight" style={{ color: C.ink }}>コンボ</div>
          <div className="text-[12px]" style={{ color: C.ink }}>さいだい</div>
        </div>
        <div className="flex-1 px-2 py-2 text-center" style={{ border: `3px solid ${C.ink}`, borderRadius: 12 }}>
          <div className="flex justify-center"><PoiIcon size={26} torn={result.tears > 0} /></div>
          <div className="text-[22px] leading-tight tabular-nums" style={{ color: C.ink }}>{result.tears}回</div>
          <div className="text-[12px]" style={{ color: C.ink }}>ポイ破れ</div>
        </div>
      </div>

      {/* すくった魚の図鑑 */}
      <div className="mt-4 w-full max-w-[340px]">
        <div className="text-[12px]" style={{ color: C.ink }}>さかな図鑑</div>
        <div className="mt-1 grid grid-cols-5 gap-1.5">
          {FISH_ORDER.map((kind) => {
            const spec = FISH[kind];
            const n = result.counts[kind];
            return (
              <div
                key={kind}
                className="flex flex-col items-center px-0.5 py-1.5 text-center"
                style={{
                  border: `3px solid ${C.ink}`, borderRadius: 12,
                  background: kind === "kin" && n > 0 ? C.yellow : C.paper,
                  opacity: n > 0 ? 1 : 0.45,
                }}
                aria-label={`${spec.label} ${n}匹`}
              >
                <FishIcon color={spec.color} size={kind === "oo" ? 46 : 38} spots={kind === "oo"} />
                <div className="text-[12px] leading-tight" style={{ color: C.ink }}>{spec.label.replace("さかな", "")}</div>
                <div className="text-[17px] leading-tight tabular-nums" style={{ color: C.ink }}>
                  {n > 0 ? `${n}匹` : "？"}
                </div>
                <div className="text-[12px] leading-tight tabular-nums" style={{ color: C.ink }}>{spec.points}点</div>
              </div>
            );
          })}
        </div>
      </div>

      {saveFailed && (
        <div className="anim-pop mt-3 flex items-center gap-2" role="alert">
          <span className="text-[14px]" style={{ color: C.red }}>スコアを保存できませんでした</span>
          <button
            type="button"
            onClick={onRetrySave}
            disabled={savePending}
            className="whitespace-nowrap px-3 py-1 text-[14px]"
            style={{ background: C.paper, border: `3px solid ${C.ink}`, borderRadius: 12, color: C.ink }}
          >
            {savePending ? "保存中…" : "保存をもういちど"}
          </button>
        </div>
      )}

      <div className="mt-auto w-full max-w-[340px] pt-4">
        <button
          type="button"
          onClick={() => void copyChallenge()}
          className="w-full py-2 text-[14px]"
          style={{ background: C.paper, color: C.ink, border: `3px solid ${C.ink}`, borderRadius: 12 }}
          aria-live="polite"
        >
          {copied ? "挑戦状をコピーした！" : copyFailed ? "コピーできませんでした（もう一度）" : "挑戦状をコピー"}
        </button>
        <p className="mt-2 text-center text-[12px]" style={{ color: C.ink }}>
          隣の店：ヨーヨーつり ／ つりぼり（あおまる商店街）
        </p>
        <button
          type="button"
          autoFocus
          onClick={onRetry}
          className="short-btn mt-2 w-full py-3 text-[22px]"
          style={{
            background: C.red, color: C.paper, border: `4px solid ${C.ink}`,
            borderRadius: 12, boxShadow: `0 5px 0 ${C.ink}`,
          }}
        >
          もういちど
        </button>
        <button
          type="button"
          onClick={onTitle}
          className="mt-2.5 w-full py-2 text-[17px]"
          style={{
            background: C.paper, color: C.ink, border: `3px solid ${C.ink}`, borderRadius: 12,
          }}
        >
          タイトルへ
        </button>
      </div>
    </div>
  );
}

/* ---------- タイトル画面 ---------- */
function TitleScreen({
  best,
  plays,
  bestError,
  onRetryBest,
  soundOn,
  onToggleSound,
  onStart,
}: {
  best: number | null;
  plays: number;
  bestError: boolean;
  onRetryBest: () => void;
  soundOn: boolean;
  onToggleSound: () => void;
  onStart: () => void;
}) {
  const [test, setTest] = useState<string | null>(null);
  return (
    <div className="short-pad flex h-full flex-col overflow-y-auto px-5 pb-5 pt-5" style={{ background: C.paper }}>
      <div className="flex items-start justify-between">
        <h1 className="short-title whitespace-nowrap text-[32px] font-extrabold leading-none tracking-tight" style={{ color: C.ink }}>
          さかな<span style={{ color: C.red }}>すくい</span>
        </h1>
        <button
          type="button"
          onClick={onToggleSound}
          aria-label={soundOn ? "音を消す" : "音を出す"}
          className="mt-1 shrink-0 whitespace-nowrap px-3 py-1 text-[14px]"
          style={{ background: C.paper, border: `3px solid ${C.ink}`, borderRadius: 12, color: C.ink }}
        >
          おと {soundOn ? "あり" : "なし"}
        </button>
      </div>
      <p className="mt-2 text-[22px] leading-snug" style={{ color: C.ink }}>
        ポイは<span style={{ color: C.red }}>破れる前</span>に使い切れ
      </p>
      <p className="mt-1 text-[14px]" style={{ color: C.ink }}>
        60秒、さかなをタップですくう。耐久が尽きたら、得点で買うか待つか。
      </p>

      <div className="short-pond mt-3 min-h-[150px] flex-1">
        <TitlePond />
      </div>

      {/* あそびかた：絵3手順 */}
      <div className="short-row mt-3 flex justify-between gap-2">
        <div className="flex flex-1 flex-col items-center px-1 py-2" style={{ border: `3px solid ${C.ink}`, borderRadius: 12 }}>
          <FishIcon color={C.red} size={48} />
          <div className="mt-1 text-center text-[12px] leading-snug" style={{ color: C.ink }}>
            さかなをタップ<br />ですくう
          </div>
        </div>
        <div className="flex flex-1 flex-col items-center px-1 py-2" style={{ border: `3px solid ${C.ink}`, borderRadius: 12 }}>
          <div className="flex items-end">
            <FishIcon color={C.paper} size={52} spots />
            <PoiIcon size={30} cracks={3} />
          </div>
          <div className="mt-1 text-center text-[12px] leading-snug" style={{ color: C.ink }}>
            大きい魚は高得点<br />でもポイが傷む
          </div>
        </div>
        <div className="flex flex-1 flex-col items-center px-1 py-2" style={{ border: `3px solid ${C.ink}`, borderRadius: 12 }}>
          <PoiIcon size={40} torn />
          <div className="mt-1 text-center text-[12px] leading-snug" style={{ color: C.ink }}>
            破れたら買うか待つ<br />（買うと{POI_PRICE}点）
          </div>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[12px] tabular-nums" style={{ color: C.ink }}>
        <span className="flex items-center gap-1"><FishIcon color={C.deep} size={26} />50</span>
        <span className="flex items-center gap-1"><FishIcon color={C.red} size={30} />100</span>
        <span className="flex items-center gap-1"><FishIcon color={C.bird} size={30} />200</span>
        <span className="flex items-center gap-1"><FishIcon color={C.paper} size={34} spots />300</span>
        <span className="flex items-center gap-1"><FishIcon color={C.yellow} size={30} />500</span>
        <span>10匹で2ばい・ラスト10秒は大漁</span>
      </div>

      <button
        type="button"
        autoFocus
        onClick={onStart}
        className="short-btn mt-3 w-full shrink-0 py-3.5 text-[22px]"
        style={{
          background: C.red, color: C.paper, border: `4px solid ${C.ink}`,
          borderRadius: 12, boxShadow: `0 5px 0 ${C.ink}`,
        }}
      >
        すくう！
      </button>

      <div className="mt-1 flex items-center justify-between">
        {bestError && best === null ? (
          <button
            type="button"
            onClick={onRetryBest}
            className="px-1 py-1 text-left text-[14px] underline"
            style={{ color: C.red }}
          >
            ベストを読み込めませんでした（タップで再試行）
          </button>
        ) : (
          <div className="text-[14px] tabular-nums" style={{ color: C.ink }}>
            {best !== null ? `ベスト ${best.toLocaleString()}（${plays}回）` : "はじめての挑戦"}
          </div>
        )}
        <button
          type="button"
          className="shrink-0 px-2 py-1 text-[12px] underline"
          style={{ color: C.ink }}
          onClick={() => {
            const r = runSelfTest();
            setTest(
              r.ok
                ? `チェックOK：ボット${r.caught}匹・${r.score.toLocaleString()}点・ランク${r.rank}・破れ${r.tears}回（実機の感触は未確認）`
                : "チェックNG：バランスを見直してください",
            );
          }}
        >
          うごきチェック
        </button>
      </div>
      {test && (
        <div className="anim-pop mt-1 text-center text-[12px] tabular-nums" role="status" style={{ color: C.ink }}>
          {test}
        </div>
      )}
    </div>
  );
}

/* ---------- 本体 ---------- */
export function App() {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<"title" | "play" | "result">("title");
  const [gameKey, setGameKey] = useState(0);
  const [result, setResult] = useState<GameResult | null>(null);
  const [savedBest, setSavedBest] = useState<number | null>(null);
  const [isNewBest, setIsNewBest] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
  const [saveFailed, setSaveFailed] = useState(false);
  const savedFor = useRef(-1);
  // 画面が切り替わった直後のタップ（前の画面への二度押しの2回目）で誤爆しない
  const phaseAtRef = useRef(0);
  const goPhase = useCallback((next: "title" | "play" | "result") => {
    phaseAtRef.current = performance.now();
    setPhase(next);
  }, []);

  const bestQuery = useQuery({
    queryKey: ["best"],
    queryFn: () => api.getBest({}),
  });

  const save = useMutation({
    mutationFn: (r: GameResult) =>
      api.saveScore({ score: r.score, caught: r.caught, maxCombo: r.maxCombo, rank: r.rank }),
    onSuccess: (data) => {
      setSavedBest(data.best);
      setIsNewBest(data.isNewBest);
      setSaveFailed(false);
      void queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: () => {
      /* 結果は見せたまま、保存の再試行を出す */
      setSaveFailed(true);
    },
  });

  const start = useCallback(() => {
    if (performance.now() - phaseAtRef.current < 350) return;
    setGameKey((k) => k + 1);
    setResult(null);
    setIsNewBest(false);
    setSavedBest(null);
    setSaveFailed(false);
    goPhase("play");
  }, [goPhase]);

  const finish = useCallback(
    (r: GameResult) => {
      setResult(r);
      goPhase("result");
      if (savedFor.current !== gameKey) {
        savedFor.current = gameKey;
        save.mutate(r);
      }
    },
    // save は安定参照として扱う
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gameKey, goPhase],
  );

  const best = savedBest ?? bestQuery.data?.best ?? null;
  const plays = bestQuery.data?.plays ?? 0;
  const toggleSound = useCallback(() => {
    setSoundOn((v) => !v);
    muted = soundOn;
  }, [soundOn]);

  return (
    <div style={{ background: C.ink }} className="min-h-full">
      <OneScreen maxWidth={430}>
        <OneScreen.Fill>
          {phase === "title" && (
            <TitleScreen
              best={best}
              plays={plays}
              bestError={bestQuery.isError}
              onRetryBest={() => void bestQuery.refetch()}
              soundOn={soundOn}
              onToggleSound={toggleSound}
              onStart={start}
            />
          )}
          {phase === "play" && (
            <GameScreen
              key={gameKey}
              onFinish={finish}
              onQuit={() => goPhase("title")}
              soundOn={soundOn}
              onToggleSound={toggleSound}
            />
          )}
          {phase === "result" && result && (
            <ResultScreen
              result={result}
              best={best}
              isNewBest={isNewBest}
              saveFailed={saveFailed}
              savePending={save.isPending}
              onRetrySave={() => {
                if (!save.isPending) save.mutate(result);
              }}
              onRetry={start}
              onTitle={() => goPhase("title")}
            />
          )}
        </OneScreen.Fill>
      </OneScreen>
    </div>
  );
}
