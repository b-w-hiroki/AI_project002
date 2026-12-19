import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { asc, count } from "drizzle-orm";
import * as schema from "./schema";

function rankFor(finalMs: number): "S" | "A" | "B" | "C" {
  if (finalMs <= 18_000) return "S";
  if (finalMs <= 25_000) return "A";
  if (finalMs <= 35_000) return "B";
  return "C";
}

const statsResponse = z.object({
  bestMs: z.number().nullable(),
  bestRank: z.enum(["S", "A", "B", "C"]).nullable(),
  plays: z.number(),
});

export const Actions = {
  getStats: defineAction({
    description: "Returns the player's best final time, its rank, and total finished plays.",
    request: z.object({}),
    response: statsResponse,
    async handler(ctx): Promise<z.infer<typeof statsResponse>> {
      const db = ctx.db<typeof schema>();
      const [best] = await db
        .select()
        .from(schema.results)
        .orderBy(asc(schema.results.finalMs))
        .limit(1);
      const [total] = await db.select({ value: count() }).from(schema.results);
      return {
        bestMs: best ? best.finalMs : null,
        bestRank: best ? best.rank : null,
        plays: total?.value ?? 0,
      };
    },
  }),

  saveResult: defineAction({
    description:
      "Saves one finished run (times in milliseconds, splits = cumulative elapsed ms at each of the 25 correct taps) and reports whether it is a new best.",
    request: z.object({
      rawMs: z.number().int().min(1).max(86_400_000),
      penaltyMs: z.number().int().min(0).max(86_400_000),
      bonusMs: z.number().int().min(0).max(60_000),
      mistakes: z.number().int().min(0).max(10_000),
      maxCombo: z.number().int().min(0).max(25),
      splits: z.array(z.number().int().min(0).max(86_400_000)).length(25),
    }),
    response: z.object({
      finalMs: z.number(),
      rank: z.enum(["S", "A", "B", "C"]),
      isNewRecord: z.boolean(),
      isFirstRecord: z.boolean(),
      previousBestMs: z.number().nullable(),
      bestMs: z.number(),
      plays: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const finalMs = Math.max(1, args.rawMs + args.penaltyMs - args.bonusMs);
      const rank = rankFor(finalMs);
      const [bestBefore] = await db
        .select()
        .from(schema.results)
        .orderBy(asc(schema.results.finalMs))
        .limit(1);
      const previousBestMs = bestBefore ? bestBefore.finalMs : null;
      await db.insert(schema.results).values({
        finalMs,
        rawMs: args.rawMs,
        penaltyMs: args.penaltyMs,
        bonusMs: args.bonusMs,
        mistakes: args.mistakes,
        maxCombo: args.maxCombo,
        rank,
        splits: JSON.stringify(args.splits),
      });
      const [total] = await db.select({ value: count() }).from(schema.results);
      ctx.invalidateQueries();
      return {
        finalMs,
        rank,
        isNewRecord: previousBestMs !== null && finalMs < previousBestMs,
        isFirstRecord: previousBestMs === null,
        previousBestMs,
        bestMs: previousBestMs === null ? finalMs : Math.min(previousBestMs, finalMs),
        plays: total?.value ?? 1,
      };
    },
  }),
} satisfies ActionsModule;
