import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const bestScore = sqliteTable("best_score", {
  id: integer("id").primaryKey(),
  score: integer("score").notNull().default(0),
  jumps: integer("jumps").notNull().default(0),
  maxCombo: integer("max_combo").notNull().default(0),
  rank: text("rank").notNull().default("D"),
  totalDoubles: integer("total_doubles").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
