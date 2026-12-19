import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Singleton row (id = 1): the player's best 60-second run plus play count.
export const best = sqliteTable("best", {
  id: integer("id").primaryKey(),
  score: integer("score").notNull(),
  correct: integer("correct").notNull(),
  total: integer("total").notNull(),
  maxCombo: integer("max_combo").notNull(),
  distance: integer("distance").notNull(),
  rank: text("rank", { enum: ["S", "A", "B", "C", "D"] }).notNull(),
  plays: integer("plays").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Singleton row (id = 1): cumulative 段位 points and best score per digit tier.
export const progress = sqliteTable("progress", {
  id: integer("id").primaryKey(),
  danPoints: integer("dan_points").notNull(),
  bestTier1: integer("best_tier1").notNull(),
  bestTier2: integer("best_tier2").notNull(),
  bestTier3: integer("best_tier3").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
