import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

/* かけざんダッシュ: 桁を選べ。難しいほど点が高い。
   60秒、3択タップ一操作で青い鳥が走る。桁は開始時にロック。
   3波: 通常(0-20s) → 加速(20-40s、数が大きく) → ラスト(40-60s、点×2・ミス−4秒)。
   深さは段位: 正解とランクで貯まり、タイトルと結果に残る。
   型紙: 6色 / 角丸18px / 枠3px / 文字5段階(14・18・24・40・72) */

const GAME_MS = 60_000;
const FEVER_MS = 8_000;
const WRONG_PENALTY_MS = 2_000;
const LAST_WAVE_PENALTY_MS = 4_000;

/* 桁ティア: 選ぶのは開始前だけ。倍率がそのままリスクとリターン。 */
type Tier = 1 | 2 | 3;
const TIERS: { tier: Tier; label: string; example: string; mult: number }[] = [
  { tier: 1, label: "1桁", example: "7×8", mult: 1 },
  { tier: 2, label: "2桁", example: "24×6", mult: 3 },
  { tier: 3, label: "3桁", example: "356×7", mult: 6 },
];
function tierMult(tier: Tier): number {
  return TIERS.find((t) => t.tier === tier)?.mult ?? 1;
}

/* 波: 0=通常 1=加速 2=ラスト(点×2) */
function waveOf(elapsedMs: number): 0 | 1 | 2 {
  return elapsedMs < 20_000 ? 0 : elapsedMs < 40_000 ? 1 : 2;
}
const WAVE_LABEL = ["第1波", "第2波 加速！", "ラスト 点×2！"] as const;

/* 段位: 累計ポイントで 10級 → 名人。必要量はだんだん重くなる。 */
const DAN_TABLE: { name: string; min: number }[] = [
  { name: "10級", min: 0 }, { name: "9級", min: 30 }, { name: "8級", min: 70 },
  { name: "7級", min: 120 }, { name: "6級", min: 180 }, { name: "5級", min: 260 },
  { name: "4級", min: 360 }, { name: "3級", min: 480 }, { name: "2級", min: 630 },
  { name: "1級", min: 800 }, { name: "初段", min: 1000 }, { name: "二段", min: 1300 },
  { name: "三段", min: 1700 }, { name: "四段", min: 2200 }, { name: "五段", min: 2800 },
  { name: "六段", min: 3500 }, { name: "七段", min: 4400 }, { name: "八段", min: 5500 },
  { name: "九段", min: 6800 }, { name: "十段", min: 8400 }, { name: "名人", min: 10500 },
];
function danOf(points: number): { name: string; next: { name: string; min: number } | null; ratio: number } {
  let idx = 0;
  DAN_TABLE.forEach((d, i) => { if (points >= d.min) idx = i; });
  const cur = DAN_TABLE[idx] ?? { name: "10級", min: 0 };
  const next = DAN_TABLE[idx + 1] ?? null;
  const ratio = next ? Math.min(1, (points - cur.min) / (next.min - cur.min)) : 1;
  return { name: cur.name, next, ratio };
}
/* サーバーと同じ式（保存失敗時の表示用フォールバック） */
function danGainOf(correct: number, tier: Tier, rank: Rank): number {
  const weight = tier === 1 ? 1 : tier === 2 ? 2 : 4;
  const bonus = { S: 35, A: 20, B: 10, C: 5, D: 0 }[rank];
  return correct * weight + bonus;
}
/* 二度押し対策: 前の回答からこの間隔未満のタップは次の問題への回答にしない */
const ANSWER_MIN_INTERVAL_MS = 400;
/* 画面遷移直後のタップ（結果画面への着地など）を誤爆させない猶予 */
const TRANSITION_GRACE_MS = 450;

/* サンドボックス iframe では localStorage が例外を投げることがある。
   読めなくてもゲーム自体は必ず動くようにする。 */
function storageGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function storageSet(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* 保存できなくても続行 */ }
}

type Rank = "S" | "A" | "B" | "C" | "D";
/* ランク境界は桁ごと。倍率ぶん上がるが、解ける数は減るので少し低めに置く。 */
const RANK_TABLES: Record<Tier, { rank: Rank; min: number }[]> = {
  1: [
    { rank: "S", min: 6000 }, { rank: "A", min: 4500 }, { rank: "B", min: 3200 },
    { rank: "C", min: 1800 }, { rank: "D", min: 0 },
  ],
  2: [
    { rank: "S", min: 10000 }, { rank: "A", min: 7500 }, { rank: "B", min: 5000 },
    { rank: "C", min: 2800 }, { rank: "D", min: 0 },
  ],
  3: [
    { rank: "S", min: 14000 }, { rank: "A", min: 10500 }, { rank: "B", min: 7000 },
    { rank: "C", min: 4000 }, { rank: "D", min: 0 },
  ],
};
function rankOf(score: number, tier: Tier): Rank {
  return RANK_TABLES[tier].find((r) => score >= r.min)?.rank ?? "D";
}

type Question = { a: number; b: number; answer: number; choices: number[] };

function shuffle<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = out[i] as T;
    out[i] = out[j] as T;
    out[j] = tmp;
  }
  return out;
}

function makeChoices(a: number, b: number): number[] {
  const answer = a * b;
  /* はずれは「1グループぶん」「十の位の繰り上がり忘れ」など、ありそうな間違い。
     大きい桁では ±1 のような見分けがつかない差は使わない。 */
  const pool = [
    a * (b + 1), a * (b - 1), (a + 1) * b, (a - 1) * b,
    answer + 10 * b, answer - 10 * b, answer + 100, answer - 100,
    answer + 10, answer - 10,
  ].filter((v, i, all) => v > 0 && v !== answer && all.indexOf(v) === i);
  const wrongs = shuffle(pool).slice(0, 2);
  return shuffle([answer, ...wrongs]);
}

function randInt(lo: number, hi: number): number {
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

function makeQuestion(tier: Tier, elapsedMs: number, prev: Question | null): Question {
  const wave = waveOf(elapsedMs);
  let a = 2, b = 2;
  for (let tries = 0; tries < 12; tries++) {
    if (tier === 1) {
      const [lo, hi] = wave === 0 ? [2, 6] : wave === 1 ? [3, 8] : [4, 9];
      a = randInt(lo, hi); b = randInt(lo, hi);
    } else if (tier === 2) {
      const [alo, ahi, blo, bhi] =
        wave === 0 ? [11, 19, 3, 6] : wave === 1 ? [12, 39, 3, 8] : [21, 49, 6, 9];
      a = randInt(alo, ahi); b = randInt(blo, bhi);
    } else {
      const [alo, ahi, blo, bhi] =
        wave === 0 ? [101, 299, 3, 6] : wave === 1 ? [201, 599, 4, 8] : [301, 899, 6, 9];
      a = randInt(alo, ahi); b = randInt(blo, bhi);
    }
    if (!prev || a !== prev.a || b !== prev.b) break;
  }
  return { a, b, answer: a * b, choices: makeChoices(a, b) };
}

function pointsFor(dtMs: number, fever: boolean, tier: Tier, wave: 0 | 1 | 2): number {
  const speedBonus = Math.max(0, Math.round(90 - (dtMs / 1000) * 30));
  return (100 + speedBonus) * tierMult(tier) * (fever ? 2 : 1) * (wave === 2 ? 2 : 1);
}
function distanceFor(dtMs: number, fever: boolean): number {
  const base = dtMs < 900 ? 14 : dtMs < 1600 ? 11 : dtMs < 2600 ? 8 : 6;
  return base + (fever ? 4 : 0);
}

/* ---- 自己テスト: 全81通りで3択が壊れていないか等をその場で検証 ---- */
function runSelfTest(): { label: string; ok: boolean }[] {
  const results: { label: string; ok: boolean }[] = [];
  let choicesOk = true;
  for (let a = 1; a <= 9; a++) {
    for (let b = 1; b <= 9; b++) {
      for (let t = 0; t < 20; t++) {
        const c = makeChoices(a, b);
        if (c.length !== 3 || new Set(c).size !== 3 || !c.includes(a * b) || c.some((v) => v <= 0)) {
          choicesOk = false;
        }
      }
    }
  }
  results.push({ label: "九九81通り×20回、3択に正解が1つだけ入る", ok: choicesOk });
  let tierChoicesOk = true;
  for (const tier of [2, 3] as Tier[]) {
    for (let t = 0; t < 500; t++) {
      const q = makeQuestion(tier, t * 120, null);
      const digits = String(q.a).length;
      if (digits !== tier || q.choices.length !== 3 || new Set(q.choices).size !== 3 ||
          !q.choices.includes(q.answer) || q.choices.some((v) => v <= 0)) tierChoicesOk = false;
    }
  }
  results.push({ label: "2桁・3桁でも桁数と3択が壊れない", ok: tierChoicesOk });
  results.push({
    label: "ランク境界は桁ごと（1桁S6000 / 2桁S10000 / 3桁S14000）",
    ok:
      rankOf(6000, 1) === "S" && rankOf(5999, 1) === "A" && rankOf(0, 1) === "D" &&
      rankOf(10000, 2) === "S" && rankOf(9999, 2) === "A" &&
      rankOf(14000, 3) === "S" && rankOf(3999, 3) === "D",
  });
  results.push({
    label: "難しい桁ほど高得点（×1/×3/×6）、ラスト波でさらに2倍",
    ok:
      pointsFor(500, false, 2, 0) === pointsFor(500, false, 1, 0) * 3 &&
      pointsFor(500, false, 3, 0) === pointsFor(500, false, 1, 0) * 6 &&
      pointsFor(500, false, 1, 2) === pointsFor(500, false, 1, 0) * 2 &&
      pointsFor(500, true, 1, 0) === pointsFor(500, false, 1, 0) * 2 &&
      pointsFor(500, false, 1, 0) > pointsFor(3000, false, 1, 0),
  });
  results.push({
    label: "3波の境目 20秒・40秒",
    ok: waveOf(0) === 0 && waveOf(19_999) === 0 && waveOf(20_000) === 1 &&
      waveOf(39_999) === 1 && waveOf(40_000) === 2 && waveOf(59_999) === 2,
  });
  results.push({
    label: "段位 10級→1級→初段→名人、難しい桁ほど早く貯まる",
    ok:
      danOf(0).name === "10級" && danOf(800).name === "1級" && danOf(1000).name === "初段" &&
      danOf(10500).name === "名人" && danOf(10500).next === null &&
      danGainOf(10, 3, "B") > danGainOf(10, 1, "B"),
  });
  results.push({
    label: "はやいほど鳥が遠くへ走る",
    ok: distanceFor(500, false) > distanceFor(4000, false),
  });
  return results;
}

/* ---- 青い鳥 (太い輪郭・フラット) ---- */
function Bird({ size, running, fever }: { size: number; running: boolean; fever: boolean }) {
  return (
    <svg width={size} height={size * 0.82} viewBox="0 0 200 164" role="img" aria-label="青い鳥">
      {/* 脚 */}
      <g stroke="var(--ink)" strokeWidth="7" strokeLinecap="round">
        <line className={running ? "leg-a" : undefined} x1="92" y1="128" x2="82" y2="156" />
        <line className={running ? "leg-b" : undefined} x1="116" y1="128" x2="126" y2="156" />
      </g>
      {/* しっぽ */}
      <path d="M42 92 L8 66 L20 102 L4 104 L34 124 Z" fill="var(--blue)" stroke="var(--ink)" strokeWidth="5" strokeLinejoin="round" />
      {/* 体 */}
      <ellipse cx="102" cy="92" rx="58" ry="46" fill="var(--blue)" stroke="var(--ink)" strokeWidth="5" />
      {/* マフラーなびき */}
      <path className={running ? "scarf" : undefined} d="M112 76 L46 58 L54 86 L104 96 Z" fill="var(--coral)" stroke="var(--ink)" strokeWidth="5" strokeLinejoin="round" />
      {/* おなか */}
      <ellipse cx="122" cy="108" rx="34" ry="27" fill="var(--paper)" />
      {/* 羽 */}
      <path d="M74 84 Q104 66 122 92 Q100 122 72 110 Q62 96 74 84 Z" fill="var(--blue)" stroke="var(--ink)" strokeWidth="5" strokeLinejoin="round" />
      {/* あたまの羽 */}
      <path d="M124 54 Q114 26 134 14 Q144 36 138 56 Z" fill="var(--blue)" stroke="var(--ink)" strokeWidth="5" strokeLinejoin="round" />
      {/* 目 */}
      <circle cx="136" cy="66" r="7" fill="var(--ink)" />
      <circle cx="139" cy="63" r="2.4" fill="var(--paper)" />
      {/* ほっぺ */}
      <circle cx="120" cy="80" r="8" fill="var(--coral)" opacity="0.85" />
      {/* くちばし */}
      <path d="M154 68 L188 78 L152 92 Z" fill="var(--yellow)" stroke="var(--ink)" strokeWidth="5" strokeLinejoin="round" />
      {fever && (
        <g fill="var(--yellow)" stroke="var(--ink)" strokeWidth="3" strokeLinejoin="round">
          <path className="star-spin" d="M36 18 l4 10 10 1 -8 7 2 10 -8-6 -9 6 3-10 -8-7 10-1 Z" />
          <path className="star-spin" d="M168 8 l3 8 8 1 -6 5 2 8 -7-5 -7 5 2-8 -6-5 8-1 Z" />
        </g>
      )}
    </svg>
  );
}

function Scene({
  running, fever, dashKey, stumbleKey, birdSize,
}: {
  running: boolean; fever: boolean; dashKey: number; stumbleKey: number; birdSize: number;
}) {
  return (
    <div className="pointer-events-none relative h-full w-full overflow-hidden" aria-hidden="true">
      {/* 太陽 */}
      <div className="absolute rounded-full" style={{
        width: 54, height: 54, right: 22, top: 2,
        background: "var(--yellow)", border: "3px solid var(--ink)",
      }} />
      {/* 雲 */}
      <svg className="cloud absolute" style={{ top: 10, left: 0 }} width="110" height="38" viewBox="0 0 110 38">
        <path d="M18 34 a14 14 0 0 1 2-28 a18 18 0 0 1 34-4 a15 15 0 0 1 26 8 a12 12 0 0 1 12 24 Z"
          fill="var(--paper)" stroke="var(--ink)" strokeWidth="3.5" strokeLinejoin="round" />
      </svg>
      <svg className="cloud cloud-slow absolute" style={{ top: 46, left: 0 }} width="76" height="28" viewBox="0 0 110 38">
        <path d="M18 34 a14 14 0 0 1 2-28 a18 18 0 0 1 34-4 a15 15 0 0 1 26 8 a12 12 0 0 1 12 24 Z"
          fill="var(--paper)" stroke="var(--ink)" strokeWidth="3.5" strokeLinejoin="round" />
      </svg>
      {/* 丘 */}
      <svg className="absolute bottom-0 left-0 w-full" height="64" viewBox="0 0 390 64" preserveAspectRatio="none">
        <path d="M0 64 L0 38 Q90 4 190 30 Q300 58 390 22 L390 64 Z" fill="var(--green)" stroke="var(--ink)" strokeWidth="3.5" />
      </svg>
      {/* 鳥 */}
      <div key={`d${dashKey}`} className={dashKey > 0 ? "dash-burst absolute" : "absolute"}
        style={{ left: "16%", bottom: 16 }}>
        <div key={`s${stumbleKey}`} className={stumbleKey > 0 ? "stumble" : undefined}>
          <div className={running ? "bird-bob" : "bird-idle"}>
            <Bird size={birdSize} running={running} fever={fever} />
          </div>
        </div>
      </div>
      {/* 地面の縞 */}
      <div className="absolute bottom-0 left-0 w-full overflow-hidden" style={{ height: 10 }}>
        <div className={running ? (fever ? "ground-track ground-fast" : "ground-track ground-running") : "ground-track"}
          style={{ display: "flex", gap: 28, width: "max-content" }}>
          {Array.from({ length: 24 }, (_, i) => (
            <div key={i} style={{ width: 28, height: 8, background: "var(--ink)", borderRadius: 4, flexShrink: 0 }} />
          ))}
        </div>
      </div>
    </div>
  );
}

function RankChips({ highlight, tier }: { highlight: Rank; tier: Tier }) {
  const table = RANK_TABLES[tier];
  const dMin = table[3]?.min ?? 0;
  return (
    <div className="pointer-events-none grid w-full grid-cols-5 gap-1.5" aria-label="ランク表">
      {table.map((r) => (
        <span key={r.rank} className="text-center" style={{
          border: "3px solid var(--ink)", borderRadius: 18, boxShadow: "0 3px 0 var(--ink)",
          background: r.rank === highlight ? "var(--yellow)" : "var(--paper)",
          padding: "5px 0", fontWeight: 800,
        }}>
          <span className="block" style={{ fontSize: 18, lineHeight: 1.1 }}>{r.rank}</span>
          <span className="block" style={{ fontSize: 14, lineHeight: 1.1 }}>
            {r.min > 0 ? `${r.min.toLocaleString()}〜` : `〜${(dMin - 1).toLocaleString()}`}
          </span>
        </span>
      ))}
    </div>
  );
}

/* 段位バー: いまの称号と、次の称号までの進み。盤面に残る深さ。 */
function DanBar({ points, gain }: { points: number; gain?: number }) {
  const dan = danOf(points);
  return (
    <div aria-label={`段位 ${dan.name}${dan.next ? `、次は${dan.next.name}まであと${dan.next.min - points}` : ""}`}>
      <div className="flex items-end justify-between">
        <span style={{ fontSize: 24, fontWeight: 900 }}>
          {dan.name}
          {gain !== undefined && gain > 0 && (
            <span style={{ fontSize: 18, color: "var(--green)", marginLeft: 8 }}>+{gain}</span>
          )}
        </span>
        <span style={{ fontSize: 14, fontWeight: 800 }}>
          {dan.next ? `次 ${dan.next.name} まで ${dan.next.min - points}` : "最高位"}
        </span>
      </div>
      <div className="mt-1 w-full overflow-hidden"
        style={{ height: 14, border: "3px solid var(--ink)", borderRadius: 18, background: "var(--paper)" }}>
        <div style={{
          height: "100%", width: `${dan.ratio * 100}%`,
          background: "var(--yellow)", transition: "width 0.6s ease-out",
        }} />
      </div>
    </div>
  );
}

type Phase = "title" | "count" | "play" | "result";

export function App() {
  const queryClient = useQueryClient();
  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const submit = useMutation({
    mutationFn: (r: {
      score: number; correct: number; total: number; maxCombo: number;
      distance: number; rank: Rank; tier: Tier;
    }) => api.submitResult(r),
    onSuccess: (data) => {
      setDanResult({ gain: data.danGain, points: data.progress.danPoints, isTierBest: data.isTierBest });
      queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: () => {},
  });

  const [phase, setPhase] = useState<Phase>("title");
  const [count, setCount] = useState(3);
  /* 桁の選択。開始した瞬間にロックされ、プレイ中は変えられない。 */
  const [tier, setTier] = useState<Tier>(() => {
    const v = Number(storageGet("kakezan-tier") ?? 1);
    return v === 2 || v === 3 ? v : 1;
  });
  const tierRef = useRef<Tier>(tier);
  const [wave, setWave] = useState<0 | 1 | 2>(0);
  const waveRef = useRef<0 | 1 | 2>(0);
  const [waveBanner, setWaveBanner] = useState<{ key: number; text: string } | null>(null);
  const [danResult, setDanResult] = useState<{ gain: number; points: number; isTierBest: boolean } | null>(null);
  const [question, setQuestion] = useState<Question>(() => makeQuestion(1, 0, null));
  const [remainMs, setRemainMs] = useState(GAME_MS);
  const [score, setScore] = useState(0);
  const [correct, setCorrect] = useState(0);
  const [total, setTotal] = useState(0);
  const [combo, setCombo] = useState(0);
  const [maxCombo, setMaxCombo] = useState(0);
  const [distance, setDistance] = useState(0);
  const [feverLeftMs, setFeverLeftMs] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [popup, setPopup] = useState<{ key: number; text: string; good: boolean } | null>(null);
  const [dashKey, setDashKey] = useState(0);
  const [stumbleKey, setStumbleKey] = useState(0);
  const [isNewBest, setIsNewBest] = useState(false);
  const [soundOn, setSoundOn] = useState(() => storageGet("kakezan-sound") !== "off");
  const [testResult, setTestResult] = useState<{ label: string; ok: boolean }[] | null>(null);
  const [shownScore, setShownScore] = useState(0);
  const [history, setHistory] = useState<{ a: number; b: number; ok: boolean }[]>([]);
  const [paused, setPaused] = useState(false);
  const [savePayload, setSavePayload] = useState<{
    score: number; correct: number; total: number; maxCombo: number;
    distance: number; rank: Rank; tier: Tier;
  } | null>(null);

  const elapsedRef = useRef(0); // プレイ経過ms（tick積算）
  const penaltyRef = useRef(0);
  const feverLeftRef = useRef(0);
  const lastTickRef = useRef(0);
  const questionAtRef = useRef(0);
  const lockedRef = useRef(false);
  const submittedRef = useRef(false);
  const stateRef = useRef({ score: 0, correct: 0, total: 0, maxCombo: 0, distance: 0 });
  const audioRef = useRef<AudioContext | null>(null);
  const comboRef = useRef(0);
  const answerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pausedRef = useRef(false);
  const pauseStartRef = useRef(0);
  const lastAnswerAtRef = useRef(-10_000);
  const transitionAtRef = useRef(-10_000);
  const runIdRef = useRef(0);
  const [viewportH, setViewportH] = useState(() =>
    typeof window === "undefined" ? 800 : window.innerHeight);
  useEffect(() => {
    const onResize = () => setViewportH(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // 短い画面でも選択肢・スタートボタンが画面内に収まるよう鳥を縮める
  const titleBird = viewportH < 700
    ? Math.max(80, viewportH * 0.14)
    : Math.max(110, Math.min(190, viewportH * 0.23));
  const playBird = viewportH < 700
    ? Math.max(74, viewportH * 0.13)
    : Math.max(100, Math.min(165, viewportH * 0.19));

  const fever = feverLeftMs > 0;
  const bestByTier = bestQuery.data?.progress.bestByTier ?? [0, 0, 0];
  const danPoints = danResult?.points ?? bestQuery.data?.progress.danPoints ?? 0;
  const tierBest = bestByTier[tier - 1] ?? 0;

  const beep = useCallback((freqs: number[], dur = 0.09) => {
    if (!soundOn) return;
    try {
      audioRef.current ??= new AudioContext();
      const ctx = audioRef.current;
      if (ctx.state === "suspended") void ctx.resume();
      freqs.forEach((f, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.value = f;
        gain.gain.setValueAtTime(0.16, ctx.currentTime + i * dur);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (i + 1) * dur);
        osc.connect(gain).connect(ctx.destination);
        osc.start(ctx.currentTime + i * dur);
        osc.stop(ctx.currentTime + (i + 1) * dur);
      });
    } catch { /* 音が出なくてもゲームは続く */ }
  }, [soundOn]);

  const finish = useCallback(() => {
    runIdRef.current += 1;
    if (answerTimerRef.current) clearTimeout(answerTimerRef.current);
    const s = stateRef.current;
    transitionAtRef.current = performance.now();
    pausedRef.current = false;
    setPaused(false);
    setPhase("result");
    beep([660, 880, 1100, 1320], 0.13);
    if (!submittedRef.current) {
      submittedRef.current = true;
      const runTier = tierRef.current;
      const runRank = rankOf(s.score, runTier);
      const prevTierBest = bestQuery.data?.progress.bestByTier[runTier - 1] ?? 0;
      setIsNewBest(s.score > prevTierBest && s.score > 0);
      /* 保存が返るまでの仮表示。返ってきたらサーバーの値に置き換わる。 */
      const gain = danGainOf(s.correct, runTier, runRank);
      setDanResult({
        gain,
        points: (bestQuery.data?.progress.danPoints ?? 0) + gain,
        isTierBest: s.score > prevTierBest && s.score > 0,
      });
      const payload = {
        score: s.score, correct: s.correct, total: s.total,
        maxCombo: s.maxCombo, distance: s.distance, rank: runRank, tier: runTier,
      };
      setSavePayload(payload);
      submit.mutate(payload);
    }
  }, [beep, bestQuery.data, submit]);

  const start = useCallback(() => {
    if (performance.now() - transitionAtRef.current < TRANSITION_GRACE_MS) return;
    transitionAtRef.current = performance.now();
    pausedRef.current = false;
    setPaused(false);
    lastAnswerAtRef.current = 0;
    runIdRef.current += 1;
    if (answerTimerRef.current) clearTimeout(answerTimerRef.current);
    comboRef.current = 0;
    stateRef.current = { score: 0, correct: 0, total: 0, maxCombo: 0, distance: 0 };
    setScore(0); setCorrect(0); setTotal(0); setCombo(0); setMaxCombo(0);
    setDistance(0); setPicked(null); setPopup(null); setIsNewBest(false); setHistory([]);
    setFeverLeftMs(0); feverLeftRef.current = 0; elapsedRef.current = 0; penaltyRef.current = 0;
    lockedRef.current = false; submittedRef.current = false;
    /* ここで桁をロックする。プレイ中に変える操作は置かない。 */
    tierRef.current = tier;
    waveRef.current = 0; setWave(0); setWaveBanner(null); setDanResult(null);
    setRemainMs(GAME_MS);
    setQuestion(makeQuestion(tier, 0, null));
    setCount(3);
    setPhase("count");
    beep([520], 0.1);
  }, [beep, tier]);

  const pause = useCallback(() => {
    if (pausedRef.current) return;
    pausedRef.current = true;
    pauseStartRef.current = performance.now();
    setPaused(true);
  }, []);

  const resume = useCallback(() => {
    if (!pausedRef.current) return;
    // 止まっていた分だけ問題の開始時刻をずらし、回答時間に含めない
    questionAtRef.current = Math.min(performance.now(), questionAtRef.current + performance.now() - pauseStartRef.current);
    lastTickRef.current = performance.now();
    pausedRef.current = false;
    setPaused(false);
  }, []);

  const goTitle = useCallback((force = false) => {
    if (!force && performance.now() - transitionAtRef.current < TRANSITION_GRACE_MS) return;
    transitionAtRef.current = performance.now();
    runIdRef.current += 1;
    if (answerTimerRef.current) clearTimeout(answerTimerRef.current);
    pausedRef.current = false;
    setPaused(false);
    setPhase("title");
  }, []);

  // タブ非表示・アプリ切替では自動で一時停止し、タイマーを進めない
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden && (phase === "play" || phase === "count")) pause();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [phase, pause]);

  // カウントダウン
  useEffect(() => {
    if (phase !== "count" || paused) return;
    if (count === 0) {
      elapsedRef.current = 0; penaltyRef.current = 0; feverLeftRef.current = 0;
      lastTickRef.current = performance.now();
      questionAtRef.current = performance.now();
      setPhase("play");
      beep([1040], 0.16);
      return;
    }
    const t = setTimeout(() => { setCount(count - 1); beep([520], 0.1); }, 550);
    return () => clearTimeout(t);
  }, [phase, count, beep, paused]);

  // タイマー: tickごとに実測差分を積算する。1tickの加算は120msまでなので、
  // 時計が大きく跳んでも残り時間は一気に減らない。
  useEffect(() => {
    if (phase !== "play" || paused) return;
    lastTickRef.current = performance.now();
    const iv = setInterval(() => {
      const now = performance.now();
      const delta = Math.min(120, Math.max(0, now - lastTickRef.current));
      lastTickRef.current = now;
      elapsedRef.current += delta;
      feverLeftRef.current = Math.max(0, feverLeftRef.current - delta);
      const remain = GAME_MS - elapsedRef.current - penaltyRef.current;
      setRemainMs(Math.max(0, remain));
      setFeverLeftMs(feverLeftRef.current);
      const nextWave = waveOf(elapsedRef.current);
      if (nextWave !== waveRef.current) {
        waveRef.current = nextWave;
        setWave(nextWave);
        setWaveBanner({ key: now, text: WAVE_LABEL[nextWave] });
        beep(nextWave === 2 ? [880, 1174, 1568] : [660, 990], 0.09);
        setTimeout(() => setWaveBanner((b) => (b?.key === now ? null : b)), 1100);
      }
      if (remain <= 0) {
        clearInterval(iv);
        finish();
      }
    }, 50);
    return () => clearInterval(iv);
  }, [phase, finish, paused, beep]);

  // 結果のスコアを数え上げる
  useEffect(() => {
    if (phase !== "result") return;
    setShownScore(0);
    const t0 = performance.now();
    const iv = setInterval(() => {
      const p = Math.min(1, (performance.now() - t0) / 800);
      setShownScore(Math.round(score * p));
      if (p >= 1) clearInterval(iv);
    }, 30);
    return () => clearInterval(iv);
  }, [phase, score]);

  const answer = useCallback((value: number) => {
    if (phase !== "play" || lockedRef.current || pausedRef.current) return;
    const now = performance.now();
    if (now - lastAnswerAtRef.current < ANSWER_MIN_INTERVAL_MS) return;
    lastAnswerAtRef.current = now;
    if (GAME_MS - elapsedRef.current - penaltyRef.current <= 0) return;
    lockedRef.current = true;
    setPicked(value);
    const s = stateRef.current;
    s.total += 1;
    setTotal(s.total);
    const isFever = feverLeftRef.current > 0;
    setHistory((h) => [{ a: question.a, b: question.b, ok: value === question.answer }, ...h].slice(0, 4));

    if (value === question.answer) {
      const dt = now - questionAtRef.current;
      const pts = pointsFor(dt, isFever, tierRef.current, waveRef.current);
      const dist = distanceFor(dt, isFever);
      s.score += pts; s.correct += 1; s.distance += dist;
      setScore(s.score); setCorrect(s.correct); setDistance(s.distance);
      const nextCombo = comboRef.current + 1;
      comboRef.current = nextCombo;
      setCombo(nextCombo);
      if (nextCombo > s.maxCombo) { s.maxCombo = nextCombo; setMaxCombo(nextCombo); }
      if (nextCombo % 5 === 0) {
        feverLeftRef.current = FEVER_MS;
        setFeverLeftMs(FEVER_MS);
        beep([880, 1100, 1320, 1760], 0.08);
        setPopup({ key: now, text: "フィーバー！", good: true });
      } else {
        beep([880, 1320], 0.07);
        setPopup({ key: now, text: `+${pts}`, good: true });
      }
      setDashKey((k) => k + 1);
      const runId = runIdRef.current;
      answerTimerRef.current = setTimeout(() => {
        if (runId !== runIdRef.current) return; // 終了・再開済みなら何もしない
        setPicked(null);
        lockedRef.current = false;
        questionAtRef.current = performance.now();
        setQuestion((prev) => makeQuestion(tierRef.current, elapsedRef.current, prev));
      }, 190);
    } else {
      comboRef.current = 0;
      setCombo(0);
      feverLeftRef.current = 0;
      setFeverLeftMs(0);
      const penalty = waveRef.current === 2 ? LAST_WAVE_PENALTY_MS : WRONG_PENALTY_MS;
      penaltyRef.current += penalty;
      setRemainMs(Math.max(0, GAME_MS - elapsedRef.current - penaltyRef.current));
      setStumbleKey((k) => k + 1);
      beep([220, 165], 0.12);
      setPopup({ key: now, text: `−${penalty / 1000}びょう`, good: false });
      const runId = runIdRef.current;
      answerTimerRef.current = setTimeout(() => {
        if (runId !== runIdRef.current) return;
        setPicked(null);
        lockedRef.current = false;
        questionAtRef.current = performance.now();
        setQuestion((prev) => makeQuestion(tierRef.current, elapsedRef.current, prev));
      }, 700);
    }
  }, [phase, question, beep]);

  // キーボード 1/2/3
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const idx = ["1", "2", "3"].indexOf(e.key);
      if (idx >= 0) {
        const v = question.choices[idx];
        if (v !== undefined) answer(v);
      }
      const onButton = e.target instanceof HTMLElement && e.target.closest("button") !== null;
      if (e.key === "Enter" && !onButton && (phase === "title" || phase === "result")) start();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [answer, question, phase, start]);

  const remainSec = Math.ceil(remainMs / 1000);
  const timeRatio = remainMs / GAME_MS;
  const rank = rankOf(score, tier);
  const accuracy = total > 0 ? Math.round((correct / total) * 100) : 0;

  const danGain = danResult?.gain ?? 0;
  const danBeforeName = danOf(Math.max(0, danPoints - danGain)).name;
  const danNowName = danOf(danPoints).name;
  const promoted = phase === "result" && danGain > 0 && danBeforeName !== danNowName;

  const frameBtn = {
    border: "3px solid var(--ink)",
    borderRadius: 18,
    boxShadow: "0 5px 0 var(--ink)",
    fontWeight: 800,
  } as const;

  return (
    <div className="relative mx-auto flex w-full max-w-[430px] flex-col overflow-hidden select-none"
      onContextMenu={(e) => e.preventDefault()}
      style={{
        touchAction: "manipulation",
        WebkitTouchCallout: "none",
        height: "100dvh",
        background: phase === "play" && (fever || wave === 2) ? "var(--yellow)" : "var(--paper)",
        color: "var(--ink)",
        borderLeft: "3px solid var(--ink)",
        borderRight: "3px solid var(--ink)",
        transition: "background 0.25s",
      }}>

      {phase === "title" && (
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden px-5 pb-safe pt-safe">
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="flex items-start justify-between pt-3">
            <div style={{ fontSize: 14, fontWeight: 800 }}>
              {tierBest > 0 ? `${TIERS[tier - 1]?.label}ベスト ${tierBest.toLocaleString()}てん` : "まだ記録なし"}
            </div>
            <button type="button" aria-label={soundOn ? "音を消す" : "音を出す"}
              onClick={() => {
                const next = !soundOn;
                setSoundOn(next);
                storageSet("kakezan-sound", next ? "on" : "off");
              }}
              style={{ ...frameBtn, background: "var(--paper)", fontSize: 14, padding: "6px 14px", boxShadow: "0 3px 0 var(--ink)" }}>
              音 {soundOn ? "あり" : "なし"}
            </button>
          </div>

          <h1 className="text-center" style={{ fontSize: "clamp(34px, 10.5vw, 44px)", lineHeight: 1.05, fontWeight: 900, letterSpacing: "-0.02em", whiteSpace: "nowrap" }}>
            かけざん<span style={{ color: "var(--blue)" }}>ダッシュ</span>
          </h1>

          <div className="w-full shrink-0" style={{ height: titleBird * 1.0 }}>
            <Scene running={false} fever={false} dashKey={0} stumbleKey={0} birdSize={titleBird} />
          </div>

          <p className="text-center" style={{ fontSize: 22, fontWeight: 900, whiteSpace: "nowrap" }}>
            桁を選べ。<span style={{ color: "var(--coral)" }}>難しいほど点が高い</span>
          </p>

          {/* 桁カード: 例・倍率・その桁のベスト。選んだ桁で60秒走り切る。 */}
          <div className="mt-3 grid grid-cols-3 gap-2.5" role="group" aria-label="桁を選ぶ">
            {TIERS.map((t) => {
              const selected = tier === t.tier;
              const best = bestByTier[t.tier - 1] ?? 0;
              return (
                <button key={t.tier} type="button" aria-pressed={selected}
                  aria-label={`${t.label}、例 ${t.example}、点数${t.mult}倍${best > 0 ? `、ベスト${best.toLocaleString()}点` : ""}`}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.preventDefault();
                    setTier(t.tier);
                    storageSet("kakezan-tier", String(t.tier));
                    beep([440 + t.tier * 180], 0.08);
                  }}
                  onClick={(e) => {
                    if (e.detail !== 0) return;
                    setTier(t.tier);
                    storageSet("kakezan-tier", String(t.tier));
                  }}
                  style={{
                    ...frameBtn,
                    background: selected ? "var(--yellow)" : "var(--paper)",
                    boxShadow: selected ? "0 5px 0 var(--ink)" : "0 3px 0 var(--ink)",
                    padding: "10px 2px 8px",
                    transform: selected ? "translateY(-3px)" : undefined,
                  }}>
                  <span className="block" style={{ fontSize: 24, lineHeight: 1.1, fontWeight: 900 }}>{t.label}</span>
                  <span className="block" style={{ fontSize: 14, lineHeight: 1.3 }}>{t.example}</span>
                  <span className="block" style={{ fontSize: 18, lineHeight: 1.2, fontWeight: 900, color: "var(--coral)" }}>
                    点 ×{t.mult}
                  </span>
                  <span className="block" style={{ fontSize: 14, lineHeight: 1.3 }}>
                    {best > 0 ? best.toLocaleString() : "―"}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-center" style={{ fontSize: 14, fontWeight: 700 }}>
            60びょう・3択。ラストは点×2、ミス −4びょう
          </p>
          <div className="mt-3"><DanBar points={danPoints} /></div>
          <div className="mt-3 pb-2"><RankChips highlight="S" tier={tier} /></div>
          </div>

          <div className="shrink-0 pb-4">
            <button type="button"
              onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); start(); } }}
              onClick={(e) => { if (e.detail === 0) start(); }}
              style={{ ...frameBtn, background: "var(--coral)", color: "var(--paper)", fontSize: "clamp(32px, 6dvh, 40px)", width: "100%", padding: "clamp(10px, 2dvh, 14px) 0" }}>
              スタート
            </button>
            <button type="button"
              onClick={() => setTestResult(runSelfTest())}
              style={{ fontSize: 14, fontWeight: 800, width: "100%", padding: "10px 0 2px", textDecoration: "underline", textUnderlineOffset: 4 }}>
              自己テストを走らせる
            </button>
            {testResult && (
              <ul className="pop-in mt-1 max-h-[22dvh] overflow-y-auto" style={{ border: "3px solid var(--ink)", borderRadius: 18, background: "var(--paper)", padding: "10px 14px" }}
                aria-label="自己テスト結果">
                {testResult.map((r) => (
                  <li key={r.label} style={{ fontSize: 14, fontWeight: 700, color: r.ok ? "var(--green)" : "var(--coral)" }}>
                    {r.ok ? "○" : "×"} {r.label}
                  </li>
                ))}
                <li style={{ fontSize: 14, fontWeight: 900 }}>
                  {testResult.every((r) => r.ok) ? "ぜんぶ合格！" : "不合格あり"}
                </li>
              </ul>
            )}
          </div>
        </main>
      )}

      {(phase === "count" || phase === "play") && (
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden px-5 pb-safe pt-safe">
          {/* HUD */}
          <div className="flex items-end justify-between pt-3">
            <div>
              <div style={{ fontSize: 14, fontWeight: 800 }}>てんすう <span style={{ color: "var(--coral)" }}>{TIERS[tier - 1]?.label} ×{tierMult(tier)}{wave === 2 && phase === "play" ? "×2" : ""}</span></div>
              <div style={{ fontSize: "clamp(32px, 6dvh, 40px)", lineHeight: 1, fontWeight: 900 }}>{score.toLocaleString()}</div>
            </div>
            <div className="text-center">
              <div style={{ fontSize: 14, fontWeight: 800 }}>のこり</div>
              <div style={{
                fontSize: "clamp(32px, 6dvh, 40px)", lineHeight: 1, fontWeight: 900,
                color: remainSec <= 10 && phase === "play" ? "var(--coral)" : "var(--ink)",
              }}>
                {phase === "count" ? 60 : remainSec}
                <span style={{ fontSize: 18 }}>びょう</span>
              </div>
            </div>
            <div className="text-right">
              <div style={{ fontSize: 14, fontWeight: 800 }}>きょり</div>
              <div style={{ fontSize: "clamp(32px, 6dvh, 40px)", lineHeight: 1, fontWeight: 900 }}>
                {distance}<span style={{ fontSize: 18 }}>m</span>
              </div>
            </div>
          </div>

          {/* 時間バーは3波セグメント。進むほど波が満ちる。 */}
          <div className="mt-2 flex w-full gap-1.5"
            role="progressbar" aria-label={`のこり時間 ${remainSec}びょう、${WAVE_LABEL[wave]}`}
            aria-valuenow={remainSec} aria-valuemin={0} aria-valuemax={60}>
            {[0, 1, 2].map((i) => {
              const elapsedRatio = phase === "count" ? 0 : 1 - timeRatio;
              const fill = Math.max(0, Math.min(1, elapsedRatio * 3 - i));
              return (
                <div key={i} className="flex-1">
                  <div className="w-full overflow-hidden"
                    style={{ height: 14, border: "3px solid var(--ink)", borderRadius: 18, background: "var(--paper)" }}>
                    <div style={{
                      height: "100%", width: `${fill * 100}%`,
                      background: i === 2 ? "var(--coral)" : "var(--blue)",
                      transition: "width 0.06s linear",
                    }} />
                  </div>
                  <div className="text-center" style={{
                    fontSize: 14, lineHeight: 1.25,
                    fontWeight: wave === i && phase === "play" ? 900 : 700,
                    color: wave === i && phase === "play" ? "var(--coral)" : "var(--ink)",
                  }}>
                    {i === 0 ? "第1波" : i === 1 ? "第2波" : "ラスト×2"}
                  </div>
                </div>
              );
            })}
          </div>

          {/* コンボ / フィーバー */}
          <div className="mt-2 flex h-9 items-center justify-between">
            <div className="flex items-center gap-1.5" aria-label={`コンボ ${combo}`}>
              {Array.from({ length: 5 }, (_, i) => (
                <span key={i} className="rounded-full" style={{
                  width: 16, height: 16, border: "3px solid var(--ink)",
                  background: fever || combo % 5 > i || (combo > 0 && combo % 5 === 0) ? "var(--yellow)" : "var(--paper)",
                }} />
              ))}
              <span style={{ fontSize: 18, fontWeight: 900, marginLeft: 4 }}>
                {combo >= 2 ? `${combo}れんぞく` : ""}
              </span>
            </div>
            <span className="flex items-center gap-2">
              {fever && (
                <span className="fever-pulse pointer-events-none" style={{
                  ...frameBtn, background: "var(--coral)", color: "var(--paper)",
                  fontSize: 18, padding: "3px 14px", boxShadow: "0 3px 0 var(--ink)",
                }}>
                  フィーバー {Math.ceil(feverLeftMs / 1000)}
                </span>
              )}
              <button type="button" aria-label="一時停止"
                onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); pause(); } }}
                onClick={(e) => { if (e.detail === 0) pause(); }}
                style={{ ...frameBtn, background: "var(--paper)", fontSize: 14, padding: "5px 12px", boxShadow: "0 3px 0 var(--ink)" }}>
                一時停止
              </button>
            </span>
          </div>

          <div className="relative min-h-0 w-full flex-1" style={{ maxHeight: playBird * 1.75 }}>
            <Scene running={phase === "play"} fever={fever} dashKey={dashKey} stumbleKey={stumbleKey} birdSize={playBird} />
            {waveBanner && (
              <div key={waveBanner.key} className="pop-in pointer-events-none absolute inset-x-0 text-center"
                aria-live="assertive"
                style={{ top: "18%", fontSize: 40, fontWeight: 900, color: "var(--coral)", WebkitTextStroke: "2px var(--ink)" }}>
                {waveBanner.text}
              </div>
            )}
            {popup && (
              <div key={popup.key} className="float-up pointer-events-none absolute" aria-hidden="true"
                style={{
                  left: "54%", bottom: 96, fontSize: 40, fontWeight: 900,
                  color: popup.good ? "var(--green)" : "var(--coral)",
                  WebkitTextStroke: "2px var(--ink)",
                }}>
                {popup.text}
              </div>
            )}
          </div>

          {phase === "count" ? (
            <>
              <div className="flex flex-1 items-center justify-center">
                <div key={count} className="count-zoom" style={{ fontSize: 72, fontWeight: 900 }} aria-live="assertive">
                  {count > 0 ? count : "ゴー！"}
                </div>
              </div>
              <div className="mt-auto grid grid-cols-3 gap-3 pb-4" aria-hidden="true">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="text-center" style={{ ...frameBtn, background: "var(--paper)", fontSize: "clamp(32px, 6dvh, 40px)", padding: "clamp(10px, 2.2dvh, 18px) 0" }}>
                    ？
                    <span className="block" style={{ fontSize: 14, fontWeight: 800 }}>{i}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="text-center" aria-live="polite" aria-label={`問題 ${question.a} かける ${question.b}`}>
                <span style={{ fontSize: tier === 1 ? "clamp(48px, 9dvh, 72px)" : tier === 2 ? "clamp(44px, 8dvh, 64px)" : "clamp(36px, 7dvh, 54px)", fontWeight: 900, lineHeight: 1.05, whiteSpace: "nowrap" }}>
                  {question.a}×{question.b}＝
                  <span style={{ color: picked === question.answer ? "var(--green)" : "var(--coral)" }}>
                    {picked !== null ? question.answer : "？"}
                  </span>
                </span>
              </div>
              <div className="pointer-events-none mt-2 flex min-h-[40px] flex-wrap items-start justify-center gap-2" aria-label="直近の回答">
                {history.map((h, i) => (
                  <span key={`${h.a}-${h.b}-${i}`} style={{
                    border: "3px solid var(--ink)", borderRadius: 18, padding: "4px 12px",
                    fontSize: tier === 3 ? 14 : 18, fontWeight: 800,
                    background: h.ok ? "var(--green)" : "var(--coral)", color: "var(--paper)",
                    opacity: 1 - i * 0.14,
                  }}>
                    {h.a}×{h.b}＝{h.a * h.b} {h.ok ? "○" : "×"}
                  </span>
                ))}
              </div>
              <div className="mt-auto grid grid-cols-3 gap-3 pb-4">
                {question.choices.map((v, i) => {
                  const isAnswer = v === question.answer;
                  const isPicked = v === picked;
                  const bg = picked === null
                    ? "var(--paper)"
                    : isAnswer ? "var(--green)" : isPicked ? "var(--coral)" : "var(--paper)";
                  return (
                    <button key={`${question.a}-${question.b}-${v}`} type="button"
                      aria-label={`答え ${v}`}
                      onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); answer(v); } }}
                      onClick={(e) => { if (e.detail === 0) answer(v); }}
                      style={{
                        ...frameBtn, background: bg,
                        color: picked !== null && (isAnswer || isPicked) ? "var(--paper)" : "var(--ink)",
                        fontSize: tier === 3 ? "clamp(26px, 5dvh, 36px)" : "clamp(32px, 6dvh, 40px)", padding: "clamp(10px, 2.2dvh, 18px) 0",
                      }}>
                      {v}
                      <span className="block" style={{ fontSize: 14, fontWeight: 800 }}>{i + 1}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </main>
      )}

      {phase === "result" && (
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden px-5 pb-safe pt-safe">
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="relative pt-4 text-center">
            <div style={{ fontSize: 24, fontWeight: 900 }}>{TIERS[tier - 1]?.label} おわり！</div>
            {isNewBest && (
              <span className="pop-in inline-block" style={{
                ...frameBtn, background: "var(--yellow)", fontSize: 18,
                padding: "4px 16px", boxShadow: "0 3px 0 var(--ink)", marginTop: 6,
              }}>
                ベスト更新！
              </span>
            )}
            {/* ランク印 */}
            <div className="stamp-in pointer-events-none absolute" aria-label={`ランク ${rank}`}
              style={{
                right: 2, top: 8, width: 104, height: 104, borderRadius: "50%", zIndex: 2,
                border: "5px solid var(--coral)", color: "var(--coral)",
                display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
                background: "var(--paper)",
              }}>
              <span style={{ fontSize: 14, fontWeight: 900, lineHeight: 1 }}>ランク</span>
              <span style={{ fontSize: 72, fontWeight: 900, lineHeight: 0.95 }}>{rank}</span>
            </div>
          </div>

          <div className="w-full shrink-0" style={{ height: playBird * 1.42 }}>
            <Scene running={false} fever={rank === "S"} dashKey={0} stumbleKey={0} birdSize={playBird} />
          </div>

          <div className="text-center">
            <span style={{ fontSize: "clamp(48px, 9dvh, 72px)", fontWeight: 900, lineHeight: 1 }}>{shownScore.toLocaleString()}</span>
            <span style={{ fontSize: 24, fontWeight: 900 }}>てん</span>
          </div>
          <p className="text-center" style={{ fontSize: 14, fontWeight: 800 }}>
            {TIERS[tier - 1]?.label}ベスト {Math.max(tierBest, score).toLocaleString()}てん
            {bestQuery.data?.best ? `　・　${bestQuery.data.best.plays}かい目` : ""}
          </p>
          {promoted && (
            <div className="pop-in mt-2 text-center">
              <span style={{
                ...frameBtn, background: "var(--coral)", color: "var(--paper)",
                fontSize: 24, padding: "6px 22px", display: "inline-block",
              }}>
                昇級！ {danNowName}
              </span>
            </div>
          )}
          <div className="mt-3"><DanBar points={danPoints} gain={danGain} /></div>
          {history.length > 0 && (
            <div className="pointer-events-none mt-3 flex flex-wrap justify-center gap-2" aria-label="直近の回答">
              {history.map((h, i) => (
                <span key={`${h.a}-${h.b}-${i}`} style={{
                  border: "3px solid var(--ink)", borderRadius: 18, padding: "4px 12px",
                  fontSize: tier === 3 ? 14 : 18, fontWeight: 800,
                  background: h.ok ? "var(--green)" : "var(--coral)", color: "var(--paper)",
                }}>
                  {h.a}×{h.b}＝{h.a * h.b} {h.ok ? "○" : "×"}
                </span>
              ))}
            </div>
          )}
          {submit.isPending && (
            <p className="text-center" style={{ fontSize: 14, fontWeight: 800 }}>記録を保存中…</p>
          )}
          {submit.isError && savePayload && (
            <div className="mt-2 flex items-center justify-center gap-3" role="alert"
              style={{ border: "3px solid var(--ink)", borderRadius: 18, background: "var(--yellow)", padding: "8px 12px" }}>
              <span style={{ fontSize: 14, fontWeight: 900 }}>記録の保存に失敗しました</span>
              <button type="button" aria-label="記録の保存を再試行"
                onClick={() => submit.mutate(savePayload)}
                style={{ ...frameBtn, background: "var(--paper)", fontSize: 14, padding: "5px 14px", boxShadow: "0 3px 0 var(--ink)" }}>
                再試行
              </button>
            </div>
          )}

          <div className="mt-3 grid grid-cols-2 gap-3">
            {[
              { label: "せいかい", value: `${correct} / ${total}` },
              { label: "せいかいりつ", value: `${accuracy}%` },
              { label: "さいだいコンボ", value: `${maxCombo}れんぞく` },
              { label: "走ったきょり", value: `${distance}m` },
            ].map((s) => (
              <div key={s.label} className="text-center"
                style={{ border: "3px solid var(--ink)", borderRadius: 18, background: "var(--paper)", padding: "12px 4px" }}>
                <div style={{ fontSize: 14, fontWeight: 800 }}>{s.label}</div>
                <div style={{ fontSize: 24, fontWeight: 900 }}>{s.value}</div>
              </div>
            ))}
          </div>

          {/* ランク表 */}
          <div className="mt-3 pb-2"><RankChips highlight={rank} tier={tier} /></div>
          </div>

          <div className="shrink-0 pb-4">
            <button type="button"
              onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); start(); } }}
              onClick={(e) => { if (e.detail === 0) start(); }}
              style={{ ...frameBtn, background: "var(--coral)", color: "var(--paper)", fontSize: "clamp(32px, 6dvh, 40px)", width: "100%", padding: "clamp(10px, 2dvh, 12px) 0" }}>
              もういっかい
            </button>
            <button type="button"
              onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); goTitle(); } }}
              onClick={(e) => { if (e.detail === 0) goTitle(); }}
              style={{ ...frameBtn, background: "var(--paper)", fontSize: 18, width: "100%", padding: "10px 0", marginTop: 12 }}>
              タイトルへ
            </button>
          </div>
        </main>
      )}
      {paused && (phase === "play" || phase === "count") && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center px-5 pb-safe pt-safe"
          style={{ background: "var(--paper)" }} role="dialog" aria-label="一時停止中">
          <div style={{ fontSize: 40, fontWeight: 900 }}>一時停止中</div>
          <p className="mt-2 text-center" style={{ fontSize: 14, fontWeight: 800 }}>
            タイマーは止まっています
          </p>
          <button type="button" aria-label="再開する"
            onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); resume(); } }}
            onClick={(e) => { if (e.detail === 0) resume(); }}
            style={{ ...frameBtn, background: "var(--coral)", color: "var(--paper)", fontSize: 40, width: "100%", maxWidth: 350, padding: "12px 0", marginTop: 24 }}>
            再開する
          </button>
          <button type="button" aria-label="やめてタイトルへ"
            onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); goTitle(true); } }}
            onClick={(e) => { if (e.detail === 0) goTitle(true); }}
            style={{ ...frameBtn, background: "var(--paper)", fontSize: 18, width: "100%", maxWidth: 350, padding: "10px 0", marginTop: 12 }}>
            やめてタイトルへ
          </button>
        </div>
      )}
    </div>
  );
}
