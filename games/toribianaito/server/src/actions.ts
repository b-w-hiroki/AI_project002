import {
  defineAction,
  z,
  type ActionsModule,
  type Ctx,
} from "@hatch/space-sdk";
import { desc, eq, or } from "drizzle-orm";
import * as schema from "./schema";
import { BANK, ERAS, POINTS, TYPES, type BankQuestion } from "./bank";

const eraEnum = z.enum(["1980", "1990", "2000", "2010", "2020"]);
const typeEnum = z.enum([
  "history",
  "science",
  "sports",
  "entertainment",
  "food",
  "geography",
]);
const pointsEnum = z.union([
  z.literal(100),
  z.literal(200),
  z.literal(300),
  z.literal(400),
  z.literal(500),
]);
const pointsModeEnum = z.enum(["light", "standard", "double"]);
const timerSecondsEnum = z.union([
  z.literal(0),
  z.literal(15),
  z.literal(30),
  z.literal(60),
]);

type PointsMode = z.infer<typeof pointsModeEnum>;

/** Board point values scale from the question's difficulty points. */
const POINT_SCALES: Record<PointsMode, number> = {
  light: 0.1,
  standard: 1,
  double: 2,
};

function scaledPoints(basePoints: number, mode: PointsMode): number {
  return Math.round(basePoints * POINT_SCALES[mode]);
}

const questionOut = z.object({
  id: z.string(),
  question: z.string(),
  answer: z.string(),
  era: z.string(),
  type: z.string(),
  points: z.number(),
  custom: z.boolean(),
  edited: z.boolean(),
});

const cellOut = z.object({
  cellId: z.string(),
  type: z.string(),
  points: z.number(),
  status: z.string(),
  winner: z.number().nullable(),
  /** 挑戦状マス（1ゲーム3枚だけ。正解で2倍、羽根が盤面に残る） */
  challenge: z.boolean(),
});

const gameOut = z.object({
  id: z.number(),
  era: z.string(),
  types: z.array(z.string()),
  teams: z.array(z.string()),
  scores: z.array(z.number()),
  cells: z.array(cellOut),
  pointsMode: z.string(),
  timerSeconds: z.number(),
  status: z.string(),
  remaining: z.number(),
});

interface StoredCell {
  cellId: string;
  type: string;
  /** Points awarded for this cell (already scaled by the points mode). */
  points: number;
  questionId: string;
  status: "open" | "done";
  winner: number | null;
  /** 挑戦状マスか（旧ゲームには無いので任意） */
  challenge?: boolean;
  /**
   * Snapshot of the question as it stood when the game started, so editing
   * or deleting it in the bank mid-game cannot break the board.
   */
  snapshot?: {
    question: string;
    answer: string;
    era: string;
    custom: boolean;
    edited: boolean;
  };
}

interface FullQuestion extends BankQuestion {
  custom: boolean;
  edited: boolean;
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = a[i] as T;
    a[i] = a[j] as T;
    a[j] = tmp;
  }
  return a;
}

/**
 * The effective question bank: built-in questions with any saved edits /
 * deletions applied, plus user-added custom questions.
 */
async function loadQuestions(ctx: Ctx): Promise<FullQuestion[]> {
  const db = ctx.db<typeof schema>();
  const [customs, overrides] = await Promise.all([
    db.select().from(schema.customQuestions),
    db.select().from(schema.questionOverrides),
  ]);
  const overrideById = new Map(overrides.map((o) => [o.sourceId, o]));
  const bank: FullQuestion[] = [];
  for (const q of BANK) {
    const override = overrideById.get(q.id);
    if (override?.deleted) continue;
    bank.push({
      id: q.id,
      question: override?.question ?? q.question,
      answer: override?.answer ?? q.answer,
      era: override?.era ?? q.era,
      type: override?.type ?? q.type,
      points: override?.points ?? q.points,
      custom: false,
      edited: override !== undefined,
    });
  }
  return [
    ...bank,
    ...customs.map((r) => ({
      id: `custom-${r.id}`,
      question: r.question,
      answer: r.answer,
      era: r.era,
      type: r.type,
      points: r.points,
      custom: true,
      edited: false,
    })),
  ];
}

function toQuestionOut(q: FullQuestion): z.infer<typeof questionOut> {
  return {
    id: q.id,
    question: q.question,
    answer: q.answer,
    era: q.era,
    type: q.type,
    points: q.points,
    custom: q.custom,
    edited: q.edited,
  };
}

type GameRow = typeof schema.gameSessions.$inferSelect;

function toGameOut(row: GameRow): z.infer<typeof gameOut> {
  const cells = JSON.parse(row.cells) as StoredCell[];
  return {
    id: row.id,
    era: row.era,
    types: JSON.parse(row.types) as string[],
    teams: JSON.parse(row.teams) as string[],
    scores: JSON.parse(row.scores) as number[],
    cells: cells.map((c) => ({
      cellId: c.cellId,
      type: c.type,
      points: c.points,
      status: c.status,
      winner: c.winner,
      challenge: c.challenge === true,
    })),
    pointsMode: row.pointsMode,
    timerSeconds: row.timerSeconds,
    status: row.status,
    remaining: cells.filter((c) => c.status === "open").length,
  };
}

const okResponse = z.object({ ok: z.literal(true) });

export const Actions = {
  getCatalog: defineAction({
    description:
      "Returns the era and type lists plus per era-by-type question counts, including custom and edited questions.",
    request: z.object({}),
    response: z.object({
      eras: z.array(z.object({ id: z.string(), label: z.string() })),
      types: z.array(z.object({ id: z.string(), label: z.string() })),
      points: z.array(z.number()),
      counts: z.array(
        z.object({ era: z.string(), type: z.string(), count: z.number() }),
      ),
      total: z.number(),
    }),
    async handler(ctx) {
      const all = await loadQuestions(ctx);
      const counts: { era: string; type: string; count: number }[] = [];
      for (const e of ERAS) {
        for (const t of TYPES) {
          counts.push({
            era: e.id,
            type: t.id,
            count: all.filter((q) => q.era === e.id && q.type === t.id).length,
          });
        }
      }
      return {
        eras: ERAS.map((e) => ({ id: e.id, label: e.label })),
        types: TYPES.map((t) => ({ id: t.id, label: t.label })),
        points: [...POINTS],
        counts,
        total: all.length,
      };
    },
  }),

  listQuestions: defineAction({
    description:
      "Lists trivia questions (bank plus custom, edits applied) filtered by era, type, and/or a keyword search over question and answer text.",
    request: z.object({
      era: z.string().nullable().default(null),
      type: z.string().nullable().default(null),
      query: z.string().max(100).nullable().default(null),
    }),
    response: z.object({ questions: z.array(questionOut) }),
    async handler(ctx, args) {
      let all = await loadQuestions(ctx);
      if (args.era) all = all.filter((q) => q.era === args.era);
      if (args.type) all = all.filter((q) => q.type === args.type);
      const keyword = args.query?.trim().toLowerCase();
      if (keyword) {
        all = all.filter(
          (q) =>
            q.question.toLowerCase().includes(keyword) ||
            q.answer.toLowerCase().includes(keyword),
        );
      }
      all.sort(
        (a, b) =>
          a.era.localeCompare(b.era) ||
          a.type.localeCompare(b.type) ||
          a.points - b.points,
      );
      return { questions: all.map(toQuestionOut) };
    },
  }),

  addQuestion: defineAction({
    description: "Adds a custom trivia question with era, type, and points.",
    request: z.object({
      question: z.string().trim().min(1).max(300),
      answer: z.string().trim().min(1).max(200),
      era: eraEnum,
      type: typeEnum,
      points: pointsEnum,
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const result = await db
        .insert(schema.customQuestions)
        .values({
          question: args.question,
          answer: args.answer,
          era: args.era,
          type: args.type,
          points: args.points,
        })
        .returning({ id: schema.customQuestions.id });
      const inserted = result[0];
      if (!inserted) throw new Error("addQuestion: insert returned no rows");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  updateQuestion: defineAction({
    description:
      "Edits one question (custom or built-in) and saves the change; built-in edits are stored as overrides.",
    request: z.object({
      id: z.string().min(1),
      question: z.string().trim().min(1).max(300),
      answer: z.string().trim().min(1).max(200),
      era: eraEnum,
      type: typeEnum,
      points: pointsEnum,
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      if (args.id.startsWith("custom-")) {
        const cid = Number(args.id.replace("custom-", ""));
        if (!Number.isInteger(cid) || cid <= 0) {
          throw new Error("updateQuestion: invalid custom id");
        }
        await db
          .update(schema.customQuestions)
          .set({
            question: args.question,
            answer: args.answer,
            era: args.era,
            type: args.type,
            points: args.points,
          })
          .where(eq(schema.customQuestions.id, cid));
      } else {
        if (!BANK.some((q) => q.id === args.id)) {
          throw new Error("updateQuestion: question not found");
        }
        const values = {
          sourceId: args.id,
          question: args.question,
          answer: args.answer,
          era: args.era,
          type: args.type,
          points: args.points,
          deleted: 0,
          updatedAt: new Date(),
        };
        await db
          .insert(schema.questionOverrides)
          .values(values)
          .onConflictDoUpdate({
            target: schema.questionOverrides.sourceId,
            set: values,
          });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteQuestion: defineAction({
    description:
      "Deletes one question (custom or built-in) from the bank; built-in deletions are stored as overrides.",
    request: z.object({ id: z.string().min(1) }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      if (args.id.startsWith("custom-")) {
        const cid = Number(args.id.replace("custom-", ""));
        if (!Number.isInteger(cid) || cid <= 0) {
          throw new Error("deleteQuestion: invalid custom id");
        }
        await db
          .delete(schema.customQuestions)
          .where(eq(schema.customQuestions.id, cid));
      } else {
        if (!BANK.some((q) => q.id === args.id)) {
          throw new Error("deleteQuestion: question not found");
        }
        const values = {
          sourceId: args.id,
          question: null,
          answer: null,
          era: null,
          type: null,
          points: null,
          deleted: 1,
          updatedAt: new Date(),
        };
        await db
          .insert(schema.questionOverrides)
          .values(values)
          .onConflictDoUpdate({
            target: schema.questionOverrides.sourceId,
            set: values,
          });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  resetQuestion: defineAction({
    description:
      "Restores an edited built-in question to its original text by removing its override.",
    request: z.object({ id: z.string().min(1) }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.questionOverrides)
        .where(eq(schema.questionOverrides.sourceId, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  startGame: defineAction({
    description:
      "Starts a trivia game: builds a board for the chosen era (or mix), types, teams, points mode, and thinking-time timer.",
    request: z.object({
      era: z.string(), // era id or "mix"
      types: z.array(typeEnum).min(2).max(6),
      teams: z.array(z.string().min(1).max(20)).min(2).max(4),
      pointsMode: pointsModeEnum.default("standard"),
      timerSeconds: timerSecondsEnum.default(0),
    }),
    response: z.object({ game: gameOut }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const all = await loadQuestions(ctx);
      const used = new Set<string>();
      const cells: StoredCell[] = [];
      for (const type of args.types) {
        for (const basePoints of POINTS) {
          let pool = all.filter(
            (q) =>
              q.type === type &&
              q.points === basePoints &&
              (args.era === "mix" || q.era === args.era) &&
              !used.has(q.id),
          );
          if (pool.length === 0) {
            pool = all.filter(
              (q) =>
                q.type === type &&
                (args.era === "mix" || q.era === args.era) &&
                !used.has(q.id),
            );
          }
          if (pool.length === 0) {
            pool = all.filter((q) => q.type === type && !used.has(q.id));
          }
          const picked = shuffle(pool)[0];
          if (!picked) continue;
          used.add(picked.id);
          cells.push({
            cellId: `${type}-${basePoints}`,
            type,
            points: scaledPoints(basePoints, args.pointsMode),
            questionId: picked.id,
            status: "open",
            winner: null,
            snapshot: {
              question: picked.question,
              answer: picked.answer,
              era: picked.era,
              custom: picked.custom,
              edited: picked.edited,
            },
          });
        }
      }
      if (cells.length === 0) {
        throw new Error(
          "選んだタイプに問題がありません。問題バンクで追加するか、タイプを変えてください。",
        );
      }
      // 挑戦状は3枚だけ（制限性）。低・中・最高点の3波に1枚ずつ置き、
      // なるべく違う列に散らす。正解で2倍、羽根が盤面に残る。
      const challengeTiers: number[][] = [[100, 200], [300, 400], [500]];
      const challengeTypes = new Set<string>();
      for (const tier of challengeTiers) {
        const inTier = cells.filter((c) =>
          tier.includes(Number(c.cellId.split("-").pop())),
        );
        const fresh = inTier.filter((c) => !challengeTypes.has(c.type));
        const picked = shuffle(fresh.length > 0 ? fresh : inTier)[0];
        if (picked) {
          picked.challenge = true;
          challengeTypes.add(picked.type);
        }
      }
      // 前の対戦（進行中・結果表示中）を片付けてから始める。
      // 残しておくと、新しい対戦を終えたときに古い対戦が復活してしまう。
      await db
        .update(schema.gameSessions)
        .set({ status: "ended", updatedAt: new Date() })
        .where(
          or(
            eq(schema.gameSessions.status, "active"),
            eq(schema.gameSessions.status, "finished"),
          ),
        );
      const scores = args.teams.map(() => 0);
      const result = await db
        .insert(schema.gameSessions)
        .values({
          era: args.era,
          types: JSON.stringify(args.types),
          teams: JSON.stringify(args.teams),
          scores: JSON.stringify(scores),
          cells: JSON.stringify(cells),
          pointsMode: args.pointsMode,
          timerSeconds: args.timerSeconds,
          status: "active",
        })
        .returning();
      const inserted = result[0];
      if (!inserted) throw new Error("startGame: insert returned no rows");
      ctx.invalidateQueries();
      return { game: toGameOut(inserted) };
    },
  }),

  getActiveGame: defineAction({
    description:
      "Returns the most recent game session that is active or just finished (for the results screen), if any.",
    request: z.object({}),
    response: z.object({ game: gameOut.nullable() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.gameSessions)
        .where(
          or(
            eq(schema.gameSessions.status, "active"),
            eq(schema.gameSessions.status, "finished"),
          ),
        )
        .orderBy(desc(schema.gameSessions.id))
        .limit(1);
      const row = rows[0];
      if (!row) return { game: null };
      return { game: toGameOut(row) };
    },
  }),

  openCell: defineAction({
    description:
      "Opens one board cell and returns its question and answer for the host.",
    request: z.object({
      sessionId: z.number().int().positive(),
      cellId: z.string().min(1),
    }),
    response: z.object({
      question: questionOut,
      cellId: z.string(),
      /** 挑戦状マスか。正解時の得点は awardPoints（挑戦状は2倍）。 */
      challenge: z.boolean(),
      awardPoints: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.gameSessions)
        .where(eq(schema.gameSessions.id, args.sessionId))
        .limit(1);
      const row = rows[0];
      if (!row) throw new Error("openCell: game not found");
      const cells = JSON.parse(row.cells) as StoredCell[];
      const cell = cells.find((c) => c.cellId === args.cellId);
      if (!cell) throw new Error("openCell: cell not found");
      if (cell.status !== "open") {
        throw new Error("そのマスは使用済みです。ボードを更新しました。");
      }

      if (cell.snapshot) {
        return {
          question: {
            id: cell.questionId,
            question: cell.snapshot.question,
            answer: cell.snapshot.answer,
            era: cell.snapshot.era,
            type: cell.type,
            points: cell.points,
            custom: cell.snapshot.custom,
            edited: cell.snapshot.edited,
          },
          cellId: cell.cellId,
          challenge: cell.challenge === true,
          awardPoints: cell.points * (cell.challenge ? 2 : 1),
        };
      }

      // Games started before snapshots existed: resolve from the live bank,
      // falling back to the original built-in text if it was since deleted.
      const all = await loadQuestions(ctx);
      let q = all.find((b) => b.id === cell.questionId);
      if (!q) {
        const original = BANK.find((b) => b.id === cell.questionId);
        if (original) q = { ...original, custom: false, edited: false };
      }
      if (!q) throw new Error("openCell: question missing");
      return {
        question: { ...toQuestionOut(q), points: cell.points },
        cellId: cell.cellId,
        challenge: cell.challenge === true,
        awardPoints: cell.points * (cell.challenge ? 2 : 1),
      };
    },
  }),

  resolveCell: defineAction({
    description:
      "Resolves an opened cell: awards its points to the winning team (or none) and updates the scoreboard.",
    request: z.object({
      sessionId: z.number().int().positive(),
      cellId: z.string().min(1),
      winner: z.number().int().min(-1), // -1 = nobody
    }),
    response: z.object({
      game: gameOut,
      /** 実際に得点したチーム（-1 = だれも正解なし）。二重送信でも最初の判定を返す。 */
      winner: z.number(),
      /** すでに判定済みのマスへの再送信だったか */
      alreadyDone: z.boolean(),
      /** 挑戦状マスだったか */
      challenge: z.boolean(),
      /** 実際に加算された点数（挑戦状は2倍） */
      awardPoints: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.gameSessions)
        .where(eq(schema.gameSessions.id, args.sessionId))
        .limit(1);
      const row = rows[0];
      if (!row) throw new Error("resolveCell: game not found");
      const cells = JSON.parse(row.cells) as StoredCell[];
      const scores = JSON.parse(row.scores) as number[];
      const cell = cells.find((c) => c.cellId === args.cellId);
      if (!cell) throw new Error("resolveCell: cell not found");
      const alreadyDone = cell.status !== "open";
      const awardPoints = cell.points * (cell.challenge ? 2 : 1);
      if (!alreadyDone) {
        cell.status = "done";
        cell.winner = args.winner >= 0 ? args.winner : null;
        if (args.winner >= 0 && scores[args.winner] !== undefined) {
          scores[args.winner] = (scores[args.winner] as number) + awardPoints;
        }
      }
      const winner = cell.winner ?? -1;
      const remaining = cells.filter((c) => c.status === "open").length;
      const status = remaining === 0 ? "finished" : "active";
      const updated = await db
        .update(schema.gameSessions)
        .set({
          cells: JSON.stringify(cells),
          scores: JSON.stringify(scores),
          status,
          updatedAt: new Date(),
        })
        .where(eq(schema.gameSessions.id, args.sessionId))
        .returning();
      ctx.invalidateQueries();
      const updatedRow = updated[0];
      if (!updatedRow) throw new Error("resolveCell: update returned no rows");
      return {
        game: toGameOut(updatedRow),
        winner,
        alreadyDone,
        challenge: cell.challenge === true,
        awardPoints,
      };
    },
  }),

  endGame: defineAction({
    description: "Ends (archives) the given game session.",
    request: z.object({ sessionId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.gameSessions)
        .set({ status: "ended", updatedAt: new Date() })
        .where(eq(schema.gameSessions.id, args.sessionId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
