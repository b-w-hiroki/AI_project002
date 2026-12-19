import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc } from "drizzle-orm";
import * as schema from "./schema";

const bestShape = z.object({
  score: z.number(),
  caught: z.number(),
  maxCombo: z.number(),
  rank: z.string(),
});

export const Actions = {
  getBest: defineAction({
    description: "Returns the best saved score for the fishing game, or null if none yet.",
    request: z.object({}),
    response: z.object({ best: bestShape.nullable(), plays: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score), desc(schema.scores.id));
      const top = rows[0];
      return {
        best: top
          ? { score: top.score, caught: top.caught, maxCombo: top.maxCombo, rank: top.rank }
          : null,
        plays: rows.length,
      };
    },
  }),

  saveScore: defineAction({
    description: "Saves one finished 60-second run and reports whether it is a new best.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      caught: z.number().int().min(0).max(200),
      maxCombo: z.number().int().min(0).max(200),
      rank: z.enum(["S", "A", "B", "C", "D"]),
    }),
    response: z.object({ isBest: z.boolean(), best: bestShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const before = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score), desc(schema.scores.id))
        .limit(1);
      const prevBest = before[0]?.score ?? -1;
      await db.insert(schema.scores).values({
        score: args.score,
        caught: args.caught,
        maxCombo: args.maxCombo,
        rank: args.rank,
      });
      ctx.invalidateQueries();
      const isBest = args.score > prevBest;
      return {
        isBest,
        best: isBest
          ? { score: args.score, caught: args.caught, maxCombo: args.maxCombo, rank: args.rank }
          : {
              score: before[0]?.score ?? args.score,
              caught: before[0]?.caught ?? args.caught,
              maxCombo: before[0]?.maxCombo ?? args.maxCombo,
              rank: before[0]?.rank ?? args.rank,
            },
      };
    },
  }),
} satisfies ActionsModule;
