import {
defineAction,
z,
type ActionsModule,
} from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const rankSchema = z.enum(["S", "A", "B", "C", "D"]);

const bestSchema = z.object({
  score: z.number(),
  caught: z.number(),
  maxCombo: z.number(),
  rank: rankSchema,
});

export const Actions = {
  getBest: defineAction({
    description: "Returns the saved best score for たまごキャッチ, or null if no game has finished yet.",
    request: z.object({}),
    response: z.object({ best: bestSchema.nullable() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.bestScore)
        .where(eq(schema.bestScore.id, 1))
        .limit(1);
      const row = rows[0];
      if (!row) return { best: null };
      return {
        best: {
          score: row.score,
          caught: row.caught,
          maxCombo: row.maxCombo,
          rank: row.rank,
        },
      };
    },
  }),

  saveResult: defineAction({
    description:
      "Saves a finished 60-second run if it beats the stored best score, and returns the current best plus whether this run set it.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      caught: z.number().int().min(0).max(1000),
      maxCombo: z.number().int().min(0).max(1000),
      rank: rankSchema,
    }),
    response: z.object({
      best: bestSchema,
      isNewBest: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.bestScore)
        .where(eq(schema.bestScore.id, 1))
        .limit(1);
      const current = rows[0];
      const isNewBest = !current || args.score > current.score;
      if (isNewBest) {
        await db
          .insert(schema.bestScore)
          .values({
            id: 1,
            score: args.score,
            caught: args.caught,
            maxCombo: args.maxCombo,
            rank: args.rank,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: schema.bestScore.id,
            set: {
              score: args.score,
              caught: args.caught,
              maxCombo: args.maxCombo,
              rank: args.rank,
              updatedAt: new Date(),
            },
          });
        ctx.invalidateQueries();
        return {
          best: {
            score: args.score,
            caught: args.caught,
            maxCombo: args.maxCombo,
            rank: args.rank,
          },
          isNewBest: true,
        };
      }
      return {
        best: {
          score: current.score,
          caught: current.caught,
          maxCombo: current.maxCombo,
          rank: current.rank,
        },
        isNewBest: false,
      };
    },
  }),
} satisfies ActionsModule;
