import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const bestShape = z.object({
  score: z.number(),
  rank: z.string(),
  maxCombo: z.number(),
});

export const Actions = {
  getBest: defineAction({
    description: "Returns the saved best score, rank and max combo, or null if never played.",
    request: z.object({}),
    response: z.object({ best: bestShape.nullable() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.bestScores).where(eq(schema.bestScores.id, 1));
      const row = rows[0];
      return {
        best: row ? { score: row.score, rank: row.rank, maxCombo: row.maxCombo } : null,
      };
    },
  }),

  saveScore: defineAction({
    description: "Saves a finished game's score if it beats the stored best; returns the best and whether it was updated.",
    request: z.object({
      score: z.number().int().min(0).max(10000000),
      rank: z.enum(["S", "A", "B", "C", "D"]),
      maxCombo: z.number().int().min(0).max(10000),
    }),
    response: z.object({ best: bestShape, updated: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.bestScores).where(eq(schema.bestScores.id, 1));
      const current = rows[0];
      if (current && current.score >= args.score) {
        return {
          best: { score: current.score, rank: current.rank, maxCombo: current.maxCombo },
          updated: false,
        };
      }
      const values = {
        id: 1,
        score: args.score,
        rank: args.rank,
        maxCombo: args.maxCombo,
        updatedAt: new Date(),
      };
      if (current) {
        await db.update(schema.bestScores).set(values).where(eq(schema.bestScores.id, 1));
      } else {
        await db.insert(schema.bestScores).values(values);
      }
      ctx.invalidateQueries();
      return { best: { score: args.score, rank: args.rank, maxCombo: args.maxCombo }, updated: true };
    },
  }),
} satisfies ActionsModule;
