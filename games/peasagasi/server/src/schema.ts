import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One row per finished 60-second run. The best score is derived from these
// rows (max score), so there is no separate best/settings table to drift.
export const plays = sqliteTable("plays", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  score: integer("score").notNull(),
  pairs: integer("pairs").notNull(),
  maxCombo: integer("max_combo").notNull(),
  boards: integer("boards").notNull(),
  rank: text("rank", { enum: ["S", "A", "B", "C"] }).notNull(),
  playedAt: integer("played_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
