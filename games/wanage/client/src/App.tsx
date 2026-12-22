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
/* あおまる基準v2（ゲーム色#3f9fd8）透過PNG base64埋め込み。外部リクエストなし */
const AOMARU_NORMAL = "data:image/png;base64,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";
const AOMARU_SMILE = "data:image/png;base64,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";
const AOMARU_WORRIED = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAeAAAAIICAYAAAC2Kz3nAAAQAElEQVR4nOzdCZxXZb0/8M+ZBQaYjX1nRnZEEAQVtxzMPS21rNsqVtelW/em91b+63aF9rqV3WwRW8TKyiy1rFyLITSxRFBUEBdmWGSHGXYYmPM/399wYBh+57c85znnPOecz7vXvJiY3+D8nnnO+ZxnLwERERGFrgREREQUOgYwERFRBBjAREREEWAAExERRYABTEREFAEGMBERUQQYwERERBFgABMREUWAAUxERBQBBjAREVEEGMBEREQRYAATERFFgAFMREQUAQYwERFRBBjAREREEWAAExERRYABTEREFAEGMBERUQQYwERERBEoAxGlS/0NDcf8/6Y7GkFEobNARMnkBK1l27fKp86F3pD39bY9W/5oLylZwFAmCh4DmCgpnMAtaW8/17ashoICNxc3jFffOQdEFAgGMFHcHW7p+g7dbJwgZggTBYMBTBRXQQZvVwxiIu1KQUSxUzLiOgneec5HPcIg3do102C3Ll4AItKCAUwUM1bd9fMty5qFsDGEibRiABPFhUyyqpm2KrRWbzYMYSJtOAZMFAcSvrY9H4Zot6yZXKpE5A93wiIynIz3mhS+wl1fTETqGMBEBpPwdbp9Z8MwmZnXXXfUIqKiMICJDGVq+LrYCibyhwFMZCDTw1ewFUzkDw9jIDJMUOFbUz8s69+3Nq2FKmkF20AjiKhonAVNZBLNs50ldOsazjjyuZfmxqexunERVHBGNJEatoCJDKJrXNUN3lyh25m8VlrCKq1hOQCina1goqJxDJjIEIe3l2yAT5NnXZ35KDR8O3+fCjl9CURUNAYwkQF0jPtK4KoEb2cjGmaAiMLBACaKmCnhK2rrh6NYoZzGRJRADGCiiPntwnXDVwf5t5RCnMuRiIrGSVhEEcq0fn20IKXL2J3lHCVOxCIqHlvARFGRVqOPrufOS4x08tuNTUSFYQuYKCJ+lxzp6nYmomiwBUwUAb9LjoIMX5WJWERUPLaAiaLgo+tZxn3ZTUwUfwxgopAdnnilxJRJV0TkHwOYKGw+Wr9hhG9L0xoQUfAYwEQh8tv6JaLk4CQsohCpbrrBrmei5GELmCgkfjbdYPgSJQ8DmMhwYXc9qxxJ2F5SsgBEVBQGMFEI/By4EHbrVyWA0XRHI4ioKAxgIoNx4hVRcjGAicIQk9Zvc+PTKJbNQxiIlHAWNFHAVJcexaX1a9l2I4ioaGwBExkqipnPqxsXgYjCwQAmCppC93MUrV+lyVfgDGgiVQxgogD52fkqbMpbUHIGNJESBjCRgWLT/Wzbs0FEShjAREGKSfezyuxnIvKHs6CJglJ/QwMSrn31nXNAREoYwEQBKWlvPxcK4tL9zPW/RP4wgIkMEqfuZ67/JfKHAUwUENWjB8MkS49U1/7K+4vTLG8i03ASFlFALIWjB2vrhyNMfiZfZd6fhHDd9bPd2dAcEyYqHFvAREFQnIBVUz8MYZHwVd184zgy29v5YIuYqHAMYKIAqEzACjN8RSDbTjKEiQrGACYyRNit38AwhIkKwgAmCoDpE7ACP3RBuqRTsA6ayA8GMJEhwp6AFTTLttkKJsqBAUwUAJUZ0GGPAQctUwZsBRN5YgATUWBUdwMjSgMGMJEBwm79hrXjVhw2IyGKCgOYSLcYdLvKftNhhL5KVzxRWjCAiVIqikMfiOgoBjBRSkkL+JzZN+XsjpbXyIe8RqXFzBOTiLxxL2iilJOWcOfWsGxPmS1stW5dSUQMYCI6lldLN/DNO4hShl3QRLo13dGIIpnesuSZwUT6sQVMRHmptn55PCGRN7aAiQKgMvnI1FawauuXE7CIcmMAE5EnCV/V1i+7n4lyYxc0EWUlLXI/E6/Y/UyUG1vARAFQaf21NK2BSV6Ydx+U2fZsEFFODGCiALSXlCxAkUwaA/YVvmDrl6gQDGAiQ0gAmxDCEr6+fg62fokKwjFgIj+6HLzgHr9n23YDYsh3+IKtX6JCMYCJCnE4aCVg3SP2Mif92Paxr7MsHP6aEpl1PHnW1YiClvC1rJkgooIwgIm6Ohy2lm3fmvmzc9A6AasaroWIogta/pta9nmWrufmuY0gooIwgCndnLDN26oNmddhCEHws873GE74suuZqDgMYEqXToF7JGwDbtUWS5YjhRHA2sIXHPclUsEApmTr1J1sauB2FXQ3tLYu58M47kukhgFMyeOE7pHx25jORg6C7uDN4LgvkTIGMMVftlZujAXR/axjhnNXctiCrbDhCBF1MLknjii3wy3dTOgmiCxD0hXCgbR6PbinH7nbcB7ZDUzhfGSiNGAAU7wkNHRdEry61gFL6PrdUlInCehjwpnBTCnHACbzdZ25nFA6w1fonOUcqMNbV3ImNaUNA5jMlfDWbmcjGmagruEM6LRw9m2IJTeQ2UqmhGMAk1kSHLqdx3Xdz2vrhwcy6So2rd9CMJApoRjAZIaYBq9XqGb7ephMG//Vil3WlBAMYIpWjILXDVO3qziqcC1EogO4E3diF8OY4ogBTNEwOHjdYJU/3dasyWHrJbZjwKrYMqaYYQBTuAwMXglXN2zjGLReEjUOXCyGMcUAA5jCYVDwdu5KTlLgZhPEDlixw5OayFAMYAqWIcErQRuHsdsgMIQ7cLyYTMMApkCUjLjuVljWbEQkTa3cQkgAyzGH7udsFbOLmqLHACa9ImzxJnUsNypeIe0GufuaWIc5g5gixAAmPSIOXrZ0o9e5le3+/9iEM4OYIsAAJt+suuvnhx28DN14cYPYDWhjZ2cziClEDGBSFsU4L4M3WWSplDAtkDlhi8LAAKbihdzdzNBNDyMDmcuYKCAMYCpKmK3eIE4IongxKpAZxKQZA5gKE2Krl8FLXozY3YtBTJowgCmvsFq9DF4qlDvjOrIwZgiTBgxg8hZSq5fBS35E2k3NICYfGMCUnRO+JbY9HwFi8JJuUYSxzJi2LWsOmu5oBFERGMB0nKC7nBm8FIbQx4vZGqYiMYDpGEFuqsHgpSiEPl7MIKYCMYCpQ4BdzlzHS6YIrVXMEKYCMIApsC5nBi+ZikFMJigFpVqmy9myZkEz6W4ed8VFqKitBpFp5MQsdzgk0AMjLKvBqpkGu3XxAhB1wRZwWgW0xIitXoqjUFrEbA1TF2wBp5B0OTvBO8/5qIdGbPVSXIXSImZrmLpgCzhlghjvldbu5FlXgygpgmwRZ9YNN8+dCUo9BnCKBBG+ErzsbqakCjKI2y1rJjfvSDd2QaeE7slWErrS3czwpSSTrmkRRLe00/qZxS7pdGMAp4DuzTU41ktpEuj4MMeFU40BnHBBhC93s6I0Cqw1zBBOLY4BJ5XmZUZcXkR0VFBjwxwXThe2gJPo8LaSupYZscuZ6FhBtYY5LpwuDOCk0bynM7ucibILbGyYXdKpwQBOEo3h685yHjhlIojImwSxfHR3eoi0BTFDOBU4BpwUmsOXG2sQFU/32DA37Ug2toATwN1aEhq4471EVDzdY8OZeRy10xvQuvhuUOKwBRx3Glu+HO8l0kMC+IV590EXtoSTiQEcZwxfIqPp7JJmCCcPu6BjrKRm2ipowPAlCobOLml2RycPAzimDu9wVQ+fGL5EwWIIkxd2QceQrlONeJIRUXh0jguzOzoZGMAxw/Alijdd48IM4fhjF3SMMHyJ4k9XlzS7o+OPARwTOsKXZ/gSmYEhTIIBHAdyspHPjTbc3a14oAKRGRjCxAA2naa1vjzNiMg8DOF0YwAbTsdaX475EplLZwjzAId4YQAbTMdaX1nnyxONiMymba0wT1GKFQawoTIHLFjWLPjATTaI4kNnCNu9T12AlmebQEYrARlHx4xnhi9R/Mg1K9euX7r2iKdgsQVsIKt2eiN8YPgSxZe2ljAnZRmPAWyYw63fBihy1/oSUXzpCGFOyjIfA9ggfrue3bW+RBR/WlrCnJRlNAawQfx2PXOtL1Gy6AphTsoyEwPYEH67nrnWlyiZNHVHz2IIm4ezoA3gt+tZJl0xfImSSyZV+r3GLdu+FWQUtoCj5nOfZ854JkoH2VBHWsH7W3ZABSdlmacMFCm/6/WSGL6FdrWx1U8iTfVFrvcX5t0HZU5Pm9PjhvbVd84BRc4CRcZv13Ocx33lptnStOaYm6ffdY9SFm55yLgZAzoZ3Hrh1hff62MR77oi799XCDvaLWsmmu5oBEWKARwRHeO+cWr9yk2jufHpI5+HhaEcL27diKKuCLmu4lBPpHxWNy6CKhtotJvnzgRFigEckZK6620oikv4RhW6+bhb/XHs3AxuPTGpjgjTw1hawb7KzLZnsys6WgzgCPht/Z4z+yaYytTQzYZLt6LntyUXFlPD2G8Isys6WpwFHTYNs57ddYGmcGdmrnzw0czNVD5XnakZpo1LX2YrOGLL5v0WcSB1XOqL+7BgyjVYUVuT+bl8qOd+0dFhAIespPqUa1Q33DCx61laMCsffCxzE4hD6HYlN1LuHhYNN9TiRn5uU4JY6q78DKrlyKVJ0WIAh0jHrGdTSPBK68X0buZ8ZG0lAzga8sAWxwB2mRLEbv1Vvha5VWVkuA44TD5nPZvA1AkzqjgGTH5JCMtHlD1U8t/1s0RLdsmSmdGgUHESVkj8tH5N6HoOKnjdAJQ/O7ci8gVj559D1oe6ipnQw13EolfMJCyvutL5a7m4a887/3/d9TnqGfYLZ98GZZwVHToGcBjqb2jws+NVlLOedQev3Cjdm1OQrc/ON9tsN1qGrzmyhXDXsA2jruicjR1V/fK7SUd781xmQohY2CGIa+tXx447wr156thQ3i95T+x2NpMJvxvdYRzFUjc/S5O4QUe4GMABi3PXs5/uLJNCl0iFjjCWuh/25EnfrWCuDQ4NJ2EFzLasBtWnnCjD191Mo1huFzNDl+LO3cbUneCkEsbuEE6Y17L8zPLwrvrgIMNl7WychYLLkAIkrV/LsmZBQdQbbhQ7QUUu+nFXXJS50XBZDyWNu97WVcya92yTxoIm/z1fRxdybXAoGMABsmqnN0JR1Gt+Cw1gBi+liQSbrB0XxRyDGMXDtK9dsrg2OBQM4IAcHvttgAITtpuU/36+Liz5OSV8GbyUNnJ9uN3K+YI4qodp3xt0cJvKwDGAA6La+jVpeYzXFnfyRH/aJz9i3J7URGHLF8RRP0z76YqWbSrZCg4WB9oD4Gfms4knHbkTsnieLlFuJl4rfmZFc1lSsNgCDoBVM61BpfvZxJOOhPxMPLSAKD8TrxU/XdFsBQerBKSVn9Yvd2YioiD4WRoo+0SDAsEANoQphy0QUTKpPuA7reAGUCC4EYdubP0WxW5vx/6du7C/ZScOOH+27d6Dg3v349DBg7CdD2GVlaHU+Sjr0R3lvXqiW1UlutdWobvzp1XCZ8g0Y/0pnLuxiEpXtPTs8aAG/RjAGmW6nxWkqfW7Y9167FzjfKzdgN3rN2HP1u3wo2ff3ug1eACqhg1C1fDBqB46GJRcrD/+yIO+0oSsZdE2gAAAEABJREFUjoYFA1gzzoLWqKTuehsKTJz5rMuhA23YtuJ1bF35Bra/3uy0TvYhSGU9KtB7VB36jh2JPuNHobRbOSi+WH/0Uz6sgccVascA1kR18lVSj8Xb5twwN72wAptfWikXLiJhWeg/cSwGTB6PPs4NleKD9Sc4fpYl8bhCvbgMSRPVjTei2qYuCPahQ3jzH0vx6oOP4c1nlmLPpq2ImvwMm5e9gi0vveqMFx5CldPdyHFjM7H+hEOWJSlvzsE9orXi04wGaW/9yo1z7d8XY93Ti9G2J9guQr/Ke1Zg6BnTMOzMabBK+fxpAtaf8LEVbAbegTRQ3XgjCa3f9f98Hi/f+xC2OuN07W0H4VdJiYW+vSsxsF+181GFfs7n1ZU9UFZWgn3723z3RsrP2LJqDTYseRGl5WWoGjoIFB3Wn2iwFWwGPsn4lLRtJwvV0rwWTU88hZ1r3oSK6soKnDb1BEydOBwnjR2K0Sf0R/2wfhjUP/cOQhs270DT2i14bdVmvLhyHZa8tAb/WLIKO3aptZyqhg9B/flnobaOW2yGifUnemwFR4+F6FMau59XPbEQa598FsWa4dwwL5l5Es4/58TM5zotcm6iTyx8GQ/PfzHzebGGnT0dJ5x/Dih4rD/m4IzoaDGAfUrT0qM9W7Zj5f0PY+ebGwv+nrEnDMT7rzwN73n7qRhTPwBhWLlqI37z0GLc88Azmc8LVTVkIMZedQl69usN0o/1xzyqrWAe0qAHA9iHNLV+t7y0Esvv+1PBr3/r2RNw4wfegisvnoooPfDIEvzwF3/DX55cXvD3TLj6beg3cSxIH9Yfc6m2gtstayaa7mgEKeMkLD9qp8+W00JQpKgO6Fa1+m//wGt/+ktBrz3vrPH4wZffh9k3XY4Jo6PfVUh+hg9eNQNnnDIS6ze1YtWaLXm/Z8vLr8IqKUVN3VCQf6w/Zquorcl67ncB6tG6+G6QMgawDyW10+ehSKYeOejltT/Pd8br/pn3daPr++P2L7wX3/jsOzGqrj9MIz/Th945A+NGDsQLy9diW8uenK9vXbUmsySmzxi9Y41pw/pjfv1RnRGdOaqwdTHHgX1gACs63P3cgCLFZumRbWPFA49g43Mv5n3pf153AX7/449h0njzn/hPGjcUH79mJnbvPYCnF7+R87W71m3A3m0t6Dd+dGZXJCoC60+s6o9qK5hnBfvDAFal0P0s4TvuiotgPOfmufy3f8aWF1/J+TJpFdxz+0edsbpznftLfAJKftYLZCat06246Lk3sL3VuzWzZ+MW7NmyDf1PHMMQLhTrzxFxqT/SCl7duAgK2A3tAwNYkUr388ApJ8ai9bviwUexZVnum+c7Lz0FD931cUwcOwRxNVq6Fd91Bl5r3ozlr673fN2ezVuxt6UV/SaMBuXH+nOsuNQf5W5otoKV8ZFegers5zgsPXrt4flY/8zSnK+55WMX48ufvgI6HTrUjlffWIM16zZh05btaN25G/v3Hch8rXtFN9RU9cKAfr0xfOgAjBk5HKWlevfj/ezXH8DXf/hoztcMPm0KRl/KlRe5sP54M73+KG/MwTXByngesALbGfst9slFup9Nt+bJf+a9eX7n1nfjE9eeB782btqGvz75HJ56Zhn+sWQ5lr38elHfP+nEUTht6gScdfoknHf2KRg4oA/8+MpnrsTgAbX45Jx7PV+z/h9L0b26EsPPPhV0PNafeNcfuUfJR7FLkuyOuTAMYAVsAStQ2XzD9LW/W5a/huX3PpTzNT/+xodw7bvPhCppldz7wF9w/x8XYMHfl0Knc8+cgqsuOxfvufKtmdaOqrt+83d89NM/y/maCe+5nN3RXbD+dIh7/eGa4HAxgIuUxO7nvdtbsPj2u2G3t3u+xs/N8+WVTZg77/f46S//hIMHDyFIZWWl+PD73obrZ70DJ46th4qf3vsU/vUzP/f8uhxHN+0T16BH71oQ609Xca4/3BkrXJyEVSzF2c8Dp0yEqV765e+xv9V78sVtTrfhDR94C4q1avV6fPaLc/GxT30Li59/Be3twR+sLv8N+W/defcfsO7NzZg4/gT0rqkq6t+YetII1Fb3wKMLPJZl2DZ2vrkJg045CcT601Wc6w/XBIeLAVykpM1+bvrrU9i8bIXn1z91w4X43CcuRbG+/t17cPWHP4+lL76GqMh/+/s/uR/lZWU4+/TJRX3vjKkjsXffAfz92exjiwd27My0+GpPGIE0Y/3JLs71h2uCw8MALoLq5humbj25Y816rHzQe+bmFRdNwY++/kEUo8lptbzjg/8P9/z2cZii8akleLzxn5h51lTUFtGaOf/sCXj+5TV45fXsG/LvaF6H3qPq0b3IFlJSsP7kFtf6wzXB4dE7Fz/hbMWdr0wlrRcvdUP74M6vFXfzvP9Pf8OEMz+AfzxX+Mb1YZGfSX42+RmL8aOvfyhTFl5ylWHSsf7kF9f6o3LfcrqhG1B/QwOoYGwBFyFJ3c8bl7yENxct8fz6z7/zYZx8YuEX4f9+75f4xC23wXQyg7Z7t3Kcddqkgl7fs0c3jK4fgF/9Ift+xjJWVlFTjcrB4RyVZwrWn2TXH+VuaMu6m93QhWMAFyhp3c/Lf/NHHNy3P+vXZJ3mvxexVvMzc36IrzljdnEx/8kl2LlzDy5oKGw95tiRAzPbDf5jafaD2ndv2oKhM6I9Ni9srD/Jrj/shg4HA7hQCZr9vO7pxdj84sqsXxsxpA9+/5OPoazAnYJu+u/b8f2f3o+4eea5l7F12w5cfN7pBb2+4Yyx+MX9z6B1597jviZBVNa9G6qHx3dbxWKw/qSj/nA2dPA4BlygzPhGkUwd/133tHfX4eybL3e62ArbIO2zX5qLO+Y9iLiSn13eQyEqupdnysZLrjJNGtafDkmvP8obB3EcuGBsARfCqVBOAM9CkUzsft7w7DJs8lg2cub0Ufi/2e9BIb5752/xxW+p9zRNnTzWaT2chpnnTMPJE0ejV88KNK/diLAtevYlVFf2wunTTsz72iknDscTTy7Hmje3H/e1Q/sPoHtlJSqHDESSsf4cK8n1R3lNsG03Oa3gBaC8uBd0AUra288t9igxU1u/G557wfNrn76+sKMSH/nrM/jMF34IFe96ewM++8kPYcLYuuO+tm37Dvzgrgfw5W//DGGS9zJ29PCCuhM/fcNFuOKjP8j6NSnbQdMLm5wTV6w/x2P9ORb3hi4cu6ADYmIAtzhPs7IDTzbSern8gvybDWzd1or3/utsqPj+N27Gz3/w+aw3T9GndzX+++Zr8PTDd2DMyHDLT96TvLd8Lj9/Ms6YNjLr16RsWxT20Y2LONWfsaPCXXmQ1Pqj0g2tMlyXVgzgQijs/WyiXDsW3fD+wrYK/PC/fxX79h9AsX7ynVsye+wWYsqkMXjw51/NHB8XFnlP8t4KIQfIe8lVxnEXp/rzwM++wvqjgXJDguPABWEAB8TEk482v5j9kPShg2rx/ivzd5/96OcP4bHGf6JY11/zDrzvXRcU9T0j64bgti99AmGS9ybvMR8pKymzbLzKOAlYf3JLav1RCeHMsB3lxQDOI7P+NwG2vvJ6ZqJHNoXcPHft3osvfPMuFKu8rBRf/tx1UCHHwxW7B69f8h5379mX93VeZSZlLGWdNKw/hWH96aCya2AaMYADIGf/mmbbq6s8v/buy6Yjn2/94NfYsjX/GFdXl5w/IzNDVdU7L29AmOQ9fvP7v8r7ulxllqus44r1pzBJrD8cBw4OAziPpDzJtbzWnPXvTxo3BFMn5p6w0rJjF/5vbvFnhIpTp+ZfnpHLmaeGv5GJvFc5/D0XKTMpu2y8yjrOWH8KJ+9V3nMucao/HAcODgM4D5UnOdP2ft6zZRv2eazlu7gh/5mkP3bGtfZ6bDuYz9BB/eDH0MH9ETZ5rz/62R/yvs6r7KSspcyTgvWnOPJef1zAWHCc6o/S4Qy2nYjhuyAxgHNRfIIzbQnSzjXrPb/21rPGI595v3oYqtoOHoQfBw8dQhQKec+5yi5XmccN60/xklZ/TD7VLc4YwDmozOQzsaLuWOt9MZ87YyxyeWLBs3i9aR1U+flesfL1NYiC/Nzy3nPJVXa5yjxuWH+Kl7T6o9Krx3Hg/BjAmpkYwHs2bMn696edXJ93394H/7wQfvzt6efhx18XPoeo5HvvUnZShtl4lXkcsf6oSVL94ThwMBjAuSRkA47dm7NfzFMm5n+q/fMTT8MP2Sv3hZfVl1X88K7oNusv5L17laFXmccR64+apNUfjgPrxwD2ovjkZtoGHAd27cahA21ZvzZxbO7jz5YuexXrN26FX1/85jyouPnzt6M1z2zSIMl7lzLIxasMpcyl7OOO9Udd0uoPx4H1YwB7SMpOLvtadnp+bcwJA5DL3599ETr88bG/49av/6So75FN9aNsvbjylUGuMsxV9nHB+uNPkuoPx4H1YwBrZOIGHG07vVsAI4b2RS7PPb8Sunzj9l/ik5/7Lmzbzvva2V//Kf7z89+DCfKVQa4yzFX2ccH640+S6g/HgfVjACdc2569nl8bPKAGuby44g3oNPfu32P8Ge/HbT+8F81rNhzztZbWnfjFfY9hSsO1+Prt98AU+cogVxnmKvu4YP3xJ2n1h93QevE8YA+yA1ZxJwCbtwGHOOixAUJpaQlqq3vk/N7XV/lbApLN6rUb8dkv35n56Ne3Bn1qq7HbudGsW2/mpKV8ZSBlKGV56FD7cV87qLj5hElYf/xJWv2RAG4t8shEGc5z3l0j6DhsAXtQGbsw8enwUFv2CTS9enTL+X3bnfEn2UA/SLJvrqzTNPXmKaQMtucZi/MqS6+yjxPWH3+SVn9UGhk8mMEbAzjh7Pb2rH/fLc/6zc1bW0Ad8pWFV1l6lX2csP74l+b6Q7kxgLNRmDQQt7GRfJNZdu7aA+qQrywKmRiUNKw/hUt7/eFMaG8M4CySdJh0SWlp1r8/cCD3Hrltbf724E2SfGXhVZZeZR8nrD/+Jan+cBKWXgxgTUytmCXl2bu3du7OfWi4ZRU7BS258pWFV1l6lX2csP74l7T6o3Sv41KkrBjACVfew3um6pZt3usMe/ToDuqQqyxylWGuso8L1h//0lx/KDcGcBYqs/ZMXIIkynt6X8RvbvSeHNK7pgrUIVdZ5CrDXGUfF6w//iWt/qi0gJM0rKcTAziLJE0a6FZd6fm11eu8D/0eOKA3qEOusshVhrnKPi5Yf/xLWv3hUiR9GMCamDoGXFFb7fm1las2eX6tW3k5hg7uj7STMpCy8JKrDHOVfVyw/viT9vpDuTGAE66sR0XmI5sXX8m9S8/4MSOQdvnKwKsMc5V7nLD++JPE+qN0LCGXImXFAO4qgWuAew7ol/Xvl7y4Ouf3TZ44GmmXrwy8ytCrzOOI9Ucd608nnAl9HAZwFyqTBUwP4MpB2bsCX1ixDi07vLcLPG3qeKRdrjKQspMyzMarzOOI9W2uGdkAABAASURBVEddUusP1wPrwQBOgephgzy/tmDRK55fO/v0yUi7XGWQq+xylXncsP6oY/2hXBjAKVA1Yojn1x5fuNzza/361uLM005CWsl7lzLwkqvscpV53LD+qEly/VEaB7btW0HHYAB3kaQ1wK6Kmmr07J/94O+H57+Y83svv/AspFW+9+5VdlLWUuZJwfqjJsn1x/R7XlwwgDWIw3hI71F1Wf++ae1WLHhmpef3XXVZetfP53rvUmZSdtl4lXWcsf4Uj/WH8mEAd5HU6fK9x57g+bXfPLTY82sjhg3E2y8+G2kj71neu5dcZZarrOOK9ac4rD9UCAZwSvQeOQLdPXbW+cUDi7D/gPeJLR/5wGVIm1zvWcpKyiwbKWMp66Rh/SlO0usPZ0HrwQBOkX4Tx2X9+1279+PHv3rS8/subDg1VTNa5b3Ke/YiZSVllo1XGScB609hWH+y42Ycx2MAp8iAyd5rEu/4xQLkctON70Fa5HuvucoqVxnHHetPYVh/qFAMYJ/i1BVTOXgAaj26t15+dT3u/u3Tnt976fkzUjGWJ+9R3qsXKSMpq2ykbKWMk4r1Jz/WHyoGAzhlBp8yyfNr/3vHY8jl1k9di6TL9x7/945HPb+Wq2yTgvUnN9YfKgYDuLMU7FXa76Sx6DUw+z6zy19bj2/d+bjn9544rh5f+dx1SCp5b/IevUjZLH9tQ9avSZlK2SYd64+3tNUfTsTyjwGcQkPPmOb5tVu//QeseXO759dlfOuyC89E0sh7yjV2J2UiZeMlV5kmDevP8Vh/CsQDGY7BAE6hgVNORNWQ7GsU9+5rw2e++ruc3//9r9+M+uHJ2atW3ou8p1ykTKRsspGylDJNC9afY7H+kCoGcEoNP/d0z6/d+9Cz+Om9T3l+fUD/3rjr9s+irKwUcSfvQd6LvCcvUhZSJl5ylWVSsf50YP0hPxjAPsV1HKTvuFHoN3GM59c/8T+/xksr3/T8+ozpE/HLufHfW13eg7wXL1IGUhZepAylLNOG9acD6w/5wQDuROUs4Dirf+vZsCwr69f27W/DdZ/5ec7vv/yis3DPHf+DuJKfXd5DLlIGUhbZSNlJGaYV60+66w8nYfnHAE6xHn1qMfIi72eORUtW4Zqb5yEX2XD+d/O+jB4V3REX8rPKz5zvoAB571IGXqTspAzTivWH9Yf8YQCn3JAZU9F3wmjPr//i/kX4zFfvz/VPZDYe+Mv938GEMeaf4iI/o/ysuTZLEPKe5b17kTKTsks71p/sWH+yS1svYz7xnwWhScmI6251+oRmo0jSDRP3szH7jB2JTc+/jEP7D2T9+t8Xv44Sp7vs3Bne6xQHD+yL9199Idas24gXV3g/9UfpX658K+776RdRl2cG7hf/70/4yvce9vy6bJg/6Zp3oaSUl49g/TlWWupPa9PazEdRLKvBqpkGu3XxAhADWFh11893xmNmQUESAlhuBJXDhmDjEu/D1RsXrZTN1HPeRLt1K8cVl56DIYP64cmnn8f+A20wQU1VL3z7S5/AnM98JPMz5vKF7/wRc5yPXCZ+4Cqn67AG1IH156g01R+lABYM4SPSHcD1N0hFuMvPKR11DWegorYacVdRU+W8jxpsXfG652sWODfRXbv34cK35F6zOHXSWHzo3Rdj5669WLJsJaL0kfdfhl/dORvnzDg572s/9eXf4ms/eCTna8ZecRH6jhsJOhbrT/rqj+X8b+PSl6FEQrh2+uy0B3FqA1i6nJ3gned81MOHgVMmJiKAReWg/pnWTMuqNZ6vefq5N/Dqqk244qIpnjNgM/9Wrx649IIzcOlbZ2Dn7j14+ZUmhOnqd8zEj7796cy5rPKz5NLebuODn7wLP/rlwpyvq3/rWRhy+hRQdqw/6ao/+1t2qAewK+WtYQtpI61e275V19mU58y+CUmz6vGFWPvUszlfc+rJ9Zj7tQ/g5AmFLUWQG+i8Xz+MX/7ucWzd1oog9HW69d73zgsw618uybknb2fPL1+L62/5Bf75fFPO1w07azpOuOAcUH6sP8dLav1ZOPs26GA7oxR289yZSJlUBbDqRCsvMv47edbVSKI3Hl2AdU8/l/M1ZWUl+O6cf8H1738LivHQo0/h4ScW4Ym/PYs16zbBj+FDB+D8t0zHJefPyLsms6u59/wN/37rr3HwYHvO1w0945Scy23oeKw/RyW5/rww7z61cWAvtj27ffWdc5ASqQlg3eErRjTMyIwBJ9WqJ57E2if/mfd1V11yCr52y5UYVdcfxVr5+hosfv4VLFvudE06nzev3YhNm7ejdccu7Ds8q7aiezfUVFdmtvurGzYQY0YNx6QJIzHt5HEYO6r4CXCvN2/GLV97APc//Fze1w47+1SccH56N9vwg/Un+fVHwldCWKsUhXAqAjiI8B0wZbwz/jvBGf+tzXwk1RrnBtrk3EjzKS0tweybLsdnP34JTCbLQ2bf9hAOHWrP+9p658Y53LmBRs1tYTQ3Pn3c37ncXYncP015MGT9ib7+BOXgvn3Y19KCdYuWYNPSFdAqJSGc+ADOLDHSNN7rcsPXlfQQ3vTCCrxy/8MFvfaE4f3wX9dfgBs+YFaX2x2/WIBvzn0cq9ZsKej14666BAMmj0cUugauny4+6aURUQYy60/ySPDKh2vj0uXaQzgN48KJDuAgwnfkxeeg16DjDyRPegjvWLser9z3J+xr3VnQ6+uH9c3cRD/yL2ehT20vRGFby2785NdPZW6eTWu3FvQ9spxm3NVvQ/WwwQibBK2ErtYxtU6iDGPWn+ToGr4uhnDxkhnAmmc6CwldafVmC19X0kP4UFsbVv7+MWx5sfC1mbLS5P1Xno73XDYdl543CWH481+X4d4/Pot7HnjG6ckq/Pv6nTQWY99xIUrLyxGmoIO3q6iCmPUn/nZt2JDpes5FdxBnQtiy5qDpjkYkTPIC2AnfEtueD426djnnUzloEMoqKmC6EqdqD8B+9LHaUGW3oQfaUWZ13HHabAt7UIqddhm2Wt2wGUc3y1//7AuZWa7tbQdRjL69e+GSmZNw/lnj8ZYZY1E3tA90aF63DX9btBJPPLUCD89fhq3bdxf1/SXlZZlZqoOnT0aYwg7ebKKYSJiG+tPfua762gdQZR1ETxxC+eHr6qBzXe11rrydKMM2dFxXh2JwG3bHe/OFryuI1nC7Zc1MWggnK4A1h28hrV4vJraGJ1i7MMG59MdiF+qxG0NR2MUk2p2qssaJ6DfsnliJSizdXYq/PLrYGd9bDlV1Q/tiysThmDh2MMbUD0CdM/43eEA1+tZWoqqyAt3KO/aJOdB2CDt37cPWll1Yv2kHmp1xuFebNuGlleux9KU1zg20sO7BbAZMnoD6889C9+oqhMWE4O1KltOFebzc/h070fTEU4moP2+9aBqm9DqUua5GWnswPBOxhTed16ECTeiFV53r6mW7EssRXl0shISutHyLtXvDFrzxyELolLQQTkwA657pXGyrNxsTWsKnYzvOtLbhNOd5u9J51tZpi/P0/rfWUvzmqSY88szriJPqEUMx/NzT0WdUuCfwSPCublwEE0XRGt72ejPWLHgGO1avQ5xcfPoovPuseryl5hD6Oa1dnXY5PU//QB/83e6NZ6Cnla/Ka7y3GNpbwwmaIZ2IANYdvl4TrVREEcKV9kE0WJvxTmuD9puDl9f3leLbT67HPQvNDuLqoYMx9Myp6DdxHMKkq9V7ztjdmY9sFq7slfnwI6q17VteegXr/r4EO9ath8k+et4Y3Hj6QIyq0Psw60Uecu+3B2G+M1i0K+Sdg1VbvtkwhLOLfQDrDF8JXQlf3cIM4audDq33WutQjvzrFIOw5WApvre0Bd956EWYpM+4kRg8bTL6jD0BYfOzWYGE7Wcv23zk80J0BHHPzOdf+eMAqIgqiLetXIX1i1/AtlfegEk+eflJ+PiUWvQrCyd4u2pzOrV/ZQ/Ffc7AURh0hm9nWoM4ASEc6wDWGb46upxzCTqET3O6mq+y3sREFLbMI2hPH6jE917chflPvYI9W7YhCj379cnMTB0waTx69O2NKKh0ObutXDd4/frKH/srBXGUO73t3bodm5atyMyYjrL+zDxzLD4+qQpndNsFE7zpjBf/xK5zuqiDq89Bha9LZwjHfUw4vgGsccJV0OHrCiqE3+O0eD+ANTDR9+yR+O26dmx7tQktr63CjrXBXdiietgg1I4+AX3G1KNq6CBEqdjwdUO30JZusVSC2IT9zneu2xBJ/XnX0BJ83DKrJe76qT0CD2AIdAs6fF0M4Q6xDeCSuuuLWKHnLazwdekO4ZvxGmZahe3OE5Xf2kNwN0ZkPj+4b39mws3ONzdh9/pN2LN5K/ZuU5vk0aNPLXr274tegwegasiAzMSqsoruMEGx4fvwzU2BBW9XxQZx2DOkcwmr/rwD6/FRqxkmm2/3w7cxGjq1NDUhLLpCOM6bdZQhhmSHK2gQdvgKmVEoIazDf1qvoQFmh694l9M1Lod3z7OHZ25wfcaOzHy47PZ27Nu+A/t37sLB3XsyN1nZtME+vN+uVVqS2dxAvresV090r6pERe9qWCUlMFWxk63cMdugQ1hlopY8TJhy6lcY9WeWtQbvhPmzsuXBW1pQ37L1hHAYLd/O3Huv3xDObLjkZEIcQzh2LWBd4746ZzoXS8ca4Q9hNa52gi1OfoCReNhWmxQUN36Oaes809nPOLAbtBLufmZIJ/3Ur84usTbhYzCz29nLfU4P088O9zCp0rHcSJW29cIxnJQVqwBOQvi6/ITwVGsHvoCXETftTl/RjZiSmUiSdLqPaescyueM3ZP1NW4rWsdypM7SEsBDsA93WM87N0Uto1uh+h+ciCV2NVREGb6utIZwbAJYR/j62dkqCKrjwd+wXsrsaBVHf0V/3GaPQhqYvOlGodLU+r3Jeh3nQc/M87DJ7lmftieiWGFNuiqUhLCEsS8xCuFwV3arksMVgHnwwV3j262yJ0xxYNeuolvBU9GKd1vx2jWosxOwB49iAPbGpOr5UVvfcdi7TGAyadvJQsjPPO6Ki5wH1uJv6nHUBwdwsxWv3dw66+/8/CucEN5QZO/SjrVm1cveo+syAdy2aw+UWVaD3fvUBWh5tgmGM/8uqGG5UVAbbOggT6DdKisLfv07rfUYjXBmywZlldULTTDnQShIEsLy4bYiTQ9iN3jl562oVevSjKMZ1nacgWjWG+uy3yrFP4tYH1zM4Qph0hHCToNtVhxC2PhZ0HKsIHwyNXyFXADyUWhX9InYgbiT7vP5MGMYIEwSavIhXdPClO5pCV35uUxZahSFuA7pdFbMvcGEcd9c5J69bN4D8EOyQ5YowWBGt4Bl3NeyrFnwwbRu52yK6Yr+qLXa+aXFb5JIZ7vsMieA+yOtTGkVp7W1m83lTuftYCucfdOD0hPtuLfArSpNGvf1UjmoP7a/thqqnFZwvVUzDXbr4gUwlLndtYPaAAAQAElEQVSTsDR0PUexzldVobOiH7LiPalHvIRq3GKfCDpKQrilac2Rz3WHstu6dUM/za3dbL5mvYyJCehdutyekfc1prd+O9MxO9rknbKM7YL22/Ucp/AVckFIN3S+rmg5yLsKxR1kbpqdKZiAVSwJxK6hqBrKDNviJaFO7izgdh6n8BUyf0fu5X426zC5K9rIAM4sOZLdTRTFLXxdheyS1ex0NJ0U8yf15pRMwPIrWyh3JaHMgPVP6uQMbEecFXJdmTjpKh+/O2bJTlmWkykmLk0ycy8/H+t94xq+Qi6OfE+nS+BvBy0TPG+ne7xRJ4avHkmok/nuDabOei6E7/0bJFOcYU0YxrgAPtz6VeJutBFn+QL4b3ZfxFkLyrEMNSAyidRJqZtxlu/eEKeu52z87mCoY0WNbkYNfPjd7Wr42dOMn/FcKK+x4F3OqEGNdRBjYcb5pMX6pT08s2EAkXksTLVaEUd/wiBnkNM7nOLc+u2sW2Uv5ZnRJs6KNqsF7LPr2ZQtJv3K96R6jz0MW+34Pa3LdnkPYDCITCR1c3kMHw7lXiD3hFzi3vp1+d5UScNZAjoZE8B+up7jPO7rJdcFI7Mdv4eRiJM9TmfL92P2M1P6SB3dE7MZ0XIvyDUDOinh65IQ9tUVrek4Wx2MCGC/Xc9JC1+R76J5Fr3xf4jHoQbtTufPf+NENNs9QGQyqaNfw7hMnY0DuQc8m2f7yaQFsPDTCs6cH2zIhCwzWsA+u56TKt+YzRN2f8yxx8FkLXYZbrEn4FVb3/F4REGSY/2kzkrdNdlXMTZzD8glieHr8hPCfjd50iXyvpbDrd8GKEhi13Nn7QcP5j2o4U30wGLUYoy123kOboNJFtp98Q3nJtEMhi/FyxZ0x1NWP/SxD6DO2guTLEENvmmPxtICliTGYctJVTLh1s+hDSZMyIo8gK3a6Y1QZPIhCzpIAMts6JKy3E/iW9ENj2BgZo/ok6zoN5Xf73SszMMI/BR12G3+eR9EWe12rqin0Bd7rFJMzIyyRr8H+7320Ey381bnASGfpMx8zsXPrOjMsYWtiyPdnCPSAPbb+pXNupOukFaw6wXnyXihc8PYgXJMssLfLUtuT79xbhD/izF4nmt9KSFeQRUew4BMBJ/sXFdRjA7/3h6UCd4nUfg+AO5Ja0nmLjuVlrCKqI8sjHSmQUnd9UqPlCaf7xuE2vp6FEtOdrnQ3oiZ1lbnkg32lJc16InfOTcIOYt0R8w3MyDKpdoZ5rkQm3Cec10Nh49D4wsgrdz5zjCOhP96FHZcaWctTU1ICzmwQSWEZY9ou3nuTEQksgD2M/PZ744ocSP7Qxd6XnA2U6xWTLe3YwpatY1nrURlZizqWbs3VqCwFjpRkozHLky3tmOqc13p2hhH9nNemrmuajN/qorboQt++Tk1KcrTkqILYMXWb9InXmUj4ZvvkIZC1VoHMdreiXrn6X2YtQ8D7X3oY7VlTljqiUNHzhpuc6rGXrsUrVY5ttrdsMHqjnXogVV2T7yKXs53c2yXyNXTuX7GOKPGJ1h7MBR7Mcjej77WAdTYbehhHXL6hTquq0POdSXrjKU7e5tdjo1WBdbaFWhy/oXXnAdZXdthyuSrpHc/d7Vx6XKlAxuibAVHEsB+Wr+TZl2JNPLbCiai9EhT93Nny+Y9ABVRtYLNPA3JQ5LX/OaTpu4kIlKX5nuFakZEdVBD6AHsp/Wbtq5nIqJipTmAVTMiqt2xYtMCTnPrV7hLCuQAdiKizuS+wHtDhzi1gsMdA3aeMFS3AEvr2K+QGX4ywaDrNPsRDTNQWz+ch7ITpZAEbnPj00c+d7l7JKRppUhncZoRHepGHCXVp1yjsvFGWjbdyEaCd+2Tz2Xdbk0uuo1LX86EcEVtNYgoHeTaf2HefdjfsiPz0ZkEkOwOJffMpJyPXgyfW1TWo3Xx3QhJuF3QHPstSqHT6uVCZPcTUTq44ZuP6uYUSeBrLDhEoQWw6nm/aR77LebicbuiiCjZWprWFPxaeYhPI19nBoc4Gcv4SVhp7XoWxQQwW8BE6bC6cVHBr5V7CFvBxQlzMlZ4AazQ/Syt37ROJFB5cmUIEyUbr/HCqbaCw+yGDiWAVbufqTjFdE0RUTrs2rAZaaU8fyikbmiju6C58UZxZDY0ERF1UG4Fh9QNHU4AK3Y/p1lax22ISC/eS4oXVjd04AGs2v2c5slXRESkh8nd0MZ2Qad18hUREeljcjd08AHM7mciIoqZMLqhAw1gdj+Hi3tCEyUbr3E1pnZDG9kFze5nTpwgItLF1G7oYAOY3c9ERJHiw7y6oLuhgwvgCA43JiIiysbEbujAArikvf1cKODmG0REpJvq0KZqlhX0b8Mg7H5Wx8kZROmgcq2zG7qDSgjbCmfYFyq4AFY8+5d4sRARBUGlhzXIcWCjWsDsfu6gsnk6W8BERLmZdkZwIAHM04+IiIKh8rCd5hORujJpmasxLWCO/x7FLmgi8qJy6hnvKf4EtR64DAGQQWsLFCYeRZhcci1VditBz3ILPZwrtltpCcqcR+cSq+Mqa7dtHGwHDhxqx96DwJ42G7sOtMMGEXUlQ51vPLIQJggkgFUGrbn95FEqT6scA46vPj1KMbyqFEOdj8G9SjGgsgz9e5Sgb88S9O5eguruah1VO/a3Y7vzsXVPOzbvbcemXQexfvchrNt5CGucj217D4Hih7OgwyeZFsQDrf4AlsFqu/gfldtPduCFkmz1NaUY16ccY/p2w6jeZRhZXYaaimBGgqoPh3dddfavt+5rxxutB/F6y0G8uvUAXtnWhqZWhnIcSAi3Nq0t6nvk3sL7rM+JWE13NEIj7QGcWbRsFdcBzUrhD1u/5prQrwxT+nfHpIHdcFK/cuXWbBAk+KdWdMNU52cDemb+TlrNL25pwwub2vD8xn1YvvUgiJJGMseExk4gXdDFYgAfxSVI8VbrhNqMId1x6uBumD64O2oMCtxCyAPCmUO7Zz6cgSG0OoH87Pr9+Of6A1j05n60OK1miie5t/Beq04mYjl9u43QSH8AcwMOSpl+PUtxzvAKnDOsO04Z1A1JIg8Qb63vkfkQz204gIVr92Phmn3Ysofd1VFR7YKmDqZMxDKiBcwNOI7atHQFisUZ0OErLbFwfl0FzquvwOlDuiMt5AFDPv5jehWecVrEf23ahyea9+FQO+dch0mu+dVYVNT3MID9CWIilt4AVpyARR1ULxB2QYdnfN9yXDyyBy50PnqWpXuxnTx4yMd/nFaNx97Yi0ecjxVb20Dm4kSsDqZMxIq8BczKcBR3qzGXdMFeNqYHpg5IVhezDvIgcsXYnpmPJZsO4I+v7sVfmvaCgiMP3Srd0BwHPsqEiVhaA5gzoP1RqQwjGmaAguH0MuMqCZZxvTCsqhSUnzygyMe1k3vhwVf24P6Ve8DeaXOwG/oolQCWjGvXOBErXlM0E44XhxnKnax9/8RK/O6qAfj49GqGr4JhVWWZspMylLIsZxFqV9dwBorFe4xZtAawyrmJ3AGrw8aly6FC5SIkb+85sRL3XTEA/zqlEr0r+Hzql5ShlKWUqZQt6aM694Mh3EEle3SfDcw7TIxx8pU+bxvVA796R3/cOLUys5aX9JIylbKVMpayJj1U7gGqD/ukn9YxYJU9oDkG3IH7P0dj2mBnvHJSJU7qz8lVYRhcWYpPzajBJU4I37VsFxavPwCiKKhkj+6lSHzUN4RKAHP9rzo5AOHTThB867w+DN8ISJlL2cvvQH4XpEZ1HJjd0GbQF8CyPqpIbP12UO0SYgtYzTvG9sTP394Pl7IrNHLyO/j55f0yvxMqnuo9gN3QHZQySCHrvBixE1baqex+xeVHxRtRXYaPnVKFGUPTs3NVHPQqt3DTqdU4Y0h3/OC5nVi9gwdAFENlPTCZQVsLOLMGuEhsAfNJNCxXjuuFeZf1Y/gaTH438juS3xUVjt3Q8cUx4Jji8qPCyDKYOWfXZvYuLkn3zpGxIL8j+V3J74zLwILFh3+1RqBKY9Pz3wJFRi4Ale5njv0WRo7U+9Gl/XBuXQUoXuR3Jr+7M9ljkZe7LWWx2AqOfi2wtgDmJhzhYQDnd82kSnyloTf69eAzZlzJ705+h/K7pNxUe8TYCo6WtruTyhrgtFNp/Qp2P3vrUW5hzjm1uHYyb9pJIb9L+Z3K75ay87MrFseCoxNp8yDNk7BUnzw5+9nbmN5l+P6FfXHuCHY5J438TuV3K79jyo5LkoqnuhkHNGH/XARUx34FW7/ZnT2sO26/sA9G1vIGnVTyu5Xfsfyu6Xiq9wa2gqPDAI6Aaviy9ZudnEP7pXN7o6KM1Tnp5Hcsv2v2chxPdTKW4FhwNHjHChkrul5XOuH7yVOrQekiY8JXcves4/hpBfPeFL7IAjit479+Wr/sfj7WNZN64T8Yvqklv3upA3SUn1aw3JvS2BUdZRaxBRwiPmHqc+MpVbh2chUo3aQOSF2go/w8qPMeFS49Aaxxc+qk8jPxiq3fY0nL5z0T2PKhDlIX2BNylJ9WMCdkFUhT5rEFHBLV8BU8dvAoOUyBY3/UldSJj7ElfISfB/Y3HlkICgcDOAR+KrS0frnzVYd/c26w72bLlzxI3fg3hnCG3DP8rJpgCIeDARww6Xr206XDrucO10+twtUMX8pD6ojUFfJ37+Cs6HAwgAPkZ9xXcN1vh2sn9cJ7T2T4UmGkrlzL2dEZk2ddDVVy72IIByuybYPisAyp61Og/MxygEQhP7uO8GXrV1o0PXENZztTkaTO7Dpo477le5Bm7oSs1qa1UOHewwZOmZD3tdnul4V+b1px374s3IrUtetY/v8mrMCAKeNzVqrM63yEr2D4AufXVzhjepzdSmqk7mzf244nmvYhzeRe8sK8+6BK7mX5Gh7ZGhzu/VP+fuTF5xjb6JKfK6qZ31q6oHUeUGwCmYCQ6xciFcprkoJ8n98JDOx6BiYN6Ib/PqsWRH5IHZK6lGZ+J2QJuad5dUcX0tvHruzsOAbcRaEVJdt6OfleHbMH09767dezFJ87swZEOkhdkjqVZnJP8buaItuYcKFDbToaJibR1ehkAHdS7Lht5wrld8zX5WfSRFLcckY1BvVK9w2T9JG6JHUq7XQ82HcN4WLueZxZfTwtAdxeUrIACaASoG6rV0f4cs0v8PFp1Zg+iMfNkV5Sp6RupZncW3Q84LtDcCphquM+mSSRtYBN2+5M9clM1wbmnPUMXDKqJ941nrtcUTCkbkkdSzMd48HCz0TTJLSCdTU62QV9WJRPZgxfYFRtGf7rNC43omBJHZO6lmZyr4lyoqdppy5F+bPoCeCmOxoRY1E+kckTKZccATedVo3SEgtEQZI6JnUt7XRMyvLDpFawUgBryrzUd0HrmjylipOugOumVuGk/uleKkLhkbp2HberzNx7ogphnrrUQVsA20AjimTCL4DhG63ThnTH+7jNJIVM6pzUvbSLsvctUZ3WYgAAEABJREFU334LYVBpiatknZdIx4Cj7oaIcl1alE+fpii1kPqZqRQdqXulKR/10DUzWlXalyVFGsBRPv34PaVIlVT4c2bfxCMGHTc6N8AR1VzvS9GQuncjHwAjvSdFvUGHSg+oZduN0ERfF7RlzYGCKEIwqnFfmXnIbucOpwzqhneN45IjipbUQamL1NErF8Xs6Kg26DCh9a2v+dHybBNqpzc4PTr1xXzbgV170Ht0HcISZfhytvNRs8+uTf32gGSG+poy/PG1vSCgtn545k/V05NUuQ0xOfQhLKseeRIq2lffOROaaL0DWrXTZxUbwG27Oo4LC6PgowpfebIcOGUiqINMgLloZA8QmUAeBA8csrFscxsoHSGsPARp27Pt1sXadn7U2wTpfWqzE8CzUKQwCl7GGVpeW40wyZjKuCsu4nhvJwN7leJL59aixOKaXzLHyQO74dFV+7C7zQZ1hLD02EkI72/ZgbCEkQV+GmLtJSVzMr29mugNYMVuaBFUwcu/u/bJxaGPNbuzCytqOcmjM5l5Oq5vOYhMIg+EleUleGrtftBRbs9dmK1hd5tLyYJulXrnifjtBbWb514LjfQPwim2goXOEHaDVwrb7eYOi4z3SsuXjnXygHJ8YjofSMhMY/qUY8nG/di4ux10lLSGw24Ji+2Heyx1Ncp8D0Fq7n4W+gO4dnq9agALN4TlT5WCjzJ4O+OY7/H+a0YNhlamex9eMlu/XmV4fBUnZHW1zwnfsMeERedDH1SD2M0Ev0OQOidfufQHsNMNbdVMAyyrAYo6b1Mmf1rO/3J1RchrJGxNCF4hT4qc8XystwyvwAcmVoLIZEMrS/FGy0E07zgIOmrZvN8iSm4Qy5+ycib0TAig9SsCmwlj1V0/3/nHG6BRr0H9jvu7QMd2nUKXY6dKbHs+isRlR8f64cV9MYFjvxQDy7e24cZHtoI6NDc+jdWNi1A05/6Z+dOyZiMgYWVCe/PcQLIysP5A2ZjDsu0GaBTqRCoJ39V3dmwuUnc9iiUVlgHc4fz6CoYvxYbUVamzTzTtA0EtfJHpss3cP0tGXBdYCIeSCe6DRACC24pSjmsK8AcPkmy2fSR8ob75tjw5EvDuCTxsgeKFdbaD8j2s071f7qU6DzAIVeeGWAAC3Qs6jgUvP6/dPPeYwXbVbTZVnxyTZOaI7hjbh61fihepszNHVCDtdN3DMvfUuDXIAg5fEfxegK2L71ZdGxw6GWhffefx67x8rG8W7s4yaXTz6bWZzTeI4qZvjxI8/EZ6Z0RL61d15nO2GcMyicnvBN2wZBpi2bJAs1BOQ4rD00+7Zc3M9bTDVnDxpg/ujsn92fqleJo0oFumDqeV8r0rx70+c481PAuy9YIGJbSmialPP5nCtqxrM2PWubAVXLQbTqlCXQ3X/VJ8VZRZmN+cvslYulu/nUkW2L1PXeBnv4jAePWCBiTU84BNe/o58qSTL3zd17MVXLC66rLM2l+iOJM6LHU5bYJo/R7DuedmlvaY1BoOYcy3q9AH50xoCR9p9TbPLa6wZZOR2umzoUBawGnaF/p9E3vhpP48Z5Xi70C7jWfXH0BaBNn67epIHshk3Sh7RyMIXxHJ7JhMF0Tr4jlhB/Exwat4ooXqzyxbuaVle0pZsf75s2vRvZQnHlH8yTDKr1/ejbRQ3vVKcbeow3kQSRC7meD0hN6NCER+hywZcd2tmU8C3C3lcCHPKbSrOZ+SuuuVziyT05HScDThxSN74JYzakCUFF97egceeSPaLW7DoLzrFfTtFhXHTFAV+foQ9+lHd4tYCtiy7XmZ8xt9tHizYSs4txtPqcaQSi49ouToUW7hsRQc0hB26zfrP+VmgkzUsu0mJyihYxlrkJmgytg+QvcpyCn8hkL2lHY3/AjrqYat4OyGV5fh55f3A1HSfPChLViT4EMaTGj95qKSCU7gNsp+/lG3dL3Ea5Cu/oaGrH8fQeFmKoNCF4mEr4RwUn1oUiU+PJmnHlHy/PSFXfjZsl1IqoWzb4OSiCYwZRiUCSo4S8YH1VZwkk9KuuvSvjihNzffoORZ1dKGa/+UzFOSTG/9JlWo64ATR3ENm1T0KA63Dtq4vuUMX0qsE2rLM3U8iQJf90tZMYB98NPtksSTks4elt5t+ygdkljH/dyLIut6TggGsF+KT4DSAk5aK/isYdz5ipItaXXcT9czW7/+MYB98vME+MK8+5AU9TWlGFnLfZ8p2aSOS11PCj/b5LL16x8DWAcfT4JJCeHTB7P1S+mQlLruaxiMrV8tGMAa+HkSTEpX9PShHP+ldEhCXffV9Qy2fnVhAGsi5wlDUdwnZHUrtTB9EA9eoHSQut4t5vuc+zqhja1fbRjAujTd0ejuxlUsaQHHOYRPGVjOBeWUGlLXpc7Hld+uZ7Z+9WEAa6R6XrCI89rgkwex+5nSJc51nl3P5mAA6yTbn/nonolrK/jk/tx8g9IlrnWeE6/MwgDWTJ4Q/XRFx60VXOGMhZ3Yj+O/lC5S5yvK4jXw4mfildzT2PrVjwEcAD9d0XFblnQiW7+UUif2i1fd99P1LKcKgbRjAAfBZ1d0nEJ4fEL3xiXKJ051nxOvzMQADojftcFxGQ8e34cBTOkUl7rPNb/mYgAHyM/aYLlg4hDCYxjAlFJxqPt+w5cTr4LFAA6Sj7XBwvSlSdXdSzC4Mjn74hIVQ+q+XAOmknuH3/Bl6zdYDOCA+ZmQJUxuBZ9Qw8MXKN1Mvgb83jsYvsFjAAfN54QseYo1dVJWPU8/opQz9RqQ8PXVe8au51AwgEPgZ22wMHVS1ohqBjClm4nXgN9xX675DQ8DOCR+u6JNHA8eXsXxX0o3064B35Ou4P9eRYVjAIfFZ1e0kK5ok0J4KCdgUcqZdg34Dd/MPUruVRQKBnCIMt06PkPYpK7owVXsgqZ0M+ka8D1XhLOeQ8cADllSxoNrK0pQwjMIKeXkGpBrIWp+J11x3DcaDOAI2M1zlTfoECZs0tHb4PWPRGGK+lrQMu7r855EangXjYifXbJE1CFs8gYERGGK8lrQEb5+70WkjnfRqGiYlBVlCPc2oNuNyARRXQs6wpeTrqLFaawRslsXL7BqpgGW1QBF7rhPbf1whGnKwG6YMbQ7iNJu6aYDWLG1DWHSFb4c940WmzER8zspS0TREmYXNFGHsK8FLWO+nHRlBN5FDaBj4XvYIVzZjVWHSIR5LWhp+YKTrkzBu6gJnDEYHRMhwgzhSi4BJsoI61rQFb7c59kcDGBTaJiUJcIK4R7lrDpEIoxrQWf4suvZHLyLGkTHeLAII4S7l3EXDiIR9LXA8E0uBrBhZGwmDiHcjdtgEWUEeS1oG/PlpCsjMYANpDOEgzq8oZQBTJQR1LWgM3w56cpMDGBD6Qph2aA9iJZwqWWDiIK5Fhi+6cAANlhcuqOJSB+Gb3owgA1nagi3g13QRELntSA9Vgzf9GAAx4DOEF44+zYt48KH2ttBRHquBbkmJXx1XJsM3/hgAMeErhAWOsaF2w6BiOD/WmD4phcDOEZ0hrDfLun9DGCiDD/XglyDEr46MHzjhwEcM6aE8L6D7IImEqrXgq7xXsHwjScGcAzpDmGVJ/DdB7kMiUgUey3o7HIWDN/4YgDHlM4QlhuBTM4qpjW86wBbwESimGuB4Uud8UybGJNjDC3bboAmbndYXcMZeV+7cz9bwESi0GtB257Oh2XCV8NRphQdBnCcyTGGgFUy4rpbYVmzoYG7faWEcE39MM/XtXAWFlFGvmtBricJX53bwrLlmwyloNizWxcvsGqmOVFsNUCD/S07sHHpy5nPa+uHZ31Nn4pSXDiyB4jS7g8r9+LNXdlDWIJ35YOPZa4pbWx7tr36zmtBsccATgjdISzkid3tMusaxL3KLbx9TE8Qpd19K3Zj275jx4Hl2ln54KPYdPhBVhseKZgo7IJOkMyFWX/DghLbng+Nso0Nt3IMmCij67Wge6zX1W5ZM9E8txGUGNzQN6GsuuvnO7/cBmg2omFGJojLS4DH3zsIRGl3wa82oK09mLFewfHe5GIXdFK1Lr5bd5d05p89fHOpqhuOy0b3RM9yPsNRem3Z045fL999ZFMNrWO9guO9icYATrAgxoWFOza884CNt50zGkRp9eu/vorvffoH+oNXcLw38RjACRdUCIvFS1Zl/mw4fRSI0mTBM2/gw7f8Brf/6K8Igoz3Ot3Od4MSjf2HaVF/Q4Nl27cGMS4s/ucT5+PWf78AREkmwTvn9sczfwbhyOYaTXc0ghKPAZwyOjftyIZBTEkUdPAKTrZKHwZwCgUdwoJBTEkQRvCKzBIjtnpThwGcYgxiIm9zvvs4vnD7EwgSW73pxgBOuTBCWDCIKS5CC16O9aYeA5gyGMSUdmEEbwaXF9FhDGA6IqwQFhLEsnzp3NNHgigqYY3xCrZ6qSsGMB0nzCAWbBVT2MIM3gy2eikLBjBlF/C64WwkiAXDmIIQeuiCrV7KjQFMOYXdGnaxVUw6uGEbdvBmsNVLeTCAKT+nNVzS3n5uVEEsGMZUjChauy62eqlQDGAqWKY1LCIIYsFWMeUiYdv4zOtY8I83GLwUCwxgKlrUQSwzp889bSRnUdORlq77eRQYvKSKAUzKohof7ord1OkR6ZhuFwxe8osBTL6ZEsSCrePkibpruSsGL+nCACZtTApiF1vH8RTlJCovDF7SjQFM2pkYxMJtHQsGsjnckDWpldsVTyuiIDCAKTCmBnFnDOVwxSFsXWzxUtAYwBS4qGdNF4uhrI9p47eFYPBSWBjAFKo4tIqzcceSZXKX4ASvY3Vt2Xb+uzg4ErqCwUshYQBTJOLWKvbiBrHbYk5qQHcO2Mz/j2HIZsPWLkWJAUyRkzB2boINYR78EJa4BHRSAzYbhi6ZggFM5ohwz2kTdA1lN7Q7cwPcixugLjdIj/m7BIZqIRi8ZBoGMBkpya1iCg9Dl0zGACbjMYypGJxQRXHBAKZYScrkLdJHAjfzJ1u6FDMMYIqvw2PGbB2nD1u5lAQMYEoMto6TjeO5lDQMYEomto5jj13LlHQMYEoHd4mTYAvZOG7YWrbd2F5SsoCBS2nAAKb0YihHgmFL1IEBTNQZQ1krhi2RNwYwUT6dQlnGlOVPjisfyw1awbAlKgwDmMiPzi1mJDegswasYMgSKWMAEwXJI6CFCSHdOVhdDFiicDCAiUziBHbn/9s5vDvrHOQuCc7O//9IiHbGQCUyBgOYiIgoAiUgIiKi0DGAiYiIIsAAJiIiigADmIiIKAIMYCIioggwgImIiCLAACYiIooAA5iIiCgCDGAiIqIIMICJiIgiwAAmIiKKAAOYiIgoAgxgIiKiCDCAiYiIIsAAJiIiigADmIiIKAIMYCIioggwgImIiCLAACYiIooAA5iIiCgCDGAiIqIIMICJiIgiwAAmIiKKAAOYiIgoAgxgIiKiCDCAiYiIIsAAJiIiigADmIiIKPDtqdMAAABSSURBVAIMYCIioggwgImIiCLAACYiIooAA5iIiCgCDGAiIqIIMICJiIgiwAAmIiKKAAOYiIgoAgxgIiKiCDCAiYiIIsAAJiIiigADmIiIKAL/HwAA//819Vc6AAAABklEQVQDAPNDuqXo+/DrAAAAAElFTkSuQmCC";
function BirdArt({ mood }: { mood: Mood }) {
  const src = mood === "happy" || mood === "fever" ? AOMARU_SMILE : mood === "sad" ? AOMARU_WORRIED : AOMARU_NORMAL;
  return (
    <g className="anim-bob" style={{ animation: "bird-bob 1.6s ease-in-out infinite" }}>
      <image href={src} x="7" y="3" width="90" height="98" />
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
