import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const scores = sqliteTable("scores", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sales: integer("sales").notNull(),
  served: integer("served").notNull(),
  maxCombo: integer("max_combo").notNull(),
  rank: text("rank", { enum: ["S", "A", "B", "C"] }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
