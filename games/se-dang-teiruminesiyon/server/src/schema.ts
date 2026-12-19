import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const runs = sqliteTable("runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  score: integer("score").notNull(),
  roundReached: integer("round_reached").notNull(),
  maxLength: integer("max_length").notNull(),
  rank: text("rank").notNull(),
  mistakes: integer("mistakes").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
