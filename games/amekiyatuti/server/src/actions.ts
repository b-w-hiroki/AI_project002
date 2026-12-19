import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const bestShape = z.object({
  score: z.number(),
  rank: z.enum(["S", "A", "B", "C", "D"]),
  caught: z.number(),
  maxCombo: z.number(),
});

export const Actions = {
  getBest: defineAction({
    description: "Returns the saved best score for あめキャッチ, or null if no game has finished yet.",
    request: z.object({}),
    response: z.object({ best: bestShape.nullable() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.bestScores)
        .where(eq(schema.bestScores.id, 1))
        .limit(1);
      const row = rows[0];
      if (!row) return { best: null };
      return {
        best: {
          score: row.score,
          rank: row.rank,
          caught: row.caught,
          maxCombo: row.maxCombo,
        },
      };
    },
  }),

  saveScore: defineAction({
    description:
      "Saves a finished game's score if it beats the stored best, and returns the current best plus whether this game set it.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      rank: z.enum(["S", "A", "B", "C", "D"]),
      caught: z.number().int().min(0).max(1000),
      maxCombo: z.number().int().min(0).max(1000),
    }),
    response: z.object({ best: bestShape, isNewBest: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.bestScores)
        .where(eq(schema.bestScores.id, 1))
        .limit(1);
      const current = rows[0];
      if (current && current.score >= args.score) {
        return {
          best: {
            score: current.score,
            rank: current.rank,
            caught: current.caught,
            maxCombo: current.maxCombo,
          },
          isNewBest: false,
        };
      }
      const values = {
        id: 1,
        score: args.score,
        rank: args.rank,
        caught: args.caught,
        maxCombo: args.maxCombo,
        updatedAt: new Date(),
      };
      await db
        .insert(schema.bestScores)
        .values(values)
        .onConflictDoUpdate({ target: schema.bestScores.id, set: values });
      ctx.invalidateQueries();
      return {
        best: {
          score: args.score,
          rank: args.rank,
          caught: args.caught,
          maxCombo: args.maxCombo,
        },
        isNewBest: true,
      };
    },
  }),
} satisfies ActionsModule;
