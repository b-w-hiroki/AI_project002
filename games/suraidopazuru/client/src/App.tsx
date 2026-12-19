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
      {/* しっぽ */}
      <g fill={v.body} stroke={INK} strokeWidth="5" strokeLinejoin="round">
        <path d="M96 196 L34 232 L52 196 L30 178 L92 168 Z" />
      </g>
      {/* 体 */}
      <ellipse cx="152" cy="182" rx="72" ry="64" fill={v.body} stroke={INK} strokeWidth="6" />
      {/* おなか */}
      <ellipse cx="176" cy="204" rx="42" ry="40" fill={PAPER} stroke={INK} strokeWidth="5" />
      {/* 羽 */}
      <path d="M118 158 Q84 196 116 228 Q146 214 142 178 Q136 156 118 158 Z" fill={v.wing} stroke={INK} strokeWidth="5" strokeLinejoin="round" />
      {/* 頭 */}
      <circle cx="196" cy="104" r="52" fill={v.body} stroke={INK} strokeWidth="6" />
      {/* ほっぺ */}
      <circle cx="222" cy="126" r="13" fill={CORAL} />
      {/* 目 */}
      <circle cx="208" cy="98" r="8" fill={INK} />
      <circle cx="211" cy="95" r="3" fill={PAPER} />
      {/* くちばし */}
      <path d="M244 104 L282 118 L244 134 Q236 118 244 104 Z" fill={YELLOW} stroke={INK} strokeWidth="5" strokeLinejoin="round" />
      {/* あたまの羽 */}
      <path d="M186 56 Q178 28 152 22 Q172 44 170 60 Z" fill={v.body} stroke={INK} strokeWidth="5" strokeLinejoin="round" />
      <path d="M204 54 Q208 26 232 16 Q224 42 220 58 Z" fill={v.body} stroke={INK} strokeWidth="5" strokeLinejoin="round" />
      {/* 枝 */}
      <path d="M8 272 Q150 252 292 268" fill="none" stroke={INK} strokeWidth="11" strokeLinecap="round" />
      {/* 足 */}
      <path d="M150 240 L148 260 M146 260 L136 268 M148 260 L158 268" stroke={YELLOW} strokeWidth="7" strokeLinecap="round" fill="none" />
      <path d="M192 242 L192 260 M192 260 L182 268 M192 260 L202 268" stroke={YELLOW} strokeWidth="7" strokeLinecap="round" fill="none" />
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
