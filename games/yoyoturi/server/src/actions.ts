import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc } from "drizzle-orm";
import * as schema from "./schema";

export const Actions = {
  getBest: defineAction({
    description: "ヨーヨーつりのベストスコアと直近の記録を返す。",
    request: z.object({}),
    response: z.object({
      best: z.number(),
      plays: z.number(),
      recent: z.array(z.object({ score: z.number(), caught: z.number(), rank: z.string() })),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.scores).orderBy(desc(schema.scores.score));
      const recentRows = await db.select().from(schema.scores).orderBy(desc(schema.scores.id)).limit(5);
      return {
        best: rows[0]?.score ?? 0,
        plays: rows.length,
        recent: recentRows.map((r) => ({ score: r.score, caught: r.caught, rank: r.rank })),
      };
    },
  }),
  saveScore: defineAction({
    description: "ヨーヨーつり1プレイの結果を保存し、ベスト更新かどうかを返す。",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      caught: z.number().int().min(0).max(500),
      rank: z.enum(["S", "A", "B", "C", "D"]),
    }),
    response: z.object({ best: z.number(), isBest: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const before = await db.select().from(schema.scores).orderBy(desc(schema.scores.score)).limit(1);
      const prevBest = before[0]?.score ?? 0;
      await db.insert(schema.scores).values({ score: args.score, caught: args.caught, rank: args.rank });
      ctx.invalidateQueries();
      return { best: Math.max(prevBest, args.score), isBest: args.score > prevBest && prevBest > 0 ? true : args.score > prevBest };
    },
  }),
} satisfies ActionsModule;
