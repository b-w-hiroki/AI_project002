import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc } from "drizzle-orm";
import * as schema from "./schema";

const bestShape = z.object({
  score: z.number(),
  rank: z.enum(["S", "A", "B", "C", "D"]),
  correct: z.number(),
  total: z.number(),
  survivedSec: z.number(),
  gentle: z.boolean(),
  plays: z.number(),
});

export const Actions = {
  getBest: defineAction({
    description: "よるのへやのベストスコアとプレイ回数を返す。",
    request: z.object({}),
    response: z.object({ best: bestShape.nullable() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score), desc(schema.scores.id));
      const top = rows[0];
      if (!top) return { best: null };
      return {
        best: {
          score: top.score,
          rank: top.rank,
          correct: top.correct,
          total: top.total,
          survivedSec: top.survivedSec,
          gentle: top.gentle === 1,
          plays: rows.length,
        },
      };
    },
  }),

  saveScore: defineAction({
    description: "1プレイの結果を保存し、ベスト更新かどうかを返す。",
    request: z.object({
      score: z.number().int().min(0).max(99999),
      rank: z.enum(["S", "A", "B", "C", "D"]),
      correct: z.number().int().min(0).max(999),
      total: z.number().int().min(0).max(999),
      survivedSec: z.number().int().min(0).max(60),
      gentle: z.boolean(),
    }),
    response: z.object({
      isBest: z.boolean(),
      best: bestShape,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const before = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score), desc(schema.scores.id));
      const prevTop = before[0];
      await db.insert(schema.scores).values({
        score: args.score,
        rank: args.rank,
        correct: args.correct,
        total: args.total,
        survivedSec: args.survivedSec,
        gentle: args.gentle ? 1 : 0,
      });
      const isBest = !prevTop || args.score > prevTop.score;
      ctx.invalidateQueries();
      const best = isBest
        ? {
            score: args.score,
            rank: args.rank,
            correct: args.correct,
            total: args.total,
            survivedSec: args.survivedSec,
            gentle: args.gentle,
            plays: before.length + 1,
          }
        : {
            score: prevTop.score,
            rank: prevTop.rank,
            correct: prevTop.correct,
            total: prevTop.total,
            survivedSec: prevTop.survivedSec,
            gentle: prevTop.gentle === 1,
            plays: before.length + 1,
          };
      return { isBest, best };
    },
  }),
} satisfies ActionsModule;
