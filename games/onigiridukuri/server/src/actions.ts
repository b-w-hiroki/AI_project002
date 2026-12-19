import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const bestShape = z.object({
  score: z.number(),
  made: z.number(),
  maxCombo: z.number(),
});

export const Actions = {
  getBest: defineAction({
    description: "Returns the saved best score for おにぎりづくり, or null if never played.",
    request: z.object({}),
    response: z.object({ best: bestShape.nullable() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.bestScore).where(eq(schema.bestScore.id, 1));
      const row = rows[0];
      return {
        best: row ? { score: row.score, made: row.made, maxCombo: row.maxCombo } : null,
      };
    },
  }),

  saveResult: defineAction({
    description: "Saves a finished game's score if it beats the stored best, and returns the best.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      made: z.number().int().min(0).max(500),
      maxCombo: z.number().int().min(0).max(500),
    }),
    response: z.object({ best: bestShape, isNewBest: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.bestScore).where(eq(schema.bestScore.id, 1));
      const row = rows[0];
      const isNewBest = !row || args.score > row.score;
      if (isNewBest) {
        const values = {
          id: 1,
          score: args.score,
          made: args.made,
          maxCombo: args.maxCombo,
          updatedAt: new Date(),
        };
        if (row) {
          await db.update(schema.bestScore).set(values).where(eq(schema.bestScore.id, 1));
        } else {
          await db.insert(schema.bestScore).values(values);
        }
        ctx.invalidateQueries();
        return { best: { score: args.score, made: args.made, maxCombo: args.maxCombo }, isNewBest };
      }
      return {
        best: { score: row.score, made: row.made, maxCombo: row.maxCombo },
        isNewBest,
      };
    },
  }),
} satisfies ActionsModule;
