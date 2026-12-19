// Pure game logic for 間違い探しスプリント.
// Everything here is deterministic given an rng, so it can be self-tested
// in-page (?selftest=1) and from a script.

export type QuestionType = "color" | "shape" | "direction";
export type ShapeKind =
  | "circle"
  | "square"
  | "triangle"
  | "diamond"
  | "capsule"
  | "arrow"
  | "hexagon"
  | "star"
  | "droplet"
  | "heart"
  | "moon"
  | "cross"
  | "pentagon";

export interface TileSpec {
  hue: number;
  saturation: number;
  lightness: number;
  shape: ShapeKind;
  /** 0..1 morph parameter interpreted per shape (ellipse ratio, corner radius, …). */
  shapeParam: number;
  rotation: number;
}

/** Mid-run surprise: the whole board sways, or its colors slowly shift. */
export type AnomalyKind = "moving" | "colorShift";

export interface Question {
  level: number;
  type: QuestionType;
  grid: number;
  oddIndex: number;
  tiles: TileSpec[];
  /** Size of the difference, in the unit of its type (lightness pts / param / degrees). */
  delta: number;
  /** Set on anomaly questions (double points); null on normal ones. */
  anomaly: AnomalyKind | null;
  /** Gold odd tile: visibly golden, pays +3s and two markers. */
  gold: boolean;
}

export const GAME_MS = 60_000;
export const WRONG_PENALTY_MS = 2_000;
/** Fever: every 8-combo milestone starts 6 seconds of double points. */
export const FEVER_COMBO_STEP = 8;
export const FEVER_MS = 6_000;
export const FEVER_MULTIPLIER = 2;
/** Every 10 correct answers adds 3 seconds (never above the 60s cap). */
export const TIME_BONUS_EVERY = 10;
export const TIME_BONUS_MS = 3_000;
/**
 * Hints are bought with score, never free: each hint reveals the row or
 * column band holding the odd tile, costs more than the last, and a run
 * holds at most three. Buying one is a real risk/reward decision.
 */
export const HINT_COSTS = [200, 400, 800] as const;
export const HINT_MAX = HINT_COSTS.length;
/** Anomaly questions pay double (stacking with fever). */
export const ANOMALY_MULTIPLIER = 2;

/**
 * Markers (目印): every found odd tile leaves a gold ring on its cell.
 * The ring stays for later questions and the odd tile never appears on
 * a marked cell, so the search area visibly shrinks as you find more.
 * At most five rings (the oldest is replaced); a wrong tap breaks one.
 */
export const MARKER_MAX = 5;
/** A gold odd tile appears every 7th find (the 7th, 14th, 21st, …). */
export const GOLD_EVERY = 7;
export const GOLD_TIME_BONUS_MS = 3_000;
export const GOLD_MARKERS = 2;

/**
 * A marker's place on the board as centre fractions (0..1), not a cell
 * index: when the grid grows (3→4→…→7) the ring stays in the same
 * area of the stall and snaps to the cell under that point.
 */
export interface Marker {
  x: number;
  y: number;
}

/** Marker for the centre of cell `index` on a `grid`×`grid` board. */
export function markerForCell(index: number, grid: number): Marker {
  return {
    x: ((index % grid) + 0.5) / grid,
    y: (Math.floor(index / grid) + 0.5) / grid,
  };
}

/** The cell a marker sits on for a given grid size. */
export function markerCell(marker: Marker, grid: number): number {
  const col = Math.min(grid - 1, Math.max(0, Math.floor(marker.x * grid)));
  const row = Math.min(grid - 1, Math.max(0, Math.floor(marker.y * grid)));
  return row * grid + col;
}

/** Distinct cells the markers occupy on this grid (oldest first). */
export function markerCells(markers: readonly Marker[], grid: number): number[] {
  const seen = new Set<number>();
  const cells: number[] = [];
  for (const marker of markers) {
    const cell = markerCell(marker, grid);
    if (!seen.has(cell)) {
      seen.add(cell);
      cells.push(cell);
    }
  }
  return cells;
}

/**
 * Adds markers (oldest first in, oldest first out). A marker landing on
 * a cell that already holds one on this grid is skipped, and the list
 * never exceeds MARKER_MAX — overflow replaces the oldest ring.
 */
export function addMarkers(
  markers: readonly Marker[],
  added: readonly Marker[],
  grid: number,
): Marker[] {
  const next = [...markers];
  for (const marker of added) {
    const cell = markerCell(marker, grid);
    if (markerCells(next, grid).includes(cell)) continue;
    next.push(marker);
    while (next.length > MARKER_MAX) next.shift();
  }
  return next;
}

export interface MarkerLoss {
  markers: Marker[];
  /** Cell whose ring broke, or null when there was no marker to lose. */
  removedCell: number | null;
}

/**
 * A wrong tap breaks one marker: stepping on a marked cell breaks that
 * ring; any other wrong tap breaks the oldest ring. No markers, no loss.
 */
export function loseMarkerOnWrong(
  markers: readonly Marker[],
  tappedIndex: number,
  grid: number,
): MarkerLoss {
  if (markers.length === 0) return { markers: [], removedCell: null };
  const stepped = markers.findIndex(
    (marker) => markerCell(marker, grid) === tappedIndex,
  );
  const removeAt = stepped >= 0 ? stepped : 0;
  const removed = markers[removeAt] as Marker;
  return {
    markers: markers.filter((_, i) => i !== removeAt),
    removedCell: markerCell(removed, grid),
  };
}

/**
 * The next question is gold when the player is one find short of a
 * multiple of GOLD_EVERY. Missing a gold question keeps it gold (the
 * retry costs −2s, combo, fever and a marker), so it cannot be farmed
 * and never silently skips past.
 */
export function isGoldDue(correct: number): boolean {
  return correct % GOLD_EVERY === GOLD_EVERY - 1;
}

/**
 * Where a gold find's second marker lands: a random cell that holds
 * neither the odd tile nor an existing marker, so the pair spreads the
 * safe area instead of clustering. Null only if the board is full.
 */
export function secondMarkerCell(
  oddIndex: number,
  markers: readonly Marker[],
  grid: number,
  rng: Rng,
): number | null {
  const taken = new Set([oddIndex, ...markerCells(markers, grid)]);
  const free = Array.from({ length: grid * grid }, (_, i) => i).filter(
    (i) => !taken.has(i),
  );
  if (free.length === 0) return null;
  return free[Math.floor(rng() * free.length)] ?? null;
}

export function hintCost(hintsUsed: number): number | null {
  return HINT_COSTS[hintsUsed] ?? null;
}

/**
 * When the next anomaly question is due. The first lands mid-run (after
 * 9 correct, or once under 30s remain with at least 4 correct so slower
 * players still meet it), then one every 8 further correct answers.
 * Kinds alternate: swaying board, then color-shifting board.
 */
export function anomalyDue(
  correct: number,
  anomalyCount: number,
  remainingMs: number,
): AnomalyKind | null {
  const threshold = 9 + anomalyCount * 8;
  const byProgress = correct >= threshold;
  const byClock =
    anomalyCount === 0 && correct >= 4 && remainingMs <= 30_000;
  if (!byProgress && !byClock) return null;
  return anomalyCount % 2 === 0 ? "moving" : "colorShift";
}

export const ANOMALY_LABEL: Record<AnomalyKind, string> = {
  moving: "ゆれる盤面",
  colorShift: "色が変わる盤面",
};

/** Seed for the daily board: everyone gets the same question order. */
export function dailySeed(dateKey: string): number {
  let hash = 2166136261;
  for (let i = 0; i < dateKey.length; i++) {
    hash ^= dateKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Today's date key in Japan time (YYYY-MM-DD), for the daily board. */
export function todayKeyJst(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export type Rng = () => number;

/** Deterministic rng for tests. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T,>(rng: Rng, items: readonly T[]): T =>
  items[Math.floor(rng() * items.length)] ?? items[0] as T;

/** Level rises every 3 correct answers. */
export function levelForCorrect(correct: number): number {
  return 1 + Math.floor(correct / 3);
}

/** Grid edge length by level: 3→4→4→5→5→6→6→7 (capped so tiles stay ≥44px at 390px wide). */
export function gridForLevel(level: number): number {
  const table = [3, 4, 4, 5, 5, 6, 6, 7];
  return table[Math.min(level, table.length) - 1] ?? 7;
}

/**
 * Lightness difference (percentage points) for color questions.
 * Shrinks with level but never below 8 points, which stays clearly
 * distinguishable — and because it is a lightness gap, it does not rely
 * on hue perception alone.
 */
export function colorDelta(level: number): number {
  return Math.max(8, 28 - (level - 1) * 1.8);
}

/** Shape morph-parameter difference; floor keeps it visible but subtle. */
export function shapeDelta(level: number): number {
  return Math.max(0.22, 0.5 - (level - 1) * 0.028);
}

/** Rotation difference in degrees for direction questions. */
export function angleDelta(level: number): number {
  return Math.max(30, 150 - (level - 1) * 12);
}

export function deltaFor(level: number, type: QuestionType): number {
  if (type === "color") return colorDelta(level);
  if (type === "shape") return shapeDelta(level);
  return angleDelta(level);
}

/**
 * The first question right after a level-up is eased a little, so the grid
 * growing and the difference shrinking never land as one unfair cliff.
 */
export function effectiveDelta(
  level: number,
  type: QuestionType,
  ease = false,
): number {
  const delta = deltaFor(level, type);
  if (!ease) return delta;
  if (type === "color") return Math.min(colorDelta(1), delta + 4);
  if (type === "shape") return Math.min(shapeDelta(1), delta + 0.08);
  return Math.min(angleDelta(1), delta + 25);
}

/**
 * A shuffled bag holding each type once. Drawing from bags guarantees the
 * three types stay mixed at every level instead of color questions
 * concentrating late (color-vision fairness).
 */
export function makeTypeBag(rng: Rng): QuestionType[] {
  const bag: QuestionType[] = ["color", "shape", "direction"];
  for (let i = bag.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = bag[i] as QuestionType;
    bag[i] = bag[j] as QuestionType;
    bag[j] = tmp;
  }
  return bag;
}

/**
 * Shape pools grow with level: early questions stay with plain silhouettes,
 * later ones add star / droplet / heart / moon / cross / pentagon. Each
 * pool is a superset of the previous level's, so variety only ever widens.
 */
export function shapesForLevel(type: QuestionType, level: number): ShapeKind[] {
  if (type === "color") {
    const pool: ShapeKind[] = ["circle", "square"];
    if (level >= 2) pool.push("diamond", "hexagon");
    if (level >= 3) pool.push("pentagon", "star");
    if (level >= 4) pool.push("heart", "droplet");
    if (level >= 5) pool.push("cross", "moon");
    return pool;
  }
  if (type === "shape") {
    const pool: ShapeKind[] = ["circle", "square", "triangle"];
    if (level >= 2) pool.push("diamond", "capsule");
    if (level >= 3) pool.push("star", "pentagon");
    if (level >= 4) pool.push("droplet", "heart");
    if (level >= 5) pool.push("cross", "moon");
    return pool;
  }
  const pool: ShapeKind[] = ["arrow", "triangle"];
  if (level >= 3) pool.push("droplet");
  if (level >= 5) pool.push("heart");
  return pool;
}

/**
 * Hue palette also widens with level. The cue is always the lightness gap,
 * so every palette entry stays distinguishable under color-vision diversity;
 * the palette only changes the scenery, never the fairness.
 */
export function huePaletteForLevel(level: number): number[] {
  const palette = [210, 150, 20, 340];
  if (level >= 2) palette.push(265, 95);
  if (level >= 3) palette.push(180, 45);
  if (level >= 4) palette.push(300, 120);
  if (level >= 5) palette.push(0, 60, 240, 320);
  return palette;
}

export interface GenerateOptions {
  /** Ease the difference (first question after a level-up). */
  ease?: boolean;
  /** Mark this question as an anomaly (swaying / color-shifting board). */
  anomaly?: AnomalyKind | null;
  /** Cells holding markers: the odd tile never appears on these. */
  excludeCells?: readonly number[];
  /** Make the odd tile gold (+3s and two markers when found). */
  gold?: boolean;
}

export function generateQuestion(
  level: number,
  type: QuestionType,
  rng: Rng = Math.random,
  options: GenerateOptions = {},
): Question {
  const grid = gridForLevel(level);
  const count = grid * grid;
  // Markers shrink the search: the odd tile is drawn uniformly from the
  // unmarked cells only. (At most MARKER_MAX marks on ≥9 cells, so the
  // pool can never be empty; the fallback is belt-and-braces.)
  const excluded = new Set(options.excludeCells ?? []);
  const pool = Array.from({ length: count }, (_, i) => i).filter(
    (i) => !excluded.has(i),
  );
  const oddIndex =
    pool.length > 0
      ? (pool[Math.floor(rng() * pool.length)] as number)
      : Math.floor(rng() * count);
  const palette = huePaletteForLevel(level);
  const jitter = Math.min(10, (level - 1) * 2);
  const hue =
    (pick(rng, palette) + (rng() * 2 - 1) * jitter + 360) % 360;
  // Saturation stays calm (60±12) so tiles sit with the paper/ink UI;
  // the range widens slightly with level (all tiles share it per question).
  const satSpread = Math.min(12, (level - 1) * 3);
  const saturation = 60 + (rng() * 2 - 1) * satSpread;
  const delta = effectiveDelta(level, type, options.ease ?? false);

  const base: TileSpec = {
    hue,
    saturation,
    lightness: 52,
    shape: "circle",
    shapeParam: 0.3,
    rotation: 0,
  };
  const odd: TileSpec = { ...base };

  if (type === "color") {
    base.shape = pick(rng, shapesForLevel("color", level));
    base.lightness = 42 + rng() * 18; // 42..60
    // Move away from the nearest edge so the gap is always the full delta.
    const sign = base.lightness + delta > 82 ? -1 : rng() < 0.5 ? 1 : -1;
    const signed = base.lightness + sign * delta < 20 ? delta : sign * delta;
    odd.lightness = base.lightness + signed;
    odd.shape = base.shape;
    // A whisper of hue shift for vividness; lightness alone carries the cue.
    odd.hue = (hue + signed * 0.8 + 360) % 360;
  } else if (type === "shape") {
    base.shape = pick(rng, shapesForLevel("shape", level));
    odd.shape = base.shape;
    const low = rng() < 0.5;
    base.shapeParam = low ? 0.22 : 0.78;
    odd.shapeParam = low ? 0.22 + delta : 0.78 - delta;
  } else {
    base.shape = pick(rng, shapesForLevel("direction", level));
    odd.shape = base.shape;
    base.shapeParam = 0.5;
    odd.shapeParam = 0.5;
    base.rotation = pick(rng, [0, 90, 180, 270]);
    const sign = rng() < 0.5 ? 1 : -1;
    odd.rotation = (base.rotation + sign * delta + 360) % 360;
  }

  const tiles = Array.from({ length: count }, (_, i) =>
    i === oddIndex ? { ...odd } : { ...base },
  );
  return {
    level,
    type,
    grid,
    oddIndex,
    tiles,
    delta,
    anomaly: options.anomaly ?? null,
    gold: options.gold ?? false,
  };
}

/** Combo multiplier for a streak that has just reached `combo` (1st correct = ×1.0, 11th+ = ×2.0). */
export function comboMultiplier(combo: number): number {
  return 1 + Math.min(Math.max(combo - 1, 0), 10) * 0.1;
}

/**
 * Points for a correct tap: base 100 + speed bonus (100 at instant,
 * decaying to 0 over 5s), scaled by the combo multiplier, doubled in fever.
 */
export function pointsFor(
  elapsedMs: number,
  combo: number,
  fever = false,
  anomaly = false,
): number {
  const speedBonus = Math.max(0, 100 - (elapsedMs / 1000) * 20);
  const feverScale = fever ? FEVER_MULTIPLIER : 1;
  const anomalyScale = anomaly ? ANOMALY_MULTIPLIER : 1;
  return Math.round(
    (100 + speedBonus) * comboMultiplier(combo) * feverScale * anomalyScale,
  );
}

/** Fever starts (or refreshes) when the combo hits a multiple of 8. */
export function shouldStartFever(combo: number): boolean {
  return combo > 0 && combo % FEVER_COMBO_STEP === 0;
}

export function isFeverActive(feverUntil: number, now: number): boolean {
  return feverUntil > now;
}

/** Time bonus earned by reaching `correct` total correct answers. */
export function timeBonusForCorrect(correct: number): number {
  return correct > 0 && correct % TIME_BONUS_EVERY === 0
    ? TIME_BONUS_MS
    : 0;
}

/**
 * Adds a time bonus to the deadline, capped so remaining time never
 * exceeds the full 60 seconds. Returns the new deadline and what was
 * actually added (less than the bonus when already near the cap).
 */
export function applyTimeBonus(
  endAt: number,
  now: number,
  bonusMs: number,
): { endAt: number; addedMs: number } {
  const capped = Math.min(now + GAME_MS, endAt + bonusMs);
  return { endAt: capped, addedMs: Math.max(0, capped - endAt) };
}

export interface Rank {
  grade: "SS" | "S" | "A" | "B" | "C" | "D";
  title: string;
  nextAt: number | null;
}

export function rankFor(score: number): Rank {
  if (score >= 12000) return { grade: "SS", title: "神速の目利き", nextAt: null };
  if (score >= 8000) return { grade: "S", title: "閃光の目利き", nextAt: 12000 };
  if (score >= 5500) return { grade: "A", title: "鷹の目ハンター", nextAt: 8000 };
  if (score >= 3800) return { grade: "B", title: "鋭い観察者", nextAt: 5500 };
  if (score >= 2200) return { grade: "C", title: "見習い探偵", nextAt: 3800 };
  return { grade: "D", title: "のんびり散歩者", nextAt: 2200 };
}

export interface EpithetStats {
  correct: number;
  maxCombo: number;
  avgFindMs: number;
  misses: number;
  feverCount: number;
}

/** A one-line epithet describing how this run was played. */
export function epithetFor(stats: EpithetStats): string {
  if (stats.correct === 0) return "まずは1つ見つけるところから";
  if (stats.misses === 0 && stats.correct >= 10) return "無傷の目利き";
  if (stats.feverCount >= 2) return "フィーバー常連";
  if (stats.maxCombo >= 16) return "コンボ職人";
  if (stats.avgFindMs > 0 && stats.avgFindMs <= 1200 && stats.correct >= 8)
    return "瞬速の眼";
  if (stats.feverCount >= 1) return "熱を掴んだ探偵";
  if (stats.maxCombo >= 8) return "流れに乗る観察者";
  if (stats.misses === 0) return "慎重派の目利き";
  return "コツコツ積み上げ型";
}

export interface MissBreakdown {
  color: number;
  shape: number;
  direction: number;
}

export function tallyMisses(misses: readonly QuestionType[]): MissBreakdown {
  const tally: MissBreakdown = { color: 0, shape: 0, direction: 0 };
  for (const miss of misses) tally[miss] += 1;
  return tally;
}

export const TYPE_LABEL: Record<QuestionType, string> = {
  color: "色違い",
  shape: "形違い",
  direction: "向き違い",
};

// ---------------------------------------------------------------------------
// Self tests (run in-page with ?selftest=1, and from scripts during build).
// ---------------------------------------------------------------------------

export interface SelfTestResult {
  name: string;
  pass: boolean;
  detail: string;
}

const tileKey = (t: TileSpec) =>
  [
    t.hue.toFixed(3),
    t.saturation.toFixed(3),
    t.lightness.toFixed(3),
    t.shape,
    t.shapeParam.toFixed(4),
    t.rotation,
  ].join("|");

export function runSelfTests(): SelfTestResult[] {
  const results: SelfTestResult[] = [];
  const check = (name: string, pass: boolean, detail: string) =>
    results.push({ name, pass, detail });

  // 1. Exactly one tile differs, at every level and type.
  {
    const rng = mulberry32(20261212);
    let bad = 0;
    let total = 0;
    for (let level = 1; level <= 14; level++) {
      for (const type of ["color", "shape", "direction"] as QuestionType[]) {
        for (let i = 0; i < 200; i++) {
          const q = generateQuestion(level, type, rng);
          total++;
          const keys = q.tiles.map(tileKey);
          const oddKey = keys[q.oddIndex];
          const oddCount = keys.filter((k) => k === oddKey).length;
          const baseKeys = new Set(keys.filter((_, idx) => idx !== q.oddIndex));
          if (oddCount !== 1 || baseKeys.size !== 1 || q.tiles.length !== q.grid * q.grid) bad++;
        }
      }
    }
    check("違うタイルは常にちょうど1つ", bad === 0, `${total}問中 不正 ${bad}問`);
  }

  // 2. Grid progression.
  {
    const grids = [1, 2, 3, 4, 5, 6, 7, 8, 12].map(gridForLevel);
    check(
      "グリッド進行 3→4→5→6→7",
      JSON.stringify(grids) === JSON.stringify([3, 4, 4, 5, 5, 6, 6, 7, 7]),
      grids.join("→"),
    );
  }

  // 3. Deltas shrink with level and keep a distinguishable floor.
  {
    const mono = (fn: (l: number) => number) =>
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 14].every(
        (l, i, arr) => i === 0 || fn(l) <= fn(arr[i - 1] as number),
      );
    check(
      "色差は縮み、最小8ポイントで止まる",
      mono(colorDelta) && colorDelta(1) === 28 && colorDelta(20) === 8,
      `Lv1=${colorDelta(1)} Lv5=${colorDelta(5)} Lv9=${colorDelta(9)} Lv20=${colorDelta(20)}`,
    );
    check(
      "形の差は縮み、最小0.22で止まる",
      mono(shapeDelta) && shapeDelta(1) === 0.5 && shapeDelta(20) === 0.22,
      `Lv1=${shapeDelta(1)} Lv5=${shapeDelta(5).toFixed(2)} Lv20=${shapeDelta(20)}`,
    );
    check(
      "向きの差は縮み、最小30度で止まる",
      mono(angleDelta) && angleDelta(1) === 150 && angleDelta(20) === 30,
      `Lv1=${angleDelta(1)}° Lv5=${angleDelta(5)}° Lv20=${angleDelta(20)}°`,
    );
    // Adjacent-level drops stay small: no difficulty cliff.
    const maxDrop = (fn: (l: number) => number) =>
      Math.max(
        ...Array.from({ length: 13 }, (_, i) => fn(i + 1) - fn(i + 2)),
      );
    check(
      "難易度の段差はなめらか（色≤1.8 形≤0.028 向き≤12°）",
      maxDrop(colorDelta) <= 1.8 + 1e-9 &&
        maxDrop(shapeDelta) <= 0.028 + 1e-9 &&
        maxDrop(angleDelta) <= 12,
      `最大段差 色${maxDrop(colorDelta).toFixed(1)} 形${maxDrop(shapeDelta).toFixed(3)} 向き${maxDrop(angleDelta)}°`,
    );
    check(
      "レベルアップ直後の1問は少し易しい",
      effectiveDelta(5, "color", true) > effectiveDelta(5, "color") &&
        effectiveDelta(5, "shape", true) > effectiveDelta(5, "shape") &&
        effectiveDelta(5, "direction", true) >
          effectiveDelta(5, "direction") &&
        effectiveDelta(1, "color", true) === colorDelta(1),
      `Lv5色 ${effectiveDelta(5, "color")}→${effectiveDelta(5, "color", true)}`,
    );
  }

  // 4. Color odd tile always differs by the full lightness delta, in range.
  {
    const rng = mulberry32(7);
    let bad = 0;
    for (let level = 1; level <= 12; level++) {
      for (let i = 0; i < 300; i++) {
        const q = generateQuestion(level, "color", rng);
        const odd = q.tiles[q.oddIndex] as TileSpec;
        const base = q.tiles[(q.oddIndex + 1) % q.tiles.length] as TileSpec;
        const gap = Math.abs(odd.lightness - base.lightness);
        if (Math.abs(gap - q.delta) > 0.001 || odd.lightness < 18 || odd.lightness > 84) bad++;
      }
    }
    check("色違いの明度差は常に設計値どおり", bad === 0, `不正 ${bad}問`);
  }

  // 5. Scoring hand-checks.
  {
    const cases: Array<[number, number, number]> = [
      // [elapsedMs, combo, expected]
      [0, 1, 200],
      [2500, 1, 150],
      [5000, 1, 100],
      [9000, 1, 100],
      [0, 6, 300],
      [0, 11, 400],
      [0, 30, 400],
    ];
    const bad = cases.filter(([ms, combo, want]) => pointsFor(ms, combo) !== want);
    check("スコア計算（基本点＋速さ＋コンボ倍率）", bad.length === 0, `不一致 ${bad.length}件`);
  }

  // 6. Level progression and wrong-answer penalty constants.
  check(
    "レベル進行（正解3つで+1）",
    levelForCorrect(0) === 1 && levelForCorrect(2) === 1 && levelForCorrect(3) === 2 && levelForCorrect(30) === 11,
    `0問=Lv${levelForCorrect(0)} 3問=Lv${levelForCorrect(3)} 30問=Lv${levelForCorrect(30)}`,
  );
  check("不正解ペナルティは−2秒", WRONG_PENALTY_MS === 2000, `${WRONG_PENALTY_MS}ms`);

  // 7. Type bags always mix all three types.
  {
    const rng = mulberry32(99);
    let bad = 0;
    for (let i = 0; i < 500; i++) {
      const bag = makeTypeBag(rng);
      if (new Set(bag).size !== 3) bad++;
    }
    check("問題種は3種が必ず混ざる", bad === 0, `不正な袋 ${bad}/500`);
  }

  // 8. Miss breakdown tallies the actual misses.
  {
    const tally = tallyMisses(["color", "shape", "color", "direction", "color"]);
    check(
      "間違い内訳の集計",
      tally.color === 3 && tally.shape === 1 && tally.direction === 1,
      `色${tally.color} 形${tally.shape} 向き${tally.direction}`,
    );
  }

  // 9. Ranks.
  check(
    "ランク閾値",
    rankFor(12000).grade === "SS" &&
      rankFor(8000).grade === "S" &&
      rankFor(7999).grade === "A" &&
      rankFor(0).grade === "D",
    `12000=${rankFor(12000).grade} 8000=${rankFor(8000).grade} 7999=${rankFor(7999).grade} 0=${rankFor(0).grade}`,
  );

  // 10. Fever: starts at 8-combo milestones, doubles points, 6 seconds.
  {
    check(
      "フィーバーは8コンボごとに突入し得点2倍",
      !shouldStartFever(7) &&
        shouldStartFever(8) &&
        !shouldStartFever(9) &&
        shouldStartFever(16) &&
        FEVER_MS === 6000 &&
        pointsFor(0, 8, true) === pointsFor(0, 8, false) * 2 &&
        pointsFor(2500, 3, true) === pointsFor(2500, 3, false) * 2 &&
        isFeverActive(10000, 9999) &&
        !isFeverActive(10000, 10000),
      `8コンボ=${shouldStartFever(8)} 通常${pointsFor(0, 8)}→フィーバー${pointsFor(0, 8, true)}`,
    );
  }

  // 11. Time bonus: +3s every 10 correct, capped at 60s remaining.
  {
    const now = 100_000;
    const full = applyTimeBonus(now + 30_000, now, TIME_BONUS_MS);
    const capped = applyTimeBonus(now + 59_000, now, TIME_BONUS_MS);
    const atCap = applyTimeBonus(now + GAME_MS, now, TIME_BONUS_MS);
    check(
      "時間ボーナスは10問ごとに+3秒・上限60秒",
      timeBonusForCorrect(9) === 0 &&
        timeBonusForCorrect(10) === 3000 &&
        timeBonusForCorrect(20) === 3000 &&
        full.addedMs === 3000 &&
        capped.addedMs === 1000 &&
        capped.endAt === now + GAME_MS &&
        atCap.addedMs === 0,
      `残り30秒→+${full.addedMs}ms 残り59秒→+${capped.addedMs}ms 満タン→+${atCap.addedMs}ms`,
    );
  }

  // 12. Shape pools and hue palette only widen with level.
  {
    const types: QuestionType[] = ["color", "shape", "direction"];
    let superset = true;
    for (const type of types) {
      for (let level = 1; level < 8; level++) {
        const nowPool = new Set(shapesForLevel(type, level));
        const nextPool = new Set(shapesForLevel(type, level + 1));
        for (const s of nowPool) if (!nextPool.has(s)) superset = false;
      }
    }
    const paletteWidens = [1, 2, 3, 4, 5].every((level, i, arr) => {
      if (i === 0) return true;
      const prev = new Set(huePaletteForLevel(arr[i - 1] as number));
      const cur = new Set(huePaletteForLevel(level));
      return [...prev].every((h) => cur.has(h)) && cur.size >= prev.size;
    });
    check(
      "形と色パレットはレベルで広がる",
      superset &&
        paletteWidens &&
        shapesForLevel("shape", 1).length === 3 &&
        shapesForLevel("shape", 5).length >= 10 &&
        huePaletteForLevel(1).length === 4 &&
        huePaletteForLevel(5).length >= 12,
      `形 Lv1=${shapesForLevel("shape", 1).length}種 Lv5=${shapesForLevel("shape", 5).length}種 色 Lv1=${huePaletteForLevel(1).length} Lv5=${huePaletteForLevel(5).length}`,
    );
    // New shapes actually appear at high level, never at level 1.
    const rng = mulberry32(4242);
    const seenHigh = new Set<ShapeKind>();
    const seenLow = new Set<ShapeKind>();
    for (let i = 0; i < 600; i++) {
      const high = generateQuestion(6, "shape", rng);
      seenHigh.add((high.tiles[0] as TileSpec).shape);
      const low = generateQuestion(1, "shape", rng);
      seenLow.add((low.tiles[0] as TileSpec).shape);
    }
    check(
      "星・しずく等の新形状は高レベルで出る",
      seenHigh.has("star") &&
        seenHigh.has("droplet") &&
        seenHigh.has("heart") &&
        !seenLow.has("star") &&
        !seenLow.has("droplet"),
      `Lv6=${[...seenHigh].join(",")} Lv1=${[...seenLow].join(",")}`,
    );
  }

  // 13. Epithets follow the run's character.
  check(
    "称号はプレイ内容で変わる",
    epithetFor({ correct: 12, maxCombo: 12, avgFindMs: 2000, misses: 0, feverCount: 1 }) ===
      "無傷の目利き" &&
      epithetFor({ correct: 20, maxCombo: 20, avgFindMs: 2000, misses: 2, feverCount: 2 }) ===
        "フィーバー常連" &&
      epithetFor({ correct: 0, maxCombo: 0, avgFindMs: 0, misses: 0, feverCount: 0 }) !==
        epithetFor({ correct: 5, maxCombo: 3, avgFindMs: 3000, misses: 2, feverCount: 0 }),
    epithetFor({ correct: 20, maxCombo: 20, avgFindMs: 2000, misses: 2, feverCount: 2 }),
  );

  // 14. Hints cost score, escalate, and run out.
  check(
    "ヒントは有料で値上がりし3回まで",
    hintCost(0) === 200 &&
      hintCost(1) === 400 &&
      hintCost(2) === 800 &&
      hintCost(3) === null &&
      HINT_MAX === 3,
    `1回目${hintCost(0)} 2回目${hintCost(1)} 3回目${hintCost(2)} 4回目${hintCost(3)}`,
  );

  // 15. Anomalies arrive mid-run, alternate kinds, and pay double.
  {
    const anomalyQ = generateQuestion(4, "color", mulberry32(5), {
      anomaly: "moving",
    });
    check(
      "異変は中盤に来て種類が交代し得点2倍",
      anomalyDue(8, 0, 45_000) === null &&
        anomalyDue(9, 0, 45_000) === "moving" &&
        anomalyDue(16, 1, 20_000) === null &&
        anomalyDue(17, 1, 20_000) === "colorShift" &&
        anomalyDue(4, 0, 29_000) === "moving" &&
        anomalyDue(3, 0, 29_000) === null &&
        anomalyQ.anomaly === "moving" &&
        generateQuestion(4, "color", mulberry32(5)).anomaly === null &&
        pointsFor(0, 1, false, true) === pointsFor(0, 1) * 2 &&
        pointsFor(0, 1, true, true) === pointsFor(0, 1) * 4,
      `9問正解=${anomalyDue(9, 0, 45000)} 17問正解=${anomalyDue(17, 1, 20000)} 異変得点=${pointsFor(0, 1, false, true)}`,
    );
  }

  // 16. Daily board: same date, same question order for everyone.
  {
    const runDaily = (dateKey: string) => {
      const rng = mulberry32(dailySeed(dateKey));
      const bag = makeTypeBag(rng);
      return Array.from({ length: 12 }, (_, i) => {
        if (bag.length === 0) bag.push(...makeTypeBag(rng));
        const type = bag.shift() as QuestionType;
        const q = generateQuestion(levelForCorrect(i), type, rng);
        return `${q.type}:${q.oddIndex}:${q.tiles[q.oddIndex]?.shape}`;
      }).join(",");
    };
    check(
      "日替わり盤面は同じ日なら全員同じ問題順",
      runDaily("2026-12-14") === runDaily("2026-12-14") &&
        runDaily("2026-12-14") !== runDaily("2026-12-15") &&
        dailySeed("2026-12-14") !== dailySeed("2026-12-15") &&
        /^\d{4}-\d{2}-\d{2}$/.test(todayKeyJst(new Date("2026-12-14T03:00:00Z"))),
      `12/14=${runDaily("2026-12-14").slice(0, 40)}…`,
    );
  }

  // 17. Markers: max five, oldest replaced, wrong tap breaks one.
  {
    let markers: Marker[] = [];
    for (const cell of [0, 4, 8, 12, 16, 20]) {
      markers = addMarkers(markers, [markerForCell(cell, 5)], 5);
    }
    const cells = markerCells(markers, 5);
    const stepped = loseMarkerOnWrong(markers, 8, 5);
    const otherWrong = loseMarkerOnWrong(markers, 1, 5);
    const noneLeft = loseMarkerOnWrong([], 0, 5);
    const duplicate = addMarkers(markers, [markerForCell(20, 5)], 5);
    check(
      "目印は最大5個・古い順に入れ替わり誤タップで1個消える",
      MARKER_MAX === 5 &&
        markers.length === 5 &&
        JSON.stringify(cells) === JSON.stringify([4, 8, 12, 16, 20]) &&
        stepped.markers.length === 4 &&
        stepped.removedCell === 8 &&
        !markerCells(stepped.markers, 5).includes(8) &&
        otherWrong.markers.length === 4 &&
        otherWrong.removedCell === 4 &&
        noneLeft.markers.length === 0 &&
        noneLeft.removedCell === null &&
        duplicate.length === 5,
      `5個=${cells.join(",")} 踏む→${stepped.removedCell}消滅 他の誤タップ→${otherWrong.removedCell}消滅`,
    );
  }

  // 18. Markers keep their area (and stay distinct) as the grid grows,
  // and the odd tile never lands on a marked cell.
  {
    let distinct = true;
    for (let grid = 3; grid < 7; grid++) {
      const placed = [0, grid - 1, grid * (grid - 1), grid * grid - 1, Math.floor((grid * grid) / 2)]
        .map((cell) => markerForCell(cell, grid));
      if (markerCells(placed, grid + 1).length !== 5) distinct = false;
    }
    const rng = mulberry32(777);
    let onMarker = 0;
    let total = 0;
    for (let level = 1; level <= 10; level++) {
      for (const type of ["color", "shape", "direction"] as QuestionType[]) {
        for (let i = 0; i < 200; i++) {
          const grid = gridForLevel(level);
          const markers = [0, 1, grid, grid * grid - 1, Math.floor((grid * grid) / 2)]
            .map((cell) => markerForCell(cell, grid));
          const excluded = markerCells(markers, grid);
          const q = generateQuestion(level, type, rng, {
            excludeCells: excluded,
          });
          total++;
          if (excluded.includes(q.oddIndex)) onMarker++;
        }
      }
    }
    check(
      "目印マスには違うタイルが出ない（グリッド成長でも位置維持）",
      distinct && onMarker === 0,
      `${total}問中 目印上 ${onMarker}問 / 成長時の重なり ${distinct ? "なし" : "あり"}`,
    );
  }

  // 19. Gold odd tile: every 7th find, +3s, two spread markers.
  {
    const rng = mulberry32(31337);
    const markers = [markerForCell(0, 5), markerForCell(24, 5)];
    let badSecond = 0;
    for (let i = 0; i < 500; i++) {
      const cell = secondMarkerCell(12, markers, 5, rng);
      if (cell === null || cell === 12 || cell === 0 || cell === 24) badSecond++;
    }
    const goldQ = generateQuestion(4, "shape", mulberry32(9), { gold: true });
    check(
      "金の間違いは7個ごとに来て+3秒・目印2個",
      !isGoldDue(0) &&
        !isGoldDue(5) &&
        isGoldDue(6) &&
        !isGoldDue(7) &&
        isGoldDue(13) &&
        isGoldDue(20) &&
        GOLD_TIME_BONUS_MS === 3000 &&
        GOLD_MARKERS === 2 &&
        goldQ.gold &&
        !generateQuestion(4, "shape", mulberry32(9)).gold &&
        badSecond === 0,
      `6個正解後=${isGoldDue(6)} 13個正解後=${isGoldDue(13)} 2個目の目印の不正 ${badSecond}/500`,
    );
  }

  return results;
}
