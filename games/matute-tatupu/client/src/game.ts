// Pure game rules for まって！タップ. The server re-checks the same numbers
// in server/src/actions.ts before saving a play; keep them in sync.
//
// Core, one sentence: 「あおまるの機嫌が、次の待ち時間に効く我慢ゲーム」
// Waves: time (easy 1–3 → feints 4–6 → breather 7 → fast 8–9 → gold 10),
// risk (streak multiplier ×1→×4, reset by a foul), surprise (half-turn
// feint, reverse signal, gold signal). Restriction: 3 hearts — the third
// foul ends the game; a tap later than 1.5s scores 0 for that round.
//
// Mood (-3 sulking … +3 leaning in) carries between rounds: hits raise it,
// a foul drops it hard. Good mood shortens the next wait and makes gold
// signals likelier; sulking lengthens the wait and adds feints, but
// enduring that wait pays an endurance multiplier bonus on the hit.

export const ROUNDS = 10;
/** Fouls allowed before the game ends (hearts). */
export const MAX_FOULS = 3;
/** No tap this long after the signal = missed round, 0 points. */
export const SIGNAL_TIMEOUT_MS = 1500;
/** Faster than this is not a human reaction; treat as a foul guard. */
export const MIN_REACTION_MS = 60;
/** Penalty ms counted per foul/missed round in the stored average, so a
 *  short lucky game can never beat a full clean one. */
export const FOUL_PENALTY_MS = 1000;

export type Rank = "S" | "A" | "B" | "C";

/** One round's outcome: reaction ms, or null when invalid (foul / missed). */
export type RoundResult = number | null;

export type TapPhase = "waiting" | "feint" | "signal" | "judge";
export type TapJudgment = "hit" | "foul" | "missed" | "ignore";

/** Judge a tap. Anything before the green signal is a foul. */
export function judgeTap(phase: TapPhase, msSinceSignal: number): TapJudgment {
  if (phase === "judge") return "ignore";
  if (phase === "waiting" || phase === "feint") return "foul";
  if (msSinceSignal > SIGNAL_TIMEOUT_MS) return "missed";
  if (msSinceSignal < MIN_REACTION_MS) return "foul";
  return "hit";
}

/** Base points for a reaction time, before multipliers. A hit always scores. */
export function pointsForMs(ms: number): number {
  return Math.max(10, Math.min(140, Math.round((520 - ms) / 3)));
}

/** Streak multiplier: every 2 straight successes raise it, capped at ×4.
 *  A foul (or a miss) resets the streak to 0, back to ×1. */
export function multiplierForStreak(streak: number): number {
  return 1 + Math.min(3, Math.floor(Math.max(0, streak) / 2));
}

// ---- あおまるの機嫌 ---------------------------------------------------------

export const MOOD_MIN = -3;
export const MOOD_MAX = 3;

export function clampMood(mood: number): number {
  return Math.max(MOOD_MIN, Math.min(MOOD_MAX, Math.round(mood)));
}

/** Mood after a round: a hit cheers him up one step, a foul makes him
 *  sulk two steps, a miss one. Recovery takes as many hits as the drop. */
export function nextMood(mood: number, outcome: "hit" | "foul" | "missed"): number {
  const delta = outcome === "hit" ? 1 : outcome === "foul" ? -2 : -1;
  return clampMood(mood + delta);
}

/** Wait-time factor from mood: leaning in (positive) shortens the wait,
 *  sulking (negative) stretches it. Practice (mood 0) is untouched. */
export function moodWaitFactor(mood: number): number {
  const m = clampMood(mood);
  return m > 0 ? 1 - 0.09 * m : 1 - 0.16 * m;
}

/** Chance a non-final round's signal turns gold, by mood. Only a bird
 *  already leaning in (2+ good rounds) offers it. */
export function goldChance(mood: number): number {
  const m = clampMood(mood);
  if (m >= 3) return 0.35;
  if (m >= 2) return 0.2;
  return 0;
}

/** Enduring a sulky wait pays: bonus multiplier added on the hit. */
export function enduranceBonus(mood: number): number {
  const m = clampMood(mood);
  if (m <= -2) return 2;
  if (m === -1) return 1;
  return 0;
}

/** Total multiplier for a hit: streak × plus the endurance bonus. */
export function totalMultiplier(streak: number, mood: number): number {
  return multiplierForStreak(streak) + enduranceBonus(mood);
}

export function rankForAverage(averageMs: number): Rank {
  if (averageMs < 230) return "S";
  if (averageMs < 280) return "A";
  if (averageMs < 340) return "B";
  return "C";
}

/** Rank from the average of successful taps; running out of hearts (3 fouls)
 *  or landing no hit at all caps the rank at C. */
export function rankForGame(hitAverageMs: number | null, fouls: number): Rank {
  if (hitAverageMs === null || fouls >= MAX_FOULS) return "C";
  return rankForAverage(hitAverageMs);
}

/** Seconds still needed to reach the next rank, or null at S / capped. */
export function nextRankGap(
  hitAverageMs: number | null,
  fouls: number,
): { rank: Rank; gapMs: number } | null {
  if (hitAverageMs === null || fouls >= MAX_FOULS) return null;
  if (hitAverageMs < 230) return null;
  if (hitAverageMs < 280) return { rank: "S", gapMs: hitAverageMs - 229 };
  if (hitAverageMs < 340) return { rank: "A", gapMs: hitAverageMs - 279 };
  return { rank: "B", gapMs: hitAverageMs - 339 };
}

export function summarize(rounds: RoundResult[], fouls: number): {
  /** Average of successful taps only (what the player sees), null if none. */
  hitAverageMs: number | null;
  /** Penalty average stored for best-record comparison. */
  penaltyAverageMs: number;
  fastestMs: number | null;
  hits: number;
  rank: Rank;
} {
  const valid = rounds.filter((r): r is number => r !== null);
  const hitAverageMs = valid.length
    ? Math.round(valid.reduce((a, b) => a + b, 0) / valid.length)
    : null;
  const total = rounds.reduce<number>(
    (sum, r) => sum + (r === null ? FOUL_PENALTY_MS : r),
    0,
  );
  const penaltyAverageMs = rounds.length ? Math.round(total / rounds.length) : FOUL_PENALTY_MS;
  return {
    hitAverageMs,
    penaltyAverageMs,
    fastestMs: valid.length ? Math.min(...valid) : null,
    hits: valid.length,
    rank: rankForGame(hitAverageMs, fouls),
  };
}

/** Short praise for a single reaction time. */
export function reactionWord(ms: number): string {
  if (ms < 180) return "神速！";
  if (ms < 230) return "はやい！";
  if (ms < 290) return "いいね！";
  if (ms < 360) return "ふつう";
  return "おそめ…";
}

/** "0.23秒" — reaction times read as seconds everywhere in the UI. */
export function formatSec(ms: number): string {
  return `${(ms / 1000).toFixed(2)}秒`;
}

// ---- 称号 (titles) -------------------------------------------------------

const TITLE_LADDER: { min: number; title: string }[] = [
  { min: 2400, title: "0.2秒の支配者" },
  { min: 1700, title: "我慢の達人" },
  { min: 1100, title: "反射の職人" },
  { min: 600, title: "まあまあ我慢できた人" },
  { min: 0, title: "あおまるの弟子" },
];

export function titleFor(score: number, fouls: number): string {
  // Running out of hearts earns the funny title below 職人.
  if (fouls >= MAX_FOULS && score < 1100) return "フライング王";
  return TITLE_LADDER.find((t) => score >= t.min)?.title ?? "あおまるの弟子";
}

/** Points still needed for the next title up, or null at the top. */
export function nextTitleGap(
  score: number,
): { title: string; gap: number } | null {
  const above = [...TITLE_LADDER].reverse().find((t) => t.min > score);
  return above ? { title: above.title, gap: above.min - score } : null;
}

// ---- あおまるのセリフ ------------------------------------------------------

export const FOUL_TAUNTS = [
  "ぷっ、はやすぎ！",
  "まだ振り向いてないよ？",
  "指だけ先にゴールしたね",
  "我慢、そこで終了〜",
  "ひっかかった、ひっかかった！",
];

export const MISSED_TAUNTS = [
  "……寝てた？",
  "合図、とっくに出たよ",
  "我慢しすぎも負けなんだな",
  "おーい、帰ってきてー",
];

export const FAST_LINES = ["うわ、見えたの！？", "目、ついてる？", "ま、まぐれだよね…？"];
export const GOOD_LINES = ["やるじゃん", "その調子、その調子", "あおまる、ちょっと焦った"];
export const SLOW_LINES = ["まあ、こんなもんか", "次は本気出して？", "あくびが出ちゃった"];

export function hitLine(ms: number, rand: () => number = Math.random): string {
  const pool = ms < 230 ? FAST_LINES : ms < 320 ? GOOD_LINES : SLOW_LINES;
  return pool[Math.floor(rand() * pool.length)] ?? pool[0] ?? "";
}

export function pickLine(pool: string[], rand: () => number = Math.random): string {
  return pool[Math.floor(rand() * pool.length)] ?? pool[0] ?? "";
}

// ---- Round planning --------------------------------------------------------

export type RoundKind = "practice" | "easy" | "feint" | "breather" | "fast" | "gold";

/** The time wave, fixed by round so the shape of a game is learnable:
 *  1 practice, 2–3 easy, 4–6 feints, 7 breather, 8–9 fast, 10 gold. */
export function roundKind(roundIndex: number): RoundKind {
  if (roundIndex === 0) return "practice";
  if (roundIndex <= 2) return "easy";
  if (roundIndex <= 5) return "feint";
  if (roundIndex === 6) return "breather";
  if (roundIndex <= 8) return "fast";
  return "gold";
}

export interface Feint {
  atMs: number;
  durationMs: number;
  /** "half": あおまる half-turns on yellow, 「まだだよ」.
   *  "reverse": 「いま…じゃない」 — the words tease, the color says no. */
  kind: "half" | "reverse";
}

export interface RoundPlan {
  kind: RoundKind;
  /** ms from round start until the real (green / gold) signal. */
  signalAtMs: number;
  feints: Feint[];
  /** Gold signal: points doubled. */
  gold: boolean;
}

function between(rand: () => number, lo: number, hi: number): number {
  return Math.round(lo + rand() * (hi - lo));
}

/**
 * Plan one round. Round 1 is practice: ~1.2s wait, no feint, so the first
 * success lands inside 10 seconds of tapping はじめる.
 *
 * Mood bends the plan: good mood shortens the wait and may turn the signal
 * gold; sulking stretches the wait and adds a feint (even on easy rounds,
 * though the breather stays quiet — the wave shape holds).
 */
export function planRound(
  roundIndex: number,
  rand: () => number = Math.random,
  mood = 0,
): RoundPlan {
  const kind = roundKind(roundIndex);
  const m = clampMood(mood);
  let baseMs: number;

  switch (kind) {
    case "practice":
      baseMs = between(rand, 1100, 1300);
      break;
    case "easy":
      baseMs = between(rand, 1400, 2600);
      break;
    case "feint":
      baseMs = between(rand, 2200, 3600);
      break;
    case "breather":
      // Long, quiet wait — tension with no tricks.
      baseMs = between(rand, 3600, 4600);
      break;
    case "fast":
      baseMs = between(rand, 1400, 2300);
      break;
    case "gold":
      baseMs = between(rand, 2000, 3300);
      break;
  }

  const signalAtMs =
    kind === "practice"
      ? baseMs
      : Math.max(850, Math.min(6200, Math.round(baseMs * moodWaitFactor(m))));

  // Gold: the final round always; a leaning-in bird offers it earlier too.
  const gold =
    kind === "gold" ||
    (roundIndex >= 2 && goldChance(m) > 0 && rand() < goldChance(m));

  // How many feints this round springs.
  let desired = 0;
  if (kind === "feint" || kind === "fast" || kind === "gold") {
    desired = 1;
    // Round 6 sometimes teases twice.
    if (roundIndex === 5 && rand() < 0.5) desired = 2;
    // Sulking: one more tease than usual.
    if (m <= -1) desired = Math.max(desired, 2);
  } else if (kind === "easy" && m <= -2) {
    // Deep sulk breaks even the easy rounds (never practice/breather).
    desired = 1;
  }

  const feints: Feint[] = [];
  if (desired > 0) {
    // Feints stay clear of the start (the round must read as "waiting")
    // and clear of the real signal (a feint never masks it).
    const lo = kind === "fast" ? 450 : 700;
    const endLimit = signalAtMs - 180;
    const reverseFirst = roundIndex === 5 || roundIndex === 8;
    let durations = Array.from({ length: desired }, (_, i) =>
      i === 0 && reverseFirst
        ? between(rand, 520, 650)
        : between(rand, 440, 600),
    );
    const gap = 140;
    const needed = () =>
      durations.reduce((a, b) => a + b, 0) + gap * Math.max(0, durations.length - 1);
    // Shrink, then drop, until the teases fit before the signal.
    if (lo + needed() > endLimit && durations.length > 0) {
      const scale = (endLimit - lo - gap * (durations.length - 1)) /
        durations.reduce((a, b) => a + b, 0);
      durations = durations.map((d) => Math.max(320, Math.floor(d * scale)));
    }
    while (durations.length > 1 && lo + needed() > endLimit) durations.pop();
    if (durations.length > 0 && lo + needed() <= endLimit) {
      // Distribute the slack before/between feints so timing stays random
      // but feints never overlap each other or the signal.
      const slack = endLimit - lo - needed();
      const weights = durations.map(() => 0.25 + rand());
      const weightSum = weights.reduce((a, b) => a + b, 0);
      let cursor = lo;
      durations.forEach((durationMs, i) => {
        cursor += Math.round((slack * (weights[i] ?? 0)) / weightSum);
        feints.push({
          atMs: cursor,
          durationMs,
          kind: i === 0 && reverseFirst ? "reverse" : "half",
        });
        cursor += durationMs + gap;
      });
    }
  }

  return { kind, signalAtMs, feints, gold };
}
