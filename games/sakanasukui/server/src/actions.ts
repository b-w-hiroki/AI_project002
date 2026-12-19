import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc, sql } from "drizzle-orm";
import * as schema from "./schema";

const rankSchema = z.enum(["S", "A", "B", "C", "D"]);

export const Actions = {
  getBest: defineAction({
    description: "Returns the best saved score and how many games have been played.",
    request: z.object({}),
    response: z.object({
      best: z.number().int().nullable(),
      plays: z.number().int(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({ score: schema.scores.score })
        .from(schema.scores)
        .orderBy(desc(schema.scores.score))
        .limit(1);
      const counted = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.scores);
      return {
        best: rows[0]?.score ?? null,
        plays: counted[0]?.n ?? 0,
      };
    },
  }),

  saveScore: defineAction({
    description: "Saves one finished game's score and reports whether it is a new best.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      caught: z.number().int().min(0).max(500),
      maxCombo: z.number().int().min(0).max(500),
      rank: rankSchema,
    }),
    response: z.object({
      best: z.number().int(),
      isNewBest: z.boolean(),
      plays: z.number().int(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const before = await db
        .select({ score: schema.scores.score })
        .from(schema.scores)
        .orderBy(desc(schema.scores.score))
        .limit(1);
      const previousBest = before[0]?.score ?? null;
      await db.insert(schema.scores).values({
        score: args.score,
        caught: args.caught,
        maxCombo: args.maxCombo,
        rank: args.rank,
      });
      const counted = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.scores);
      ctx.invalidateQueries();
      return {
        best: Math.max(previousBest ?? 0, args.score),
        isNewBest: previousBest !== null && args.score > previousBest,
        plays: counted[0]?.n ?? 1,
      };
    },
  }),
} satisfies ActionsModule;
