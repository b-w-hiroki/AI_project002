import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";

// 型紙：紙色＋墨＋鳥青。黄は差し色（金の型・くちばし・攻めバッジのみ）。
const PAPER = "#f6efe0";
const PAPER2 = "#fffdf6";
const INK = "#26304a";
const BIRD = "#3e9be9";
const YELLOW = "#f2a93b";
const RED = "#e5484d";
const DIM = "#6b7690";
const GAME_SEC = 60;
const FEVER_SEC = 8;
const POINTS = 64;
const FINALE_AT = 10; // ラスト10秒で大きな型1枚
const EXCHANGE_BASE = 300; // 針交換の値段（回ごとに+200）

type Pt = { x: number; y: number };
type Phase = "title" | "play" | "result";
type ShapeState = "trace" | "pop" | "broken";
type Kind = "normal" | "gold" | "finale";

const C = 160;
function polar(r: number, deg: number): Pt {
  const a = ((deg - 90) * Math.PI) / 180;
  return { x: C + r * Math.cos(a), y: C + r * Math.sin(a) };
}
function polygon(verts: Pt[], per = 24): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    if (!a || !b) continue;
    for (let j = 0; j < per; j++) {
      out.push({ x: a.x + ((b.x - a.x) * j) / per, y: a.y + ((b.y - a.y) * j) / per });
    }
  }
  return out;
}
function curve(fn: (t: number) => Pt, n = 180): Pt[] {
  return Array.from({ length: n }, (_, i) => fn(i / n));
}

type ShapeDef = { name: string; base: number; outline: () => Pt[] };
const SHAPES: ShapeDef[] = [
  { name: "まる", base: 100, outline: () => curve((t) => polar(94, t * 360)) },
  {
    name: "さんかく",
    base: 130,
    outline: () => polygon([polar(102, 0), polar(102, 120), polar(102, 240)]),
  },
  {
    name: "しかく",
    base: 150,
    outline: () =>
      polygon([
        { x: C - 80, y: C - 80 },
        { x: C + 80, y: C - 80 },
        { x: C + 80, y: C + 80 },
        { x: C - 80, y: C + 80 },
      ]),
  },
  { name: "ろっかく", base: 180, outline: () => polygon(Array.from({ length: 6 }, (_, i) => polar(98, i * 60))) },
  {
    name: "ほし",
    base: 240,
    outline: () =>
      polygon(
        Array.from({ length: 10 }, (_, i) => polar(i % 2 === 0 ? 104 : 46, i * 36)),
        14,
      ),
  },
  {
    name: "ハート",
    base: 270,
    outline: () =>
      curve((t) => {
        const a = t * Math.PI * 2;
        const x = 16 * Math.sin(a) ** 3;
        const y =
          13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a);
        return { x: C + x * 6.1, y: C - y * 6.1 + 8 };
      }),
  },
  {
    name: "さくら",
    base: 300,
    outline: () =>
      curve((t) => {
        const deg = t * 360;
        return polar(80 + 24 * Math.cos((5 * deg * Math.PI) / 180), deg);
      }),
  },
  {
    name: "つき",
    base: 330,
    outline: () => {
      const outer = curve((t) => polar(100, 55 + t * 250), 110);
      const inner = curve((t) => {
        const a = ((305 - t * 250 - 90) * Math.PI) / 180;
        return { x: C + 44 + 88 * Math.cos(a), y: C + 88 * Math.sin(a) };
      }, 110);
      return [...outer, ...inner];
    },
  },
];

// 時間波：序盤やさしい → 中盤まるい息抜き → 終盤細かい → ラスト大きな型
const EASY = [0, 1, 2, 3];
const BREATHER = [0];
const DETAIL = [4, 5, 6, 7, 4, 6];

type Current = { def: ShapeDef; kind: Kind; scale: number; base: number; label: string };

function resample(pts: Pt[], n: number): Pt[] {
  const seg: number[] = [];
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (!a || !b) continue;
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    seg.push(d);
    total += d;
  }
  const out: Pt[] = [];
  let idx = 0;
  let acc = 0;
  for (let k = 0; k < n; k++) {
    const target = (total * k) / n;
    while (idx < seg.length - 1 && acc + (seg[idx] ?? 0) < target) {
      acc += seg[idx] ?? 0;
      idx++;
    }
    const a = pts[idx];
    const b = pts[(idx + 1) % pts.length];
    const len = seg[idx] ?? 1;
    if (!a || !b) continue;
    const f = len === 0 ? 0 : (target - acc) / len;
    out.push({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
  }
  return out;
}

function pathOf(pts: Pt[]): string {
  return pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ") + " Z";
}

const RANKS = [
  { rank: "S", at: 4200 },
  { rank: "A", at: 3000 },
  { rank: "B", at: 1900 },
  { rank: "C", at: 1000 },
] as const;
function rankOf(score: number): "S" | "A" | "B" | "C" | "D" {
  for (const r of RANKS) if (score >= r.at) return r.rank;
  return "D";
}
function nextRank(score: number): { rank: string; need: number } | null {
  const above = [...RANKS].reverse().find((r) => score < r.at);
  return above ? { rank: above.rank, need: above.at - score } : null;
}

const CRACKS = [
  "M160,60 L148,110 L172,150 L150,205",
  "M70,120 L120,140 L150,118 L205,150",
  "M250,95 L215,140 L238,190 L200,240",
];
const CHEERS = ["ぬけた！", "いいね！", "その調子！", "きれい！", "うまい！"];

function Bird({
  fast,
  size = 76,
  mood = "normal",
}: {
  fast?: boolean;
  size?: number;
  mood?: "normal" | "happy" | "fail";
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 90 90" aria-hidden="true" className={fast ? "anim-bob-fast" : "anim-bob"}>
      <path d="M38,20 Q34,8 26,6 M46,18 Q46,6 40,2" stroke={INK} strokeWidth="4" fill="none" strokeLinecap="round" />
      <ellipse cx="45" cy="52" rx="31" ry="28" fill={BIRD} stroke={INK} strokeWidth="3.5" />
      <ellipse cx="48" cy="62" rx="17" ry="14" fill={PAPER2} />
      <path
        className={fast ? "bird-wing-fast" : "bird-wing"}
        d="M20,44 Q2,38 4,22 Q18,26 24,38 Z"
        fill={BIRD}
        stroke={INK}
        strokeWidth="3.5"
        strokeLinejoin="round"
      />
      {mood === "fail" ? (
        <>
          {/* 粉まみれの失敗顔：×目＋白い粉 */}
          <path d="M50,38 L62,50 M62,38 L50,50" stroke={INK} strokeWidth="4" strokeLinecap="round" />
          <circle cx="34" cy="34" r="7" fill={PAPER2} opacity="0.95" />
          <circle cx="58" cy="26" r="5" fill={PAPER2} opacity="0.95" />
          <circle cx="26" cy="58" r="6" fill={PAPER2} opacity="0.9" />
          <circle cx="66" cy="66" r="5" fill={PAPER2} opacity="0.9" />
          <circle cx="44" cy="76" r="4" fill={PAPER2} opacity="0.9" />
        </>
      ) : mood === "happy" ? (
        <path d="M50,46 Q56,39 62,46" stroke={INK} strokeWidth="4" fill="none" strokeLinecap="round" />
      ) : (
        <circle cx="56" cy="44" r="4" fill={INK} />
      )}
      <path d="M66,50 L82,55 L66,61 Z" fill={YELLOW} stroke={INK} strokeWidth="3" strokeLinejoin="round" />
      <circle cx="48" cy="55" r="6" fill={RED} opacity="0.7" />
      <path d="M36,80 L36,87 M54,80 L54,87" stroke={YELLOW} strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

// 背景は薄く静かな空気：紙の上の淡い点だけ
function PaperDots() {
  const dots = [
    [8, 6], [22, 14], [88, 8], [76, 18], [12, 30], [92, 34],
    [5, 55], [95, 62], [16, 82], [86, 88], [40, 4], [64, 10],
  ] as const;
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden="true">
      {dots.map(([x, y], i) => (
        <span
          key={i}
          className="absolute rounded-full"
          style={{
            left: `${x}%`, top: `${y}%`, width: 5, height: 5,
            background: INK, opacity: 0.1,
          }}
        />
      ))}
    </div>
  );
}

type DoneShape = { name: string; kind: Kind };

export function App() {
  const queryClient = useQueryClient();
  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const save = useMutation({
    mutationFn: (v: { score: number; shapes: number; rank: "S" | "A" | "B" | "C" | "D" }) =>
      api.saveScore(v),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["best"] }),
    onError: () => setSaveFailed(true),
  });

  const [phase, setPhase] = useState<Phase>("title");
  const [score, setScore] = useState(0);
  const [combo, setCombo] = useState(0);
  const [doneCount, setDoneCount] = useState(0);
  const [timeLeft, setTimeLeft] = useState(GAME_SEC);
  const [gauge, setGauge] = useState(0);
  const [feverLeft, setFeverLeft] = useState(0);
  const [current, setCurrent] = useState<Current>(() => ({
    def: SHAPES[0]!, kind: "normal", scale: 1, base: SHAPES[0]!.base, label: SHAPES[0]!.name,
  }));
  const [visited, setVisited] = useState<number[]>([]);
  const [cracks, setCracks] = useState(0);
  const [phrase, setPhrase] = useState("線をなぞってね！");
  const [popup, setPopup] = useState<{ id: number; text: string; bad?: boolean } | null>(null);
  const [shapeState, setShapeState] = useState<ShapeState>("trace");
  const [needle, setNeedle] = useState<Pt | null>(null);
  const [shaking, setShaking] = useState(false);
  const [warning, setWarning] = useState(false);
  const [riskMult, setRiskMult] = useState(1);
  const [choice, setChoice] = useState<{ cost: number } | null>(null);
  const [completed, setCompleted] = useState<DoneShape[]>([]);
  const [brokenCount, setBrokenCount] = useState(0);
  const [copied, setCopied] = useState(false);
  const [result, setResult] = useState<{ score: number; shapes: number; isBest: boolean; best: number } | null>(null);
  const [displayScore, setDisplayScore] = useState(0);
  const [targetIdx, setTargetIdx] = useState<number | null>(null);
  const [traceDir, setTraceDir] = useState(0);
  const [saveFailed, setSaveFailed] = useState(false);
  const [timeFrac, setTimeFrac] = useState(1);
  const [paused, setPaused] = useState(false);
  const [needleTouch, setNeedleTouch] = useState(false);

  const checkpoints = useMemo(
    () =>
      resample(
        current.def.outline().map((p) => ({
          x: C + (p.x - C) * current.scale,
          y: C + (p.y - C) * current.scale,
        })),
        POINTS,
      ),
    [current],
  );
  const fever = feverLeft > 0;

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const currentRef = useRef(current);
  currentRef.current = current;
  const scoreRef = useRef(0);
  const doneRef = useRef(0);
  const comboRef = useRef(0);
  const gaugeRef = useRef(0);
  const endAtRef = useRef(0);
  const feverEndRef = useRef(0);
  const lockRef = useRef(false);
  const savedRef = useRef(false);
  const spawnRef = useRef(0);
  const phaseCountRef = useRef({ easy: 0, breather: 0, detail: 0 });
  const goldCountRef = useRef(0);
  const finaleRef = useRef(false);
  const exchangeRef = useRef(0);
  const brokenRef = useRef(0);
  const completedRef = useRef<DoneShape[]>([]);
  const riskRef = useRef(0);
  const warningRef = useRef(false);
  const lastWarnToneRef = useRef(0);
  const choiceRef = useRef<{ cost: number } | null>(null);
  const choiceStartedRef = useRef(0);
  const traceRef = useRef({
    started: false, dir: 0, next: 0, count: 0, outside: false,
    distSum: 0, samples: 0, startedAt: 0, cracks: 0, last: null as Pt | null,
    anchor: null as Pt | null, hintAt: 0, lastNearest: -1, reverseStreak: 0,
    riskAnnounced: false,
  });
  const activePointerRef = useRef<number | null>(null);
  const pausedRef = useRef(false);
  const pauseStartedRef = useRef(0);
  const guardUntilRef = useRef(0);
  const pendingSaveRef = useRef<{ score: number; shapes: number; rank: "S" | "A" | "B" | "C" | "D" } | null>(null);
  const saveTokenRef = useRef(0);
  const discWrapRef = useRef<HTMLDivElement | null>(null);
  const needleRef = useRef<Pt | null>(null);
  const setNeedleBoth = useCallback((pt: Pt | null, touch = false) => {
    needleRef.current = pt;
    setNeedle(pt);
    setNeedleTouch(pt !== null && touch);
  }, []);
  const checkpointsRef = useRef(checkpoints);
  checkpointsRef.current = checkpoints;
  const audioRef = useRef<AudioContext | null>(null);

  const tone = useCallback((freq: number, dur = 0.12, delay = 0, type: OscillatorType = "sine") => {
    try {
      audioRef.current ??= new AudioContext();
      const ctx = audioRef.current;
      if (ctx.state === "suspended") void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = ctx.currentTime + delay;
      osc.type = type;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.1, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + dur);
    } catch {
      /* 音が出なくても遊べる */
    }
  }, []);

  const setWarningBoth = useCallback((v: boolean) => {
    if (warningRef.current === v) return;
    warningRef.current = v;
    setWarning(v);
  }, []);

  const resetTrace = useCallback(() => {
    traceRef.current = {
      started: false, dir: 0, next: 0, count: 0, outside: false,
      distSum: 0, samples: 0, startedAt: performance.now(), cracks: 0, last: null,
      anchor: null, hintAt: 0, lastNearest: -1, reverseStreak: 0, riskAnnounced: false,
    };
    riskRef.current = 0;
    setRiskMult(1);
    setWarningBoth(false);
    setVisited([]);
    setCracks(0);
    setTargetIdx(null);
    setTraceDir(0);
    setShapeState("trace");
    lockRef.current = false;
  }, [setWarningBoth]);

  // 時間波に沿って次の型を選ぶ。金の型は中盤以降、ラスト10秒は大きな型。
  const pickShape = useCallback((remain: number): { cur: Current; note: string | null } => {
    spawnRef.current += 1;
    const pc = phaseCountRef.current;
    if (remain <= FINALE_AT + 0.5 && !finaleRef.current) {
      finaleRef.current = true;
      const def = SHAPES[6]!;
      return {
        cur: { def, kind: "finale", scale: 1.14, base: 900, label: `大きな${def.name}` },
        note: "ラスト！ 大きな型で決着！",
      };
    }
    const goldDue =
      remain <= 34 && remain > FINALE_AT + 1 && currentRef.current.kind !== "gold" &&
      ((goldCountRef.current === 0 && remain <= 31) || spawnRef.current % 5 === 4);
    if (goldDue) {
      goldCountRef.current += 1;
      const def = SHAPES[DETAIL[pc.detail++ % DETAIL.length] ?? 4]!;
      return {
        cur: { def, kind: "gold", scale: 1.05, base: def.base, label: `金の${def.name}` },
        note: "金の型！ 完成で3倍！",
      };
    }
    if (remain > 44) {
      const def = SHAPES[EASY[pc.easy++ % EASY.length] ?? 0]!;
      return { cur: { def, kind: "normal", scale: 1, base: def.base, label: def.name }, note: null };
    }
    if (remain > 32) {
      const def = SHAPES[BREATHER[pc.breather++ % BREATHER.length] ?? 0]!;
      return {
        cur: { def, kind: "normal", scale: 1.06, base: def.base, label: def.name },
        note: "ほっと一息、まるい型",
      };
    }
    const def = SHAPES[DETAIL[pc.detail++ % DETAIL.length] ?? 4]!;
    return { cur: { def, kind: "normal", scale: 1, base: def.base, label: def.name }, note: null };
  }, []);

  const spawnNext = useCallback(() => {
    const remain = Math.max(0, (endAtRef.current - performance.now()) / 1000);
    const { cur, note } = pickShape(remain);
    setCurrent(cur);
    resetTrace();
    if (note) setPhrase(note);
    if (cur.kind !== "normal") {
      tone(1046, 0.14);
      tone(1568, 0.22, 0.12);
    }
  }, [pickShape, resetTrace, tone]);

  const completeShape = useCallback(() => {
    lockRef.current = true;
    setWarningBoth(false);
    const tr = traceRef.current;
    const cur = currentRef.current;
    const elapsed = (performance.now() - tr.startedAt) / 1000;
    const avgDist = tr.samples > 0 ? tr.distSum / tr.samples : 10;
    const accBonus = Math.max(0, Math.round(110 - avgDist * 7));
    const timeBonus = Math.max(0, Math.round(90 - elapsed * 13));
    const crackPenalty = tr.cracks * 30;
    const isFever = performance.now() < feverEndRef.current;
    // リスク波：攻めたなぞり（倍率）× 金の型3倍 × フィーバー2倍
    const mult = (1 + riskRef.current) * (cur.kind === "gold" ? 3 : 1) * (isFever ? 2 : 1);
    const gained = Math.round(
      Math.max(50, cur.base + accBonus + timeBonus - crackPenalty) * mult,
    );
    scoreRef.current += gained;
    doneRef.current += 1;
    comboRef.current += 1;
    completedRef.current = [...completedRef.current, { name: cur.def.name, kind: cur.kind }];
    setCompleted(completedRef.current);
    setScore(scoreRef.current);
    setDoneCount(doneRef.current);
    setCombo(comboRef.current);
    setShapeState("pop");
    setPopup({ id: Date.now(), text: `+${gained}` });
    setPhrase(
      cur.kind === "finale"
        ? "大きな型、ぬけた！"
        : cur.kind === "gold"
          ? "金の型、ぬけた！"
          : (CHEERS[Math.floor(Math.random() * CHEERS.length)] ?? "ぬけた！"),
    );
    tone(660, 0.12);
    tone(880, 0.12, 0.09);
    tone(1320, 0.2, 0.18);
    if (!isFever) {
      gaugeRef.current = Math.min(100, gaugeRef.current + 34);
      if (gaugeRef.current >= 100) {
        feverEndRef.current = performance.now() + FEVER_SEC * 1000;
        setFeverLeft(FEVER_SEC);
        setPhrase("フィーバー！ 2倍だよ！");
        tone(784, 0.12, 0.25);
        tone(1046, 0.12, 0.35);
        tone(1568, 0.28, 0.45);
      }
      setGauge(gaugeRef.current);
    }
    window.setTimeout(() => {
      if (phaseRef.current === "play" && !choiceRef.current) spawnNext();
    }, 520);
  }, [setWarningBoth, spawnNext, tone]);

  // 割れた瞬間だけ大きな2択：得点で針を替えて同じ型を続ける／次の型へ。
  // 選ぶ間は時間は止まる。プレイ中の操作は増やさない。
  const breakShape = useCallback(() => {
    lockRef.current = true;
    setWarningBoth(false);
    comboRef.current = 0;
    setCombo(0);
    gaugeRef.current = Math.max(0, gaugeRef.current - 30);
    setGauge(gaugeRef.current);
    brokenRef.current += 1;
    setBrokenCount(brokenRef.current);
    setShapeState("broken");
    setPopup({ id: Date.now(), text: "われた…", bad: true });
    setPhrase("われた…");
    tone(180, 0.25, 0, "sawtooth");
    tone(120, 0.35, 0.12, "sawtooth");
    try {
      navigator.vibrate?.(60);
    } catch { /* 振動なしでも遊べる */ }
    const cost = EXCHANGE_BASE + exchangeRef.current * 200;
    window.setTimeout(() => {
      if (phaseRef.current !== "play") return;
      choiceRef.current = { cost };
      choiceStartedRef.current = performance.now();
      setChoice({ cost });
      activePointerRef.current = null;
      setNeedleBoth(null);
    }, 650);
  }, [setNeedleBoth, setWarningBoth, tone]);

  const resolveChoice = useCallback(
    (exchange: boolean) => {
      const cur = choiceRef.current;
      if (!cur) return;
      choiceRef.current = null;
      setChoice(null);
      const shift = performance.now() - choiceStartedRef.current;
      endAtRef.current += shift;
      if (feverEndRef.current > 0) feverEndRef.current += shift;
      traceRef.current.startedAt += shift;
      guardUntilRef.current = performance.now() + 250;
      if (exchange && scoreRef.current >= cur.cost) {
        scoreRef.current -= cur.cost;
        exchangeRef.current += 1;
        setScore(scoreRef.current);
        const tr = traceRef.current;
        tr.cracks = 0;
        tr.outside = false;
        tr.last = null;
        riskRef.current = 0;
        setRiskMult(1);
        setCracks(0);
        setShapeState("trace");
        setPopup(null);
        setPhrase("新しい針！ つづきからね");
        lockRef.current = false;
        tone(880, 0.1);
        tone(1318, 0.16, 0.09);
      } else {
        setPopup(null);
        spawnNext();
      }
    },
    [spawnNext, tone],
  );

  const feed = useCallback(
    (pt: Pt, isDown = false) => {
      if (phaseRef.current !== "play" || lockRef.current || pausedRef.current || choiceRef.current) return;
      const cps = checkpointsRef.current;
      const tr = traceRef.current;
      let nearest = -1;
      let nearestDist = Infinity;
      for (let i = 0; i < cps.length; i++) {
        const p = cps[i];
        if (!p) continue;
        const d = Math.hypot(p.x - pt.x, p.y - pt.y);
        if (d < nearestDist) {
          nearestDist = d;
          nearest = i;
        }
      }
      // 攻めるほど許容幅が狭くなる（あと1ミリで割れる）
      const tolerance = 36 - riskRef.current * 13;
      if (!tr.started) {
        if (nearestDist <= 32 && nearest >= 0) {
          tr.started = true;
          tr.count = 1;
          tr.next = nearest;
          tr.anchor = pt;
          tr.startedAt = performance.now();
          setVisited([nearest]);
          setTargetIdx(nearest);
          tone(990, 0.06);
        }
        return;
      }
      if (isDown) {
        tr.outside = nearestDist >= tolerance - 10;
        tr.anchor = pt;
        tr.last = pt;
      }
      if (tr.last && Math.hypot(pt.x - tr.last.x, pt.y - tr.last.y) > 3) {
        tr.distSum += Math.min(nearestDist, 60);
        tr.samples += 1;
        tr.last = pt;
        // リスク波：線の内側ぎりぎりは倍率アップ、中心寄りは安全だが倍率が下がる
        const cp = cps[nearest];
        const cpNext = cps[(nearest + 1) % POINTS];
        const cpPrev = cps[(nearest - 1 + POINTS) % POINTS];
        if (cp && cpNext && cpPrev && nearestDist <= 30) {
          let nx = -(cpNext.y - cpPrev.y);
          let ny = cpNext.x - cpPrev.x;
          const nl = Math.hypot(nx, ny) || 1;
          nx /= nl;
          ny /= nl;
          if (nx * (cp.x - C) + ny * (cp.y - C) < 0) {
            nx = -nx;
            ny = -ny;
          }
          const s = (pt.x - cp.x) * nx + (pt.y - cp.y) * ny; // +が外側、−が内側
          if (s >= -9 && s <= 5) riskRef.current = Math.min(1, riskRef.current + 0.012);
          else if (s < -15) riskRef.current = Math.max(0, riskRef.current - 0.03);
          else riskRef.current = Math.max(0, riskRef.current - 0.008);
          const mult = 1 + riskRef.current;
          setRiskMult((prev) => (Math.abs(prev - mult) > 0.04 ? mult : prev));
          if (mult >= 1.5 && !tr.riskAnnounced) {
            tr.riskAnnounced = true;
            setPhrase("攻めてる！ 点が増えるけど割れやすいよ");
          }
        }
      }
      // 驚き波：ひび直前の警告（線の震え＋警告音）。気づいて止まれる。
      const tolNow = 36 - riskRef.current * 13;
      if (!isDown && nearestDist > tolNow - 12 && nearestDist <= tolNow) {
        if (!warningRef.current) {
          try {
            navigator.vibrate?.(12);
          } catch { /* 振動なしでも遊べる */ }
        }
        setWarningBoth(true);
        if (performance.now() - lastWarnToneRef.current > 320) {
          lastWarnToneRef.current = performance.now();
          tone(1318, 0.07, 0, "triangle");
        }
      } else if (nearestDist <= tolNow - 14) {
        setWarningBoth(false);
      }
      // はみ出し判定：線から離れたら「ひび」
      if (!isDown && nearestDist > tolNow && !tr.outside) {
        tr.outside = true;
        tr.cracks += 1;
        setCracks(tr.cracks);
        setWarningBoth(false);
        setShaking(true);
        window.setTimeout(() => setShaking(false), 600);
        try {
          navigator.vibrate?.(35);
        } catch { /* 振動なしでも遊べる */ }
        if (tr.cracks >= 3) {
          breakShape();
          return;
        }
        setPhrase("あぶない！ ひびが入った！");
        tone(220, 0.16, 0, "square");
      } else if (nearestDist < tolNow - 10) {
        tr.outside = false;
      }
      const advance = (idx: number) => {
        tr.count += 1;
        setVisited((v) => [...v, idx]);
        setTargetIdx(tr.next);
        if (tr.count % 16 === 0) tone(880 + tr.count * 6, 0.05);
      };
      if (tr.dir === 0) {
        if (!tr.anchor) {
          tr.anchor = pt;
          return;
        }
        const mx = pt.x - tr.anchor.x;
        const my = pt.y - tr.anchor.y;
        if (Math.hypot(mx, my) < 8) return;
        const ahead = cps[(nearest + 1) % POINTS];
        const behind = cps[(nearest - 1 + POINTS) % POINTS];
        if (!ahead || !behind) return;
        tr.dir = mx * (ahead.x - behind.x) + my * (ahead.y - behind.y) >= 0 ? 1 : -1;
        setTraceDir(tr.dir);
        tr.anchor = null;
        const gap = Math.min(
          (nearest - tr.next + POINTS) % POINTS,
          (tr.next - nearest + POINTS) % POINTS,
        );
        if (gap > 3) {
          tr.count = 1;
          setVisited([nearest]);
        }
        tr.next = ((gap > 3 ? nearest : tr.next) + tr.dir + POINTS) % POINTS;
        setTargetIdx(tr.next);
      }
      const windowSize = isDown ? 6 : 14;
      let guard = 0;
      while (guard++ < POINTS) {
        let jump = 0;
        for (let s = 1; s <= windowSize; s++) {
          const idx = (tr.next + tr.dir * (s - 1) + POINTS * 2) % POINTS;
          const p = cps[idx];
          if (p && Math.hypot(p.x - pt.x, p.y - pt.y) <= 22) jump = s;
        }
        if (jump === 0) break;
        for (let s = 0; s < jump; s++) {
          const idx = tr.next;
          tr.next = (tr.next + tr.dir + POINTS) % POINTS;
          advance(idx);
          if (tr.count >= POINTS) {
            completeShape();
            return;
          }
        }
      }
      if (tr.count > 4 && nearestDist <= 22 && nearest >= 0) {
        const rel = ((nearest - tr.next) * tr.dir + POINTS * 2) % POINTS;
        if (isDown && rel > 6 && rel < POINTS - 6 && performance.now() - tr.hintAt > 600) {
          tr.hintAt = performance.now();
          setPhrase("白い輪のところから続けてね");
        }
        if (tr.lastNearest >= 0 && tr.dir !== 0) {
          let step = ((nearest - tr.lastNearest) * tr.dir + POINTS * 2) % POINTS;
          if (step > POINTS / 2) step -= POINTS;
          if (step < 0 && step >= -8) tr.reverseStreak += -step;
          else if (step !== 0) tr.reverseStreak = 0;
          if (tr.reverseStreak >= 4 && performance.now() - tr.hintAt > 1800) {
            tr.hintAt = performance.now();
            tr.reverseStreak = 0;
            setPhrase("逆向きだよ！ 矢印の向きに進んでね");
          }
        }
        tr.lastNearest = nearest;
      }
    },
    [breakShape, completeShape, setWarningBoth, tone],
  );
  const feedRef = useRef(feed);
  feedRef.current = feed;

  const pauseGame = useCallback(() => {
    // 針交換の2択中はすでに時間が止まっているので二重に止めない
    if (phaseRef.current !== "play" || pausedRef.current || choiceRef.current) return;
    pausedRef.current = true;
    pauseStartedRef.current = performance.now();
    activePointerRef.current = null;
    setNeedleBoth(null);
    setPaused(true);
  }, [setNeedleBoth]);

  const resumeGame = useCallback(() => {
    if (!pausedRef.current) return;
    const shift = performance.now() - pauseStartedRef.current;
    endAtRef.current += shift;
    if (feverEndRef.current > 0) feverEndRef.current += shift;
    traceRef.current.startedAt += shift;
    pausedRef.current = false;
    guardUntilRef.current = performance.now() + 300;
    setPaused(false);
  }, []);

  useEffect(() => {
    const onVis = () => {
      if (document.hidden) pauseGame();
    };
    const onBlur = () => pauseGame();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" && e.key.toLowerCase() !== "p") return;
      if (phaseRef.current !== "play") return;
      if (pausedRef.current) resumeGame();
      else pauseGame();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", onBlur);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onKey);
    };
  }, [pauseGame, resumeGame]);

  const finish = useCallback(() => {
    if (savedRef.current) return;
    savedRef.current = true;
    const finalScore = scoreRef.current;
    const shapes = doneRef.current;
    setSaveFailed(false);
    setCopied(false);
    setNeedleBoth(null);
    setWarningBoth(false);
    activePointerRef.current = null;
    pausedRef.current = false;
    setPaused(false);
    guardUntilRef.current = performance.now() + 300;
    setPhase("result");
    setResult({ score: finalScore, shapes, isBest: false, best: bestQuery.data?.best ?? 0 });
    tone(523, 0.16);
    tone(659, 0.16, 0.14);
    tone(784, 0.16, 0.28);
    tone(1046, 0.4, 0.42);
    const payload = { score: finalScore, shapes, rank: rankOf(finalScore) };
    pendingSaveRef.current = payload;
    const token = ++saveTokenRef.current;
    save.mutate(payload, {
      onSuccess: (r) => {
        if (saveTokenRef.current !== token) return;
        pendingSaveRef.current = null;
        setSaveFailed(false);
        setResult({ score: finalScore, shapes, isBest: r.isBest, best: r.best });
      },
    });
  }, [bestQuery.data?.best, save, setNeedleBoth, setWarningBoth, tone]);

  const retrySave = () => {
    const payload = pendingSaveRef.current;
    if (!payload || save.isPending) return;
    const token = saveTokenRef.current;
    save.mutate(payload, {
      onSuccess: (r) => {
        if (saveTokenRef.current !== token) return;
        pendingSaveRef.current = null;
        setSaveFailed(false);
        setResult((cur) => (cur ? { ...cur, isBest: r.isBest, best: r.best } : cur));
      },
    });
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;
  const spawnNextRef = useRef(spawnNext);
  spawnNextRef.current = spawnNext;

  useEffect(() => {
    if (phase !== "play") return;
    const id = window.setInterval(() => {
      if (pausedRef.current || choiceRef.current) return;
      const remain = (endAtRef.current - performance.now()) / 1000;
      setTimeLeft(Math.max(0, Math.ceil(remain)));
      setTimeFrac(Math.max(0, Math.min(1, remain / GAME_SEC)));
      const fRemain = (feverEndRef.current - performance.now()) / 1000;
      if (fRemain > 0) {
        setFeverLeft(fRemain);
      } else if (feverEndRef.current > 0) {
        feverEndRef.current = 0;
        gaugeRef.current = 0;
        setGauge(0);
        setFeverLeft(0);
      }
      // 時間波の決着：ラスト10秒で大きな型に切り替える（ほぼ完成なら待つ）
      if (
        remain <= FINALE_AT && remain > 0 && !finaleRef.current &&
        !lockRef.current && traceRef.current.count < POINTS * 0.7
      ) {
        spawnNextRef.current();
      }
      if (remain <= 0) finishRef.current();
    }, 100);
    return () => window.clearInterval(id);
  }, [phase]);

  useEffect(() => {
    if (phase !== "result" || !result) return;
    const start = performance.now();
    const id = window.setInterval(() => {
      const f = Math.min(1, (performance.now() - start) / 800);
      setDisplayScore(Math.round(result.score * f));
      if (f >= 1) window.clearInterval(id);
    }, 30);
    return () => window.clearInterval(id);
  }, [phase, result]);

  // 自己テスト：全ての型がなぞれる形になっているか＋自動トレース用フック
  useEffect(() => {
    const ok = SHAPES.every((s) => resample(s.outline(), POINTS).length === POINTS);
    console.info(`[かたぬき self-test] shapes=${SHAPES.length} ok=${ok}`);
    const w = window as unknown as Record<string, unknown>;
    w.__katanuki = {
      trace: () => checkpointsRef.current.forEach((p) => feedRef.current(p)),
      points: () => checkpointsRef.current,
      feed: (x: number, y: number, down = false) => feedRef.current({ x, y }, down),
      state: () => ({
        phase: phaseRef.current,
        score: scoreRef.current,
        done: doneRef.current,
        broken: brokenRef.current,
        cracks: traceRef.current.cracks,
        kind: currentRef.current.kind,
        label: currentRef.current.label,
        risk: riskRef.current,
        warning: warningRef.current,
        choice: choiceRef.current,
        paused: pausedRef.current,
        remain: Math.max(0, (endAtRef.current - performance.now()) / 1000),
      }),
    };
  }, []);

  const start = () => {
    if (performance.now() < guardUntilRef.current) return;
    pausedRef.current = false;
    setPaused(false);
    guardUntilRef.current = performance.now() + 350;
    scoreRef.current = 0;
    doneRef.current = 0;
    comboRef.current = 0;
    gaugeRef.current = 0;
    feverEndRef.current = 0;
    savedRef.current = false;
    spawnRef.current = 0;
    phaseCountRef.current = { easy: 0, breather: 0, detail: 0 };
    goldCountRef.current = 0;
    finaleRef.current = false;
    exchangeRef.current = 0;
    brokenRef.current = 0;
    completedRef.current = [];
    choiceRef.current = null;
    setChoice(null);
    setCompleted([]);
    setBrokenCount(0);
    setCopied(false);
    setScore(0);
    setCombo(0);
    setDoneCount(0);
    setGauge(0);
    setFeverLeft(0);
    setPopup(null);
    setResult(null);
    setSaveFailed(false);
    setNeedleBoth(null);
    activePointerRef.current = null;
    setPhrase("赤い点からなぞってね！");
    const { cur } = pickShape(GAME_SEC);
    setCurrent(cur);
    resetTrace();
    endAtRef.current = performance.now() + GAME_SEC * 1000;
    setTimeLeft(GAME_SEC);
    setTimeFrac(1);
    setPhase("play");
    tone(523, 0.12);
    tone(784, 0.2, 0.1);
  };

  const quit = () => {
    if (activePointerRef.current !== null && phaseRef.current === "play" && !pausedRef.current)
      return;
    setNeedleBoth(null);
    setWarningBoth(false);
    activePointerRef.current = null;
    feverEndRef.current = 0;
    setFeverLeft(0);
    pausedRef.current = false;
    setPaused(false);
    choiceRef.current = null;
    setChoice(null);
    guardUntilRef.current = performance.now() + 350;
    setPhase("title");
  };

  const copyChallenge = async () => {
    if (!result) return;
    const text = `かたぬきで${result.score.toLocaleString()}点（${rankOf(result.score)}ランク・${result.shapes}個ぬけた）！「あと1ミリで割れる」…超えられる？`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        setCopied(true);
      } catch {
        setCopied(false);
      }
      ta.remove();
    }
  };

  const toLocal = (clientX: number, clientY: number, rect: DOMRect): Pt => {
    const scale = Math.min(rect.width, rect.height) / 320;
    const ox = (rect.width - 320 * scale) / 2;
    const oy = (rect.height - 320 * scale) / 2;
    return {
      x: (clientX - rect.left - ox) / scale,
      y: (clientY - rect.top - oy) / scale,
    };
  };

  const onKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    const step = e.shiftKey ? 14 : 7;
    const cur = needleRef.current ?? checkpoints[targetIdx ?? 0] ?? { x: C, y: C };
    let next: Pt | null = null;
    if (e.key === "ArrowLeft") next = { x: cur.x - step, y: cur.y };
    else if (e.key === "ArrowRight") next = { x: cur.x + step, y: cur.y };
    else if (e.key === "ArrowUp") next = { x: cur.x, y: cur.y - step };
    else if (e.key === "ArrowDown") next = { x: cur.x, y: cur.y + step };
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setNeedleBoth(cur);
      feed(cur, true);
      return;
    } else return;
    e.preventDefault();
    next = {
      x: Math.max(0, Math.min(320, next.x)),
      y: Math.max(0, Math.min(320, next.y)),
    };
    setNeedleBoth(next);
    feed(next);
  };

  const isButtonTarget = (e: React.PointerEvent) =>
    e.target instanceof Element && e.target.closest("button") !== null;
  const stagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (phaseRef.current !== "play" || pausedRef.current || choiceRef.current) return;
    if (isButtonTarget(e)) return;
    if (activePointerRef.current !== null) return;
    if (performance.now() < guardUntilRef.current) return;
    const rect = discWrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    activePointerRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* キャプチャできなくてもなぞれる */
    }
    const pt = toLocal(e.clientX, e.clientY, rect);
    setNeedleBoth(pt, e.pointerType === "touch");
    feed(pt, true);
  };
  const stagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (phaseRef.current !== "play" || pausedRef.current || choiceRef.current) return;
    if (e.buttons === 0) return;
    if (activePointerRef.current === null || e.pointerId !== activePointerRef.current) return;
    const rect = discWrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    const coalesced = e.nativeEvent.getCoalescedEvents?.() ?? [];
    const events = coalesced.length > 0 ? coalesced : [e.nativeEvent];
    let last: Pt | null = null;
    for (const ev of events) {
      last = toLocal(ev.clientX, ev.clientY, rect);
      feed(last);
    }
    if (last) setNeedleBoth(last, e.pointerType === "touch");
  };
  const stagePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== activePointerRef.current) return;
    activePointerRef.current = null;
    setNeedleBoth(null);
    setWarningBoth(false);
  };

  const tracedPts = visited
    .map((i) => checkpoints[i])
    .filter((p): p is Pt => Boolean(p))
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const progress = Math.round((visited.length / POINTS) * 100);
  const gaugePct = fever ? (feverLeft / FEVER_SEC) * 100 : gauge;
  const best = bestQuery.data?.best ?? 0;
  const isGold = current.kind === "gold";
  const isFinale = current.kind === "finale";

  const disc = (interactive: boolean) => (
    <svg
      viewBox="0 0 320 320"
      role={interactive ? "application" : "img"}
      aria-label={
        interactive
          ? `${current.label}の線をなぞる飴。指やマウス、矢印キーでなぞれます`
          : "かたぬきの飴"
      }
      tabIndex={interactive ? 0 : undefined}
      className={`block h-full w-full outline-none focus-visible:outline-4 focus-visible:outline-[var(--bird)] focus-visible:[outline-offset:-6px] ${shaking ? "anim-shake" : warning && interactive ? "anim-tremble" : ""}`}
      style={{ touchAction: "none", userSelect: "none", WebkitUserSelect: "none" }}
      onKeyDown={interactive ? onKeyDown : undefined}
      onFocus={
        interactive
          ? () => {
              if (!needleRef.current) {
                setNeedleBoth(checkpoints[targetIdx ?? 0] ?? { x: C, y: C });
              }
            }
          : undefined
      }
    >
      <circle
        cx="160" cy="160" r="150"
        fill={PAPER2}
        stroke={warning && interactive ? RED : isGold ? YELLOW : INK}
        strokeWidth={isGold || isFinale ? 7 : 4}
      />
      <circle cx="160" cy="160" r="138" fill="none" stroke={INK} strokeOpacity="0.12" strokeWidth="2" />
      {Array.from({ length: 12 }, (_, i) => {
        const p = polar(138, i * 30);
        return <circle key={i} cx={p.x} cy={p.y} r="4" fill={INK} opacity="0.18" />;
      })}
      {isGold &&
        [40, 110, 200, 290].map((deg, i) => {
          const p = polar(124, deg);
          return (
            <path
              key={deg}
              className="star-dot"
              style={{ animationDelay: `${i * 0.4}s` }}
              d={`M${p.x},${p.y - 9} L${p.x + 3},${p.y - 3} L${p.x + 9},${p.y} L${p.x + 3},${p.y + 3} L${p.x},${p.y + 9} L${p.x - 3},${p.y + 3} L${p.x - 9},${p.y} L${p.x - 3},${p.y - 3} Z`}
              fill={YELLOW}
            />
          );
        })}
      <path
        d={pathOf(checkpoints)}
        fill={isGold ? YELLOW : BIRD}
        fillOpacity={shapeState === "pop" ? 0.85 : isGold ? 0.45 : 0.16}
        stroke={warning && interactive ? RED : INK}
        strokeWidth={warning && interactive ? 5 : 4}
        strokeDasharray={shapeState === "trace" ? "11 8" : undefined}
        strokeLinejoin="round"
        className={shapeState === "pop" && interactive ? "anim-pop-out" : undefined}
      />
      {visited.length > 1 && (
        <polyline
          points={tracedPts}
          fill="none"
          stroke={BIRD}
          strokeWidth="8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {interactive && visited.length === 0 && shapeState === "trace" && checkpoints[0] && (
        <circle cx={checkpoints[0].x} cy={checkpoints[0].y} r="13" fill={RED} stroke={PAPER2} strokeWidth="4">
          <animate attributeName="r" values="11;16;11" dur="0.9s" repeatCount="indefinite" />
        </circle>
      )}
      {interactive &&
        visited.length > 0 &&
        shapeState === "trace" &&
        targetIdx !== null &&
        checkpoints[targetIdx] &&
        (() => {
          const tp = checkpoints[targetIdx]!;
          const aheadPt = checkpoints[(targetIdx + traceDir * 3 + POINTS) % POINTS];
          const angle =
            traceDir !== 0 && aheadPt
              ? (Math.atan2(aheadPt.y - tp.y, aheadPt.x - tp.x) * 180) / Math.PI
              : null;
          return (
            <g pointerEvents="none">
              <circle cx={tp.x} cy={tp.y} r="11" fill="none" stroke={PAPER2} strokeWidth="5" />
              <circle cx={tp.x} cy={tp.y} r="11" fill="none" stroke={INK} strokeWidth="2" />
              <circle cx={tp.x} cy={tp.y} r="4.5" fill={RED} />
              {angle !== null && (
                <polygon
                  points="26,0 12,-9 12,9"
                  fill={RED}
                  stroke={PAPER2}
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                  transform={`translate(${tp.x},${tp.y}) rotate(${angle})`}
                />
              )}
            </g>
          );
        })()}
      {CRACKS.slice(0, interactive ? (shapeState === "broken" ? 3 : cracks) : 0).map((d, i) => (
        <path key={i} d={d} fill="none" stroke={INK} strokeWidth="3.5" strokeLinecap="round" />
      ))}
      {interactive && needle && (
        <g pointerEvents="none">
          {needleTouch && (
            <line
              x1={needle.x} y1={needle.y} x2={needle.x} y2={needle.y - 38}
              stroke={INK} strokeWidth="3" strokeDasharray="2 5" strokeLinecap="round"
            />
          )}
          <circle
            cx={needle.x}
            cy={needleTouch ? needle.y - 38 : needle.y}
            r="12" fill={PAPER2} stroke={INK} strokeWidth="3.5"
          />
          <circle cx={needle.x} cy={needleTouch ? needle.y - 38 : needle.y} r="4" fill={RED} />
          {needleTouch && <circle cx={needle.x} cy={needle.y} r="3.5" fill={RED} />}
        </g>
      )}
    </svg>
  );

  const bigButton =
    "min-h-16 w-full touch-manipulation rounded-xl border-[3px] px-6 text-[22px] font-bold select-none active:translate-y-1";
  const btnShadow = { borderColor: INK, boxShadow: `0 4px 0 ${INK}` } as const;

  // 図鑑：完成した型を種類ごとに数える
  const zukan = useMemo(() => {
    const map = new Map<string, { name: string; kind: Kind; count: number }>();
    for (const d of completed) {
      const key = `${d.kind}:${d.name}`;
      const cur = map.get(key);
      if (cur) cur.count += 1;
      else map.set(key, { name: d.name, kind: d.kind, count: 1 });
    }
    return [...map.values()];
  }, [completed]);

  return (
    <OneScreen
      maxWidth="430px"
      className="game-root relative overflow-hidden px-4 select-none"
      style={{
        background: PAPER,
        color: INK,
        touchAction: phase === "play" ? "none" : "manipulation",
        overscrollBehavior: "none",
      }}
      onPointerDown={stagePointerDown}
      onPointerMove={stagePointerMove}
      onPointerUp={stagePointerEnd}
      onPointerCancel={stagePointerEnd}
      onLostPointerCapture={stagePointerEnd}
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
    >
      <PaperDots />

      {phase === "title" && (
        <>
          <div className="relative z-10 pt-6 text-center">
            <h1 className="text-[32px] leading-tight font-bold tracking-wide">かたぬき</h1>
            <p className="mt-1 text-[22px] font-bold" style={{ color: RED }}>
              あと1ミリで割れる
            </p>
            <p className="mx-auto mt-2 max-w-[340px] text-[14px] font-bold" style={{ color: DIM }}>
              線の内側ぎりぎりをなぞるほど点が増える。60秒、割れる前に止まれるか。
            </p>
          </div>
          <OneScreen.Fill className="relative z-10 flex flex-col items-center justify-center">
            <div className="relative w-[min(72vw,30dvh,280px)]">
              {(() => {
                const starPts = resample(SHAPES[4]!.outline(), POINTS);
                const d = pathOf(starPts);
                return (
                  <svg viewBox="0 0 320 320" className="block w-full" role="img" aria-label="ほしの型の飴">
                    <circle cx="160" cy="160" r="150" fill={PAPER2} stroke={INK} strokeWidth="4" />
                    <circle cx="160" cy="160" r="138" fill="none" stroke={INK} strokeOpacity="0.12" strokeWidth="2" />
                    <path d={d} fill={BIRD} fillOpacity="0.16" stroke={INK} strokeWidth="4" strokeDasharray="11 8" strokeLinejoin="round" />
                    <circle r="12" fill={BIRD} stroke={PAPER2} strokeWidth="4">
                      <animateMotion dur="3.4s" repeatCount="indefinite" path={d} />
                    </circle>
                  </svg>
                );
              })()}
              <div className="pointer-events-none absolute -right-8 -bottom-4" aria-hidden="true">
                <Bird size={88} />
              </div>
            </div>
            <div className="mt-6 flex w-full max-w-[360px] items-stretch justify-between gap-2 text-center">
              {[
                { n: "1", label: "線をなぞる", icon: (
                  <svg viewBox="0 0 48 48" className="mx-auto h-10 w-10" aria-hidden="true">
                    <circle cx="24" cy="24" r="17" fill="none" stroke={INK} strokeWidth="3" strokeDasharray="6 5" />
                    <circle cx="24" cy="7" r="6" fill={RED} stroke={PAPER2} strokeWidth="2.5" />
                  </svg>
                ) },
                { n: "2", label: "攻めると\n点が増える", icon: (
                  <svg viewBox="0 0 48 48" className="mx-auto h-10 w-10" aria-hidden="true">
                    <path d="M6,38 Q24,6 42,38" fill="none" stroke={INK} strokeWidth="3" strokeDasharray="6 5" />
                    <path d="M10,40 Q24,16 38,40" fill="none" stroke={BIRD} strokeWidth="5" strokeLinecap="round" />
                    <text x="24" y="46" textAnchor="middle" fontSize="13" fontWeight="bold" fill={INK}>×2</text>
                  </svg>
                ) },
                { n: "3", label: "ひび3回で\nわれる", icon: (
                  <svg viewBox="0 0 48 48" className="mx-auto h-10 w-10" aria-hidden="true">
                    <circle cx="24" cy="24" r="17" fill={PAPER2} stroke={INK} strokeWidth="3" />
                    <path d="M24,8 L19,20 L28,27 L21,40" fill="none" stroke={RED} strokeWidth="3.5" strokeLinecap="round" />
                  </svg>
                ) },
              ].map((s) => (
                <div key={s.n} className="flex-1 rounded-xl border-[3px] px-1 py-2" style={{ borderColor: INK, background: PAPER2 }}>
                  {s.icon}
                  <div className="mt-1 text-[14px] leading-tight font-bold whitespace-pre-line">{s.label}</div>
                </div>
              ))}
            </div>
            {best > 0 && (
              <p className="mt-4 text-[17px] font-bold">
                ベスト <span style={{ color: BIRD }}>{best.toLocaleString()}</span>
              </p>
            )}
            <p className="mt-2 text-[12px] font-bold" style={{ color: DIM }}>
              指・マウス・矢印キーでなぞれるよ
            </p>
          </OneScreen.Fill>
          <div className="relative z-10 pb-6">
            <button type="button" onClick={start} className={bigButton} style={{ ...btnShadow, background: BIRD, color: PAPER2 }}>
              はじめる
            </button>
          </div>
        </>
      )}

      {phase === "play" && (
        <>
          {/* HUD：秒・点・ひび残数が主役 */}
          <div className="relative z-10 flex items-end justify-between pt-4">
            <div>
              <div className="text-[12px] font-bold" style={{ color: DIM }}>のこり</div>
              <div className="text-[32px] leading-none font-bold" style={{ color: timeLeft <= FINALE_AT ? RED : INK }}>
                {timeLeft}
                <span className="text-[14px]">秒</span>
              </div>
            </div>
            <div className="text-center">
              <div
                className="rounded-xl border-[3px] px-2 py-0.5 text-[14px] font-bold"
                style={{
                  borderColor: INK,
                  background: isGold ? YELLOW : isFinale ? RED : PAPER2,
                  color: isFinale ? PAPER2 : INK,
                }}
              >
                {current.label}{isGold ? " ×3" : ""}
              </div>
              <div className="mt-1 text-[12px] font-bold" style={{ color: DIM }}>{progress}%</div>
            </div>
            <div className="text-right">
              <div className="text-[12px] font-bold" style={{ color: DIM }}>スコア</div>
              <div className="text-[32px] leading-none font-bold">{score.toLocaleString()}</div>
            </div>
          </div>
          <div className="relative z-10 mt-2 h-3 overflow-hidden rounded-xl border-[3px]" style={{ borderColor: INK, background: PAPER2 }}>
            <div
              className="h-full transition-[width] duration-100"
              style={{ width: `${timeFrac * 100}%`, background: timeLeft <= FINALE_AT ? RED : BIRD }}
            />
          </div>
          <div className="relative z-10 mt-2 flex items-center gap-2">
            <span
              className={`rounded-xl border-[3px] px-2 py-0.5 text-[12px] font-bold ${fever ? "anim-fever" : ""}`}
              style={{ borderColor: INK, background: fever ? RED : PAPER2, color: fever ? PAPER2 : DIM }}
            >
              {fever ? "フィーバー ×2" : "フィーバー"}
            </span>
            <div className="h-3 flex-1 overflow-hidden rounded-xl border-[3px]" style={{ borderColor: INK, background: PAPER2 }}>
              <div className="h-full transition-[width] duration-150" style={{ width: `${gaugePct}%`, background: YELLOW }} />
            </div>
            <span
              className="rounded-xl border-[3px] px-2 py-0.5 text-[12px] font-bold"
              style={{
                borderColor: INK,
                background: riskMult > 1.1 ? YELLOW : PAPER2,
                color: riskMult > 1.1 ? INK : DIM,
              }}
              aria-label={`攻め倍率 ${riskMult.toFixed(1)}倍`}
            >
              攻め ×{riskMult.toFixed(1)}
            </span>
            {combo >= 2 && (
              <span className="text-[14px] font-bold" style={{ color: BIRD }}>{combo}れんぞく</span>
            )}
            <button
              type="button"
              aria-label="一時停止"
              onClick={() => {
                if (activePointerRef.current === null) pauseGame();
              }}
              className="min-h-11 shrink-0 touch-manipulation rounded-xl border-[3px] px-3 text-[14px] font-bold select-none active:translate-y-1"
              style={{ borderColor: INK, background: PAPER2, color: INK, boxShadow: `0 3px 0 ${INK}` }}
            >
              とめる
            </button>
          </div>

          <OneScreen.Fill className="relative z-10 flex items-center justify-center py-2 [container-type:size]">
            <div
              ref={discWrapRef}
              className="relative aspect-square w-[min(96vw,58dvh,430px)] max-h-full"
              style={{ width: "min(100cqw,100cqh,430px)" }}
            >
              {disc(true)}
              {warning && shapeState === "trace" && (
                <div
                  className="pointer-events-none absolute inset-x-0 top-[6%] text-center text-[17px] font-bold"
                  style={{ color: RED }}
                  role="status"
                >
                  あぶない！
                </div>
              )}
              {popup && (
                <div
                  key={popup.id}
                  className="anim-float-up pointer-events-none absolute inset-x-0 top-[38%] text-center text-[32px] font-bold"
                  style={{ color: popup.bad ? RED : BIRD, textShadow: `2px 2px 0 ${PAPER2}` }}
                >
                  {popup.text}
                </div>
              )}
            </div>
          </OneScreen.Fill>

          <div className="relative z-10 flex items-center gap-2 pb-5">
            <Bird fast={fever} size={60} mood={shapeState === "broken" ? "fail" : "normal"} />
            <div
              className="relative flex-1 rounded-xl border-[3px] px-3 py-2 text-[14px] font-bold"
              style={{ borderColor: INK, background: PAPER2, color: INK }}
              role="status"
            >
              {phrase}
            </div>
            <div className="text-center">
              <div className="text-[12px] font-bold" style={{ color: DIM }}>
                ひび あと{Math.max(0, 3 - cracks)}
              </div>
              <div className="mt-0.5 flex justify-center gap-1" aria-label={`ひび残り ${Math.max(0, 3 - cracks)}回`}>
                {[0, 1, 2].map((i) => (
                  <span
                    key={i}
                    className="flex h-5 w-5 items-center justify-center rounded-full border-[3px] text-[12px] font-bold"
                    style={{
                      borderColor: INK,
                      background: i < cracks ? RED : BIRD,
                      color: PAPER2,
                    }}
                  >
                    {i < cracks ? "×" : ""}
                  </span>
                ))}
              </div>
              <div className="mt-1 text-[12px] font-bold" style={{ color: DIM }}>ぬけた {doneCount}</div>
            </div>
            <button
              type="button"
              onClick={quit}
              className="min-h-11 shrink-0 touch-manipulation rounded-xl border-[3px] px-3 text-[14px] font-bold active:translate-y-1"
              style={{ borderColor: INK, background: PAPER2, color: INK, boxShadow: `0 3px 0 ${INK}` }}
            >
              やめる
            </button>
          </div>
        </>
      )}

      {phase === "result" && result && (
        <>
          <div className="relative z-10 pt-5 text-center">
            <p className="text-[22px] font-bold">おしまい！</p>
          </div>
          <OneScreen.Fill scroll className="relative z-10 flex flex-col items-center justify-start py-2">
            <div className="relative w-[min(52vw,26dvh,200px)] shrink-0">
              <svg viewBox="0 0 320 320" className="block w-full" role="img" aria-label={`ランク ${rankOf(result.score)}`}>
                <circle cx="160" cy="160" r="150" fill={PAPER2} stroke={INK} strokeWidth="4" />
                <circle cx="160" cy="160" r="138" fill="none" stroke={INK} strokeOpacity="0.12" strokeWidth="2" />
                <text x="160" y="205" textAnchor="middle" fontSize="140" fontWeight="bold" fill={rankOf(result.score) === "S" ? BIRD : INK}>
                  {rankOf(result.score)}
                </text>
                <text x="160" y="252" textAnchor="middle" fontSize="28" fontWeight="bold" fill={DIM}>
                  ランク
                </text>
              </svg>
              <div className="pointer-events-none absolute -right-10 -bottom-2" aria-hidden="true">
                <Bird
                  size={80}
                  fast={rankOf(result.score) === "S"}
                  mood={rankOf(result.score) === "S" || rankOf(result.score) === "A" ? "happy" : "fail"}
                />
              </div>
            </div>
            <div className="anim-rank mt-3 text-center">
              <div className="text-[32px] leading-none font-bold">{displayScore.toLocaleString()}</div>
              {result.isBest && (
                <div
                  className="mx-auto mt-2 w-fit rounded-xl border-[3px] px-3 py-1 text-[14px] font-bold"
                  style={{ borderColor: INK, background: RED, color: PAPER2 }}
                >
                  ベスト更新！
                </div>
              )}
              <p className="mt-2 text-[17px] font-bold" style={{ color: BIRD }}>
                {(() => {
                  const n = nextRank(result.score);
                  return n ? `あと${n.need.toLocaleString()}点で ${n.rank}ランク` : "最高ランク！ 達人だね";
                })()}
              </p>
            </div>
            <div className="mt-3 flex gap-2 text-center">
              {[
                ["ぬけた数", `${result.shapes}個`],
                ["われた数", `${brokenCount}個`],
                ["ベスト", Math.max(result.best, result.score).toLocaleString()],
              ].map(([label, value]) => (
                <div key={label} className="rounded-xl border-[3px] px-4 py-1.5" style={{ borderColor: INK, background: PAPER2 }}>
                  <div className="text-[12px] font-bold" style={{ color: DIM }}>{label}</div>
                  <div className="text-[17px] font-bold">{value}</div>
                </div>
              ))}
            </div>

            <div className="mt-4 w-full max-w-[360px]">
              <p className="text-center text-[14px] font-bold">ぬけた型の図鑑</p>
              {zukan.length === 0 ? (
                <p className="mt-1 text-center text-[14px] font-bold" style={{ color: DIM }}>
                  まだ1個もぬけてない…次こそ！
                </p>
              ) : (
                <div className="mt-2 flex flex-wrap justify-center gap-2">
                  {zukan.map((z) => {
                    const def = SHAPES.find((s) => s.name === z.name) ?? SHAPES[0]!;
                    const d = pathOf(resample(def.outline(), POINTS));
                    return (
                      <div
                        key={`${z.kind}:${z.name}`}
                        className="w-[68px] rounded-xl border-[3px] px-1 py-1 text-center"
                        style={{ borderColor: INK, background: z.kind === "gold" ? "#fdf3d7" : PAPER2 }}
                      >
                        <svg viewBox="0 0 320 320" className="mx-auto block w-11" role="img" aria-label={`${z.kind === "gold" ? "金の" : z.kind === "finale" ? "大きな" : ""}${z.name}`}>
                          <path d={d} fill={z.kind === "gold" ? YELLOW : BIRD} fillOpacity="0.55" stroke={INK} strokeWidth="10" strokeLinejoin="round" />
                        </svg>
                        <div className="text-[12px] leading-tight font-bold">
                          {z.kind === "gold" ? "金の" : z.kind === "finale" ? "大きな" : ""}{z.name}
                          {z.count > 1 ? ` ×${z.count}` : ""}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => void copyChallenge()}
              className="mt-4 min-h-12 touch-manipulation rounded-xl border-[3px] px-5 text-[17px] font-bold select-none active:translate-y-1"
              style={{ ...btnShadow, background: PAPER2, color: INK }}
            >
              {copied ? "コピーした！" : "挑戦状をコピー"}
            </button>
            {saveFailed && (
              <div className="mt-3 flex items-center gap-3">
                <p className="text-[14px] font-bold" style={{ color: RED }}>
                  記録を保存できなかったよ
                </p>
                <button
                  type="button"
                  onClick={retrySave}
                  disabled={save.isPending}
                  className="min-h-11 touch-manipulation rounded-xl border-[3px] px-4 text-[14px] font-bold select-none active:translate-y-1 disabled:opacity-60"
                  style={{ borderColor: INK, background: PAPER2, color: INK, boxShadow: `0 3px 0 ${INK}` }}
                >
                  {save.isPending ? "保存中…" : "もう一度保存"}
                </button>
              </div>
            )}
            <p className="mt-4 pb-1 text-center text-[12px] font-bold" style={{ color: DIM }}>
              隣の店：ヨーヨーつり ／ ふうせんわり（あおまる商店街）
            </p>
          </OneScreen.Fill>
          <div className="relative z-10 flex gap-3 pb-6">
            <button
              type="button"
              onClick={() => {
                if (performance.now() < guardUntilRef.current) return;
                guardUntilRef.current = performance.now() + 350;
                setPhase("title");
              }}
              className="min-h-16 flex-1 touch-manipulation rounded-xl border-[3px] px-2 text-[17px] font-bold whitespace-nowrap active:translate-y-1"
              style={{ ...btnShadow, background: PAPER2, color: INK }}
            >
              タイトルへ
            </button>
            <button
              type="button"
              onClick={start}
              className="min-h-16 flex-[2] touch-manipulation rounded-xl border-[3px] px-4 text-[22px] font-bold whitespace-nowrap active:translate-y-1"
              style={{ ...btnShadow, background: BIRD, color: PAPER2 }}
            >
              もういちど
            </button>
          </div>
        </>
      )}

      {phase === "play" && choice && (
        <div
          className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 px-6"
          style={{ background: "rgba(38,48,74,0.72)" }}
          role="dialog"
          aria-label="われた。針を替えるか次の型へ"
        >
          <div
            className="flex w-full max-w-[360px] flex-col items-center gap-3 rounded-xl border-[3px] px-5 py-5"
            style={{ borderColor: INK, background: PAPER }}
          >
            <Bird size={72} mood="fail" />
            <p className="text-[22px] font-bold">われた…</p>
            <p className="text-[14px] font-bold" style={{ color: DIM }}>
              いま {score.toLocaleString()}点 ・ 時間は止まってるよ
            </p>
            <button
              type="button"
              disabled={score < choice.cost}
              onClick={() => resolveChoice(true)}
              className="min-h-20 w-full touch-manipulation rounded-xl border-[3px] px-4 text-[22px] font-bold select-none active:translate-y-1 disabled:opacity-45"
              style={{ ...btnShadow, background: BIRD, color: PAPER2 }}
            >
              針を替えて続ける
              <span className="block text-[14px]">
                {score < choice.cost ? `−${choice.cost}点（点がたりない）` : `−${choice.cost}点・ひびが消える`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => resolveChoice(false)}
              className="min-h-20 w-full touch-manipulation rounded-xl border-[3px] px-4 text-[22px] font-bold select-none active:translate-y-1"
              style={{ ...btnShadow, background: PAPER2, color: INK }}
            >
              次の型へ
              <span className="block text-[14px]" style={{ color: DIM }}>点はそのまま</span>
            </button>
          </div>
        </div>
      )}

      {phase === "play" && paused && (
        <div
          className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-5 px-8"
          style={{ background: "rgba(246,239,224,0.92)" }}
          role="dialog"
          aria-label="一時停止中"
        >
          <p className="text-[32px] font-bold">一時停止中</p>
          <button
            type="button"
            onClick={resumeGame}
            className={bigButton}
            style={{ ...btnShadow, background: BIRD, color: PAPER2 }}
          >
            つづける
          </button>
          <button
            type="button"
            onClick={quit}
            className={bigButton}
            style={{ ...btnShadow, background: PAPER2, color: INK }}
          >
            タイトルへ
          </button>
        </div>
      )}
    </OneScreen>
  );
}
