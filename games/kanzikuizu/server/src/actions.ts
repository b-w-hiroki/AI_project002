import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const bestShape = z.object({
  score: z.number(),
  correct: z.number(),
  total: z.number(),
  maxCombo: z.number(),
  rank: z.enum(["S", "A", "B", "C", "D"]),
  plays: z.number(),
});

export const Actions = {
  getBest: defineAction({
    description: "Returns the saved best score for かんじクイズ, or null before the first run.",
    request: z.object({}),
    response: z.object({ best: bestShape.nullable() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.best).where(eq(schema.best.id, 1));
      if (!row) return { best: null };
      return {
        best: {
          score: row.score,
          correct: row.correct,
          total: row.total,
          maxCombo: row.maxCombo,
          rank: row.rank,
          plays: row.plays,
        },
      };
    },
  }),

  submitResult: defineAction({
    description:
      "Records a finished 60-second run, keeps it as the best if the score beats the saved one, and returns the best plus whether this run set it.",
    request: z.object({
      score: z.number().int().min(0).max(60000),
      correct: z.number().int().min(0).max(300),
      total: z.number().int().min(0).max(300),
      maxCombo: z.number().int().min(0).max(300),
      rank: z.enum(["S", "A", "B", "C", "D"]),
    }),
    response: z.object({ best: bestShape, isNewBest: z.boolean() }),
    async handler(ctx, args): Promise<{ best: z.infer<typeof bestShape>; isNewBest: boolean }> {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.best).where(eq(schema.best.id, 1));
      const plays = (row?.plays ?? 0) + 1;
      const isNewBest = !row || args.score > row.score;
      const kept = isNewBest
        ? args
        : {
            score: row.score,
            correct: row.correct,
            total: row.total,
            maxCombo: row.maxCombo,
            rank: row.rank,
          };
      const values = { id: 1, ...kept, plays, updatedAt: new Date() };
      if (row) {
        await db.update(schema.best).set(values).where(eq(schema.best.id, 1));
      } else {
        await db.insert(schema.best).values(values);
      }
      ctx.invalidateQueries();
      return { best: { ...kept, plays }, isNewBest };
    },
  }),
} satisfies ActionsModule;
