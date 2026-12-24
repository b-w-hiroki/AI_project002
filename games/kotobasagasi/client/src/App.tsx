import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";

/* ---------- 固定ステージ ---------- */

type Placement = { word: string; r: number; c: number; dr: number; dc: number };
type Stage = { name: string; filler: string[]; words: Placement[] };

const SIZE = 6;
const GAME_MS = 60_000;
const FEVER_MS = 8_000;

const STAGES: Stage[] = [
  {
    name: "たべもの",
    filler: ["あかさたなは", "まやらわんい", "うえおくけこ", "しすせそたち", "つてとなにぬ", "ねのはひふへ"],
    words: [
      { word: "りんご", r: 0, c: 0, dr: 0, dc: 1 },
      { word: "ばなな", r: 0, c: 5, dr: 1, dc: 0 },
      { word: "すいか", r: 1, c: 1, dr: 1, dc: 1 },
      { word: "おにぎり", r: 4, c: 1, dr: 0, dc: 1 },
      { word: "らーめん", r: 2, c: 0, dr: 1, dc: 0 },
    ],
  },
  {
    name: "どうぶつ",
    filler: ["あいうえおか", "きくけこさし", "すせそたちつ", "てとなにぬね", "のはひふへほ", "まみむめもや"],
    words: [
      { word: "きりん", r: 0, c: 1, dr: 0, dc: 1 },
      { word: "ぱんだ", r: 1, c: 5, dr: 1, dc: 0 },
      { word: "うさぎ", r: 2, c: 0, dr: 1, dc: 1 },
      { word: "くじら", r: 5, c: 1, dr: 0, dc: 1 },
      { word: "ふくろう", r: 2, c: 4, dr: 1, dc: 0 },
    ],
  },
  {
    name: "のりもの",
    filler: ["らりるれろわ", "をんあいうえ", "おかきくけこ", "さしすせそた", "ちつてとなに", "ぬねのはひふ"],
    words: [
      { word: "でんしゃ", r: 0, c: 0, dr: 0, dc: 1 },
      { word: "ひこうき", r: 0, c: 5, dr: 1, dc: 0 },
      { word: "くるま", r: 2, c: 1, dr: 1, dc: 1 },
      { word: "じてんしゃ", r: 5, c: 0, dr: 0, dc: 1 },
      { word: "たくしー", r: 1, c: 0, dr: 1, dc: 0 },
    ],
  },
  {
    name: "そら",
    filler: ["へほまみむめ", "もやゆよらり", "るれろわをん", "あいうえおか", "きくけこさし", "すせそたちつ"],
    words: [
      { word: "たいよう", r: 0, c: 1, dr: 0, dc: 1 },
      { word: "ゆきだるま", r: 1, c: 0, dr: 1, dc: 1 },
      { word: "さくら", r: 0, c: 5, dr: 1, dc: 0 },
      { word: "はなび", r: 5, c: 0, dr: 0, dc: 1 },
      { word: "かみなり", r: 1, c: 3, dr: 1, dc: -1 },
    ],
  },
];

function buildGrid(stage: Stage): { grid: string[][]; conflicts: number } {
  const grid = stage.filler.map((row) => [...row]);
  let conflicts = 0;
  const placed = new Map<string, string>();
  for (const p of stage.words) {
    [...p.word].forEach((ch, i) => {
      const r = p.r + p.dr * i;
      const c = p.c + p.dc * i;
      const key = `${r},${c}`;
      const prev = placed.get(key);
      if (prev !== undefined && prev !== ch) conflicts += 1;
      placed.set(key, ch);
      const row = grid[r];
      if (row) row[c] = ch;
    });
  }
  return { grid, conflicts };
}

type Cell = { r: number; c: number };
const cellKey = (cell: Cell) => `${cell.r},${cell.c}`;

/* ---------- 日替わり盤面 ----------
   日付を種に、ステージ順・盤面の向き（回転／反転）・埋め文字を変える。
   単語の配置そのものは変換で保たれるので、必ず解ける。同日は何度でも同じ盤面。 */

function hashSeed(text: string): number {
  let h = 2166136261;
  for (const ch of text) {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: T[], rand: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}

/** 6×6盤の回転・反転8通り。単語の直線は直線のまま保たれる。 */
const TRANSFORMS: ((r: number, c: number) => [number, number])[] = [
  (r, c) => [r, c],
  (r, c) => [c, SIZE - 1 - r],
  (r, c) => [SIZE - 1 - r, SIZE - 1 - c],
  (r, c) => [SIZE - 1 - c, r],
  (r, c) => [r, SIZE - 1 - c],
  (r, c) => [SIZE - 1 - r, c],
  (r, c) => [c, r],
  (r, c) => [SIZE - 1 - c, SIZE - 1 - r],
];

function dailyStage(stage: Stage, dateKey: string): Stage {
  const rand = mulberry32(hashSeed(`${dateKey}:${stage.name}`));
  const t = TRANSFORMS[Math.floor(rand() * TRANSFORMS.length)]!;
  const { grid } = buildGrid(stage);
  const wordCells = new Set<string>();
  for (const p of stage.words) {
    [...p.word].forEach((_, i) => wordCells.add(`${p.r + p.dr * i},${p.c + p.dc * i}`));
  }
  const fillerGrid: string[][] = Array.from({ length: SIZE }, () => Array<string>(SIZE).fill("あ"));
  const loosePositions: Cell[] = [];
  const looseChars: string[] = [];
  for (let r = 0; r < SIZE; r += 1) {
    for (let c = 0; c < SIZE; c += 1) {
      const [nr, nc] = t(r, c);
      fillerGrid[nr]![nc] = grid[r]![c]!;
      if (!wordCells.has(`${r},${c}`)) {
        loosePositions.push({ r: nr, c: nc });
        looseChars.push(grid[r]![c]!);
      }
    }
  }
  shuffled(looseChars, rand).forEach((ch, i) => {
    const pos = loosePositions[i]!;
    fillerGrid[pos.r]![pos.c] = ch;
  });
  const [or, oc] = t(2, 2);
  const words = stage.words.map((p) => {
    const [r, c] = t(p.r, p.c);
    const [vr, vc] = t(2 + p.dr, 2 + p.dc);
    return { word: p.word, r, c, dr: vr - or, dc: vc - oc };
  });
  return { name: stage.name, filler: fillerGrid.map((row) => row.join("")), words };
}

function dailyStages(dateKey: string): Stage[] {
  const rand = mulberry32(hashSeed(`${dateKey}:order`));
  return shuffled(STAGES, rand).map((stage) => dailyStage(stage, dateKey));
}

/** 日本時間の今日（YYYY-MM-DD）。盤面の日替わり境界は日本時間の0時。 */
function todayKey(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "01";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function addDaysKey(dateKey: string, days: number): string {
  const [y = 2026, m = 1, d = 1] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

function dateLabel(dateKey: string): string {
  const [, m = "1", d = "1"] = dateKey.split("-");
  return `${Number(m)}/${Number(d)}`;
}

/** 始点から終点へ、横・縦・斜めの直線に吸着させたマス列。
 *  横3文字をなぞって1マスずれただけ（dr=1, dc=2）で斜めに化けないよう、
 *  軸方向は比率2倍ちょうどでも吸着し、斜めの長さは指の位置に一番近い長さにする。 */
function lineCells(a: Cell, b: Cell): Cell[] {
  const dr = b.r - a.r;
  const dc = b.c - a.c;
  if (dr === 0 && dc === 0) return [a];
  const adr = Math.abs(dr);
  const adc = Math.abs(dc);
  let stepR = Math.sign(dr);
  let stepC = Math.sign(dc);
  let steps: number;
  if (adr >= adc * 2) {
    stepC = 0;
    steps = adr;
  } else if (adc >= adr * 2) {
    stepR = 0;
    steps = adc;
  } else {
    steps = Math.max(1, Math.round((adr + adc) / 2));
  }
  const cells: Cell[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const r = a.r + stepR * i;
    const c = a.c + stepC * i;
    if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) break;
    cells.push({ r, c });
  }
  return cells;
}

/** 座標を盤の端のマスへ丸める。盤の外で指を離しても、表示中の選択をそのまま判定できる。 */
function clampCell(r: number, c: number): Cell {
  return {
    r: Math.min(SIZE - 1, Math.max(0, r)),
    c: Math.min(SIZE - 1, Math.max(0, c)),
  };
}

/** なぞり途中で指を置き直したとき用: 残りのことばの途中まで合っているか。 */
function isProperPrefix(cells: Cell[], grid: string[][], words: Placement[], found: string[]): boolean {
  if (cells.length < 2) return false;
  const text = cells.map((cell) => grid[cell.r]?.[cell.c] ?? "").join("");
  const reversed = [...text].reverse().join("");
  return words.some(
    (w) =>
      !found.includes(w.word) &&
      [...w.word].length > cells.length &&
      (w.word.startsWith(text) || w.word.startsWith(reversed)),
  );
}

type Rank = "S" | "A" | "B" | "C" | "D";
function rankOf(score: number): Rank {
  if (score >= 7500) return "S";
  if (score >= 5200) return "A";
  if (score >= 3400) return "B";
  if (score >= 1800) return "C";
  return "D";
}

/* フック「長い言葉ほど高得点。なぞる勇気」: 点数は長さで跳ね上がる。
   3もじ300 / 4もじ700 / 5もじ1200。短いのを拾うより、長いのを狙う方が得。 */
function baseScore(word: string): number {
  const len = [...word].length;
  if (len >= 6) return 1800;
  if (len === 5) return 1200;
  if (len === 4) return 700;
  return 300;
}

/* 起伏3波: ①さがす(残り41秒〜) ②のってきた(40〜16秒、4もじ以上+200)
   ③ラスト(15秒〜、4もじ以上+400・3もじ+100、ヒントは使えない=制限性) */
type Wave = 1 | 2 | 3;
function waveOf(timeLeftMs: number): Wave {
  if (timeLeftMs > 40_000) return 1;
  if (timeLeftMs > 15_000) return 2;
  return 3;
}
const canUseHint = (wave: Wave, hintsLeft: number) => wave < 3 && hintsLeft > 0;

function wordScore(word: string, fever: boolean, wave: Wave = 1): number {
  const len = [...word].length;
  let score = baseScore(word);
  if (wave === 2 && len >= 4) score += 200;
  if (wave === 3) score += len >= 4 ? 400 : 100;
  return fever ? score * 2 : score;
}

/* ---------- 自己テスト ---------- */

function runSelfTests(dateKey: string): { total: number; failures: string[] } {
  const failures: string[] = [];
  let total = 0;
  const check = (name: string, ok: boolean) => {
    total += 1;
    if (!ok) failures.push(name);
  };
  const stages = dailyStages(dateKey);
  check("ステージは4面", stages.length === 4);
  check(
    "日替わり: 同日は同じ盤面",
    JSON.stringify(dailyStages(dateKey)) === JSON.stringify(stages),
  );
  check(
    "日替わり: 翌日は違う盤面",
    JSON.stringify(dailyStages(addDaysKey(dateKey, 1))) !== JSON.stringify(stages),
  );
  // 2週間ぶん、どの日も全単語が盤面に読めて衝突がない
  for (let day = 0; day < 14; day += 1) {
    for (const stage of dailyStages(addDaysKey(dateKey, day))) {
      const { grid, conflicts } = buildGrid(stage);
      const readable = stage.words.every(
        (p) =>
          [...p.word].map((_, i) => grid[p.r + p.dr * i]?.[p.c + p.dc * i] ?? "?").join("") ===
          p.word,
      );
      check(`日替わり+${day}日 ${stage.name}: 読める・衝突なし`, readable && conflicts === 0);
    }
  }
  for (const stage of stages) {
    const { grid, conflicts } = buildGrid(stage);
    check(`${stage.name}: 盤面6×6`, grid.length === SIZE && grid.every((row) => row.length === SIZE));
    check(`${stage.name}: 単語5つ`, stage.words.length === 5);
    check(`${stage.name}: 配置の衝突なし`, conflicts === 0);
    check(
      `${stage.name}: 単語の重複なし`,
      new Set(stage.words.map((w) => w.word)).size === stage.words.length,
    );
    for (const p of stage.words) {
      const read = [...p.word]
        .map((_, i) => grid[p.r + p.dr * i]?.[p.c + p.dc * i] ?? "?")
        .join("");
      check(`${stage.name}: 「${p.word}」が盤面に読める`, read === p.word);
      check(`${stage.name}: 「${p.word}」は3〜5文字`, [...p.word].length >= 3 && [...p.word].length <= 5);
    }
  }
  check("なぞり: 横", lineCells({ r: 0, c: 0 }, { r: 0, c: 2 }).length === 3);
  check("なぞり: 縦", lineCells({ r: 0, c: 0 }, { r: 3, c: 0 }).length === 4);
  check("なぞり: 斜め", lineCells({ r: 0, c: 0 }, { r: 2, c: 2 }).length === 3);
  check(
    "なぞり: 斜め左下",
    lineCells({ r: 1, c: 3 }, { r: 4, c: 0 }).map(cellKey).join(" ") === "1,3 2,2 3,1 4,0",
  );
  check("なぞり: 吸着", lineCells({ r: 0, c: 0 }, { r: 1, c: 4 }).every((cell) => cell.r === 0));
  check(
    "なぞり: 横3文字で1マスずれても横",
    lineCells({ r: 0, c: 0 }, { r: 1, c: 2 }).map(cellKey).join(" ") === "0,0 0,1 0,2",
  );
  check(
    "なぞり: 縦3文字で1マスずれても縦",
    lineCells({ r: 0, c: 0 }, { r: 2, c: 1 }).map(cellKey).join(" ") === "0,0 1,0 2,0",
  );
  check(
    "なぞり: 斜めずれは指に近い長さ",
    lineCells({ r: 0, c: 0 }, { r: 3, c: 5 }).length === 5,
  );
  check("ランクS境界", rankOf(7500) === "S" && rankOf(7499) === "A");
  check("ランクA境界", rankOf(5200) === "A" && rankOf(5199) === "B");
  check("ランクB境界", rankOf(3400) === "B" && rankOf(3399) === "C");
  check("ランクC境界", rankOf(1800) === "C" && rankOf(1799) === "D");
  check("得点: 3文字=300", wordScore("りんご", false) === 300);
  check("得点: 4文字=700", wordScore("おにぎり", false) === 700);
  check("得点: 5文字=1200", wordScore("じてんしゃ", false) === 1200);
  check("得点: フィーバー2倍", wordScore("おにぎり", true) === 1400);
  check("波: 境界", waveOf(41_000) === 1 && waveOf(40_000) === 2 && waveOf(16_000) === 2 && waveOf(15_000) === 3);
  check("波2: 4もじ以上+200", wordScore("おにぎり", false, 2) === 900 && wordScore("りんご", false, 2) === 300);
  check("波3: 長いほど+400", wordScore("じてんしゃ", false, 3) === 1600 && wordScore("りんご", false, 3) === 400);
  check("制限: ラストはヒント不可", canUseHint(2, 1) && !canUseHint(3, 2) && !canUseHint(1, 0));
  check("盤外は端に丸める", cellKey(clampCell(-3, 9)) === "0,5" && cellKey(clampCell(9, -1)) === "5,0");
  const first = stages[0]!;
  const firstGrid = buildGrid(first).grid;
  const firstWord = first.words[0]!;
  const firstCells = [...firstWord.word].map((_, i) => ({
    r: firstWord.r + firstWord.dr * i,
    c: firstWord.c + firstWord.dc * i,
  }));
  check(
    "置き直し: 途中まで合えば続きから",
    isProperPrefix(firstCells.slice(0, 2), firstGrid, first.words, []),
  );
  check(
    "置き直し: 完成形は途中扱いしない",
    !isProperPrefix(firstCells, firstGrid, first.words, []),
  );
  return { total, failures };
}

/* ---------- 青い鳥 ---------- */

type Mood = "normal" | "happy" | "fever" | "sad";

/* あおまる基準v2（ゲーム色 #3f9fd8）透過PNGをbase64埋め込み。外部リクエストなし。 */
const AOMARU = {
  side: "data:image/png;base64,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",
} as const;

function Bird({ mood, size }: { mood: Mood; size: number }) {
  return (
    <div
      role="img"
      aria-label="青い鳥"
      className={mood === "fever" ? "anim-wiggle" : "anim-float"}
      style={{ width: size, height: size, position: "relative" }}
    >
      <img
        src={AOMARU.side}
        alt=""
        draggable={false}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "contain",
          display: "block",
          filter: mood === "sad" ? "saturate(0.45)" : undefined,
        }}
      />
      {mood === "fever" && (
        <svg viewBox="0 0 120 120" aria-hidden="true" style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}>
          <g fill="var(--kiiro)" stroke="var(--kon)" strokeWidth="3" strokeLinejoin="round">
            <path d="M18 18 l3 7 7 1 -5 5 1 7 -6 -3 -6 3 1 -7 -5 -5 7 -1 Z" />
            <path d="M102 8 l2 5 5 1 -4 4 1 5 -4 -2 -4 2 1 -5 -4 -4 5 -1 Z" />
          </g>
        </svg>
      )}
    </div>
  );
}

/* ---------- アプリ ---------- */

type Phase = "title" | "ready" | "play" | "result";
type Popup = { id: number; text: string; x: number; y: number };

const CHEERS = ["そのちょうし！", "みつけたね！", "すごいすごい！", "いい目してる！", "つぎもいこう！"];
const RANK_PHRASE: Record<Rank, string> = {
  S: "ことばマスター！",
  A: "すごい！あと少しでS！",
  B: "いい目をしてるね！",
  C: "だんだん見えてきた！",
  D: "つぎはもっと見つかるよ！",
};

export function App() {
  const queryClient = useQueryClient();
  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const [saveError, setSaveError] = useState(false);
  const [recordScore, setRecordScore] = useState<number | null>(null);
  const saveResult = useMutation({
    mutationFn: (args: {
      score: number;
      rank: Rank;
      found: number;
      maxCombo: number;
      session: number;
    }) =>
      api.saveResult({
        score: args.score,
        rank: args.rank,
        found: args.found,
        maxCombo: args.maxCombo,
      }),
    onSuccess: (data, vars) => {
      // つぎのゲームを始めた後に届いた結果で、今の画面を書き換えない
      if (vars.session !== sessionRef.current) return;
      setSaveError(false);
      if (data.isRecord) setRecordScore(vars.score);
    },
    onError: (_error, vars) => {
      if (vars.session === sessionRef.current) setSaveError(true);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["best"] }),
  });

  const [dateKey] = useState(todayKey);
  const daily = useMemo(() => dailyStages(dateKey), [dateKey]);
  const [phase, setPhase] = useState<Phase>("title");
  const [stageIdx, setStageIdx] = useState(0);
  const [foundWords, setFoundWords] = useState<string[]>([]);
  const [foundCells, setFoundCells] = useState<Set<string>>(new Set());
  // 見つけた言葉は線のまま盤面に残る（つぎの判断材料になる）
  const [foundLines, setFoundLines] = useState<{ word: string; cells: Cell[] }[]>([]);
  const [wave, setWave] = useState<Wave>(1);
  const [waveFlash, setWaveFlash] = useState<string | null>(null);
  const [selection, setSelection] = useState<Cell[]>([]);
  const [anchor, setAnchor] = useState<Cell | null>(null);
  const [score, setScore] = useState(0);
  const [combo, setCombo] = useState(0);
  const [maxCombo, setMaxCombo] = useState(0);
  const [totalFound, setTotalFound] = useState(0);
  const [allFoundWords, setAllFoundWords] = useState<string[]>([]);
  const [hintsLeft, setHintsLeft] = useState(2);
  const [hintCell, setHintCell] = useState<Cell | null>(null);
  const [message, setMessage] = useState("ことばを なぞってね！");
  const [mood, setMood] = useState<Mood>("normal");
  const [timeLeft, setTimeLeft] = useState(GAME_MS);
  const [feverLeft, setFeverLeft] = useState(0);
  const [banner, setBanner] = useState<string | null>(null);
  const [shaking, setShaking] = useState(false);
  const [popups, setPopups] = useState<Popup[]>([]);
  const [testResult, setTestResult] = useState<{ total: number; failures: string[] } | null>(null);
  const [displayScore, setDisplayScore] = useState(0);
  const [quitArmed, setQuitArmed] = useState(false);
  const [dragging, setDragging] = useState(false);

  const endAtRef = useRef(0);
  const waveRef = useRef<Wave>(1);
  const feverEndRef = useRef(0);
  const feverWasActiveRef = useRef(false);
  const dragStartRef = useRef<Cell | null>(null);
  const dragMovedRef = useRef(false);
  const dragModeRef = useRef<"fresh" | "anchorEnd">("fresh");
  const anchorAtDragRef = useRef<Cell | null>(null);
  const activePointerRef = useRef<number | null>(null);
  const sessionRef = useRef(0);
  const selTokenRef = useRef(0);
  const hintTokenRef = useRef(0);
  const hiddenAtRef = useRef<number | null>(null);
  const phaseRef = useRef<Phase>("title");
  const savedRef = useRef(false);
  const popupIdRef = useRef(0);
  const boardRef = useRef<HTMLDivElement>(null);
  // 2本目の指（置き直しの重なり）。1本目が離れたらこちらを引き継ぐ
  const pendingPointerRef = useRef<{ id: number; cell: Cell } | null>(null);
  const lastSaveRef = useRef<{
    score: number;
    rank: Rank;
    found: number;
    maxCombo: number;
    session: number;
  } | null>(null);
  // 画面遷移直後・連続タップの誤爆よけ
  const anchorRef = useRef<Cell | null>(null);
  const phaseAtRef = useRef(0);
  const quitArmedAtRef = useRef(0);
  const lastHintAtRef = useRef(0);

  useEffect(() => {
    phaseRef.current = phase;
    phaseAtRef.current = Date.now();
  }, [phase]);

  useEffect(() => {
    anchorRef.current = anchor;
  }, [anchor]);

  /** 同じゲームの間だけ実行する遅延処理（やめる→再スタートで古いタイマーが新しい盤面を壊さない） */
  function later(ms: number, fn: () => void) {
    const session = sessionRef.current;
    window.setTimeout(() => {
      if (sessionRef.current === session) fn();
    }, ms);
  }

  function clearSelectionLater() {
    const token = selTokenRef.current;
    const session = sessionRef.current;
    window.setTimeout(() => {
      if (sessionRef.current === session && selTokenRef.current === token) setSelection([]);
    }, 180);
  }

  const stage = daily[stageIdx % daily.length] ?? daily[0]!;
  const { grid } = useMemo(() => buildGrid(stage), [stage]);
  const fever = feverLeft > 0;
  const rank = rankOf(score);

  /* タイマー */
  useEffect(() => {
    if (phase !== "play") return;
    const id = window.setInterval(() => {
      // 隠れている間は絶対に時間切れにしない（復帰時に締切をずらす）
      if (document.hidden || hiddenAtRef.current !== null) return;
      const now = Date.now();
      const left = Math.max(0, endAtRef.current - now);
      setTimeLeft(left);
      setFeverLeft(Math.max(0, feverEndRef.current - now));
      // 波は前にだけ進む（ステージクリアで時間が戻っても波は戻らない）
      const nextWave = waveOf(left);
      if (left > 0 && nextWave > waveRef.current) {
        waveRef.current = nextWave;
        setWave(nextWave);
        const flash = nextWave === 2 ? "のってきた！ ながいことば +200" : "ラスト！ ながいことば +400";
        setWaveFlash(flash);
        setMessage(flash);
        setMood(nextWave === 3 ? "fever" : "happy");
        if (navigator.vibrate) navigator.vibrate(nextWave === 3 ? [30, 40, 30] : 30);
        later(1400, () => setWaveFlash(null));
      }
      if (feverWasActiveRef.current && now >= feverEndRef.current) {
        feverWasActiveRef.current = false;
        setMessage("フィーバー おわり！つぎいこう");
        setMood("normal");
      }
      if (left <= 0) setPhase("result");
    }, 100);
    return () => window.clearInterval(id);
  }, [phase]);

  /* 画面を離れている間は時間を止める（アプリ切替で60秒が溶けない） */
  useEffect(() => {
    function freeze() {
      if (hiddenAtRef.current !== null) return;
      hiddenAtRef.current = Date.now();
      // なぞりの途中で離れたら判定せず、さいしょの表示に戻す
      activePointerRef.current = null;
      pendingPointerRef.current = null;
      dragStartRef.current = null;
      setDragging(false);
      setSelection(anchorRef.current ? [anchorRef.current] : []);
    }
    function resume() {
      const hiddenAt = hiddenAtRef.current;
      hiddenAtRef.current = null;
      if (hiddenAt === null || phaseRef.current !== "play") return;
      const duration = Date.now() - hiddenAt;
      if (endAtRef.current > hiddenAt) endAtRef.current += duration;
      if (feverEndRef.current > hiddenAt) feverEndRef.current += duration;
    }
    function onVisibility() {
      if (document.hidden) freeze();
      else resume();
    }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", freeze);
    window.addEventListener("pageshow", resume);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", freeze);
      window.removeEventListener("pageshow", resume);
    };
  }, []);

  /* やめる確認は少し経ったら自動で解除 */
  useEffect(() => {
    if (!quitArmed) return;
    const id = window.setTimeout(() => {
      setQuitArmed(false);
      setMessage((prev) =>
        prev.startsWith("ほんとに") ? "ことばを なぞってね！" : prev,
      );
    }, 4000);
    return () => window.clearTimeout(id);
  }, [quitArmed]);

  /* スタート合図 */
  useEffect(() => {
    if (phase !== "ready") return;
    let id = 0;
    const begin = () => {
      // 隠れている間に始まって時間を失わない
      if (document.hidden) {
        id = window.setTimeout(begin, 300);
        return;
      }
      endAtRef.current = Date.now() + GAME_MS;
      setTimeLeft(GAME_MS);
      setPhase("play");
    };
    id = window.setTimeout(begin, 800);
    return () => window.clearTimeout(id);
  }, [phase]);

  /* 結果: 保存とカウントアップ */
  useEffect(() => {
    if (phase !== "result") return;
    if (!savedRef.current) {
      savedRef.current = true;
      const args = { score, rank, found: totalFound, maxCombo, session: sessionRef.current };
      lastSaveRef.current = args;
      setRecordScore(null);
      saveResult.mutate(args);
    }
    setDisplayScore(0);
    const started = Date.now();
    const id = window.setInterval(() => {
      const t = Math.min(1, (Date.now() - started) / 800);
      setDisplayScore(Math.round(score * t));
      if (t >= 1) window.clearInterval(id);
    }, 40);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  function startGame() {
    // 二度押しで始まったばかりのゲームをリセットしない／結果直後の誤タップを拾わない
    if (phase === "ready" || phase === "play") return;
    if (phase === "result" && Date.now() - phaseAtRef.current < 450) return;
    sessionRef.current += 1;
    selTokenRef.current += 1;
    savedRef.current = false;
    lastSaveRef.current = null;
    dragStartRef.current = null;
    activePointerRef.current = null;
    pendingPointerRef.current = null;
    setDragging(false);
    feverWasActiveRef.current = false;
    hiddenAtRef.current = null;
    setQuitArmed(false);
    setRecordScore(null);
    saveResult.reset();
    setSaveError(false);
    setStageIdx(0);
    setFoundWords([]);
    setFoundCells(new Set());
    setFoundLines([]);
    waveRef.current = 1;
    setWave(1);
    setWaveFlash(null);
    setSelection([]);
    setAnchor(null);
    setScore(0);
    setCombo(0);
    setMaxCombo(0);
    setTotalFound(0);
    setAllFoundWords([]);
    setHintsLeft(2);
    setHintCell(null);
    setMessage("ことばを なぞってね！");
    setMood("normal");
    setFeverLeft(0);
    feverEndRef.current = 0;
    setBanner(null);
    setPopups([]);
    setPhase("ready");
  }

  function addPopup(text: string, cell: Cell) {
    popupIdRef.current += 1;
    const id = popupIdRef.current;
    setPopups((prev) => [
      ...prev,
      { id, text, x: ((cell.c + 0.5) / SIZE) * 100, y: ((cell.r + 0.5) / SIZE) * 100 },
    ]);
    later(950, () => setPopups((prev) => prev.filter((p) => p.id !== id)));
  }

  function evaluate(cells: Cell[]): boolean {
    if (cells.length < 3) {
      // 短すぎるなぞりは誤操作として扱い、コンボは切らさない
      setMessage("3もじ以上 なぞってね");
      setMood("normal");
      return false;
    }
    const text = cells.map((cell) => grid[cell.r]?.[cell.c] ?? "").join("");
    const reversed = [...text].reverse().join("");
    const hit = stage.words.find(
      (w) => (w.word === text || w.word === reversed) && !foundWords.includes(w.word),
    );
    const already = stage.words.some(
      (w) => (w.word === text || w.word === reversed) && foundWords.includes(w.word),
    );
    const mid = cells[Math.floor(cells.length / 2)] ?? cells[0]!;

    if (!hit) {
      if (already) {
        setMessage("それは もうみつけたよ！");
        setMood("normal");
      } else {
        setCombo(0);
        setMessage("ちがうみたい…");
        setMood("sad");
        setShaking(true);
        later(320, () => setShaking(false));
      }
      return false;
    }

    const isFever = Date.now() < feverEndRef.current;
    const gained = wordScore(hit.word, isFever, wave);
    const nextCombo = combo + 1;
    setScore((s) => s + gained);
    setCombo(nextCombo);
    setMaxCombo((m) => Math.max(m, nextCombo));
    setTotalFound((n) => n + 1);
    setAllFoundWords((prev) => [...prev, hit.word]);
    setFoundCells((prev) => {
      const next = new Set(prev);
      cells.forEach((cell) => next.add(cellKey(cell)));
      return next;
    });
    setFoundLines((prev) => [...prev, { word: hit.word, cells }]);
    addPopup(`+${gained}`, mid);
    if (navigator.vibrate) {
      navigator.vibrate([...hit.word].length >= 5 ? [30, 40, 60] : 30);
    }

    const nextFound = [...foundWords, hit.word];
    setFoundWords(nextFound);

    if (!isFever && nextCombo >= 3) {
      feverEndRef.current = Date.now() + FEVER_MS;
      feverWasActiveRef.current = true;
      setFeverLeft(FEVER_MS);
      setCombo(0);
      setMessage("フィーバー！ てんすう2倍！");
      setMood("fever");
    } else {
      setMessage(
        [...hit.word].length >= 5
          ? "ながいの みつけた！"
          : (CHEERS[totalFound % CHEERS.length] ?? CHEERS[0]!),
      );
      setMood(isFever ? "fever" : "happy");
    }

    if (nextFound.length === stage.words.length) {
      // ステージクリア: +500点、+3秒、つぎの盤面へ
      setScore((s) => s + 500);
      endAtRef.current += 3000 + 1200; // バナー表示ぶんも補う
      if (feverEndRef.current > Date.now()) feverEndRef.current += 1200;
      setBanner("ステージクリア！ +500てん +3びょう");
      later(1200, () => {
        setStageIdx((i) => i + 1);
        setFoundWords([]);
        setFoundCells(new Set());
        setFoundLines([]);
        setSelection([]);
        setAnchor(null);
        setHintCell(null);
        setBanner(null);
        setMessage("つぎのステージ！");
        setMood("normal");
      });
      return true;
    }
    return false;
  }

  function cellFromEvent(e: ReactPointerEvent): Cell | null {
    const rect = boardRef.current?.getBoundingClientRect();
    if (!rect) return null;
    // 盤の外へはみ出しても端のマスとして扱う。速くはじいて盤外で離しても、
    // 表示されていた選択どおりに判定され、取りこぼさない。
    const c = Math.floor(((e.clientX - rect.left) / rect.width) * SIZE);
    const r = Math.floor(((e.clientY - rect.top) / rect.height) * SIZE);
    return clampCell(r, c);
  }

  /* 入力の考え方:
     - なぞる（押して動かす）のが主操作。離した位置で判定する。盤外で離しても端のマスで判定。
     - タップだけなら「さいしょ」を置き、つぎのタップ／なぞりで「おわり」を決める。
     - さいしょのマスをもう一度タップでキャンセル。さいしょからなぞり直してもよい。
     - 途中まで合っているなぞりは、指を置き直しても続きからなぞれる（コンボは切れない）。
     - 2本目の指は、1本目が離れたら引き継ぐ（置き直しの重なりを取りこぼさない）。
     - ブラウザ都合のキャンセルでは判定しない。 */
  function beginDrag(pointerId: number, cell: Cell, currentAnchor: Cell | null) {
    activePointerRef.current = pointerId;
    dragStartRef.current = cell;
    dragMovedRef.current = false;
    selTokenRef.current += 1;
    setDragging(true);
    if (currentAnchor && cellKey(cell) !== cellKey(currentAnchor)) {
      dragModeRef.current = "anchorEnd";
      anchorAtDragRef.current = currentAnchor;
      setSelection(lineCells(currentAnchor, cell));
    } else {
      dragModeRef.current = "fresh";
      anchorAtDragRef.current = null;
      setSelection([cell]);
    }
    try {
      boardRef.current?.setPointerCapture(pointerId);
    } catch {
      // キャプチャできなくても盤面上のイベントで動く
    }
  }

  /** なぞり終わりの判定。途中まで合っていれば「さいしょ」を残して続きを待つ。 */
  function submitCells(cells: Cell[]): { anchorAfter: Cell | null; stageCleared: boolean } {
    if (cells.length === 2 || isProperPrefix(cells, grid, stage.words, foundWords)) {
      const first = cells[0]!;
      setAnchor(first);
      setSelection(cells);
      setMessage("つづきを なぞってね");
      return { anchorAfter: first, stageCleared: false };
    }
    setAnchor(null);
    setSelection(cells);
    const stageCleared = evaluate(cells);
    clearSelectionLater();
    return { anchorAfter: null, stageCleared };
  }

  function promotePending(anchorAfter: Cell | null, stageCleared: boolean) {
    const pending = pendingPointerRef.current;
    pendingPointerRef.current = null;
    if (!pending || stageCleared || phaseRef.current !== "play") return;
    beginDrag(pending.id, pending.cell, anchorAfter);
  }

  function onPointerDown(e: ReactPointerEvent) {
    if (phase !== "play" || banner) return;
    const cell = cellFromEvent(e);
    if (!cell) return;
    e.preventDefault();
    if (activePointerRef.current !== null) {
      if (pendingPointerRef.current === null) {
        pendingPointerRef.current = { id: e.pointerId, cell };
      }
      return;
    }
    beginDrag(e.pointerId, cell, anchor);
  }

  function onPointerMove(e: ReactPointerEvent) {
    if (pendingPointerRef.current?.id === e.pointerId) {
      const cell = cellFromEvent(e);
      if (cell) pendingPointerRef.current = { id: e.pointerId, cell };
      return;
    }
    const start = dragStartRef.current;
    if (!start || phase !== "play" || activePointerRef.current !== e.pointerId) return;
    const cell = cellFromEvent(e);
    if (!cell) return;
    if (cellKey(cell) !== cellKey(start)) dragMovedRef.current = true;
    if (dragModeRef.current === "anchorEnd" && anchorAtDragRef.current) {
      setSelection(lineCells(anchorAtDragRef.current, cell));
    } else {
      setSelection(lineCells(start, cell));
    }
  }

  function onPointerUp(e: ReactPointerEvent) {
    if (pendingPointerRef.current?.id === e.pointerId) {
      pendingPointerRef.current = null;
      return;
    }
    if (activePointerRef.current !== e.pointerId) return;
    activePointerRef.current = null;
    setDragging(false);
    const start = dragStartRef.current;
    dragStartRef.current = null;
    if (!start || phase !== "play") {
      pendingPointerRef.current = null;
      return;
    }
    const endCell = cellFromEvent(e) ?? start;

    if (dragModeRef.current === "anchorEnd" && anchorAtDragRef.current) {
      const cells = lineCells(anchorAtDragRef.current, endCell);
      if (cells.length < 2) {
        // さいしょまで戻して離したら、おわり決めをやめてさいしょを残す
        setSelection([anchorAtDragRef.current]);
        promotePending(anchorAtDragRef.current, false);
        return;
      }
      const { anchorAfter, stageCleared } = submitCells(cells);
      promotePending(anchorAfter, stageCleared);
      return;
    }

    if (dragMovedRef.current && cellKey(endCell) !== cellKey(start)) {
      const { anchorAfter, stageCleared } = submitCells(lineCells(start, endCell));
      promotePending(anchorAfter, stageCleared);
      return;
    }

    // タップ: さいしょを置く／同じマスならキャンセル
    if (anchor && cellKey(start) === cellKey(anchor)) {
      setAnchor(null);
      setSelection([]);
      setMessage("ことばを なぞってね！");
      promotePending(null, false);
      return;
    }
    setAnchor(start);
    setSelection([start]);
    setMessage("おわりを タップしてね");
    promotePending(start, false);
  }

  function onPointerCancel(e: ReactPointerEvent) {
    if (pendingPointerRef.current?.id === e.pointerId) {
      pendingPointerRef.current = null;
      return;
    }
    if (activePointerRef.current !== e.pointerId) return;
    activePointerRef.current = null;
    dragStartRef.current = null;
    setDragging(false);
    // 判定はせず、さいしょがあればその表示に戻す
    setSelection(anchor ? [anchor] : []);
    promotePending(anchor, false);
  }

  function useHint() {
    if (phase !== "play" || banner || !canUseHint(wave, hintsLeft)) return;
    // なぞり中の別指タップ、連打でヒントを浪費しない
    if (activePointerRef.current !== null) return;
    if (Date.now() - lastHintAtRef.current < 600) return;
    lastHintAtRef.current = Date.now();
    const remaining = stage.words.find((w) => !foundWords.includes(w.word));
    if (!remaining) return;
    setHintsLeft((n) => n - 1);
    setScore((s) => Math.max(0, s - 100));
    setHintCell({ r: remaining.r, c: remaining.c });
    setMessage(`「${remaining.word}」の さいしょの文字だよ`);
    setMood("normal");
    hintTokenRef.current += 1;
    const token = hintTokenRef.current;
    later(1800, () => {
      if (hintTokenRef.current === token) setHintCell(null);
    });
  }

  function quitGame() {
    if (activePointerRef.current !== null) return;
    if (!quitArmed) {
      quitArmedAtRef.current = Date.now();
      setQuitArmed(true);
      setMessage("ほんとに やめる？もういちど おしてね");
      return;
    }
    // 二度押しの2回目がそのまま確定にならないよう、少し間を空けた押しだけ受ける
    if (Date.now() - quitArmedAtRef.current < 350) return;
    sessionRef.current += 1;
    setQuitArmed(false);
    setAnchor(null);
    setSelection([]);
    dragStartRef.current = null;
    activePointerRef.current = null;
    pendingPointerRef.current = null;
    setDragging(false);
    setPhase("title");
  }

  function retrySave() {
    const args = lastSaveRef.current;
    if (!args || saveResult.isPending) return;
    setSaveError(false);
    saveResult.mutate(args);
  }

  function goTitle() {
    if (Date.now() - phaseAtRef.current < 450) return;
    setPhase("title");
  }

  // なぞり中は指で隠れる文字を吹き出しに出す
  const tracedText =
    dragging && selection.length > 1
      ? selection.map((cell) => grid[cell.r]?.[cell.c] ?? "").join("")
      : null;
  const seconds = Math.ceil(timeLeft / 1000);
  const best = bestQuery.data?.best ?? null;
  const isRecord = recordScore !== null && recordScore === score;

  return (
    <OneScreen className="bg-[var(--ao)]">
      <div className="mx-auto flex h-full w-full max-w-[430px] flex-col px-4 pt-safe pb-safe">
        {phase === "title" && (
          <TitleScreen
            best={best}
            plays={bestQuery.data?.plays ?? 0}
            bestError={bestQuery.isError}
            dateLabel={dateLabel(dateKey)}
            onRetryBest={() => void bestQuery.refetch()}
            testResult={testResult}
            onStart={startGame}
            onSelfTest={() => setTestResult(runSelfTests(dateKey))}
          />
        )}

        {(phase === "ready" || phase === "play") && (
          <div className="flex min-h-0 flex-1 flex-col">
            {/* 上段: 時間とスコア */}
            <div className="pt-3">
              <div className="flex items-end justify-between text-[var(--shiro)]">
                <div className="flex items-baseline gap-1">
                  <span className="text-sm">のこり</span>
                  <span
                    className={`text-xl leading-none ${seconds <= 10 ? "text-[var(--aka)]" : ""}`}
                    aria-label={`のこり${seconds}びょう`}
                  >
                    {seconds}
                  </span>
                  <span className="text-sm">びょう</span>
                </div>
                <div
                  className="flex items-center gap-1.5 pb-1"
                  role="img"
                  aria-label={`いま${wave}つめの波`}
                >
                  {[1, 2, 3].map((i) => (
                    <span
                      key={i}
                      className={`inline-block rounded-full border-[3px] border-[var(--kon)] ${
                        i === 3 ? "h-4 w-4" : "h-3 w-3"
                      } ${
                        i <= wave
                          ? wave === 3
                            ? "bg-[var(--aka)]"
                            : "bg-[var(--kiiro)]"
                          : "bg-[var(--shiro)]"
                      }`}
                    />
                  ))}
                </div>
                <div className="text-right">
                  <div className="text-xs">スコア</div>
                  <div className="text-lg leading-none">{score}</div>
                </div>
              </div>
              <div
                className="mt-2 h-4 overflow-hidden rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--shiro)]"
                role="progressbar"
                aria-label="のこり時間"
                aria-valuenow={seconds}
                aria-valuemin={0}
                aria-valuemax={60}
              >
                <div
                  className={`h-full ${seconds <= 10 ? "bg-[var(--aka)]" : "bg-[var(--kiiro)]"}`}
                  style={{ width: `${Math.min(100, (timeLeft / GAME_MS) * 100)}%` }}
                />
              </div>
            </div>

            {/* 鳥と吹き出し */}
            <div className="mt-2 flex items-center gap-2">
              <div className="shrink-0 rounded-full border-[3px] border-[var(--kon)] bg-[var(--shiro)] p-1">
                <Bird mood={fever ? "fever" : mood} size={56} />
              </div>
              <div
                className="relative rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--shiro)] px-3 py-2 text-sm"
                role="status"
                aria-live="polite"
              >
                {tracedText ?? (fever ? "フィーバー！ てんすう2倍！" : message)}
              </div>
              <div className="ml-auto shrink-0 rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--shiro)] px-2 py-1 text-center text-xs">
                ステージ{stageIdx + 1}
                <br />
                {stage.name}
              </div>
            </div>

            {/* 探すことば */}
            <div className="mt-2 flex flex-wrap gap-1.5" aria-label="探すことば">
              {stage.words.map((w) => {
                const done = foundWords.includes(w.word);
                // 波2以降はボーナス対象の長いことばが黄色く光る
                const bonus = !done && wave >= 2 && [...w.word].length >= 4;
                return (
                  <span
                    key={w.word}
                    className={`rounded-[14px] border-[3px] border-[var(--kon)] px-2 py-0.5 text-sm ${
                      done
                        ? "bg-[var(--midori)] text-[var(--kon)] line-through"
                        : bonus
                          ? "bg-[var(--kiiro)] text-[var(--kon)]"
                          : "bg-[var(--shiro)] text-[var(--kon)]"
                    }`}
                  >
                    {done ? "✓ " : ""}
                    {w.word}
                    <span className="ml-1 text-xs">{baseScore(w.word)}</span>
                  </span>
                );
              })}
            </div>

            {/* 盤面 */}
            <OneScreen.Fill className="flex items-center justify-center py-2 [container-type:size]">
              <div
                className={`board-size relative touch-none rounded-[14px] border-[3px] bg-[var(--shiro)] p-2 select-none ${
                  fever ? "border-[var(--aka)]" : "border-[var(--kon)]"
                } ${shaking ? "anim-shake" : ""}`}
                style={{ boxShadow: "0 5px 0 var(--kon)", WebkitTouchCallout: "none" }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerCancel}
                onContextMenu={(e) => e.preventDefault()}
              >
                <div
                  ref={boardRef}
                  className="relative grid grid-cols-6 gap-1.5"
                  role="grid"
                  aria-label="文字の盤面。ことばをなぞって見つけよう"
                >
                  {/* 見つけた言葉の線は盤面に残る */}
                  <svg
                    className="pointer-events-none absolute inset-0 z-[5] h-full w-full"
                    viewBox="0 0 600 600"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    {foundLines.map((line) => {
                      const first = line.cells[0]!;
                      const last = line.cells[line.cells.length - 1]!;
                      return (
                        <line
                          key={line.word}
                          x1={first.c * 100 + 50}
                          y1={first.r * 100 + 50}
                          x2={last.c * 100 + 50}
                          y2={last.r * 100 + 50}
                          stroke="var(--aka)"
                          strokeWidth="30"
                          strokeLinecap="round"
                          opacity="0.4"
                        />
                      );
                    })}
                  </svg>
                  {grid.map((row, r) =>
                    row.map((ch, c) => {
                      const key = `${r},${c}`;
                      const selected = selection.some((cell) => cellKey(cell) === key);
                      const found = foundCells.has(key);
                      const hinted = hintCell !== null && cellKey(hintCell) === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          aria-label={`${ch}、${r + 1}行目${c + 1}列目`}
                          aria-pressed={selected}
                          onClick={(e) => {
                            // キーボード操作（detail=0）はタップ2回方式として扱う
                            if (e.detail !== 0 || phase !== "play" || banner) return;
                            const cell = { r, c };
                            selTokenRef.current += 1;
                            if (!anchor) {
                              setAnchor(cell);
                              setSelection([cell]);
                              setMessage("おわりを タップしてね");
                            } else if (cellKey(cell) === cellKey(anchor)) {
                              setAnchor(null);
                              setSelection([]);
                              setMessage("ことばを なぞってね！");
                            } else {
                              const cells = lineCells(anchor, cell);
                              setSelection(cells);
                              setAnchor(null);
                              evaluate(cells);
                              clearSelectionLater();
                            }
                          }}
                          className={`relative flex aspect-square items-center justify-center rounded-[14px] text-lg leading-none transition-transform duration-75 ${
                            selected
                              ? "z-10 scale-110 bg-[var(--kiiro)] text-[var(--kon)]"
                              : found
                                ? "bg-[var(--midori)] text-[var(--kon)]"
                                : "bg-[var(--ao)] text-[var(--shiro)]"
                          } ${hinted ? "anim-hint" : ""}`}
                        >
                          {ch}
                        </button>
                      );
                    }),
                  )}
                  {popups.map((p) => (
                    <span
                      key={p.id}
                      className="anim-rise pointer-events-none absolute z-10 -translate-x-1/2 text-base text-[var(--aka)]"
                      style={{ left: `${p.x}%`, top: `${p.y}%`, textShadow: "2px 2px 0 var(--shiro)" }}
                    >
                      {p.text}
                    </span>
                  ))}
                </div>

                {waveFlash && phase === "play" && !banner && (
                  <div
                    className="anim-pop pointer-events-none absolute top-2 left-1/2 z-30 -translate-x-1/2 rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--aka)] px-3 py-1 text-sm whitespace-nowrap text-[var(--shiro)]"
                    style={{ boxShadow: "0 4px 0 var(--kon)" }}
                    role="status"
                  >
                    {waveFlash}
                  </div>
                )}
                {phase === "ready" && (
                  <div className="absolute inset-0 z-20 flex items-center justify-center rounded-[14px] bg-[var(--shiro)]">
                    <span className="anim-pop text-xl text-[var(--kon)]">スタート！</span>
                  </div>
                )}
                {banner && (
                  <div className="absolute inset-0 z-20 flex items-center justify-center rounded-[14px] bg-[var(--kiiro)] px-4 text-center">
                    <span className="anim-pop text-base text-[var(--kon)]">{banner}</span>
                  </div>
                )}
              </div>
            </OneScreen.Fill>

            {/* 下段 */}
            <div className="flex items-center gap-2 pb-3">
              <div
                className="flex items-center gap-1.5 rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--shiro)] px-3 py-2 text-xs"
                aria-label={fever ? "フィーバー中" : `コンボ${combo}、3連続でフィーバー`}
              >
                {fever ? (
                  <span className="text-sm text-[var(--aka)]">
                    フィーバー {Math.ceil(feverLeft / 1000)}
                  </span>
                ) : (
                  <>
                    <span>コンボ</span>
                    {[0, 1, 2].map((i) => (
                      <span
                        key={i}
                        className={`inline-block h-3.5 w-3.5 rounded-full border-[3px] border-[var(--kon)] ${
                          i < combo ? "bg-[var(--kiiro)]" : "bg-[var(--shiro)]"
                        }`}
                      />
                    ))}
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={useHint}
                disabled={!canUseHint(wave, hintsLeft) || phase !== "play" || banner !== null}
                className="rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--shiro)] px-3 py-2 text-sm whitespace-nowrap disabled:opacity-50"
                style={{ boxShadow: "0 4px 0 var(--kon)" }}
              >
                ヒント ×{hintsLeft}
              </button>
              <button
                type="button"
                onClick={quitGame}
                className={`ml-auto rounded-[14px] px-3 py-2 text-sm whitespace-nowrap ${
                  quitArmed
                    ? "border-[3px] border-[var(--kon)] bg-[var(--aka)] text-[var(--shiro)]"
                    : "text-[var(--shiro)] underline underline-offset-4"
                }`}
              >
                {quitArmed ? "やめる！" : "やめる"}
              </button>
            </div>
          </div>
        )}

        {phase === "result" && (
          <div className="flex min-h-0 flex-1 overflow-y-auto">
           <div className="m-auto flex w-full flex-col items-center py-4 text-center">
            <div className="rounded-full border-[3px] border-[var(--kon)] bg-[var(--shiro)] p-2">
              <Bird mood={rank === "S" || rank === "A" ? "fever" : "happy"} size={96} />
            </div>
            <div className="anim-pop mt-3 flex items-center gap-3">
              <span
                className="flex h-20 w-20 items-center justify-center rounded-full border-[3px] border-[var(--kon)] bg-[var(--kiiro)] text-xl"
                style={{ boxShadow: "0 5px 0 var(--kon)" }}
                aria-label={`${rank}ランク`}
              >
                {rank}
              </span>
              <span className="text-left text-base text-[var(--shiro)]">
                {rank}ランク！
                <br />
                {RANK_PHRASE[rank]}
              </span>
            </div>

            <div className="mt-4 w-full rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--shiro)] px-4 py-3" style={{ boxShadow: "0 5px 0 var(--kon)" }}>
              <div className="text-xs">スコア</div>
              <div className="text-xl leading-tight">{displayScore}</div>
              {isRecord && (
                <div className="anim-pop mx-auto mt-1 w-fit rounded-[14px] bg-[var(--aka)] px-3 py-0.5 text-sm text-[var(--shiro)]">
                  ベストこうしん！
                </div>
              )}
              <div className="mt-2 flex justify-center gap-5 text-sm">
                <span>みつけた {totalFound}こ</span>
                <span>さいだいコンボ {maxCombo}</span>
                <span>ベスト {Math.max(best ?? 0, score)}</span>
              </div>
              {saveError && (
                <div className="mt-2">
                  <div className="text-xs text-[var(--aka)]">きろくを ほぞんできなかったよ</div>
                  <button
                    type="button"
                    onClick={retrySave}
                    disabled={saveResult.isPending}
                    className="mt-1.5 rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--kiiro)] px-4 py-1.5 text-sm disabled:opacity-50"
                    style={{ boxShadow: "0 3px 0 var(--kon)" }}
                  >
                    {saveResult.isPending ? "ほぞん中…" : "ほぞんを もういちど"}
                  </button>
                </div>
              )}
            </div>

            {allFoundWords.length > 0 && (
              <div className="mt-3 flex flex-wrap justify-center gap-1.5" aria-label="見つけたことば">
                {allFoundWords.map((w, i) => (
                  <span
                    key={`${w}-${i}`}
                    className="rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--midori)] px-2 py-0.5 text-sm"
                  >
                    {w}
                    <span className="ml-1 text-xs">{baseScore(w)}</span>
                  </span>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={startGame}
              className="mt-5 w-full rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--kiiro)] py-3.5 text-lg"
              style={{ boxShadow: "0 5px 0 var(--kon)" }}
            >
              もういちど
            </button>
            <button
              type="button"
              onClick={goTitle}
              className="mt-2 w-full rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--shiro)] py-3 text-base"
              style={{ boxShadow: "0 5px 0 var(--kon)" }}
            >
              タイトルへ
            </button>
           </div>
          </div>
        )}
      </div>
    </OneScreen>
  );
}

/* ---------- タイトル ---------- */

function TitleScreen({
  best,
  plays,
  bestError,
  dateLabel,
  onRetryBest,
  testResult,
  onStart,
  onSelfTest,
}: {
  best: number | null;
  plays: number;
  bestError: boolean;
  dateLabel: string;
  onRetryBest: () => void;
  testResult: { total: number; failures: string[] } | null;
  onStart: () => void;
  onSelfTest: () => void;
}) {
  const demo: { ch: string; hit: boolean }[][] = [
    [
      { ch: "こ", hit: true },
      { ch: "と", hit: true },
      { ch: "ば", hit: true },
      { ch: "さ", hit: false },
    ],
    [
      { ch: "が", hit: false },
      { ch: "し", hit: false },
      { ch: "あ", hit: false },
      { ch: "そ", hit: false },
    ],
    [
      { ch: "ぶ", hit: false },
      { ch: "つ", hit: false },
      { ch: "ゆ", hit: false },
      { ch: "き", hit: false },
    ],
  ];
  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto">
     <div className="m-auto flex w-full flex-col items-center py-4 text-center">
      <div className="rounded-full border-[3px] border-[var(--kon)] bg-[var(--shiro)] p-2">
        <Bird mood="happy" size={104} />
      </div>
      <h1 className="mt-2 text-xl text-[var(--shiro)]" style={{ textShadow: "3px 3px 0 var(--kon)" }}>
        ことばさがし
      </h1>

      {/* 見本盤: なぞるところを絵で見せる */}
      <div
        className="relative mt-4 rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--shiro)] p-2"
        style={{ boxShadow: "0 5px 0 var(--kon)" }}
        aria-hidden="true"
      >
        <div className="grid grid-cols-4 gap-1.5">
          {demo.flatMap((row, r) =>
            row.map((cell, c) => (
              <span
                key={`${r}-${c}`}
                className={`flex h-11 w-11 items-center justify-center rounded-[14px] text-base ${
                  cell.hit ? "bg-[var(--kiiro)] text-[var(--kon)]" : "bg-[var(--ao)] text-[var(--shiro)]"
                }`}
              >
                {cell.ch}
              </span>
            )),
          )}
        </div>
        <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 204 156">
          <path
            d="M30 30 L82 30 L134 30"
            fill="none"
            stroke="var(--aka)"
            strokeWidth="7"
            strokeLinecap="round"
            opacity="0.85"
          />
          <circle cx="134" cy="30" r="13" fill="none" stroke="var(--aka)" strokeWidth="5" />
        </svg>
      </div>
      <p className="mt-3 text-base text-[var(--shiro)]">ながいことばほど 高得点！</p>
      <div className="mt-2 flex flex-wrap justify-center gap-2 text-sm">
        <span className="rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--shiro)] px-3 py-1">60びょう</span>
        <span className="rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--kiiro)] px-3 py-1">きょうの盤面 {dateLabel}</span>
        <span className="rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--shiro)] px-3 py-1">3れんぞくで2倍</span>
      </div>

      <button
        type="button"
        onClick={onStart}
        className="mt-5 w-full rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--kiiro)] py-4 text-lg"
        style={{ boxShadow: "0 5px 0 var(--kon)" }}
      >
        スタート
      </button>
      <div className="mt-3 text-sm text-[var(--shiro)]">
        {bestError ? (
          <>
            きろくを よみこめなかったよ{" "}
            <button type="button" onClick={onRetryBest} className="underline underline-offset-4">
              もういちど
            </button>
          </>
        ) : best === null ? (
          "まだ きろくが ないよ"
        ) : (
          `ベスト ${best}てん（${plays}かい あそんだ）`
        )}
      </div>

      <button
        type="button"
        onClick={onSelfTest}
        className="mt-4 rounded-[14px] px-3 py-1.5 text-xs text-[var(--shiro)] underline underline-offset-4"
      >
        じぶんテスト
      </button>
      {testResult && (
        <div
          className="anim-pop mt-1 rounded-[14px] border-[3px] border-[var(--kon)] bg-[var(--shiro)] px-3 py-2 text-xs"
          role="status"
        >
          {testResult.failures.length === 0
            ? `✓ ${testResult.total}こ ぜんぶOK`
            : `✗ ${testResult.failures.length}こ ダメ: ${testResult.failures.join("、")}`}
        </div>
      )}
     </div>
    </div>
  );
}
