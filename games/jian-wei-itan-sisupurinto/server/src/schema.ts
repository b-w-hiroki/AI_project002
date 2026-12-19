import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const results = sqliteTable("results", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  score: integer("score").notNull(),
  correct: integer("correct").notNull(),
  maxLevel: integer("max_level").notNull(),
  maxCombo: integer("max_combo").notNull(),
  avgFindMs: integer("avg_find_ms").notNull(),
  missColor: integer("miss_color").notNull(),
  missShape: integer("miss_shape").notNull(),
  missDirection: integer("miss_direction").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
