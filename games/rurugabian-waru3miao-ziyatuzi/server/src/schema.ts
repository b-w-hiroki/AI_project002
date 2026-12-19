import { integer, sqliteTable } from "drizzle-orm/sqlite-core";

// One row per finished 60-second run of ルールが変わる3秒ジャッジ.
export const gameResults = sqliteTable("game_results", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  score: integer("score").notNull(),
  correct: integer("correct").notNull(),
  total: integer("total").notNull(),
  avgReactionMs: integer("avg_reaction_ms").notNull(),
  maxCombo: integer("max_combo").notNull(),
  meaningMisses: integer("meaning_misses").notNull(),
  inkMisses: integer("ink_misses").notNull(),
  meaningTotal: integer("meaning_total").notNull(),
  inkTotal: integer("ink_total").notNull(),
  playedAt: integer("played_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
