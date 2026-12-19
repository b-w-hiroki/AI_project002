import {
defineAction,
z,
type ActionsModule,
} from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const playShape = z.object({
  id: z.number(),
  songId: z.string(),
  score: z.number(),
  perfect: z.number(),
  great: z.number(),
  good: z.number(),
  miss: z.number(),
  maxCombo: z.number(),
  accuracy: z.number(),
  rank: z.string(),
  playedAt: z.string(),
});

const settingsShape = z.object({
  offsetMs: z.number(),
  musicOn: z.boolean(),
  sfxOn: z.boolean(),
});

// ---------------------------------------------------------------------------
// Score plausibility. These constants mirror client/src/game.ts (JUDGE_BASE,
// MAX_COMBO_MULTIPLIER, FEVER_MULTIPLIER, LONG_EXTRA_MAX_PER_HIT); keep them
// in sync if the scoring balance changes.
//
// Every point comes from a judged hit: base points (Perfect 300 / Great 200
// / Good 100) times the combo multiplier (at most x2) times the fever
// multiplier (at most x2), plus long-note extras (at most ~1000 per hit
// note). A real final score therefore lies between the plain base sum for
// its judgment breakdown and that sum at maximum multipliers plus the
// long-note allowance. Anything outside that band — a negative or huge
// value, or 0 despite landed hits — is corrupt and must never be saved,
// shown as a best, or celebrated. A genuine all-miss play scores exactly 0;
// it may sit in the history but is never a best.
const KNOWN_SONG_IDS = new Set(["asa-no-sanpo", "yoru-no-drive", "neon-rush"]);
const BASE_PERFECT = 300;
const BASE_GREAT = 200;
const BASE_GOOD = 100;
const MAX_MULTIPLIER = 2 * 2; // combo x2, fever x2
const LONG_EXTRA_MAX_PER_HIT = 1000;
const MAX_TOTAL_NOTES = 2000; // longest chart is well under this

interface PlayLike {
  songId: string;
  score: number;
  perfect: number;
  great: number;
  good: number;
  miss: number;
  maxCombo: number;
  accuracy: number;
  rank: string;
}

function expectedAccuracy(p: PlayLike): number {
  const total = p.perfect + p.great + p.good + p.miss;
  if (total === 0) return 0;
  return ((p.perfect + p.great * 0.7 + p.good * 0.4) / total) * 100;
}

function expectedRank(accuracy: number): string {
  if (accuracy >= 95) return "S";
  if (accuracy >= 85) return "A";
  if (accuracy >= 70) return "B";
  if (accuracy >= 50) return "C";
  return "D";
}

function isPlausiblePlay(p: PlayLike): boolean {
  if (!KNOWN_SONG_IDS.has(p.songId)) return false;
  const counts = [p.perfect, p.great, p.good, p.miss, p.maxCombo];
  if (counts.some((n) => !Number.isInteger(n) || n < 0)) return false;
  const hits = p.perfect + p.great + p.good;
  const total = hits + p.miss;
  if (total === 0 || total > MAX_TOTAL_NOTES) return false;
  if (p.maxCombo > hits) return false;
  if (!Number.isFinite(p.score) || !Number.isInteger(p.score) || p.score < 0)
    return false;
  const base =
    p.perfect * BASE_PERFECT + p.great * BASE_GREAT + p.good * BASE_GOOD;
  if (hits === 0) {
    if (p.score !== 0) return false;
  } else if (
    p.score < base ||
    p.score > base * MAX_MULTIPLIER + hits * LONG_EXTRA_MAX_PER_HIT
  ) {
    return false;
  }
  // Accuracy is stored rounded to 0.1 by the client; rank comes from the
  // unrounded value, so recompute both from the counts.
  const accuracy = expectedAccuracy(p);
  if (!Number.isFinite(p.accuracy) || Math.abs(p.accuracy - accuracy) > 0.06)
    return false;
  if (p.rank !== expectedRank(accuracy)) return false;
  return true;
}

/** Best score among plausible, positive-score rows; null when none exists. */
function bestScoreOf(rows: PlayLike[]): number | null {
  let best: number | null = null;
  for (const r of rows) {
    if (r.score > 0 && isPlausiblePlay(r) && (best === null || r.score > best))
      best = r.score;
  }
  return best;
}

export const Actions = {
  getState: defineAction({
    description:
      "Returns best score per song, recent play history, and saved settings for the rhythm game.",
    request: z.object({}),
    response: z.object({
      bests: z.array(
        z.object({ songId: z.string(), score: z.number(), rank: z.string() }),
      ),
      history: z.array(playShape),
      settings: settingsShape,
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.plays)
        .orderBy(desc(schema.plays.id))
        .limit(1000);
      // Implausible rows (e.g. a corrupt negative/huge score saved by an
      // older build) are discarded from every surface, and a 0-point play
      // never counts as a best.
      const valid = rows.filter((r) => isPlausiblePlay(r));
      const bestMap = new Map<string, { songId: string; score: number; rank: string }>();
      for (const r of valid) {
        if (r.score <= 0) continue;
        const cur = bestMap.get(r.songId);
        if (!cur || r.score > cur.score) {
          bestMap.set(r.songId, { songId: r.songId, score: r.score, rank: r.rank });
        }
      }
      const sRows = await db.select().from(schema.settings).where(eq(schema.settings.id, 1));
      const s = sRows[0];
      return {
        bests: [...bestMap.values()],
        history: valid.slice(0, 10).map((r) => ({
          id: r.id,
          songId: r.songId,
          score: r.score,
          perfect: r.perfect,
          great: r.great,
          good: r.good,
          miss: r.miss,
          maxCombo: r.maxCombo,
          accuracy: r.accuracy,
          rank: r.rank,
          playedAt: r.playedAt.toISOString(),
        })),
        settings: {
          offsetMs: s?.offsetMs ?? 0,
          musicOn: (s?.musicOn ?? 1) === 1,
          sfxOn: (s?.sfxOn ?? 1) === 1,
        },
      };
    },
  }),

  recordPlay: defineAction({
    description:
      "Records one finished play after checking the score agrees with its judgment breakdown, and reports whether it beat the previous best for that song.",
    request: z.object({
      songId: z.string().min(1).max(40),
      score: z.number().int().min(0).max(10_000_000),
      perfect: z.number().int().min(0).max(5000),
      great: z.number().int().min(0).max(5000),
      good: z.number().int().min(0).max(5000),
      miss: z.number().int().min(0).max(5000),
      maxCombo: z.number().int().min(0).max(5000),
      accuracy: z.number().min(0).max(100),
      rank: z.string().min(1).max(4),
    }),
    response: z.object({
      accepted: z.boolean(),
      isBest: z.boolean(),
      previousBest: z.number().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const prev = await db
        .select()
        .from(schema.plays)
        .where(eq(schema.plays.songId, args.songId));
      const previousBest = bestScoreOf(prev);
      if (!isPlausiblePlay(args)) {
        // Corrupt result: do not save it, do not celebrate it.
        return { accepted: false, isBest: false, previousBest };
      }
      await db.insert(schema.plays).values({
        songId: args.songId,
        score: args.score,
        perfect: args.perfect,
        great: args.great,
        good: args.good,
        miss: args.miss,
        maxCombo: args.maxCombo,
        accuracy: args.accuracy,
        rank: args.rank,
      });
      ctx.invalidateQueries();
      return {
        accepted: true,
        // 0 points is never a best, even with no prior record.
        isBest:
          args.score > 0 &&
          (previousBest === null || args.score > previousBest),
        previousBest,
      };
    },
  }),

  saveSettings: defineAction({
    description: "Saves the judgment offset and music/sound-effect toggles.",
    request: z.object({
      offsetMs: z.number().int().min(-200).max(200),
      musicOn: z.boolean(),
      sfxOn: z.boolean(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const values = {
        id: 1,
        offsetMs: args.offsetMs,
        musicOn: args.musicOn ? 1 : 0,
        sfxOn: args.sfxOn ? 1 : 0,
      };
      await db
        .insert(schema.settings)
        .values(values)
        .onConflictDoUpdate({ target: schema.settings.id, set: values });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
