import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const bestShape = z.object({
  score: z.number(),
  jumps: z.number(),
  maxCombo: z.number(),
  rank: z.string(),
});

export const Actions = {
  getBest: defineAction({
    description: "なわとびのベスト記録と通算の二重跳び回数を返す。まだなければ best は null。",
    request: z.object({}),
    response: z.object({ best: bestShape.nullable(), totalDoubles: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.bestScore)
        .where(eq(schema.bestScore.id, 1))
        .limit(1);
      const row = rows[0];
      if (!row) return { best: null, totalDoubles: 0 };
      return {
        best: {
          score: row.score,
          jumps: row.jumps,
          maxCombo: row.maxCombo,
          rank: row.rank,
        },
        totalDoubles: row.totalDoubles,
      };
    },
  }),

  saveScore: defineAction({
    description: "今回のスコアと二重跳び回数を保存し、ベスト更新かどうかと通算二重跳び回数を返す。",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      jumps: z.number().int().min(0).max(1000),
      maxCombo: z.number().int().min(0).max(1000),
      rank: z.enum(["S", "A", "B", "C", "D"]),
      doubles: z.number().int().min(0).max(200),
    }),
    response: z.object({
      best: bestShape,
      isNewBest: z.boolean(),
      totalDoubles: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.bestScore)
        .where(eq(schema.bestScore.id, 1))
        .limit(1);
      const prev = rows[0];
      const isNewBest = !prev || args.score > prev.score;
      const totalDoubles = (prev?.totalDoubles ?? 0) + args.doubles;
      if (!prev) {
        await db.insert(schema.bestScore).values({
          id: 1,
          score: args.score,
          jumps: args.jumps,
          maxCombo: args.maxCombo,
          rank: args.rank,
          totalDoubles,
          updatedAt: new Date(),
        });
      } else if (isNewBest) {
        await db
          .update(schema.bestScore)
          .set({
            score: args.score,
            jumps: args.jumps,
            maxCombo: args.maxCombo,
            rank: args.rank,
            totalDoubles,
            updatedAt: new Date(),
          })
          .where(eq(schema.bestScore.id, 1));
      } else {
        // ベストでなくても、二重跳びの通算回数（称号）は積み上がる
        await db
          .update(schema.bestScore)
          .set({ totalDoubles, updatedAt: new Date() })
          .where(eq(schema.bestScore.id, 1));
      }
      ctx.invalidateQueries();
      return {
        best: isNewBest
          ? {
              score: args.score,
              jumps: args.jumps,
              maxCombo: args.maxCombo,
              rank: args.rank,
            }
          : {
              score: prev.score,
              jumps: prev.jumps,
              maxCombo: prev.maxCombo,
              rank: prev.rank,
            },
        isNewBest,
        totalDoubles,
      };
    },
  }),
} satisfies ActionsModule;
