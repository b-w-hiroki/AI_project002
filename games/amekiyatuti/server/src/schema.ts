import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Single-row table (id = 1): the player's best result so far.
export const bestScores = sqliteTable("best_scores", {
  id: integer("id").primaryKey(),
  score: integer("score").notNull(),
  rank: text("rank", { enum: ["S", "A", "B", "C", "D"] }).notNull(),
  caught: integer("caught").notNull(),
  maxCombo: integer("max_combo").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
