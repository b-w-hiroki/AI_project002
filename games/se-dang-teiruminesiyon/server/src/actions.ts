import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc } from "drizzle-orm";
import * as schema from "./schema";

const runShape = z.object({
  id: z.number(),
  score: z.number(),
  roundReached: z.number(),
  maxLength: z.number(),
  rank: z.string(),
  mistakes: z.number(),
  createdAt: z.string(),
});

export const Actions = {
  getStats: defineAction({
    description: "Returns best score/round and recent play history for the illumination memory game.",
    request: z.object({}),
    response: z.object({
      bestScore: z.number(),
      bestRound: z.number(),
      totalPlays: z.number(),
      recent: z.array(runShape),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.runs).orderBy(desc(schema.runs.id)).limit(200);
      return {
        bestScore: rows.reduce((m, r) => Math.max(m, r.score), 0),
        bestRound: rows.reduce((m, r) => Math.max(m, r.roundReached), 0),
        totalPlays: rows.length,
        recent: rows.slice(0, 5).map((r) => ({
          id: r.id,
          score: r.score,
          roundReached: r.roundReached,
          maxLength: r.maxLength,
          rank: r.rank,
          mistakes: r.mistakes,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  recordRun: defineAction({
    description: "Records one finished game run and reports whether it set a new best.",
    request: z.object({
      score: z.number().int().min(0).max(1000000),
      roundReached: z.number().int().min(1).max(200),
      maxLength: z.number().int().min(1).max(300),
      rank: z.string().min(1).max(4),
      mistakes: z.number().int().min(0).max(100),
    }),
    response: z.object({
      id: z.number(),
      isBestScore: z.boolean(),
      isBestRound: z.boolean(),
      bestScore: z.number(),
      bestRound: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const before = await db.select().from(schema.runs);
      const prevBestScore = before.reduce((m, r) => Math.max(m, r.score), 0);
      const prevBestRound = before.reduce((m, r) => Math.max(m, r.roundReached), 0);
      const [inserted] = await db
        .insert(schema.runs)
        .values({
          score: args.score,
          roundReached: args.roundReached,
          maxLength: args.maxLength,
          rank: args.rank,
          mistakes: args.mistakes,
        })
        .returning();
      if (!inserted) throw new Error("recordRun: insert returned no rows");
      ctx.invalidateQueries();
      return {
        id: inserted.id,
        isBestScore: args.score > prevBestScore,
        isBestRound: args.roundReached > prevBestRound,
        bestScore: Math.max(prevBestScore, args.score),
        bestRound: Math.max(prevBestRound, args.roundReached),
      };
    },
  }),
} satisfies ActionsModule;
