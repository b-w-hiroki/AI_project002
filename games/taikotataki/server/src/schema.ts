import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const bestScores = sqliteTable("best_scores", {
  id: integer("id").primaryKey(),
  score: integer("score").notNull(),
  rank: text("rank").notNull(),
  maxCombo: integer("max_combo").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
