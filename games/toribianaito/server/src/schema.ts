import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const customQuestions = sqliteTable("custom_questions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  era: text("era").notNull(),
  type: text("type").notNull(),
  points: integer("points").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * Built-in bank questions live in code (bank.ts). Edits and deletions made in
 * the question bank are stored here as overrides keyed by the bank id, so the
 * curated bank itself never has to be rewritten and an edit can be reset.
 */
export const questionOverrides = sqliteTable("question_overrides", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sourceId: text("source_id").notNull().unique(),
  question: text("question"),
  answer: text("answer"),
  era: text("era"),
  type: text("type"),
  points: integer("points"),
  deleted: integer("deleted").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const gameSessions = sqliteTable("game_sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  era: text("era").notNull(),
  types: text("types").notNull(),
  teams: text("teams").notNull(),
  scores: text("scores").notNull(),
  cells: text("cells").notNull(),
  pointsMode: text("points_mode").notNull().default("standard"),
  timerSeconds: integer("timer_seconds").notNull().default(0),
  status: text("status").notNull().default("active"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
