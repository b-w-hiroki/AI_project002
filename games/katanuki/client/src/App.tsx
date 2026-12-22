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

/* あおまる基準v2（ゲーム色#3f9fd8）透過PNG base64埋め込み。外部リクエストなし */
const AOMARU_SIDE = "data:image/png;base64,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";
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
      <image href={AOMARU_SIDE} x="7" y="3" width="76" height="82" />
      {mood === "fail" && (
        <>
          {/* 粉まみれ（効果のみ残す） */}
          <circle cx="34" cy="30" r="7" fill={PAPER2} opacity="0.95" />
          <circle cx="58" cy="22" r="5" fill={PAPER2} opacity="0.95" />
          <circle cx="24" cy="54" r="6" fill={PAPER2} opacity="0.9" />
          <circle cx="66" cy="62" r="5" fill={PAPER2} opacity="0.9" />
          <circle cx="44" cy="74" r="4" fill={PAPER2} opacity="0.9" />
        </>
      )}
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
