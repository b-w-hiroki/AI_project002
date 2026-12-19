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

function Bird({ mood, width = 120 }: { mood: "normal" | "happy" | "oops"; width?: number | string }) {
  const ink = "var(--ink)";
  return (
    <svg viewBox="0 0 120 126" aria-hidden="true" style={{ width, height: "auto", display: "block" }}>
      {/* はちまきの結び目 */}
      <path d="M96 30 L114 18 L110 38 Z" fill="var(--rice)" stroke={ink} strokeWidth="4" strokeLinejoin="round" />
      <path d="M98 38 L116 38 L106 52 Z" fill="var(--rice)" stroke={ink} strokeWidth="4" strokeLinejoin="round" />
      {/* 体 */}
      <ellipse cx="60" cy="72" rx="44" ry="46" fill="var(--bird)" stroke={ink} strokeWidth="5" />
      {/* おなか */}
      <ellipse cx="60" cy="90" rx="26" ry="26" fill="var(--rice)" />
      {/* 羽 */}
      <path d="M20 66 Q6 84 22 100 Q34 92 32 72 Z" fill="var(--bird)" stroke={ink} strokeWidth="4" strokeLinejoin="round" />
      <path d="M100 66 Q114 84 98 100 Q86 92 88 72 Z" fill="var(--bird)" stroke={ink} strokeWidth="4" strokeLinejoin="round" />
      {/* はちまき */}
      <path d="M20 44 Q60 26 100 44 L98 58 Q60 42 22 58 Z" fill="var(--rice)" stroke={ink} strokeWidth="4" strokeLinejoin="round" />
      <circle cx="60" cy="42" r="7" fill="var(--ume)" />
      {/* 目 */}
      {mood === "happy" ? (
        <g fill="none" stroke={ink} strokeWidth="4.5" strokeLinecap="round">
          <path d="M36 70 q6-7 12 0" />
          <path d="M72 70 q6-7 12 0" />
        </g>
      ) : mood === "oops" ? (
        <g stroke={ink} strokeWidth="4.5" strokeLinecap="round">
          <path d="M38 64 l10 10 M48 64 l-10 10" />
          <path d="M72 64 l10 10 M82 64 l-10 10" />
        </g>
      ) : (
        <g fill={ink}>
          <circle cx="43" cy="69" r="4.5" />
          <circle cx="77" cy="69" r="4.5" />
        </g>
      )}
      {/* ほっぺ */}
      <circle cx="32" cy="82" r="6" fill="var(--ume)" />
      <circle cx="88" cy="82" r="6" fill="var(--ume)" />
      {/* くちばし */}
      {mood === "oops" ? (
        <ellipse cx="60" cy="84" rx="7" ry="9" fill="var(--yolk)" stroke={ink} strokeWidth="4" />
      ) : (
        <path d="M50 78 L70 78 L60 90 Z" fill="var(--yolk)" stroke={ink} strokeWidth="4" strokeLinejoin="round" />
      )}
      {/* 足 */}
      <path d="M46 118 v6 M38 124 h16 M74 118 v6 M66 124 h16" stroke={ink} strokeWidth="4" strokeLinecap="round" />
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
