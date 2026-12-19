import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const scores = sqliteTable("scores", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  score: integer("score").notNull(),
  rank: text("rank", { enum: ["S", "A", "B", "C", "D"] }).notNull(),
  sliced: integer("sliced").notNull(),
  maxCombo: integer("max_combo").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
