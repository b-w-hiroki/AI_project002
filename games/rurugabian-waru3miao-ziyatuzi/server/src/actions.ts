import {
defineAction,
z,
type ActionsModule,
} from "@hatch/space-sdk";
import { desc, max } from "drizzle-orm";
import * as schema from "./schema";

const resultShape = z.object({
  id: z.number(),
  score: z.number(),
  correct: z.number(),
  total: z.number(),
  avgReactionMs: z.number(),
  maxCombo: z.number(),
  meaningMisses: z.number(),
  inkMisses: z.number(),
  meaningTotal: z.number(),
  inkTotal: z.number(),
  playedAt: z.string(),
});

type ResultRow = typeof schema.gameResults.$inferSelect;

function toResult(row: ResultRow): z.infer<typeof resultShape> {
  return {
    id: row.id,
    score: row.score,
    correct: row.correct,
    total: row.total,
    avgReactionMs: row.avgReactionMs,
    maxCombo: row.maxCombo,
    meaningMisses: row.meaningMisses,
    inkMisses: row.inkMisses,
    meaningTotal: row.meaningTotal,
    inkTotal: row.inkTotal,
    playedAt: row.playedAt.toISOString(),
  };
}

export const Actions = {
  getStats: defineAction({
    description:
      "Returns the best score and the most recent finished runs of the game.",
    request: z.object({}),
    response: z.object({
      bestScore: z.number().nullable(),
      playCount: z.number(),
      history: z.array(resultShape),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.gameResults)
        .orderBy(desc(schema.gameResults.id))
        .limit(8);
      const bestRows = await db
        .select({ value: max(schema.gameResults.score) })
        .from(schema.gameResults);
      const all = await db
        .select({ id: schema.gameResults.id })
        .from(schema.gameResults);
      return {
        bestScore: bestRows[0]?.value ?? null,
        playCount: all.length,
        history: rows.map(toResult),
      };
    },
  }),

  saveResult: defineAction({
    description:
      "Saves one finished run and reports whether it beat the previous best score.",
    request: z.object({
      score: z.number().int().min(0).max(1_000_000),
      correct: z.number().int().min(0).max(1000),
      total: z.number().int().min(0).max(1000),
      avgReactionMs: z.number().int().min(0).max(60_000),
      maxCombo: z.number().int().min(0).max(1000),
      meaningMisses: z.number().int().min(0).max(1000),
      inkMisses: z.number().int().min(0).max(1000),
      meaningTotal: z.number().int().min(0).max(1000),
      inkTotal: z.number().int().min(0).max(1000),
    }),
    response: z.object({
      result: resultShape,
      previousBest: z.number().nullable(),
      bestScore: z.number(),
      isNewBest: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const bestRows = await db
        .select({ value: max(schema.gameResults.score) })
        .from(schema.gameResults);
      const previousBest = bestRows[0]?.value ?? null;
      const [inserted] = await db
        .insert(schema.gameResults)
        .values({ ...args })
        .returning();
      if (!inserted) {
        throw new Error("saveResult: insert returned no rows");
      }
      ctx.invalidateQueries();
      return {
        result: toResult(inserted),
        previousBest,
        bestScore: Math.max(previousBest ?? 0, args.score),
        isNewBest: previousBest === null || args.score > previousBest,
      };
    },
  }),
} satisfies ActionsModule;
