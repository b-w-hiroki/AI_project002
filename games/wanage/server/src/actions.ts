import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { max } from "drizzle-orm";
import * as schema from "./schema";

export const Actions = {
  getBest: defineAction({
    description: "Returns the best saved wanage score, or 0 if no game has been played yet.",
    request: z.object({}),
    response: z.object({ best: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select({ best: max(schema.scores.score) }).from(schema.scores);
      return { best: rows[0]?.best ?? 0 };
    },
  }),

  submitScore: defineAction({
    description: "Saves a finished 60-second game result and reports the best score and whether this game set it.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      hits: z.number().int().min(0).max(1000),
      throws: z.number().int().min(0).max(1000),
      maxCombo: z.number().int().min(0).max(1000),
    }),
    response: z.object({ best: z.number(), isNewBest: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const before = await db.select({ best: max(schema.scores.score) }).from(schema.scores);
      const prevBest = before[0]?.best ?? 0;
      await db.insert(schema.scores).values({
        score: args.score,
        hits: args.hits,
        throws: args.throws,
        maxCombo: args.maxCombo,
      });
      ctx.invalidateQueries();
      return { best: Math.max(prevBest, args.score), isNewBest: args.score > prevBest };
    },
  }),
} satisfies ActionsModule;
