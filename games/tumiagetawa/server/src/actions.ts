import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const statsResponse = z.object({
  bestHeight: z.number(),
  bestPerfects: z.number(),
  plays: z.number(),
});

export const Actions = {
  getStats: defineAction({
    description: "Returns the saved best tower height, its perfect count, and total plays.",
    request: z.object({}),
    response: statsResponse,
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.gameStats)
        .where(eq(schema.gameStats.id, 1))
        .limit(1);
      const row = rows[0];
      return {
        bestHeight: row?.bestHeight ?? 0,
        bestPerfects: row?.bestPerfects ?? 0,
        plays: row?.plays ?? 0,
      };
    },
  }),

  submitResult: defineAction({
    description:
      "Records a finished game, updating the best height when beaten, and reports whether it was a new record.",
    request: z.object({
      height: z.number().int().min(0).max(10000),
      perfects: z.number().int().min(0).max(10000),
    }),
    response: z.object({
      bestHeight: z.number(),
      bestPerfects: z.number(),
      plays: z.number(),
      isNewRecord: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.gameStats)
        .where(eq(schema.gameStats.id, 1))
        .limit(1);
      const prev = rows[0];
      const isNewRecord = args.height > (prev?.bestHeight ?? 0) && args.height > 0;
      const next = {
        id: 1,
        bestHeight: Math.max(prev?.bestHeight ?? 0, args.height),
        bestPerfects: isNewRecord ? args.perfects : (prev?.bestPerfects ?? 0),
        plays: (prev?.plays ?? 0) + 1,
        updatedAt: new Date(),
      };
      if (prev) {
        await db
          .update(schema.gameStats)
          .set(next)
          .where(eq(schema.gameStats.id, 1));
      } else {
        await db.insert(schema.gameStats).values(next);
      }
      ctx.invalidateQueries();
      return {
        bestHeight: next.bestHeight,
        bestPerfects: next.bestPerfects,
        plays: next.plays,
        isNewRecord,
      };
    },
  }),
} satisfies ActionsModule;
