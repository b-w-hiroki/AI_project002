import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";

// Scoring mirrors client/src/App.tsx (誤差の足跡が、次の賭けを決める):
//   ぴったり 800-1000 / おしい 300-700 / はずれ 0-200,
//   fever (3+ combo) doubles, bet chips (3, +1 back whenever the best
//   error improves) triple a success or -300 on a miss, score clamped
//   at 0. 10 rounds total.
// Rank thresholds on total score.
export function rankForScore(score: number): "S" | "A" | "B" | "C" | "D" {
  if (score >= 12000) return "S";
  if (score >= 9000) return "A";
  if (score >= 6000) return "B";
  if (score >= 3500) return "C";
  return "D";
}

const playShape = z.object({
  id: z.number(),
  score: z.number(),
  pitCount: z.number(),
  oshiiCount: z.number(),
  missCount: z.number(),
  maxCombo: z.number(),
  rank: z.enum(["S", "A", "B", "C", "D"]),
  playedAt: z.string(),
});

function toPlay(row: typeof schema.plays.$inferSelect) {
  return {
    id: row.id,
    score: row.score,
    pitCount: row.pitCount,
    oshiiCount: row.oshiiCount,
    missCount: row.missCount,
    maxCombo: row.maxCombo,
    rank: row.rank,
    playedAt: row.playedAt.toISOString(),
  };
}

export const Actions = {
  getState: defineAction({
    description:
      "Returns the best score, recent play history, and the sound on/off setting for ぴったりストップ.",
    request: z.object({}),
    response: z.object({
      best: playShape.nullable(),
      recent: z.array(playShape),
      soundOn: z.boolean(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.plays)
        .orderBy(desc(schema.plays.score), desc(schema.plays.id))
        .limit(1);
      const recent = await db
        .select()
        .from(schema.plays)
        .orderBy(desc(schema.plays.id))
        .limit(5);
      const settingRows = await db
        .select()
        .from(schema.settings)
        .where(eq(schema.settings.id, 1))
        .limit(1);
      const best = rows[0] ? toPlay(rows[0]) : null;
      return {
        best: best && best.score > 0 ? best : null,
        recent: recent.map(toPlay),
        soundOn: (settingRows[0]?.soundOn ?? 1) === 1,
      };
    },
  }),

  recordPlay: defineAction({
    description:
      "Saves one finished 10-round play of ぴったりストップ and reports whether it is a new best score.",
    request: z.object({
      score: z.number().int().min(0).max(60000),
      pitCount: z.number().int().min(0).max(10),
      oshiiCount: z.number().int().min(0).max(10),
      missCount: z.number().int().min(0).max(10),
      maxCombo: z.number().int().min(0).max(10),
    }),
    response: z.object({
      rank: z.enum(["S", "A", "B", "C", "D"]),
      isNewBest: z.boolean(),
      bestScore: z.number(),
    }),
    async handler(ctx, args) {
      const total = args.pitCount + args.oshiiCount + args.missCount;
      if (total !== 10) {
        throw new Error("ラウンド数が合いません");
      }
      if (args.maxCombo > args.pitCount + args.oshiiCount) {
        throw new Error("コンボ数が合いません");
      }
      // Bet penalties and the 0 clamp make any score down to 0 reachable.
      // Upper bound: chips come back on best-error updates, so in theory
      // every success round could be bet — fever doubles and a bet
      // triples, i.e. 6x the base. A bet miss scores -300, so misses
      // contribute at most their unbet 200.
      const maxScore =
        (args.pitCount * 1000 + args.oshiiCount * 700) * 6 + args.missCount * 200;
      if (args.score > maxScore) {
        throw new Error("スコアが合いません");
      }
      const db = ctx.db<typeof schema>();
      const prev = await db
        .select()
        .from(schema.plays)
        .orderBy(desc(schema.plays.score), desc(schema.plays.id))
        .limit(1);
      const prevBest = prev[0]?.score ?? 0;
      const rank = rankForScore(args.score);
      await db.insert(schema.plays).values({
        score: args.score,
        pitCount: args.pitCount,
        oshiiCount: args.oshiiCount,
        missCount: args.missCount,
        maxCombo: args.maxCombo,
        rank,
      });
      ctx.invalidateQueries();
      return {
        rank,
        isNewBest: args.score > 0 && args.score > prevBest,
        bestScore: Math.max(prevBest, args.score),
      };
    },
  }),

  setSound: defineAction({
    description: "Saves the sound on/off setting for ぴったりストップ.",
    request: z.object({ soundOn: z.boolean() }),
    response: z.object({ soundOn: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.settings)
        .values({ id: 1, soundOn: args.soundOn ? 1 : 0 })
        .onConflictDoUpdate({
          target: schema.settings.id,
          set: { soundOn: args.soundOn ? 1 : 0 },
        });
      ctx.invalidateQueries();
      return { soundOn: args.soundOn };
    },
  }),
} satisfies ActionsModule;
