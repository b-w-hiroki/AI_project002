import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc, max } from "drizzle-orm";
import * as schema from "./schema";

export const Actions = {
  getBest: defineAction({
    description: "ベストスコアとプレイ回数を返す。",
    request: z.object({}),
    response: z.object({ best: z.number(), plays: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({ best: max(schema.scores.score) })
        .from(schema.scores);
      const all = await db.select({ id: schema.scores.id }).from(schema.scores);
      return { best: rows[0]?.best ?? 0, plays: all.length };
    },
  }),

  saveScore: defineAction({
    description: "1プレイ分のスコアを保存し、ベスト更新かどうかを返す。",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      correct: z.number().int().min(0).max(200),
      total: z.number().int().min(0).max(200),
    }),
    response: z.object({ best: z.number(), isNewBest: z.boolean(), plays: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const before = await db
        .select({ score: schema.scores.score })
        .from(schema.scores)
        .orderBy(desc(schema.scores.score))
        .limit(1);
      const prevBest = before[0]?.score ?? 0;
      await db.insert(schema.scores).values({
        score: args.score,
        correct: args.correct,
        total: args.total,
      });
      const all = await db.select({ id: schema.scores.id }).from(schema.scores);
      ctx.invalidateQueries();
      return {
        best: Math.max(prevBest, args.score),
        isNewBest: args.score > prevBest,
        plays: all.length,
      };
    },
  }),
} satisfies ActionsModule;
