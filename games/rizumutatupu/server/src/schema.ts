import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const plays = sqliteTable("plays", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  songId: text("song_id").notNull(),
  score: integer("score").notNull(),
  perfect: integer("perfect").notNull(),
  great: integer("great").notNull(),
  good: integer("good").notNull(),
  miss: integer("miss").notNull(),
  maxCombo: integer("max_combo").notNull(),
  accuracy: real("accuracy").notNull(),
  rank: text("rank").notNull(),
  playedAt: integer("played_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  offsetMs: integer("offset_ms").notNull().default(0),
  musicOn: integer("music_on").notNull().default(1),
  sfxOn: integer("sfx_on").notNull().default(1),
});
