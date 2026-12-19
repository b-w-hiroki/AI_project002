import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const scores = sqliteTable("scores", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  score: integer("score").notNull(),
  rank: text("rank", { enum: ["S", "A", "B", "C", "D"] }).notNull(),
  correct: integer("correct").notNull(),
  total: integer("total").notNull(),
  survivedSec: integer("survived_sec").notNull(),
  gentle: integer("gentle").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
