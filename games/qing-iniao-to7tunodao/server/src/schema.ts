import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// ゲームのセーブは1行だけ。進行中データと図鑑・周回メタをJSON文字列で持つ。
export const gameSave = sqliteTable("game_save", {
  id: integer("id").primaryKey(),
  runJson: text("run_json"),
  metaJson: text("meta_json").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
