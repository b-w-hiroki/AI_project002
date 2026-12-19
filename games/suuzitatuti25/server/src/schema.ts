import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** One finished run of すうじタッチ25. Times are milliseconds. */
export const results = sqliteTable("results", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Final time after penalties and fever bonuses. */
  finalMs: integer("final_ms").notNull(),
  /** Wall-clock time from start to tapping 25. */
  rawMs: integer("raw_ms").notNull(),
  penaltyMs: integer("penalty_ms").notNull(),
  bonusMs: integer("bonus_ms").notNull(),
  mistakes: integer("mistakes").notNull(),
  maxCombo: integer("max_combo").notNull(),
  rank: text("rank", { enum: ["S", "A", "B", "C"] }).notNull(),
  /** JSON array of cumulative elapsed ms at each correct tap (25 entries). */
  splits: text("splits").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
