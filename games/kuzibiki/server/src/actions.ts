import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const bestResponse = z.object({
  score: z.number(),
  hits: z.number(),
  rank: z.string(),
  plays: z.number(),
});

export const Actions = {
  getBest: defineAction({
    description: "Returns the saved best score, hits, rank, and total plays for くじびき.",
    request: z.object({}),
    response: bestResponse,
    async handler(ctx): Promise<z.infer<typeof bestResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.bestRecord)
        .where(eq(schema.bestRecord.id, 1))
        .limit(1);
      const row = rows[0];
      if (!row) return { score: 0, hits: 0, rank: "D", plays: 0 };
      return { score: row.score, hits: row.hits, rank: row.rank, plays: row.plays };
    },
  }),

  saveResult: defineAction({
    description: "Saves one finished くじびき run, updating the best score when beaten, and returns the best record.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      hits: z.number().int().min(0).max(200),
      rank: z.enum(["S", "A", "B", "C", "D"]),
    }),
    response: bestResponse.extend({ isNewBest: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.bestRecord)
        .where(eq(schema.bestRecord.id, 1))
        .limit(1);
      const row = rows[0];
      const isNewBest = !row || args.score > row.score;
      const next = {
        id: 1,
        score: isNewBest ? args.score : (row?.score ?? 0),
        hits: isNewBest ? args.hits : (row?.hits ?? 0),
        rank: isNewBest ? args.rank : (row?.rank ?? "D"),
        plays: (row?.plays ?? 0) + 1,
        updatedAt: new Date(),
      };
      if (row) {
        await db
          .update(schema.bestRecord)
          .set(next)
          .where(eq(schema.bestRecord.id, 1));
      } else {
        await db.insert(schema.bestRecord).values(next);
      }
      ctx.invalidateQueries();
      return {
        score: next.score,
        hits: next.hits,
        rank: next.rank,
        plays: next.plays,
        isNewBest,
      };
    },
  }),
} satisfies ActionsModule;
