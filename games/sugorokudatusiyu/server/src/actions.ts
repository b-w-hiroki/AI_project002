import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc, sql } from "drizzle-orm";
import * as schema from "./schema";

function rankOf(score: number): "S" | "A" | "B" | "C" | "D" {
  if (score >= 5000) return "S";
  if (score >= 3500) return "A";
  if (score >= 2200) return "B";
  if (score >= 1200) return "C";
  return "D";
}

const bestResponse = z.object({
  best: z
    .object({
      score: z.number(),
      distance: z.number(),
      laps: z.number(),
      rank: z.enum(["S", "A", "B", "C", "D"]),
    })
    .nullable(),
  plays: z.number(),
});

export const Actions = {
  getBest: defineAction({
    description: "ベストスコアとプレイ回数を返す。",
    request: z.object({}),
    response: bestResponse,
    async handler(ctx): Promise<z.infer<typeof bestResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score))
        .limit(1);
      const counted = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.scores);
      const top = rows[0];
      return {
        best: top
          ? { score: top.score, distance: top.distance, laps: top.laps, rank: top.rank }
          : null,
        plays: counted[0]?.n ?? 0,
      };
    },
  }),

  saveScore: defineAction({
    description: "1プレイの結果を保存し、ベスト更新かどうかを返す。",
    request: z.object({
      score: z.number().int().min(0).max(20000),
      distance: z.number().int().min(0).max(1000),
      laps: z.number().int().min(0).max(50),
    }),
    response: z.object({
      rank: z.enum(["S", "A", "B", "C", "D"]),
      isBest: z.boolean(),
      bestScore: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const prev = await db
        .select()
        .from(schema.scores)
        .orderBy(desc(schema.scores.score))
        .limit(1);
      const prevBest = prev[0]?.score ?? 0;
      const rank = rankOf(args.score);
      await db.insert(schema.scores).values({
        score: args.score,
        distance: args.distance,
        laps: args.laps,
        rank,
      });
      ctx.invalidateQueries();
      return {
        rank,
        isBest: args.score > prevBest,
        bestScore: Math.max(prevBest, args.score),
      };
    },
  }),
} satisfies ActionsModule;
