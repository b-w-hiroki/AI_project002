import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc } from "drizzle-orm";
import * as schema from "./schema";

export const Actions = {
  getBest: defineAction({
    description: "ベストスコアと直近の記録を返す。",
    request: z.object({}),
    response: z.object({
      best: z.number(),
      plays: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score));
      return { best: rows[0]?.score ?? 0, plays: rows.length };
    },
  }),

  saveScore: defineAction({
    description: "1プレイの結果を保存し、ベストかどうかを返す。",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      shapes: z.number().int().min(0).max(200),
      rank: z.enum(["S", "A", "B", "C", "D"]),
    }),
    response: z.object({ best: z.number(), isBest: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const before = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score))
        .limit(1);
      const prevBest = before[0]?.score ?? 0;
      await db.insert(schema.scores).values({
        score: args.score,
        shapes: args.shapes,
        rank: args.rank,
      });
      ctx.invalidateQueries();
      return {
        best: Math.max(prevBest, args.score),
        isBest: args.score > prevBest && prevBest > 0,
      };
    },
  }),
} satisfies ActionsModule;
