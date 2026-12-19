import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc, sql } from "drizzle-orm";
import * as schema from "./schema";

const bestResponse = z.object({
  best: z.number().int().nullable(),
  plays: z.number().int(),
});

export const Actions = {
  getBest: defineAction({
    description: "Returns the best score and total play count for ことばさがし.",
    request: z.object({}),
    response: bestResponse,
    async handler(ctx): Promise<z.infer<typeof bestResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({
          best: sql<number | null>`max(${schema.scores.score})`,
          plays: sql<number>`count(*)`,
        })
        .from(schema.scores);
      const row = rows[0];
      return { best: row?.best ?? null, plays: row?.plays ?? 0 };
    },
  }),

  saveResult: defineAction({
    description: "Saves one finished ことばさがし result and reports whether it is a new best.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      rank: z.enum(["S", "A", "B", "C", "D"]),
      found: z.number().int().min(0).max(100),
      maxCombo: z.number().int().min(0).max(100),
    }),
    response: z.object({
      best: z.number().int(),
      plays: z.number().int(),
      isRecord: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const before = await db
        .select({ score: schema.scores.score })
        .from(schema.scores)
        .orderBy(desc(schema.scores.score))
        .limit(1);
      const previousBest = before[0]?.score ?? null;
      await db.insert(schema.scores).values({
        score: args.score,
        rank: args.rank,
        found: args.found,
        maxCombo: args.maxCombo,
      });
      const rows = await db
        .select({
          best: sql<number>`max(${schema.scores.score})`,
          plays: sql<number>`count(*)`,
        })
        .from(schema.scores);
      const row = rows[0];
      ctx.invalidateQueries();
      return {
        best: row?.best ?? args.score,
        plays: row?.plays ?? 1,
        isRecord: previousBest === null ? args.score > 0 : args.score > previousBest,
      };
    },
  }),
} satisfies ActionsModule;
