import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const bestResponse = z.object({
  best: z
    .object({
      score: z.number(),
      broken: z.number(),
      maxCombo: z.number(),
      plays: z.number(),
    })
    .nullable(),
});

export const Actions = {
  getBest: defineAction({
    description: "Returns the saved best score for ブロックくずし, or null before the first finished game.",
    request: z.object({}),
    response: bestResponse,
    async handler(ctx): Promise<z.infer<typeof bestResponse>> {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.bestScore)
        .where(eq(schema.bestScore.id, 1));
      if (!row) return { best: null };
      return {
        best: {
          score: row.score,
          broken: row.broken,
          maxCombo: row.maxCombo,
          plays: row.plays,
        },
      };
    },
  }),

  saveScore: defineAction({
    description:
      "Records a finished 60-second run, keeping the highest score as the best and counting total plays.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      broken: z.number().int().min(0).max(1000),
      maxCombo: z.number().int().min(0).max(1000),
    }),
    response: z.object({
      best: z.object({
        score: z.number(),
        broken: z.number(),
        maxCombo: z.number(),
        plays: z.number(),
      }),
      isRecord: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.bestScore)
        .where(eq(schema.bestScore.id, 1));
      const isRecord = !row || args.score > row.score;
      const next = {
        id: 1,
        score: isRecord ? args.score : row.score,
        broken: isRecord ? args.broken : row.broken,
        maxCombo: isRecord ? args.maxCombo : row.maxCombo,
        plays: (row?.plays ?? 0) + 1,
        updatedAt: new Date(),
      };
      if (row) {
        await db
          .update(schema.bestScore)
          .set(next)
          .where(eq(schema.bestScore.id, 1));
      } else {
        await db.insert(schema.bestScore).values(next);
      }
      ctx.invalidateQueries();
      return {
        best: {
          score: next.score,
          broken: next.broken,
          maxCombo: next.maxCombo,
          plays: next.plays,
        },
        isRecord,
      };
    },
  }),
} satisfies ActionsModule;
