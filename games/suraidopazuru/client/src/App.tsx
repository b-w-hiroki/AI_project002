import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen, SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";

/* ---------- 青い鳥の絵（6色・太い輪郭） ---------- */
const INK = "#1b2a4a";
const PAPER = "#fff6e5";
const BLUE = "#2e7cd6";
const SKY = "#8ecdf0";
const YELLOW = "#ffc93c";
const CORAL = "#ff6b4a";

/* 日替わりの絵: 同じ鳥、空と色と天気が日で変わる（7種を日付で決定的に選ぶ） */
type ArtVariant = {
  name: string;
  sky: string;
  body: string;
  wing: string;
  deco: "sun" | "sunset" | "night" | "sakura" | "rain" | "snow" | "rainbow";
};
const VARIANTS: ArtVariant[] = [
  { name: "あさひ", sky: SKY, body: BLUE, wing: SKY, deco: "sun" },
  { name: "ゆうやけ", sky: "#ffb27d", body: "#7a5fd0", wing: "#c9b8f2", deco: "sunset" },
  { name: "よる", sky: "#2b3a67", body: "#4a7dd6", wing: "#8ecdf0", deco: "night" },
  { name: "さくら", sky: "#ffd9e8", body: BLUE, wing: "#ffc2da", deco: "sakura" },
  { name: "あめ", sky: "#a8c8d8", body: "#2e7cd6", wing: "#cfe6f2", deco: "rain" },
  { name: "ゆき", sky: "#dceef7", body: "#5aa7e8", wing: "#ffffff", deco: "snow" },
  { name: "にじ", sky: "#bfe8ff", body: BLUE, wing: SKY, deco: "rainbow" },
];
function dailyVariantIndex(y: number, m: number, d: number): number {
  const days = Math.floor(Date.UTC(y, m, d) / 86_400_000);
  return ((days % VARIANTS.length) + VARIANTS.length) % VARIANTS.length;
}
const NOW = new Date();
const TODAY: ArtVariant =
  VARIANTS[dailyVariantIndex(NOW.getFullYear(), NOW.getMonth(), NOW.getDate())] ?? VARIANTS[0]!;

/* あおまる基準v2（ゲーム色#3f9fd8）透過PNG base64埋め込み。外部リクエストなし */
const AOMARU_SIDE = "data:image/png;base64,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";
function BirdArt({ viewBox, variant = TODAY }: { viewBox: string; variant?: ArtVariant }) {
  const v = variant;
  return (
    <svg viewBox={viewBox} className="pointer-events-none block h-full w-full" aria-hidden="true" preserveAspectRatio="none">
      {/* 空 */}
      <rect x="0" y="0" width="300" height="300" fill={v.sky} />
      {v.deco === "rainbow" && (
        <g fill="none" strokeWidth="13">
          <path d="M-10 300 A170 170 0 0 1 310 300" stroke={CORAL} />
          <path d="M8 300 A152 152 0 0 1 292 300" stroke={YELLOW} />
          <path d="M26 300 A134 134 0 0 1 274 300" stroke="#5fbf77" />
          <path d="M44 300 A116 116 0 0 1 256 300" stroke={BLUE} />
        </g>
      )}
      {v.deco === "night" ? (
        <g>
          <path d="M272 18 A30 30 0 1 0 272 78 A24 24 0 1 1 272 18 Z" fill={YELLOW} stroke={INK} strokeWidth="5" strokeLinejoin="round" />
          {[
            [30, 90], [70, 130], [250, 140], [20, 160], [120, 30], [160, 70], [285, 190],
          ].map(([x, y]) => (
            <path key={`${x}-${y}`} d={`M${x} ${y! - 9} L${x! + 3} ${y! - 3} L${x! + 9} ${y} L${x! + 3} ${y! + 3} L${x} ${y! + 9} L${x! - 3} ${y! + 3} L${x! - 9} ${y} L${x! - 3} ${y! - 3} Z`} fill={PAPER} />
          ))}
        </g>
      ) : (
        <circle cx="258" cy={v.deco === "sunset" ? 78 : 42} r={v.deco === "sunset" ? 34 : 26} fill={v.deco === "sunset" ? CORAL : YELLOW} stroke={INK} strokeWidth="5" />
      )}
      {v.deco === "rain" && (
        <g stroke={BLUE} strokeWidth="6" strokeLinecap="round">
          {[24, 64, 104, 204, 244, 284].map((x) => (
            <path key={x} d={`M${x} 96 l-10 26 M${x + 14} 150 l-10 26`} />
          ))}
        </g>
      )}
      {v.deco === "snow" && (
        <g fill="#ffffff">
          {[
            [28, 96, 7], [76, 140, 6], [240, 120, 7], [282, 176, 6], [36, 196, 6], [128, 36, 6], [196, 60, 5],
          ].map(([x, y, r]) => (
            <circle key={`${x}-${y}`} cx={x} cy={y} r={r} />
          ))}
        </g>
      )}
      {v.deco === "sakura" && (
        <g fill="#ff9ec4" stroke={INK} strokeWidth="3">
          {[
            [34, 104], [84, 150], [248, 128], [280, 196], [44, 206], [140, 34],
          ].map(([x, y]) => (
            <ellipse key={`${x}-${y}`} cx={x} cy={y} rx="11" ry="7" transform={`rotate(-30 ${x} ${y})`} />
          ))}
        </g>
      )}
      {/* 雲 */}
      <g fill={PAPER} stroke={INK} strokeWidth="5">
        <ellipse cx="52" cy="46" rx="34" ry="17" />
        <ellipse cx="82" cy="36" rx="24" ry="15" />
        <ellipse cx="228" cy="104" rx="26" ry="13" />
      </g>
      <image href={AOMARU_SIDE} x="68" y="34" width="204" height="221" />
      {/* 枝 */}
      <path d="M8 272 Q150 252 292 268" fill="none" stroke={INK} strokeWidth="11" strokeLinecap="round" />
      {/* 花 */}
      <g stroke={INK} strokeWidth="4">
        <circle cx="38" cy="252" r="10" fill={CORAL} />
        <circle cx="38" cy="252" r="4" fill={YELLOW} stroke="none" />
        <circle cx="266" cy="246" r="10" fill={CORAL} />
        <circle cx="266" cy="246" r="4" fill={YELLOW} stroke="none" />
        <circle cx="70" cy="282" r="8" fill={YELLOW} />
        <circle cx="238" cy="284" r="8" fill={YELLOW} />
      </g>
    </svg>
  );
}

/* ---------- パズルロジック ---------- */
const SOLVED = [0, 1, 2, 3, 4, 5, 6, 7, 8]; // 8 = 空きマス（右下）
const EMPTY = 8;

function neighbors(pos: number): number[] {
  const r = Math.floor(pos / 3);
  const c = pos % 3;
  const out: number[] = [];
  if (r > 0) out.push(pos - 3);
  if (r < 2) out.push(pos + 3);
  if (c > 0) out.push(pos - 1);
  if (c < 2) out.push(pos + 1);
  return out;
}

function shuffleBoard(moveCount: number): number[] {
  for (let attempt = 0; attempt < 60; attempt++) {
    const board = [...SOLVED];
    let emptyPos = 8;
    let prev = -1;
    for (let i = 0; i < moveCount; i++) {
      const cands = neighbors(emptyPos).filter((p) => p !== prev);
      const pick = cands[Math.floor(Math.random() * cands.length)] ?? emptyPos;
      const tmp = board[emptyPos] ?? EMPTY;
      board[emptyPos] = board[pick] ?? EMPTY;
      board[pick] = tmp;
      prev = emptyPos;
      emptyPos = pick;
    }
    const correct = board.filter((v, i) => v === i).length;
    if (correct <= 3 && board.some((v, i) => v !== i)) return board;
  }
  return [1, 2, 5, 3, 4, 8, 6, 7, 0];
}

/** pos のタイルを空きマスへ滑らせる。同じ行・列なら間のタイルもまとめて動く */
function slide(board: number[], pos: number): number[] | null {
  const emptyPos = board.indexOf(EMPTY);
  if (pos === emptyPos) return null;
  const r = Math.floor(pos / 3);
  const c = pos % 3;
  const er = Math.floor(emptyPos / 3);
  const ec = emptyPos % 3;
  if (r !== er && c !== ec) return null;
  const next = [...board];
  const step = r === er ? Math.sign(ec - c) : Math.sign(er - r) * 3;
  let cur = emptyPos;
  while (cur !== pos) {
    const from = cur - step;
    next[cur] = next[from] ?? EMPTY;
    cur = from;
  }
  next[pos] = EMPTY;
  return next;
}

function isSolved(board: number[]): boolean {
  return board.every((v, i) => v === i);
}

type Rank = "S" | "A" | "B" | "C" | "D";
function rankOf(score: number): Rank {
  if (score >= 6000) return "S";
  if (score >= 4000) return "A";
  if (score >= 2500) return "B";
  if (score >= 1200) return "C";
  return "D";
}

/* ---------- 自己テスト ---------- */
function runSelfTests(): boolean {
  const checks: boolean[] = [];
  // シャッフルは常に解ける（完成形から動かすため偶置換）＆未完成
  for (let i = 0; i < 30; i++) {
    const b = shuffleBoard(24);
    const tiles = b.filter((v) => v !== EMPTY);
    let inv = 0;
    for (let a = 0; a < tiles.length; a++)
      for (let c = a + 1; c < tiles.length; c++)
        if ((tiles[a] ?? 0) > (tiles[c] ?? 0)) inv++;
    checks.push(inv % 2 === 0 && !isSolved(b) && new Set(b).size === 9);
  }
  // スライド: 隣接・同列まとめ・無関係は不可
  checks.push(slide([...SOLVED], 7)?.[8] === 7);
  checks.push(slide([...SOLVED], 5)?.[8] === 5);
  const multi = slide([0, 1, 2, 3, 4, 5, 8, 6, 7], 8);
  checks.push(multi !== null && multi[6] === 6 && multi[7] === 7 && multi[8] === EMPTY);
  checks.push(slide([...SOLVED], 0) === null);
  checks.push(slide([...SOLVED], 8) === null);
  // ランク境界
  checks.push(rankOf(6000) === "S" && rankOf(5999) === "A" && rankOf(0) === "D");
  // 日替わり絵: 同じ日は同じ絵、7日で7種すべて
  const week = new Set(Array.from({ length: 7 }, (_, i) => dailyVariantIndex(2026, 11, 14 + i)));
  checks.push(week.size === 7 && dailyVariantIndex(2026, 11, 16) === dailyVariantIndex(2026, 11, 16));
  return checks.every(Boolean);
}

/* ---------- 音 ---------- */
let audioCtx: AudioContext | null = null;
function beep(freq: number, dur = 0.09, delay = 0) {
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    const t = audioCtx.currentTime + delay;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "triangle";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.16, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + dur);
  } catch {
    /* 音が出なくても遊べる */
  }
}

function buzz(pattern: number | number[]) {
  try { navigator.vibrate?.(pattern); } catch { /* 非対応でも遊べる */ }
}

/* ---------- 画面 ---------- */
type Phase = "title" | "play" | "result";

type FloatScore = { id: number; pos: number; text: string };

export function App() {
  const queryClient = useQueryClient();
  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const saveScore = useMutation({
    mutationFn: (args: { score: number; completed: number; moves: number; rank: Rank }) =>
      api.saveScore(args),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["best"] }),
    onError: () => {},
  });

  const [phase, setPhase] = useState<Phase>("title");
  const [board, setBoard] = useState<number[]>([...SOLVED]);
  const [score, setScore] = useState(0);
  const [moves, setMoves] = useState(0);
  const [completed, setCompleted] = useState(0);
  const [timeLeft, setTimeLeft] = useState(60);
  const [feverLeft, setFeverLeft] = useState(0);
  const [banner, setBanner] = useState<string | null>(null);
  const [floats, setFloats] = useState<FloatScore[]>([]);
  const [justCorrect, setJustCorrect] = useState<number[]>([]);
  const [invalidPos, setInvalidPos] = useState<number | null>(null);
  const [newBest, setNewBest] = useState(false);
  const [paused, setPaused] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [selfTestOk, setSelfTestOk] = useState<boolean | null>(null);

  const endAtRef = useRef(0);
  const feverEndRef = useRef(0);
  const lockRef = useRef(false);
  const stateRef = useRef({ score: 0, moves: 0, completed: 0 });
  const floatId = useRef(0);
  // 高速タップ／マルチタッチでも手が消えないよう、盤面と連続数は ref を正とする
  const boardRef = useRef<number[]>([...SOLVED]);
  const streakRef = useRef(0);
  const finishedRef = useRef(false);
  const sessionRef = useRef(0);
  const phaseRef = useRef<Phase>("title");
  const pausedRef = useRef(false);
  const pauseStartRef = useRef(0);
  const reshuffleTimerRef = useRef<number | null>(null);
  const reshuffleAtRef = useRef(0);
  const reshuffleRemainingRef = useRef(0);
  const reshuffleArgsRef = useRef<{ session: number; completed: number } | null>(null);
  const lastTickRef = useRef(99);
  const lastPayloadRef = useRef<{ score: number; completed: number; moves: number; rank: Rank } | null>(null);
  // 指の追跡: 主指だけが判定し、二本目は主指が離れたら引き継ぐ
  const pointersRef = useRef(
    new Map<
      number,
      {
        x: number;
        y: number;
        anchorX: number;
        anchorY: number;
        downAt: number;
        downPos: number;
        consumed: boolean;
        invalidTap: boolean;
      }
    >(),
  );
  const activePointerRef = useRef<number | null>(null);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    const ok = runSelfTests();
    setSelfTestOk(ok);
    if (!ok) console.error("self-test failed");
  }, []);

  const attemptSave = (
    payload: { score: number; completed: number; moves: number; rank: Rank },
    session: number,
  ) => {
    setSaveState("saving");
    saveScore.mutate(payload, {
      onSuccess: (r) => {
        if (session !== sessionRef.current) return;
        setSaveState("saved");
        setNewBest(r.isNewBest);
      },
      onError: () => {
        if (session !== sessionRef.current) return;
        setSaveState("error");
      },
    });
  };

  const finish = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    const { score: s, moves: m, completed: c } = stateRef.current;
    setPhase("result");
    beep(523, 0.14);
    beep(659, 0.14, 0.14);
    beep(784, 0.22, 0.28);
    const payload = { score: s, completed: c, moves: m, rank: rankOf(s) };
    lastPayloadRef.current = payload;
    attemptSave(payload, sessionRef.current);
    // saveScore / attemptSave は安定参照として扱う
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 完成後の次盤面。セッションが変わっていたら触らない */
  const scheduleReshuffle = useCallback((delayMs: number, session: number, completedCount: number) => {
    if (reshuffleTimerRef.current !== null) window.clearTimeout(reshuffleTimerRef.current);
    reshuffleArgsRef.current = { session, completed: completedCount };
    reshuffleRemainingRef.current = delayMs;
    reshuffleAtRef.current = Date.now() + delayMs;
    reshuffleTimerRef.current = window.setTimeout(() => {
      reshuffleTimerRef.current = null;
      if (session !== sessionRef.current) return; // やめた／再スタート後は触らない
      if (pausedRef.current) {
        reshuffleRemainingRef.current = 0; // 再開時に張り直す
        return;
      }
      reshuffleArgsRef.current = null;
      if (Date.now() >= endAtRef.current) return;
      const shuffled = shuffleBoard(completedCount <= 1 ? 26 : Math.min(58, 40 + (completedCount - 2) * 6));
      boardRef.current = shuffled;
      setBoard(shuffled);
      lockRef.current = false;
      const label = `${completedCount + 1}まいめ`;
      setBanner(label);
      window.setTimeout(() => setBanner((b) => (b === label ? null : b)), 700);
    }, delayMs);
  }, []);

  const clearReshuffle = useCallback(() => {
    if (reshuffleTimerRef.current !== null) window.clearTimeout(reshuffleTimerRef.current);
    reshuffleTimerRef.current = null;
    reshuffleArgsRef.current = null;
  }, []);

  /** 一時停止: 残り時間・フィーバー・次盤面までの時間をすべて凍らせる */
  const pauseGame = useCallback(() => {
    if (phaseRef.current !== "play" || finishedRef.current || pausedRef.current) return;
    const now = Date.now();
    const remainMs = endAtRef.current - now;
    if (remainMs <= 0) {
      finish();
      return;
    }
    pausedRef.current = true;
    pauseStartRef.current = now;
    setPaused(true);
    setTimeLeft(remainMs / 1000);
    setFeverLeft(Math.max(0, (feverEndRef.current - now) / 1000));
    if (reshuffleTimerRef.current !== null) {
      window.clearTimeout(reshuffleTimerRef.current);
      reshuffleTimerRef.current = null;
      reshuffleRemainingRef.current = Math.max(0, reshuffleAtRef.current - now);
    }
  }, [finish]);

  const resumeGame = useCallback(() => {
    if (!pausedRef.current) return;
    const now = Date.now();
    const delta = now - pauseStartRef.current;
    endAtRef.current += delta;
    if (feverEndRef.current > pauseStartRef.current) feverEndRef.current += delta;
    pausedRef.current = false;
    setPaused(false);
    const args = reshuffleArgsRef.current;
    if (args && lockRef.current) {
      scheduleReshuffle(reshuffleRemainingRef.current, args.session, args.completed);
    }
    beep(880, 0.08);
  }, [scheduleReshuffle]);

  // タブ非表示・アプリ切替で自動一時停止（戻っても勝手に再開しない）
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) pauseGame();
    };
    const onPageHide = () => pauseGame();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [pauseGame]);

  useEffect(() => {
    if (phase !== "play" || paused) return;
    const iv = setInterval(() => {
      const remain = Math.max(0, (endAtRef.current - Date.now()) / 1000);
      setTimeLeft(remain);
      setFeverLeft(Math.max(0, (feverEndRef.current - Date.now()) / 1000));
      const ceil = Math.ceil(remain);
      if (ceil <= 10 && ceil >= 1 && ceil !== lastTickRef.current) {
        lastTickRef.current = ceil;
        beep(1046, 0.07);
        buzz(10);
      }
      if (remain <= 0) {
        clearInterval(iv);
        finish();
      }
    }, 100);
    return () => clearInterval(iv);
  }, [phase, paused, finish]);

  const start = () => {
    sessionRef.current += 1;
    clearReshuffle();
    pointersRef.current.clear();
    activePointerRef.current = null;
    pausedRef.current = false;
    setPaused(false);
    setSaveState("idle");
    stateRef.current = { score: 0, moves: 0, completed: 0 };
    setScore(0);
    setMoves(0);
    setCompleted(0);
    streakRef.current = 0;
    finishedRef.current = false;
    setBanner(null);
    setFloats([]);
    setJustCorrect([]);
    setInvalidPos(null);
    setNewBest(false);
    lockRef.current = false;
    feverEndRef.current = 0;
    setFeverLeft(0);
    const first = shuffleBoard(12);
    boardRef.current = first;
    setBoard(first);
    lastTickRef.current = 99;
    endAtRef.current = Date.now() + 60_000;
    setTimeLeft(60);
    setPhase("play");
    beep(659, 0.1);
    beep(880, 0.14, 0.1);
  };

  const showBanner = useCallback((text: string, ms = 1000) => {
    setBanner(text);
    window.setTimeout(() => setBanner((b) => (b === text ? null : b)), ms);
  }, []);

  const tapTile = useCallback((pos: number) => {
    if (lockRef.current || finishedRef.current || pausedRef.current) return;
    const current = boardRef.current;
    const next = slide(current, pos);
    if (!next) {
      beep(196, 0.06);
      buzz(18);
      setInvalidPos(pos);
      window.setTimeout(() => setInvalidPos((p) => (p === pos ? null : p)), 300);
      return;
    }
    beep(440 + Math.min(8, streakRef.current) * 45, 0.05);
    buzz(6);
    const newly = next
      .map((v, i) => (v === i && current[i] !== i && v !== EMPTY ? i : -1))
      .filter((i) => i >= 0);
    const fever = Date.now() < feverEndRef.current;
    let gained = 0;
    if (newly.length > 0) {
      gained = newly.length * 100 * (fever ? 2 : 1);
      const newStreak = streakRef.current + 1;
      streakRef.current = newStreak;
      beep(880, 0.09);
      beep(1175, 0.1, 0.07);
      setJustCorrect(newly);
      window.setTimeout(() => setJustCorrect([]), 450);
      const id = ++floatId.current;
      setFloats((f) => [...f, { id, pos: newly[0] ?? pos, text: `+${gained}` }]);
      window.setTimeout(() => setFloats((f) => f.filter((x) => x.id !== id)), 850);
      if (newStreak >= 4 && !fever) {
        feverEndRef.current = Date.now() + 8000;
        setFeverLeft(8);
        streakRef.current = 0;
        showBanner("フィーバー ×2", 1100);
        beep(784, 0.1);
        beep(988, 0.1, 0.09);
        beep(1319, 0.16, 0.18);
      }
    } else {
      streakRef.current = 0;
    }

    const newMoves = stateRef.current.moves + 1;
    stateRef.current.moves = newMoves;
    setMoves(newMoves);
    boardRef.current = next;
    setBoard(next);

    if (isSolved(next)) {
      const bonus = 800 + stateRef.current.completed * 200;
      gained += bonus * (fever ? 2 : 1);
      const newCompleted = stateRef.current.completed + 1;
      stateRef.current.completed = newCompleted;
      setCompleted(newCompleted);
      endAtRef.current += 5000;
      lastTickRef.current = 99;
      lockRef.current = true;
      showBanner("かんせい！ +5びょう", 1200);
      buzz([30, 50, 30]);
      const bid = ++floatId.current;
      setFloats((f) => [...f, { id: bid, pos: 4, text: `+${bonus * (fever ? 2 : 1)}` }]);
      window.setTimeout(() => setFloats((f) => f.filter((x) => x.id !== bid)), 1100);
      beep(659, 0.12);
      beep(880, 0.12, 0.11);
      beep(1109, 0.2, 0.22);
      scheduleReshuffle(1250, sessionRef.current, newCompleted);
    }

    if (gained > 0) {
      stateRef.current.score += gained;
      setScore(stateRef.current.score);
    }
  }, [showBanner, scheduleReshuffle]);

  /** スワイプ／矢印キー: 指定方向へタイルを滑らせる */
  const slideDirection = useCallback(
    (dir: "left" | "right" | "up" | "down") => {
      if (pausedRef.current || finishedRef.current) return;
      const emptyPos = boardRef.current.indexOf(EMPTY);
      const r = Math.floor(emptyPos / 3);
      const c = emptyPos % 3;
      const target =
        dir === "left" && c < 2
          ? emptyPos + 1
          : dir === "right" && c > 0
            ? emptyPos - 1
            : dir === "up" && r < 2
              ? emptyPos + 3
              : dir === "down" && r > 0
                ? emptyPos - 3
                : null;
      if (target === null) {
        beep(196, 0.06);
        return;
      }
      tapTile(target);
    },
    [tapTile],
  );

  useEffect(() => {
    if (phase !== "play") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "p" || e.key === "P") {
        if (pausedRef.current) resumeGame();
        else pauseGame();
        return;
      }
      const dir =
        e.key === "ArrowLeft"
          ? "left"
          : e.key === "ArrowRight"
            ? "right"
            : e.key === "ArrowUp"
              ? "up"
              : e.key === "ArrowDown"
                ? "down"
                : null;
      if (!dir) return;
      e.preventDefault();
      slideDirection(dir);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, slideDirection, pauseGame, resumeGame]);

  /* ---------- 盤面の指操作 ----------
     pointerdown 即判定: 動かせるピースは押した瞬間に滑る（高速タップ・長押しで
     二重に動かない。click はキーボード操作のときだけ使う）。
     動かせないピース／空きマスから始めたら、24px なぞった時点で方向スライド。
     速いフリックは離した時点（12px以上・300ms以内）でも判定する。
     盤外へ指が出ても pointer capture で追い続ける。二本目は主指が離れたら
     その位置を起点に引き継ぐので、置き直し・二本指でも取りこぼさない。 */
  const boardPosAt = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const col = Math.min(2, Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * 3)));
    const row = Math.min(2, Math.max(0, Math.floor(((e.clientY - rect.top) / rect.height) * 3)));
    return row * 3 + col;
  };

  const promoteNextPointer = () => {
    activePointerRef.current = null;
    for (const [id, track] of pointersRef.current) {
      activePointerRef.current = id;
      track.anchorX = track.x;
      track.anchorY = track.y;
      track.downAt = Date.now();
      track.consumed = false;
      track.invalidTap = false;
      break;
    }
  };

  const onBoardPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* capture できなくても盤内では追える */
    }
    if (pointersRef.current.has(e.pointerId)) return;
    const downPos = boardPosAt(e);
    const track = {
      x: e.clientX,
      y: e.clientY,
      anchorX: e.clientX,
      anchorY: e.clientY,
      downAt: Date.now(),
      downPos,
      consumed: false,
      invalidTap: false,
    };
    pointersRef.current.set(e.pointerId, track);
    if (activePointerRef.current !== null) return; // 二本目は待機（誤爆防止）
    activePointerRef.current = e.pointerId;
    if (pausedRef.current || finishedRef.current || lockRef.current) {
      track.consumed = true;
      return;
    }
    const current = boardRef.current;
    const emptyPos = current.indexOf(EMPTY);
    const movable =
      downPos !== emptyPos &&
      (Math.floor(downPos / 3) === Math.floor(emptyPos / 3) || downPos % 3 === emptyPos % 3);
    if (movable) {
      track.consumed = true; // 1ジェスチャ1手。そのままなぞっても二重に動かない
      tapTile(downPos);
    } else if (downPos !== emptyPos) {
      track.invalidTap = true; // なぞればスワイプ、離せば「動かせない」反応
    }
  };

  const onBoardPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const track = pointersRef.current.get(e.pointerId);
    if (!track) return;
    track.x = e.clientX;
    track.y = e.clientY;
    if (e.pointerId !== activePointerRef.current || track.consumed) return;
    if (pausedRef.current || finishedRef.current || lockRef.current) return;
    const dx = e.clientX - track.anchorX;
    const dy = e.clientY - track.anchorY;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
    track.consumed = true;
    track.invalidTap = false;
    slideDirection(Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? "left" : "right") : dy < 0 ? "up" : "down");
  };

  const endPointer = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const track = pointersRef.current.get(e.pointerId);
    if (!track) return;
    pointersRef.current.delete(e.pointerId);
    if (e.pointerId !== activePointerRef.current) return;
    if (!cancelled && !track.consumed && !pausedRef.current && !finishedRef.current && !lockRef.current) {
      const dx = e.clientX - track.anchorX;
      const dy = e.clientY - track.anchorY;
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      if (dist >= 12 && Date.now() - track.downAt <= 300) {
        // 速いフリック（move が粗くても取りこぼさない）
        slideDirection(Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? "left" : "right") : dy < 0 ? "up" : "down");
      } else if (track.invalidTap && dist < 24) {
        beep(196, 0.06);
        setInvalidPos(track.downPos);
        window.setTimeout(
          () => setInvalidPos((p) => (p === track.downPos ? null : p)),
          300,
        );
      }
    }
    promoteNextPointer();
  };

  const quitToTitle = () => {
    sessionRef.current += 1;
    clearReshuffle();
    pointersRef.current.clear();
    activePointerRef.current = null;
    pausedRef.current = false;
    setPaused(false);
    finishedRef.current = true; // タイマーの終了処理を走らせない
    lockRef.current = false;
    setBanner(null);
    setPhase("title");
  };

  const fever = feverLeft > 0;
  const emptyPos = board.indexOf(EMPTY);
  const isMovable = (pos: number) =>
    Math.floor(pos / 3) === Math.floor(emptyPos / 3) || pos % 3 === emptyPos % 3;
  const correctCount = board.filter((v, i) => v === i && v !== EMPTY).length;
  const best = bestQuery.data?.best ?? null;
  const rank = rankOf(score);

  const displayedBest = saveState === "error" ? (best ?? 0) : Math.max(best ?? 0, score);

  return (
    <div style={{ background: PAPER }} data-selftest={selfTestOk ? "ok" : "ng"}>
      <SafeAreaTopScrim backgroundColor={PAPER} />
      <OneScreen maxWidth="430px" className="px-4">
        {phase === "title" && (
          <>
            <div className="pt-4 text-center">
              <h1 className="text-[40px] font-extrabold leading-none tracking-wide" style={{ color: INK }}>
                スライドパズル
              </h1>
              <p className="mt-3">
                <span className="rounded-full px-5 py-1.5 text-[22px] font-extrabold" style={{ background: CORAL, color: PAPER, border: `3px solid ${INK}` }}>
                  完成で +5秒
                </span>
              </p>
              <p className="mt-2 text-[16px] font-bold" style={{ color: INK }}>
                鳥の絵をそろえろ
              </p>
            </div>

            <OneScreen.Fill className="flex items-center justify-center [container-type:size]">
              <div
                className="anim-pop overflow-hidden rounded-[18px]"
                style={{ border: `4px solid ${INK}`, aspectRatio: "1", width: "min(78vw, 320px, 100cqh)" }}
              >
                <BirdArt viewBox="0 0 300 300" />
              </div>
            </OneScreen.Fill>

            <div className="flex items-center justify-center gap-3">
              <span
                className="rounded-full px-4 py-1.5 text-[16px] font-extrabold"
                style={{ background: YELLOW, color: INK, border: `3px solid ${INK}` }}
              >
                60びょう
              </span>
              {best !== null && (
                <span
                  className="rounded-full px-4 py-1.5 text-[16px] font-extrabold"
                  style={{ background: SKY, color: INK, border: `3px solid ${INK}` }}
                >
                  ベスト {best.toLocaleString()}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={start}
              className="mx-auto mt-4 block w-[min(78vw,320px)] rounded-full py-4 text-[26px] font-extrabold active:translate-y-1"
              style={{ background: CORAL, color: PAPER, border: `4px solid ${INK}`, boxShadow: `0 5px 0 ${INK}` }}
            >
              スタート
            </button>
            <p className="pb-4 pt-3 text-center text-[14px] font-bold" style={{ color: INK }}>
              きょうの絵：{TODAY.name}（あしたは別の絵）
            </p>
          </>
        )}

        {phase === "play" && (
          <>
            {/* スコア行 */}
            <div className="flex items-end justify-between pt-3">
              <div>
                <div className="text-[13px] font-extrabold" style={{ color: INK }}>てんすう</div>
                <div className="text-[34px] font-extrabold leading-none" style={{ color: fever ? CORAL : INK }}>
                  {score.toLocaleString()}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="text-right">
                  <div className="text-[13px] font-extrabold" style={{ color: INK }}>かんせい</div>
                  <div className="text-[24px] font-extrabold leading-none" style={{ color: INK }}>
                    {completed}まい
                  </div>
                </div>
                <div
                  className="pointer-events-none w-[54px] overflow-hidden rounded-[10px]"
                  style={{ border: `3px solid ${INK}`, aspectRatio: "1" }}
                  aria-label="完成図"
                  role="img"
                >
                  <BirdArt viewBox="0 0 300 300" />
                </div>
              </div>
            </div>

            {/* 時間バー */}
            <div
              className="mt-3 h-[22px] w-full overflow-hidden rounded-full"
              style={{ border: `3px solid ${INK}`, background: PAPER }}
              role="progressbar"
              aria-label="のこり時間"
              aria-valuenow={Math.min(60, Math.ceil(timeLeft))}
              aria-valuemin={0}
              aria-valuemax={60}
            >
              <div
                className="h-full"
                style={{
                  width: `${Math.min(100, (timeLeft / 60) * 100)}%`,
                  background: timeLeft <= 10 ? CORAL : BLUE,
                  transition: "width 0.1s linear",
                }}
              />
            </div>
            <div className="mt-1 flex items-center justify-between">
              <span className="text-[20px] font-extrabold" style={{ color: timeLeft <= 10 ? CORAL : INK }}>
                のこり {Math.ceil(timeLeft)}びょう
              </span>
              {fever ? (
                <span className="anim-fever text-[18px] font-extrabold" style={{ color: CORAL }}>
                  フィーバー {Math.ceil(feverLeft)}
                </span>
              ) : (
                <span className="text-[15px] font-extrabold" style={{ color: INK }}>
                  そろった {correctCount}/8
                </span>
              )}
            </div>

            {/* 盤面（残りの高さに合わせて縮む） */}
            <OneScreen.Fill className="flex items-center justify-center [container-type:size]">
              <div className="relative" style={{ width: "min(92vw, 398px, 100cqh)" }}>
                <div
                  className="relative w-full overflow-hidden rounded-[18px]"
                  style={{
                    border: `4px solid ${fever || timeLeft <= 10 ? CORAL : INK}`,
                    background: INK,
                    aspectRatio: "1",
                    touchAction: "none",
                  }}
                  onPointerDown={onBoardPointerDown}
                  onPointerMove={onBoardPointerMove}
                  onPointerUp={(e) => endPointer(e, false)}
                  onPointerCancel={(e) => endPointer(e, true)}
                  onLostPointerCapture={(e) => endPointer(e, true)}
                  onContextMenu={(e) => e.preventDefault()}
                >
                  {board.map((value, pos) =>
                    value === EMPTY ? null : (
                      <button
                        key={value}
                        type="button"
                        aria-label={`ピース${value + 1}${value === pos ? "（そろってる）" : ""}${isMovable(pos) ? "（うごかせる）" : ""}`}
                        onClick={(e) => {
                          // 指・マウスは pointerdown で判定済み。click はキーボード操作だけ
                          if (e.detail === 0) tapTile(pos);
                        }}
                        className={`absolute p-0 ${invalidPos === pos ? "anim-shake" : ""}`}
                        style={{
                          width: "33.333%",
                          height: "33.333%",
                          left: 0,
                          top: 0,
                          transform: `translate(${(pos % 3) * 100}%, ${Math.floor(pos / 3) * 100}%)`,
                          transition: "transform 0.16s ease-out",
                          zIndex: justCorrect.includes(pos) ? 2 : 1,
                          cursor: isMovable(pos) ? "pointer" : "default",
                        }}
                      >
                        <span
                          className="pointer-events-none relative block h-full w-full overflow-hidden"
                          style={{
                            border: `2px solid ${INK}`,
                            outline: justCorrect.includes(pos) ? `4px solid ${YELLOW}` : "none",
                            outlineOffset: "-4px",
                            boxShadow: isMovable(pos)
                              ? `inset 0 0 0 3px rgba(255,246,229,0.55)`
                              : "none",
                          }}
                        >
                          <BirdArt viewBox={`${(value % 3) * 100} ${Math.floor(value / 3) * 100} 100 100`} />
                          {value === pos && (
                            <span className="absolute right-[6%] top-[6%] block h-[13%] w-[13%] rounded-full" style={{ background: YELLOW, border: `2px solid ${INK}` }} />
                          )}
                        </span>
                      </button>
                    ),
                  )}
                  {floats.map((f) => (
                    <span
                      key={f.id}
                      className="anim-float pointer-events-none absolute z-10 text-[26px] font-extrabold"
                      style={{
                        left: `${(f.pos % 3) * 33.333 + 8}%`,
                        top: `${Math.floor(f.pos / 3) * 33.333 + 4}%`,
                        color: CORAL,
                        textShadow: `2px 2px 0 ${PAPER}`,
                      }}
                    >
                      {f.text}
                    </span>
                  ))}
                </div>

                {banner && !paused && (
                  <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
                    <span
                      className="anim-pop rounded-full px-5 py-2.5 text-center text-[21px] font-extrabold leading-snug"
                      style={{ background: YELLOW, color: INK, border: `4px solid ${INK}` }}
                      role="status"
                    >
                      {banner}
                    </span>
                  </div>
                )}

                {paused && (
                  <div
                    className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 rounded-[18px]"
                    style={{ background: "rgba(27,42,74,0.62)" }}
                    role="dialog"
                    aria-label="一時停止中"
                  >
                    <span className="text-[26px] font-extrabold" style={{ color: PAPER }}>
                      いちじていし中
                    </span>
                    <button
                      type="button"
                      onClick={resumeGame}
                      className="rounded-full px-10 py-3 text-[22px] font-extrabold active:translate-y-1"
                      style={{ background: CORAL, color: PAPER, border: `4px solid ${INK}`, boxShadow: `0 5px 0 ${INK}` }}
                    >
                      つづける
                    </button>
                    <button
                      type="button"
                      onClick={quitToTitle}
                      className="rounded-full px-8 py-2 text-[16px] font-extrabold"
                      style={{ background: PAPER, color: INK, border: `3px solid ${INK}` }}
                    >
                      やめる
                    </button>
                  </div>
                )}
              </div>
            </OneScreen.Fill>

            <div className="flex justify-center gap-3 pb-4 pt-3">
              <button
                type="button"
                onClick={start}
                className="rounded-full px-5 py-2 text-[16px] font-extrabold"
                style={{ background: SKY, color: INK, border: `3px solid ${INK}` }}
              >
                やりなおす
              </button>
              <button
                type="button"
                onClick={pauseGame}
                aria-label="一時停止"
                className="rounded-full px-5 py-2 text-[16px] font-extrabold"
                style={{ background: YELLOW, color: INK, border: `3px solid ${INK}` }}
              >
                とめる
              </button>
              <button
                type="button"
                onClick={quitToTitle}
                className="rounded-full px-5 py-2 text-[16px] font-extrabold"
                style={{ background: PAPER, color: INK, border: `3px solid ${INK}` }}
              >
                やめる
              </button>
            </div>
          </>
        )}

        {phase === "result" && (
          <>
            <div className="mt-3 text-center text-[44px] font-extrabold leading-none" style={{ color: INK }}>
              {score.toLocaleString()}
              <span className="ml-1 text-[19px]">てん</span>
              <span className="ml-3 inline-block rounded-full px-3 py-0.5 align-middle text-[19px]" style={{ background: rank === "S" ? YELLOW : SKY, border: `3px solid ${INK}` }}>
                {rank}ランク
              </span>
            </div>
            {newBest && score > 0 && (
              <div className="mt-2 text-center">
                <span className="anim-wiggle inline-block rounded-full px-4 py-1 text-[16px] font-extrabold" style={{ background: CORAL, color: PAPER, border: `3px solid ${INK}` }}>
                  ベストこうしん！
                </span>
              </div>
            )}

            {/* 結果は盤面に残る: 最後の盤面そのまま＋空きマスにランクの印 */}
            <OneScreen.Fill className="flex items-center justify-center [container-type:size]">
              <div className="anim-pop relative overflow-hidden rounded-[18px]" style={{ border: `4px solid ${INK}`, background: INK, aspectRatio: "1", width: "min(92vw, 398px, 100cqh)" }} role="img" aria-label={`最後の盤面、${rank}ランク`}>
                {board.map((value, pos) =>
                  value === EMPTY ? (
                    <span key="empty" className="absolute flex items-center justify-center" style={{ width: "33.333%", height: "33.333%", left: `${(pos % 3) * 33.333}%`, top: `${Math.floor(pos / 3) * 33.333}%`, background: rank === "S" ? YELLOW : SKY }}>
                      <span className="text-[64px] font-extrabold leading-none" style={{ color: INK }}>{rank}</span>
                    </span>
                  ) : (
                    <span key={value} className="absolute block overflow-hidden" style={{ width: "33.333%", height: "33.333%", left: `${(pos % 3) * 33.333}%`, top: `${Math.floor(pos / 3) * 33.333}%`, border: `2px solid ${INK}` }}>
                      <BirdArt viewBox={`${(value % 3) * 100} ${Math.floor(value / 3) * 100} 100 100`} />
                      {value === pos && (
                        <span className="absolute right-[6%] top-[6%] block h-[13%] w-[13%] rounded-full" style={{ background: YELLOW, border: `2px solid ${INK}` }} />
                      )}
                    </span>
                  ),
                )}
              </div>
            </OneScreen.Fill>

            {completed > 0 && (
              <div className="flex items-center justify-center gap-1.5 pb-1" aria-label={`完成した絵 ${completed}まい`}>
                {Array.from({ length: Math.min(completed, 8) }, (_, i) => (
                  <span key={i} className="block h-9 w-9 overflow-hidden rounded-[8px]" style={{ border: `2px solid ${INK}` }}>
                    <BirdArt viewBox="0 0 300 300" />
                  </span>
                ))}
                {completed > 8 && <span className="text-[15px] font-extrabold" style={{ color: INK }}>+{completed - 8}</span>}
              </div>
            )}

            <div className="flex justify-center gap-6 text-center">
              <div>
                <div className="text-[13px] font-extrabold" style={{ color: INK }}>かんせい</div>
                <div className="text-[26px] font-extrabold leading-tight" style={{ color: INK }}>{completed}まい</div>
              </div>
              <div>
                <div className="text-[13px] font-extrabold" style={{ color: INK }}>うごかした</div>
                <div className="text-[26px] font-extrabold leading-tight" style={{ color: INK }}>{moves}かい</div>
              </div>
              <div>
                <div className="text-[13px] font-extrabold" style={{ color: INK }}>ベスト</div>
                <div className="text-[26px] font-extrabold leading-tight" style={{ color: INK }}>
                  {displayedBest.toLocaleString()}
                </div>
              </div>
            </div>

            {saveState === "error" && (
              <div className="mt-4 text-center" role="alert">
                <p className="text-[15px] font-extrabold" style={{ color: CORAL }}>
                  ほぞんできませんでした
                </p>
                <button
                  type="button"
                  disabled={saveState !== "error"}
                  onClick={() => {
                    if (lastPayloadRef.current) attemptSave(lastPayloadRef.current, sessionRef.current);
                  }}
                  className="mt-2 rounded-full px-6 py-2 text-[16px] font-extrabold"
                  style={{ background: YELLOW, color: INK, border: `3px solid ${INK}` }}
                >
                  もういちど ほぞん
                </button>
              </div>
            )}
            {saveState === "saving" && (
              <p className="mt-4 text-center text-[14px] font-bold" style={{ color: INK }} role="status">
                ほぞん中…
              </p>
            )}

            <button
              type="button"
              onClick={start}
              className="mx-auto mt-5 block w-[min(78vw,320px)] rounded-full py-4 text-[24px] font-extrabold active:translate-y-1"
              style={{ background: CORAL, color: PAPER, border: `4px solid ${INK}`, boxShadow: `0 5px 0 ${INK}` }}
            >
              もういちど
            </button>
            <div className="pb-4 pt-3 text-center">
              <button
                type="button"
                onClick={() => setPhase("title")}
                className="rounded-full px-8 py-2.5 text-[17px] font-extrabold"
                style={{ background: PAPER, color: INK, border: `3px solid ${INK}` }}
              >
                タイトルへ
              </button>
            </div>
          </>
        )}
      </OneScreen>
    </div>
  );
}
