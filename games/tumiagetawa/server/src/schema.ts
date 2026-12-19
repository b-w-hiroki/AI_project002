import { integer, sqliteTable } from "drizzle-orm/sqlite-core";

// Single-row table (id = 1) holding the player's best tower.
export const gameStats = sqliteTable("game_stats", {
  id: integer("id").primaryKey(),
  bestHeight: integer("best_height").notNull().default(0),
  bestPerfects: integer("best_perfects").notNull().default(0),
  plays: integer("plays").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
