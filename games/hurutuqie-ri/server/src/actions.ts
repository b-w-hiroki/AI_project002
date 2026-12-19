import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc } from "drizzle-orm";
import * as schema from "./schema";

const bestShape = z.object({
  score: z.number(),
  rank: z.string(),
  sliced: z.number(),
  maxCombo: z.number(),
  plays: z.number(),
});

export const Actions = {
  getBest: defineAction({
    description: "Returns the best saved score and total play count for フルーツ切り.",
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
          sliced: top.sliced,
          maxCombo: top.maxCombo,
          plays: rows.length,
        },
      };
    },
  }),

  saveScore: defineAction({
    description: "Saves one finished 60-second run and reports whether it is a new best.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      rank: z.enum(["S", "A", "B", "C", "D"]),
      sliced: z.number().int().min(0).max(10000),
      maxCombo: z.number().int().min(0).max(1000),
    }),
    response: z.object({ best: bestShape, isNewBest: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const before = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score))
        .limit(1);
      const prevBest = before[0]?.score ?? -1;
      await db.insert(schema.scores).values({
        score: args.score,
        rank: args.rank,
        sliced: args.sliced,
        maxCombo: args.maxCombo,
      });
      const rows = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score), desc(schema.scores.id));
      const top = rows[0];
      ctx.invalidateQueries();
      return {
        best: {
          score: top?.score ?? args.score,
          rank: top?.rank ?? args.rank,
          sliced: top?.sliced ?? args.sliced,
          maxCombo: top?.maxCombo ?? args.maxCombo,
          plays: rows.length,
        },
        isNewBest: args.score > prevBest,
      };
    },
  }),
} satisfies ActionsModule;
