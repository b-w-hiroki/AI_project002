import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

export const Actions = {
  getBest: defineAction({
    description: "Returns the saved best score and finished-game count for しゃてき.",
    request: z.object({}),
    response: z.object({ best: z.number(), plays: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.best).where(eq(schema.best.id, 1));
      const row = rows[0];
      return { best: row?.score ?? 0, plays: row?.plays ?? 0 };
    },
  }),

  saveScore: defineAction({
    description:
      "Records a finished しゃてき game, keeping the higher score as the best, and reports whether it set a new record.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      hits: z.number().int().min(0).max(10000),
      shots: z.number().int().min(0).max(10000),
    }),
    response: z.object({
      best: z.number(),
      plays: z.number(),
      isRecord: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.best).where(eq(schema.best.id, 1));
      const prev = rows[0];
      const prevBest = prev?.score ?? 0;
      const best = Math.max(prevBest, args.score);
      const plays = (prev?.plays ?? 0) + 1;
      const values = { id: 1, score: best, plays, updatedAt: new Date() };
      if (prev) {
        await db.update(schema.best).set(values).where(eq(schema.best.id, 1));
      } else {
        await db.insert(schema.best).values(values);
      }
      ctx.invalidateQueries();
      return { best, plays, isRecord: args.score > prevBest && prevBest > 0 };
    },
  }),
} satisfies ActionsModule;
