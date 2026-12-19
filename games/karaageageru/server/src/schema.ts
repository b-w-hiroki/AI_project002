import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One row per finished 60-second game. The best score is the max row.
export const scores = sqliteTable("scores", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  score: integer("score").notNull(),
  rank: text("rank", { enum: ["S", "A", "B", "C", "D"] }).notNull(),
  served: integer("served").notNull(),
  maxCombo: integer("max_combo").notNull(),
  orders: integer("orders").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
