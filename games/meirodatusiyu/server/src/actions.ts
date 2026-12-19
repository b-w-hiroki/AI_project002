import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const bestShape = z.object({
  clears: z.number(),
  stars: z.number(),
  score: z.number(),
  rank: z.enum(["S", "A", "B", "C"]),
  plays: z.number(),
});

export const Actions = {
  getBest: defineAction({
    description: "めいろダッシュのベスト記録とプレイ回数を返す。",
    request: z.object({}),
    response: z.object({ best: bestShape.nullable() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.gameBest).where(eq(schema.gameBest.id, 1));
      const row = rows[0];
      if (!row || row.plays === 0) return { best: null };
      return { best: { clears: row.clears, stars: row.stars, score: row.score, rank: row.rank, plays: row.plays } };
    },
  }),

  saveResult: defineAction({
    description: "1プレイの結果を保存し、ベストを更新したかどうかを返す。",
    request: z.object({
      clears: z.number().int().min(0).max(99),
      stars: z.number().int().min(0).max(999),
      score: z.number().int().min(0).max(999999),
      rank: z.enum(["S", "A", "B", "C"]),
    }),
    response: z.object({ best: bestShape, isNewRecord: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.gameBest).where(eq(schema.gameBest.id, 1));
      const prev = rows[0];
      const isNewRecord = !prev || prev.plays === 0 || args.score > prev.score;
      const best = isNewRecord
        ? { clears: args.clears, stars: args.stars, score: args.score, rank: args.rank, plays: (prev?.plays ?? 0) + 1 }
        : { clears: prev.clears, stars: prev.stars, score: prev.score, rank: prev.rank, plays: prev.plays + 1 };
      if (prev) {
        await db.update(schema.gameBest).set({ ...best, updatedAt: new Date() }).where(eq(schema.gameBest.id, 1));
      } else {
        await db.insert(schema.gameBest).values({ id: 1, ...best, updatedAt: new Date() });
      }
      ctx.invalidateQueries();
      return { best, isNewRecord };
    },
  }),
} satisfies ActionsModule;
