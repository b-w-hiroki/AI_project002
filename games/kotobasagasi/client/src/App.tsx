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

function Bird({ mood, size }: { mood: Mood; size: number }) {
  const happy = mood === "happy" || mood === "fever";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      role="img"
      aria-label="青い鳥"
      className={mood === "fever" ? "anim-wiggle" : "anim-float"}
    >
      {/* しっぽ */}
      <path d="M22 78 L6 92 L26 94 Z" fill="var(--ao)" stroke="var(--kon)" strokeWidth="4" strokeLinejoin="round" />
      {/* あし */}
      <path d="M52 104 v8 M70 104 v8" stroke="var(--kon)" strokeWidth="4" strokeLinecap="round" />
      {/* からだ */}
      <ellipse cx="62" cy="64" rx="42" ry="40" fill="var(--ao)" stroke="var(--kon)" strokeWidth="4" />
      {/* おなか */}
      <ellipse cx="66" cy="80" rx="24" ry="20" fill="var(--shiro)" />
      {/* つばさ */}
      {mood === "fever" ? (
        <path d="M30 58 Q8 40 14 22 Q34 30 38 50 Z" fill="var(--ao)" stroke="var(--kon)" strokeWidth="4" strokeLinejoin="round" />
      ) : (
        <path d="M32 56 Q18 74 34 88 Q46 72 42 56 Z" fill="var(--ao)" stroke="var(--kon)" strokeWidth="4" strokeLinejoin="round" />
      )}
      {/* あたまの羽 */}
      <path d="M56 26 Q54 12 44 8 M66 25 Q68 11 78 7" fill="none" stroke="var(--kon)" strokeWidth="4" strokeLinecap="round" />
      {/* ほっぺ */}
      <circle cx="88" cy="62" r="7" fill="var(--aka)" />
      {/* め */}
      {happy ? (
        <path d="M70 48 Q78 40 86 48" fill="none" stroke="var(--kon)" strokeWidth="5" strokeLinecap="round" />
      ) : mood === "sad" ? (
        <path d="M70 44 Q78 50 86 44" fill="none" stroke="var(--kon)" strokeWidth="5" strokeLinecap="round" />
      ) : (
        <circle cx="78" cy="46" r="5" fill="var(--kon)" />
      )}
      {/* くちばし */}
      <path d="M96 52 L112 58 L96 66 Z" fill="var(--kiiro)" stroke="var(--kon)" strokeWidth="4" strokeLinejoin="round" />
      {mood === "fever" && (
        <g fill="var(--kiiro)" stroke="var(--kon)" strokeWidth="3" strokeLinejoin="round">
          <path d="M18 18 l3 7 7 1 -5 5 1 7 -6 -3 -6 3 1 -7 -5 -5 7 -1 Z" />
          <path d="M102 8 l2 5 5 1 -4 4 1 5 -4 -2 -4 2 1 -5 -4 -4 5 -1 Z" />
        </g>
      )}
    </svg>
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
