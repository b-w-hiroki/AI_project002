import {
defineAction,
z,
type ActionsModule,
} from "@hatch/space-sdk";
import { count, desc, eq, max } from "drizzle-orm";
import * as schema from "./schema";

const resultShape = z.object({
  id: z.number(),
  score: z.number(),
  correct: z.number(),
  maxLevel: z.number(),
  maxCombo: z.number(),
  avgFindMs: z.number(),
  missColor: z.number(),
  missShape: z.number(),
  missDirection: z.number(),
  createdAt: z.string(),
});

export const Actions = {
  getState: defineAction({
    description:
      "Returns the best score, recent play history, and the saved sound on/off setting for the game.",
    request: z.object({}),
    response: z.object({
      bestScore: z.number(),
      playCount: z.number(),
      soundOn: z.boolean(),
      history: z.array(resultShape),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [best] = await db
        .select({ value: max(schema.results.score) })
        .from(schema.results);
      const [total] = await db.select({ value: count() }).from(schema.results);
      const rows = await db
        .select()
        .from(schema.results)
        .orderBy(desc(schema.results.id))
        .limit(50);
      const [sound] = await db
        .select()
        .from(schema.settings)
        .where(eq(schema.settings.key, "soundOn"));
      return {
        bestScore: best?.value ?? 0,
        playCount: total?.value ?? 0,
        soundOn: sound ? sound.value !== "off" : true,
        history: rows.slice(0, 8).map((row) => ({
          id: row.id,
          score: row.score,
          correct: row.correct,
          maxLevel: row.maxLevel,
          maxCombo: row.maxCombo,
          avgFindMs: row.avgFindMs,
          missColor: row.missColor,
          missShape: row.missShape,
          missDirection: row.missDirection,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    },
  }),

  saveResult: defineAction({
    description:
      "Saves one finished 60-second run (score, correct count, level, combo, average find time, and misses by type) and reports whether it beat the previous best.",
    request: z.object({
      score: z.number().int().min(0).max(1000000),
      correct: z.number().int().min(0).max(1000),
      maxLevel: z.number().int().min(1).max(100),
      maxCombo: z.number().int().min(0).max(1000),
      avgFindMs: z.number().int().min(0).max(3600000),
      missColor: z.number().int().min(0).max(1000),
      missShape: z.number().int().min(0).max(1000),
      missDirection: z.number().int().min(0).max(1000),
    }),
    response: z.object({
      bestScore: z.number(),
      isNewBest: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [best] = await db
        .select({ value: max(schema.results.score) })
        .from(schema.results);
      const previousBest = best?.value ?? 0;
      await db.insert(schema.results).values(args);
      ctx.invalidateQueries();
      return {
        bestScore: Math.max(previousBest, args.score),
        isNewBest: args.score > previousBest && previousBest > 0,
      };
    },
  }),

  setSound: defineAction({
    description: "Saves the sound on/off setting so it survives reloads.",
    request: z.object({ soundOn: z.boolean() }),
    response: z.object({ soundOn: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.settings)
        .values({ key: "soundOn", value: args.soundOn ? "on" : "off" })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: args.soundOn ? "on" : "off" },
        });
      ctx.invalidateQueries();
      return { soundOn: args.soundOn };
    },
  }),
} satisfies ActionsModule;
