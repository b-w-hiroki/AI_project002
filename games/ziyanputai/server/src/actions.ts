import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc, max } from "drizzle-orm";
import * as schema from "./schema";

const rankSchema = z.enum(["S", "A", "B", "C", "D"]);

export const Actions = {
  getStats: defineAction({
    description: "ベスト記録とプレイ回数を返す",
    request: z.object({}),
    response: z.object({
      best: z.number().nullable(),
      bestRank: rankSchema.nullable(),
      plays: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.total));
      const top = rows[0];
      return {
        best: top ? top.total : null,
        bestRank: top ? top.rank : null,
        plays: rows.length,
      };
    },
  }),

  saveScore: defineAction({
    description: "1プレイの結果を保存し、自己ベストかどうかを返す",
    request: z.object({
      total: z.number().min(0).max(2000),
      rank: rankSchema,
      jumps: z.number().int().min(0).max(100),
      perfects: z.number().int().min(0).max(100),
      bestJump: z.number().min(0).max(200),
      feverCount: z.number().int().min(0).max(50),
    }),
    response: z.object({
      best: z.number(),
      isRecord: z.boolean(),
      plays: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const before = await db
        .select({ value: max(schema.scores.total) })
        .from(schema.scores);
      const prevBest = before[0]?.value ?? null;
      await db.insert(schema.scores).values({
        total: args.total,
        rank: args.rank,
        jumps: args.jumps,
        perfects: args.perfects,
        bestJump: args.bestJump,
        feverCount: args.feverCount,
      });
      const all = await db.select({ id: schema.scores.id }).from(schema.scores);
      ctx.invalidateQueries();
      return {
        best: Math.max(prevBest ?? 0, args.total),
        isRecord: prevBest === null || args.total > prevBest,
        plays: all.length,
      };
    },
  }),
} satisfies ActionsModule;
