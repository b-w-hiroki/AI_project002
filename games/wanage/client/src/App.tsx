import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";

/* 色の軸は紙＋墨＋鳥青、黄は差し色のみ。面積比は紙6〜7割／青2〜3割／黄1割以下。
   大面積ほど低彩度（紙・薄青）、小面積の黄だけ高彩度。墨は青みのある黒（H202）。
   光は暖色の紙白、影は冷色の墨・濃青で色相差をつける。
   文字コントラスト: 墨/紙12.7・濃青/紙5.3・紙/濃青5.3・墨/青4.7・墨/黄6.6・副次/紙6.1 */
const INK = "#22313a";
const PAPER = "#fff8ec";
const WHITE = "#fffdf8";
const BLUE = "#4fa3cb";
const BLUE_D = "#256d99";
const YELLOW = "#f2a81d";
/* 副次文字: 墨と同系統（H201）の弱い色 */
const DIM = "#4d616c";

const W = 360;
const H = 600;
const RING_HOME = { x: 180, y: 548 };
const GAME_MS = 60_000;
const FEVER_MS = 8_000;
const START_RINGS = 10;
const TARGETS = [150, 250, 350] as const;

/* 風は12秒ごとに変わる。最初は無風（緩和）→強風（緊張） */
const WIND_SCHEDULE = [0, 1, -2, 2, -1] as const;
function windForElapsed(elapsedSec: number): number {
  const seg = clamp(Math.floor(elapsedSec / 12), 0, WIND_SCHEDULE.length - 1);
  return WIND_SCHEDULE[seg] ?? 0;
}
function windLabel(wind: number): string {
  if (wind === 0) return "風なし";
  const arrow = wind > 0 ? "→" : "←";
  return `風 ${arrow.repeat(Math.abs(wind))}`;
}
/* 輪の購入は買うたびに値上がりする（制限性） */
function buyPrice(buyCount: number): number {
  return 40 + buyCount * 20;
}
/* 手前の的だけ輪が返る＝安全策。奥は高得点だが輪を失う賭け */
function ringReturn(row: Row): number {
  return row === "near" ? 1 : 0;
}
function effectivePts(peg: Peg, big: boolean): number {
  return peg.row === "gold" && big ? 80 : peg.pts;
}
/* 第2周のフック「積むか、空きを狙うか」:
   入った輪は的に積み重なって残り、重ねるほどボーナスが増える。
   代わりに山が高いほど、中心から外れた着地は山にはじかれる。
   判定は決定的（乱数なし）。空き・1段の的は従来どおり
   「柱が輪の内側に入ったら入る」。2段目まではそのまま積める。 */
const STACK_BONUS_STEP = 10;
const STACK_BONUS_CAP = 30;
function stackBonus(existing: number): number {
  return Math.min(Math.max(existing, 0) * STACK_BONUS_STEP, STACK_BONUS_CAP);
}
/* 入る中心の広さ（従来の判定半径に対する倍率）。山が高いほど中心が要る */
function stackCoreFactor(existing: number): number {
  if (existing <= 1) return 1;
  return Math.max(0.52, 1 - (existing - 1) * 0.16);
}
/* はじかれる範囲（同倍率）。山の周りの着地もはじかれる */
function stackBounceFactor(existing: number): number {
  if (existing < 2) return 1;
  return 1 + Math.min(existing - 1, 4) * 0.16;
}
type MissedRing = { id: number; x: number; y: number; rot: number };
const MISSED_RING_CAP = 32;
function appendMissedRing(list: MissedRing[], ring: MissedRing): MissedRing[] {
  return [...list, ring].slice(-MISSED_RING_CAP);
}
function missedRot(id: number): number {
  return ((id * 37) % 17) - 8;
}
const PRIZES: Record<Row, string> = {
  near: "あめ玉",
  mid: "ヨーヨー",
  far: "ぬいぐるみ",
  gold: "金の輪",
};
const PRIZE_ROWS: Row[] = ["near", "mid", "far", "gold"];

type Row = "far" | "gold" | "mid" | "near";
type Peg = { id: number; x: number; y: number; pts: number; row: Row };

const PEGS: Peg[] = [
  { id: 0, x: 68, y: 132, pts: 30, row: "far" },
  { id: 1, x: 180, y: 122, pts: 30, row: "far" },
  { id: 2, x: 292, y: 132, pts: 30, row: "far" },
  { id: 3, x: 180, y: 218, pts: 50, row: "gold" },
  { id: 4, x: 52, y: 252, pts: 20, row: "mid" },
  { id: 5, x: 122, y: 264, pts: 20, row: "mid" },
  { id: 6, x: 238, y: 264, pts: 20, row: "mid" },
  { id: 7, x: 308, y: 252, pts: 20, row: "mid" },
  { id: 8, x: 78, y: 388, pts: 10, row: "near" },
  { id: 9, x: 180, y: 404, pts: 10, row: "near" },
  { id: 10, x: 282, y: 388, pts: 10, row: "near" },
];

function pegColor(peg: Peg): string {
  if (peg.row === "gold") return YELLOW;
  if (peg.row === "far") return BLUE_D;
  if (peg.row === "mid") return BLUE;
  return PAPER;
}
function pegScale(y: number): number {
  return 0.55 + (y / H) * 0.62;
}
/* 判定は見た目どおり: 的の柱が輪の輪郭（外側）の中に入ったら「入った」。
   輪の半径は描画と同じ 36*pegScale、縦は台の遠近に合わせて横の0.6倍。
   列ごとの余裕は輪の太さ程度まで（奥・金ほど少しだけ厳しい） */
const RING_RY_RATIO = 0.6;
function hitRadii(peg: Peg): { rx: number; ry: number } {
  const assist = peg.row === "gold" ? 5 : peg.row === "far" ? 6 : peg.row === "mid" ? 8 : 9;
  const rx = 32 * pegScale(peg.y) + assist;
  return { rx, ry: rx * RING_RY_RATIO };
}
function scoreFor(pts: number, fever: boolean): number {
  return pts * (fever ? 2 : 1);
}
function rankOf(score: number): string {
  if (score >= 500) return "S";
  if (score >= 380) return "A";
  if (score >= 240) return "B";
  if (score >= 130) return "C";
  return "D";
}
function nextRankGap(score: number): { rank: string; gap: number } | null {
  if (score >= 500) return null;
  if (score >= 380) return { rank: "S", gap: 500 - score };
  if (score >= 240) return { rank: "A", gap: 380 - score };
  if (score >= 130) return { rank: "B", gap: 240 - score };
  return { rank: "C", gap: 130 - score };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/* 輪は指の44px上に描く（指で隠れない）。その分だけ初速を弱め、着地点は従来どおり */
const FINGER_OFFSET = 44;
/* 投げ方2通り: 上へはじく／引っぱって離す。移動量は指の実位置で測る
   （輪の表示位置の制限に引っかからない）。タップ・長押しだけでは投げない */
type DragPt = { x: number; y: number; t: number };
function travelUpFrom(startRealY: number, currentRealY: number): number {
  return startRealY - currentRealY;
}
function throwVelocity(pts: DragPt[], travelUp: number, now: number): { vx: number; vy: number } | null {
  const recent = pts.filter((p) => now - p.t <= 110);
  let vxRaw = 0;
  let vyRaw = 0;
  if (recent.length >= 2) {
    const first = recent[0] as DragPt;
    const last = recent[recent.length - 1] as DragPt;
    const dt = last.t - first.t;
    if (dt >= 16) {
      vxRaw = (last.x - first.x) / dt;
      vyRaw = (last.y - first.y) / dt;
    }
  }
  const flickVy = vyRaw < -0.22 ? clamp(vyRaw * 0.78, -1.95, -0.4) : 0;
  const dragVy = travelUp > 36 ? -clamp(travelUp * 2.7, 120, 380) * 0.0034 : 0;
  const vyBase = Math.min(flickVy, dragVy);
  if (vyBase === 0) return null;
  /* 着地した瞬間に判定する（地面を滑ってから判定しない）分、飛距離が
     従来と変わらないよう初速を補正する */
  const vy = (vyBase + FINGER_OFFSET * 0.0034) * 1.12 + 0.05;
  const vx = flickVy !== 0 ? clamp(vxRaw * 0.62, -0.85, 0.85) * 1.08 : 0;
  return { vx, vy };
}

/* ねらいガイド: 飛び方を先読みして点線と着地点を出す */
type Guide = { dots: { x: number; y: number }[]; landing: { x: number; y: number } };
/* 輪の高さ: 着地（判定）の瞬間にちょうど0になる弧 */
function ringHeight(speed: number, v0: number): number {
  const progress = clamp(1 - speed / Math.max(v0, 0.001), 0, 1);
  return Math.sin(Math.PI * clamp(progress / 0.893, 0, 1)) * 52;
}
function isTouchdown(speed: number, v0: number): boolean {
  return speed < Math.max(0.045, v0 * 0.107);
}

function predictPath(x0: number, y0: number, vx0: number, vy0: number, wind = 0): Guide {
  let x = x0;
  let y = y0;
  let vx = vx0;
  let vy = vy0;
  const v0 = Math.hypot(vx0, vy0);
  const dots: { x: number; y: number }[] = [];
  for (let i = 0; i < 240; i++) {
    const dt = 16;
    const decay = Math.exp(-0.0034 * dt);
    vx = vx * decay + wind * 0.000075 * dt;
    vy *= decay;
    x += vx * dt;
    y += vy * dt;
    const speed = Math.hypot(vx, vy);
    /* 点は実際に輪が通る高さに置く（地面の影の軌跡ではない） */
    if (i % 4 === 3) dots.push({ x, y: y - ringHeight(speed, v0) });
    if (isTouchdown(speed, v0) || y < 40 || x < 10 || x > W - 10 || y > H - 8) break;
  }
  return { dots, landing: { x: clamp(x, 14, W - 14), y: clamp(y, 44, H - 12) } };
}

type Landing = {
  peg: Peg | null;
  dist: number;
  nearest: Peg;
  bouncedPeg: Peg | null;
  stackBefore: number;
};
function evaluateLanding(x: number, y: number, stacks: readonly number[] = []): Landing {
  /* distは「輪の輪郭に対して何倍離れているか」。空き・1段は1以内で入る。
     山が高い的は中心（stackCoreFactor以内）だけ入り、その周りははじかれる。
     隣の空きにきちんと入っていれば、山にはじかれるより入る方を優先する */
  let nearest: Peg = PEGS[0] as Peg;
  let best = Infinity;
  let hitPeg: Peg | null = null;
  let hitDepth = Infinity;
  let bouncedPeg: Peg | null = null;
  let bounceDist = Infinity;
  for (const peg of PEGS) {
    const { rx, ry } = hitRadii(peg);
    const d = Math.hypot((x - peg.x) / rx, (y - peg.y) / ry);
    if (d < best) {
      best = d;
      nearest = peg;
    }
    const existing = stacks[peg.id] ?? 0;
    const core = stackCoreFactor(existing);
    if (d <= core && d / core < hitDepth) {
      hitDepth = d / core;
      hitPeg = peg;
    } else if (existing >= 2 && d <= stackBounceFactor(existing) && d < bounceDist) {
      bounceDist = d;
      bouncedPeg = peg;
    }
  }
  if (hitPeg) {
    return { peg: hitPeg, dist: best, nearest, bouncedPeg: null, stackBefore: stacks[hitPeg.id] ?? 0 };
  }
  return {
    peg: null,
    dist: best,
    nearest,
    bouncedPeg,
    stackBefore: bouncedPeg ? (stacks[bouncedPeg.id] ?? 0) : 0,
  };
}
/* はじかれた輪の落ち着く場所：山から離れる向きへ、山が高いほど遠くへ */
function bounceTarget(x: number, y: number, peg: Peg, existing: number): { x: number; y: number } {
  let dx = x - peg.x;
  let dy = y - peg.y;
  const len = Math.hypot(dx, dy);
  if (len < 4) {
    dx = 0;
    dy = 1;
  } else {
    dx /= len;
    dy /= len;
  }
  const dist = 38 + Math.min(existing, 5) * 4;
  return { x: clamp(x + dx * dist, 24, W - 24), y: clamp(y + dy * dist, 56, H - 24) };
}

function runSelfTest(): { ok: number; total: number; detail: string } {
  let ok = 0;
  let total = 0;
  const fails: string[] = [];
  for (const peg of PEGS) {
    total++;
    const r = evaluateLanding(peg.x, peg.y);
    if (r.peg?.id === peg.id) ok++;
    else fails.push(`${peg.pts}点の的`);
  }
  total++;
  if (evaluateLanding(180, 322).peg === null) ok++;
  else fails.push("はずれ判定");
  total++;
  /* 見た目と判定の一致: 柱が輪の輪郭の外なら入らない、内なら入る */
  const goldPeg0 = PEGS.find((p) => p.row === "gold") as Peg;
  const nearPeg0 = PEGS.find((p) => p.row === "near") as Peg;
  if (
    evaluateLanding(goldPeg0.x, goldPeg0.y + 20).peg === null &&
    evaluateLanding(goldPeg0.x, goldPeg0.y - 20).peg === null &&
    evaluateLanding(goldPeg0.x + 24, goldPeg0.y).peg?.id === goldPeg0.id &&
    evaluateLanding(nearPeg0.x, nearPeg0.y + 26).peg === null &&
    evaluateLanding(nearPeg0.x + 34, nearPeg0.y).peg?.id === nearPeg0.id
  )
    ok++;
  else fails.push("輪の輪郭と判定");
  total++;
  if (scoreFor(50, true) === 100 && scoreFor(30, false) === 30) ok++;
  else fails.push("フィーバー2倍");
  total++;
  if (rankOf(500) === "S" && rankOf(499) === "A" && rankOf(0) === "D" && nextRankGap(499)?.gap === 1 && nextRankGap(500) === null) ok++;
  else fails.push("ランク境界");
  total++;
  const dragThrow = throwVelocity([], 105, 1000);
  const tapNoThrow = throwVelocity([{ x: 180, y: 460, t: 990 }, { x: 180, y: 460, t: 1000 }], 0, 1000);
  const holdNoThrow = throwVelocity([{ x: 180, y: 460, t: 100 }], 0, 1000);
  const slowPull = throwVelocity([{ x: 180, y: 560, t: 0 }, { x: 180, y: 470, t: 900 }], 90, 1000);
  const flick = throwVelocity([{ x: 180, y: 560, t: 940 }, { x: 180, y: 500, t: 1000 }], 60, 1000);
  /* 高い位置（輪の表示上限より上）からゆっくり引いても、実移動量で投げる */
  const highSlow = throwVelocity(
    [{ x: 180, y: 330, t: 0 }, { x: 180, y: 258, t: 1200 }],
    travelUpFrom(330, 258),
    1200,
  );
  const highTap = throwVelocity([{ x: 180, y: 330, t: 1190 }, { x: 180, y: 330, t: 1200 }], travelUpFrom(330, 330), 1200);
  if (dragThrow !== null && dragThrow.vy < -0.8 && tapNoThrow === null && holdNoThrow === null && slowPull !== null && flick !== null && highSlow !== null && highTap === null) ok++;
  else fails.push("引っぱって離す投げ");
  total++;
  const pred = predictPath(180, RING_HOME.y, 0, -1.26);
  if (evaluateLanding(pred.landing.x, pred.landing.y).peg?.row === "gold") ok++;
  else fails.push("ねらいガイド");
  total++;
  if (windForElapsed(0) === 0 && windForElapsed(13) === 1 && windForElapsed(25) === -2 && windForElapsed(59) === -1) ok++;
  else fails.push("風の変化");
  total++;
  const calm = predictPath(180, RING_HOME.y, 0, -1.26, 0);
  const windy = predictPath(180, RING_HOME.y, 0, -1.26, 2);
  if (windy.landing.x - calm.landing.x > 18) ok++;
  else fails.push("風で輪が流れる");
  total++;
  if (buyPrice(0) === 40 && buyPrice(1) === 60 && buyPrice(2) === 80) ok++;
  else fails.push("輪の購入価格");
  total++;
  if (ringReturn("near") === 1 && ringReturn("far") === 0 && ringReturn("gold") === 0) ok++;
  else fails.push("手前で輪が返る");
  total++;
  const goldPeg = PEGS.find((p) => p.row === "gold") as Peg;
  if (effectivePts(goldPeg, false) === 50 && effectivePts(goldPeg, true) === 80) ok++;
  else fails.push("大物チャンス80点");
  total++;
  if (stackBonus(0) === 0 && stackBonus(1) === 10 && stackBonus(2) === 20 && stackBonus(3) === 30 && stackBonus(9) === 30) ok++;
  else fails.push("積むほどボーナス");
  total++;
  /* 山の判定: 中心は常に入る。外れた着地は空きなら入り、高い山でははじかれる */
  const stackPeg = PEGS.find((p) => p.row === "near" && p.x === 180) as Peg;
  const sr = hitRadii(stackPeg);
  const stacks3 = PEGS.map((p) => (p.id === stackPeg.id ? 3 : 0));
  const stacks1 = PEGS.map((p) => (p.id === stackPeg.id ? 1 : 0));
  const outerX = stackPeg.x + sr.rx * 0.9;
  const grazeX = stackPeg.x + sr.rx * 1.2;
  if (
    evaluateLanding(stackPeg.x, stackPeg.y, stacks3).peg?.id === stackPeg.id &&
    evaluateLanding(outerX, stackPeg.y, stacks1).peg?.id === stackPeg.id &&
    evaluateLanding(outerX, stackPeg.y, stacks3).peg === null &&
    evaluateLanding(outerX, stackPeg.y, stacks3).bouncedPeg?.id === stackPeg.id &&
    evaluateLanding(grazeX, stackPeg.y, stacks3).bouncedPeg?.id === stackPeg.id &&
    evaluateLanding(grazeX, stackPeg.y, stacks1).bouncedPeg === null &&
    evaluateLanding(stackPeg.x, stackPeg.y, stacks3).stackBefore === 3
  )
    ok++;
  else fails.push("山にはじかれる判定");
  total++;
  /* 隣の空きにきちんと入る着地は、山にはじかれず入る */
  const neighborStacks = PEGS.map((p) => (p.id === 9 ? 5 : 0));
  const neighborPeg = PEGS.find((p) => p.id === 8) as Peg;
  if (evaluateLanding(neighborPeg.x, neighborPeg.y, neighborStacks).peg?.id === neighborPeg.id) ok++;
  else fails.push("空きを狙えば入る");
  total++;
  const bt = bounceTarget(outerX, stackPeg.y, stackPeg, 3);
  if (bt.x > outerX + 30 && bt.x <= W - 24) ok++;
  else fails.push("はじかれる向き");
  total++;
  let missedList: MissedRing[] = [];
  for (let i = 0; i < MISSED_RING_CAP + 5; i++) {
    missedList = appendMissedRing(missedList, { id: i, x: 100, y: 300, rot: missedRot(i) });
  }
  if (missedList.length === MISSED_RING_CAP && missedList[0]?.id === 5) ok++;
  else fails.push("はずれ輪が残る上限");
  return {
    ok,
    total,
    detail: fails.length === 0 ? "全部OK" : `NG: ${fails.join("、")}`,
  };
}

/* ---------- 青い鳥 ---------- */
type Mood = "normal" | "happy" | "sad" | "fever";
function BirdArt({ mood }: { mood: Mood }) {
  const eye =
    mood === "happy" || mood === "fever" ? (
      <>
        <path d="M34 44 Q40 36 46 44" fill="none" stroke={INK} strokeWidth="4" strokeLinecap="round" />
        <path d="M58 44 Q64 36 70 44" fill="none" stroke={INK} strokeWidth="4" strokeLinecap="round" />
      </>
    ) : mood === "sad" ? (
      <>
        <circle cx="40" cy="44" r="3.6" fill={INK} />
        <circle cx="64" cy="44" r="3.6" fill={INK} />
        <path d="M33 35 L46 39 M71 35 L58 39" stroke={INK} strokeWidth="3.4" strokeLinecap="round" />
      </>
    ) : (
      <>
        <circle cx="40" cy="43" r="4.4" fill={INK} />
        <circle cx="64" cy="43" r="4.4" fill={INK} />
        <circle cx="41.6" cy="41.4" r="1.5" fill={PAPER} />
        <circle cx="65.6" cy="41.4" r="1.5" fill={PAPER} />
      </>
    );
  return (
      <g className="anim-bob" style={{ animation: "bird-bob 1.6s ease-in-out infinite" }}>
        <path d="M52 14 Q46 2 34 4 Q44 10 44 18 Z" fill={BLUE} stroke={INK} strokeWidth="3.4" strokeLinejoin="round" />
        <path d="M58 13 Q60 1 72 2 Q64 9 63 17 Z" fill={BLUE} stroke={INK} strokeWidth="3.4" strokeLinejoin="round" />
        <path d="M20 74 L4 88 L22 88 Z" fill={BLUE_D} stroke={INK} strokeWidth="3.4" strokeLinejoin="round" />
        <path d="M84 74 L100 88 L82 88 Z" fill={BLUE_D} stroke={INK} strokeWidth="3.4" strokeLinejoin="round" />
        <ellipse cx="52" cy="56" rx="36" ry="34" fill={BLUE} stroke={INK} strokeWidth="3.8" />
        <path d="M52 22 A36 34 0 0 1 88 56 A36 34 0 0 1 52 90 A30 34 0 0 0 52 22 Z" fill={BLUE_D} opacity="0.35" />
        <ellipse cx="52" cy="70" rx="21" ry="17" fill={PAPER} />
        <ellipse cx="52" cy="76" rx="15" ry="10" fill={YELLOW} opacity="0.18" />
        <circle cx="29" cy="54" r="6" fill={YELLOW} opacity="0.55" />
        <circle cx="75" cy="54" r="6" fill={YELLOW} opacity="0.55" />
        <g
          className="anim-wing"
          style={{
            animation: `wing-flap ${mood === "fever" || mood === "happy" ? "0.32s" : "0.9s"} ease-in-out infinite`,
            transformBox: "fill-box",
            transformOrigin: "85% 15%",
          }}
        >
          <path d="M22 52 Q2 44 4 26 Q20 30 27 44 Q28 50 22 52 Z" fill={BLUE} stroke={INK} strokeWidth="3.6" strokeLinejoin="round" />
        </g>
        <path d="M82 52 Q98 46 97 32 Q86 37 80 46 Q79 51 82 52 Z" fill={BLUE} stroke={INK} strokeWidth="3.6" strokeLinejoin="round" />
        {eye}
        {mood === "happy" || mood === "fever" ? (
          <path d="M44 52 L60 52 L52 64 Z" fill={PAPER} stroke={INK} strokeWidth="3.2" strokeLinejoin="round" />
        ) : (
          <path d="M45 51 L59 51 L52 59 Z" fill={PAPER} stroke={INK} strokeWidth="3.2" strokeLinejoin="round" />
        )}
        <path d="M40 90 L40 97 M34 97 L46 97 M64 90 L64 97 M58 97 L70 97" stroke={INK} strokeWidth="3.4" strokeLinecap="round" />
      </g>
  );
}
function BirdSvg({ mood, size }: { mood: Mood; size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 104 104" role="img" aria-label="青い鳥">
      <BirdArt mood={mood} />
    </svg>
  );
}

/* ---------- 的と輪 ---------- */
function PegSvg({
  peg,
  wobbling,
  stackCount = 0,
  big = false,
}: {
  peg: Peg;
  wobbling: boolean;
  stackCount?: number;
  big?: boolean;
}) {
  /* 奥の的ほど大きく描いて「高得点の賭け」を目立たせる */
  const rowBoost = peg.row === "gold" ? (big ? 1.45 : 1.2) : peg.row === "far" ? 1.18 : peg.row === "near" ? 0.92 : 1;
  const s = pegScale(peg.y) * rowBoost;
  return (
    <g transform={`translate(${peg.x} ${peg.y}) scale(${s})`}>
      {/* 落ち影：光は左上から。台に張り付いて見えないよう右下へずらす */}
      <ellipse cx="7" cy="7" rx="32" ry="18" fill={INK} opacity="0.16" />
      {/* 木の台座：側面の厚み＋上面 */}
      <path d="M-31 2 L-31 9 A31 19 0 0 0 31 9 L31 2 A31 19 0 0 1 -31 2 Z" fill={YELLOW} opacity="0.55" />
      <ellipse cx="0" cy="2" rx="31" ry="19" fill={WHITE} stroke={INK} strokeWidth="3" />
      <path d="M-24 -6 A27 16 0 0 1 10 -14" fill="none" stroke={INK} strokeWidth="2.6" opacity="0.18" strokeLinecap="round" />
      <ellipse cx="0" cy="1" rx="20" ry="12.5" fill={pegColor(peg)} stroke={INK} strokeWidth="3" />
      <ellipse cx="-6" cy="-3" rx="8" ry="4" fill={WHITE} opacity="0.45" />
      {/* 積み重なった輪：段が見えるよう少しずつ上へ。7段まで描く */}
      {Array.from({ length: Math.min(stackCount, 7) }, (_, i) => (
        <g key={i} opacity={i === Math.min(stackCount, 7) - 1 ? 1 : 0.92}>
          <ellipse cx={i % 2 === 0 ? -1.4 : 1.4} cy={-i * 6.5} rx={37 - i * 0.6} ry={(37 - i * 0.6) * RING_RY_RATIO} fill="none" stroke={INK} strokeWidth="11" />
          <ellipse cx={i % 2 === 0 ? -1.4 : 1.4} cy={-i * 6.5} rx={37 - i * 0.6} ry={(37 - i * 0.6) * RING_RY_RATIO} fill="none" stroke={YELLOW} strokeWidth="6.8" />
        </g>
      ))}
      {/* 高い山は中心だけ入る。その中心を点線で見せる（絵で伝える） */}
      {stackCount >= 2 && (
        <ellipse
          cx="0"
          cy={-Math.min(stackCount, 7) * 6.5}
          rx={(hitRadii(peg).rx / s) * stackCoreFactor(stackCount)}
          ry={(hitRadii(peg).rx / s) * stackCoreFactor(stackCount) * RING_RY_RATIO}
          fill="none"
          stroke={BLUE_D}
          strokeWidth="3"
          strokeDasharray="6 5"
          opacity="0.65"
        />
      )}
      <g
        style={
          wobbling
            ? { animation: "peg-wobble 0.55s ease-out", transformBox: "fill-box", transformOrigin: "50% 100%" }
            : undefined
        }
      >
        {/* 木の柱：右半分を陰にして丸み、木目の線を1本 */}
        <rect x="-4.5" y="-40" width="9" height="42" rx="4.5" fill={WHITE} stroke={INK} strokeWidth="3" />
        <path d="M0.5 -39 L4.5 -39 L4.5 -2 A4.5 4.5 0 0 1 0.5 2 Z" fill={INK} opacity="0.14" />
        <path d="M-1.8 -34 L-1.8 -10" stroke={INK} strokeWidth="2.4" opacity="0.22" strokeLinecap="round" />
        <circle cx="0" cy="-46" r="10.5" fill={pegColor(peg)} stroke={INK} strokeWidth="3.6" />
        <path d="M0 -56.5 A10.5 10.5 0 0 1 10.5 -46 A10.5 10.5 0 0 1 0 -35.5 A8 10.5 0 0 0 0 -56.5 Z" fill={INK} opacity="0.13" />
        <circle cx="-3.6" cy="-50" r="2.8" fill={WHITE} opacity="0.9" />
        {peg.row === "gold" ? (
          <path d="M0 -53 L2.6 -47.6 L8.4 -47.4 L3.8 -43.8 L5.2 -38.2 L0 -41.6 L-5.2 -38.2 L-3.8 -43.8 L-8.4 -47.4 L-2.6 -47.6 Z" fill={WHITE} stroke={INK} strokeWidth="1.6" strokeLinejoin="round" />
        ) : peg.row === "far" ? (
          <path d="M0 -53 L6 -46 L0 -39 L-6 -46 Z" fill={WHITE} stroke={INK} strokeWidth="1.8" strokeLinejoin="round" />
        ) : peg.row === "mid" ? (
          <path d="M0 -52.5 L6.2 -40.5 L-6.2 -40.5 Z" fill={WHITE} stroke={INK} strokeWidth="1.8" strokeLinejoin="round" />
        ) : (
          <circle cx="0" cy="-46" r="5" fill="none" stroke={INK} strokeWidth="2.6" />
        )}
      </g>
      {peg.row === "gold" && (
        <>
          <circle cx="0" cy="-46" r="18" fill={YELLOW} opacity="0.35" className="anim-halo" style={{ animation: "halo-pulse 1.6s ease-in-out infinite", transformBox: "fill-box", transformOrigin: "50% 50%" }} />
          <g className="anim-sparkle" style={{ animation: "sparkle-twinkle 1.8s ease-in-out infinite", transformBox: "fill-box", transformOrigin: "50% 50%" }}>
            <path d="M18 -62 L20 -55 L27 -53 L20 -51 L18 -44 L16 -51 L9 -53 L16 -55 Z" fill={YELLOW} stroke={INK} strokeWidth="2.4" strokeLinejoin="round" />
          </g>
          <g className="anim-sparkle" style={{ animation: "sparkle-twinkle 1.8s ease-in-out 0.9s infinite", transformBox: "fill-box", transformOrigin: "50% 50%" }}>
            <path d="M-20 -58 L-18.6 -52.6 L-13.2 -51.2 L-18.6 -49.8 L-20 -44.4 L-21.4 -49.8 L-26.8 -51.2 L-21.4 -52.6 Z" fill={WHITE} stroke={INK} strokeWidth="2.2" strokeLinejoin="round" />
          </g>
        </>
      )}
      {stackCount >= 2 && (
        <g>
          <circle cx="36" cy="-24" r="13" fill={BLUE_D} stroke={INK} strokeWidth="3" />
          <text x="36" y="-18" textAnchor="middle" fontSize="15" fontWeight="800" fill={PAPER}>
            {stackCount}
          </text>
        </g>
      )}
      {/* 点数は白い札に文字で。色を見なくても分かる */}
      <rect x="-32" y="15" width="64" height="24" rx="12" fill={WHITE} stroke={INK} strokeWidth="2.8" />
      <text x="0" y="33" textAnchor="middle" fontSize="17" fontWeight="800" fill={INK}>
        {effectivePts(peg, big)}点
      </text>
    </g>
  );
}

function RingSvg({ x, y, height, pulse }: { x: number; y: number; height: number; pulse: boolean }) {
  const s = pegScale(y) * (1 + height / 150);
  const rx = 36 * s;
  const ry = rx * (RING_RY_RATIO + Math.min(height / 52, 1) * 0.3);
  const lift = Math.min(height / 52, 1);
  return (
    <g>
      {/* 地面の影：高いほど小さく薄く、着地点が読める */}
      <ellipse
        cx={x + 6 + lift * 8}
        cy={y + 6}
        rx={rx * 0.84 * (1 - lift * 0.34)}
        ry={rx * RING_RY_RATIO * 0.84 * (1 - lift * 0.34)}
        fill={INK}
        opacity={0.13 - lift * 0.06}
      />
      <g
        className={pulse ? "anim-ring-pulse" : undefined}
        style={
          pulse
            ? { animation: "ring-pulse 1.1s ease-in-out infinite", transformBox: "fill-box", transformOrigin: "50% 50%" }
            : undefined
        }
      >
        <ellipse cx={x} cy={y - height} rx={rx} ry={ry} fill="none" stroke={INK} strokeWidth={13 * s} />
        <ellipse cx={x} cy={y - height} rx={rx} ry={ry} fill="none" stroke={YELLOW} strokeWidth={8 * s} />
        {/* 上面のハイライト弧と下側の陰で、平たい輪郭に厚みを出す */}
        <path
          d={`M${x - rx * 0.72} ${y - height - ry * 0.62} A${rx} ${ry} 0 0 1 ${x + rx * 0.45} ${y - height - ry * 0.88}`}
          fill="none"
          stroke={WHITE}
          strokeWidth={3.2 * s}
          strokeLinecap="round"
          opacity="0.95"
        />
        <path
          d={`M${x - rx * 0.3} ${y - height + ry * 0.94} A${rx} ${ry} 0 0 0 ${x + rx * 0.78} ${y - height + ry * 0.55}`}
          fill="none"
          stroke={INK}
          strokeWidth={3 * s}
          strokeLinecap="round"
          opacity="0.28"
        />
      </g>
    </g>
  );
}

/* 提灯（紙）：揺れと光。風で傾き、フィーバーで光が強くなる */
function Lantern({ x, wind, fever, delay }: { x: number; wind: number; fever: boolean; delay: number }) {
  return (
    <g transform={`translate(${x} 26) rotate(${wind * 5})`} opacity="0.5">
      <g
        className="anim-lantern"
        style={{
          animation: `lantern-sway ${fever ? "1.4s" : "3.2s"} ease-in-out ${delay}s infinite`,
          transformBox: "fill-box",
          transformOrigin: "50% 0%",
        }}
      >
        <path d="M0 0 L0 7" stroke={INK} strokeWidth="2.6" strokeLinecap="round" opacity="0.6" />
        <ellipse cx="0" cy="22" rx="12" ry="14" fill={YELLOW} opacity="0.55" />
        <path d="M-12 17 Q0 22 12 17 M-12 28 Q0 33 12 28" fill="none" stroke={INK} strokeWidth="2" opacity="0.18" />
      </g>
    </g>
  );
}

/* 成功の紙吹雪と放射線：当たった的の場所で一度だけ弾ける */
const CONFETTI = [
  { dx: -52, dy: -34, r: -140, c: YELLOW },
  { dx: -30, dy: -58, r: 120, c: BLUE },
  { dx: -6, dy: -68, r: -90, c: PAPER },
  { dx: 20, dy: -62, r: 160, c: YELLOW },
  { dx: 46, dy: -40, r: -120, c: BLUE_D },
  { dx: 58, dy: -8, r: 90, c: PAPER },
  { dx: -60, dy: -4, r: 150, c: BLUE },
  { dx: 34, dy: 18, r: -160, c: BLUE },
  { dx: -38, dy: 20, r: 110, c: YELLOW },
] as const;
function HitBurst({ peg }: { peg: Peg }) {
  const sc = pegScale(peg.y);
  return (
    <g transform={`translate(${peg.x} ${peg.y - 30 * sc}) scale(${sc})`}>
      {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
        <path
          key={deg}
          d="M0 -34 L0 -50"
          transform={`rotate(${deg})`}
          stroke={YELLOW}
          strokeWidth="6"
          strokeLinecap="round"
          className="anim-burst-ray"
          style={{ animation: "burst-ray 0.55s ease-out forwards" }}
        />
      ))}
      {[
        { dx: -44, dy: -52, c: BLUE },
        { dx: 8, dy: -76, c: YELLOW },
        { dx: 52, dy: -26, c: PAPER },
        { dx: -64, dy: -22, c: YELLOW },
      ].map((c, i) => (
        <circle
          key={`dot-${i}`}
          cx="0"
          cy="0"
          r="5"
          fill={c.c}
          stroke={INK}
          strokeWidth="2.2"
          className="anim-confetti"
          style={
            {
              "--dx": `${c.dx}px`,
              "--dy": `${c.dy}px`,
              "--rot": "0deg",
              animation: `confetti-pop 0.8s ease-out ${0.05 + i * 0.03}s forwards`,
              opacity: 0,
            } as React.CSSProperties
          }
        />
      ))}
      <path d="M-8 -6 Q-34 -30 -58 -26" fill="none" stroke={BLUE} strokeWidth="5" strokeLinecap="round" className="anim-burst-ray" style={{ animation: "burst-ray 0.7s ease-out forwards" }} />
      <path d="M8 -6 Q36 -34 60 -28" fill="none" stroke={YELLOW} strokeWidth="5" strokeLinecap="round" className="anim-burst-ray" style={{ animation: "burst-ray 0.7s ease-out forwards" }} />
      {CONFETTI.map((c, i) => (
        <rect
          key={i}
          x="-5"
          y="-7"
          width="10"
          height="14"
          rx="2"
          fill={c.c}
          stroke={INK}
          strokeWidth="2.4"
          className="anim-confetti"
          style={
            {
              "--dx": `${c.dx}px`,
              "--dy": `${c.dy}px`,
              "--rot": `${c.r}deg`,
              animation: `confetti-pop 0.8s ease-out ${i * 0.02}s forwards`,
              opacity: 0,
            } as React.CSSProperties
          }
        />
      ))}
    </g>
  );
}

function StageSvg({
  hitPegId,
  wobblePegId = null,
  stacks = [],
  missedRings = [],
  ring,
  guide,
  wind = 0,
  big = false,
  fever = false,
  burstKey = 0,
  viewBox = `0 0 ${W} ${H}`,
}: {
  hitPegId: number | null;
  wobblePegId?: number | null;
  stacks?: readonly number[];
  missedRings?: readonly MissedRing[];
  ring: { x: number; y: number; height: number; visible: boolean; pulse: boolean } | null;
  guide?: Guide | null;
  wind?: number;
  big?: boolean;
  mood?: Mood;
  fever?: boolean;
  burstKey?: number;
  viewBox?: string;
}) {
  const sorted = [...PEGS].sort((a, b) => a.y - b.y);
  const hitPeg = hitPegId !== null ? PEGS.find((p) => p.id === hitPegId) : undefined;
  return (
    <svg viewBox={viewBox} className="h-full w-full" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <rect x="0" y="0" width={W} height={H} fill={PAPER} />
      {/* 背景は空気：薄い奥壁と台の面だけ。的と輪が主役 */}
      <rect x="0" y="0" width={W} height="96" fill={BLUE} opacity="0.07" />
      <path d="M34 44 L326 44 L356 600 L4 600 Z" fill={WHITE} />
      <path d="M34 44 L326 44 L356 600 L4 600 Z" fill={YELLOW} opacity="0.05" />
      {[196, 322, 462].map((y) => (
        <path key={y} d={`M${30 - ((y - 44) / 556) * 26} ${y} L${330 + ((y - 44) / 556) * 26} ${y}`} stroke={INK} strokeWidth="2.4" opacity="0.07" />
      ))}
      {/* のれんは風の目印として薄く残す */}
      <g transform={`rotate(${wind * 3.5} 180 20)`} opacity="0.32">
        {[0, 1, 2, 3].map((i) => (
          <g
            key={i}
            className="anim-noren"
            style={{
              animation: `noren-sway 3.4s ease-in-out ${i * 0.22}s infinite`,
              transformBox: "fill-box",
              transformOrigin: "50% 0%",
            }}
          >
            <rect x={108 + i * 38} y="14" width="34" height="38" rx="3" fill={BLUE_D} />
            <circle cx={125 + i * 38} cy="33" r="7" fill={WHITE} opacity="0.8" />
          </g>
        ))}
      </g>
      <Lantern x={44} wind={wind} fever={fever} delay={0} />
      <Lantern x={316} wind={wind} fever={fever} delay={0.7} />
      {wind !== 0 && (
        <g
          className="anim-wind"
          style={
            {
              "--dir": wind > 0 ? 1 : -1,
              animation: "wind-streak 1.5s ease-in-out infinite",
            } as React.CSSProperties
          }
          fill="none"
          stroke={BLUE_D}
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray="20 15"
          opacity="0.28"
        >
          <path d={wind > 0 ? "M36 168 L150 168" : "M210 168 L324 168"} />
          <path d={wind > 0 ? "M24 322 L128 322" : "M232 322 L336 322"} />
          <path d={wind > 0 ? "M48 472 L158 472" : "M202 472 L312 472"} />
        </g>
      )}
      {fever &&
        ([
          [58, 196],
          [302, 210],
          [84, 356],
          [284, 368],
          [180, 150],
          [44, 486],
          [320, 492],
        ] as const).map(([x, y], i) => (
          <path
            key={i}
            d={`M${x} ${y - 11} L${x + 3} ${y - 3} L${x + 11} ${y} L${x + 3} ${y + 3} L${x} ${y + 11} L${x - 3} ${y + 3} L${x - 11} ${y} L${x - 3} ${y - 3} Z`}
            fill={YELLOW}
            stroke={INK}
            strokeWidth="2.2"
            strokeLinejoin="round"
            className="anim-sparkle"
            style={{ animation: `sparkle-twinkle 1.2s ease-in-out ${i * 0.16}s infinite`, transformBox: "fill-box", transformOrigin: "50% 50%" }}
          />
        ))}
      {/* はずれた輪は薄く台に残る。次に狙う場所の目印になる */}
      {missedRings.map((m) => {
        const ms = pegScale(m.y);
        return (
          <g key={m.id} transform={`translate(${m.x} ${m.y}) rotate(${m.rot})`} opacity="0.3">
            <ellipse cx="0" cy="0" rx={36 * ms} ry={36 * ms * RING_RY_RATIO} fill="none" stroke={BLUE_D} strokeWidth={7 * ms} />
          </g>
        );
      })}
      {sorted.map((peg) => (
        <PegSvg
          key={peg.id}
          peg={peg}
          wobbling={hitPegId === peg.id || wobblePegId === peg.id}
          stackCount={stacks[peg.id] ?? 0}
          big={big}
        />
      ))}
      {hitPeg && <HitBurst key={burstKey} peg={hitPeg} />}
      {/* ガイドは途中まで。着地点は自分で読む＝賭けの緊張を残す */}
      {guide?.dots.slice(0, Math.max(3, Math.ceil(guide.dots.length * 0.75))).map((d, i) => (
        <circle key={i} cx={d.x} cy={d.y} r={Math.max(3, 5.2 - i * 0.22)} fill={BLUE} stroke={PAPER} strokeWidth="2" opacity={Math.max(0.55, 0.95 - i * 0.05)} />
      ))}
      {ring?.visible && <RingSvg x={ring.x} y={ring.y} height={ring.height} pulse={ring.pulse} />}
    </svg>
  );
}

/* ---------- 音 ---------- */
function useSound(enabled: boolean) {
  const ctxRef = useRef<AudioContext | null>(null);
  const tone = (freq: number, dur = 0.14, delay = 0, type: OscillatorType = "triangle", vol = 0.16) => {
    if (!enabled) return;
    try {
      ctxRef.current ??= new AudioContext();
      const ctx = ctxRef.current;
      void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = ctx.currentTime + delay;
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(vol, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + dur);
    } catch {
      /* 音が出なくても遊べる */
    }
  };
  return {
    throwSound: () => tone(520, 0.18, 0, "sine", 0.07),
    hit: (combo: number) => {
      const base = 660 + Math.min(combo, 8) * 60;
      tone(base, 0.13);
      tone(base * 1.335, 0.16, 0.07);
    },
    gold: () => [880, 1108, 1318, 1760].forEach((f, i) => tone(f, 0.16, i * 0.07)),
    miss: () => tone(220, 0.2, 0, "sine", 0.1),
    bounce: () => {
      tone(340, 0.1, 0, "square", 0.06);
      tone(210, 0.16, 0.07, "sine", 0.09);
    },
    fever: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.15, i * 0.08, "square", 0.07)),
    finish: () => [784, 784, 1046].forEach((f, i) => tone(f, 0.22, i * 0.16)),
    tick: () => tone(980, 0.07, 0, "square", 0.05),
  };
}

/* ---------- ゲーム本体 ---------- */
type Screen = "title" | "play" | "result";
type Phase = "ready" | "drag" | "fly" | "landed";
type Popup = { id: number; x: number; y: number; text: string; color: string };
type Frame = {
  ringX: number;
  ringY: number;
  height: number;
  phase: Phase;
  score: number;
  combo: number;
  fever: boolean;
  feverLeft: number;
  timeLeft: number;
  mood: Mood;
  line: string;
  hitPegId: number | null;
  landedPegId: number | null;
  wobblePegId: number | null;
  stacks: number[];
  missedRings: MissedRing[];
  popup: Popup | null;
  feverBannerKey: number;
  bannerText: string;
  guide: Guide | null;
  rings: number;
  buyPriceNow: number;
  wind: number;
  big: boolean;
};

/* 遊び方3手順の絵：引く→狙う→離して投げる */
function StepArt({ kind }: { kind: "pull" | "aim" | "throw" }) {
  return (
    <svg viewBox="0 0 72 46" className="h-11 w-full" aria-hidden="true">
      {kind === "pull" && (
        <>
          <ellipse cx="36" cy="36" rx="17" ry="8" fill="none" stroke={INK} strokeWidth="7" />
          <ellipse cx="36" cy="36" rx="17" ry="8" fill="none" stroke={YELLOW} strokeWidth="3.6" />
          <path d="M36 26 L36 8 M28 15 L36 6 L44 15" fill="none" stroke={BLUE_D} strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {kind === "aim" && (
        <>
          <path d="M10 38 Q34 2 56 22" fill="none" stroke={BLUE_D} strokeWidth="4" strokeLinecap="round" strokeDasharray="1 8" />
          <ellipse cx="58" cy="34" rx="12" ry="7" fill={WHITE} stroke={INK} strokeWidth="2.6" />
          <rect x="55.5" y="14" width="5" height="19" rx="2.5" fill={WHITE} stroke={INK} strokeWidth="2.4" />
          <circle cx="58" cy="11" r="6" fill={BLUE} stroke={INK} strokeWidth="2.6" />
          <ellipse cx="10" cy="40" rx="9" ry="4.4" fill="none" stroke={INK} strokeWidth="5" />
          <ellipse cx="10" cy="40" rx="9" ry="4.4" fill="none" stroke={YELLOW} strokeWidth="2.6" />
        </>
      )}
      {kind === "throw" && (
        <>
          <path d="M8 34 Q28 6 48 16" fill="none" stroke={BLUE_D} strokeWidth="3.6" strokeLinecap="round" strokeDasharray="6 6" />
          <ellipse cx="52" cy="20" rx="14" ry="8" fill="none" stroke={INK} strokeWidth="6.4" transform="rotate(-18 52 20)" />
          <ellipse cx="52" cy="20" rx="14" ry="8" fill="none" stroke={YELLOW} strokeWidth="3.2" transform="rotate(-18 52 20)" />
          <path d="M63 34 L63 41 M58 38 L68 38 M60 31 L66 37 M66 31 L60 37" stroke={BLUE_D} strokeWidth="3.4" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const [saveFailed, setSaveFailed] = useState(false);
  const submit = useMutation({
    mutationFn: (args: { score: number; hits: number; throws: number; maxCombo: number }) => api.submitScore(args),
    onSuccess: (r) => {
      setSaveFailed(false);
      setResult((prev) => (prev ? { ...prev, isNewBest: r.isNewBest } : prev));
      queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: () => setSaveFailed(true),
  });

  const [screen, setScreen] = useState<Screen>("title");
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const screenRef = useRef<Screen>("title");
  screenRef.current = screen;
  const [soundOn, setSoundOn] = useState(true);
  const sound = useSound(soundOn);
  const soundRef = useRef(sound);
  soundRef.current = sound;

  const [testResult, setTestResult] = useState<string | null>(null);
  const [result, setResult] = useState<{
    score: number;
    hits: number;
    throws: number;
    maxCombo: number;
    isNewBest: boolean;
    target: number;
    newPrizes: string[];
    maxStack: number;
  } | null>(null);
  const [target, setTarget] = useState<number>(250);
  const targetRef = useRef(250);
  targetRef.current = target;
  const [copied, setCopied] = useState(false);
  /* 景品図鑑は端末に保存して集め続ける */
  const [prizes, setPrizes] = useState<Row[]>(() => {
    try {
      const raw = localStorage.getItem("wanage-prizes");
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((r): r is Row => PRIZE_ROWS.includes(r as Row)) : [];
    } catch {
      return [];
    }
  });
  const prizesRef = useRef<Row[]>(prizes);
  prizesRef.current = prizes;
  const unlockPrize = (row: Row): boolean => {
    if (prizesRef.current.includes(row)) return false;
    const next = [...prizesRef.current, row];
    prizesRef.current = next;
    setPrizes(next);
    try {
      localStorage.setItem("wanage-prizes", JSON.stringify(next));
    } catch {
      /* 保存できなくてもその場では表示する */
    }
    return true;
  };
  const unlockRef = useRef(unlockPrize);
  unlockRef.current = unlockPrize;

  const initialFrame: Frame = {
    ringX: RING_HOME.x,
    ringY: RING_HOME.y,
    height: 0,
    phase: "ready",
    score: 0,
    combo: 0,
    fever: false,
    feverLeft: 0,
    timeLeft: 60,
    mood: "normal",
    line: "積むか、空きを狙うか",
    hitPegId: null,
    landedPegId: null,
    wobblePegId: null,
    stacks: PEGS.map(() => 0),
    missedRings: [],
    popup: null,
    feverBannerKey: 0,
    bannerText: "フィーバー！",
    guide: null,
    rings: START_RINGS,
    buyPriceNow: buyPrice(0),
    wind: 0,
    big: false,
  };
  const [frame, setFrame] = useState<Frame>(initialFrame);

  const g = useRef({
    phase: "ready" as Phase,
    x: RING_HOME.x,
    y: RING_HOME.y,
    vx: 0,
    vy: 0,
    v0: 1,
    height: 0,
    score: 0,
    combo: 0,
    maxCombo: 0,
    hits: 0,
    throws: 0,
    feverUntil: 0,
    endsAt: 0,
    landedAt: 0,
    mood: "normal" as Mood,
    moodUntil: 0,
    line: initialFrame.line,
    hitPegId: null as number | null,
    landedPegId: null as number | null,
    wobblePegId: null as number | null,
    stacks: PEGS.map(() => 0),
    missedRings: [] as MissedRing[],
    missedId: 0,
    pendingStackPegId: null as number | null,
    pendingMissed: null as { x: number; y: number } | null,
    bounceFrom: null as { x: number; y: number } | null,
    bounceTo: null as { x: number; y: number } | null,
    maxStack: 0,
    popup: null as Popup | null,
    popupId: 0,
    feverBannerKey: 0,
    lastTickSec: 60,
    submitted: false,
    dragPts: [] as DragPt[],
    pointerId: null as number | null,
    dragStartY: RING_HOME.y,
    dragStartRealY: RING_HOME.y,
    dragCurrentRealY: RING_HOME.y,
    pointers: new Map<number, { x: number; y: number }>(),
    kbPower: 0.52,
    kbAim: false,
    rings: START_RINGS,
    buyCount: 0,
    windSeg: 0,
    bigUntil: 0,
    bigAnnounced: false,
    tenSecAnnounced: false,
    newPrizes: [] as string[],
    missCount: 0,
    bannerText: "フィーバー！",
  });
  const stageRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef(0);

  const finishGame = () => {
    const s = g.current;
    cancelAnimationFrame(rafRef.current);
    soundRef.current.finish();
    const final = { score: s.score, hits: s.hits, throws: s.throws, maxCombo: s.maxCombo };
    setCopied(false);
    setResult({ ...final, isNewBest: false, target: targetRef.current, newPrizes: [...s.newPrizes], maxStack: s.maxStack });
    setSaveFailed(false);
    setScreen("result");
    if (!s.submitted) {
      s.submitted = true;
      submit.mutate(final);
    }
  };
  const finishRef = useRef(finishGame);
  finishRef.current = finishGame;

  const startGame = () => {
    g.current = {
      phase: "ready",
      x: RING_HOME.x,
      y: RING_HOME.y,
      vx: 0,
      vy: 0,
      v0: 1,
      height: 0,
      score: 0,
      combo: 0,
      maxCombo: 0,
      hits: 0,
      throws: 0,
      feverUntil: 0,
      endsAt: 0,
      landedAt: 0,
      mood: "normal",
      moodUntil: 0,
      line: "積むか、空きを狙うか",
      hitPegId: null,
      landedPegId: null,
      wobblePegId: null,
      stacks: PEGS.map(() => 0),
      missedRings: [],
      missedId: 0,
      pendingStackPegId: null,
      pendingMissed: null,
      bounceFrom: null,
      bounceTo: null,
      maxStack: 0,
      popup: null,
      popupId: 0,
      feverBannerKey: 0,
      lastTickSec: 60,
      submitted: false,
      dragPts: [],
      pointerId: null,
      dragStartY: RING_HOME.y,
      dragStartRealY: RING_HOME.y,
      dragCurrentRealY: RING_HOME.y,
      pointers: new Map(),
      kbPower: 0.52,
      kbAim: false,
      rings: START_RINGS,
      buyCount: 0,
      windSeg: 0,
      bigUntil: 0,
      bigAnnounced: false,
      tenSecAnnounced: false,
      newPrizes: [],
      missCount: 0,
      bannerText: "フィーバー！",
    };
    setFrame({ ...initialFrame });
    pausedRef.current = false;
    setPaused(false);
    setScreen("play");
  };

  /* 得点で輪を買う＝スコアを削って続ける賭け */
  const buyRings = () => {
    const s = g.current;
    if (screenRef.current !== "play" || pausedRef.current) return;
    const price = buyPrice(s.buyCount);
    if (s.score < price) return;
    s.score -= price;
    s.rings += 3;
    s.buyCount++;
    s.line = "輪+3";
    s.mood = "happy";
    s.moodUntil = performance.now() + 900;
    soundRef.current.gold();
  };

  const pauseGame = () => {
    if (screenRef.current !== "play" || pausedRef.current) return;
    const s = g.current;
    if (s.phase === "drag") {
      s.phase = "ready";
      s.x = RING_HOME.x;
      s.y = RING_HOME.y;
    }
    s.pointerId = null;
    s.pointers.clear();
    s.dragPts = [];
    pausedRef.current = true;
    setPaused(true);
  };
  const resumeGame = () => {
    pausedRef.current = false;
    setPaused(false);
  };
  const pauseRef = useRef(pauseGame);
  pauseRef.current = pauseGame;

  /* タブが隠れたら自動で一時停止（タイマーは進まない） */
  useEffect(() => {
    const onVis = () => {
      if (document.hidden) pauseRef.current();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  /* プレイ中のループ */
  useEffect(() => {
    if (screen !== "play") return;
    let last = performance.now();
    const step = (now: number) => {
      const s = g.current;
      if (s.endsAt === 0) s.endsAt = now + GAME_MS;
      const rawDt = now - last;
      const dt = clamp(rawDt, 0, 33);
      last = now;
      /* 一時停止・タブ非表示・長い処理落ちの間は期限をその分ずらし、タイマーを進めない */
      const frozen = pausedRef.current ? rawDt : rawDt > 250 ? rawDt - dt : 0;
      if (frozen > 0) {
        s.endsAt += frozen;
        if (s.feverUntil > 0) s.feverUntil += frozen;
        if (s.bigUntil > 0) s.bigUntil += frozen;
        if (s.moodUntil > 0) s.moodUntil += frozen;
        if (s.landedAt > 0) s.landedAt += frozen;
      }
      const fever = now < s.feverUntil;
      const timeLeftMs = s.endsAt - now;
      const timeLeft = clamp(Math.ceil(timeLeftMs / 1000), 0, 60);
      const elapsedSec = clamp(60 - timeLeftMs / 1000, 0, 60);
      const wind = windForElapsed(elapsedSec);
      const big = now < s.bigUntil;
      if (!pausedRef.current) {
        const seg = Math.floor(elapsedSec / 12);
        if (seg !== s.windSeg) {
          s.windSeg = seg;
          s.line = wind === 0 ? "風なし" : windLabel(wind);
          soundRef.current.tick();
        }
        if (!s.bigAnnounced && timeLeft <= 30 && timeLeft > 0) {
          s.bigAnnounced = true;
          s.bigUntil = now + 10_000;
          s.bannerText = "金80点！";
          s.feverBannerKey++;
          s.line = "金80点！";
          soundRef.current.fever();
        }
        if (!s.tenSecAnnounced && timeLeft <= 10 && timeLeft > 0) {
          s.tenSecAnnounced = true;
          s.line = "あと10秒！";
        }
      }
      if (!pausedRef.current && timeLeft <= 5 && timeLeft >= 1 && timeLeft !== s.lastTickSec) {
        s.lastTickSec = timeLeft;
        soundRef.current.tick();
      }

      let height = pausedRef.current ? s.height : 0;
      if (pausedRef.current) {
        /* 凍結中: 位置も判定も進めない */
      } else if (s.phase === "fly") {
        const decay = Math.exp(-0.0034 * dt);
        s.vx = s.vx * decay + wind * 0.000075 * dt;
        s.vy *= decay;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        const speed = Math.hypot(s.vx, s.vy);
        height = ringHeight(speed, s.v0);
        /* 着地した瞬間が判定点。地面を滑ってから判定はしない */
        if (isTouchdown(speed, s.v0) || s.y < 40 || s.x < 10 || s.x > W - 10 || s.y > H - 8) {
          s.x = clamp(s.x, 14, W - 14);
          s.y = clamp(s.y, 44, H - 12);
          const landing = evaluateLanding(s.x, s.y, s.stacks);
          s.phase = "landed";
          s.landedAt = now;
          s.wobblePegId = null;
          s.bounceFrom = null;
          s.bounceTo = null;
          if (landing.peg) {
            const peg = landing.peg;
            const bonus = stackBonus(landing.stackBefore);
            const gained = scoreFor(effectivePts(peg, big) + bonus, fever);
            s.score += gained;
            s.hits++;
            s.combo++;
            s.maxCombo = Math.max(s.maxCombo, s.combo);
            s.rings += ringReturn(peg.row);
            const isNewPrize = unlockRef.current(peg.row);
            if (isNewPrize) s.newPrizes.push(PRIZES[peg.row]);
            s.hitPegId = peg.id;
            s.landedPegId = peg.id;
            /* 輪は消えずに山へ積まれる。落ち着いてから段に数える */
            s.pendingStackPegId = peg.id;
            s.pendingMissed = null;
            s.maxStack = Math.max(s.maxStack, landing.stackBefore + 1);
            /* 輪は落ちた場所にそのまま残る（的へ吸い付かない）。
               このあと柱の根元へ少しだけ寄って落ち着く */
            s.popup = {
              id: ++s.popupId,
              x: peg.x,
              y: peg.y - 56 * pegScale(peg.y),
              text: `+${gained}`,
              color: BLUE_D,
            };
            if (isNewPrize) {
              s.line = `景品 ${PRIZES[peg.row]}！`;
              soundRef.current.gold();
            } else if (landing.stackBefore >= 1) {
              s.line = `${landing.stackBefore + 1}段！ボーナス+${scoreFor(bonus, fever)}`;
              soundRef.current.hit(s.combo + landing.stackBefore);
            } else if (peg.row === "gold") {
              s.line = "金！";
              soundRef.current.gold();
            } else if (peg.row === "near") {
              s.line = "輪もどる";
              soundRef.current.hit(s.combo);
            } else if (peg.row === "far") {
              s.line = "奥、的中！";
              soundRef.current.hit(s.combo);
            } else {
              s.line = s.combo >= 2 ? `${s.combo}れんぞく！` : "入った！";
              soundRef.current.hit(s.combo);
            }
            s.mood = fever ? "fever" : "happy";
            s.moodUntil = now + 1100;
            if (s.combo >= 3 && !fever) {
              s.feverUntil = now + FEVER_MS;
              s.bannerText = "フィーバー！";
              s.feverBannerKey++;
              s.line = "フィーバー 2倍！";
              s.mood = "fever";
              soundRef.current.fever();
            } else if (fever) {
              s.feverUntil = Math.min(s.feverUntil + 900, now + FEVER_MS);
            }
          } else if (landing.bouncedPeg) {
            /* 高い山にはじかれた。輪は山から離れて落ち、薄く残る */
            const peg = landing.bouncedPeg;
            s.combo = 0;
            s.missCount++;
            s.hitPegId = null;
            s.landedPegId = null;
            s.wobblePegId = peg.id;
            s.pendingStackPegId = null;
            s.bounceFrom = { x: s.x, y: s.y };
            s.bounceTo = bounceTarget(s.x, s.y, peg, landing.stackBefore);
            s.pendingMissed = { ...s.bounceTo };
            s.line = "山にはじかれた！";
            s.popup = {
              id: ++s.popupId,
              x: clamp(peg.x, 88, W - 88),
              y: clamp(peg.y - 56 * pegScale(peg.y), 76, H - 70),
              text: "はじかれた",
              color: INK,
            };
            s.mood = "sad";
            s.moodUntil = now + 900;
            soundRef.current.bounce();
          } else {
            s.combo = 0;
            s.missCount++;
            s.hitPegId = null;
            s.landedPegId = null;
            s.pendingStackPegId = null;
            s.pendingMissed = { x: s.x, y: s.y };
            /* 失敗理由を言葉で：届かない／行き過ぎ／左右ずれ＋次の一手 */
            const dx = s.x - landing.nearest.x;
            const dy = s.y - landing.nearest.y;
            const reason =
              s.y < 92
                ? "行き過ぎ"
                : s.x <= 20
                  ? "左にずれた"
                  : s.x >= W - 20
                    ? "右にずれた"
                    : Math.abs(dx) > Math.abs(dy) * 1.35
                      ? dx > 0
                        ? "右にずれた"
                        : "左にずれた"
                      : dy > 0
                        ? "届かない"
                        : "行き過ぎ";
            const close = landing.dist <= 1.9 ? "おしい！" : "";
            s.line = `${close}${reason}`;
            s.popup = {
              id: ++s.popupId,
              x: clamp(s.x, 88, W - 88),
              y: clamp(s.y - 36, 76, H - 70),
              text: reason,
              color: INK,
            };
            
            s.mood = "sad";
            s.moodUntil = now + 900;
            soundRef.current.miss();
          }
        }
      } else if (s.phase === "landed" && now - s.landedAt <= 540) {
        /* 弱い投げで少し浮いたまま判定された輪は、その場に落ちる。
           入った輪は柱の根元へ滑って落ち着く（瞬間移動しない） */
        height = Math.max(0, s.height - dt * 0.35);
        if (s.bounceFrom && s.bounceTo) {
          /* はじかれた輪は小さく跳ねて山から離れる */
          const t = clamp((now - s.landedAt) / 460, 0, 1);
          const e = 1 - (1 - t) * (1 - t);
          s.x = s.bounceFrom.x + (s.bounceTo.x - s.bounceFrom.x) * e;
          s.y = s.bounceFrom.y + (s.bounceTo.y - s.bounceFrom.y) * e;
          height = Math.sin(Math.PI * t) * 16;
        } else if (s.landedPegId !== null) {
          const peg = PEGS.find((p) => p.id === s.landedPegId);
          if (peg) {
            const k = Math.min(1, dt / 150);
            s.x += (peg.x - s.x) * k;
            s.y += (peg.y - s.y) * k;
          }
        }
      } else if (s.phase === "landed" && now - s.landedAt > 540) {
        /* 落ち着いた輪を台に残す：入った輪は段に、はずれは薄い輪に */
        if (s.pendingStackPegId !== null) {
          s.stacks[s.pendingStackPegId] = (s.stacks[s.pendingStackPegId] ?? 0) + 1;
          s.pendingStackPegId = null;
        }
        if (s.pendingMissed) {
          const id = ++s.missedId;
          s.missedRings = appendMissedRing(s.missedRings, {
            id,
            x: s.pendingMissed.x,
            y: s.pendingMissed.y,
            rot: missedRot(id),
          });
          s.pendingMissed = null;
        }
        s.bounceFrom = null;
        s.bounceTo = null;
        s.phase = "ready";
        if (!s.kbAim) s.x = RING_HOME.x;
        s.y = RING_HOME.y;
        s.hitPegId = null;
        s.landedPegId = null;
        s.wobblePegId = null;
        if (timeLeftMs > 0 && !fever) {
          s.line =
            s.rings === 0
              ? s.score >= buyPrice(s.buyCount)
                ? "輪を買う？"
                : "おわり！"
              : s.rings <= 2
                ? `輪あと${s.rings}個`
                : wind !== 0
                  ? windLabel(wind)
                  : "狙って離そう";
        }
      }

      if (now > s.moodUntil && s.mood !== "normal") {
        s.mood = fever ? "fever" : "normal";
      }
      if (fever && s.mood === "normal") s.mood = "fever";

      /* 飛んでいる間・2本目で置いた指も、投げられる状態になったらそのまま引き継ぐ */
      if (!pausedRef.current && s.phase === "ready" && s.rings > 0 && s.pointerId === null && s.pointers.size > 0) {
        const [pid, pos] = [...s.pointers.entries()][0] as [number, { x: number; y: number }];
        s.pointerId = pid;
        s.kbAim = false;
        s.phase = "drag";
        s.dragStartY = clamp(pos.y, 454, 574);
        s.dragStartRealY = pos.y;
        s.dragCurrentRealY = pos.y;
        s.x = clamp(pos.x, 40, W - 40);
        s.y = s.dragStartY - FINGER_OFFSET;
        s.dragPts = [{ x: pos.x, y: pos.y, t: now }];
      }

      let guide: Guide | null = null;
      if (s.phase === "drag") {
        const v = throwVelocity(s.dragPts, travelUpFrom(s.dragStartRealY, s.dragCurrentRealY), now);
        if (v) guide = predictPath(s.x, s.y, v.vx, v.vy, wind);
      } else if (s.phase === "ready" && s.kbAim && s.rings > 0) {
        guide = predictPath(s.x, s.y, 0, -(0.5 + s.kbPower * 1.4), wind);
      }

      s.height = height;
      setFrame({
        ringX: s.x,
        ringY: s.y,
        height,
        phase: s.phase,
        score: s.score,
        combo: s.combo,
        fever,
        feverLeft: fever ? (s.feverUntil - now) / 1000 : 0,
        timeLeft,
        mood: s.mood,
        line: s.line,
        hitPegId: s.hitPegId,
        landedPegId: s.landedPegId,
        wobblePegId: s.wobblePegId,
        stacks: [...s.stacks],
        missedRings: s.missedRings,
        popup: s.popup,
        feverBannerKey: s.feverBannerKey,
        bannerText: s.bannerText,
        guide,
        rings: s.rings,
        buyPriceNow: buyPrice(s.buyCount),
        wind,
        big,
      });

      if (
        !pausedRef.current &&
        s.phase === "ready" &&
        s.rings === 0 &&
        s.score < buyPrice(s.buyCount)
      ) {
        finishRef.current();
        return;
      }
      if (!pausedRef.current && timeLeftMs <= 0 && s.phase !== "fly") {
        finishRef.current();
        return;
      }
      rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafRef.current);
  }, [screen]);

  const toLogical = (e: ReactPointerEvent) => {
    const el = stageRef.current;
    if (!el) return { x: RING_HOME.x, y: RING_HOME.y };
    const rect = el.getBoundingClientRect();
    const scale = Math.min(rect.width / W, rect.height / H);
    const ox = (rect.width - W * scale) / 2;
    const oy = (rect.height - H * scale) / 2;
    return {
      x: (e.clientX - rect.left - ox) / scale,
      y: (e.clientY - rect.top - oy) / scale,
    };
  };

  const beginDrag = (pointerId: number, p: { x: number; y: number }, now: number) => {
    const s = g.current;
    s.pointerId = pointerId;
    s.kbAim = false;
    s.phase = "drag";
    s.dragStartY = clamp(p.y, 454, 574);
    s.dragStartRealY = p.y;
    s.dragCurrentRealY = p.y;
    s.x = clamp(p.x, 40, W - 40);
    s.y = s.dragStartY - FINGER_OFFSET;
    s.dragPts = [{ x: p.x, y: p.y, t: now }];
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    if (pausedRef.current) return;
    const s = g.current;
    const p = toLogical(e);
    /* ステージ外へ出ても追えるようキャプチャ。2本目・飛行中の指も覚えておき、置き直しで取りこぼさない */
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* キャプチャできなくても通常のイベントで追う */
    }
    s.pointers.set(e.pointerId, p);
    if (s.phase === "ready" && s.rings > 0 && s.pointerId === null) beginDrag(e.pointerId, p, performance.now());
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const s = g.current;
    if (!s.pointers.has(e.pointerId)) return;
    const p = toLogical(e);
    s.pointers.set(e.pointerId, p);
    if (s.phase !== "drag" || e.pointerId !== s.pointerId) return;
    s.dragCurrentRealY = p.y;
    s.x = clamp(p.x, 40, W - 40);
    s.y = clamp(p.y, 454, 574) - FINGER_OFFSET;
    const now = performance.now();
    /* 高速フリックでも途中の点を落とさない */
    const coalesced = e.nativeEvent.getCoalescedEvents?.() ?? [];
    if (coalesced.length > 0) {
      for (const c of coalesced) {
        const cp = toLogical(c as unknown as ReactPointerEvent);
        s.dragPts.push({ x: cp.x, y: cp.y, t: c.timeStamp || now });
      }
    } else {
      s.dragPts.push({ x: p.x, y: p.y, t: now });
    }
    s.dragPts = s.dragPts.filter((pt) => now - pt.t <= 140);
  };
  const endPointer = (e: ReactPointerEvent, cancelled: boolean) => {
    const s = g.current;
    const wasTracked = s.pointers.delete(e.pointerId);
    if (!wasTracked || e.pointerId !== s.pointerId) return;
    s.pointerId = null;
    if (s.phase !== "drag") return;
    if (cancelled || pausedRef.current) {
      s.phase = "ready";
      s.x = RING_HOME.x;
      s.y = RING_HOME.y;
      s.dragPts = [];
      return;
    }
    const p = toLogical(e);
    const now = performance.now();
    s.x = clamp(p.x, 40, W - 40);
    s.y = clamp(p.y, 454, 574) - FINGER_OFFSET;
    const pts = [...s.dragPts, { x: p.x, y: p.y, t: now }];
    const v = throwVelocity(pts, travelUpFrom(s.dragStartRealY, p.y), now);
    if (v && s.rings > 0) {
      s.vx = v.vx;
      s.vy = v.vy;
      s.v0 = Math.hypot(s.vx, s.vy);
      s.phase = "fly";
      s.rings--;
      s.throws++;
      s.popup = null;
      sound.throwSound();
    } else {
      s.phase = "ready";
      s.x = RING_HOME.x;
      s.y = RING_HOME.y;
    }
    s.dragPts = [];
  };
  const onPointerUp = (e: ReactPointerEvent) => endPointer(e, false);
  const onPointerCancel = (e: ReactPointerEvent) => endPointer(e, true);

  /* キーボードでも投げられる: ←→ねらい ↑↓ちから スペース投げる */
  useEffect(() => {
    if (screen !== "play") return;
    const onKey = (e: KeyboardEvent) => {
      const s = g.current;
      if (e.key === "Escape" || e.key === "p" || e.key === "P") {
        if (pausedRef.current) resumeGame();
        else pauseRef.current();
        return;
      }
      if (pausedRef.current) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        if (s.phase !== "ready") return;
        s.kbAim = true;
        s.x = clamp(s.x + (e.key === "ArrowLeft" ? -14 : 14), 40, W - 40);
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        if (s.phase !== "ready") return;
        s.kbAim = true;
        s.kbPower = clamp(s.kbPower + (e.key === "ArrowUp" ? 0.06 : -0.06), 0.05, 1);
      } else if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        if (e.repeat || s.phase !== "ready" || s.rings <= 0) return;
        s.vx = 0;
        s.vy = -(0.5 + s.kbPower * 1.4);
        s.v0 = Math.abs(s.vy);
        s.phase = "fly";
        s.rings--;
        s.throws++;
        s.popup = null;
        soundRef.current.throwSound();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [screen]);

  const best = bestQuery.data?.best ?? 0;
  const rank = result ? rankOf(result.score) : "D";
  const rankColor = rank === "S" ? BLUE_D : rank === "A" ? BLUE : rank === "B" ? PAPER : rank === "C" ? PAPER : INK;

  return (
    <div className="mx-auto flex h-dvh w-full max-w-[430px] flex-col overflow-hidden" style={{ background: PAPER }}>
      <SafeAreaTopScrim backgroundColor={PAPER} />

      {screen === "title" && (
        <main className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-safe">
          <div className="mt-3 flex items-center justify-center gap-2">
            <BirdSvg mood="happy" size={48} />
            <div>
              <h1 className="flex items-center gap-2 text-3xl leading-none font-extrabold tracking-wide" style={{ color: INK }}>
                わなげ
                <svg className="h-6 w-10" viewBox="0 0 64 40" aria-hidden="true">
                  <ellipse cx="32" cy="20" rx="26" ry="13" fill="none" stroke={INK} strokeWidth="10" />
                  <ellipse cx="32" cy="20" rx="26" ry="13" fill="none" stroke={YELLOW} strokeWidth="5.5" />
                </svg>
              </h1>
              <p className="mt-1 text-base font-extrabold">積むほどボーナス、山ははじく</p>
            </div>
          </div>

          <ol className="mt-3 grid grid-cols-3 gap-2" aria-label="遊び方">
            {(
              [
                { kind: "pull", label: "引く" },
                { kind: "aim", label: "狙う" },
                { kind: "throw", label: "離す" },
              ] as const
            ).map((step, i) => (
              <li
                key={step.kind}
                className="relative rounded-[12px] border-2 px-1.5 pt-2 pb-1.5 text-center"
                style={{ background: WHITE, borderColor: INK }}
              >
                <span
                  className="absolute top-1.5 left-1.5 flex h-6 w-6 items-center justify-center rounded-full border-2 text-sm font-extrabold"
                  style={{ background: BLUE, borderColor: INK }}
                  aria-hidden="true"
                >
                  {i + 1}
                </span>
                <StepArt kind={step.kind} />
                <p className="text-base font-extrabold">{step.label}</p>
                {i < 2 && (
                  <span className="absolute top-1/2 -right-3 z-10 text-lg font-extrabold" style={{ color: BLUE_D }} aria-hidden="true">
                    →
                  </span>
                )}
              </li>
            ))}
          </ol>

          <div
            className="mx-auto mt-2 aspect-[360/512] overflow-hidden rounded-[12px] border-2"
            style={{ borderColor: INK, boxShadow: `4px 4px 0 ${INK}`, width: "min(100%, calc((100dvh - 392px) * 0.703))" }}
          >
            <StageSvg
              hitPegId={null}
              stacks={PEGS.map((peg) => (peg.row === "gold" ? 3 : peg.id === 9 ? 2 : 0))}
              missedRings={[{ id: 0, x: 118, y: 342, rot: -6 }]}
              wind={0}
              mood="happy"
              viewBox="0 0 360 512"
              ring={{ x: RING_HOME.x, y: 474, height: 0, visible: true, pulse: true }}
            />
          </div>

          <div className="mt-3 flex items-center gap-2">
            <p className="shrink-0 text-sm font-extrabold">目標</p>
            {TARGETS.map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={target === t}
                onClick={() => setTarget(t)}
                className="flex-1 rounded-[12px] border-2 py-1 text-sm font-extrabold tabular-nums active:translate-y-0.5"
                style={{
                  background: target === t ? BLUE : WHITE,
                  color: INK,
                  borderColor: INK,
                }}
              >
                {target === t ? "✓ " : ""}{t}点
              </button>
            ))}
          </div>

          <p className="mt-3 text-sm font-bold" aria-label={`景品 ${prizes.length}/4`}>
            景品 {PRIZE_ROWS.map((row) => (prizes.includes(row) ? "●" : "○")).join("")} {prizes.length}/4
          </p>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-bold whitespace-nowrap">
              ベスト <span className="text-lg font-extrabold tabular-nums">{best}</span> 点
            </p>
            <button
              type="button"
              aria-label="音のオンオフ"
              onClick={() => setSoundOn((v) => !v)}
              className="rounded-[12px] border-2 px-3 py-1 text-sm font-bold whitespace-nowrap active:translate-y-0.5"
              style={{ background: WHITE, borderColor: INK }}
            >
              音 {soundOn ? "あり" : "なし"}
            </button>
            <button
              type="button"
              onClick={() => {
                const r = runSelfTest();
                setTestResult(`自己テスト ${r.ok}/${r.total} ${r.detail}`);
              }}
              className="rounded-[12px] border-2 px-3 py-1 text-sm font-bold whitespace-nowrap active:translate-y-0.5"
              style={{ background: WHITE, borderColor: INK }}
            >
              テスト
            </button>
          </div>
          {bestQuery.isError && (
            <div className="mt-2 flex items-center justify-center gap-2">
              <p className="text-sm font-bold">ベストを読み込めなかった</p>
              <button
                type="button"
                onClick={() => bestQuery.refetch()}
                className="rounded-[12px] border-2 px-2.5 py-1 text-sm font-bold active:translate-y-0.5"
                style={{ background: WHITE, borderColor: INK }}
              >
                再試行
              </button>
            </div>
          )}
          {testResult && (
            <p role="status" className="mt-2 text-center text-sm font-bold" style={{ color: INK }}>
              {testResult}
            </p>
          )}

          <button
            type="button"
            onClick={startGame}
            className="mt-3 mb-4 w-full rounded-[12px] border-2 py-4 text-2xl font-extrabold tracking-widest active:translate-y-0.5"
            style={{ background: BLUE_D, borderColor: INK, color: PAPER }}
          >
            スタート
          </button>
        </main>
      )}

      {screen === "play" && (
        <main className="flex min-h-0 flex-1 flex-col px-3 pb-safe">
          <div
            className="mt-2 rounded-[12px] border-2 px-3 pt-2 pb-2"
            style={{ background: WHITE, borderColor: INK }}
            aria-label={`のこり${frame.timeLeft}秒、スコア${frame.score}点、輪のこり${frame.rings}個`}
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1 text-center">
                <p className="text-xs font-bold" style={{ color: DIM }}>のこり</p>
                <p className="text-3xl leading-[1.15] font-extrabold tabular-nums" style={{ color: frame.timeLeft <= 5 ? BLUE_D : INK }}>
                  {frame.timeLeft}
                  <span className="text-base">秒</span>
                </p>
              </div>
              <div className="min-w-0 flex-1 text-center" style={{ borderLeft: `2px solid ${INK}`, borderRight: `2px solid ${INK}` }}>
                <p className="text-xs font-bold" style={{ color: DIM }}>点</p>
                <p className="text-3xl leading-[1.15] font-extrabold tabular-nums">
                  {frame.score}
                  <span className="text-base">点</span>
                </p>
              </div>
              <div className="min-w-0 flex-1 text-center">
                <p className="text-xs font-bold" style={{ color: DIM }}>輪</p>
                <p className="text-3xl leading-[1.15] font-extrabold tabular-nums">
                  {frame.rings}
                  <span className="text-base">個</span>
                </p>
              </div>
              <button
                type="button"
                aria-label="一時停止"
                onClick={pauseGame}
                className="shrink-0 rounded-[12px] border-2 px-2 py-2 text-sm font-bold whitespace-nowrap active:translate-y-0.5"
                style={{ background: PAPER, borderColor: INK }}
              >
                止める
              </button>
            </div>
            <div className="mt-1 h-3 overflow-hidden rounded-[12px] border-2" style={{ borderColor: INK, background: WHITE }} aria-hidden="true">
              <div
                className="h-full"
                style={{
                  width: `${(frame.timeLeft / 60) * 100}%`,
                  background: frame.timeLeft <= 5 ? BLUE_D : BLUE,
                  transition: "width 0.25s linear",
                }}
              />
            </div>
            {(frame.fever || frame.big || frame.combo >= 2) && (
              <p className="mt-1 text-center text-sm font-extrabold" style={{ color: BLUE_D }}>
                {frame.fever
                  ? `★フィーバー 2倍 ${frame.feverLeft.toFixed(0)}秒`
                  : frame.big
                    ? "★金80点"
                    : `${frame.combo}れんぞく！`}
              </p>
            )}
          </div>

          <div className="mt-2 flex items-center gap-2">
            <BirdSvg mood={frame.mood} size={36} />
            <div
              className="min-w-0 flex-1 rounded-[12px] border-2 px-2.5 py-1.5"
              style={{ background: WHITE, borderColor: INK }}
              role="status"
            >
              <p className="text-base font-extrabold">{frame.line}</p>
            </div>
          </div>
          <div
            ref={stageRef}
            role="application"
            aria-label="わなげの台。輪を上にはじいて投げます"
            className="relative mx-auto mt-2 aspect-[360/600] touch-none overflow-hidden rounded-[12px] border-2 select-none"
            style={{ borderColor: INK, background: PAPER, boxShadow: `4px 4px 0 ${INK}`, width: "min(100%, calc((100dvh - 272px) * 0.6))" }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onContextMenu={(e) => e.preventDefault()}
          >
            <StageSvg
              hitPegId={frame.hitPegId}
              wobblePegId={frame.wobblePegId}
              stacks={frame.stacks}
              missedRings={frame.missedRings}
              guide={frame.guide}
              wind={frame.wind}
              big={frame.big}
              mood={frame.mood}
              fever={frame.fever}
              burstKey={frame.popup?.id ?? 0}
              ring={{
                x: frame.ringX,
                y: frame.ringY,
                height: frame.height,
                visible: frame.rings > 0 || frame.phase === "fly" || frame.phase === "landed",
                pulse: frame.phase === "ready" && frame.rings > 0,
              }}
            />
            {frame.popup && (
              <span
                key={frame.popup.id}
                className={`pointer-events-none absolute rounded-[12px] border-2 px-2.5 py-0.5 font-extrabold whitespace-nowrap tabular-nums ${
                  frame.popup.text.startsWith("+") && frame.popup.text.length <= 5 ? "text-3xl" : "text-2xl"
                }`}
                style={{
                  left: `${(frame.popup.x / W) * 100}%`,
                  top: `${(frame.popup.y / H) * 100}%`,
                  color: frame.popup.color,
                  background: WHITE,
                  borderColor: INK,
                  translate: "-50% -50%",
                  animation: "popup-rise 0.95s ease-out forwards",
                }}
              >
                {frame.popup.text}
              </span>
            )}
            {frame.feverBannerKey > 0 && (
              <span
                key={frame.feverBannerKey}
                className="pointer-events-none absolute top-[16%] left-1/2 w-full px-2 text-center text-3xl font-extrabold"
                style={{
                  color: BLUE_D,
                  WebkitTextStroke: `2px ${PAPER}`,
                  transform: "translateX(-50%)",
                  animation: "fever-banner 1.4s ease-out forwards",
                }}
              >
                {frame.bannerText}
              </span>
            )}
            {paused && (
              <div
                className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6"
                role="dialog"
                aria-label="一時停止中"
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
              >
                <div className="absolute inset-0" style={{ background: INK, opacity: 0.45 }} />
                <p
                  className="relative rounded-[12px] border-2 px-4 py-2 text-2xl font-extrabold"
                  style={{ background: WHITE, borderColor: INK }}
                >
                  一時停止中
                </p>
                <button
                  type="button"
                  onClick={resumeGame}
                  className="relative w-full max-w-[240px] rounded-[12px] border-2 py-3 text-2xl font-extrabold tracking-widest active:translate-y-1"
                  style={{ background: BLUE_D, borderColor: INK, color: PAPER }}
                >
                  つづける
                </button>
                <button
                  type="button"
                  onClick={() => {
                    pausedRef.current = false;
                    setPaused(false);
                    setScreen("title");
                  }}
                  className="relative w-full max-w-[240px] rounded-[12px] border-2 py-2.5 text-lg font-extrabold active:translate-y-0.5"
                  style={{ background: WHITE, borderColor: INK }}
                >
                  タイトルへ
                </button>
              </div>
            )}
          </div>
          <div className="flex items-stretch gap-2 pt-2 pb-2">
            <div
              className="flex shrink-0 flex-col justify-center rounded-[12px] border-2 px-2.5 py-1 text-center"
              style={{ background: frame.wind !== 0 ? BLUE : PAPER, borderColor: INK }}
              aria-label={frame.wind === 0 ? "風なし" : `風は${frame.wind > 0 ? "右" : "左"}へ強さ${Math.abs(frame.wind)}`}
            >
              <p className="text-base font-extrabold whitespace-nowrap">
                {frame.wind === 0 ? "風なし" : `風 ${frame.wind > 0 ? "→".repeat(frame.wind) : "←".repeat(-frame.wind)}`}
              </p>
            </div>
            {frame.rings === 0 && frame.score >= frame.buyPriceNow ? (
              <>
                <button
                  type="button"
                  onClick={buyRings}
                  className="min-w-0 flex-1 rounded-[12px] border-2 py-2.5 text-lg font-extrabold active:translate-y-0.5"
                  style={{ background: BLUE_D, borderColor: INK, color: PAPER }}
                >
                  輪3個 {frame.buyPriceNow}点
                </button>
                <button
                  type="button"
                  onClick={() => finishRef.current()}
                  className="shrink-0 rounded-[12px] border-2 px-3 py-2.5 text-base font-bold active:translate-y-0.5"
                  style={{ background: WHITE, borderColor: INK }}
                >
                  おわり
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={buyRings}
                disabled={frame.score < frame.buyPriceNow}
                className="min-w-0 flex-1 rounded-[12px] border-2 py-2 text-base font-extrabold active:translate-y-0.5"
                style={{
                  background: frame.score >= frame.buyPriceNow ? WHITE : PAPER,
                  borderColor: INK,
                  borderStyle: frame.score >= frame.buyPriceNow ? "solid" : "dashed",
                  color: INK,
                }}
              >
                輪3個 {frame.buyPriceNow}点
              </button>
            )}
          </div>
        </main>
      )}

      {screen === "result" && result && (
        <main className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pb-safe">
          <div className="mt-4 flex items-center gap-2">
            <BirdSvg mood={rank === "D" ? "normal" : "happy"} size={64} />
            <p className="text-lg font-extrabold">
              {rank === "S" ? "名人！" : rank === "A" ? "お見事！" : rank === "B" ? "いい腕前！" : rank === "C" ? "その調子！" : "つぎこそ！"}
            </p>
          </div>

          <div
            className="relative mt-4 w-full rounded-[12px] border-2 px-4 py-4 text-center"
            style={{ background: WHITE, borderColor: INK }}
          >
            <div
              className="absolute -top-6 -right-2 flex h-20 w-20 items-center justify-center rounded-full border-2"
              style={{ background: rankColor, borderColor: INK, animation: "stamp-in 0.55s ease-out both" }}
              aria-label={`ランク${rank}`}
            >
              <span className="text-center" style={{ color: rank === "S" || rank === "D" ? PAPER : INK }}>
                <span className="block text-xs font-extrabold">ランク</span>
                <span className="block text-3xl leading-[1.1] font-extrabold">{rank}</span>
              </span>
            </div>
            
            <p className="text-3xl leading-none font-extrabold tabular-nums">
              {result.score}
              <span className="text-lg"> 点</span>
            </p>
            {result.isNewBest && (
              <p
                className="mx-auto mt-2 w-fit rounded-[12px] border-2 px-3 py-0.5 text-base font-extrabold"
                style={{ background: BLUE, borderColor: INK }}
              >
                ベスト更新！
              </p>
            )}
            <div className="mt-4 grid grid-cols-3 gap-2">
              {[
                { label: "入った", value: `${result.hits}回` },
                { label: "投げた", value: `${result.throws}回` },
                { label: "最大れんぞく", value: `${result.maxCombo}回` },
              ].map((s) => (
                <div key={s.label} className="rounded-[12px] border-2 px-1 py-2" style={{ borderColor: INK, background: PAPER }}>
                  <p className="text-xs font-bold">{s.label}</p>
                  <p className="text-2xl font-extrabold tabular-nums">{s.value}</p>
                </div>
              ))}
            </div>
            <p className="mt-3 text-sm font-bold" style={{ color: DIM }}>
              ベスト <span className="tabular-nums">{Math.max(best, result.score)}</span>点
            </p>
            <p className="mt-1 text-lg font-extrabold" style={{ color: BLUE_D }}>
              {result.score >= result.target ? `目標${result.target}点 達成！` : `目標まであと${result.target - result.score}点`}
              {nextRankGap(result.score) ? `・${nextRankGap(result.score)?.rank}まであと${nextRankGap(result.score)?.gap}点` : ""}
            </p>
            {result.newPrizes.length > 0 && (
              <p
                className="mx-auto mt-2 w-fit rounded-[12px] border-2 px-3 py-0.5 text-base font-extrabold"
                style={{ background: BLUE, borderColor: INK }}
              >
                景品「{result.newPrizes.join("」「")}」！
              </p>
            )}
            <p className="mt-2 text-sm font-bold">
              景品 {PRIZE_ROWS.map((row) => (prizes.includes(row) ? "●" : "○")).join("")} {prizes.length}/4
              {result.maxStack >= 2 ? `・最高${result.maxStack}段` : ""}
            </p>
            {saveFailed && (
              <div className="mt-3 flex items-center justify-center gap-2">
                <p className="text-sm font-bold" role="alert">
                  スコアを保存できなかった
                </p>
                <button
                  type="button"
                  disabled={submit.isPending}
                  onClick={() =>
                    submit.mutate({ score: result.score, hits: result.hits, throws: result.throws, maxCombo: result.maxCombo })
                  }
                  className="rounded-[12px] border-2 px-3 py-1.5 text-sm font-extrabold active:translate-y-0.5 disabled:opacity-50"
                  style={{ background: WHITE, borderColor: INK }}
                >
                  {submit.isPending ? "保存中…" : "再試行"}
                </button>
              </div>
            )}
          </div>

          <div className="mt-4 flex w-full gap-2">
            <button
              type="button"
              onClick={startGame}
              className="flex-[1.5] rounded-[12px] border-2 py-3.5 text-xl font-extrabold active:translate-y-0.5"
              style={{ background: BLUE_D, borderColor: INK, color: PAPER }}
            >
              もう一回
            </button>
            <button
              type="button"
              onClick={() => setScreen("title")}
              className="flex-1 rounded-[12px] border-2 py-3 text-base font-bold active:translate-y-0.5"
              style={{ background: WHITE, borderColor: INK }}
            >
              タイトルへ
            </button>
          </div>
          <button
            type="button"
            onClick={async () => {
              const gap = nextRankGap(result.score);
              const text = `わなげで${result.score}点（${rank}ランク）！輪は10個だけ、積むほどボーナス、高い山ははじく。${gap ? `あと${gap.gap}点で${gap.rank}ランク。` : ""}挑戦状${result.target}点、超えられる？ #あおまる商店街`;
              try {
                await navigator.clipboard.writeText(text);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
            className="mt-3 rounded-[12px] border-2 px-4 py-2 text-sm font-extrabold active:translate-y-0.5"
            style={{ background: WHITE, borderColor: INK }}
          >
            {copied ? "挑戦状をコピーした！" : "挑戦状をコピー"}
          </button>
          <div className="mb-4" />
        </main>
      )}
    </div>
  );
}
