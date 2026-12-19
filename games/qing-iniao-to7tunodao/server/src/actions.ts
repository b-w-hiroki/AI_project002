import {
defineAction,
z,
type ActionsModule,
} from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import * as schema from "./schema";

const saveResponse = z.object({
  runJson: z.string().nullable(),
  metaJson: z.string().nullable(),
  updatedAt: z.string().nullable(),
});

export const Actions = {
  loadGame: defineAction({
    description: "ゲームのセーブ（進行中データとエンディング図鑑・周回情報）を読み込む",
    request: z.object({}),
    response: saveResponse,
    async handler(ctx): Promise<z.infer<typeof saveResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.gameSave)
        .where(eq(schema.gameSave.id, 1))
        .limit(1);
      const row = rows[0];
      if (!row) return { runJson: null, metaJson: null, updatedAt: null };
      return {
        runJson: row.runJson,
        metaJson: row.metaJson,
        updatedAt: row.updatedAt.toISOString(),
      };
    },
  }),

  saveGame: defineAction({
    description: "ゲームのセーブ（進行中データとエンディング図鑑・周回情報）を保存する",
    request: z.object({
      runJson: z.string().max(200_000).nullable(),
      metaJson: z.string().max(200_000),
    }),
    response: z.object({ updatedAt: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      await db
        .insert(schema.gameSave)
        .values({ id: 1, runJson: args.runJson, metaJson: args.metaJson, updatedAt: now })
        .onConflictDoUpdate({
          target: schema.gameSave.id,
          set: { runJson: args.runJson, metaJson: args.metaJson, updatedAt: now },
        });
      ctx.invalidateQueries();
      return { updatedAt: now.toISOString() };
    },
  }),

  resetGame: defineAction({
    description: "セーブとエンディング図鑑をすべて消して最初からにする",
    request: z.object({}),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.gameSave).where(eq(schema.gameSave.id, 1));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
