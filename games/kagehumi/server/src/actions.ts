import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc } from "drizzle-orm";
import * as schema from "./schema";

const bestShape = z.object({
  best: z
    .object({
      score: z.number(),
      stomps: z.number(),
      maxCombo: z.number(),
      rank: z.enum(["S", "A", "B", "C", "D"]),
    })
    .nullable(),
  plays: z.number(),
});

async function readBest(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.scores).orderBy(desc(schema.scores.score)).limit(1);
  const all = await db.select({ id: schema.scores.id }).from(schema.scores);
  const top = rows[0];
  return {
    best: top
      ? { score: top.score, stomps: top.stomps, maxCombo: top.maxCombo, rank: top.rank }
      : null,
    plays: all.length,
  };
}

export const Actions = {
  getBest: defineAction({
    description: "かげふみのベストスコアとプレイ回数を返す。",
    request: z.object({}),
    response: bestShape,
    async handler(ctx) {
      return readBest(ctx);
    },
  }),

  submitScore: defineAction({
    description: "かげふみの結果を保存し、更新後のベストを返す。",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      stomps: z.number().int().min(0).max(10000),
      maxCombo: z.number().int().min(0).max(10000),
      rank: z.enum(["S", "A", "B", "C", "D"]),
    }),
    response: bestShape.extend({ isNewBest: z.boolean() }),
    async handler(ctx, args) {
      const before = await readBest(ctx);
      const db = ctx.db<typeof schema>();
      await db.insert(schema.scores).values({
        score: args.score,
        stomps: args.stomps,
        maxCombo: args.maxCombo,
        rank: args.rank,
      });
      ctx.invalidateQueries();
      const after = await readBest(ctx);
      return { ...after, isNewBest: !before.best || args.score > before.best.score };
    },
  }),
} satisfies ActionsModule;
