import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const gameBest = sqliteTable("game_best", {
  id: integer("id").primaryKey(),
  clears: integer("clears").notNull().default(0),
  stars: integer("stars").notNull().default(0),
  score: integer("score").notNull().default(0),
  rank: text("rank", { enum: ["S", "A", "B", "C"] }).notNull().default("C"),
  plays: integer("plays").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});
