import { integer, sqliteTable } from "drizzle-orm/sqlite-core";

export const bestScore = sqliteTable("best_score", {
  id: integer("id").primaryKey(),
  score: integer("score").notNull(),
  made: integer("made").notNull(),
  maxCombo: integer("max_combo").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
