// Pure game logic: songs, chart generation, judging, scoring.
// Kept free of DOM/WebAudio so it can be unit-tested directly.

export type Judge = "perfect" | "great" | "good" | "miss";

export const JUDGE_WINDOWS_MS = { perfect: 50, great: 110, good: 180 } as const;
export const FEVER_COMBO = 20;

export function judgeDelta(deltaMs: number): Judge | null {
  const a = Math.abs(deltaMs);
  if (a <= JUDGE_WINDOWS_MS.perfect) return "perfect";
  if (a <= JUDGE_WINDOWS_MS.great) return "great";
  if (a <= JUDGE_WINDOWS_MS.good) return "good";
  return null; // outside the window: an empty tap, combo survives
}

export const JUDGE_BASE: Record<Judge, number> = {
  perfect: 300,
  great: 200,
  good: 100,
  miss: 0,
};

export const MAX_COMBO_MULTIPLIER = 2;
export const FEVER_MULTIPLIER = 2;
/**
 * Generous ceiling for long-note extras (hold ticks + completion bonus)
 * attributable to a single hit note. A long note lasts at most ~1s, so its
 * ticks add at most ~400 and its completion bonus at most 600 even at the
 * maximum combo/fever multipliers.
 */
export const LONG_EXTRA_MAX_PER_HIT = 1000;

/** A combo value that is safe to score with, whatever state produced it. */
function sanitizeCombo(combo: number): number {
  if (!Number.isFinite(combo)) return 0;
  return Math.max(0, Math.min(100_000, Math.floor(combo)));
}

/** A score increment that is always a finite, non-negative integer. */
function sanitizePoints(points: number): number {
  if (!Number.isFinite(points)) return 0;
  return Math.max(0, Math.round(points));
}

/** Combo multiplier: +10% every 10 combo, capped at x2. */
export function comboMultiplier(combo: number): number {
  const c = sanitizeCombo(combo);
  return Math.min(
    MAX_COMBO_MULTIPLIER,
    1 + Math.min(10, Math.floor(c / 10)) * 0.1,
  );
}

export function isFever(combo: number): boolean {
  return sanitizeCombo(combo) >= FEVER_COMBO;
}

export function scoreFor(judge: Judge, comboBefore: number): number {
  const fever = isFever(comboBefore) ? FEVER_MULTIPLIER : 1;
  const base = JUDGE_BASE[judge] ?? 0;
  return sanitizePoints(base * comboMultiplier(comboBefore) * fever);
}

/** Points for each 100ms tick while holding a long note. */
export function longTickScore(combo: number): number {
  const fever = isFever(combo) ? FEVER_MULTIPLIER : 1;
  return sanitizePoints(10 * comboMultiplier(combo) * fever);
}

/** Bonus for holding a long note all the way to its tail. */
export function longCompleteBonus(combo: number): number {
  const fever = isFever(combo) ? FEVER_MULTIPLIER : 1;
  return sanitizePoints(150 * comboMultiplier(combo) * fever);
}

export interface Counts {
  perfect: number;
  great: number;
  good: number;
  miss: number;
}

export function accuracyPercent(c: Counts): number {
  const s = sanitizeCounts(c);
  const total = s.perfect + s.great + s.good + s.miss;
  if (total === 0) return 0;
  return ((s.perfect + s.great * 0.7 + s.good * 0.4) / total) * 100;
}

export function rankFor(accuracy: number): { rank: string; title: string } {
  if (accuracy >= 95) return { rank: "S", title: "リズムの達人" };
  if (accuracy >= 85) return { rank: "A", title: "ビートマスター" };
  if (accuracy >= 70) return { rank: "B", title: "ノリノリプレイヤー" };
  if (accuracy >= 50) return { rank: "C", title: "リズム修行中" };
  return { rank: "D", title: "まずは拍にのろう" };
}

// ------------------------------------------------------- score validation
//
// Every point in this game comes from a judged hit (base points times the
// combo multiplier, at most x2, times the fever multiplier, at most x2)
// plus long-note extras. So for a given judgment breakdown the final score
// must lie between the plain base sum and that sum at maximum multipliers
// plus the long-note allowance. Anything outside that band — a negative or
// astronomically large value, or 0 despite landed hits — is corrupt state,
// never a real result, and must not be shown, saved, or celebrated as a best.

function sanitizeCount(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100_000, Math.floor(n)));
}

export function sanitizeCounts(c: Counts): Counts {
  return {
    perfect: sanitizeCount(c.perfect),
    great: sanitizeCount(c.great),
    good: sanitizeCount(c.good),
    miss: sanitizeCount(c.miss),
  };
}

export function hitCount(c: Counts): number {
  const s = sanitizeCounts(c);
  return s.perfect + s.great + s.good;
}

/** Score with no multipliers at all: the floor for any real play. */
export function baseScoreForCounts(c: Counts): number {
  const s = sanitizeCounts(c);
  return (
    s.perfect * JUDGE_BASE.perfect +
    s.great * JUDGE_BASE.great +
    s.good * JUDGE_BASE.good
  );
}

/** Score ceiling for a judgment breakdown at maximum multipliers. */
export function maxScoreForCounts(c: Counts): number {
  return (
    baseScoreForCounts(c) * MAX_COMBO_MULTIPLIER * FEVER_MULTIPLIER +
    hitCount(c) * LONG_EXTRA_MAX_PER_HIT
  );
}

export function isPlausibleScore(score: number, c: Counts): boolean {
  if (!Number.isFinite(score) || !Number.isInteger(score) || score < 0)
    return false;
  if (hitCount(c) === 0) return score === 0;
  return score >= baseScoreForCounts(c) && score <= maxScoreForCounts(c);
}

/**
 * The score to display and save: the accumulated score when it agrees with
 * the judgment breakdown, otherwise the multiplier-free base sum recomputed
 * from the breakdown (a sane positive value whenever any hit landed).
 */
export function sanitizeScore(score: number, c: Counts): number {
  return isPlausibleScore(score, c) ? score : baseScoreForCounts(c);
}

// ---------------------------------------------------------- empty taps
//
// An empty tap (no note in the judgment window) does not break the combo,
// so beginners are not punished for one or two stray taps. But mashing
// every lane to fish for judgments must not work either: EMPTY_TAP_LIMIT
// empty taps inside EMPTY_TAP_WINDOW_SEC resets the combo. Landing a hit
// clears the streak, so honest play — tap, hit, tap, hit — never trips it.

export const EMPTY_TAP_WINDOW_SEC = 0.5;
export const EMPTY_TAP_LIMIT = 3;

export function registerEmptyTap(
  times: readonly number[],
  nowSec: number,
): { times: number[]; resetCombo: boolean } {
  if (!Number.isFinite(nowSec)) return { times: [...times], resetCombo: false };
  const recent = times.filter(
    (t) =>
      Number.isFinite(t) &&
      t <= nowSec &&
      nowSec - t <= EMPTY_TAP_WINDOW_SEC,
  );
  recent.push(nowSec);
  if (recent.length >= EMPTY_TAP_LIMIT) {
    // Streak consumed: the next empty taps start a fresh count, so a player
    // who stops mashing is not punished again by the same burst.
    return { times: [], resetCombo: true };
  }
  return { times: recent, resetCombo: false };
}

// ---------------------------------------------------------------- songs

export interface SongDef {
  id: string;
  title: string;
  difficulty: "かんたん" | "ふつう" | "むずかしい";
  bpm: number;
  bars: number;
  rootMidi: number;
  scale: number[]; // pentatonic semitone offsets
  progression: { offset: number; minor: boolean }[];
  seed: number;
  approachSec: number; // how long a note takes to fall to the line
  accent: string;
  blurb: string;
}

export const SONGS: SongDef[] = [
  {
    id: "asa-no-sanpo",
    title: "あさのさんぽ",
    difficulty: "かんたん",
    bpm: 100,
    bars: 28,
    rootMidi: 60,
    scale: [0, 2, 4, 7, 9],
    progression: [
      { offset: 0, minor: false },
      { offset: 7, minor: false },
      { offset: 9, minor: true },
      { offset: 5, minor: false },
    ],
    seed: 1201,
    approachSec: 1.9,
    accent: "#2e7fb8",
    blurb: "拍の頭だけ",
  },
  {
    id: "yoru-no-drive",
    title: "よるのドライブ",
    difficulty: "ふつう",
    bpm: 120,
    bars: 32,
    rootMidi: 57,
    scale: [0, 3, 5, 7, 10],
    progression: [
      { offset: 0, minor: true },
      { offset: -4, minor: false },
      { offset: 3, minor: false },
      { offset: -2, minor: false },
    ],
    seed: 3407,
    approachSec: 1.6,
    accent: "#f2c230",
    blurb: "裏拍と長押し",
  },
  {
    id: "neon-rush",
    title: "ネオンラッシュ",
    difficulty: "むずかしい",
    bpm: 140,
    bars: 36,
    rootMidi: 62,
    scale: [0, 2, 4, 7, 9],
    progression: [
      { offset: 0, minor: false },
      { offset: 7, minor: false },
      { offset: 9, minor: true },
      { offset: 5, minor: false },
    ],
    seed: 9021,
    approachSec: 1.35,
    accent: "#57b0e0",
    blurb: "同時押しと細かい刻み",
  },
];

export interface ChartNote {
  id: number;
  time: number; // seconds from song start
  endTime: number; // == time for tap notes
  lane: number; // 0..3
  long: boolean;
  // Surprise/risk note: hitting it lights 3 shop windows at once,
  // missing it dims the street like any miss. Score is unchanged.
  gold?: boolean;
}

// The street that stays on the board: every hit lights a shop window
// (and gathers one more onlooker), misses dim it. Finite windows make
// the end-of-song street a record of how the play went.
export const LIGHTS_TOTAL = 24;
export const GOLD_LIGHTS = 3;
export const MISS_DIM = 2;

export function clampLights(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(LIGHTS_TOTAL, Math.floor(n)));
}

/**
 * Display phase, aligned with the chart waves in PHASES below:
 * dusk builds, a breather (sparse, long notes), the chorus climax
 * (dense, chords), then the outro. Keep thresholds in sync with PHASES.
 */
export function phaseFor(progress: number): { id: number; label: string } {
  if (!Number.isFinite(progress) || progress < 0.42)
    return { id: 0, label: "ゆうがた" };
  if (progress < 0.57) return { id: 1, label: "ひと息" };
  if (progress < 0.86) return { id: 2, label: "サビ" };
  return { id: 3, label: "ラスト" };
}

export interface MusicEvent {
  time: number;
  dur: number;
  type: "melody" | "bass" | "kick" | "snare" | "hat" | "arp";
  midi: number;
  gain: number;
}

/**
 * The song's three waves, shared by chart generation and the play screen:
 * a quiet opening that builds (time wave), a breather where long notes
 * carry the risk of letting go early (risk wave), then the climax that
 * breaks the breather's pattern with denser notes and chords (surprise
 * wave), and a short outro that lets the lights settle.
 */
export type PhaseId = "intro" | "build" | "break" | "climax" | "outro";
export const PHASES: { id: PhaseId; label: string; until: number }[] = [
  { id: "intro", label: "しずか", until: 0.15 },
  { id: "build", label: "もりあがり", until: 0.42 },
  { id: "break", label: "ひと息", until: 0.57 },
  { id: "climax", label: "山場", until: 0.86 },
  { id: "outro", label: "おわり", until: 1.01 },
];
export function phaseAt(fraction: number): PhaseId {
  for (const p of PHASES) if (fraction < p.until) return p.id;
  return "outro";
}
export function phaseLabel(id: PhaseId): string {
  return PHASES.find((p) => p.id === id)?.label ?? "";
}

export interface BuiltSong {
  notes: ChartNote[];
  events: MusicEvent[];
  durationSec: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LANE_BY_DEGREE = [0, 1, 2, 3, 2, 1, 0, 1, 2, 3];

export function buildSong(song: SongDef): BuiltSong {
  const rand = mulberry32(song.seed);
  const beat = 60 / song.bpm;
  const eighth = beat / 2;
  const durationSec = song.bars * 4 * beat;
  const level = song.difficulty === "かんたん" ? 0 : song.difficulty === "ふつう" ? 1 : 2;

  const events: MusicEvent[] = [];
  const notes: ChartNote[] = [];
  const laneFreeAt = [0, 0, 0, 0]; // earliest time each lane can take a new note
  let degree = 4;
  let prevLane = -1;
  let lastPlacedAt = -10;
  const maxGap = level === 0 ? beat * 3 : level === 1 ? beat * 2.5 : beat * 2;

  const midiOf = (deg: number) =>
    song.rootMidi +
    (song.scale[deg % 5] ?? 0) +
    12 * Math.floor(deg / 5);

  const placeNote = (time: number, endTime: number, wantLane: number): boolean => {
    // Try the wanted lane first, then neighbours; never overlap a lane.
    const order = [wantLane, (wantLane + 1) % 4, (wantLane + 3) % 4, (wantLane + 2) % 4];
    for (const lane of order) {
      if ((laneFreeAt[lane] ?? 0) <= time + 0.001) {
        notes.push({
          id: notes.length,
          time,
          endTime,
          lane,
          long: endTime > time + 0.01,
        });
        laneFreeAt[lane] = endTime + (level === 2 ? 0.12 : 0.16);
        prevLane = lane;
        lastPlacedAt = Math.max(lastPlacedAt, time);
        return true;
      }
    }
    return false;
  };

  for (let bar = 0; bar < song.bars; bar++) {
    const chord = song.progression[bar % song.progression.length] ?? { offset: 0, minor: false };
    const barStart = bar * 4 * beat;
    const phase = phaseAt(bar / song.bars);
    const section =
      phase === "intro"
        ? 0.6
        : phase === "build"
          ? 0.95
          : phase === "break"
            ? 0.42
            : phase === "climax"
              ? 1.18
              : 0.68;
    const drumsOn = phase !== "intro" && phase !== "break" && bar >= 2;

    // --- accompaniment ---
    for (let b = 0; b < 4; b++) {
      const t = barStart + b * beat;
      const bassMidi = song.rootMidi - 24 + chord.offset + (b === 3 ? 7 : 0);
      events.push({ time: t, dur: beat * 0.9, type: "bass", midi: bassMidi, gain: 0.5 });
      if (drumsOn) {
        if (level === 2 || phase === "climax" || b % 2 === 0)
          events.push({ time: t, dur: 0.12, type: "kick", midi: 36, gain: 0.9 });
        if (b === 1 || b === 3)
          events.push({ time: t, dur: 0.09, type: "snare", midi: 0, gain: 0.35 });
      }
    }
    if (drumsOn) {
      for (let e = 0; e < 8; e++) {
        events.push({
          time: barStart + e * eighth,
          dur: 0.03,
          type: "hat",
          midi: 0,
          gain: e % 2 === 1 ? 0.16 : 0.08,
        });
      }
    }
    if ((level === 2 || (level === 1 && phase === "climax")) && phase !== "intro" && phase !== "break") {
      const tones = [0, chord.minor ? 3 : 4, 7, 12];
      for (let s = 0; s < 16; s++) {
        events.push({
          time: barStart + s * (beat / 4),
          dur: beat / 4,
          type: "arp",
          midi: song.rootMidi + chord.offset + (tones[s % 4] ?? 0),
          gain: 0.07,
        });
      }
    }

    // --- melody + chart ---
    let step = 0;
    while (step < 8) {
      const onBeat = step % 2 === 0;
      const t = barStart + step * eighth;
      let p: number;
      if (level === 0) p = onBeat ? 0.8 : 0;
      else if (level === 1) p = onBeat ? 0.88 : 0.45;
      else p = onBeat ? 0.95 : 0.75;
      p *= section;
      if (bar === 0 && step === 0) p = 1; // first note lands immediately
      // never leave a long empty stretch: force a note after maxGap
      if (t - lastPlacedAt >= maxGap && (level > 0 || onBeat)) p = 1;

      if (rand() < p) {
        // random-walk the melody degree
        const move = [0, 1, 1, 2, -1, -1, -2, 3, -3][Math.floor(rand() * 9)] ?? 0;
        degree = Math.max(0, Math.min(9, degree + move));
        if (degree <= 1) degree += 2;
        if (degree >= 8) degree -= 2;

        const wantLong =
          level >= 1 && onBeat && step <= 4 &&
          rand() < (phase === "break" ? 0.42 : phase === "climax" ? 0.2 : 0.14);
        const lenSteps = wantLong ? 3 + Math.floor(rand() * 2) : 1; // 3-4 eighths
        const endTime = t + lenSteps * eighth;
        events.push({
          time: t,
          dur: lenSteps * eighth * 0.92,
          type: "melody",
          midi: midiOf(degree),
          gain: 0.34,
        });
        let lane = LANE_BY_DEGREE[degree] ?? 0;
        if (prevLane >= 0 && rand() < 0.4)
          lane = (prevLane + (rand() < 0.5 ? 1 : 3)) % 4; // wander across lanes
        if (lane === prevLane && rand() < 0.6) lane = (lane + (rand() < 0.5 ? 1 : 3)) % 4;
        placeNote(t, wantLong ? endTime : t, lane);

        // Surprise wave: the climax opens with a chord, and bar starts
        // keep throwing them while it lasts. Easy only meets the opener.
        const climaxEntry =
          phase === "climax" && phaseAt((bar - 1) / song.bars) !== "climax";
        if (
          step === 0 &&
          ((climaxEntry && bar > 0) ||
            (phase === "climax" && level >= 1 && rand() < 0.4) ||
            (level === 2 && phase === "build" && rand() < 0.25))
        ) {
          placeNote(t, t, (lane + 2) % 4);
        }
        step += lenSteps;
      } else {
        step += 1;
      }

      // hard: sixteenth pickup notes between eighths
      if (level === 2 && phase === "climax" && rand() < 0.26) {
        const t16 = t + eighth / 2;
        if (t16 < durationSec - beat) {
          const d2 = Math.max(0, Math.min(9, degree + (rand() < 0.5 ? 1 : -1)));
          events.push({
            time: t16,
            dur: eighth * 0.5,
            type: "melody",
            midi: midiOf(d2),
            gain: 0.26,
          });
          placeNote(t16, t16, LANE_BY_DEGREE[d2] ?? 0);
        }
      }
    }
  }

  notes.sort((a, b) => a.time - b.time || a.lane - b.lane);
  notes.forEach((n, i) => {
    n.id = i;
    // A gold note roughly every 16 notes breaks the pattern at a moment
    // the player can still react to (it falls like any other note).
    if (i > 0 && i % 16 === 15) n.gold = true;
  });
  events.sort((a, b) => a.time - b.time);
  return { notes, events, durationSec };
}
