import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc } from "drizzle-orm";
import * as schema from "./schema";

const bestSchema = z.object({
  sales: z.number(),
  served: z.number(),
  maxCombo: z.number(),
  rank: z.enum(["S", "A", "B", "C"]),
  playedAt: z.string(),
});

async function loadBest(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.scores)
    .orderBy(desc(schema.scores.sales), desc(schema.scores.id))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    sales: row.sales,
    served: row.served,
    maxCombo: row.maxCombo,
    rank: row.rank,
    playedAt: row.createdAt.toISOString(),
  };
}

export const Actions = {
  getBest: defineAction({
    description: "おみせやさんのベスト記録（最高売上）を返します。まだ記録がなければ null です。",
    request: z.object({}),
    response: z.object({ best: bestSchema.nullable(), plays: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const all = await db.select({ id: schema.scores.id }).from(schema.scores);
      return { best: await loadBest(ctx), plays: all.length };
    },
  }),

  submitScore: defineAction({
    description: "1ゲームの結果を保存し、ベスト記録と新記録かどうかを返します。",
    request: z.object({
      sales: z.number().int().min(0).max(1000000),
      served: z.number().int().min(0).max(1000),
      maxCombo: z.number().int().min(0).max(1000),
      rank: z.enum(["S", "A", "B", "C"]),
    }),
    response: z.object({
      best: bestSchema.nullable(),
      isNewRecord: z.boolean(),
      plays: z.number(),
    }),
    async handler(ctx, args) {
      const before = await loadBest(ctx);
      const db = ctx.db<typeof schema>();
      await db.insert(schema.scores).values({
        sales: args.sales,
        served: args.served,
        maxCombo: args.maxCombo,
        rank: args.rank,
      });
      const all = await db.select({ id: schema.scores.id }).from(schema.scores);
      ctx.invalidateQueries();
      return {
        best: await loadBest(ctx),
        isNewRecord: before === null ? args.sales > 0 : args.sales > before.sales,
        plays: all.length,
      };
    },
  }),
} satisfies ActionsModule;
