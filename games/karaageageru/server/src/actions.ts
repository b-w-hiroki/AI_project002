import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc, sql } from "drizzle-orm";
import * as schema from "./schema";

// Rank thresholds on sales (yen), mirrored in the client (rankFor).
function rankFor(score: number): "S" | "A" | "B" | "C" | "D" {
  if (score >= 9000) return "S";
  if (score >= 6500) return "A";
  if (score >= 4500) return "B";
  if (score >= 2500) return "C";
  return "D";
}

const bestShape = z.object({
  score: z.number(),
  rank: z.enum(["S", "A", "B", "C", "D"]),
  served: z.number(),
  maxCombo: z.number(),
  orders: z.number(),
});

export const Actions = {
  getBest: defineAction({
    description: "Returns the best saved score and how many games have been finished.",
    request: z.object({}),
    response: z.object({
      best: bestShape.nullable(),
      plays: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [top] = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score), desc(schema.scores.id))
        .limit(1);
      const [count] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.scores);
      return {
        best: top
          ? {
              score: top.score,
              rank: top.rank,
              served: top.served,
              maxCombo: top.maxCombo,
              orders: top.orders,
            }
          : null,
        plays: count?.n ?? 0,
      };
    },
  }),

  saveScore: defineAction({
    description: "Saves one finished game's score and reports whether it is a new best.",
    request: z.object({
      score: z.number().int().min(0).max(100000),
      served: z.number().int().min(0).max(500),
      maxCombo: z.number().int().min(0).max(500),
      orders: z.number().int().min(0).max(100),
    }),
    response: z.object({
      rank: z.enum(["S", "A", "B", "C", "D"]),
      bestScore: z.number(),
      isNewBest: z.boolean(),
      plays: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rank = rankFor(args.score);
      const [prev] = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score), desc(schema.scores.id))
        .limit(1);
      await db.insert(schema.scores).values({
        score: args.score,
        rank,
        served: args.served,
        maxCombo: args.maxCombo,
        orders: args.orders,
      });
      const [count] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.scores);
      ctx.invalidateQueries();
      return {
        rank,
        bestScore: Math.max(prev?.score ?? 0, args.score),
        isNewBest: args.score > (prev?.score ?? -1),
        plays: count?.n ?? 1,
      };
    },
  }),
} satisfies ActionsModule;
