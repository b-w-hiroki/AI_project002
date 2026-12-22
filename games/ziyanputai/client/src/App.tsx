import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";

/* ===== 色は6色だけ ===== */
const SKY = "#a8dff0";
const BIRD = "#2e9be6";
const INK = "#1f2a33";
const PAPER = "#ffffff";
const SUN = "#ffc93c";
const HILL = "#3fa45b";

const GAME_SEC = 60;
const LIP = { x: 172, y: 288 };
const PX_PER_M = 4.6;

type Judge = "ぴったり" | "すごい" | "いいね" | "はやすぎ" | "おそい";
type Rank = "S" | "A" | "B" | "C" | "D";

/* ===== 純粋ロジック（自己テスト対象） ===== */
export function judgeFor(r: number, fever = false): Judge {
  const shift = fever ? 0.03 : 0;
  if (r > 1) return "おそい";
  if (r >= 0.915 - shift) return "ぴったり";
  if (r >= 0.82 - shift) return "すごい";
  if (r >= 0.68) return "いいね";
  return "はやすぎ";
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * Math.min(1, Math.max(0, t));
}

export function distanceFor(r: number): number {
  if (r > 1) return 7;
  if (r < 0.68) return lerp(8, 24, r / 0.68);
  if (r < 0.82) return lerp(24, 33, (r - 0.68) / 0.14);
  if (r < 0.915) return lerp(33, 40, (r - 0.82) / 0.095);
  if (r <= 0.97) return lerp(40, 44, (r - 0.915) / 0.055);
  return lerp(44, 42, (r - 0.97) / 0.03);
}

export function rankFor(total: number): Rank {
  if (total >= 540) return "S";
  if (total >= 470) return "A";
  if (total >= 400) return "B";
  if (total >= 310) return "C";
  return "D";
}

export function feverGain(j: Judge): number {
  if (j === "ぴったり") return 40;
  if (j === "すごい") return 25;
  if (j === "いいね") return 12;
  return -20;
}

export function landingX(dist: number): number {
  return Math.min(380, LIP.x + dist * PX_PER_M);
}

/* 挑戦ライン：超えるたびに遠くへ逃げる。操作はタップのまま、賭けだけが大きくなる */
export const CHALLENGE_START = 30;
export function nextChallenge(c: number): number {
  return Math.min(46, c + 3);
}
/* 風：追い風は伸びる、向かい風は縮む。踏み切りの賭け具合を変える驚きの波 */
export function windMul(wind: number): number {
  return 1 + wind * 0.1;
}
/* 遅れて転ぶと時間を失う。さきっぽまで賭ける代償 */
export const LATE_TIME_PENALTY = 3;
function hillY(x: number): number {
  return 332 + Math.max(0, x - 185) * 0.712;
}

/* 滑走路（2次ベジェ） */
const P0 = { x: 34, y: 96 };
const P1 = { x: 84, y: 302 };
const P2 = LIP;
function pathPoint(s: number) {
  const u = 1 - s;
  return {
    x: u * u * P0.x + 2 * u * s * P1.x + s * s * P2.x,
    y: u * u * P0.y + 2 * u * s * P1.y + s * s * P2.y,
  };
}
function pathAngle(s: number) {
  const dx = 2 * (1 - s) * (P1.x - P0.x) + 2 * s * (P2.x - P1.x);
  const dy = 2 * (1 - s) * (P1.y - P0.y) + 2 * s * (P2.y - P1.y);
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}
function pathPolyline(from: number, to: number, steps = 24) {
  const pts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const p = pathPoint(from + ((to - from) * i) / steps);
    pts.push(`${p.x.toFixed(1)},${p.y.toFixed(1)}`);
  }
  return pts.join(" ");
}

/* ===== 自己テスト ===== */
function runSelfTests(): { name: string; ok: boolean }[] {
  const cycle = 1.55 + 1.15 + 0.65 + 0.18;
  return [
    { name: "ぴったりが一番遠くへ飛ぶ", ok: distanceFor(0.97) > distanceFor(0.85) && distanceFor(0.85) > distanceFor(0.5) },
    { name: "判定の境目（ぴったり／いいね／おそい）", ok: judgeFor(0.95) === "ぴったり" && judgeFor(0.75) === "いいね" && judgeFor(1.05) === "おそい" },
    { name: "ランクの境目 S〜D", ok: rankFor(540) === "S" && rankFor(539) === "A" && rankFor(400) === "B" && rankFor(310) === "C" && rankFor(309) === "D" },
    { name: "ぴったり3回でフィーバー", ok: feverGain("ぴったり") * 3 >= 100 },
    { name: "60秒で14〜18回ジャンプできる", ok: GAME_SEC / cycle >= 14 && GAME_SEC / cycle <= 18 },
    { name: "着地点が画面の中におさまる", ok: landingX(44) <= 390 && landingX(66) <= 390 },
    { name: "フィーバー中はぴったりの幅が広い", ok: judgeFor(0.89, true) === "ぴったり" && judgeFor(0.89) === "すごい" },
    { name: "挑戦ラインは超えるたび遠くへ（上限46m）", ok: nextChallenge(30) === 33 && nextChallenge(45) === 46 && nextChallenge(46) === 46 },
    { name: "追い風は伸びて向かい風は縮む", ok: windMul(1) > 1 && windMul(0) === 1 && windMul(-1) < 1 },
    { name: "遅れの代償は3秒", ok: LATE_TIME_PENALTY === 3 },
  ];
}

/* ===== ゲーム状態 ===== */
type Screen = "title" | "play" | "result";
type Attempt = "run" | "flight" | "land" | "reset";
type Particle = { x: number; y: number; vx: number; vy: number; life: number; star: boolean };

interface Game {
  screen: Screen;
  attempt: Attempt;
  attemptT: number;
  runDur: number;
  timeLeft: number;
  finishing: boolean;
  total: number;
  jumps: number;
  perfects: number;
  bestJump: number;
  combo: number;
  feverGauge: number;
  feverLeft: number;
  feverCount: number;
  takeoff: { x: number; y: number; dist: number; judge: Judge; fever: boolean; late: boolean; note: string } | null;
  popup: { judge: Judge; dist: number; fever: boolean; id: number; note: string } | null;
  landMark: { x: number; dist: number } | null;
  /* 着地跡は盤面に残る。次にどこへ賭けるかの材料になる */
  marks: { x: number; dist: number; perfect: boolean }[];
  challenge: number;
  challengeClears: number;
  wind: number;
  particles: Particle[];
  speedLevel: number;
  savedId: number;
  gameId: number;
  isRecord: boolean;
  notice: string;
  paused: boolean;
}

function newGame(): Game {
  return {
    screen: "title", attempt: "run", attemptT: 0, runDur: 1.65, timeLeft: GAME_SEC,
    finishing: false, total: 0, jumps: 0, perfects: 0, bestJump: 0, combo: 0,
    feverGauge: 0, feverLeft: 0, feverCount: 0, takeoff: null, popup: null,
    landMark: null, marks: [], challenge: CHALLENGE_START, challengeClears: 0, wind: 0,
    particles: [], speedLevel: 0, savedId: 0, gameId: 0,
    isRecord: false, notice: "", paused: false,
  };
}

const fmt = (n: number) => n.toFixed(1);

export function App() {
  const g = useRef<Game>(newGame());
  const [, setTick] = useState(0);
  const [muted, setMuted] = useState(() => localStorage.getItem("jump-muted") === "1");
  const [showTest, setShowTest] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const queryClient = useQueryClient();
  const reduced = useRef(
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  const stats = useQuery({ queryKey: ["stats"], queryFn: () => api.getStats({}) });
  const localBest = Number(localStorage.getItem("jump-best") ?? 0) || null;
  const best = Math.max(stats.data?.best ?? 0, localBest ?? 0) || null;

  /* 同時に触れている指。2本目以降のpointerdownは誤爆として無視する */
  const activePointers = useRef<Set<number>>(new Set());
  /* 開始・再開直後の二度押しが早すぎジャンプにならない猶予 */
  const graceUntil = useRef(0);
  type SaveArgs = { total: number; rank: Rank; jumps: number; perfects: number; bestJump: number; feverCount: number };
  const pendingSaves = useRef<{ gameId: number; args: SaveArgs }[]>([]);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "error">("idle");

  const save = useMutation({
    mutationFn: (item: { gameId: number; args: SaveArgs }) => api.saveScore(item.args),
    onSuccess: (res, item) => {
      pendingSaves.current = pendingSaves.current.filter((p) => p.gameId !== item.gameId);
      if (pendingSaves.current.length === 0) setSaveState("idle");
      if (res.isRecord && g.current.gameId === item.gameId && g.current.screen === "result") {
        g.current.isRecord = true;
      }
      queryClient.invalidateQueries({ queryKey: ["stats"] });
    },
    onError: () => setSaveState("error"),
  });
  const saveRef = useRef(save);
  saveRef.current = save;

  /* ===== 音 ===== */
  function beep(freq: number, dur = 0.12, delay = 0, type: OscillatorType = "sine") {
    if (muted) return;
    try {
      audio.current ??= new AudioContext();
      const ctx = audio.current;
      if (ctx.state === "suspended") void ctx.resume();
      const o = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = ctx.currentTime + delay;
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.16, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(gain).connect(ctx.destination);
      o.start(t);
      o.stop(t + dur);
    } catch {
      /* 音が出なくても遊べる */
    }
  }
  function buzz(pattern: number[]) {
    try { navigator.vibrate?.(pattern); } catch { /* なし */ }
  }

  /* ===== 進行 ===== */
  function runDuration() {
    const elapsed = GAME_SEC - g.current.timeLeft;
    const base = elapsed >= 40 ? 1.38 : elapsed >= 20 ? 1.5 : 1.65;
    return base + (g.current.feverLeft > 0 ? 0.12 : 0);
  }

  function startAttempt() {
    const s = g.current;
    s.attempt = "run";
    s.attemptT = 0;
    s.runDur = runDuration();
    s.takeoff = null;
    s.popup = null;
    /* 風は2回目から。最初の1回は素の踏み切りを覚える */
    const roll = Math.random();
    s.wind = s.jumps === 0 ? 0 : roll < 0.3 ? 1 : roll < 0.5 ? -1 : 0;
    const elapsed = GAME_SEC - s.timeLeft;
    const level = elapsed >= 40 ? 2 : elapsed >= 20 ? 1 : 0;
    if (level > s.speedLevel) {
      s.speedLevel = level;
      s.notice = "はやくなる！";
      beep(880, 0.1);
      beep(1175, 0.14, 0.09);
      setTimeout(() => { if (g.current.notice === "はやくなる！") g.current.notice = ""; }, 1100);
    }
  }

  function startGame() {
    const s = g.current;
    Object.assign(s, newGame(), { screen: "play" as Screen, gameId: s.gameId + 1 });
    graceUntil.current = performance.now() + 400;
    startAttempt();
    beep(659, 0.1);
    beep(988, 0.16, 0.09);
  }

  function spawnParticles(x: number, y: number, star: boolean, n: number) {
    if (reduced.current) return;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = 40 + Math.random() * 90;
      g.current.particles.push({
        x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 50,
        life: 0.7 + Math.random() * 0.4, star,
      });
    }
  }

  function takeoff(r: number) {
    const s = g.current;
    const fever = s.feverLeft > 0;
    const judge = judgeFor(r, fever);
    const base = distanceFor(r);
    const dist = Math.round(base * (fever ? 1.5 : 1) * windMul(s.wind) * 10) / 10;
    const pos = r > 1 ? { x: LIP.x + 14, y: LIP.y + 6 } : pathPoint(Math.pow(Math.min(1, r), 1.2));
    let note = "";
    if (r > 1) {
      /* さきっぽまで賭けて遅れたら、時間を失う */
      s.timeLeft = Math.max(0, s.timeLeft - LATE_TIME_PENALTY);
      note = `-${LATE_TIME_PENALTY}秒`;
    } else if (dist >= s.challenge) {
      s.challengeClears += 1;
      s.challenge = nextChallenge(s.challenge);
      note = `挑戦クリア！つぎは${s.challenge}m`;
      spawnParticles(landingX(dist), hillY(landingX(dist)) - 30, true, 18);
      beep(1319, 0.14, 0.25);
      beep(1760, 0.22, 0.37);
      buzz([25, 40, 25]);
    }
    s.takeoff = { x: pos.x, y: pos.y - 16, dist, judge, fever, late: r > 1, note };
    s.attempt = "flight";
    s.attemptT = 0;
    s.jumps += 1;
    s.total = Math.round((s.total + dist) * 10) / 10;
    s.bestJump = Math.max(s.bestJump, dist);
    if (judge === "ぴったり") {
      s.perfects += 1;
      s.combo += 1;
      spawnParticles(pos.x, pos.y - 16, true, 16);
      beep(1047, 0.12);
      beep(1319, 0.12, 0.08);
      beep(1568, 0.2, 0.16);
      buzz([30]);
    } else if (judge === "すごい" || judge === "いいね") {
      s.combo += 1;
      beep(judge === "すごい" ? 880 : 659, 0.12);
    } else {
      s.combo = 0;
      beep(220, 0.18, 0, "triangle");
    }
    if (!fever) {
      s.feverGauge = Math.min(100, Math.max(0, s.feverGauge + feverGain(judge)));
      if (s.feverGauge >= 100) {
        s.feverLeft = 8;
        s.feverCount += 1;
        s.notice = "フィーバー！ きょり1.5ばい";
        beep(784, 0.1, 0.1);
        beep(988, 0.1, 0.2);
        beep(1175, 0.1, 0.3);
        beep(1568, 0.24, 0.4);
        buzz([40, 40, 40]);
        setTimeout(() => { if (g.current.notice.startsWith("フィーバー")) g.current.notice = ""; }, 1600);
      }
    }
  }

  function finish() {
    const s = g.current;
    s.screen = "result";
    const prevBest = Number(localStorage.getItem("jump-best") ?? 0);
    s.isRecord = s.total > prevBest && s.jumps > 0;
    if (s.total > prevBest) localStorage.setItem("jump-best", String(s.total));
    if (s.savedId !== s.gameId && s.jumps > 0) {
      s.savedId = s.gameId;
      const item = {
        gameId: s.gameId,
        args: {
          total: s.total, rank: rankFor(s.total), jumps: s.jumps,
          perfects: s.perfects, bestJump: s.bestJump, feverCount: s.feverCount,
        },
      };
      pendingSaves.current = [...pendingSaves.current.filter((p) => p.gameId !== item.gameId), item];
      setSaveState("saving");
      saveRef.current.mutate(item);
    }
    beep(659, 0.12);
    beep(880, 0.12, 0.12);
    beep(1319, 0.3, 0.24);
    spawnParticles(300, 300, true, 24);
  }

  function tap() {
    const s = g.current;
    if (s.screen !== "play" || s.paused || s.attempt !== "run") return;
    if (performance.now() < graceUntil.current) return;
    takeoff(s.attemptT / s.runDur);
  }

  /* 最初の1本だけ受け付ける。2本指・置き直しの2本目は無視（離すまで追跡だけする） */
  function guardedPointerDown(e: ReactPointerEvent, action: () => void) {
    e.preventDefault();
    const isFirst = activePointers.current.size === 0;
    activePointers.current.add(e.pointerId);
    if (isFirst) action();
  }

  function pauseGame() {
    const s = g.current;
    if (s.screen === "play") s.paused = true;
  }

  function resumeGame() {
    const s = g.current;
    if (s.screen !== "play" || !s.paused) return;
    s.paused = false;
    graceUntil.current = performance.now() + 300;
  }

  function retrySave() {
    if (pendingSaves.current.length === 0) return;
    setSaveState("saving");
    for (const item of pendingSaves.current) saveRef.current.mutate(item);
  }

  function quitToTitle() {
    const s = g.current;
    s.screen = "title";
    s.paused = false;
    s.popup = null;
    s.notice = "";
    s.feverLeft = 0;
    s.feverGauge = 0;
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return; // 長押しで次のジャンプまで暴発させない
      if (e.code === "Escape" && g.current.screen === "play") {
        quitToTitle();
        return;
      }
      if (e.code === "KeyP" && g.current.screen === "play") {
        if (g.current.paused) resumeGame();
        else pauseGame();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, input, textarea, select, a")) return; // ボタンは標準動作に任せる
      if (e.code === "Space" || e.code === "Enter") {
        e.preventDefault();
        if (g.current.screen === "play" && g.current.paused) resumeGame();
        else if (g.current.screen === "play") tap();
        else startGame();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [muted]);

  useEffect(() => {
    const release = (e: PointerEvent) => activePointers.current.delete(e.pointerId);
    const onVisibility = () => {
      if (document.hidden) {
        activePointers.current.clear();
        pauseGame(); // 非表示の間にタイマー・滑走を進めない
      }
    };
    const onBlur = () => activePointers.current.clear();
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const s = g.current;
      if (!s.paused) {
        s.particles = s.particles
          .map((p) => ({ ...p, x: p.x + p.vx * dt, y: p.y + p.vy * dt, vy: p.vy + 260 * dt, life: p.life - dt }))
          .filter((p) => p.life > 0);
      }
      if (s.screen === "play" && !s.paused && !document.hidden) {
        if (!s.finishing) {
          s.timeLeft -= dt;
          if (s.timeLeft <= 0) {
            s.timeLeft = 0;
            if (s.attempt === "flight" || s.attempt === "land") s.finishing = true;
            else finish();
          }
        }
        if (s.feverLeft > 0) {
          s.feverLeft -= dt;
          s.feverGauge = Math.max(0, (s.feverLeft / 8) * 100);
          if (s.feverLeft <= 0) { s.feverLeft = 0; s.feverGauge = 0; }
        }
        if (s.screen === "play") {
          s.attemptT += dt;
          if (s.attempt === "run" && s.attemptT / s.runDur > 1) {
            takeoff(1.05);
          } else if (s.attempt === "flight" && s.takeoff) {
            const dur = 0.5 + Math.min(44, s.takeoff.dist) * 0.016;
            if (s.attemptT >= dur) {
              s.attempt = "land";
              s.attemptT = 0;
              const lx = landingX(s.takeoff.dist);
              s.landMark = { x: lx, dist: s.takeoff.dist };
              s.marks = [...s.marks, { x: lx, dist: s.takeoff.dist, perfect: s.takeoff.judge === "ぴったり" }];
              s.popup = { judge: s.takeoff.judge, dist: s.takeoff.dist, fever: s.takeoff.fever, id: s.jumps, note: s.takeoff.note };
              spawnParticles(lx, hillY(lx) - 6, false, 10);
              beep(180, 0.12, 0, "triangle");
              buzz([15]);
            }
          } else if (s.attempt === "land" && s.attemptT >= 0.65) {
            if (s.finishing) finish();
            else { s.attempt = "reset"; s.attemptT = 0; }
          } else if (s.attempt === "reset" && s.attemptT >= 0.18) {
            startAttempt();
          }
        }
      }
      setTick((t) => t + 1);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [muted]);

  const s = g.current;
  const now = performance.now() / 1000;
  const fever = s.feverLeft > 0;
  const runR = s.attempt === "run" ? s.attemptT / s.runDur : 0;
  const inZone = runR >= (fever ? 0.885 : 0.915) && runR <= 1;

  /* 鳥の位置 */
  let bird = { x: LIP.x - 6, y: LIP.y - 22 + Math.sin(now * 2.4) * 4, angle: -6, flying: false, running: false, tumble: false };
  if (s.screen === "play") {
    if (s.attempt === "run") {
      const r = Math.min(1, s.attemptT / s.runDur);
      const pos = pathPoint(Math.pow(r, 1.2));
      bird = { x: pos.x, y: pos.y - 18, angle: pathAngle(Math.pow(r, 1.2)) * 0.55, flying: false, running: true, tumble: false };
    } else if (s.attempt === "flight" && s.takeoff) {
      const dur = 0.5 + Math.min(44, s.takeoff.dist) * 0.016;
      const t = Math.min(1, s.attemptT / dur);
      const lx = landingX(s.takeoff.dist);
      const ly = hillY(lx) - 16;
      const x = lerp(s.takeoff.x, lx, t);
      const arc = Math.sin(t * Math.PI) * Math.min(115, 30 + s.takeoff.dist * 2);
      const y = lerp(s.takeoff.y, ly, t) - (s.takeoff.late ? arc * 0.15 : arc);
      bird = {
        x, y,
        angle: s.takeoff.late ? t * 300 : lerp(-18, 32, t),
        flying: !s.takeoff.late, running: false, tumble: s.takeoff.late,
      };
      if (fever && !reduced.current && Math.random() < 0.55) {
        s.particles.push({ x: x - 16, y: y + 8, vx: -50, vy: 24, life: 0.5, star: true });
      }
    } else if ((s.attempt === "land" || s.attempt === "reset") && s.takeoff) {
      const lx = landingX(s.takeoff.dist);
      const bounce = s.attempt === "land" ? Math.abs(Math.sin(s.attemptT * 14)) * 7 * (1 - s.attemptT / 0.65) : 0;
      const fade = s.attempt === "reset" ? s.attemptT / 0.18 : 0;
      bird = {
        x: lerp(lx, P0.x, fade), y: lerp(hillY(lx) - 16 - bounce, P0.y - 18, fade),
        angle: s.takeoff.late && s.attempt === "land" ? 140 : 0,
        flying: false, running: false, tumble: false,
      };
    }
  } else if (s.screen === "result") {
    bird = { x: 322, y: hillY(322) - 22 + Math.abs(Math.sin(now * 5)) * -10, angle: -8, flying: true, running: false, tumble: false };
  }

  const tests = runSelfTests();
  const allOk = tests.every((t) => t.ok);

  return (
    <div
      className="flex h-dvh flex-col overflow-hidden select-none [-webkit-touch-callout:none]"
      style={{ background: SKY, color: INK }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <SafeAreaTopScrim backgroundColor={SKY} />
      <div className="mx-auto flex min-h-0 w-full max-w-[430px] flex-1 flex-col px-3 pt-2 pb-safe">
        {/* ===== 上の表示 ===== */}
        {s.screen === "play" ? (
          <div className="shrink-0">
            <div className="flex items-end justify-between gap-2">
              <div>
                <div className="text-sm">のこり</div>
                <div className="text-xl leading-none" aria-label={`のこり${Math.ceil(s.timeLeft)}秒`}>
                  {Math.ceil(s.timeLeft)}
                  <span className="text-base">秒</span>
                </div>
              </div>
              <div className="text-center">
                {s.combo >= 2 && (
                  <span className="inline-block rounded-2xl px-3 py-1 text-sm" style={{ background: SUN, border: `3px solid ${INK}` }}>
                    {s.combo}れんぞく！
                  </span>
                )}
              </div>
              <div className="text-right">
                <div className="text-sm">ごうけい</div>
                <div className="text-xl leading-none">{fmt(s.total)}<span className="text-base">m</span></div>
              </div>
            </div>
            <div className="mt-2 h-4 overflow-hidden rounded-2xl" style={{ background: PAPER, border: `3px solid ${INK}` }} aria-hidden>
              <div
                className="h-full"
                style={{ width: `${(s.timeLeft / GAME_SEC) * 100}%`, background: s.timeLeft <= 10 ? SUN : BIRD }}
              />
            </div>
            <div className="mt-2 flex items-center gap-2">
              <span className="shrink-0 text-sm">フィーバー</span>
              <div className="h-4 flex-1 overflow-hidden rounded-2xl" style={{ background: PAPER, border: `3px solid ${INK}` }} aria-hidden>
                <div className="h-full" style={{ width: `${s.feverGauge}%`, background: SUN }} />
              </div>
              {fever && <span className="shrink-0 text-sm">1.5ばい中！</span>}
              <button
                type="button"
                aria-label="一時停止する"
                onClick={pauseGame}
                className="min-h-11 shrink-0 rounded-2xl px-3 text-sm whitespace-nowrap"
                style={{ background: PAPER, border: `3px solid ${INK}` }}
              >
                一時停止
              </button>
              <button
                type="button"
                aria-label="ゲームをやめてタイトルへもどる"
                onClick={quitToTitle}
                className="min-h-11 shrink-0 rounded-2xl px-3 text-sm whitespace-nowrap"
                style={{ background: PAPER, border: `3px solid ${INK}` }}
              >
                やめる
              </button>
            </div>
          </div>
        ) : (
          <div className="shrink-0 pt-1 text-center">
            <h1
              className="text-2xl"
              style={{ textShadow: `3px 3px 0 ${PAPER}` }}
            >
              ジャンプ台
            </h1>
            <p className="mt-1 text-base">踏み切りが全て。遠くへ賭けろ</p>
            <p className="mt-1 text-sm">
              さきっぽの<span className="mx-1 rounded-2xl px-2 py-0.5" style={{ background: SUN, border: `3px solid ${INK}` }}>黄色</span>でタップ。遅れると-3秒
            </p>
          </div>
        )}

        {/* ===== ステージ ===== */}
        <div
          className="relative min-h-0 flex-1 select-none"
          role={s.screen === "result" ? "img" : "button"}
          tabIndex={s.screen === "result" ? undefined : 0}
          aria-label={
            s.screen === "play"
              ? "ステージをタップしてジャンプ"
              : s.screen === "title"
                ? "ステージをタップしてあそぶ"
                : "青い鳥がジャンプ台から飛ぶ絵"
          }
          onPointerDown={(e) =>
            guardedPointerDown(e, () => {
              if (s.screen === "title") startGame();
              else tap();
            })
          }
          style={{ touchAction: "none" }}
        >
          <svg viewBox="0 0 390 520" className="absolute inset-0 h-full w-full" preserveAspectRatio="xMidYMid meet" aria-hidden>
            {/* 太陽 */}
            <g transform={`translate(338 62)`}>
              {fever && (
                <g transform={`rotate(${(now * 40) % 360})`} stroke={SUN} strokeWidth="7" strokeLinecap="round">
                  {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
                    <line key={a} x1="0" y1="-34" x2="0" y2="-46" transform={`rotate(${a})`} />
                  ))}
                </g>
              )}
              <circle r="27" fill={SUN} stroke={INK} strokeWidth="3" />
              <circle cx="-8" cy="-3" r="3" fill={INK} />
              <circle cx="8" cy="-3" r="3" fill={INK} />
              <path d="M -8 7 Q 0 14 8 7" fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" />
            </g>
            {/* 雲 */}
            {[{ x: 70, y: 52, v: 6 }, { x: 235, y: 36, v: 4 }].map((c, i) => {
              const cx = ((c.x + now * c.v) % 470) - 40;
              return (
                <g key={i} transform={`translate(${cx} ${c.y})`} fill={PAPER}>
                  <ellipse cx="0" cy="0" rx="34" ry="16" />
                  <ellipse cx="-20" cy="6" rx="24" ry="12" />
                  <ellipse cx="22" cy="6" rx="26" ry="13" />
                </g>
              );
            })}
            {/* 着地の丘 */}
            <polygon points="0,520 0,455 118,402 185,332 390,478 390,520" fill={HILL} stroke={INK} strokeWidth="3" strokeLinejoin="round" />
            {/* 距離の旗 */}
            {[10, 20, 30, 40].map((d) => {
              const x = LIP.x + d * PX_PER_M;
              const y = hillY(x);
              return (
                <g key={d}>
                  <line x1={x} y1={y} x2={x} y2={y - 30} stroke={INK} strokeWidth="3" strokeLinecap="round" />
                  <polygon points={`${x},${y - 30} ${x + 20},${y - 23} ${x},${y - 16}`} fill={d === 40 ? SUN : PAPER} stroke={INK} strokeWidth="3" strokeLinejoin="round" />
                  <text x={x - 2} y={y + 20} fontSize="14" fontWeight="800" fill={PAPER} stroke={INK} strokeWidth="3" paintOrder="stroke" textAnchor="middle">
                    {d}m
                  </text>
                </g>
              );
            })}
            {/* 風の流れ線（文字より先に体で分かる） */}
            {s.screen === "play" && s.wind !== 0 && [150, 195, 240].map((y, i) => {
              const span = 460;
              const off = ((now * 190 * s.wind + i * 150) % span + span) % span - 40;
              return (
                <g key={y} stroke={PAPER} strokeWidth="5" strokeLinecap="round" opacity="0.85">
                  <line x1={off} y1={y} x2={off + 34 * s.wind} y2={y} />
                  <line x1={off + 70 * s.wind} y1={y + 16} x2={off + 92 * s.wind} y2={y + 16} />
                </g>
              );
            })}
            {/* 着地跡：これまでの結果が盤面に残る。いちばん遠い跡は金の星 */}
            {s.marks.map((m, i) => {
              const isBest = m.dist === s.bestJump && s.bestJump > 0;
              return isBest ? (
                <path
                  key={i}
                  d="M0,-11 L3.3,-3.3 L11,-3.3 L5,1.8 L7,9.5 L0,5.2 L-7,9.5 L-5,1.8 L-11,-3.3 L-3.3,-3.3 Z"
                  transform={`translate(${m.x} ${hillY(m.x) - 4})`}
                  fill={SUN} stroke={INK} strokeWidth="2.5" strokeLinejoin="round"
                />
              ) : (
                <circle key={i} cx={m.x} cy={hillY(m.x) - 3} r={m.perfect ? 6 : 4.5}
                  fill={m.perfect ? SUN : PAPER} stroke={INK} strokeWidth="2.5" />
              );
            })}
            {/* 挑戦ライン：超えるたび遠くへ逃げる旗 */}
            {s.screen !== "result" && (() => {
              const cx = landingX(s.challenge);
              const cy = hillY(cx);
              const flip = cx > 348;
              return (
                <g>
                  <line x1={cx} y1={cy} x2={cx} y2={cy - 64} stroke={INK} strokeWidth="4" strokeDasharray="2 8" strokeLinecap="round" />
                  <polygon
                    points={flip
                      ? `${cx},${cy - 64} ${cx - 30},${cy - 54} ${cx},${cy - 44}`
                      : `${cx},${cy - 64} ${cx + 30},${cy - 54} ${cx},${cy - 44}`}
                    fill={SUN} stroke={INK} strokeWidth="3" strokeLinejoin="round"
                  />
                  <text x={flip ? cx - 4 : cx + 4} y={cy - 70} fontSize="15" fontWeight="800"
                    fill={INK} stroke={PAPER} strokeWidth="4" paintOrder="stroke"
                    textAnchor={flip ? "end" : "start"}>
                    挑戦{s.challenge}m
                  </text>
                </g>
              );
            })()}
            {/* 支柱 */}
            {[0.18, 0.45, 0.72, 0.95].map((t) => {
              const p = pathPoint(t);
              const groundY = p.x < 118 ? 455 - p.x * 0.449 : 402 - (p.x - 118) * 1.045;
              return <line key={t} x1={p.x} y1={p.y + 10} x2={p.x - 4} y2={groundY + 6} stroke={INK} strokeWidth="6" strokeLinecap="round" />;
            })}
            {/* 滑走路 */}
            <polyline points={pathPolyline(0, 1)} fill="none" stroke={INK} strokeWidth="34" strokeLinecap="round" />
            <polyline points={pathPolyline(0, 1)} fill="none" stroke={PAPER} strokeWidth="25" strokeLinecap="round" />
            {/* ぴったりゾーン（黄色） */}
            <polyline
              points={pathPolyline(fever ? 0.865 : 0.9, 1)}
              fill="none" stroke={SUN} strokeWidth="25" strokeLinecap="butt"
              opacity={s.screen === "play" && s.attempt === "run" ? 0.75 + Math.sin(now * 10) * 0.25 : 1}
            />
            {/* スタートの門 */}
            <line x1={P0.x - 16} y1={P0.y - 34} x2={P0.x - 16} y2={P0.y + 8} stroke={INK} strokeWidth="5" strokeLinecap="round" />
            <line x1={P0.x + 20} y1={P0.y - 30} x2={P0.x + 20} y2={P0.y + 10} stroke={INK} strokeWidth="5" strokeLinecap="round" />
            <rect x={P0.x - 20} y={P0.y - 42} width="46" height="14" rx="7" fill={SUN} stroke={INK} strokeWidth="3" />
            {/* タイトル時の飛行アーチ */}
            {s.screen === "title" && (
              <path d={`M ${LIP.x} ${LIP.y - 24} Q 280 130 ${landingX(40)} ${hillY(landingX(40)) - 18}`}
                fill="none" stroke={INK} strokeWidth="4" strokeDasharray="2 12" strokeLinecap="round" />
            )}
            {/* さきっぽの輪 */}
            {s.screen !== "result" && (
              <circle cx={LIP.x} cy={LIP.y - 4} r={20 + Math.sin(now * 5) * 4} fill="none" stroke={SUN} strokeWidth="5" />
            )}
            {/* 着地マーク */}
            {s.landMark && s.screen === "play" && (s.attempt === "land" || s.attempt === "reset") && (
              <g>
                <line x1={s.landMark.x} y1={hillY(s.landMark.x)} x2={s.landMark.x} y2={hillY(s.landMark.x) - 38} stroke={INK} strokeWidth="4" strokeLinecap="round" />
                <polygon
                  points={`${s.landMark.x},${hillY(s.landMark.x) - 38} ${s.landMark.x + 24},${hillY(s.landMark.x) - 30} ${s.landMark.x},${hillY(s.landMark.x) - 22}`}
                  fill={BIRD} stroke={INK} strokeWidth="3" strokeLinejoin="round"
                />
              </g>
            )}
            {/* 粒子 */}
            {s.particles.map((p, i) =>
              p.star ? (
                <path
                  key={i}
                  d="M0,-8 L2.4,-2.4 L8,-2.4 L3.6,1.6 L5,7 L0,3.8 L-5,7 L-3.6,1.6 L-8,-2.4 L-2.4,-2.4 Z"
                  transform={`translate(${p.x} ${p.y})`}
                  fill={SUN} stroke={INK} strokeWidth="2" strokeLinejoin="round"
                  opacity={Math.min(1, p.life * 2)}
                />
              ) : (
                <circle key={i} cx={p.x} cy={p.y} r="6" fill={PAPER} stroke={INK} strokeWidth="2" opacity={Math.min(1, p.life * 2)} />
              ),
            )}
            {/* 青い鳥 */}
            <Bird x={bird.x} y={bird.y} angle={bird.angle} flying={bird.flying} running={bird.running} now={now} fever={fever && s.screen === "play"} />
          </svg>

          {/* 風の札 */}
          {s.screen === "play" && s.wind !== 0 && s.attempt === "run" && (
            <div className="pointer-events-none absolute top-1 left-1" aria-live="polite">
              <span className="inline-block rounded-2xl px-3 py-1 text-sm"
                style={{ background: PAPER, border: `3px solid ${INK}` }}>
                {s.wind > 0 ? "追い風 →" : "← 向かい風"}
              </span>
            </div>
          )}
          {/* 判定ポップ */}
          {s.popup && s.screen === "play" && (
            <div key={s.popup.id} className="pop-in pointer-events-none absolute inset-x-0 top-[8%] text-center" aria-live="polite">
              <span
                className="inline-block rounded-2xl px-4 py-2"
                style={{
                  background: s.popup.judge === "ぴったり" ? SUN : PAPER,
                  border: `3px solid ${INK}`,
                  boxShadow: `4px 4px 0 ${INK}`,
                }}
              >
                <span className="block text-lg leading-tight">{s.popup.judge}！</span>
                <span className="block text-xl leading-tight">
                  {fmt(s.popup.dist)}m{s.popup.fever && <span className="text-base">（1.5ばい）</span>}
                </span>
                {s.popup.note && <span className="block text-base leading-tight">{s.popup.note}</span>}
              </span>
            </div>
          )}
          {s.notice && s.screen === "play" && (
            <div className="pop-in pointer-events-none absolute inset-x-0 top-[30%] text-center" aria-live="polite">
              <span
                className="inline-block rounded-2xl px-4 py-2 text-lg"
                style={{ background: SUN, border: `3px solid ${INK}`, boxShadow: `4px 4px 0 ${INK}` }}
              >
                {s.notice}
              </span>
            </div>
          )}

          {/* 一時停止 */}
          {s.screen === "play" && s.paused && (
            <div
              className="absolute inset-0 flex items-center justify-center px-6"
              style={{ background: "rgba(168,223,240,0.78)" }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <div
                className="pop-in w-full max-w-[300px] rounded-2xl p-4 text-center"
                style={{ background: PAPER, border: `3px solid ${INK}`, boxShadow: `5px 5px 0 ${INK}` }}
                aria-live="polite"
              >
                <p className="text-lg">一時停止中</p>
                <button
                  type="button"
                  onClick={resumeGame}
                  className="mt-3 w-full rounded-2xl py-3 text-base active:translate-y-1"
                  style={{ background: BIRD, color: PAPER, border: `3px solid ${INK}`, boxShadow: `0 4px 0 ${INK}` }}
                >
                  つづける
                </button>
                <button
                  type="button"
                  onClick={quitToTitle}
                  className="mt-2 w-full rounded-2xl py-3 text-base active:translate-y-1"
                  style={{ background: PAPER, color: INK, border: `3px solid ${INK}`, boxShadow: `0 4px 0 ${INK}` }}
                >
                  タイトルへ
                </button>
              </div>
            </div>
          )}

          {/* 結果パネル */}
          {s.screen === "result" && (
            <div
              className="absolute inset-x-2 top-[4%] bottom-2 overflow-y-auto"
              style={{ touchAction: "pan-y" }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <div
                className="pop-in rounded-2xl p-4 text-center"
                style={{ background: PAPER, border: `3px solid ${INK}`, boxShadow: `5px 5px 0 ${INK}` }}
                aria-live="polite"
              >
                <div className="flex items-center justify-center gap-3">
                  <span
                    className="wiggle flex h-[72px] w-[72px] items-center justify-center rounded-full text-xl"
                    style={{ background: SUN, border: `3px solid ${INK}` }}
                    aria-label={`ランク${rankFor(s.total)}`}
                  >
                    {rankFor(s.total)}
                  </span>
                  <div className="text-left">
                    <div className="text-sm">ごうけい</div>
                    <div className="text-2xl leading-none">{fmt(s.total)}<span className="text-lg">m</span></div>
                  </div>
                </div>
                {s.isRecord && (
                  <div className="mt-2 inline-block rounded-2xl px-3 py-1 text-base" style={{ background: SUN, border: `3px solid ${INK}` }}>
                    しんきろく！
                  </div>
                )}
                <div className="mt-3 grid grid-cols-2 gap-2 text-base">
                  <div className="rounded-2xl py-2" style={{ background: SKY, border: `3px solid ${INK}` }}>
                    ジャンプ {s.jumps}回
                  </div>
                  <div className="rounded-2xl py-2" style={{ background: SKY, border: `3px solid ${INK}` }}>
                    ぴったり {s.perfects}回
                  </div>
                  <div className="rounded-2xl py-2" style={{ background: SKY, border: `3px solid ${INK}` }}>
                    さいこう {fmt(s.bestJump)}m
                  </div>
                  <div className="rounded-2xl py-2" style={{ background: SKY, border: `3px solid ${INK}` }}>
                    挑戦クリア {s.challengeClears}回
                  </div>
                </div>
                {best !== null && <p className="mt-2 text-sm">ベスト {fmt(Math.max(best, s.total))}m</p>}
                {saveState === "saving" && <p className="mt-2 text-sm">保存中…</p>}
                {saveState === "error" && (
                  <div className="mt-2 flex items-center justify-center gap-2">
                    <span className="text-sm">保存できませんでした</span>
                    <button
                      type="button"
                      onClick={retrySave}
                      onPointerDown={(e) => e.stopPropagation()}
                      className="min-h-11 rounded-2xl px-4 text-sm whitespace-nowrap"
                      style={{ background: SUN, border: `3px solid ${INK}` }}
                    >
                      再試行
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* ===== 下のボタン ===== */}
        <div className="shrink-0 pb-2">
          {s.screen === "title" && (
            <>
              {saveState === "error" && (
                <div className="mb-2 flex items-center justify-center gap-2">
                  <span className="text-sm">前回の記録を保存できませんでした</span>
                  <button
                    type="button"
                    onClick={retrySave}
                    className="min-h-11 rounded-2xl px-4 text-sm whitespace-nowrap"
                    style={{ background: SUN, border: `3px solid ${INK}` }}
                  >
                    再試行
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={startGame}
                className="w-full rounded-2xl py-4 text-lg active:translate-y-1"
                style={{ background: BIRD, color: PAPER, border: `3px solid ${INK}`, boxShadow: `0 5px 0 ${INK}` }}
              >
                あそぶ（60秒）
              </button>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm whitespace-nowrap">
                  {best !== null ? `ベスト ${fmt(best)}m${stats.data?.bestRank ? `（${stats.data.bestRank}）` : ""}` : "まだ記録なし"}
                  {stats.data && stats.data.plays > 0 ? ` ・ ${stats.data.plays}回` : ""}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    aria-label={muted ? "音を出す" : "音を消す"}
                    onClick={() => {
                      const next = !muted;
                      setMuted(next);
                      localStorage.setItem("jump-muted", next ? "1" : "0");
                    }}
                    className="min-h-11 rounded-2xl px-4 text-sm whitespace-nowrap"
                    style={{ background: PAPER, border: `3px solid ${INK}` }}
                  >
                    おと {muted ? "なし" : "あり"}
                  </button>
                  <button
                    type="button"
                    aria-expanded={showTest}
                    onClick={() => setShowTest((v) => !v)}
                    className="min-h-11 rounded-2xl px-4 text-sm whitespace-nowrap"
                    style={{ background: PAPER, border: `3px solid ${INK}` }}
                  >
                    テスト
                  </button>
                </div>
              </div>
              {showTest && (
                <div className="mt-2 max-h-36 overflow-y-auto rounded-2xl p-3 text-sm" style={{ background: PAPER, border: `3px solid ${INK}` }}>
                  <p className="text-base">{allOk ? "ぜんぶOK！" : "なおすところあり"}</p>
                  <ul className="mt-1 space-y-1">
                    {tests.map((t) => (
                      <li key={t.name}>
                        <span aria-hidden>{t.ok ? "○" : "×"}</span> {t.name}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
          {s.screen === "play" && (
            <button
              type="button"
              aria-label="ジャンプする"
              aria-disabled={s.attempt !== "run" || s.paused}
              onPointerDown={(e) => guardedPointerDown(e, tap)}
              onClick={(e) => { if (e.detail === 0) tap(); }} /* キーボード生成のclickだけ。長押しを離したclickで誤爆させない */
              onKeyDown={(e) => {
                if (e.code === "Space" || e.code === "Enter") {
                  e.preventDefault();
                  if (!e.repeat) tap();
                }
              }}
              className="w-full rounded-2xl py-4 text-lg active:translate-y-1"
              style={{
                background: SUN, color: INK, border: `3px solid ${INK}`,
                boxShadow: inZone ? `0 5px 0 ${INK}, 0 0 0 5px ${PAPER}` : `0 5px 0 ${INK}`,
                touchAction: "none",
                filter: inZone ? "brightness(1.12)" : undefined,
                opacity: s.attempt === "run" && !s.paused ? 1 : 0.55,
              }}
            >
              {s.attempt === "run" ? (inZone ? "いまだ！" : "ジャンプ！") : s.attempt === "flight" ? "とんでる…" : "つぎのじゅんび…"}
            </button>
          )}
          {s.screen === "result" && (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={startGame}
                className="flex-1 rounded-2xl py-4 text-lg active:translate-y-1"
                style={{ background: BIRD, color: PAPER, border: `3px solid ${INK}`, boxShadow: `0 5px 0 ${INK}` }}
              >
                もういちど
              </button>
              <button
                type="button"
                onClick={quitToTitle}
                className="flex-1 rounded-2xl py-4 text-lg active:translate-y-1"
                style={{ background: PAPER, color: INK, border: `3px solid ${INK}`, boxShadow: `0 5px 0 ${INK}` }}
              >
                タイトルへ
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* あおまる基準v2（ゲーム色 #3f9fd8）透過PNGをbase64埋め込み。外部リクエストなし。 */
const AOMARU = {
  side: "data:image/png;base64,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",
} as const;

function Bird({
  x, y, angle, flying, running, now, fever,
}: {
  x: number; y: number; angle: number; flying: boolean; running: boolean; now: number; fever: boolean;
}) {
  // 翼の羽ばたきはPNGでは不可のため、全体の上下ゆれで代替する
  const bob = flying ? Math.sin(now * 22) * 1.6 : running ? Math.abs(Math.sin(now * 26)) * 1.4 : Math.sin(now * 3) * 0.6;
  return (
    <g transform={`translate(${x} ${y + bob}) rotate(${angle})`}>
      <image
        href={AOMARU.side}
        x={-25}
        y={-35}
        width={57}
        height={61.75}
        style={fever ? { filter: "drop-shadow(0 0 6px #ffc93c)" } : undefined}
      />
    </g>
  );
}
