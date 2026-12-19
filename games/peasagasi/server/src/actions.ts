import {
defineAction,
z,
type ActionsModule,
} from "@hatch/space-sdk";
import { desc, sql } from "drizzle-orm";
import * as schema from "./schema";

// Rank thresholds mirror client/src/game.ts (RANK_THRESHOLDS); keep in sync.
function rankFor(score: number): "S" | "A" | "B" | "C" {
  if (score >= 3500) return "S";
  if (score >= 2400) return "A";
  if (score >= 1400) return "B";
  return "C";
}

const playShape = z.object({
  id: z.number(),
  score: z.number(),
  pairs: z.number(),
  maxCombo: z.number(),
  boards: z.number(),
  rank: z.enum(["S", "A", "B", "C"]),
  playedAt: z.string(),
});

export const Actions = {
  getState: defineAction({
    description:
      "Returns the best score so far, total plays, and the most recent runs of ペアさがし.",
    request: z.object({}),
    response: z.object({
      best: playShape.nullable(),
      totalPlays: z.number(),
      recent: z.array(playShape),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.plays)
        .orderBy(desc(schema.plays.playedAt), desc(schema.plays.id))
        .limit(5);
      const [agg] = await db
        .select({
          total: sql<number>`count(*)`,
          bestScore: sql<number | null>`max(${schema.plays.score})`,
        })
        .from(schema.plays);
      let best: z.infer<typeof playShape> | null = null;
      if (agg?.bestScore != null) {
        const [bestRow] = await db
          .select()
          .from(schema.plays)
          .orderBy(desc(schema.plays.score), desc(schema.plays.id))
          .limit(1);
        if (bestRow) best = toPlay(bestRow);
      }
      return {
        best,
        totalPlays: agg?.total ?? 0,
        recent: rows.map(toPlay),
      };
    },
  }),

  savePlay: defineAction({
    description:
      "Saves one finished 60-second run and reports whether it set a new best score.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      pairs: z.number().int().min(0).max(80),
      maxCombo: z.number().int().min(0).max(80),
      boards: z.number().int().min(0).max(10),
    }),
    response: z.object({
      rank: z.enum(["S", "A", "B", "C"]),
      isNewBest: z.boolean(),
      previousBest: z.number().nullable(),
      best: z.number(),
    }),
    async handler(ctx, args) {
      // Plausibility: a pair pays at most (100 + 20 per combo step) doubled
      // in fever, and each cleared board adds 300. Anything beyond that band
      // is corrupt and must never become the best.
      const maxScore =
        args.pairs * 2 * (100 + 20 * Math.max(0, args.pairs - 1)) +
        args.boards * 300;
      if (args.score > maxScore || (args.pairs === 0 && args.score !== 0)) {
        throw new Error("スコアの値が不正なため保存できませんでした");
      }
      if (args.maxCombo > args.pairs) {
        throw new Error("コンボの値が不正なため保存できませんでした");
      }

      const db = ctx.db<typeof schema>();
      const [agg] = await db
        .select({ bestScore: sql<number | null>`max(${schema.plays.score})` })
        .from(schema.plays);
      const previousBest = agg?.bestScore ?? null;
      const rank = rankFor(args.score);
      await db.insert(schema.plays).values({
        score: args.score,
        pairs: args.pairs,
        maxCombo: args.maxCombo,
        boards: args.boards,
        rank,
      });
      ctx.invalidateQueries();
      const isNewBest =
        args.score > 0 && (previousBest === null || args.score > previousBest);
      return {
        rank,
        isNewBest,
        previousBest,
        best: Math.max(previousBest ?? 0, args.score),
      };
    },
  }),
} satisfies ActionsModule;

function toPlay(row: typeof schema.plays.$inferSelect) {
  return {
    id: row.id,
    score: row.score,
    pairs: row.pairs,
    maxCombo: row.maxCombo,
    boards: row.boards,
    rank: row.rank,
    playedAt: row.playedAt.toISOString(),
  };
}
