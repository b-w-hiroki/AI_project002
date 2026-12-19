// ペアさがし core rules. Rank thresholds and scoring constants are mirrored
// in server/src/actions.ts for plausibility checks; keep them in sync.

export const TIME_LIMIT_MS = 60_000;
// Earned time is capped so a perfect run cannot bank an unbounded clock.
export const MAX_TIME_MS = 75_000;
export const PAIR_BASE = 100;
export const COMBO_BONUS_STEP = 20;
export const FEVER_COMBO = 3; // 3連続成立からフィーバー（得点2倍）
export const BOARD_CLEAR_BONUS = 300;
// Time is the stake: a gold pair and a board clear buy seconds back, while
// a miss that breaks a combo (or fumbles a gold chase) spends them.
export const GOLD_TIME_BONUS_MS = 5_000;
export const CLEAR_TIME_BONUS_MS = 3_000;
export const MISS_TIME_PENALTY_MS = 2_000;
// Every HINT_EVERY-th matched pair, the nest "flashes" one remaining pair.
export const HINT_EVERY = 4;

export const RANK_THRESHOLDS = { S: 3500, A: 2400, B: 1400 } as const;
export type Rank = keyof typeof RANK_THRESHOLDS | "C";

export function rankFor(score: number): Rank {
  if (score >= RANK_THRESHOLDS.S) return "S";
  if (score >= RANK_THRESHOLDS.A) return "A";
  if (score >= RANK_THRESHOLDS.B) return "B";
  return "C";
}

/** Points for a pair matched as the `combo`-th consecutive match (1-based). */
export function pairPoints(combo: number): number {
  const base = PAIR_BASE + COMBO_BONUS_STEP * Math.max(0, combo - 1);
  return combo >= FEVER_COMBO ? base * 2 : base;
}

// Boards grow as you clear them; the last size repeats.
export interface BoardSpec {
  pairs: number;
  cols: number;
}
export const BOARDS: BoardSpec[] = [
  { pairs: 6, cols: 3 },
  { pairs: 8, cols: 4 },
  { pairs: 10, cols: 4 },
  { pairs: 12, cols: 4 },
  { pairs: 15, cols: 5 },
];

export function boardSpec(boardIndex: number): BoardSpec {
  return BOARDS[Math.min(boardIndex, BOARDS.length - 1)] ?? BOARDS[0]!;
}

// --- Card faces: shape × color, drawn as SVG (no image assets) -------------

export interface ShapeDef {
  id: string;
  label: string;
  path: string;
}

export const SHAPES: ShapeDef[] = [
  { id: "circle", label: "まる", path: "M50 10a40 40 0 1 0 0.01 0Z" },
  { id: "triangle", label: "さんかく", path: "M50 14 L88 82 L12 82 Z" },
  { id: "square", label: "しかく", path: "M20 20h60v60H20Z" },
  {
    id: "star",
    label: "ほし",
    path: "M50 6 L62 38 L96 39 L69 60 L79 93 L50 73 L21 93 L31 60 L4 39 L38 38 Z",
  },
  {
    id: "heart",
    label: "ハート",
    path: "M50 86 C20 62 10 44 10 30 C10 16 20 8 32 8 C42 8 48 14 50 20 C52 14 58 8 68 8 C80 8 90 16 90 30 C90 44 80 62 50 86 Z",
  },
  { id: "diamond", label: "ひしがた", path: "M50 6 L88 50 L50 94 L12 50 Z" },
  {
    id: "plus",
    label: "プラス",
    path: "M38 12h24v26h26v24H62v26H38V62H12V38h26Z",
  },
  { id: "moon", label: "つき", path: "M68 6a44 44 0 1 0 26 68A36 36 0 0 1 68 6Z" },
];

export const COLORS = [
  { id: "coral", label: "あか", value: "#e4572e" },
  { id: "mint", label: "みどり", value: "#2a9d8f" },
  { id: "yellow", label: "きいろ", value: "#e8a812" },
  { id: "sky", label: "あお", value: "#2f7fc4" },
  { id: "violet", label: "むらさき", value: "#7c6aae" },
  { id: "pink", label: "ピンク", value: "#d96c9e" },
] as const;

export interface CardFace {
  shape: ShapeDef;
  color: (typeof COLORS)[number];
}

/** Distinct shape×color face for pair number i (0-based). */
export function faceForPair(i: number): CardFace {
  const shape = SHAPES[i % SHAPES.length]!;
  const round = Math.floor(i / SHAPES.length);
  const color = COLORS[(i + round * 3) % COLORS.length]!;
  return { shape, color };
}

export interface Card {
  id: number;
  pairId: number;
  face: CardFace;
  matched: boolean;
  /** One pair per board is gold: matching it buys back seconds. */
  gold: boolean;
}

/** Deal a shuffled board, retrying to avoid same-pair cards sitting adjacent. */
export function dealBoard(spec: BoardSpec): Card[] {
  const goldPair = Math.floor(Math.random() * spec.pairs);
  const base: Card[] = [];
  for (let p = 0; p < spec.pairs; p++) {
    const face = faceForPair(p);
    base.push({ id: p * 2, pairId: p, face, matched: false, gold: p === goldPair });
    base.push({ id: p * 2 + 1, pairId: p, face, matched: false, gold: p === goldPair });
  }
  let best = shuffle([...base]);
  let bestAdjacency = countAdjacency(best, spec.cols);
  for (let attempt = 0; attempt < 40 && bestAdjacency > 0; attempt++) {
    const candidate = shuffle([...base]);
    const adjacency = countAdjacency(candidate, spec.cols);
    if (adjacency < bestAdjacency) {
      best = candidate;
      bestAdjacency = adjacency;
    }
  }
  return best;
}

function shuffle<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

function countAdjacency(cards: Card[], cols: number): number {
  let count = 0;
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i]!;
    const right = i % cols < cols - 1 ? cards[i + 1] : undefined;
    const below = cards[i + cols];
    if (right && right.pairId === card.pairId) count++;
    if (below && below.pairId === card.pairId) count++;
  }
  return count;
}
