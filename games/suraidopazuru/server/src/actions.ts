import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc } from "drizzle-orm";
import * as schema from "./schema";

const rankSchema = z.enum(["S", "A", "B", "C", "D"]);

export const Actions = {
  getBest: defineAction({
    description: "ベストスコアと直近の記録を返す",
    request: z.object({}),
    response: z.object({
      best: z.number().nullable(),
      plays: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score));
      const top = rows[0];
      return { best: top ? top.score : null, plays: rows.length };
    },
  }),

  saveScore: defineAction({
    description: "1プレイの結果を保存し、ベスト更新かどうかを返す",
    request: z.object({
      score: z.number().int().min(0).max(999999),
      completed: z.number().int().min(0).max(99),
      moves: z.number().int().min(0).max(9999),
      rank: rankSchema,
    }),
    response: z.object({
      best: z.number(),
      isNewBest: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const before = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score))
        .limit(1);
      const prevBest = before[0]?.score ?? null;
      await db.insert(schema.scores).values({
        score: args.score,
        completed: args.completed,
        moves: args.moves,
        rank: args.rank,
      });
      ctx.invalidateQueries();
      return {
        best: Math.max(prevBest ?? 0, args.score),
        isNewBest: prevBest === null || args.score > prevBest,
      };
    },
  }),
} satisfies ActionsModule;
