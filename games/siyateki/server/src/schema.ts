import { integer, sqliteTable } from "drizzle-orm/sqlite-core";

// Single row (id = 1): the player's best score and how many games finished.
export const best = sqliteTable("best", {
  id: integer("id").primaryKey(),
  score: integer("score").notNull().default(0),
  plays: integer("plays").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
