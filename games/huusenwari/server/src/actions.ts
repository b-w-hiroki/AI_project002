import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc, max, count } from "drizzle-orm";
import * as schema from "./schema";

const rankSchema = z.enum(["S", "A", "B", "C", "D"]);

export const Actions = {
  getBest: defineAction({
    description: "Returns the saved best score, its rank, and how many games have been played.",
    request: z.object({}),
    response: z.object({
      bestScore: z.number().nullable(),
      bestRank: rankSchema.nullable(),
      plays: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [agg] = await db
        .select({ best: max(schema.scores.score), plays: count() })
        .from(schema.scores);
      if (!agg || agg.best === null) {
        return { bestScore: null, bestRank: null, plays: 0 };
      }
      const [top] = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score), desc(schema.scores.id))
        .limit(1);
      return {
        bestScore: agg.best,
        bestRank: top ? top.rank : null,
        plays: agg.plays,
      };
    },
  }),

  saveScore: defineAction({
    description: "Saves one finished 60-second game result and reports whether it is a new best.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      popped: z.number().int().min(0).max(10000),
      maxCombo: z.number().int().min(0).max(10000),
      rank: rankSchema,
    }),
    response: z.object({
      bestScore: z.number(),
      isNewBest: z.boolean(),
      plays: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [before] = await db
        .select({ best: max(schema.scores.score) })
        .from(schema.scores);
      const prevBest = before?.best ?? null;
      await db.insert(schema.scores).values({
        score: args.score,
        popped: args.popped,
        maxCombo: args.maxCombo,
        rank: args.rank,
      });
      const [agg] = await db
        .select({ best: max(schema.scores.score), plays: count() })
        .from(schema.scores);
      ctx.invalidateQueries();
      return {
        bestScore: agg?.best ?? args.score,
        isNewBest: prevBest === null || args.score > prevBest,
        plays: agg?.plays ?? 1,
      };
    },
  }),
} satisfies ActionsModule;
