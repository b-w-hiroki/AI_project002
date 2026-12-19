import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Single-row best record (id = 1) plus total plays.
export const bestRecord = sqliteTable("best_record", {
  id: integer("id").primaryKey(),
  score: integer("score").notNull().default(0),
  hits: integer("hits").notNull().default(0),
  rank: text("rank").notNull().default("D"),
  plays: integer("plays").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
