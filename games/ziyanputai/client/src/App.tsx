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

function Bird({
  x, y, angle, flying, running, now, fever,
}: {
  x: number; y: number; angle: number; flying: boolean; running: boolean; now: number; fever: boolean;
}) {
  const flap = flying ? Math.sin(now * 22) * 38 : running ? 8 : Math.sin(now * 3) * 8;
  const legSwing = running ? Math.sin(now * 26) * 10 : 0;
  return (
    <g transform={`translate(${x} ${y}) rotate(${angle})`}>
      {/* しっぽ */}
      <polygon points="-14,2 -30,-6 -27,4 -31,10 -14,10" fill={BIRD} stroke={INK} strokeWidth="3" strokeLinejoin="round" />
      {/* あし */}
      <line x1="-3" y1="15" x2={-3 + legSwing} y2="24" stroke={INK} strokeWidth="4" strokeLinecap="round" />
      <line x1="7" y1="15" x2={7 - legSwing} y2="24" stroke={INK} strokeWidth="4" strokeLinecap="round" />
      {/* からだ */}
      <circle r="19" fill={fever ? SUN : BIRD} stroke={INK} strokeWidth="3" />
      <ellipse cx="5" cy="8" rx="11" ry="8" fill={PAPER} />
      {/* つばさ */}
      <g transform={`rotate(${-flap} -4 0)`}>
        <ellipse cx="-10" cy="6" rx="11" ry="7" fill={fever ? SUN : BIRD} stroke={INK} strokeWidth="3" transform="rotate(-24 -10 6)" />
      </g>
      {/* あたまの羽 */}
      <path d="M 2 -18 Q 0 -28 -7 -30 M 8 -17 Q 9 -27 3 -31" fill="none" stroke={INK} strokeWidth="4" strokeLinecap="round" />
      {/* め */}
      <circle cx="9" cy="-6" r="6" fill={PAPER} />
      <circle cx="11" cy="-6" r="3" fill={INK} />
      {/* くちばし */}
      <polygon points="17,-4 30,0 17,5" fill={SUN} stroke={INK} strokeWidth="3" strokeLinejoin="round" />
    </g>
  );
}
