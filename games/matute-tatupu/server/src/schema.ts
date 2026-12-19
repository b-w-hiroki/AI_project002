import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One finished 5-round game. `averageMs` includes the +1000ms foul penalty
// per invalid round, so the best is simply the lowest average.
export const plays = sqliteTable("plays", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  averageMs: integer("average_ms").notNull(),
  fastestMs: integer("fastest_ms"),
  rank: text("rank", { enum: ["S", "A", "B", "C"] }).notNull(),
  fouls: integer("fouls").notNull(),
  // Final points (100-point purse ± bets). Null for plays before betting.
  score: integer("score"),
  // JSON array of 5 entries: reaction ms (number) or null for a foul/timeout.
  roundsJson: text("rounds_json").notNull(),
  playedAt: integer("played_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  soundOn: integer("sound_on").notNull().default(1),
});
