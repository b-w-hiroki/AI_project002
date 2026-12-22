import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";

/* ---------- ルール（自己テスト対象の純粋関数） ---------- */

type Filling = "ume" | "shake" | "konbu" | "tamago";

const FILLINGS: { id: Filling; name: string }[] = [
  { id: "ume", name: "うめ" },
  { id: "shake", name: "しゃけ" },
  { id: "konbu", name: "こんぶ" },
  { id: "tamago", name: "たまご" },
];

const GAME_SECONDS = 60;
const FEVER_SECONDS = 8;
const FEVER_EVERY = 6; // 6連続でフィーバー
/* フック：具は有限。大口注文を受けるか断るか */
const STOCK_START = 5; // 具1種あたりの在庫
const STOCK_CAP = 9;
const BIG_ORDER_AT = [20, 42]; // 経過秒。第2波・第3波の入口で大口が来る
const RECIPE_BONUS = 250;

type Stock = Record<Filling, number>;
const fullStock = (): Stock => ({ ume: STOCK_START, shake: STOCK_START, konbu: STOCK_START, tamago: STOCK_START });
const availableFillings = (stock: Stock): Filling[] => FILLINGS.map((f) => f.id).filter((id) => stock[id] > 0);
function restock(stock: Stock, amount: number): Stock {
  const next = { ...stock };
  for (const f of FILLINGS) next[f.id] = Math.min(STOCK_CAP, next[f.id] + amount);
  return next;
}

/* 深さは収集：2種注文＝レシピ。全6種を図鑑に集める */
const recipeKey = (a: Filling, b: Filling): string => [a, b].sort().join("+");
const ALL_RECIPES: [Filling, Filling][] = [
  ["ume", "shake"],
  ["ume", "konbu"],
  ["ume", "tamago"],
  ["shake", "konbu"],
  ["shake", "tamago"],
  ["konbu", "tamago"],
];

type BigOffer = { filling: Filling; size: number; bonus: number };
/* 大口は在庫がいちばん多い具で来る。受けると在庫がごっそり減る */
function bigOfferFor(stock: Stock, maxSize: number): BigOffer | null {
  let best: Filling | null = null;
  for (const f of FILLINGS) {
    if (best === null || stock[f.id] > stock[best]) best = f.id;
  }
  if (best === null) return null;
  const size = Math.min(maxSize, stock[best]);
  if (size < 3) return null;
  return { filling: best, size, bonus: size * 180 };
}

function rankFor(score: number): "S" | "A" | "B" | "C" | "D" {
  if (score >= 5000) return "S";
  if (score >= 3800) return "A";
  if (score >= 2600) return "B";
  if (score >= 1400) return "C";
  return "D";
}

function pointsFor(orderSize: number, elapsedSec: number, combo: number, fever: boolean): number {
  const base = orderSize === 2 ? 160 : 100;
  const speed = Math.max(0, Math.round((60 - elapsedSec * 15) / 10) * 10);
  const comboBonus = Math.min(combo * 5, 50);
  const total = base + speed + comboBonus;
  return fever ? total * 2 : total;
}

function makeOrder(
  elapsedSec: number,
  rng: () => number,
  prev: Filling[],
  available?: Filling[],
): Filling[] {
  const pool = available && available.length > 0 ? available : FILLINGS.map((f) => f.id);
  const doubleProb = elapsedSec < 15 ? 0 : elapsedSec < 35 ? 0.35 : 0.55;
  const size = pool.length >= 2 && rng() < doubleProb ? 2 : 1;
  const picked: Filling[] = [];
  while (picked.length < size) {
    const idx = Math.floor(rng() * pool.length);
    const cand = pool[idx];
    if (cand && !picked.includes(cand)) picked.push(cand);
  }
  // 直前とまったく同じ注文は一度だけ引き直す
  if (picked.length === prev.length && picked.every((p) => prev.includes(p))) {
    return makeOrder(elapsedSec, rng, [], available);
  }
  return picked;
}

/* 画面遷移直後の二度押しが、遷移先の同じ位置のボタンに当たるのを防ぐ */
function isGuardedTap(
  tap: { x: number; y: number; at: number } | null,
  x: number,
  y: number,
  now: number,
): boolean {
  if (!tap) return false;
  return now - tap.at < 350 && Math.hypot(x - tap.x, y - tap.y) < 64;
}

function runSelfTest(): { passed: number; total: number; failures: string[] } {
  const failures: string[] = [];
  let total = 0;
  const check = (name: string, ok: boolean) => {
    total++;
    if (!ok) failures.push(name);
  };
  check("ランクS境界", rankFor(5000) === "S" && rankFor(4999) === "A");
  check("ランクD境界", rankFor(1399) === "D" && rankFor(1400) === "C");
  check("レシピは全6種・順序不問", ALL_RECIPES.length === 6 && recipeKey("shake", "ume") === recipeKey("ume", "shake") && new Set(ALL_RECIPES.map(([a, b]) => recipeKey(a, b))).size === 6);
  const lowStock: Stock = { ume: 0, shake: 4, konbu: 1, tamago: 2 };
  check("大口:在庫最多の具・在庫内", bigOfferFor(lowStock, 5)?.filling === "shake" && bigOfferFor(lowStock, 5)?.size === 4);
  check("大口:在庫不足なら来ない", bigOfferFor({ ume: 2, shake: 2, konbu: 2, tamago: 2 }, 5) === null);
  check("仕入れ:上限で止まる", restock({ ume: 8, shake: 0, konbu: 3, tamago: 9 }, 2).ume === STOCK_CAP && restock(lowStock, 2).konbu === 3);
  check("在庫のある具だけ注文に出る", (() => {
    let s2 = 7;
    const r2 = () => { s2 = (s2 * 1103515245 + 12345) % 2147483648; return s2 / 2147483648; };
    for (let i = 0; i < 100; i++) {
      const o = makeOrder(50, r2, [], ["konbu"]);
      if (o.length !== 1 || o[0] !== "konbu") return false;
    }
    return true;
  })());
  check("得点:単品・即答", pointsFor(1, 0, 0, false) === 160);
  check("得点:フィーバー2倍", pointsFor(1, 0, 0, true) === 320);
  check("得点:2種は高得点", pointsFor(2, 0, 0, false) > pointsFor(1, 0, 0, false));
  check("得点:遅いと速さボーナス0", pointsFor(1, 10, 0, false) === 100);
  check("得点:コンボ上限", pointsFor(1, 10, 99, false) === 150);
  let seed = 42;
  const rng = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  let prev: Filling[] = [];
  let ordersOk = true;
  let doublesLate = 0;
  for (let i = 0; i < 200; i++) {
    const elapsed = (i / 200) * 60;
    const order = makeOrder(elapsed, rng, prev);
    if (order.length < 1 || order.length > 2) ordersOk = false;
    if (new Set(order).size !== order.length) ordersOk = false;
    if (elapsed < 15 && order.length !== 1) ordersOk = false;
    if (elapsed >= 35 && order.length === 2) doublesLate++;
    prev = order;
  }
  check("注文生成:序盤は単品のみ・重複なし", ordersOk);
  check("注文生成:終盤は2種が混ざる", doublesLate > 10);
  const tap = { x: 100, y: 500, at: 1000 };
  check(
    "二度押しガード:同位置・直後だけ止める",
    isGuardedTap(tap, 110, 520, 1200) &&
      !isGuardedTap(tap, 100, 200, 1200) &&
      !isGuardedTap(tap, 100, 500, 2000) &&
      !isGuardedTap(null, 100, 500, 1200),
  );
  return { passed: total - failures.length, total, failures };
}

/* ---------- 音（小さな電子音だけ） ---------- */

let audioCtx: AudioContext | null = null;
function beep(freq: number, dur = 0.09, type: OscillatorType = "sine", delay = 0) {
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    const t = audioCtx.currentTime + delay;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.12, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + dur);
  } catch {
    /* 音が出なくてもゲームは続く */
  }
}

/* ---------- 絵（全部ベタ塗りSVG） ---------- */

function FillingIcon({ kind, size = 44 }: { kind: Filling; size?: number }) {
  const ink = "var(--ink)";
  if (kind === "ume") {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="24" r="15" fill="var(--ume)" stroke={ink} strokeWidth="4" />
        <circle cx="18" cy="18" r="4" fill="var(--rice)" />
      </svg>
    );
  }
  if (kind === "shake") {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
        <rect x="7" y="13" width="34" height="22" rx="9" fill="var(--ume)" stroke={ink} strokeWidth="4" />
        <path d="M14 18 L20 30 M24 18 L30 30 M34 18 L38 26" stroke="var(--rice)" strokeWidth="4" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "konbu") {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
        <path d="M10 12 q7 6 0 12 q-7 6 0 12" fill="none" stroke="var(--nori)" strokeWidth="7" strokeLinecap="round" />
        <path d="M24 12 q7 6 0 12 q-7 6 0 12" fill="none" stroke="var(--nori)" strokeWidth="7" strokeLinecap="round" />
        <path d="M38 12 q7 6 0 12 q-7 6 0 12" fill="none" stroke="var(--nori)" strokeWidth="7" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <rect x="7" y="11" width="34" height="26" rx="8" fill="var(--yolk)" stroke={ink} strokeWidth="4" />
      <path d="M14 24 q5-7 10 0 q5 7 10 0" fill="none" stroke="var(--rice)" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

function Onigiri({
  fillings,
  squeeze,
  width = 190,
}: {
  fillings: Filling[];
  squeeze: number; // 0..1 にぎり具合
  width?: number | string;
}) {
  const ink = "var(--ink)";
  const scaleY = 1 - squeeze * 0.1;
  const scaleX = 1 + squeeze * 0.06;
  return (
    <svg
      viewBox="0 0 200 184"
      aria-hidden="true"
      style={{ width, height: "auto", display: "block", transform: `scale(${scaleX}, ${scaleY})`, transformOrigin: "50% 100%", transition: "transform 90ms ease-out" }}
    >
      <path
        d="M100 14 Q112 14 122 30 L172 138 Q182 162 156 162 L44 162 Q18 162 28 138 L78 30 Q88 14 100 14 Z"
        fill="var(--rice)"
        stroke={ink}
        strokeWidth="6"
        strokeLinejoin="round"
      />
      {/* ごはん粒 */}
      <g fill={ink}>
        <circle cx="66" cy="96" r="3" />
        <circle cx="134" cy="96" r="3" />
        <circle cx="58" cy="122" r="3" />
        <circle cx="144" cy="122" r="3" />
        <circle cx="82" cy="66" r="3" />
        <circle cx="120" cy="66" r="3" />
      </g>
      {/* 海苔 */}
      <rect x="74" y="112" width="52" height="50" rx="6" fill="var(--nori)" stroke={ink} strokeWidth="5" />
      {/* 具 */}
      {fillings.length === 1 && fillings[0] && (
        <g transform="translate(76,44)">
          <FillingIcon kind={fillings[0]} size={48} />
        </g>
      )}
      {fillings.length === 2 && (
        <>
          {fillings[0] && (
            <g transform="translate(52,52)">
              <FillingIcon kind={fillings[0]} size={40} />
            </g>
          )}
          {fillings[1] && (
            <g transform="translate(108,52)">
              <FillingIcon kind={fillings[1]} size={40} />
            </g>
          )}
        </>
      )}
    </svg>
  );
}

/* トレイに残る、作ったおにぎりの小さい絵。具の色点で見分ける */
const FILLING_DOT: Record<Filling, string> = {
  ume: "var(--ume)",
  shake: "var(--ume)",
  konbu: "var(--nori)",
  tamago: "var(--yolk)",
};
function MiniOnigiri({ fillings }: { fillings: Filling[] }) {
  return (
    <svg width="26" height="24" viewBox="0 0 200 184" aria-hidden="true" className="shrink-0">
      <path
        d="M100 14 Q112 14 122 30 L172 138 Q182 162 156 162 L44 162 Q18 162 28 138 L78 30 Q88 14 100 14 Z"
        fill="var(--rice)"
        stroke="var(--ink)"
        strokeWidth="12"
        strokeLinejoin="round"
      />
      <rect x="74" y="112" width="52" height="50" fill="var(--nori)" />
      {fillings.map((f, i) => {
        const cx = fillings.length === 1 ? 100 : i === 0 ? 76 : 124;
        /* うめとしゃけは同じ赤なので、丸と四角で見分ける */
        return f === "shake" || f === "tamago" ? (
          <rect
            key={f}
            x={cx - 17}
            y="65"
            width="34"
            height="34"
            rx="8"
            fill={FILLING_DOT[f]}
            stroke="var(--ink)"
            strokeWidth="7"
          />
        ) : (
          <circle key={f} cx={cx} cy="82" r="17" fill={FILLING_DOT[f]} stroke="var(--ink)" strokeWidth="7" />
        );
      })}
    </svg>
  );
}

/* あおまる基準v2（ゲーム色#3f9fd8）透過PNG base64埋め込み。外部リクエストなし */
const AOMARU_NORMAL = "data:image/png;base64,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";
const AOMARU_SMILE = "data:image/png;base64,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";
const AOMARU_SURPRISED = "data:image/png;base64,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";
function Bird({ mood, width = 120 }: { mood: "normal" | "happy" | "oops"; width?: number | string }) {
  const ink = "var(--ink)";
  const src = mood === "happy" ? AOMARU_SMILE : mood === "oops" ? AOMARU_SURPRISED : AOMARU_NORMAL;
  return (
    <svg viewBox="0 0 120 130" aria-hidden="true" style={{ width, height: "auto", display: "block" }}>
      <image href={src} x="6" y="2" width="108" height="117" />
      {/* 衣装1点: はちまき（顔の位置に寄せた） */}
      <path d="M98 26 L114 14 L111 34 Z" fill="var(--rice)" stroke={ink} strokeWidth="4" strokeLinejoin="round" />
      <path d="M18 34 Q60 18 102 34 L100 47 Q60 33 20 47 Z" fill="var(--rice)" stroke={ink} strokeWidth="4" strokeLinejoin="round" />
      <circle cx="60" cy="32" r="6.5" fill="var(--ume)" />
    </svg>
  );
}
function Noren() {
  return (
    <div aria-hidden="true" className="flex gap-1.5 px-3 pt-0">
      {[0, 1, 2, 3, 4].map((i) => (
        <div
          key={i}
          className={`flex h-14 items-center justify-center rounded-b-2xl border-4 border-t-0 border-[var(--ink)] bg-[var(--nori)] [@media(max-height:700px)]:h-9 ${i===2?"flex-[1.7]":"flex-1"}`}
        >
          {i === 2 ? (
            <span className="whitespace-nowrap text-base tracking-wider text-[var(--rice)]">おにぎり</span>
          ) : (
            <svg width="22" height="20" viewBox="0 0 200 184">
              <path
                d="M100 14 Q112 14 122 30 L172 138 Q182 162 156 162 L44 162 Q18 162 28 138 L78 30 Q88 14 100 14 Z"
                fill="var(--rice)"
              />
              <rect x="74" y="112" width="52" height="50" fill="var(--nori)" />
            </svg>
          )}
        </div>
      ))}
    </div>
  );
}

/* ---------- ゲーム本体 ---------- */

type Phase = "title" | "play" | "result";

type GameState = {
  score: number;
  combo: number;
  maxCombo: number;
  made: number;
  miss: number;
  order: Filling[];
  nextOrder: Filling[];
  picked: Filling[];
  squeeze: number;
  serving: boolean;
  fever: boolean;
  stock: Stock;
  tray: Filling[][]; // 作ったものが盤面に残る
  offer: BigOffer | null; // 大口注文の提示中
  bigLeft: number; // 大口の残り（今作っている分を含む）
  bigFilling: Filling | null;
  bigBonus: number;
  bigDone: number;
  newRecipes: string[];
};

const initialGame = (): GameState => {
  const order = makeOrder(0, Math.random, []);
  return {
    score: 0,
    combo: 0,
    maxCombo: 0,
    made: 0,
    miss: 0,
    order,
    nextOrder: makeOrder(0, Math.random, order),
    picked: [],
    squeeze: 0,
    serving: false,
    fever: false,
    stock: fullStock(),
    tray: [],
    offer: null,
    bigLeft: 0,
    bigFilling: null,
    bigBonus: 0,
    bigDone: 0,
    newRecipes: [],
  };
};

function loadRecipes(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem("onigiri-recipes") ?? "[]") as unknown;
    if (!Array.isArray(raw)) return new Set();
    const valid = new Set(ALL_RECIPES.map(([a, b]) => recipeKey(a, b)));
    return new Set(raw.filter((x): x is string => typeof x === "string" && valid.has(x)));
  } catch {
    return new Set();
  }
}

export function App() {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<Phase>("title");
  const [game, setGame] = useState<GameState>(initialGame);
  const [timeLeft, setTimeLeft] = useState(GAME_SECONDS);
  const [feverLeft, setFeverLeft] = useState(0);
  const [mood, setMood] = useState<"normal" | "happy" | "oops">("normal");
  const [shakeKey, setShakeKey] = useState(0);
  const [feedback, setFeedback] = useState<{ id: number; text: string; good: boolean } | null>(null);
  const [soundOn, setSoundOn] = useState(true);
  const [selfTest, setSelfTest] = useState<{ passed: number; total: number; failures: string[] } | null>(null);
  const [isNewBest, setIsNewBest] = useState(false);
  const [shownScore, setShownScore] = useState(0);
  const [paused, setPaused] = useState(false);
  const [recipes, setRecipes] = useState<Set<string>>(loadRecipes);

  const gameRef = useRef(game);
  gameRef.current = game;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const endAtRef = useRef(0);
  const feverEndRef = useRef(0);
  const orderStartRef = useRef(0);
  const serveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moodTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finishedRef = useRef(false);
  const soundRef = useRef(soundOn);
  soundRef.current = soundOn;
  const pausedRef = useRef(false);
  const pausedAtRef = useRef(0);
  const serveDeadlineRef = useRef(0);
  const serveRemainingRef = useRef<number | null>(null);
  const transitionTapRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const navLockUntilRef = useRef(0);
  const saveArgsRef = useRef<{ score: number; made: number; maxCombo: number } | null>(null);
  const recipesRef = useRef(recipes);
  recipesRef.current = recipes;
  const offeredRef = useRef(0); // 大口を何回提示したか
  const offerAtRef = useRef(0);

  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const localBest = (() => {
    try {
      return Number(localStorage.getItem("onigiri-best") ?? 0) || 0;
    } catch {
      return 0;
    }
  })();
  const best = Math.max(bestQuery.data?.best?.score ?? 0, localBest);

  const saveMutation = useMutation({
    mutationFn: (args: { score: number; made: number; maxCombo: number }) => api.saveResult(args),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["best"] }),
    /* 失敗は結果画面に再試行ボタンとして出す（下部の通知にはしない） */
    onError: () => {},
  });

  const play = useCallback((freq: number, dur?: number, type?: OscillatorType, delay?: number) => {
    if (soundRef.current) beep(freq, dur, type, delay);
  }, []);

  const flashMood = useCallback((m: "happy" | "oops") => {
    setMood(m);
    if (moodTimerRef.current) clearTimeout(moodTimerRef.current);
    moodTimerRef.current = setTimeout(() => setMood("normal"), 650);
  }, []);

  const showFeedback = useCallback((text: string, good: boolean) => {
    setFeedback({ id: Date.now() + Math.random(), text, good });
  }, []);

  /* 連打でも取りこぼさないよう、refもその場で進める */
  const updateGame = useCallback((next: GameState) => {
    gameRef.current = next;
    setGame(next);
  }, []);

  const finish = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    if (serveTimerRef.current) clearTimeout(serveTimerRef.current);
    serveRemainingRef.current = null;
    pausedRef.current = false;
    setPaused(false);
    /* 終了直後のにぎりタップが「もういちど」に当たらないよう少しだけ止める */
    navLockUntilRef.current = Date.now() + 450;
    const g = gameRef.current;
    setPhase("result");
    setShownScore(0);
    const prevBest = Math.max(bestQuery.data?.best?.score ?? 0, localBest);
    setIsNewBest(g.score > prevBest && g.score > 0);
    try {
      if (g.score > localBest) localStorage.setItem("onigiri-best", String(g.score));
    } catch {
      /* 保存できなくても結果は出す */
    }
    saveArgsRef.current = { score: g.score, made: g.made, maxCombo: g.maxCombo };
    saveMutation.mutate(saveArgsRef.current);
    play(660, 0.12);
    play(880, 0.12, "sine", 0.12);
    play(1320, 0.2, "sine", 0.24);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bestQuery.data, localBest, play]);

  const start = useCallback(
    (e?: { clientX: number; clientY: number }) => {
      if (e && Date.now() < navLockUntilRef.current) return;
      if (serveTimerRef.current) clearTimeout(serveTimerRef.current);
      serveRemainingRef.current = null;
      pausedRef.current = false;
      setPaused(false);
      finishedRef.current = false;
      offeredRef.current = 0;
      if (e) transitionTapRef.current = { x: e.clientX, y: e.clientY, at: Date.now() };
      const g = initialGame();
      setGame(g);
      gameRef.current = g;
      setTimeLeft(GAME_SECONDS);
      setFeverLeft(0);
      feverEndRef.current = 0;
      setMood("normal");
      setFeedback(null);
      setIsNewBest(false);
      endAtRef.current = Date.now() + GAME_SECONDS * 1000;
      orderStartRef.current = Date.now();
      setPhase("play");
      play(880, 0.1);
    },
    [play],
  );

  const goTitle = useCallback((e?: { clientX: number; clientY: number }) => {
    if (e && Date.now() < navLockUntilRef.current) return;
    if (serveTimerRef.current) clearTimeout(serveTimerRef.current);
    serveRemainingRef.current = null;
    pausedRef.current = false;
    setPaused(false);
    if (e) transitionTapRef.current = { x: e.clientX, y: e.clientY, at: Date.now() };
    setPhase("title");
  }, []);

  /* 一時停止：締切を全部ずらすので、止めている間はタイマーが進まない */
  const pauseGame = useCallback(() => {
    if (phaseRef.current !== "play" || pausedRef.current || finishedRef.current) return;
    pausedRef.current = true;
    pausedAtRef.current = Date.now();
    if (serveTimerRef.current) {
      clearTimeout(serveTimerRef.current);
      serveTimerRef.current = null;
      serveRemainingRef.current = Math.max(0, serveDeadlineRef.current - Date.now());
    }
    setPaused(true);
  }, []);

  const scheduleServe = useCallback(
    (delay: number) => {
      serveDeadlineRef.current = Date.now() + delay;
      serveTimerRef.current = setTimeout(() => {
        serveTimerRef.current = null;
        serveRemainingRef.current = null;
        if (phaseRef.current !== "play" || finishedRef.current) return;
        const cur = gameRef.current;
        const elapsedGame = GAME_SECONDS - Math.max(0, (endAtRef.current - Date.now()) / 1000);
        orderStartRef.current = Date.now();
        /* 大口の途中は同じ具が続く */
        if (cur.bigLeft > 0 && cur.bigFilling) {
          updateGame({ ...cur, order: [cur.bigFilling], picked: [], squeeze: 0, serving: false });
          return;
        }
        let stock = cur.stock;
        let combo = cur.combo;
        /* 具が尽きたら仕入れ。ただし連続は途切れる */
        if (availableFillings(stock).length === 0) {
          stock = restock(stock, 3);
          combo = 0;
          showFeedback("仕入れ！", true);
        }
        const avail = availableFillings(stock);
        let order = cur.nextOrder;
        if (order.some((f) => stock[f] <= 0)) {
          order = makeOrder(elapsedGame, Math.random, [], avail);
        }
        const nextNext = makeOrder(elapsedGame + 3, Math.random, order, avail);
        updateGame({
          ...cur,
          stock,
          combo,
          order,
          nextOrder: nextNext,
          picked: [],
          squeeze: 0,
          serving: false,
        });
      }, delay);
    },
    [updateGame, showFeedback],
  );

  const resumeGame = useCallback(
    (e?: { clientX: number; clientY: number }) => {
      if (!pausedRef.current) return;
      const shift = Date.now() - pausedAtRef.current;
      endAtRef.current += shift;
      if (feverEndRef.current > 0) feverEndRef.current += shift;
      orderStartRef.current += shift;
      pausedRef.current = false;
      setPaused(false);
      if (e) transitionTapRef.current = { x: e.clientX, y: e.clientY, at: Date.now() };
      if (serveRemainingRef.current != null) {
        const remaining = serveRemainingRef.current;
        serveRemainingRef.current = null;
        scheduleServe(remaining);
      }
    },
    [scheduleServe],
  );

  /* タブが隠れたら自動で一時停止（戻ったら「つづける」で再開） */
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) pauseGame();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [pauseGame]);

  /*
   * pointerdownで即判定する。高速タップ・二本指を取りこぼさず、
   * 長押しは1回だけ。pointer由来のclick（detail>0）は、長押しで
   * どれだけ遅れて来ても捨てる。通すのはキーボード操作のclickだけ。
   */
  const bindPress = (fn: (e?: { clientX: number; clientY: number }) => void) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      fn(e);
    },
    onClick: (e: ReactMouseEvent<HTMLButtonElement>) => {
      if (e.detail !== 0) return;
      fn(undefined);
    },
  });

  const guardedTap = (e?: { clientX: number; clientY: number }) =>
    !!e && isGuardedTap(transitionTapRef.current, e.clientX, e.clientY, Date.now());

  /* タイマー */
  useEffect(() => {
    if (phase !== "play") return;
    const timer = setInterval(() => {
      if (pausedRef.current) return;
      const now = Date.now();
      const left = Math.max(0, (endAtRef.current - now) / 1000);
      setTimeLeft(left);
      const fLeft = Math.max(0, (feverEndRef.current - now) / 1000);
      setFeverLeft(fLeft);
      if (fLeft <= 0 && gameRef.current.fever) {
        updateGame({ ...gameRef.current, fever: false });
      }
      /* 大口注文：第2波・第3波の入口で提示。受けるか断るかはその場で決める */
      const g = gameRef.current;
      const wave = offeredRef.current;
      const threshold = BIG_ORDER_AT[wave];
      if (
        threshold !== undefined &&
        GAME_SECONDS - left >= threshold &&
        !g.offer &&
        g.bigLeft === 0 &&
        !g.serving &&
        left > 6
      ) {
        offeredRef.current = wave + 1;
        const offer = bigOfferFor(g.stock, wave === 0 ? 5 : 3);
        if (offer) {
          offerAtRef.current = now;
          updateGame({ ...g, offer });
          play(1175, 0.1);
          play(1568, 0.14, "sine", 0.1);
        }
      }
      if (left <= 0) finish();
    }, 50);
    return () => clearInterval(timer);
  }, [phase, finish, updateGame, play]);

  /* 結果のスコア数え上げ */
  useEffect(() => {
    if (phase !== "result") return;
    const target = gameRef.current.score;
    const started = Date.now();
    const timer = setInterval(() => {
      const t = Math.min(1, (Date.now() - started) / 700);
      setShownScore(Math.round(target * t));
      if (t >= 1) clearInterval(timer);
    }, 30);
    return () => clearInterval(timer);
  }, [phase]);

  const needSqueeze = game.fever ? 1 : 3;
  const allPicked = game.picked.length === game.order.length;

  const pickFilling = (f: Filling, e?: { clientX: number; clientY: number }) => {
    if (phase !== "play" || pausedRef.current || guardedTap(e)) return;
    const g = gameRef.current;
    if (g.serving || g.offer || g.picked.includes(f)) return;
    if (g.stock[f] <= 0) {
      showFeedback("売り切れ！", false);
      setShakeKey((k) => k + 1);
      play(330, 0.08);
      return;
    }
    if (g.picked.length === g.order.length) {
      // 具はそろっている。無反応にせず、次の一手を伝える
      showFeedback("にぎって！", true);
      play(660, 0.07);
      return;
    }
    if (g.order.includes(f)) {
      play(990, 0.07);
      updateGame({ ...g, picked: [...g.picked, f] });
    } else {
      play(180, 0.18, "square");
      feverEndRef.current = 0;
      setFeverLeft(0);
      setShakeKey((k) => k + 1);
      flashMood("oops");
      showFeedback("ちがう！", false);
      updateGame({ ...g, combo: 0, miss: g.miss + 1, fever: false });
    }
  };

  const squeezeOnigiri = (e?: { clientX: number; clientY: number }) => {
    if (phase !== "play" || pausedRef.current || guardedTap(e)) return;
    const g = gameRef.current;
    if (g.serving || g.offer) return;
    if (g.picked.length < g.order.length) {
      showFeedback("具をえらんで！", false);
      setShakeKey((k) => k + 1);
      play(330, 0.08);
      return;
    }
    const need = g.fever ? 1 : 3;
    const next = g.squeeze + 1;
    if (next < need) {
      play(520 + next * 90, 0.07, "triangle");
      updateGame({ ...g, squeeze: next });
      return;
    }
    /* 完成！ 具の在庫が減り、作ったものはトレイに残る */
    const elapsedOrder = (Date.now() - orderStartRef.current) / 1000;
    let points = pointsFor(g.order.length, elapsedOrder, g.combo, g.fever);
    const combo = g.combo + 1;
    const feverStarts = !g.fever && combo % FEVER_EVERY === 0;
    const stock = { ...g.stock };
    for (const f of g.order) stock[f] = Math.max(0, stock[f] - 1);
    let newRecipes = g.newRecipes;
    let recipeFound = false;
    const [ra, rb] = g.order;
    if (g.order.length === 2 && ra && rb) {
      const key = recipeKey(ra, rb);
      if (!recipesRef.current.has(key)) {
        recipeFound = true;
        points += RECIPE_BONUS;
        newRecipes = [...newRecipes, key];
        const nextRecipes = new Set(recipesRef.current);
        nextRecipes.add(key);
        recipesRef.current = nextRecipes;
        setRecipes(nextRecipes);
        try {
          localStorage.setItem("onigiri-recipes", JSON.stringify([...nextRecipes]));
        } catch {
          /* 保存できなくても収集は続く */
        }
      }
    }
    const bigCompletes = g.bigLeft === 1;
    if (bigCompletes) points += g.bigBonus;
    if (feverStarts) {
      feverEndRef.current = Date.now() + FEVER_SECONDS * 1000;
      setFeverLeft(FEVER_SECONDS);
      showFeedback("フィーバー！", true);
      play(1046, 0.1);
      play(1318, 0.1, "sine", 0.09);
      play(1568, 0.16, "sine", 0.18);
    } else if (bigCompletes) {
      showFeedback(`大口完成 +${points}`, true);
      play(1046, 0.1);
      play(1318, 0.1, "sine", 0.09);
      play(1568, 0.18, "sine", 0.18);
    } else if (recipeFound) {
      showFeedback(`新レシピ！ +${points}`, true);
      play(988, 0.1);
      play(1318, 0.16, "sine", 0.09);
    } else {
      showFeedback(`+${points}`, true);
      play(784, 0.09);
      play(1175, 0.14, "sine", 0.08);
    }
    flashMood("happy");
    const served: GameState = {
      ...g,
      score: g.score + points,
      combo,
      maxCombo: Math.max(g.maxCombo, combo),
      made: g.made + 1,
      squeeze: need,
      serving: true,
      fever: g.fever || feverStarts,
      stock,
      tray: [...g.tray, [...g.order]],
      bigLeft: g.bigLeft > 0 ? g.bigLeft - 1 : 0,
      bigDone: g.bigDone + (bigCompletes ? 1 : 0),
      newRecipes,
    };
    updateGame(served);
    scheduleServe(340);
  };

  /* 大口注文：受ける＝その具を続けて作り切れば大きなボーナス。在庫はごっそり減る。
     断る＝仕入れで全具+2。在庫を守って通常注文に戻る。操作はタップのまま。 */
  const answerOffer = (accept: boolean) => {
    const g = gameRef.current;
    if (!g.offer || pausedRef.current) return;
    if (Date.now() - offerAtRef.current < 300) return; // 出現直後の誤タップ防止
    if (accept) {
      orderStartRef.current = Date.now();
      showFeedback("大口スタート！", true);
      play(880, 0.1);
      play(1175, 0.14, "sine", 0.09);
      updateGame({
        ...g,
        offer: null,
        bigLeft: g.offer.size,
        bigFilling: g.offer.filling,
        bigBonus: g.offer.bonus,
        order: [g.offer.filling],
        picked: [],
        squeeze: 0,
        serving: false,
      });
    } else {
      showFeedback("仕入れ +2", true);
      play(660, 0.09);
      play(880, 0.12, "sine", 0.08);
      updateGame({ ...g, offer: null, stock: restock(g.stock, 2) });
    }
  };

  const rank = rankFor(game.score);
  const timeRatio = timeLeft / GAME_SECONDS;

  return (
    <div className={`flex h-dvh justify-center overflow-hidden ${game.fever && phase === "play" ? "fever-bg" : "bg-[var(--rice)]"}`}>
      <SafeAreaTopScrim backgroundColor="var(--nori)" />
      <main
        className="relative flex h-full w-full max-w-[390px] flex-col overflow-hidden"
        onContextMenu={(e) => e.preventDefault()}
      >
        <Noren />

        {phase === "title" && (
          <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-5 pb-6 pt-2 [@media(max-height:700px)]:pb-3 [@media(max-height:700px)]:pt-1">
            <h1 className="text-center text-[44px] leading-tight tracking-wide [@media(max-height:700px)]:text-[34px]">
              おにぎり
              <br className="[@media(max-height:700px)]:hidden" />
              づくり
            </h1>
            <div className="pointer-events-none relative mt-4 flex items-end justify-center [@media(max-height:700px)]:mt-1">
              <div className="anim-bob">
                <Bird mood="happy" width="min(148px, 38vw, 22dvh)" />
              </div>
              <div className="-ml-4">
                <Onigiri fillings={["ume"]} squeeze={0} width="min(166px, 44vw, 24dvh)" />
              </div>
            </div>

            {/* 遊び方：絵で3ステップ */}
            <div className="mt-6 grid w-full grid-cols-3 gap-2 text-center [@media(max-height:700px)]:mt-3">
              <div className="rounded-2xl border-4 border-[var(--ink)] bg-[var(--rice)] px-1 py-4 shadow-[0_4px_0_var(--ink)] [@media(max-height:700px)]:py-2">
                <div className="mx-auto flex h-14 items-center justify-center gap-0.5 [@media(max-height:700px)]:h-10">
                  <FillingIcon kind="shake" size={38} />
                  <FillingIcon kind="tamago" size={38} />
                </div>
                <p className="mt-1 text-sm leading-tight">注文をみる</p>
              </div>
              <div className="rounded-2xl border-4 border-[var(--ink)] bg-[var(--rice)] px-1 py-4 shadow-[0_4px_0_var(--ink)] [@media(max-height:700px)]:py-2">
                <div className="mx-auto flex h-14 items-center justify-center [@media(max-height:700px)]:h-10">
                  <FillingIcon kind="ume" size={40} />
                </div>
                <p className="mt-1 text-sm leading-tight">具をタップ</p>
              </div>
              <div className="rounded-2xl border-4 border-[var(--ink)] bg-[var(--rice)] px-1 py-4 shadow-[0_4px_0_var(--ink)] [@media(max-height:700px)]:py-2">
                <div className="mx-auto flex h-14 items-center justify-center [@media(max-height:700px)]:h-10">
                  <Onigiri fillings={[]} squeeze={0.6} width={46} />
                </div>
                <p className="mt-1 text-sm leading-tight">3回にぎる</p>
              </div>
            </div>
            <p className="mt-6 text-center text-lg leading-relaxed [@media(max-height:700px)]:mt-3 [@media(max-height:700px)]:text-base [@media(max-height:700px)]:leading-snug">
              具は有限。大口注文、受ける？断る？
              <br />
              2種注文はレシピ図鑑へ（{recipes.size}/6）
            </p>

            {best > 0 && (
              <p className="mt-2 rounded-full border-4 border-[var(--ink)] bg-[var(--yolk)] px-4 py-1 text-base">
                ベスト {best.toLocaleString()}点
              </p>
            )}

            <button
              type="button"
              {...bindPress(start)}
              className="mt-auto w-full rounded-2xl border-4 border-[var(--ink)] bg-[var(--nori)] py-4 text-3xl text-[var(--rice)] shadow-[0_6px_0_var(--ink)] active:translate-y-1 active:shadow-[0_2px_0_var(--ink)] [@media(max-height:700px)]:py-3 [@media(max-height:700px)]:text-2xl"
            >
              はじめる
            </button>
            <div className="mt-3 flex items-center gap-3 [@media(max-height:700px)]:mt-2">
              <button
                type="button"
                aria-label={soundOn ? "音を消す" : "音を出す"}
                {...bindPress(() => setSoundOn((s) => !s))}
                className="rounded-full border-4 border-[var(--ink)] bg-[var(--rice)] px-4 py-2 text-sm"
              >
                音 {soundOn ? "あり" : "なし"}
              </button>
              <button
                type="button"
                {...bindPress(() => setSelfTest(runSelfTest()))}
                className="rounded-full border-4 border-[var(--ink)] bg-[var(--rice)] px-4 py-2 text-sm"
              >
                自己テスト
              </button>
            </div>
            {selfTest && (
              <p role="status" className="mt-2 text-sm">
                {selfTest.failures.length === 0
                  ? `自己テスト ${selfTest.passed}/${selfTest.total} 合格`
                  : `自己テスト ${selfTest.passed}/${selfTest.total}（失敗: ${selfTest.failures.join("、")}）`}
              </p>
            )}
            <div aria-hidden="true" className="pb-safe shrink-0" />
          </div>
        )}

        {phase === "play" && (
          <div className="relative flex min-h-0 flex-1 touch-none flex-col px-4 pb-5 pt-3">
            {/* HUD */}
            <div className="flex items-center gap-3">
              <div
                className={`w-16 rounded-2xl border-4 border-[var(--ink)] py-0.5 text-center text-2xl ${
                  timeLeft <= 10 ? "bg-[var(--ume)] text-[var(--rice)]" : "bg-[var(--rice)]"
                }`}
                aria-label={`のこり${Math.ceil(timeLeft)}びょう`}
              >
                {Math.ceil(timeLeft)}
              </div>
              <div className="h-5 flex-1 overflow-hidden rounded-full border-4 border-[var(--ink)] bg-[var(--rice)]">
                <div
                  className={`h-full ${timeLeft <= 10 ? "bg-[var(--ume)]" : "bg-[var(--nori)]"}`}
                  style={{ width: `${timeRatio * 100}%` }}
                />
              </div>
              <div className="text-right">
                <div className="text-2xl leading-none">{game.score.toLocaleString()}</div>
                <div className="text-xs leading-none">てん</div>
              </div>
              <button
                type="button"
                aria-label="一時停止"
                {...bindPress(() => pauseGame())}
                className="flex h-11 w-11 shrink-0 items-center justify-center gap-1 rounded-full border-4 border-[var(--ink)] bg-[var(--rice)] shadow-[0_3px_0_var(--ink)] active:translate-y-0.5 active:shadow-[0_1px_0_var(--ink)]"
              >
                <span aria-hidden="true" className="pointer-events-none block h-4 w-1.5 rounded bg-[var(--ink)]" />
                <span aria-hidden="true" className="pointer-events-none block h-4 w-1.5 rounded bg-[var(--ink)]" />
              </button>
            </div>

            {/* 注文札 */}
            <div className="mt-3 flex items-start justify-between gap-2">
              <div
                key={`${game.made}-${game.order.join("")}`}
                className="anim-ticket rounded-2xl border-4 border-[var(--ink)] bg-[var(--rice)] px-3 py-2 shadow-[0_4px_0_var(--ink)]"
              >
                <p className="text-sm leading-none">
                  {game.bigLeft > 0 ? `大口 あと${game.bigLeft}個` : "ちゅうもん"}
                </p>
                <div className="mt-1 flex items-center gap-2">
                  {game.order.map((f) => {
                    const name = FILLINGS.find((x) => x.id === f)?.name ?? f;
                    const done = game.picked.includes(f);
                    return (
                      <div key={f} className="relative text-center">
                        <FillingIcon kind={f} size={46} />
                        <p className="text-sm leading-none">{name}</p>
                        {done && (
                          <span className="anim-pop absolute -right-2 -top-2 flex h-7 w-7 items-center justify-center rounded-full border-[3px] border-[var(--ink)] bg-[var(--nori)] text-base text-[var(--rice)]">
                            ✓
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col items-end gap-2">
                <div className="rounded-2xl border-4 border-[var(--ink)] bg-[var(--rice)] px-2 py-1 text-center">
                  <p className="text-xs leading-none">つぎ</p>
                  <div className="mt-0.5 flex gap-0.5">
                    {game.bigLeft > 0 ? (
                      <span className="text-sm leading-[26px]">大口中</span>
                    ) : (
                      game.nextOrder.map((f) => <FillingIcon key={f} kind={f} size={26} />)
                    )}
                  </div>
                </div>
                {/* レシピ図鑑の進み具合 */}
                <div
                  className="flex gap-1 rounded-full border-4 border-[var(--ink)] bg-[var(--rice)] px-2 py-1"
                  aria-label={`レシピ ${recipes.size}/6`}
                >
                  {ALL_RECIPES.map(([a, b]) => (
                    <span
                      key={recipeKey(a, b)}
                      className={`h-3 w-3 rounded-full border-2 border-[var(--ink)] ${
                        recipes.has(recipeKey(a, b)) ? "bg-[var(--ume)]" : "bg-[var(--rice)]"
                      }`}
                    />
                  ))}
                </div>
              </div>
            </div>

            {/* 店先 */}
            <div className="relative mt-1 flex min-h-0 flex-1 items-center justify-center">
              {/* コンボ/フィーバーは重ねて出す。レイアウトがずれて的が動かない */}
              {game.combo >= 2 && (
                <p className="anim-pop pointer-events-none absolute left-0 top-1 z-10 rounded-full border-4 border-[var(--ink)] bg-[var(--yolk)] px-3 py-0.5 text-lg leading-tight">
                  {game.combo}れんぞく
                </p>
              )}
              {game.fever && (
                <p className="pointer-events-none absolute right-0 top-1 z-10 rounded-full border-4 border-[var(--ink)] bg-[var(--ume)] px-3 py-0.5 text-lg leading-tight text-[var(--rice)]">
                  フィーバー {Math.ceil(feverLeft)}
                </p>
              )}
              {feedback && (
                <p
                  key={feedback.id}
                  className={`anim-float pointer-events-none absolute left-1/2 top-12 z-10 whitespace-nowrap text-3xl ${
                    feedback.good ? "text-[var(--nori)]" : "text-[var(--ume)]"
                  }`}
                  role="status"
                >
                  {feedback.text}
                </p>
              )}
              <div className="pointer-events-none absolute bottom-6 left-0">
                <Bird mood={mood} width="min(112px, 30vw, 15dvh)" />
              </div>
              <div key={shakeKey} className={shakeKey > 0 ? "anim-shake" : ""}>
                <button
                  type="button"
                  aria-label={allPicked ? "おにぎりをにぎる" : "おにぎり（まず具をえらぶ）"}
                  {...bindPress(squeezeOnigiri)}
                  className="relative block pb-6"
                >
                  <span className={`pointer-events-none ${game.serving ? "anim-serve block" : "block"}`}>
                    <Onigiri
                      fillings={game.picked}
                      squeeze={game.squeeze / needSqueeze}
                      width="min(210px, 58vw, 23dvh)"
                    />
                  </span>
                  {/* まな板 */}
                  <span className="pointer-events-none absolute bottom-2 left-1/2 block h-7 w-[105%] -translate-x-1/2 rounded-full border-4 border-[var(--ink)] bg-[var(--yolk)]" />
                </button>
              </div>
            </div>

            {/* トレイ：作ったものが盤面に残る */}
            <div
              className="flex h-9 items-center gap-0.5 overflow-hidden rounded-full border-4 border-[var(--ink)] bg-[var(--rice)] px-2"
              aria-label={`できたおにぎり ${game.made}個`}
            >
              <span className="shrink-0 text-xs">できた</span>
              {game.tray.slice(-9).map((fillings, i) => (
                <MiniOnigiri key={`${game.tray.length - Math.min(9, game.tray.length) + i}`} fillings={fillings} />
              ))}
              {game.made > 0 && <span className="ml-auto shrink-0 text-sm">{game.made}個</span>}
            </div>

            {/* 指示 */}
            <p className="pb-1 pt-1 text-center text-xl" aria-live="polite">
              {game.serving
                ? "へい、おまち！"
                : !allPicked
                  ? "具をタップ！"
                  : game.fever
                    ? "1回にぎる！"
                    : `にぎる！ あと${needSqueeze - game.squeeze}回`}
            </p>
            {/* ドットの場所は常時確保。出現で的がずれない */}
            <div className="flex h-5 justify-center gap-2 pb-1" aria-hidden="true">
              {allPicked &&
                !game.serving &&
                Array.from({ length: needSqueeze }).map((_, i) => (
                  <span
                    key={i}
                    className={`h-4 w-4 rounded-full border-[3px] border-[var(--ink)] ${
                      i < game.squeeze ? "bg-[var(--ume)]" : "bg-[var(--rice)]"
                    }`}
                  />
                ))}
            </div>

            {/* 具ボタン */}
            <div className="grid grid-cols-4 gap-2">
              {FILLINGS.map((f) => {
                const done = game.picked.includes(f.id);
                const left = game.stock[f.id];
                return (
                  <button
                    key={f.id}
                    type="button"
                    aria-label={`具 ${f.name} のこり${left}`}
                    aria-pressed={done}
                    {...bindPress((e) => pickFilling(f.id, e))}
                    className={`relative rounded-2xl border-4 border-[var(--ink)] px-1 py-2 ${
                      done
                        ? "translate-y-1 bg-[var(--nori)] text-[var(--rice)] shadow-[0_1px_0_var(--ink)]"
                        : left <= 0
                          ? "bg-[var(--rice)] opacity-45 shadow-[0_5px_0_var(--ink)]"
                          : "bg-[var(--rice)] shadow-[0_5px_0_var(--ink)] active:translate-y-1 active:shadow-[0_1px_0_var(--ink)]"
                    }`}
                  >
                    {/* 具の残りが盤面に残る */}
                    <span
                      className={`pointer-events-none absolute -right-1.5 -top-2.5 flex h-7 min-w-7 items-center justify-center rounded-full border-[3px] border-[var(--ink)] px-1 text-sm leading-none ${
                        left <= 1 ? "bg-[var(--ume)] text-[var(--rice)]" : "bg-[var(--yolk)] text-[var(--ink)]"
                      }`}
                    >
                      ×{left}
                    </span>
                    <span className="pointer-events-none flex justify-center">
                      <FillingIcon kind={f.id} size={42} />
                    </span>
                    <span className="pointer-events-none mt-0.5 block text-base leading-tight">
                      {left <= 0 ? "売り切れ" : `${done ? "✓ " : ""}${f.name}`}
                    </span>
                  </button>
                );
              })}
            </div>
            <div aria-hidden="true" className="pb-safe shrink-0" />

            {game.offer && !paused && (
              <div className="absolute inset-x-4 top-24 z-20 anim-pop rounded-3xl border-4 border-[var(--ink)] bg-[var(--rice)] px-4 py-3 shadow-[0_6px_0_var(--ink)]">
                <p className="text-center text-2xl leading-tight">大口注文！</p>
                <div className="mt-1 flex items-center justify-center gap-2">
                  <FillingIcon kind={game.offer.filling} size={52} />
                  <span className="text-3xl">×{game.offer.size}</span>
                  <span className="rounded-full border-[3px] border-[var(--ink)] bg-[var(--yolk)] px-2 py-0.5 text-base">
                    完成 +{game.offer.bonus}
                  </span>
                </div>
                <p className="mt-1 text-center text-sm">
                  {FILLINGS.find((f) => f.id === game.offer?.filling)?.name}の在庫 ×
                  {game.stock[game.offer.filling]} が減るよ
                </p>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    {...bindPress(() => answerOffer(true))}
                    className="rounded-2xl border-4 border-[var(--ink)] bg-[var(--nori)] py-3 text-2xl text-[var(--rice)] shadow-[0_5px_0_var(--ink)] active:translate-y-1 active:shadow-[0_1px_0_var(--ink)]"
                  >
                    うける
                  </button>
                  <button
                    type="button"
                    {...bindPress(() => answerOffer(false))}
                    className="rounded-2xl border-4 border-[var(--ink)] bg-[var(--rice)] py-3 text-2xl shadow-[0_5px_0_var(--ink)] active:translate-y-1 active:shadow-[0_1px_0_var(--ink)]"
                  >
                    ことわる
                  </button>
                </div>
                <p className="mt-1 text-center text-xs">ことわると仕入れで全具 +2</p>
              </div>
            )}

            {paused && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-[var(--rice)]/90 px-6">
                <div className="pointer-events-none">
                  <Bird mood="normal" width="min(110px, 30vw, 18dvh)" />
                </div>
                <p className="text-3xl" role="status">
                  一時停止中
                </p>
                <button
                  type="button"
                  {...bindPress(resumeGame)}
                  className="w-full max-w-[280px] rounded-2xl border-4 border-[var(--ink)] bg-[var(--nori)] py-4 text-2xl text-[var(--rice)] shadow-[0_6px_0_var(--ink)] active:translate-y-1 active:shadow-[0_2px_0_var(--ink)]"
                >
                  つづける
                </button>
                <button
                  type="button"
                  {...bindPress(goTitle)}
                  className="w-full max-w-[280px] rounded-2xl border-4 border-[var(--ink)] bg-[var(--rice)] py-3 text-xl shadow-[0_5px_0_var(--ink)] active:translate-y-1 active:shadow-[0_1px_0_var(--ink)]"
                >
                  タイトルへ
                </button>
                <div aria-hidden="true" className="pb-safe shrink-0" />
              </div>
            )}
          </div>
        )}

        {phase === "result" && (
          <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-5 pb-6 pt-3 [@media(max-height:700px)]:pb-3 [@media(max-height:700px)]:pt-1">
            <p className="text-2xl [@media(max-height:700px)]:text-xl">できあがり！</p>
            <div className="pointer-events-none relative mt-2 flex items-center justify-center [@media(max-height:700px)]:mt-1">
              <div className="anim-bob">
                <Bird mood={rank === "D" ? "oops" : "happy"} width="min(110px, 30vw, 17dvh)" />
              </div>
              <div className="anim-pop ml-2 flex h-32 w-32 rotate-[-8deg] items-center justify-center rounded-full border-[7px] border-[var(--ume)] bg-[var(--rice)] [@media(max-height:700px)]:h-24 [@media(max-height:700px)]:w-24">
                <span className="text-7xl leading-none text-[var(--ume)] [@media(max-height:700px)]:text-6xl">{rank}</span>
              </div>
            </div>
            <p className="mt-1 text-center text-xl [@media(max-height:700px)]:text-lg">
              {rank === "S" && "おにぎり名人！"}
              {rank === "A" && "立派な職人さん！"}
              {rank === "B" && "いい手つき！"}
              {rank === "C" && "もうちょっと！"}
              {rank === "D" && "修行あるのみ！"}
            </p>

            <p className="mt-3 text-6xl leading-none [@media(max-height:700px)]:mt-1 [@media(max-height:700px)]:text-5xl">
              {shownScore.toLocaleString()}
              <span className="text-2xl">てん</span>
            </p>
            {isNewBest && (
              <p className="anim-pop mt-2 rounded-full border-4 border-[var(--ink)] bg-[var(--yolk)] px-4 py-1 text-lg">
                ベストこうしん！
              </p>
            )}

            <div className="mt-4 grid w-full grid-cols-3 gap-2 text-center [@media(max-height:700px)]:mt-2">
              <div className="rounded-2xl border-4 border-[var(--ink)] bg-[var(--rice)] py-2 shadow-[0_4px_0_var(--ink)]">
                <div className="flex justify-center">
                  <Onigiri fillings={[]} squeeze={0} width={40} />
                </div>
                <p className="text-xl leading-tight">{game.made}個</p>
              </div>
              <div className="rounded-2xl border-4 border-[var(--ink)] bg-[var(--rice)] py-2 shadow-[0_4px_0_var(--ink)]">
                <p className="flex h-9 items-center justify-center text-2xl">れんぞく</p>
                <p className="text-xl leading-tight">最大{game.maxCombo}</p>
              </div>
              <div className="rounded-2xl border-4 border-[var(--ink)] bg-[var(--rice)] py-2 shadow-[0_4px_0_var(--ink)]">
                <p className="flex h-9 items-center justify-center text-2xl">ベスト</p>
                <p className="text-xl leading-tight">{Math.max(best, game.score).toLocaleString()}</p>
              </div>
            </div>

            {/* レシピ図鑑 */}
            <div className="mt-3 w-full [@media(max-height:700px)]:mt-2">
              <p className="text-center text-base">
                レシピ図鑑 {recipes.size}/6
                {game.bigDone > 0 && `　大口 ${game.bigDone}件完成`}
              </p>
              <div className="mt-1 grid grid-cols-6 gap-1.5">
                {ALL_RECIPES.map(([a, b]) => {
                  const key = recipeKey(a, b);
                  const got = recipes.has(key);
                  const isNew = game.newRecipes.includes(key);
                  return (
                    <div
                      key={key}
                      className={`relative flex items-center justify-center rounded-xl border-[3px] border-[var(--ink)] py-1.5 ${
                        got ? "bg-[var(--rice)]" : "bg-[var(--rice)] opacity-35"
                      }`}
                      aria-label={`レシピ ${a}と${b}${got ? " 収集済み" : " 未収集"}`}
                    >
                      <FillingIcon kind={a} size={20} />
                      <FillingIcon kind={b} size={20} />
                      {got && (
                        <span className="absolute -right-1 -top-2 flex h-5 w-5 rotate-[-10deg] items-center justify-center rounded-full border-2 border-[var(--ume)] bg-[var(--rice)] text-[10px] leading-none text-[var(--ume)]">
                          ✓
                        </span>
                      )}
                      {isNew && (
                        <span className="absolute -bottom-2 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border-2 border-[var(--ink)] bg-[var(--yolk)] px-1 text-[10px] leading-tight">
                          NEW
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {saveMutation.isError && (
              <div className="mt-3 flex w-full items-center justify-between gap-3 rounded-2xl border-4 border-[var(--ume)] bg-[var(--rice)] px-3 py-2">
                <p className="text-base" role="alert">
                  保存できなかったよ
                </p>
                <button
                  type="button"
                  {...bindPress(() => {
                    if (saveArgsRef.current) saveMutation.mutate(saveArgsRef.current);
                  })}
                  className="shrink-0 rounded-full border-4 border-[var(--ink)] bg-[var(--yolk)] px-4 py-1.5 text-base shadow-[0_3px_0_var(--ink)] active:translate-y-0.5 active:shadow-[0_1px_0_var(--ink)]"
                >
                  もう一度保存
                </button>
              </div>
            )}

            <button
              type="button"
              {...bindPress(start)}
              className={`${saveMutation.isError ? "mt-3" : "mt-auto"} w-full rounded-2xl border-4 border-[var(--ink)] bg-[var(--nori)] py-4 text-3xl text-[var(--rice)] shadow-[0_6px_0_var(--ink)] active:translate-y-1 active:shadow-[0_2px_0_var(--ink)] [@media(max-height:700px)]:py-3 [@media(max-height:700px)]:text-2xl`}
            >
              もういちど
            </button>
            <button
              type="button"
              {...bindPress(goTitle)}
              className="mt-3 w-full rounded-2xl border-4 border-[var(--ink)] bg-[var(--rice)] py-3 text-xl shadow-[0_5px_0_var(--ink)] active:translate-y-1 active:shadow-[0_1px_0_var(--ink)] [@media(max-height:700px)]:py-2"
            >
              タイトルへ
            </button>
            <div aria-hidden="true" className="pb-safe shrink-0" />
          </div>
        )}
      </main>
    </div>
  );
}
