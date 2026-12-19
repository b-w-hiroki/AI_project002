import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const plays = sqliteTable("plays", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  score: integer("score").notNull(),
  pitCount: integer("pit_count").notNull(),
  oshiiCount: integer("oshii_count").notNull(),
  missCount: integer("miss_count").notNull(),
  maxCombo: integer("max_combo").notNull(),
  rank: text("rank", { enum: ["S", "A", "B", "C", "D"] }).notNull(),
  playedAt: integer("played_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  soundOn: integer("sound_on").notNull().default(1),
});
