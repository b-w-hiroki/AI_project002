import { integer, sqliteTable } from "drizzle-orm/sqlite-core";

// Single row (id = 1): the player's best 60-second run.
export const bestScore = sqliteTable("best_score", {
  id: integer("id").primaryKey(),
  score: integer("score").notNull(),
  broken: integer("broken").notNull(),
  maxCombo: integer("max_combo").notNull(),
  plays: integer("plays").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
