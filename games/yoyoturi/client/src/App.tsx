import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";

// 紙色＋墨＋鳥青、黄は差し色だけ（6色）
const INK = "#1f3348";
const PAPER = "#fffaf0";
const WATER = "#7fc7dd";
const RED = "#e94f4f";
const YELLOW = "#f6c343";
const BIRD = "#3a9ad9";
const FONT = "'Hiragino Maru Gothic ProN','M PLUS Rounded 1c','Yu Gothic',sans-serif";

type Rank = "S" | "A" | "B" | "C" | "D";
type Phase = "title" | "play" | "result";
type Size = "small" | "medium" | "large" | "gold";
type YoyoColor = "red" | "blue" | "white";
const SIZE: Record<Size, { r: number; pts: number; snap: number; label: string }> = {
  small: { r: 18, pts: 100, snap: 0.02, label: "小" },
  medium: { r: 24, pts: 200, snap: 0.08, label: "中" },
  large: { r: 31, pts: 400, snap: 0.30, label: "大" },
  gold: { r: 26, pts: 600, snap: 0.20, label: "金" },
};
const COLOR: Record<YoyoColor, string> = { red: RED, blue: BIRD, white: PAPER };
const STRING_COUNT = 3;

export function rankOf(score: number): Rank {
  if (score >= 3800) return "S";
  if (score >= 2800) return "A";
  if (score >= 1800) return "B";
  if (score >= 900) return "C";
  return "D";
}
export function nextRank(score: number): { need: number; rank: Rank } | null {
  const table: [number, Rank][] = [[900, "C"], [1800, "B"], [2800, "A"], [3800, "S"]];
  for (const [at, rank] of table) if (score < at) return { need: at - score, rank };
  return null;
}
export function pointsFor(size: Size, combo: number): number {
  return SIZE[size].pts + Math.min(combo, 10) * 10;
}
// 大きいほど重くて切れやすい。同じひもで釣るほど傷んで、さらに切れやすくなる
export function snapChance(size: Size, catchesOnString: number): number {
  return Math.min(0.75, SIZE[size].snap + catchesOnString * 0.03);
}
export function buyPrice(buys: number): number {
  return 300 * (buys + 1);
}
// 針がヨーヨーの輪の近くを通ったら釣れる
export function canCatch(hookX: number, hookY: number, ringX: number, ringY: number): boolean {
  return Math.abs(hookY - ringY) < 24 && Math.abs(hookX - ringX) < 26;
}
// 時間の波：序盤ゆるやか→中盤ほっと一息（小多め）→終盤水流速く→ラスト10秒お祭りラッシュ（大が流れる）
export function pickSize(t: number, r: number): Exclude<Size, "gold"> {
  if (t < 15) return r < 0.55 ? "small" : r < 0.9 ? "medium" : "large";
  if (t < 30) return r < 0.7 ? "small" : r < 0.95 ? "medium" : "large";
  if (t < 50) return r < 0.35 ? "small" : r < 0.75 ? "medium" : "large";
  return r < 0.15 ? "small" : r < 0.5 ? "medium" : "large";
}
export function driftMul(t: number): number {
  if (t < 15) return 0.8;
  if (t < 30) return 0.55;
  if (t < 50) return 1.25;
  return 1.9;
}
function selfTest(): string[] {
  const out: string[] = [];
  const ok = (name: string, cond: boolean) => out.push(`${cond ? "○" : "×"} ${name}`);
  ok("ランクSは3800点から", rankOf(3800) === "S" && rankOf(3799) === "A");
  ok("あと◯点で次のランク", nextRank(850)?.need === 50 && nextRank(850)?.rank === "C" && nextRank(3800) === null);
  ok("大きいほど高得点", pointsFor("large", 0) === 400 && pointsFor("small", 0) === 100 && pointsFor("gold", 0) === 600);
  ok("コンボで加点", pointsFor("small", 5) === 150);
  ok("大きいほど切れやすい", snapChance("large", 0) > snapChance("medium", 0) && snapChance("medium", 0) > snapChance("small", 0));
  ok("ひもは傷むほど切れやすい", snapChance("small", 4) > snapChance("small", 0));
  ok("ひも購入は300点から値上がり", buyPrice(0) === 300 && buyPrice(1) === 600);
  ok("輪の中心で釣れる", canCatch(100, 166, 100, 166));
  ok("輪から横に外れたら釣れない", !canCatch(140, 166, 100, 166));
  ok("中盤は小さいヨーヨー多め", pickSize(20, 0.6) === "small" && pickSize(55, 0.6) === "large");
  ok("ラスト10秒は水流が速い", driftMul(55) > driftMul(20));
  return out;
}

type Yoyo = {
  id: number; size: Size; color: YoyoColor; baseX: number; baseY: number;
  phase: number; speed: number; amp: number;
  state: "float" | "caught" | "gone" | "falling"; respawnAt: number;
  fallY: number; fallVy: number; goldUntil: number;
};
type FloatText = { id: number; x: number; y: number; text: string; born: number };

const W = 366;
const HOOK_TOP = 52;
const BASIN_TOP = 168;
const BASIN_BOTTOM = 418;

function ringYOf(y: Yoyo, posY: number) {
  return posY - SIZE[y.size].r - 14;
}
function makeYoyos(): Yoyo[] {
  const sizes: Size[] = ["small", "medium", "small", "large", "medium", "small", "medium", "small", "large", "medium", "small", "medium"];
  const colors: YoyoColor[] = ["red", "blue", "white"];
  return sizes.map((size, i) => {
    const col = i % 4;
    const row = Math.floor(i / 4);
    return {
      id: i, size, color: colors[i % 3] ?? "red",
      baseX: 58 + col * 80 + (row % 2) * 14,
      baseY: BASIN_TOP + 44 + row * 76,
      phase: Math.random() * Math.PI * 2,
      speed: 0.7 + Math.random() * 0.7,
      amp: 8 + Math.random() * 10,
      state: "float" as const, respawnAt: 0, fallY: 0, fallVy: 0, goldUntil: 0,
    };
  });
}
function yoyoPos(y: Yoyo, waveOffset: number) {
  return {
    x: y.baseX + Math.sin(y.phase) * y.amp + waveOffset,
    y: y.baseY + Math.cos(y.phase * 1.3) * 5,
  };
}

function Bird({ mood, wet, excited }: { mood: string; wet: boolean; excited: boolean }) {
  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 6 }}>
      <svg width="74" height="74" viewBox="0 0 100 100" aria-label={wet ? "びしょ濡れの青い鳥あおまる" : "青い鳥あおまる"} role="img">
        <ellipse cx="50" cy="58" rx="34" ry="30" fill={BIRD} stroke={INK} strokeWidth="4" />
        <circle cx="50" cy="34" r="24" fill={BIRD} stroke={INK} strokeWidth="4" />
        <ellipse cx="50" cy="66" rx="18" ry="16" fill={PAPER} />
        {wet ? (
          <>
            <path d="M36 27 l12 10 M48 27 l-12 10 M52 27 l12 10 M64 27 l-12 10" stroke={INK} strokeWidth="4" strokeLinecap="round" />
            <path d="M42 46 q4 -4 8 0 q4 4 8 0" fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" />
            <path d="M28 14 q-5 10 0 14 q5 -4 0 -14 M72 10 q-5 10 0 14 q5 -4 0 -14 M50 4 q-5 10 0 14 q5 -4 0 -14" fill={WATER} stroke={INK} strokeWidth="2.5" />
            <path d="M20 78 q-4 8 0 11 q4 -3 0 -11 M80 78 q-4 8 0 11 q4 -3 0 -11" fill={WATER} stroke={INK} strokeWidth="2.5" />
          </>
        ) : (
          <>
            <circle cx="42" cy="32" r="4" fill={INK} />
            <circle cx="58" cy="32" r="4" fill={INK} />
            <path d="M44 40 L56 40 L50 50 Z" fill={YELLOW} stroke={INK} strokeWidth="3" strokeLinejoin="round" />
          </>
        )}
        <path d="M50 12 q4 -10 12 -10" fill="none" stroke={INK} strokeWidth="4" strokeLinecap="round" />
        <ellipse cx="16" cy="58" rx="10" ry="18" fill={BIRD} stroke={INK} strokeWidth="4" transform={excited ? "rotate(-50 16 58)" : wet ? "rotate(24 16 58)" : "rotate(-15 16 58)"} />
        <ellipse cx="84" cy="58" rx="10" ry="18" fill={BIRD} stroke={INK} strokeWidth="4" transform={excited ? "rotate(50 84 58)" : wet ? "rotate(-24 84 58)" : "rotate(15 84 58)"} />
      </svg>
      <div style={{
        background: PAPER, border: `3px solid ${INK}`, borderRadius: 12,
        padding: "6px 10px", fontWeight: 800, fontSize: 14, color: INK, maxWidth: 150,
      }}>{mood}</div>
    </div>
  );
}

function YoyoShape({ size, color }: { size: Size; color: YoyoColor }) {
  const r = SIZE[size].r;
  const fill = size === "gold" ? YELLOW : COLOR[color];
  const box = (r + 4) * 2;
  return (
    <svg width={box} height={box + 26} viewBox={`0 0 ${box} ${box + 26}`} aria-hidden="true">
      <circle cx={box / 2} cy="9" r="8" fill="none" stroke={INK} strokeWidth="4" />
      <line x1={box / 2} y1="17" x2={box / 2} y2="26" stroke={INK} strokeWidth="4" />
      <circle cx={box / 2} cy={26 + r} r={r} fill={fill} stroke={INK} strokeWidth="4" />
      <path d={`M${box / 2 - r + 3} ${26 + r - 8} q${r} 11 ${2 * r - 6} 0`} fill="none" stroke={INK} strokeWidth="3" />
      <path d={`M${box / 2 - r + 3} ${26 + r + 9} q${r} -11 ${2 * r - 6} 0`} fill="none" stroke={INK} strokeWidth="3" />
      <circle cx={box / 2 - r / 2.4} cy={26 + r / 2.2} r={Math.max(3, r / 5)} fill={PAPER} opacity="0.85" />
      {size === "large" && (
        <>
          <circle cx={box / 2} cy={26 + r} r="11" fill={PAPER} stroke={INK} strokeWidth="2.5" />
          <text x={box / 2} y={30 + r} textAnchor="middle" fontSize="12" fontWeight="900" fill={INK}>重</text>
        </>
      )}
      {size === "gold" && (
        <>
          <circle cx={box / 2} cy={26 + r} r="11" fill={PAPER} stroke={INK} strokeWidth="2.5" />
          <text x={box / 2} y={30 + r} textAnchor="middle" fontSize="12" fontWeight="900" fill={INK}>金</text>
          <path d={`M6 22 l2 6 6 2 -6 2 -2 6 -2 -6 -6 -2 6 -2 Z M${box - 8} 14 l2 6 6 2 -6 2 -2 6 -2 -6 -6 -2 6 -2 Z`} fill={YELLOW} stroke={INK} strokeWidth="1.5" />
        </>
      )}
    </svg>
  );
}

function StringIcons({ left, strain }: { left: number; strain: number }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 2 }} aria-label={`紙ひも残り${left}本`}>
      {Array.from({ length: STRING_COUNT }).map((_, i) => {
        const alive = i < left;
        const current = i === left - 1;
        return (
          <svg key={i} width="16" height="30" viewBox="0 0 16 30" aria-hidden="true" style={{ opacity: alive ? 1 : 0.22 }}>
            <path d="M8 1 q5 7 0 13 q-5 6 0 12" fill="none" stroke={INK} strokeWidth={current && strain >= 3 ? 1.6 : 2.6}
              strokeDasharray={current && strain >= 3 ? "4 3" : undefined} strokeLinecap="round" />
            <path d="M8 25 q0 4 -4 3" fill="none" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
            {!alive && <path d="M2 8 l12 12 M14 8 L2 20" stroke={RED} strokeWidth="2.6" strokeLinecap="round" />}
          </svg>
        );
      })}
    </span>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const best = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const [saveError, setSaveError] = useState(false);
  const save = useMutation({
    mutationFn: (v: { score: number; caught: number; rank: Rank; runId: number }) =>
      api.saveScore({ score: v.score, caught: v.caught, rank: v.rank }),
    onSuccess: (r, v) => {
      queryClient.invalidateQueries({ queryKey: ["best"] });
      if (v.runId !== g.current.runId) return;
      setSaveError(false);
      g.current.isBest = r.isBest;
      g.current.saved = true;
      setTick((tick) => tick + 1);
    },
    onError: (_e, v) => {
      if (v.runId === g.current.runId) setSaveError(true);
    },
  });

  const [phase, setPhase] = useState<Phase>("title");
  const [paused, setPaused] = useState(false);
  const [buyChoice, setBuyChoice] = useState(false);
  const [copyLabel, setCopyLabel] = useState("挑戦状をコピー");
  const phaseChangedAt = useRef(0);
  const activePointers = useRef<Set<number>>(new Set());
  const [testResult, setTestResult] = useState<string[]>([]);
  const [, setTick] = useState(0);
  const [scale, setScale] = useState(1);
  const fillRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = fillRef.current;
    if (!el) return;
    const fit = () => {
      const w = el.clientWidth - 24;
      const h = el.clientHeight - 8;
      if (w > 0 && h > 0) setScale(Math.max(0.25, Math.min(1, w / W, h / 480)));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const freshRun = (runId: number) => ({
    startAt: performance.now(), elapsed: 0, timeLeft: 60, score: 0, caught: 0, combo: 0, maxCombo: 0,
    strings: STRING_COUNT, catchesOnString: 0, buys: 0, endedByStrings: false,
    swingPhase: 0, yoyos: makeYoyos(), floats: [] as FloatText[], floatId: 0,
    hook: { mode: "swing" as "swing" | "down" | "up" | "snapwait", x: W / 2, y: HOOK_TOP, targetId: -1, willSnap: false, liftFromY: 0 },
    mood: "紙ひもは3本だけ！", moodUntil: 0, saved: false, isBest: false, runId,
    splash: { x: 0, y: 0, born: -9 }, snapUntil: 0, wetUntil: 0,
    goldNextAt: 20000 + Math.random() * 6000,
    waveAt: 17000 + Math.random() * 4000, waveAnnounced: false, waveOffset: 0,
    announcedRush: false, choicePending: false,
  });
  const g = useRef(freshRun(0));

  const finishRun = () => {
    const s = g.current;
    phaseChangedAt.current = performance.now();
    setBuyChoice(false);
    setPhase("result");
    if (!s.saved) {
      s.saved = true;
      save.mutate({ score: s.score, caught: s.caught, rank: rankOf(s.score), runId: s.runId });
    }
  };
  const finishRef = useRef(finishRun);
  finishRef.current = finishRun;

  const start = () => {
    if (performance.now() - phaseChangedAt.current < 300) return;
    phaseChangedAt.current = performance.now();
    setPaused(false);
    setBuyChoice(false);
    setSaveError(false);
    setCopyLabel("挑戦状をコピー");
    activePointers.current.clear();
    g.current = freshRun(g.current.runId + 1);
    setPhase("play");
  };

  useEffect(() => {
    if (phase !== "play") return;
    const onHidden = () => { if (document.hidden) setPaused(true); };
    const onPageHide = () => setPaused(true);
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [phase]);

  useEffect(() => {
    if (phase !== "play" || paused || buyChoice) return;
    let raf = 0;
    let last = performance.now();
    const loop = () => {
      const rawNow = performance.now();
      if (document.hidden) { last = rawNow; raf = requestAnimationFrame(loop); return; }
      const dt = Math.min(0.05, Math.max(0, (rawNow - last) / 1000));
      last = rawNow;
      const s = g.current;
      s.elapsed += dt;
      const t = s.elapsed;
      const now = t * 1000;
      s.timeLeft = Math.max(0, 60 - t);
      const hook = s.hook;

      const mul = driftMul(t);
      for (const y of s.yoyos) if (y.state === "float") y.phase += dt * y.speed * mul;
      const waveProgress = (now - s.waveAt) / 1600;
      if (waveProgress >= 0 && waveProgress <= 1) {
        s.waveOffset = Math.sin(waveProgress * Math.PI) * Math.sin(now / 70) * 13;
        if (!s.waveAnnounced) {
          s.waveAnnounced = true;
          s.mood = "波だー！";
          s.moodUntil = now + 1300;
        }
      } else {
        s.waveOffset = 0;
        if (waveProgress > 1) {
          s.waveAt = now + 19000 + Math.random() * 5000;
          s.waveAnnounced = false;
        }
      }
      if (t >= 50 && !s.announcedRush) {
        s.announcedRush = true;
        s.mood = "お祭りラッシュ！";
        s.moodUntil = now + 1800;
      }
      const goldAlive = s.yoyos.some((y) => y.size === "gold" && y.state === "float");
      if (!goldAlive && now >= s.goldNextAt && t < 52) {
        const floats = s.yoyos.filter((y) => y.state === "float");
        const pick = floats[Math.floor(Math.random() * floats.length)];
        if (pick) {
          pick.size = "gold";
          pick.goldUntil = now + 6000;
          s.mood = "金のヨーヨー！";
          s.moodUntil = now + 1500;
        }
        s.goldNextAt = now + 17000 + Math.random() * 5000;
      }
      for (const y of s.yoyos) {
        if (y.size === "gold" && y.state === "float" && now > y.goldUntil) y.size = "medium";
        if (y.state === "falling") {
          y.fallVy += 1800 * dt;
          y.fallY += y.fallVy * dt;
          if (y.fallY >= y.baseY) {
            y.state = "gone";
            y.respawnAt = now + 1100;
            s.splash = { x: hook.x, y: y.baseY, born: now };
          }
        }
        if (y.state === "gone" && now >= y.respawnAt) {
          const colors: YoyoColor[] = ["red", "blue", "white"];
          y.size = pickSize(t, Math.random());
          y.color = colors[Math.floor(Math.random() * 3)] ?? "red";
          y.phase = Math.random() * Math.PI * 2;
          y.speed = Math.min(2.0, y.speed + 0.05);
          y.state = "float";
        }
      }

      if (hook.mode === "swing") {
        s.swingPhase += dt * (1.35 + t * 0.008 + (t >= 50 ? 0.35 : 0));
        hook.x = W / 2 + Math.sin(s.swingPhase) * 150;
        hook.y = HOOK_TOP + Math.abs(Math.cos(s.swingPhase)) * 8;
      } else if (hook.mode === "down") {
        hook.y += dt * 640;
        for (const y of s.yoyos) {
          if (y.state !== "float") continue;
          const p = yoyoPos(y, s.waveOffset);
          if (canCatch(hook.x, hook.y, p.x, ringYOf(y, p.y))) {
            y.state = "caught";
            hook.targetId = y.id;
            hook.mode = "up";
            hook.liftFromY = hook.y;
            hook.willSnap = Math.random() < snapChance(y.size, s.catchesOnString);
            s.mood = y.size === "large" ? "重い…！" : y.size === "gold" ? "金、重い…！" : "つれた！";
            s.moodUntil = now + 1200;
            break;
          }
        }
        if (hook.mode === "down" && hook.y >= BASIN_BOTTOM - 30) {
          hook.mode = "up";
          hook.targetId = -1;
          hook.willSnap = false;
          s.combo = 0;
          s.splash = { x: hook.x, y: hook.y, born: now };
          s.mood = "ざんねん…次いこう！";
          s.moodUntil = now + 1400;
        }
      } else if (hook.mode === "up") {
        const target = s.yoyos.find((v) => v.id === hook.targetId);
        const liftSpeed = target?.size === "large" ? 430 : 540;
        hook.y -= dt * liftSpeed;
        if (target && hook.willSnap && hook.y < hook.liftFromY - 64) {
          s.strings -= 1;
          s.catchesOnString = 0;
          s.combo = 0;
          target.state = "falling";
          target.fallY = hook.y + 40;
          target.fallVy = 0;
          hook.mode = "snapwait";
          hook.targetId = -1;
          s.snapUntil = now + 1050;
          s.wetUntil = now + 1700;
          s.mood = "切れたー！";
          s.moodUntil = now + 1700;
        } else if (hook.y <= HOOK_TOP) {
          hook.y = HOOK_TOP;
          hook.mode = "swing";
          if (target) {
            target.state = "gone";
            target.respawnAt = now + 900;
            const pts = pointsFor(target.size, s.combo);
            s.combo += 1;
            s.maxCombo = Math.max(s.maxCombo, s.combo);
            s.caught += 1;
            s.catchesOnString += 1;
            s.score += pts;
            s.floats.push({ id: s.floatId++, x: hook.x, y: HOOK_TOP + 30, text: `+${pts}`, born: now });
            s.mood = s.combo >= 3 ? `${s.combo}れんぞく！すごい！` : "やった！釣れた！";
            s.moodUntil = now + 1500;
          }
          hook.targetId = -1;
        }
      } else if (hook.mode === "snapwait" && now >= s.snapUntil) {
        if (s.strings > 0) {
          hook.mode = "swing";
          hook.y = HOOK_TOP;
          s.mood = `あと${s.strings}本…大事に！`;
          s.moodUntil = now + 1500;
        } else if (s.timeLeft > 2 && !s.choicePending) {
          s.choicePending = true;
          setBuyChoice(true);
          return;
        } else {
          s.endedByStrings = true;
          finishRef.current();
          return;
        }
      }
      s.floats = s.floats.filter((f) => now - f.born < 900);
      if (s.timeLeft <= 0) {
        finishRef.current();
        return;
      }
      setTick((v) => v + 1);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, paused, buyChoice]);

  useEffect(() => {
    if (phase !== "title") return;
    const id = setInterval(() => {
      for (const y of g.current.yoyos) if (y.state === "float") y.phase += 0.06 * y.speed;
      setTick((v) => v + 1);
    }, 80);
    return () => clearInterval(id);
  }, [phase]);

  const drop = () => {
    const s = g.current;
    if (phase !== "play" || paused || buyChoice) return;
    if (performance.now() - phaseChangedAt.current < 300) return;
    if (s.hook.mode === "swing") s.hook.mode = "down";
  };
  const onDropPointerDown = (e: ReactPointerEvent) => {
    if (activePointers.current.size > 0) return;
    activePointers.current.add(e.pointerId);
    drop();
  };
  useEffect(() => {
    const release = (e: PointerEvent) => activePointers.current.delete(e.pointerId);
    const clear = () => activePointers.current.clear();
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", clear);
    };
  }, []);

  useEffect(() => {
    if (phase !== "play") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (target && target.closest("button, input, select, textarea, a")) return;
      if (e.code === "Space" || e.code === "Enter" || e.code === "ArrowDown") {
        e.preventDefault();
        drop();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, paused, buyChoice]);

  const goTitle = () => {
    phaseChangedAt.current = performance.now();
    setPaused(false);
    setBuyChoice(false);
    activePointers.current.clear();
    g.current = freshRun(g.current.runId);
    setPhase("title");
  };

  const buyString = () => {
    const s = g.current;
    const price = buyPrice(s.buys);
    if (s.score < price) return;
    s.score -= price;
    s.buys += 1;
    s.strings = 1;
    s.catchesOnString = 0;
    s.choicePending = false;
    s.hook = { mode: "swing", x: W / 2, y: HOOK_TOP, targetId: -1, willSnap: false, liftFromY: 0 };
    s.mood = "新しいひも！";
    s.moodUntil = s.elapsed * 1000 + 1500;
    phaseChangedAt.current = performance.now();
    activePointers.current.clear();
    setBuyChoice(false);
  };
  const finishByChoice = () => {
    g.current.endedByStrings = true;
    finishRun();
  };

  const copyChallenge = async () => {
    const s = g.current;
    const text = `ヨーヨーつり「紙ひもは3本だけ」で${s.score}点・${rankOf(s.score)}ランク。超えられる？ #あおまる商店街`;
    try {
      await navigator.clipboard.writeText(text);
      setCopyLabel("コピーした！");
    } catch {
      setCopyLabel(text);
    }
  };

  const s = g.current;
  const nowMs = s.elapsed * 1000;
  const rush = phase === "play" && s.elapsed >= 50;
  const wet = (phase === "play" && nowMs < s.wetUntil) || (phase === "result" && s.endedByStrings);
  const mood = phase === "play"
    ? (nowMs < s.moodUntil ? s.mood : rush ? "お祭りラッシュ！" : s.catchesOnString >= 4 ? "ひもが傷んでる…" : "タイミングを見てタップ！")
    : phase === "result" ? (s.endedByStrings ? "全部切れた…" : "おつかれさま！") : "紙ひもは3本だけ！";
  const price = buyPrice(s.buys);
  const rippleIn = s.waveAt - nowMs;
  const showRipple = phase === "play" && rippleIn > 0 && rippleIn < 1300;
  const next = nextRank(s.score);

  const stage = (
    <div
      role={phase === "play" ? "button" : undefined}
      tabIndex={phase === "play" ? 0 : undefined}
      aria-label={phase === "play" ? "たらいをタップして針を下ろす" : undefined}
      onPointerDown={phase === "play" ? onDropPointerDown : undefined}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: "absolute", left: 0, top: 0, width: W, boxSizing: "border-box",
        height: 480, background: PAPER, border: `3px solid ${INK}`,
        borderRadius: 12, overflow: "hidden", touchAction: "none",
        transform: `scale(${scale})`, transformOrigin: "top left",
        userSelect: "none", WebkitUserSelect: "none", WebkitTouchCallout: "none",
        cursor: phase === "play" ? "pointer" : "default",
      }}
    >
      <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: 26, display: "flex", pointerEvents: "none" }}>
        {Array.from({ length: 10 }).map((_, i) => (
          <div key={i} style={{ flex: 1, background: i % 2 ? PAPER : RED, borderBottom: `3px solid ${INK}` }} />
        ))}
      </div>
      <svg width={W} height="90" viewBox={`0 0 ${W} 90`} style={{ position: "absolute", top: 26, left: 0, pointerEvents: "none" }} aria-hidden="true">
        <path d={`M0 6 Q${W / 2} 34 ${W} 6`} fill="none" stroke={INK} strokeWidth="2" opacity="0.18" />
        {[46, 118, 248, 320].map((x) => (
          <g key={x} opacity="0.16">
            <ellipse cx={x} cy={x === 118 || x === 248 ? 30 : 20} rx="13" ry="16" fill={RED} />
            <line x1={x} y1={x === 118 || x === 248 ? 14 : 4} x2={x} y2={x === 118 || x === 248 ? 46 : 36} stroke={INK} strokeWidth="2" />
          </g>
        ))}
      </svg>
      <div style={{
        position: "absolute", left: 14, right: 14, top: BASIN_TOP, height: BASIN_BOTTOM - BASIN_TOP + 26,
        background: WATER, border: `3px solid ${INK}`, borderRadius: "50% / 12%", pointerEvents: "none",
        transform: `translateX(${s.waveOffset * 0.35}px)`,
      }} />
      <div style={{
        position: "absolute", left: 14, right: 14, top: BASIN_TOP - 16, height: 44,
        border: `3px solid ${INK}`, borderRadius: "50%", background: WATER, pointerEvents: "none",
        transform: `translateX(${s.waveOffset * 0.35}px)`,
      }} />
      {showRipple && (
        <svg width="220" height="70" viewBox="0 0 220 70" style={{ position: "absolute", left: W / 2 - 110, top: BASIN_TOP + 90, pointerEvents: "none" }} aria-hidden="true">
          {[0, 1, 2].map((i) => {
            const p = Math.min(1, Math.max(0, (1300 - rippleIn) / 1300 - i * 0.22));
            return <ellipse key={i} cx="110" cy="35" rx={18 + p * 88} ry={6 + p * 26} fill="none" stroke={PAPER} strokeWidth="3" opacity={0.9 - p * 0.55} />;
          })}
        </svg>
      )}
      {s.yoyos.map((y) => {
        if (y.state === "gone") return null;
        let p = yoyoPos(y, phase === "play" ? s.waveOffset : 0);
        if (y.state === "caught") {
          const shake = y.size === "large" || y.size === "gold" ? Math.sin(nowMs / 28) * 3 : Math.sin(nowMs / 40) * 1.2;
          p = { x: s.hook.x + shake, y: s.hook.y + 14 + SIZE[y.size].r };
        }
        if (y.state === "falling") p = { x: s.hook.x, y: y.fallY };
        const r = SIZE[y.size].r;
        return (
          <div key={y.id} style={{ position: "absolute", left: p.x - (r + 4), top: p.y - r - 26, pointerEvents: "none" }}>
            {y.state === "float" && (
              <div style={{
                position: "absolute", left: 2, top: 26 + r * 1.55, width: (r + 2) * 2, height: 12,
                borderRadius: "50%", background: INK, opacity: 0.16,
              }} />
            )}
            <YoyoShape size={y.size} color={y.color} />
          </div>
        );
      })}
      {phase === "play" && nowMs - s.splash.born < 450 && (
        <svg width="70" height="34" viewBox="0 0 70 34" style={{ position: "absolute", left: s.splash.x - 35, top: s.splash.y - 14, pointerEvents: "none" }} aria-hidden="true">
          <ellipse cx="35" cy="24" rx="30" ry="8" fill="none" stroke={PAPER} strokeWidth="4" />
          <path d="M20 20 q-4 -12 -10 -14 M35 18 q0 -14 4 -18 M50 20 q5 -12 11 -13" fill="none" stroke={PAPER} strokeWidth="4" strokeLinecap="round" />
        </svg>
      )}
      {phase !== "result" && s.hook.mode !== "snapwait" && !buyChoice && (
        <svg width={W} height={480} viewBox={`0 0 ${W} 480`} style={{ position: "absolute", inset: 0, pointerEvents: "none" }} aria-hidden="true">
          <line x1={W / 2} y1={26} x2={s.hook.x} y2={s.hook.y} stroke={INK}
            strokeWidth={s.catchesOnString >= 3 ? 2 : 3}
            strokeDasharray={s.catchesOnString >= 4 ? "7 4" : undefined} />
          <path d={`M${s.hook.x} ${s.hook.y} v16 q0 12 -12 10`} fill="none" stroke={INK} strokeWidth="5" strokeLinecap="round" />
          <circle cx={s.hook.x} cy={s.hook.y} r="5" fill={PAPER} stroke={INK} strokeWidth="3" />
        </svg>
      )}
      {phase === "play" && s.hook.mode === "snapwait" && (
        <>
          <svg width={W} height={480} viewBox={`0 0 ${W} 480`} style={{ position: "absolute", inset: 0, pointerEvents: "none" }} aria-hidden="true">
            <path d={`M${W / 2} 26 q${(s.hook.x - W / 2) / 2} 34 ${s.hook.x - W / 2} 44`} fill="none" stroke={INK} strokeWidth="3" strokeDasharray="6 4" />
            <path d={`M${s.hook.x - 22} ${s.hook.y - 34} l14 12 M${s.hook.x + 22} ${s.hook.y - 34} l-14 12 M${s.hook.x} ${s.hook.y - 44} v16`} stroke={RED} strokeWidth="4" strokeLinecap="round" />
          </svg>
          <div style={{
            position: "absolute", left: 0, right: 0, top: 96, textAlign: "center",
            fontWeight: 900, fontSize: 32, color: RED, textShadow: `2px 2px 0 ${PAPER}`, pointerEvents: "none",
          }}>切れた！</div>
        </>
      )}
      {s.floats.map((f) => (
        <div key={f.id} style={{
          position: "absolute", left: f.x - 35, top: f.y - (nowMs - f.born) / 18, width: 70,
          textAlign: "center", fontWeight: 900, fontSize: 22, color: RED,
          textShadow: `2px 2px 0 ${PAPER}`, pointerEvents: "none",
        }}>{f.text}</div>
      ))}
      <div style={{ position: "absolute", left: 10, bottom: 6, pointerEvents: "none" }}>
        <Bird mood={mood} wet={wet} excited={rush} />
      </div>
      {rush && (
        <div style={{
          position: "absolute", top: 36, right: 10, background: RED, color: PAPER,
          border: `3px solid ${INK}`, borderRadius: 12, padding: "2px 10px", fontWeight: 900, fontSize: 14,
          pointerEvents: "none",
        }}>お祭りラッシュ</div>
      )}
      {phase === "play" && paused && !buyChoice && (
        <div style={{
          position: "absolute", inset: 0, background: "rgba(31,51,72,0.55)",
          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14,
        }}>
          <div style={{ color: PAPER, fontSize: 22, fontWeight: 900 }}>一時停止中</div>
          <button type="button" aria-label="つづける"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setPaused(false)} style={{
              width: 200, height: 56, fontSize: 22, fontWeight: 900, fontFamily: FONT,
              background: YELLOW, color: INK, border: `3px solid ${INK}`, borderRadius: 12, cursor: "pointer",
              touchAction: "manipulation",
            }}>つづける</button>
        </div>
      )}
      {phase === "play" && buyChoice && (
        <div style={{
          position: "absolute", inset: 0, background: "rgba(255,250,240,0.94)",
          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, padding: 20,
        }} role="dialog" aria-label="紙ひもが全部切れた">
          <div style={{ fontSize: 22, fontWeight: 900, color: INK, textAlign: "center" }}>紙ひも、全部切れた！</div>
          <div style={{ fontSize: 14, fontWeight: 800, color: INK }}>
            いま{s.score.toLocaleString()}点・残り{Math.ceil(s.timeLeft)}秒（時間は止まってるよ）
          </div>
          <button type="button" disabled={s.score < price}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={buyString} style={{
              width: "100%", maxWidth: 300, height: 64, fontSize: 22, fontWeight: 900, fontFamily: FONT,
              background: s.score < price ? PAPER : YELLOW, color: INK,
              border: `3px solid ${INK}`, borderRadius: 12,
              cursor: s.score < price ? "default" : "pointer", opacity: s.score < price ? 0.55 : 1,
              touchAction: "manipulation",
            }}>
            {s.score < price ? `${price}点必要（あと${price - s.score}点）` : `${price}点でひも1本買う`}
          </button>
          <button type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={finishByChoice} style={{
              width: "100%", maxWidth: 300, height: 64, fontSize: 22, fontWeight: 900, fontFamily: FONT,
              background: PAPER, color: INK, border: `3px solid ${INK}`, borderRadius: 12, cursor: "pointer",
              touchAction: "manipulation",
            }}>ここで終わる</button>
        </div>
      )}
    </div>
  );

  const primaryBtn = {
    width: "100%", height: 64, fontSize: 22, fontWeight: 900, fontFamily: FONT,
    background: RED, color: PAPER, border: `3px solid ${INK}`, borderRadius: 12, cursor: "pointer",
  } as const;
  const subBtn = {
    width: "100%", height: 44, marginTop: 8, fontSize: 14, fontWeight: 800, fontFamily: FONT,
    background: PAPER, color: INK, border: `3px solid ${INK}`, borderRadius: 12, cursor: "pointer",
  } as const;

  return (
    <OneScreen style={{ background: PAPER, fontFamily: FONT, color: INK }}>
      <div style={{ padding: "10px 12px 0", maxWidth: W + 24, margin: "0 auto", width: "100%", boxSizing: "border-box" }}>
        {phase === "title" && (
          <div style={{ textAlign: "center" }}>
            <h1 style={{ fontSize: 32, fontWeight: 900, margin: "2px 0 0", letterSpacing: 2 }}>ヨーヨーつり</h1>
            <p style={{ margin: "2px 0 0", fontSize: 17, fontWeight: 900, color: RED }}>紙ひもは3本だけ。</p>
            <p style={{ margin: "4px 0 0", fontSize: 14, fontWeight: 700 }}>
              揺れる輪に針を通して釣ろう。大きいほど高得点、でも重くて切れやすい。
            </p>
            <div style={{ display: "flex", justifyContent: "center", gap: 8, marginTop: 8 }}>
              {[
                { label: "タップで落とす", icon: (
                  <svg width="34" height="40" viewBox="0 0 34 40" aria-hidden="true">
                    <line x1="17" y1="2" x2="17" y2="22" stroke={INK} strokeWidth="3" />
                    <path d="M17 22 v8 q0 7 -8 6" fill="none" stroke={INK} strokeWidth="4" strokeLinecap="round" />
                  </svg>) },
                { label: "大きいほど重い", icon: (
                  <div style={{ transform: "scale(0.56)", transformOrigin: "bottom center", height: 56, display: "flex", alignItems: "flex-end" }}>
                    <YoyoShape size="large" color="red" />
                  </div>) },
                { label: "切れたら次のひも", icon: <StringIcons left={3} strain={0} /> },
              ].map((step) => (
                <div key={step.label} style={{
                  flex: 1, maxWidth: 112, border: `2px solid ${INK}`, borderRadius: 12,
                  padding: "6px 4px 4px", display: "flex", flexDirection: "column", alignItems: "center", gap: 2,
                  minHeight: 86, boxSizing: "border-box", justifyContent: "flex-end",
                }}>
                  <div style={{ height: 56, display: "flex", alignItems: "flex-end" }}>{step.icon}</div>
                  <div style={{ fontSize: 12, fontWeight: 800 }}>{step.label}</div>
                </div>
              ))}
            </div>
            <div style={{ display: "flex", justifyContent: "center", gap: 14, marginTop: 6, fontWeight: 800, fontSize: 12 }}>
              {(Object.keys(SIZE) as Size[]).map((k) => (
                <span key={k}>{SIZE[k].label} {SIZE[k].pts}点</span>
              ))}
              <span>60秒</span>
            </div>
            {best.data && best.data.best > 0 && (
              <p style={{ margin: "2px 0 0", fontSize: 14, fontWeight: 800 }}>ベスト {best.data.best.toLocaleString()}点</p>
            )}
          </div>
        )}
        {phase === "play" && (
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontWeight: 900 }}>
              <span style={{ fontSize: 22 }}>{s.score.toLocaleString()}<span style={{ fontSize: 14 }}>点</span></span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
                ひも<StringIcons left={s.strings} strain={s.catchesOnString} />
              </span>
              <span style={{ fontSize: 22, color: s.timeLeft <= 10 ? RED : INK }}>{Math.ceil(s.timeLeft)}<span style={{ fontSize: 14 }}>秒</span></span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, fontWeight: 800, marginTop: 2 }}>
              <span>{s.caught}こ釣れた{s.combo >= 2 ? `・${s.combo}れんぞく` : ""}</span>
              <span>{s.catchesOnString >= 4 ? "ひもが傷んでる" : "大きいほど切れやすい"}</span>
            </div>
            <div style={{ height: 12, border: `2px solid ${INK}`, borderRadius: 12, overflow: "hidden", margin: "4px 0 8px" }}>
              <div style={{ height: "100%", width: `${(s.timeLeft / 60) * 100}%`, background: s.timeLeft <= 10 ? RED : BIRD }} />
            </div>
          </div>
        )}
        {phase === "result" && (
          <div style={{ textAlign: "center" }}>
            <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 16 }}>
              <span style={{
                fontSize: 32, fontWeight: 900, width: 72, height: 72, lineHeight: "72px",
                background: YELLOW, color: INK, border: `3px solid ${INK}`, borderRadius: "50%",
              }} aria-label={`${rankOf(s.score)}ランク`}>{rankOf(s.score)}</span>
              <span style={{ textAlign: "left" }}>
                <span style={{ display: "block", fontSize: 32, fontWeight: 900 }}>{s.score.toLocaleString()}点</span>
                <span style={{ display: "block", fontSize: 14, fontWeight: 800 }}>
                  {s.caught}こ釣れた・最大{s.maxCombo}れんぞく{s.buys > 0 ? `・ひも購入${s.buys}回` : ""}
                </span>
                <span style={{ display: "block", fontSize: 14, fontWeight: 900, color: RED }}>
                  {next ? `あと${next.need.toLocaleString()}点で${next.rank}ランク` : "最高ランク！"}
                </span>
                {s.isBest && <span style={{ display: "block", fontSize: 14, fontWeight: 900 }}>ベスト更新！</span>}
                {best.data && best.data.best > 0 && !s.isBest && (
                  <span style={{ display: "block", fontSize: 12, fontWeight: 700 }}>ベスト {Math.max(best.data.best, s.score).toLocaleString()}点</span>
                )}
              </span>
            </div>
          </div>
        )}
      </div>

      <OneScreen.Fill>
        <div ref={fillRef} style={{
          height: "100%", display: "flex", alignItems: "center", justifyContent: "center",
          padding: "8px 12px 0", boxSizing: "border-box",
        }}>
          <div style={{ position: "relative", width: W * scale, height: 480 * scale, flexShrink: 0 }}>
            {stage}
          </div>
        </div>
      </OneScreen.Fill>

      <div className="pb-safe-offset-3" style={{ paddingTop: 10, paddingLeft: 12, paddingRight: 12, maxWidth: W + 24, margin: "0 auto", width: "100%", boxSizing: "border-box" }}>
        {phase === "title" && (
          <>
            <button type="button" onClick={start} style={primaryBtn}>はじめる</button>
            <button type="button" onClick={() => setTestResult(selfTest())} style={{ ...subBtn, height: 36 }}>じぶんテスト</button>
            {testResult.length > 0 && (
              <div role="status" style={{ fontWeight: 700, fontSize: 12, lineHeight: 1.35, marginTop: 6, textAlign: "left", maxHeight: 66, overflowY: "auto" }}>
                {testResult.map((line) => <div key={line}>{line}</div>)}
              </div>
            )}
          </>
        )}
        {phase === "play" && (
          <>
            <button type="button" aria-label="針を下ろす" disabled={paused || buyChoice} onPointerDown={onDropPointerDown}
              onContextMenu={(e) => e.preventDefault()}
              onClick={(e) => { if (e.detail === 0) drop(); }} style={{
              width: "100%", height: 64, fontSize: 22, fontWeight: 900, fontFamily: FONT,
              background: YELLOW, color: INK, border: `3px solid ${INK}`, borderRadius: 12,
              cursor: paused || buyChoice ? "default" : "pointer", opacity: paused || buyChoice ? 0.45 : 1,
              touchAction: "none", userSelect: "none", WebkitUserSelect: "none", WebkitTouchCallout: "none",
            }}>つる！</button>
            <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
              <button type="button" disabled={buyChoice} onClick={() => setPaused((v) => !v)} style={{
                flex: 1, height: 36, fontSize: 14, fontWeight: 800, fontFamily: FONT,
                background: PAPER, color: INK, border: `3px solid ${INK}`, borderRadius: 12, cursor: "pointer",
                touchAction: "manipulation", opacity: buyChoice ? 0.45 : 1,
              }}>{paused ? "つづける" : "一時停止"}</button>
              <button type="button" onClick={goTitle} style={{
                flex: 1, height: 36, fontSize: 14, fontWeight: 800, fontFamily: FONT,
                background: PAPER, color: INK, border: `3px solid ${INK}`, borderRadius: 12, cursor: "pointer",
                touchAction: "manipulation",
              }}>やめる</button>
            </div>
          </>
        )}
        {phase === "result" && (
          <>
            {saveError && (
              <>
                <p role="alert" style={{ fontWeight: 800, fontSize: 14, textAlign: "center", margin: "0 0 8px" }}>
                  スコアを保存できませんでした
                </p>
                <button type="button" disabled={save.isPending}
                  onClick={() => save.mutate({ score: s.score, caught: s.caught, rank: rankOf(s.score), runId: s.runId })} style={{
                  width: "100%", height: 48, marginBottom: 8, fontSize: 17, fontWeight: 900, fontFamily: FONT,
                  background: YELLOW, color: INK, border: `3px solid ${INK}`, borderRadius: 12, cursor: "pointer",
                  touchAction: "manipulation", opacity: save.isPending ? 0.6 : 1,
                }}>{save.isPending ? "保存中…" : "保存を再試行"}</button>
              </>
            )}
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" onClick={start} style={{ ...primaryBtn, flex: 1 }}>もう一回</button>
              <button type="button" onClick={goTitle} style={{ ...subBtn, flex: 1, height: 64, marginTop: 0 }}>タイトルへ</button>
            </div>
            <button type="button" onClick={() => void copyChallenge()} style={{ ...subBtn, height: 44, overflowWrap: "anywhere" }}>
              {copyLabel}
            </button>
            <p style={{ margin: "8px 0 0", textAlign: "center", fontSize: 12, fontWeight: 800 }}>
              あおまる商店街／隣の店：さかなすくい・かたぬき
            </p>
          </>
        )}
      </div>
    </OneScreen>
  );
}
