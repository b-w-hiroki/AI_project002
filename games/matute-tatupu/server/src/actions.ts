import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { asc, desc, eq, isNotNull } from "drizzle-orm";
import * as schema from "./schema";

// Mirrors client/src/game.ts; keep the numbers in sync.
const ROUNDS = 10;
const MAX_FOULS = 3;
const FOUL_PENALTY_MS = 1000;
const MIN_REACTION_MS = 60;
const MAX_REACTION_MS = 1500;

type Rank = "S" | "A" | "B" | "C";

function rankForAverage(averageMs: number): Rank {
  if (averageMs < 230) return "S";
  if (averageMs < 280) return "A";
  if (averageMs < 340) return "B";
  return "C";
}

/** Rank from the average of successful taps; 3 fouls (hearts out) or no
 *  hit at all caps the rank at C. Mirrors game.ts rankForGame. */
function rankForGame(hitAverageMs: number | null, fouls: number): Rank {
  if (hitAverageMs === null || fouls >= MAX_FOULS) return "C";
  return rankForAverage(hitAverageMs);
}

const playShape = z.object({
  id: z.number(),
  averageMs: z.number(),
  fastestMs: z.number().nullable(),
  rank: z.enum(["S", "A", "B", "C"]),
  fouls: z.number(),
  score: z.number().nullable(),
  rounds: z.array(z.number().nullable()),
  playedAt: z.string(),
});

function toPlay(row: typeof schema.plays.$inferSelect) {
  let rounds: (number | null)[] = [];
  try {
    const parsed: unknown = JSON.parse(row.roundsJson);
    if (Array.isArray(parsed)) {
      rounds = parsed.map((v) => (typeof v === "number" ? v : null));
    }
  } catch {
    rounds = [];
  }
  return {
    id: row.id,
    averageMs: row.averageMs,
    fastestMs: row.fastestMs,
    rank: row.rank,
    fouls: row.fouls,
    score: row.score,
    rounds,
    playedAt: row.playedAt.toISOString(),
  };
}

export const Actions = {
  getState: defineAction({
    description:
      "Returns the best play (lowest average), recent plays, total play count, and the sound setting.",
    request: z.object({}),
    response: z.object({
      best: playShape.nullable(),
      bestScore: z.number().nullable(),
      recent: z.array(playShape),
      playCount: z.number(),
      soundOn: z.boolean(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const bestRows = await db
        .select()
        .from(schema.plays)
        .orderBy(asc(schema.plays.averageMs), asc(schema.plays.id))
        .limit(1);
      const recentRows = await db
        .select()
        .from(schema.plays)
        .orderBy(desc(schema.plays.id))
        .limit(5);
      const all = await db.select({ id: schema.plays.id }).from(schema.plays);
      const settingRows = await db
        .select()
        .from(schema.settings)
        .where(eq(schema.settings.id, 1))
        .limit(1);
      const bestScoreRows = await db
        .select({ score: schema.plays.score })
        .from(schema.plays)
        .where(isNotNull(schema.plays.score))
        .orderBy(desc(schema.plays.score))
        .limit(1);
      const best = bestRows[0];
      return {
        best: best ? toPlay(best) : null,
        bestScore: bestScoreRows[0]?.score ?? null,
        recent: recentRows.map(toPlay),
        playCount: all.length,
        soundOn: (settingRows[0]?.soundOn ?? 1) === 1,
      };
    },
  }),

  savePlay: defineAction({
    description:
      "Saves one finished game of up to 10 rounds (rounds: reaction ms or null per foul/miss; the game ends early at 3 fouls) and reports whether it is a new best.",
    request: z.object({
      rounds: z
        .array(z.number().int().nullable())
        .min(MAX_FOULS)
        .max(ROUNDS),
      // Final points; bounded by the streak/endurance/gold multiplier
      // math (base ≤140, multiplier ≤×4, gold ×2, gold possible before
      // the final round when the bird is in a good mood) with headroom.
      score: z.number().int().min(0).max(9000).optional(),
      fouls: z.number().int().min(0).max(MAX_FOULS).optional(),
    }),
    response: z.object({
      play: playShape,
      isNewBest: z.boolean(),
      previousBestMs: z.number().nullable(),
      isNewBestScore: z.boolean(),
      previousBestScore: z.number().nullable(),
    }),
    async handler(ctx, args) {
      const rounds = args.rounds;
      for (const r of rounds) {
        if (r !== null && (r < MIN_REACTION_MS || r > MAX_REACTION_MS)) {
          throw new Error("反応時間が記録できる範囲を超えています");
        }
      }
      const invalid = rounds.filter((r) => r === null).length;
      // Fouls are a subset of the invalid rounds (the rest are misses).
      // A game shorter than 10 rounds must have ended on the 3rd foul.
      const fouls = args.fouls ?? invalid;
      if (fouls > invalid || (rounds.length < ROUNDS && fouls < MAX_FOULS)) {
        throw new Error("記録の内容がゲームのルールと合いません");
      }
      const total = rounds.reduce<number>(
        (sum, r) => sum + (r === null ? FOUL_PENALTY_MS : r),
        0,
      );
      const averageMs = Math.round(total / rounds.length);
      const valid = rounds.filter((r): r is number => r !== null);
      const fastestMs = valid.length ? Math.min(...valid) : null;
      const hitAverageMs = valid.length
        ? Math.round(valid.reduce((a, b) => a + b, 0) / valid.length)
        : null;
      const rank = rankForGame(hitAverageMs, fouls);

      const db = ctx.db<typeof schema>();
      const bestRows = await db
        .select()
        .from(schema.plays)
        .orderBy(asc(schema.plays.averageMs), asc(schema.plays.id))
        .limit(1);
      const previousBestMs = bestRows[0]?.averageMs ?? null;
      const bestScoreRows = await db
        .select({ score: schema.plays.score })
        .from(schema.plays)
        .where(isNotNull(schema.plays.score))
        .orderBy(desc(schema.plays.score))
        .limit(1);
      const previousBestScore = bestScoreRows[0]?.score ?? null;
      const score = args.score ?? null;

      const [inserted] = await db
        .insert(schema.plays)
        .values({
          averageMs,
          fastestMs,
          rank,
          fouls,
          score,
          roundsJson: JSON.stringify(rounds),
        })
        .returning();
      if (!inserted) throw new Error("記録を保存できませんでした");
      ctx.invalidateQueries();
      return {
        play: toPlay(inserted),
        isNewBest: previousBestMs === null || averageMs < previousBestMs,
        previousBestMs,
        isNewBestScore:
          score !== null &&
          (previousBestScore === null || score > previousBestScore),
        previousBestScore,
      };
    },
  }),

  setSound: defineAction({
    description: "Saves the sound on/off setting.",
    request: z.object({ soundOn: z.boolean() }),
    response: z.object({ soundOn: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.settings)
        .values({ id: 1, soundOn: args.soundOn ? 1 : 0 })
        .onConflictDoUpdate({
          target: schema.settings.id,
          set: { soundOn: args.soundOn ? 1 : 0 },
        });
      ctx.invalidateQueries();
      return { soundOn: args.soundOn };
    },
  }),
} satisfies ActionsModule;
