import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc } from "drizzle-orm";
import * as schema from "./schema";

const rankEnum = z.enum(["S", "A", "B", "C", "D"]);

export const Actions = {
  getBest: defineAction({
    description: "Returns the best saved score for はなびうちあげ, or null if never played.",
    request: z.object({}),
    response: z.object({
      best: z
        .object({
          score: z.number(),
          stars: z.number(),
          maxCombo: z.number(),
          perfects: z.number(),
          rank: rankEnum,
        })
        .nullable(),
      plays: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score))
        .limit(1);
      const all = await db.select({ id: schema.scores.id }).from(schema.scores);
      const top = rows[0];
      return {
        best: top
          ? {
              score: top.score,
              stars: top.stars,
              maxCombo: top.maxCombo,
              perfects: top.perfects,
              rank: top.rank,
            }
          : null,
        plays: all.length,
      };
    },
  }),

  saveScore: defineAction({
    description: "Saves one finished 60-second run and reports whether it is a new best.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      stars: z.number().int().min(0).max(500),
      maxCombo: z.number().int().min(0).max(500),
      perfects: z.number().int().min(0).max(500),
      rank: rankEnum,
    }),
    response: z.object({
      isNewBest: z.boolean(),
      bestScore: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const prev = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score))
        .limit(1);
      const prevBest = prev[0]?.score ?? 0;
      await db.insert(schema.scores).values({
        score: args.score,
        stars: args.stars,
        maxCombo: args.maxCombo,
        perfects: args.perfects,
        rank: args.rank,
      });
      ctx.invalidateQueries();
      return {
        isNewBest: args.score > prevBest,
        bestScore: Math.max(prevBest, args.score),
      };
    },
  }),
} satisfies ActionsModule;
