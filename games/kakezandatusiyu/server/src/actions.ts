import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const bestShape = z.object({
  score: z.number(),
  correct: z.number(),
  total: z.number(),
  maxCombo: z.number(),
  distance: z.number(),
  rank: z.enum(["S", "A", "B", "C", "D"]),
  plays: z.number(),
});

const progressShape = z.object({
  danPoints: z.number(),
  bestByTier: z.array(z.number()),
});

/* 段位ポイント: 正解数×桁の重み + ランクボーナス。難しい桁ほど早く上がる。 */
const TIER_WEIGHT = [1, 2, 4];
const RANK_BONUS: Record<string, number> = { S: 35, A: 20, B: 10, C: 5, D: 0 };

export const Actions = {
  getBest: defineAction({
    description:
      "Returns the saved best score, cumulative 段位 points, and best score per digit tier for かけざんダッシュ.",
    request: z.object({}),
    response: z.object({ best: bestShape.nullable(), progress: progressShape }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.best).where(eq(schema.best.id, 1));
      const [prog] = await db.select().from(schema.progress).where(eq(schema.progress.id, 1));
      return {
        best: row
          ? {
              score: row.score,
              correct: row.correct,
              total: row.total,
              maxCombo: row.maxCombo,
              distance: row.distance,
              rank: row.rank,
              plays: row.plays,
            }
          : null,
        progress: {
          danPoints: prog?.danPoints ?? 0,
          bestByTier: [prog?.bestTier1 ?? 0, prog?.bestTier2 ?? 0, prog?.bestTier3 ?? 0],
        },
      };
    },
  }),

  submitResult: defineAction({
    description:
      "Records a finished 60-second run at the chosen digit tier, updates the overall and per-tier bests, adds 段位 points, and returns the new state.",
    request: z.object({
      score: z.number().int().min(0).max(120000),
      correct: z.number().int().min(0).max(300),
      total: z.number().int().min(0).max(300),
      maxCombo: z.number().int().min(0).max(300),
      distance: z.number().int().min(0).max(10000),
      rank: z.enum(["S", "A", "B", "C", "D"]),
      tier: z.number().int().min(1).max(3),
    }),
    response: z.object({
      best: bestShape,
      isNewBest: z.boolean(),
      isTierBest: z.boolean(),
      danGain: z.number(),
      progress: progressShape,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.best).where(eq(schema.best.id, 1));
      const [prog] = await db.select().from(schema.progress).where(eq(schema.progress.id, 1));
      const plays = (row?.plays ?? 0) + 1;
      const isNewBest = !row || args.score > row.score;
      const kept = isNewBest
        ? {
            score: args.score,
            correct: args.correct,
            total: args.total,
            maxCombo: args.maxCombo,
            distance: args.distance,
            rank: args.rank,
          }
        : {
            score: row.score,
            correct: row.correct,
            total: row.total,
            maxCombo: row.maxCombo,
            distance: row.distance,
            rank: row.rank,
          };
      const bestValues = { id: 1, ...kept, plays, updatedAt: new Date() };

      const prevTierBests = [prog?.bestTier1 ?? 0, prog?.bestTier2 ?? 0, prog?.bestTier3 ?? 0];
      const tierIdx = args.tier - 1;
      const isTierBest = args.score > (prevTierBests[tierIdx] ?? 0) && args.score > 0;
      const bestByTier = prevTierBests.map((v, i) => (i === tierIdx ? Math.max(v, args.score) : v));
      const danGain =
        args.correct * (TIER_WEIGHT[tierIdx] ?? 1) + (RANK_BONUS[args.rank] ?? 0);
      const danPoints = (prog?.danPoints ?? 0) + danGain;
      const progValues = {
        id: 1,
        danPoints,
        bestTier1: bestByTier[0] ?? 0,
        bestTier2: bestByTier[1] ?? 0,
        bestTier3: bestByTier[2] ?? 0,
        updatedAt: new Date(),
      };

      if (row) {
        await db.update(schema.best).set(bestValues).where(eq(schema.best.id, 1));
      } else {
        await db.insert(schema.best).values(bestValues);
      }
      if (prog) {
        await db.update(schema.progress).set(progValues).where(eq(schema.progress.id, 1));
      } else {
        await db.insert(schema.progress).values(progValues);
      }
      ctx.invalidateQueries();
      return {
        best: { ...kept, plays },
        isNewBest,
        isTierBest,
        danGain,
        progress: { danPoints, bestByTier },
      };
    },
  }),
} satisfies ActionsModule;
