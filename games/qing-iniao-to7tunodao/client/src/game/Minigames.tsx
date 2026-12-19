// 島ごとのミニ課題。種類を変えて7種：タイミング／記憶／推理／なぞなぞ／キャッチ／絵あわせ／最終決戦
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { GameKind, RunState, SpeakerId } from "./story";
import { Character, FeatherIcon } from "./Scene";

const INK = "#173a5e";

function useReducedMotion() {
  const [reduced] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  return reduced;
}

// メニューを開いている間も課題を止める（Minigame が立てる）
let externallyPaused = false;
const isPaused = () => document.hidden || externallyPaused;

/** タブ非表示・メニュー表示の間は進まないタイマー。戻ったら残り時間から再開する */
function delayVisible(ms: number, cb: () => void): () => void {
  let remaining = ms;
  let last = performance.now();
  let cancelled = false;
  let timer = 0;
  const tick = () => {
    if (cancelled) return;
    const now = performance.now();
    if (!isPaused()) remaining -= Math.min(now - last, 1000);
    last = now;
    if (remaining <= 0) { cb(); return; }
    timer = window.setTimeout(tick, Math.min(100, Math.max(16, remaining)));
  };
  timer = window.setTimeout(tick, Math.min(100, Math.max(16, ms)));
  return () => { cancelled = true; window.clearTimeout(timer); };
}

/** 画面が切り替わった直後のタップ（高速タップ・二度押しの2回目）を無視する */
function useTapGuard(initialMs = 300) {
  const blockedRef = useRef(initialMs > 0);
  const timerRef = useRef(0);
  useEffect(() => {
    if (initialMs > 0) {
      timerRef.current = window.setTimeout(() => { blockedRef.current = false; }, initialMs);
    }
    return () => window.clearTimeout(timerRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return {
    arm: (ms = 300) => {
      blockedRef.current = true;
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => { blockedRef.current = false; }, ms);
    },
    blocked: () => blockedRef.current,
  };
}

function ResultBanner({ success, onDone }: { success: boolean; onDone: (s: boolean) => void }) {
  const guard = useTapGuard(350);
  const doneRef = useRef(false);
  return (
    <div className="anim-pop flex flex-col items-center gap-3 py-4 text-center">
      {success ? <FeatherIcon size={64} /> : <span className="text-xl font-extrabold">あーあ…</span>}
      <p className="text-lg font-extrabold">
        {success ? "成功！ 虹の羽根を手に入れた" : "失敗… 羽根は風の向こうへ"}
      </p>
      <button
        type="button"
        onClick={() => {
          if (guard.blocked() || doneRef.current) return;
          doneRef.current = true;
          onDone(success);
        }}
        className="min-h-14 rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--coral)] px-10 text-base font-extrabold text-[var(--paper)]"
      >
        つづける
      </button>
    </div>
  );
}

function RoundDots({ results, total }: { results: boolean[]; total: number }) {
  return (
    <div className="flex justify-center gap-2" aria-label={`${total}回中${results.filter(Boolean).length}回成功`}>
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          className="flex h-9 w-9 items-center justify-center rounded-full border-[3px] border-[var(--ink)] text-sm font-extrabold"
          style={{
            background: i < results.length ? (results[i] ? "var(--leaf)" : "var(--coral)") : "var(--paper)",
            color: i < results.length ? "var(--paper)" : "var(--ink)",
          }}
        >
          {i < results.length ? (results[i] ? "○" : "×") : i + 1}
        </span>
      ))}
    </div>
  );
}

// ---------- タイミング（1島目・7島目） ----------
function TimingGame({
  rounds, need, speed, zone, onResult,
}: {
  rounds: number; need: number; speed: number; zone: number;
  onResult: (s: boolean) => void;
}) {
  const reduced = useReducedMotion();
  const [pos, setPos] = useState(0);
  const [results, setResults] = useState<boolean[]>([]);
  const [zoneCenter, setZoneCenter] = useState(50);
  const [flash, setFlash] = useState<null | boolean>(null);
  const dirRef = useRef(1);
  const posRef = useRef(0);
  const lockRef = useRef(false);
  const guard = useTapGuard();

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      // 非表示から戻った直後の大きな dt で針が飛ばないよう上限を付ける
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      if (!lockRef.current && !isPaused()) {
        posRef.current += dirRef.current * speed * (reduced ? 0.55 : 1) * dt;
        if (posRef.current >= 100) { posRef.current = 100; dirRef.current = -1; }
        if (posRef.current <= 0) { posRef.current = 0; dirRef.current = 1; }
        setPos(posRef.current);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [speed, reduced]);

  const tap = () => {
    if (lockRef.current || guard.blocked()) return;
    lockRef.current = true;
    const hit = Math.abs(posRef.current - zoneCenter) <= zone / 2;
    setFlash(hit);
    const next = [...results, hit];
    setResults(next);
    delayVisible(650, () => {
      setFlash(null);
      if (next.length >= rounds) {
        onResult(next.filter(Boolean).length >= need);
      } else {
        setZoneCenter(22 + Math.random() * 56);
        lockRef.current = false;
      }
    });
  };

  return (
    <div className="flex w-full flex-col items-center gap-5 px-2">
      <RoundDots results={results} total={rounds} />
      <div className="relative h-16 w-full max-w-sm rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--paper)]">
        <div
          className="absolute top-0 h-full rounded-[13px] bg-[var(--sun)]"
          style={{ left: `${zoneCenter - zone / 2}%`, width: `${zone}%` }}
        />
        <div
          className="absolute top-[-6px] h-[68px] w-[10px] rounded-full border-[3px] border-[var(--ink)]"
          style={{
            left: `calc(${pos}% - 5px)`,
            background: flash === null ? "var(--sky)" : flash ? "var(--leaf)" : "var(--coral)",
          }}
        />
      </div>
      <p className="text-sm font-bold" role="status">
        {flash === null ? "光る帯の中で押そう" : flash ? "ナイス！ 風に乗った" : "あちゃー、ずれた"}
      </p>
      <button
        type="button"
        onClick={tap}
        className="min-h-16 w-full max-w-sm rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--coral)] text-lg font-extrabold text-[var(--paper)]"
      >
        はばたく
      </button>
    </div>
  );
}

// ---------- 記憶（2島目） ----------
function MemoryGame({ onResult }: { onResult: (s: boolean) => void }) {
  const [seq] = useState<number[]>(() =>
    Array.from({ length: 5 }, () => Math.floor(Math.random() * 6)),
  );
  const [phase, setPhase] = useState<"show" | "input">("show");
  const [lit, setLit] = useState(-1);
  const [step, setStep] = useState(0);
  const [mistakes, setMistakes] = useState(0);
  const [message, setMessage] = useState("星が光る順番を覚えてね");
  // 判定が決まった後・見せ直しの待ち時間に高速タップで二重判定しない
  const lockRef = useRef(false);
  const timersRef = useRef<(() => void)[]>([]);

  const showSeq = useCallback(() => {
    timersRef.current.forEach((cancel) => cancel());
    timersRef.current = [];
    lockRef.current = true;
    setPhase("show");
    setStep(0);
    seq.forEach((s, i) => {
      timersRef.current.push(delayVisible(500 + i * 700, () => setLit(s)));
      timersRef.current.push(delayVisible(500 + i * 700 + 450, () => setLit(-1)));
    });
    timersRef.current.push(
      delayVisible(500 + seq.length * 700, () => {
        lockRef.current = false;
        setPhase("input");
        setMessage("同じ順番に押してみよう");
      }),
    );
  }, [seq]);

  useEffect(() => {
    showSeq();
    const timers = timersRef.current;
    return () => timers.forEach((cancel) => cancel());
  }, [showSeq]);

  const tap = (i: number) => {
    if (phase !== "input" || lockRef.current) return;
    setLit(i);
    timersRef.current.push(delayVisible(220, () => setLit(-1)));
    if (i === seq[step]) {
      const next = step + 1;
      setStep(next);
      if (next >= seq.length) {
        lockRef.current = true;
        setMessage("全部そろった！");
        timersRef.current.push(delayVisible(600, () => onResult(true)));
      }
    } else if (mistakes === 0) {
      lockRef.current = true;
      setMistakes(1);
      setMessage("あれ？ もう一度見せてあげる");
      timersRef.current.push(delayVisible(800, showSeq));
    } else {
      lockRef.current = true;
      setMessage("星が散っちゃった…");
      timersRef.current.push(delayVisible(700, () => onResult(false)));
    }
  };

  return (
    <div className="flex flex-col items-center gap-4">
      <p className="text-sm font-bold" role="status">{message}</p>
      <div className="grid grid-cols-3 gap-3">
        {Array.from({ length: 6 }, (_, i) => (
          <button
            key={i}
            type="button"
            aria-label={`星${i + 1}`}
            onClick={() => tap(i)}
            className="flex h-[min(5rem,16dvh)] w-[min(5rem,26vw)] items-center justify-center rounded-[16px] border-[3px] border-[var(--ink)]"
            style={{ background: lit === i ? "var(--sun)" : "var(--ink)" }}
          >
            <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
              <path d="M20 3 L24 15 L37 16 L27 24 L30 37 L20 29 L10 37 L13 24 L3 16 L16 15 Z"
                fill={lit === i ? "#fff6e5" : "#ffc93c"} stroke={INK} strokeWidth="2" strokeLinejoin="round" />
            </svg>
          </button>
        ))}
      </div>
      <p className="text-xs font-bold opacity-70">
        {phase === "show" ? "見てるだけ…" : `${step} / ${seq.length} 個そろった`}
      </p>
    </div>
  );
}

// ---------- 推理（3島目） ----------
interface DeductionCase {
  situation: string;
  suspects: { who: SpeakerId; name: string; statement: string }[];
  answer: number;
  explain: string;
}
const DEDUCTION: DeductionCase[] = [
  {
    situation: "クッキーを食べたのは誰？ うそつきは1人だけ、犯人も1人だけ。",
    suspects: [
      { who: "mimi", name: "ミミ", statement: "ポンが食べたよ" },
      { who: "pon", name: "ポン", statement: "ぼくは食べてない" },
      { who: "ho", name: "ホー博士", statement: "ミミは食べてない" },
    ],
    answer: 1,
    explain: "ポンがうそつきなら、ミミと博士の証言は両方ほんとう。犯人はポンだ。",
  },
  {
    situation: "羽根を隠したのは誰？ うそつきは1人だけ。",
    suspects: [
      { who: "mimi", name: "ミミ", statement: "ポンが隠したよ" },
      { who: "pon", name: "ポン", statement: "博士が隠したよ" },
      { who: "ho", name: "ホー博士", statement: "ポンはうそつきじゃ" },
    ],
    answer: 1,
    explain: "ポンがうそつきなら、ミミと博士の証言が両方ほんとうになる。",
  },
  {
    situation: "星の数を数えた3人。うそつきは1人だけ。",
    suspects: [
      { who: "mimi", name: "ミミ", statement: "星は10個だった" },
      { who: "pon", name: "ポン", statement: "ミミはうそつきだよ" },
      { who: "ho", name: "ホー博士", statement: "星は10個ではない" },
    ],
    answer: 0,
    explain: "ミミがうそつきなら、ポンと博士の証言は両方ほんとう。",
  },
];

function DeductionGame({ onResult }: { onResult: (s: boolean) => void }) {
  const guard = useTapGuard();
  const [idx, setIdx] = useState(0);
  const [score, setScore] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const current = DEDUCTION[idx];
  if (!current) return null;

  const pick = (i: number) => {
    if (picked !== null || guard.blocked()) return;
    guard.arm();
    setPicked(i);
    if (i === current.answer) setScore((s) => s + 1);
  };
  const next = () => {
    if (guard.blocked()) return;
    guard.arm();
    if (idx + 1 >= DEDUCTION.length) onResult(score >= 2);
    else {
      setIdx(idx + 1);
      setPicked(null);
    }
  };

  return (
    <div className="flex w-full max-w-md flex-col gap-3">
      <p className="text-center text-xs font-extrabold">第{idx + 1}問 / 全3問（正解 {score}）</p>
      <p className="rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--paper)] p-3 text-sm font-bold">
        {current.situation}
      </p>
      {current.suspects.map((s, i) => {
        const state =
          picked === null ? "" : i === current.answer ? "正解" : i === picked ? "はずれ" : "";
        return (
          <button
            key={s.name}
            type="button"
            onClick={() => pick(i)}
            aria-label={`${s.name}がうそつき`}
            className="flex min-h-16 items-center gap-3 rounded-[16px] border-[3px] border-[var(--ink)] p-2 text-left"
            style={{
              background:
                picked !== null && i === current.answer
                  ? "var(--sun)"
                  : picked === i
                    ? "var(--coral)"
                    : "var(--paper)",
              color: picked === i && i !== current.answer ? "var(--paper)" : "var(--ink)",
            }}
          >
            <Character who={s.who} size={52} />
            <span className="flex-1">
              <span className="block text-xs font-extrabold">{s.name}</span>
              <span className="block text-sm font-bold">「{s.statement}」</span>
            </span>
            {state && <span className="text-sm font-extrabold">{state}</span>}
          </button>
        );
      })}
      {picked !== null && (
        <div className="anim-rise flex flex-col gap-2">
          <p className="text-sm font-bold" role="status">
            {picked === current.answer ? "正解！" : "残念…"} {current.explain}
          </p>
          <button
            type="button"
            onClick={next}
            className="min-h-14 rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--coral)] text-base font-extrabold text-[var(--paper)]"
          >
            {idx + 1 >= DEDUCTION.length ? "結果を見る" : "次の問題へ"}
          </button>
        </div>
      )}
    </div>
  );
}

// ---------- なぞなぞ（4島目） ----------
const QUIZ = [
  {
    q: "朝は4本足、昼は2本足、夜は3本足。なあに？",
    choices: ["人間", "犬", "鳥"],
    answer: 0,
    hint: "赤ちゃん、大人、お年寄り。杖も数えるよ",
  },
  {
    q: "食べれば食べるほど、大きくなるものは？",
    choices: ["おなか", "穴", "風船"],
    answer: 1,
    hint: "掘れば掘るほど…",
  },
  {
    q: "いつも来るけど、決して着かないものは？",
    choices: ["電車", "手紙", "明日"],
    answer: 2,
    hint: "今日の次にあるもの",
  },
];

function QuizGame({ hasBook, onResult }: { hasBook: boolean; onResult: (s: boolean) => void }) {
  const guard = useTapGuard();
  const [idx, setIdx] = useState(0);
  const [score, setScore] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [showHint, setShowHint] = useState(false);
  const current = QUIZ[idx];
  if (!current) return null;

  const pick = (i: number) => {
    if (picked !== null || guard.blocked()) return;
    guard.arm();
    setPicked(i);
    if (i === current.answer) setScore((s) => s + 1);
  };
  const next = () => {
    if (guard.blocked()) return;
    guard.arm();
    if (idx + 1 >= QUIZ.length) onResult(score >= 2);
    else {
      setIdx(idx + 1);
      setPicked(null);
      setShowHint(false);
    }
  };

  return (
    <div className="flex w-full max-w-md flex-col gap-3">
      <p className="text-center text-xs font-extrabold">第{idx + 1}問 / 全3問（正解 {score}）</p>
      <p className="rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--paper)] p-4 text-base font-extrabold">
        {current.q}
      </p>
      {hasBook && picked === null && (
        <button
          type="button"
          onClick={() => setShowHint(true)}
          className="min-h-11 self-start rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--sun)] px-4 text-sm font-extrabold"
        >
          知恵の本でヒントを見る
        </button>
      )}
      {showHint && <p className="text-sm font-bold">ヒント：{current.hint}</p>}
      {current.choices.map((c, i) => (
        <button
          key={c}
          type="button"
          onClick={() => pick(i)}
          className="min-h-14 rounded-[16px] border-[3px] border-[var(--ink)] text-base font-extrabold"
          style={{
            background:
              picked !== null && i === current.answer
                ? "var(--sun)"
                : picked === i
                  ? "var(--coral)"
                  : "var(--paper)",
            color: picked === i && i !== current.answer ? "var(--paper)" : "var(--ink)",
          }}
        >
          {c}
          {picked !== null && i === current.answer ? "　正解" : picked === i ? "　はずれ" : ""}
        </button>
      ))}
      {picked !== null && (
        <button
          type="button"
          onClick={next}
          className="anim-rise min-h-14 rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--coral)] text-base font-extrabold text-[var(--paper)]"
        >
          {idx + 1 >= QUIZ.length ? "結果を見る" : "次の問題へ"}
        </button>
      )}
    </div>
  );
}

// ---------- キャッチ（5島目） ----------
interface Nut { id: number; x: number; y: number }
function CatchGame({ need, onResult }: { need: number; onResult: (s: boolean) => void }) {
  const [basket, setBasket] = useState(50);
  const [nuts, setNuts] = useState<Nut[]>([]);
  const [caught, setCaught] = useState(0);
  const [timeLeft, setTimeLeft] = useState(20);
  const basketRef = useRef(50);
  const caughtRef = useRef(0);
  const doneRef = useRef(false);

  useEffect(() => {
    let id = 0;
    const spawn = window.setInterval(() => {
      if (isPaused() || doneRef.current) return;
      id += 1;
      setNuts((prev) => [...prev, { id, x: 6 + Math.random() * 88, y: -4 }]);
    }, 650);
    const fall = window.setInterval(() => {
      if (isPaused() || doneRef.current) return;
      setNuts((prev) => {
        const next: Nut[] = [];
        for (const n of prev) {
          const y = n.y + 2.6;
          if (y >= 86 && y <= 96 && Math.abs(n.x - basketRef.current) < 13) {
            caughtRef.current += 1;
            setCaught(caughtRef.current);
            continue;
          }
          if (y > 104) continue;
          next.push({ ...n, y });
        }
        return next;
      });
    }, 50);
    const timer = window.setInterval(() => {
      if (isPaused()) return;
      setTimeLeft((t) => {
        if (t <= 1) {
          window.clearInterval(timer);
          if (!doneRef.current) {
            doneRef.current = true;
            delayVisible(300, () => onResult(caughtRef.current >= need));
          }
          return 0;
        }
        return t - 1;
      });
    }, 1000);
    return () => {
      window.clearInterval(spawn);
      window.clearInterval(fall);
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const move = (delta: number) => {
    const next = Math.max(8, Math.min(92, basketRef.current + delta));
    basketRef.current = next;
    setBasket(next);
  };
  // 長押しで動き続ける。押した直後の click と二重に動かないよう抑える
  const holdRef = useRef<number | null>(null);
  const suppressClickUntilRef = useRef(0);
  const stopHold = () => {
    if (holdRef.current !== null) window.clearInterval(holdRef.current);
    holdRef.current = null;
    // 指を離した直後の click だけ抑え、それ以降の操作は通す
    if (suppressClickUntilRef.current > Date.now() + 350) {
      suppressClickUntilRef.current = Date.now() + 350;
    }
  };
  const startHold = (delta: number) => {
    stopHold();
    suppressClickUntilRef.current = Number.MAX_SAFE_INTEGER;
    move(delta);
    holdRef.current = window.setInterval(() => {
      if (!isPaused()) move(delta);
    }, 140);
  };
  useEffect(() => stopHold, []);
  const moveButtonProps = (delta: number) => ({
    onPointerDown: () => startHold(delta),
    onPointerUp: stopHold,
    onPointerLeave: stopHold,
    onPointerCancel: stopHold,
    onContextMenu: (e: ReactMouseEvent) => e.preventDefault(),
    onClick: () => {
      if (Date.now() < suppressClickUntilRef.current) {
        suppressClickUntilRef.current = 0;
        return;
      }
      move(delta);
    },
  });
  // 空をなぞってもかごがついてくる
  const dragTo = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    const next = Math.max(8, Math.min(92, ((e.clientX - rect.left) / rect.width) * 100));
    basketRef.current = next;
    setBasket(next);
  };

  return (
    <div className="flex w-full max-w-md flex-col gap-3">
      <div className="flex items-center justify-between text-sm font-extrabold">
        <span>受け止めた {caught} / {need} 個</span>
        <span>のこり {timeLeft} 秒</span>
      </div>
      <div className="h-3 overflow-hidden rounded-full border-[3px] border-[var(--ink)] bg-[var(--paper)]">
        <div className="h-full bg-[var(--sun)] transition-all duration-1000" style={{ width: `${(timeLeft / 20) * 100}%` }} />
      </div>
      <div
        className="relative h-[min(18rem,36dvh)] min-h-40 w-full touch-none overflow-hidden rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--sky)]"
        role="img"
        aria-label="木の実が落ちてくる空。なぞるとかごが動く"
        onPointerDown={dragTo}
        onPointerMove={(e) => { if (e.buttons > 0) dragTo(e); }}
      >
        {nuts.map((n) => (
          <svg key={n.id} width="30" height="30" viewBox="0 0 30 30" className="pointer-events-none absolute"
            style={{ left: `calc(${n.x}% - 15px)`, top: `${n.y}%` }} aria-hidden="true">
            <ellipse cx="15" cy="18" rx="9" ry="10" fill="#ffc93c" stroke={INK} strokeWidth="2.4" />
            <path d="M6 12 Q15 4 24 12 L24 15 L6 15 Z" fill="#3fa46a" stroke={INK} strokeWidth="2.4" />
          </svg>
        ))}
        <div className="pointer-events-none absolute bottom-1 transition-all duration-100" style={{ left: `calc(${basket}% - 34px)` }}>
          <svg width="68" height="44" viewBox="0 0 68 44" aria-hidden="true">
            <path d="M6 8 L62 8 L54 40 L14 40 Z" fill="#ff7a59" stroke={INK} strokeWidth="3" strokeLinejoin="round" />
            <path d="M10 20 L58 20 M13 31 L55 31" stroke={INK} strokeWidth="2.4" opacity="0.45" />
          </svg>
        </div>
      </div>
      <div className="flex gap-3">
        <button type="button" aria-label="左へ動く" {...moveButtonProps(-16)}
          className="min-h-16 flex-1 rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--paper)] text-lg font-extrabold">
          ◀ 左へ
        </button>
        <button type="button" aria-label="右へ動く" {...moveButtonProps(16)}
          className="min-h-16 flex-1 rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--paper)] text-lg font-extrabold">
          右へ ▶
        </button>
      </div>
    </div>
  );
}

// ---------- 絵あわせ（6島目） ----------
const PAIR_SYMBOLS = ["star", "feather", "nut", "book", "lantern", "mirror"] as const;
function PairSymbol({ kind }: { kind: (typeof PAIR_SYMBOLS)[number] }) {
  const common = { stroke: INK, strokeWidth: 2.4, strokeLinejoin: "round" as const };
  switch (kind) {
    case "star":
      return <svg width="38" height="38" viewBox="0 0 40 40" aria-hidden="true"><path d="M20 3 L24 15 L37 16 L27 24 L30 37 L20 29 L10 37 L13 24 L3 16 L16 15 Z" fill="#ffc93c" {...common} /></svg>;
    case "feather":
      return <FeatherIcon size={38} />;
    case "nut":
      return <svg width="38" height="38" viewBox="0 0 30 30" aria-hidden="true"><ellipse cx="15" cy="18" rx="9" ry="10" fill="#ffc93c" {...common} /><path d="M6 12 Q15 4 24 12 L24 15 L6 15 Z" fill="#3fa46a" {...common} /></svg>;
    case "book":
      return <svg width="38" height="38" viewBox="0 0 40 40" aria-hidden="true"><rect x="8" y="5" width="24" height="30" rx="4" fill="#ff7a59" {...common} /><path d="M14 5 L14 35" stroke={INK} strokeWidth="2.4" /></svg>;
    case "lantern":
      return <svg width="38" height="38" viewBox="0 0 40 40" aria-hidden="true"><ellipse cx="20" cy="20" rx="13" ry="16" fill="#ff7a59" {...common} /><path d="M9 14 L31 14 M9 26 L31 26" stroke={INK} strokeWidth="2" opacity="0.45" /></svg>;
    case "mirror":
      return <svg width="38" height="38" viewBox="0 0 40 40" aria-hidden="true"><rect x="10" y="3" width="20" height="28" rx="10" fill="#35a7e0" {...common} /><path d="M16 26 L24 10" stroke="#fff6e5" strokeWidth="4" strokeLinecap="round" /></svg>;
  }
}

function PairsGame({ hasMap, onResult }: { hasMap: boolean; onResult: (s: boolean) => void }) {
  const [cards] = useState(() => {
    const deck = [...PAIR_SYMBOLS, ...PAIR_SYMBOLS];
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const a = deck[i]; const b = deck[j];
      if (a && b) { deck[i] = b; deck[j] = a; }
    }
    return deck;
  });
  const [preview, setPreview] = useState(true);
  const [open, setOpen] = useState<number[]>([]);
  const [matched, setMatched] = useState<number[]>([]);
  const [attempts, setAttempts] = useState(0);
  const limit = 16;
  const decidedRef = useRef(false);

  useEffect(() => delayVisible(hasMap ? 3500 : 1800, () => setPreview(false)), [hasMap]);

  const flip = (i: number) => {
    if (preview || decidedRef.current || open.includes(i) || matched.includes(i) || open.length >= 2) return;
    const nextOpen = [...open, i];
    setOpen(nextOpen);
    if (nextOpen.length === 2) {
      const nextAttempts = attempts + 1;
      setAttempts(nextAttempts);
      const [a, b] = nextOpen;
      if (a !== undefined && b !== undefined && cards[a] === cards[b]) {
        const nextMatched = [...matched, a, b];
        setMatched(nextMatched);
        setOpen([]);
        if (nextMatched.length === cards.length) {
          decidedRef.current = true;
          delayVisible(500, () => onResult(nextAttempts <= limit));
        }
      } else {
        delayVisible(750, () => setOpen([]));
        if (nextAttempts >= limit && matched.length < cards.length - 2) {
          decidedRef.current = true;
          delayVisible(900, () => onResult(false));
        }
      }
    }
  };

  return (
    <div className="flex flex-col items-center gap-3">
      <p className="text-sm font-extrabold" role="status">
        {preview
          ? hasMap ? "古い地図のおかげで、長く見られる" : "絵の場所を覚えてね"
          : `めくった回数 ${attempts} / ${limit}　そろった ${matched.length / 2} / 6 組`}
      </p>
      <div className="grid grid-cols-4 gap-2.5">
        {cards.map((kind, i) => {
          const faceUp = preview || open.includes(i) || matched.includes(i);
          return (
            <button
              key={i}
              type="button"
              aria-label={faceUp ? `カード${i + 1}（表）` : `カード${i + 1}をめくる`}
              onClick={() => flip(i)}
              className="flex h-[min(72px,15dvh)] w-[min(72px,20vw)] items-center justify-center rounded-[16px] border-[3px] border-[var(--ink)]"
              style={{ background: matched.includes(i) ? "var(--sun)" : faceUp ? "var(--paper)" : "var(--sky)" }}
            >
              {faceUp ? (
                <PairSymbol kind={kind} />
              ) : (
                <svg width="30" height="30" viewBox="0 0 40 40" aria-hidden="true">
                  <circle cx="20" cy="20" r="13" fill="none" stroke="#fff6e5" strokeWidth="4" />
                  <circle cx="20" cy="20" r="4" fill="#fff6e5" />
                </svg>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---------- 入口 ----------
export function Minigame({
  kind, title, howto, state, onDone, paused = false,
}: {
  kind: GameKind;
  title: string;
  howto: string;
  state: RunState;
  onDone: (success: boolean) => void;
  paused?: boolean;
}) {
  useEffect(() => {
    externallyPaused = paused;
    return () => { externallyPaused = false; };
  }, [paused]);
  const [phase, setPhase] = useState<"ready" | "play" | "result">("ready");
  const [result, setResult] = useState(false);
  const guard = useTapGuard();
  const finishedRef = useRef(false);
  const finish = (success: boolean) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    setResult(success);
    setPhase("result");
  };

  return (
    <div className="h-full overflow-y-auto px-4">
      <div className="flex min-h-full flex-col items-center justify-center gap-4 py-4">
      <h2 className="text-center text-lg font-extrabold">{title}</h2>
      {phase === "ready" && (
        <div className="anim-rise flex max-w-md flex-col items-center gap-4 text-center">
          <p className="rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--paper)] p-4 text-sm font-bold leading-relaxed">
            {howto}
          </p>
          <button
            type="button"
            onClick={() => {
              if (guard.blocked()) return;
              guard.arm();
              setPhase("play");
            }}
            className="min-h-16 w-full rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--coral)] text-lg font-extrabold text-[var(--paper)]"
          >
            スタート
          </button>
        </div>
      )}
      {phase === "play" && kind === "timing1" && (
        <TimingGame rounds={3} need={2} speed={62} zone={30} onResult={finish} />
      )}
      {phase === "play" && kind === "timingFinal" && (
        <TimingGame rounds={5} need={3} speed={95} zone={22} onResult={finish} />
      )}
      {phase === "play" && kind === "memory" && <MemoryGame onResult={finish} />}
      {phase === "play" && kind === "deduction" && <DeductionGame onResult={finish} />}
      {phase === "play" && kind === "quiz" && (
        <QuizGame hasBook={state.items.includes("book")} onResult={finish} />
      )}
      {phase === "play" && kind === "catch" && (
        <CatchGame need={state.items.includes("fue") ? 6 : 8} onResult={finish} />
      )}
      {phase === "play" && kind === "pairs" && (
        <PairsGame hasMap={state.items.includes("map")} onResult={finish} />
      )}
      {phase === "result" && <ResultBanner success={result} onDone={onDone} />}
      </div>
    </div>
  );
}
