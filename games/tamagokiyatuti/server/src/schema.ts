import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One row (id = 1): the best finished run of たまごキャッチ.
export const bestScore = sqliteTable("best_score", {
  id: integer("id").primaryKey(),
  score: integer("score").notNull(),
  caught: integer("caught").notNull(),
  maxCombo: integer("max_combo").notNull(),
  rank: text("rank", { enum: ["S", "A", "B", "C", "D"] }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
