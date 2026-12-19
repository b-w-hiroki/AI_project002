import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type Catalog = ApiResponse<typeof api, "getCatalog">;
type Game = NonNullable<ApiResponse<typeof api, "getActiveGame">["game"]>;
type Question = ApiResponse<typeof api, "listQuestions">["questions"][number];
type OpenedQuestion = ApiResponse<typeof api, "openCell">["question"];
/** 開いたマス1枚ぶん（挑戦状かどうかと、実際に得られる点数つき） */
type OpenedCell = {
  cellId: string;
  question: OpenedQuestion;
  challenge: boolean;
  awardPoints: number;
};

const TEAM_COLORS = ["#E4572E", "#1B9AAA", "#F5B301", "#7FB069"];
/** チーム色の上に置く文字色。ゴールド／グリーンは白文字だと読めないため濃色にする。 */
const TEAM_TEXT = ["#ffffff", "#ffffff", "#231a00", "#1c2b12"];
const TEAM_COLOR_NAMES = ["レッド", "ティール", "ゴールド", "グリーン"];
const POINTS_LIST = [100, 200, 300, 400, 500];

/** 点数が高いほど濃く目立つタイル色（100=淡い金 → 500=深い橙金）。文字は常に濃色で読める。 */
const TILE_BG: Record<number, string> = {
  100: "#fbe3a1",
  200: "#f9cf62",
  300: "#f5b301",
  400: "#ee8f0a",
  500: "#e4572e",
};

/** 手番ルール：得点したチームが次を選ぶ（既定）／順番に選ぶ */
type TurnRule = "scorer" | "rotate";

/** 点数モード：問題の難しさ（100〜500）を盤面の得点へ換算する倍率 */
type PointsMode = "light" | "standard" | "double";
const POINT_MODES: {
  id: PointsMode;
  label: string;
  range: string;
  note: string;
  scale: number;
}[] = [
  { id: "light", label: "ライト", range: "10〜50点", note: "気軽に、差がつきにくい", scale: 0.1 },
  { id: "standard", label: "スタンダード", range: "100〜500点", note: "テレビ風の定番", scale: 1 },
  { id: "double", label: "ダブル", range: "200〜1000点", note: "一発逆転あり", scale: 2 },
];
function displayPoints(basePoints: number, mode: PointsMode): number {
  const scale = POINT_MODES.find((m) => m.id === mode)?.scale ?? 1;
  return Math.round(basePoints * scale);
}
function pointsModeLabel(mode: string): string {
  return POINT_MODES.find((m) => m.id === mode)?.label ?? mode;
}

/** 考える時間タイマー（0 = なし） */
type TimerSeconds = 0 | 15 | 30 | 60;
const TIMER_OPTIONS: { id: TimerSeconds; label: string }[] = [
  { id: 0, label: "なし" },
  { id: 15, label: "15秒" },
  { id: 30, label: "30秒" },
  { id: 60, label: "60秒" },
];

/** ボードの列見出し用に短くしたタイプ名。列幅が狭いスマホでも語の途中で折れない。 */
const TYPE_SHORT: Record<string, string> = {
  history: "歴史",
  science: "科学",
  sports: "スポーツ",
  entertainment: "エンタメ",
  food: "食べ物",
  geography: "地理",
};

function eraLabel(catalog: Catalog | undefined, id: string): string {
  if (id === "mix") return "ミックス（全年代）";
  return catalog?.eras.find((e) => e.id === id)?.label ?? id;
}
function typeLabel(catalog: Catalog | undefined, id: string): string {
  return catalog?.types.find((t) => t.id === id)?.label ?? id;
}
function typeShortLabel(catalog: Catalog | undefined, id: string): string {
  return TYPE_SHORT[id] ?? typeLabel(catalog, id);
}

type View = "setup" | "board" | "bank" | "add";

export function App() {
  const queryClient = useQueryClient();
  const catalog = useQuery({ queryKey: ["catalog"], queryFn: () => api.getCatalog({}) });
  const activeGame = useQuery({
    queryKey: ["active-game"],
    queryFn: () => api.getActiveGame({}),
  });

  const [view, setView] = useState<View>("setup");
  const [opened, setOpened] = useState<OpenedCell | null>(null);
  const [endError, setEndError] = useState<string | null>(null);
  const [endFailedId, setEndFailedId] = useState<number | null>(null);
  const endGuardRef = useRef(false);
  const endNavSeqRef = useRef(0);
  const navSeqRef = useRef(0);
  // 問題を閉じても考える時間の残りを保持する（閉じ直しで満タンに戻らない）
  const [savedTimer, setSavedTimer] = useState<{
    key: string;
    secondsLeft: number;
    used: boolean;
    running: boolean;
  } | null>(null);
  const [turnRule, setTurnRule] = useState<TurnRule>(() => {
    try {
      return localStorage.getItem("trivia-turn-rule") === "rotate"
        ? "rotate"
        : "scorer";
    } catch {
      return "scorer";
    }
  });
  const [nextPicker, setNextPicker] = useState(0);
  const [announcement, setAnnouncement] = useState("");
  const [stampCellId, setStampCellId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 設定はタブを移動しても消えないよう、ここで持つ
  const [setupEra, setSetupEra] = useState<string>("mix");
  const [setupTypes, setSetupTypes] = useState<string[]>([
    "history",
    "sports",
    "entertainment",
    "food",
    "geography",
  ]);
  const [setupTeams, setSetupTeams] = useState<string[]>(["チームA", "チームB"]);
  const [setupPointsMode, setSetupPointsMode] =
    useState<PointsMode>("standard");
  const [setupTimerSeconds, setSetupTimerSeconds] = useState<TimerSeconds>(30);
  const navigatedRef = useRef(false);

  const game = activeGame.data?.game ?? null;
  // 対戦中でもタイトルには戻れる（戻り先は再開バナーで案内する）。
  // ボード表示中にゲームが無くなったらタイトルへ寄せる。
  const effectiveView: View = view === "board" && !game ? "setup" : view;

  // 開いた直後に対戦が残っていたら、まずボードを見せる。
  // 自分でタブを押した後は、その画面を尊重する。
  useEffect(() => {
    if (game && !navigatedRef.current) setView("board");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game?.id]);

  const go = (next: View) => {
    navigatedRef.current = true;
    navSeqRef.current += 1;
    setNotice(null);
    setView(next);
  };

  // 手番はゲームごとに端末へ保存し、リロードしても続きから案内できるようにする
  useEffect(() => {
    if (!game) return;
    try {
      const saved = Number(localStorage.getItem(`trivia-next-picker-${game.id}`));
      setNextPicker(
        Number.isInteger(saved) && saved >= 0 && saved < game.teams.length
          ? saved
          : 0,
      );
    } catch {
      setNextPicker(0);
    }
    // ゲームが切り替わったときだけ復元する
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game?.id]);

  const changeTurnRule = (rule: TurnRule) => {
    setTurnRule(rule);
    try {
      localStorage.setItem("trivia-turn-rule", rule);
    } catch {
      /* 保存できなくても今回のゲームでは有効 */
    }
  };

  const handleResolved = (info: {
    cellId: string;
    winner: number;
    points: number;
    challenge?: boolean;
  }): number => {
    if (!game) return nextPicker;
    setStampCellId(info.cellId);
    const next =
      turnRule === "rotate"
        ? (nextPicker + 1) % game.teams.length
        : info.winner >= 0
          ? info.winner
          : nextPicker;
    setNextPicker(next);
    try {
      localStorage.setItem(`trivia-next-picker-${game.id}`, String(next));
    } catch {
      /* 保存できなくても画面表示は続く */
    }
    setAnnouncement(
      info.winner >= 0
        ? info.challenge
          ? `挑戦状クリア！${game.teams[info.winner] ?? ""}が${info.points}点と羽根を獲得。鳥が少し黙りました。次は${game.teams[next] ?? ""}が選びます。`
          : `${game.teams[info.winner] ?? ""}が${info.points}点を獲得しました。次は${game.teams[next] ?? ""}が選びます。`
        : info.challenge
          ? `挑戦状は鳥の勝ち。だれも正解しませんでした。次は${game.teams[next] ?? ""}が選びます。`
          : `だれも正解しませんでした。次は${game.teams[next] ?? ""}が選びます。`,
    );
    return next;
  };

  const endGame = useMutation({
    mutationFn: (sessionId: number) => api.endGame({ sessionId }),
    onSuccess: () => {
      endGuardRef.current = false;
      setEndError(null);
      setEndFailedId(null);
      setOpened(null);
      // 終了処理中に別のタブへ移っていたら、その画面を尊重する
      if (navSeqRef.current === endNavSeqRef.current) setView("setup");
      queryClient.invalidateQueries({ queryKey: ["active-game"] });
    },
    onError: (_e, sessionId) => {
      endGuardRef.current = false;
      setEndFailedId(sessionId);
      setEndError("ゲームを終了できませんでした。");
    },
  });
  // 二度押し・二本指でも終了処理は1回だけ走らせる
  const requestEnd = (sessionId: number) => {
    if (endGuardRef.current) return;
    endGuardRef.current = true;
    endNavSeqRef.current = navSeqRef.current;
    endGame.mutate(sessionId);
  };

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main
        className={`mx-auto w-full max-w-5xl px-4 ${
          effectiveView === "board" && game
            ? // ボードは基本1画面。背の低い画面ではタイルを潰さず、ページ側をスクロールさせる
              "flex min-h-dvh flex-col pb-24"
            : effectiveView === "setup"
              ? // 下部に固定する開始ボタンぶんの余白
                "pb-52"
              : "pb-32"
        }`}
      >
        {/* Stage header：ボード表示中は縮小して、舞台（ボード）に高さを譲る */}
        {effectiveView === "board" && game ? (
          <header className="flex shrink-0 items-center justify-between gap-3 pt-3 pb-2">
            <h1 className="font-display shrink-0 whitespace-nowrap text-base text-[var(--accent)] sm:text-lg">
              トリビアナイト
            </h1>
            <p className="truncate text-sm font-bold text-[var(--dim)]">
              {game.era === "mix" ? "ミックス" : eraLabel(catalog.data, game.era)} ／ {pointsModeLabel(game.pointsMode)}
              {game.timerSeconds > 0 ? ` ／ ${game.timerSeconds}秒` : ""}
            </p>
          </header>
        ) : effectiveView === "setup" ? null : (
          <header className="pt-5 pb-4 text-center">
            <MarqueeLights />
            <h1 className="font-display hero-title mt-3 text-3xl text-[var(--accent)] sm:text-4xl">
              トリビアナイト
            </h1>
          </header>
        )}

        {/* 得点結果の読み上げ（画面には出さない） */}
        <p aria-live="polite" className="sr-only">
          {announcement}
        </p>

        {endError && (
          <div
            role="alert"
            className="mb-4 flex flex-wrap items-center justify-center gap-2 rounded-lg bg-[var(--surface)] px-4 py-3 text-center text-sm font-bold text-[var(--coral)] ring-2 ring-[var(--coral)]"
          >
            <p>{endError}</p>
            {endFailedId !== null && (
              <button
                type="button"
                disabled={endGame.isPending}
                onClick={() => requestEnd(endFailedId)}
                className="inline-flex min-h-11 items-center rounded-full bg-[var(--coral)] px-4 font-black text-white disabled:opacity-50"
              >
                再試行
              </button>
            )}
          </div>
        )}

        {notice && effectiveView !== "board" && (
          <div
            role="status"
            className="mb-4 flex items-center gap-2 rounded-lg bg-[var(--surface)] px-4 py-2 text-sm font-bold ring-2 ring-[var(--accent)]"
          >
            <p className="min-w-0 flex-1 leading-relaxed">{notice}</p>
            <button
              type="button"
              aria-label="お知らせを閉じる"
              onClick={() => setNotice(null)}
              className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-[var(--dim)]"
            >
              ✕
            </button>
          </div>
        )}

        {catalog.isPending || activeGame.isPending ? (
          <div aria-label="読み込み中" className="py-10">
            <div className="space-y-3" aria-hidden>
              <div className="h-24 animate-pulse rounded-[var(--radius)] bg-[var(--surface)]" />
              <div className="h-40 animate-pulse rounded-[var(--radius)] bg-[var(--surface)]" />
              <div className="h-12 animate-pulse rounded-full bg-[var(--surface)]" />
            </div>
            <p className="mt-4 text-center text-[var(--dim)]">読み込み中…</p>
          </div>
        ) : catalog.error || activeGame.error ? (
          <div className="py-16 text-center">
            <p className="text-[var(--coral)]">読み込みに失敗しました。</p>
            <button
              type="button"
              className="mt-4 inline-flex min-h-11 items-center rounded-full bg-[var(--accent)] px-6 font-bold text-[var(--on-accent)]"
              onClick={() => {
                catalog.refetch();
                activeGame.refetch();
              }}
            >
              再試行
            </button>
          </div>
        ) : effectiveView === "board" && game ? (
          <Board
            game={game}
            catalog={catalog.data}
            opened={opened}
            setOpened={setOpened}
            nextPicker={nextPicker}
            stampCellId={stampCellId}
            announcement={announcement}
            ending={endGame.isPending}
            onEnd={() => requestEnd(game.id)}
            onRematched={() => {
              setStampCellId(null);
              setAnnouncement("");
              queryClient.invalidateQueries({ queryKey: ["active-game"] });
            }}
          />
        ) : effectiveView === "bank" ? (
          <Bank catalog={catalog.data} onAdd={() => go("add")} />
        ) : effectiveView === "add" ? (
          <AddForm catalog={catalog.data} onDone={() => go("bank")} />
        ) : (
          <Setup
            catalog={catalog.data}
            game={game}
            onResume={() => go("board")}
            era={setupEra}
            setEra={setSetupEra}
            types={setupTypes}
            setTypes={setSetupTypes}
            teams={setupTeams}
            setTeams={setSetupTeams}
            pointsMode={setupPointsMode}
            setPointsMode={setSetupPointsMode}
            timerSeconds={setupTimerSeconds}
            setTimerSeconds={setSetupTimerSeconds}
            turnRule={turnRule}
            onTurnRuleChange={changeTurnRule}
            onStarted={() => {
              navigatedRef.current = true;
              setNotice(null);
              setStampCellId(null);
              setAnnouncement("");
              setView("board");
              queryClient.invalidateQueries({ queryKey: ["active-game"] });
            }}
          />
        )}
      </main>

      {/* Bottom nav: どのタブも常に押せる。押しても何も起きないタブは作らない。
          対戦が無いときに「ボード」を押したら、理由と次の一手を案内する。 */}
      <nav
        aria-label="画面切り替え"
        className="fixed inset-x-0 bottom-0 z-40 border-t-2 border-[var(--border)] bg-[#0d1330]/95 pb-safe backdrop-blur"
      >
        <div className="mx-auto grid max-w-5xl grid-cols-4">
          <NavButton
            label="タイトル"
            active={effectiveView === "setup"}
            onClick={() => go("setup")}
          />
          <NavButton
            label="ボード"
            active={effectiveView === "board"}
            onClick={() => {
              if (game) {
                go("board");
              } else {
                navigatedRef.current = true;
                setView("setup");
                setNotice(
                  "ボードはゲームを始めると開きます。まずは「すぐ始める」を押してください。",
                );
                window.scrollTo({ top: 0, behavior: "smooth" });
              }
            }}
          />
          <NavButton
            label="問題バンク"
            active={effectiveView === "bank"}
            onClick={() => go("bank")}
          />
          <NavButton
            label="問題を追加"
            active={effectiveView === "add"}
            onClick={() => go("add")}
          />
        </div>
      </nav>

      {opened && game && effectiveView === "board" && (
        <QuestionModal
          game={game}
          opened={opened}
          catalog={catalog.data}
          turnRule={turnRule}
          nextPicker={nextPicker}
          savedTimer={savedTimer}
          onSaveTimer={setSavedTimer}
          onClose={() => setOpened(null)}
          onResolved={handleResolved}
        />
      )}
    </div>
  );
}

function NavButton(props: {
  label: string;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={props.disabled}
      onPointerDown={(e) => {
        if (e.button === 0) props.onClick();
      }}
      onClick={(e) => {
        if (e.detail === 0) props.onClick();
      }}
      aria-current={props.active ? "page" : undefined}
      className={`relative flex min-h-[52px] flex-col items-center justify-center gap-0.5 px-1 py-2 text-sm font-bold ${
        props.active
          ? "text-[var(--accent)]"
          : props.disabled
            ? "text-[#7c86a8]"
            : "text-[var(--dim)]"
      }`}
    >
      <span
        aria-hidden
        className={`absolute inset-x-5 top-0 h-[3px] rounded-full ${
          props.active ? "bg-[var(--accent)]" : "bg-transparent"
        }`}
      />
      {props.label}
      <span
        aria-hidden
        className={`h-1.5 w-1.5 rounded-full ${
          props.active ? "bg-[var(--accent)]" : "bg-transparent"
        }`}
      />
    </button>
  );
}

/* ---------------- 鳥キャラ ---------------- */

/** 司会の鳥。表情は3つだけ：考える／うれしい／大喜び。 */
function BirdMascot(props: {
  mood: "think" | "happy" | "cheer";
  className?: string;
}) {
  const { mood } = props;
  return (
    <svg
      viewBox="0 0 220 210"
      role="img"
      aria-label={
        mood === "cheer" ? "大喜びする鳥" : mood === "happy" ? "うれしそうな鳥" : "考えている鳥"
      }
      className={props.className}
    >
      {/* 尾羽 */}
      <path d="M52 138 L8 168 L44 172 L14 196 L70 182 Z" fill="#1b9aaa" />
      {/* 足 */}
      <path d="M96 190 v14 M88 204 h18 M136 190 v14 M128 204 h18" stroke="#1c1c2e" strokeWidth="7" strokeLinecap="round" fill="none" />
      {/* 体と頭 */}
      <ellipse cx="112" cy="128" rx="64" ry="62" fill="#f5b301" />
      <circle cx="132" cy="64" r="46" fill="#f5b301" />
      {/* おなか */}
      <ellipse cx="122" cy="146" rx="36" ry="38" fill="#fff8e7" />
      {/* 冠羽 */}
      <path d="M112 26 q-8 -22 -26 -26 M132 20 q0 -24 -14 -34 M152 26 q10 -20 28 -22" stroke="#e4572e" strokeWidth="10" strokeLinecap="round" fill="none" transform="translate(0 14)" />
      {/* 翼 */}
      <g className="bird-wing">
        <ellipse cx="84" cy="142" rx="20" ry="36" transform="rotate(24 84 142)" fill="#1b9aaa" />
      </g>
      {/* ほっぺ */}
      <circle cx="104" cy="82" r="10" fill="#e4572e" opacity="0.55" />
      {/* 目 */}
      {mood === "think" ? (
        <g className="bird-eye">
          <circle cx="140" cy="58" r="8" fill="#1c1c2e" />
          <circle cx="143" cy="55" r="2.6" fill="#fff8e7" />
        </g>
      ) : (
        <path d="M128 60 q12 -14 24 0" stroke="#1c1c2e" strokeWidth="7" strokeLinecap="round" fill="none" />
      )}
      {/* くちばし */}
      {mood === "cheer" ? (
        <path d="M168 66 L204 78 L170 84 L196 98 L166 96 Z" fill="#e4572e" />
      ) : (
        <path d="M166 64 L206 80 L166 94 Z" fill="#e4572e" />
      )}
      {/* 蝶ネクタイ（司会者） */}
      <path d="M118 108 L92 94 v28 Z M118 108 L144 94 v28 Z" fill="#e4572e" />
      <circle cx="118" cy="108" r="7" fill="#1c1c2e" />
    </svg>
  );
}

/** 羽根1枚。挑戦状をクリアした証として盤面とスコアに残る。 */
function Feather(props: { className?: string; dimmed?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={props.className}
      style={props.dimmed ? { opacity: 0.25 } : undefined}
    >
      <path
        d="M20 4c-6 0-13 5-15 13l-1 3 3-1C15 17 20 10 20 4Z"
        fill="currentColor"
      />
      <path
        d="M5 19C8 13 13 8 19 5"
        stroke="rgba(0,0,0,0.35)"
        strokeWidth="1.6"
        fill="none"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 挑戦状クリア数で変わる鳥のひとこと。3枚で黙る。 */
const BIRD_PHRASES = ["まだまだしゃべるよ！", "むむ…", "…あと1枚", "まいった！"] as const;
function birdPhrase(cleared: number): string {
  return BIRD_PHRASES[Math.min(cleared, BIRD_PHRASES.length - 1)] ?? "";
}

/* ---------------- Setup ---------------- */

/** 完成形を先に1枚見せるプレビュー。設定を変えるたびにその場で組み上がる。 */
function BoardPreview(props: {
  catalog: Catalog;
  era: string;
  types: string[];
  teams: string[];
  pointsMode: PointsMode;
  timerSeconds: TimerSeconds;
  turnRule: TurnRule;
}) {
  const { catalog, era, types, teams, pointsMode, timerSeconds, turnRule } =
    props;
  const cols = types.length;
  const teamNames = teams.map((t, i) => t.trim() || `チーム${i + 1}`);
  return (
    <section
      aria-label="できあがりのボード（プレビュー）"
      className="rounded-[var(--radius)] bg-[var(--surface)] p-4 ring-2 ring-[var(--border)]"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-black">できあがりのボード</h2>
        <p className="text-sm font-bold text-[var(--accent)]">
          {cols === 0 ? "タイプ未選択" : `${cols}列 × 5問 ＝ 全${cols * 5}問`}
        </p>
      </div>

      {/* 設定サマリー：年代・点数・タイマー・手番がそのまま反映される */}
      <ul className="mt-3 flex flex-wrap gap-1.5 text-xs font-black">
        <li className="rounded-full bg-[var(--surface2)] px-2.5 py-1 ring-2 ring-[var(--border)]">
          {eraLabel(catalog, era)}
        </li>
        <li className="rounded-full bg-[var(--surface2)] px-2.5 py-1 ring-2 ring-[var(--border)]">
          {pointsModeLabel(pointsMode)}（
          {POINT_MODES.find((m) => m.id === pointsMode)?.range}）
        </li>
        <li className="rounded-full bg-[var(--surface2)] px-2.5 py-1 ring-2 ring-[var(--border)]">
          {timerSeconds > 0 ? `考える時間 ${timerSeconds}秒` : "タイマーなし"}
        </li>
        <li className="rounded-full bg-[var(--surface2)] px-2.5 py-1 ring-2 ring-[var(--border)]">
          {turnRule === "scorer" ? "得点したチームが次を選ぶ" : "順番に選ぶ"}
        </li>
      </ul>

      {/* ミニスコアボード：チーム名・色・最初の手番 */}
      <div
        className="mt-3 grid gap-1.5"
        style={{
          gridTemplateColumns: `repeat(${teamNames.length}, minmax(0,1fr))`,
        }}
        aria-hidden
      >
        {teamNames.map((name, i) => (
          <div
            key={i}
            className="min-w-0 rounded-lg bg-[#101736] px-1.5 py-2 text-center"
            style={{
              boxShadow:
                i === 0
                  ? `0 0 0 2px ${TEAM_COLORS[i]}`
                  : "inset 0 0 0 2px var(--border)",
            }}
          >
            <p className="flex items-center justify-center gap-1 truncate text-xs font-bold">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: TEAM_COLORS[i] }}
              />
              <span className="truncate">{name}</span>
            </p>
            <p className="font-display mt-0.5 text-lg leading-none text-[var(--accent)]">
              0
            </p>
            <p className="mt-1 flex min-h-4 items-center justify-center">
              {i === 0 && (
                <span
                  className="inline-block rounded px-1.5 py-0.5 text-xs font-black"
                  style={{
                    backgroundColor: TEAM_COLORS[i],
                    color: TEAM_TEXT[i],
                  }}
                >
                  最初に選ぶ
                </span>
              )}
            </p>
          </div>
        ))}
      </div>

      {cols === 0 ? (
        <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
          「2. タイプを選ぶ」でタイプを選ぶと、ここにボードの形が組み上がります。
        </p>
      ) : (
        <>
          <div
            className="mt-3 grid gap-1"
            style={{
              gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))`,
            }}
            aria-hidden
          >
            {types.map((t) => (
              <div
                key={`pv-head-${t}`}
                className="flex min-h-9 min-w-0 items-center justify-center rounded bg-[var(--surface2)] px-0.5 py-1.5 text-center ring-2 ring-[var(--border)]"
              >
                <span className="text-xs font-black leading-tight [word-break:keep-all] sm:text-[13px]">
                  {typeShortLabel(catalog, t)}
                </span>
              </div>
            ))}
            {POINTS_LIST.map((basePts) =>
              types.map((t) => (
                <div
                  key={`pv-${t}-${basePts}`}
                  className="font-display flex min-h-8 min-w-0 items-center justify-center rounded text-[12px] text-[var(--on-accent)] transition-colors duration-200 sm:text-[13px]"
                  style={{ backgroundColor: TILE_BG[basePts] }}
                >
                  {displayPoints(basePts, pointsMode)}
                </div>
              )),
            )}
          </div>
        </>
      )}
    </section>
  );
}

function StepHead(props: { num: string; id: string; title: string }) {
  return (
    <div className="flex items-baseline gap-3">
      <span aria-hidden className="font-display text-3xl leading-none text-[var(--accent)]">
        {props.num}
      </span>
      <h2 id={props.id} className="text-lg font-black">
        {props.title}
      </h2>
    </div>
  );
}

function Setup(props: {
  catalog: Catalog;
  game: Game | null;
  onResume: () => void;
  era: string;
  setEra: (era: string) => void;
  types: string[];
  setTypes: Dispatch<SetStateAction<string[]>>;
  teams: string[];
  setTeams: Dispatch<SetStateAction<string[]>>;
  pointsMode: PointsMode;
  setPointsMode: (mode: PointsMode) => void;
  timerSeconds: TimerSeconds;
  setTimerSeconds: (seconds: TimerSeconds) => void;
  turnRule: TurnRule;
  onTurnRuleChange: (rule: TurnRule) => void;
  onStarted: () => void;
}) {
  const {
    catalog,
    game,
    era,
    setEra,
    types,
    setTypes,
    teams,
    setTeams,
    pointsMode,
    setPointsMode,
    timerSeconds,
    setTimerSeconds,
  } = props;
  const [error, setError] = useState<string | null>(null);
  const [confirmNew, setConfirmNew] = useState(false);
  // 設定はヒキの後ろ。最初の顔は盤面と鳥と題字だけ。
  const [showSettings, setShowSettings] = useState(false);
  const settingsRef = useRef<HTMLDivElement>(null);
  // 鳥をタップしたときの反応（吹き出しの記号と表情が切り替わる）
  const [birdTap, setBirdTap] = useState(0);
  const birdReactions = ["！", "？", "♪", "★"] as const;
  const birdMoods = ["cheer", "think", "happy", "cheer"] as const;

  const startGuardRef = useRef(false);
  const start = useMutation({
    mutationFn: () =>
      api.startGame({
        era,
        types: types as never,
        teams: teams.map((t, i) => t.trim() || `チーム${i + 1}`),
        pointsMode,
        timerSeconds,
      }),
    onSuccess: () => {
      startGuardRef.current = false;
      props.onStarted();
    },
    onError: (e) => {
      startGuardRef.current = false;
      const message = e instanceof Error ? e.message : "";
      setError(
        message.includes("問題がありません")
          ? message
          : "ゲームを開始できませんでした。もう一度お試しください。",
      );
    },
  });

  // 開始ボタンは無効化せず、押せない理由があるときは理由と直し方を出す。
  // 対戦中に対戦を上書きするときだけ、確認を挟む。
  const requestStart = (force = false) => {
    if (start.isPending) return;
    if (types.length < 2) {
      setError("タイプを2つ以上選んでください。設定で選べます。");
      setShowSettings(true);
      window.setTimeout(
        () =>
          settingsRef.current?.scrollIntoView({
            behavior: "smooth",
            block: "start",
          }),
        60,
      );
      return;
    }
    if (!force && game?.status === "active") {
      setError(null);
      setConfirmNew(true);
      return;
    }
    // 盤面と開始ボタンの二本指・二度押しでも開始は1回だけ
    if (startGuardRef.current) return;
    startGuardRef.current = true;
    setConfirmNew(false);
    setError(null);
    start.mutate();
  };

  const toggleType = (id: string) => {
    setTypes((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id],
    );
  };

  const countFor = (eraId: string, typeId: string) => {
    if (eraId === "mix") {
      return catalog.counts
        .filter((c) => c.type === typeId)
        .reduce((s, c) => s + c.count, 0);
    }
    return (
      catalog.counts.find((c) => c.era === eraId && c.type === typeId)?.count ?? 0
    );
  };

  const heroTypes = types.length >= 2 ? types : ["history", "sports", "entertainment", "food", "geography"];

  return (
    <div>
      {/* 対戦が残っているときは、戻り先を最初に案内する */}
      {game && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3 ring-2 ring-[var(--accent)]">
          <p className="min-w-0 flex-1 font-bold leading-relaxed">
            {game.status === "active"
              ? `対戦中です（残り${game.remaining}問）`
              : "前回の対戦結果があります"}
            <span className="block text-sm font-bold text-[var(--dim)]">
              {game.teams
                .map((name, i) => `${name} ${game.scores[i] ?? 0}点`)
                .join(" ／ ")}
            </span>
          </p>
          <button
            type="button"
            onClick={props.onResume}
            className="board-tile min-h-12 shrink-0 rounded-full bg-[var(--accent)] px-5 font-black text-[var(--on-accent)]"
          >
            {game.status === "active" ? "ボードに戻る" : "結果を見る"}
          </button>
        </div>
      )}

      {/* ---- タイトル画面：盤面と鳥と大きな題字が最初の顔 ---- */}
      <section
        aria-label="タイトル"
        className="flex flex-col gap-2.5 pt-3 pb-2"
      >
        <div className="text-center">
          <MarqueeLights />
          <h1 className="font-display hero-title hero-rise mt-3 text-[clamp(40px,11.5vw,84px)] leading-none text-[var(--accent)] [@media(max-height:640px)]:text-4xl">
            トリビアナイト
          </h1>
          <p className="hero-rise mt-3 text-lg font-black text-[var(--text)] sm:text-xl" style={{ animationDelay: "0.12s" }}>
            司会の鳥を黙らせるのは誰だ
          </p>
        </div>

        {/* 舞台：光る盤面＋めくれる問題カード＋司会の鳥。
            盤面は見た目だけにせず、タップでそのまま開始できるようにする。 */}
        <div className="hero-rise relative mx-auto w-full max-w-2xl" style={{ animationDelay: "0.22s" }}>
          <button
            type="button"
            disabled={start.isPending}
            aria-label={`盤面をタップしてすぐ始める（${eraLabel(catalog, era)}・全${types.length * 5}問・${teams.length}チーム）`}
            onPointerDown={(e) => {
              if (e.button === 0) requestStart();
            }}
            onClick={(e) => {
              if (e.detail === 0) requestStart();
            }}
            className="board-tile block w-full rounded-[var(--radius)] bg-[#0d1330] p-2.5 text-left disabled:opacity-60"
          >
            <span
              aria-hidden
              className="grid -rotate-1 gap-1.5"
              style={{ gridTemplateColumns: `repeat(${heroTypes.length}, minmax(0,1fr))` }}
            >
              {heroTypes.map((t) => (
                <span
                  key={`hero-head-${t}`}
                  className="flex min-h-9 items-center justify-center rounded-lg bg-[var(--surface2)] px-0.5 py-1.5 text-center"
                >
                  <span className="text-xs font-black leading-tight [word-break:keep-all] sm:text-sm">
                    {typeShortLabel(catalog, t)}
                  </span>
                </span>
              ))}
              {POINTS_LIST.map((basePts, row) =>
                heroTypes.map((t, col) => (
                  <span
                    key={`hero-${t}-${basePts}`}
                    className="hero-tile font-display relative flex min-h-9 items-center justify-center rounded-lg text-sm text-[var(--on-accent)] sm:min-h-12 sm:text-lg [@media(max-height:640px)]:min-h-8"
                    style={{
                      backgroundColor: TILE_BG[basePts],
                      animationDelay: `${(row + col) * 0.14}s`,
                    }}
                  >
                    {displayPoints(basePts, pointsMode)}
                    {basePts === 500 && col === Math.floor(heroTypes.length / 2) && (
                      <Feather className="absolute top-0.5 right-0.5 h-3.5 w-3.5 text-white" />
                    )}
                  </span>
                )),
              )}
            </span>
          </button>

          <p className="font-display pointer-events-none absolute -top-3 -left-1 z-10 -rotate-6 rounded-lg bg-[var(--coral)] px-3 py-1.5 text-base text-white sm:text-lg">
            全{catalog.total}問
          </p>

          {/* めくれる問題カード：？→500点。鳥がその瞬間に跳ねる */}
          <div aria-hidden className="flip-scene pointer-events-none absolute top-[16%] left-[6%] z-10 h-32 w-24 sm:h-40 sm:w-32">
            <div className="flip-card relative h-full w-full">
              <div className="flip-face absolute inset-0 flex flex-col items-center justify-center rounded-[var(--radius)] bg-[var(--paper)] text-[var(--paper-ink)] shadow-[6px_6px_0_rgba(0,0,0,0.45)]">
                <span className="text-xs font-black text-[#8a6d00]">スポーツ</span>
                <span className="font-display text-6xl leading-none sm:text-7xl">？</span>
              </div>
              <div className="flip-face flip-back absolute inset-0 flex flex-col items-center justify-center rounded-[var(--radius)] bg-[var(--coral)] text-white shadow-[6px_6px_0_rgba(0,0,0,0.45)]">
                <span className="font-display text-4xl leading-none sm:text-5xl">
                  {displayPoints(500, pointsMode)}
                </span>
                <span className="mt-1 text-sm font-black">点ゲット！</span>
              </div>
            </div>
          </div>

          {/* 司会の鳥。タップで反応する */}
          <button
            type="button"
            aria-label="鳥をタップして反応を見る"
            onPointerDown={(e) => {
              if (e.button === 0) setBirdTap((n) => n + 1);
            }}
            onClick={(e) => {
              if (e.detail === 0) setBirdTap((n) => n + 1);
            }}
            className="absolute -right-2 -bottom-6 z-20 w-24 sm:-right-6 sm:w-40"
          >
            {birdTap > 0 && (
              <span
                key={birdTap}
                aria-hidden
                className="bubble-pop font-display absolute -top-2 left-0 z-10 flex h-11 w-11 items-center justify-center rounded-full bg-[var(--paper)] text-2xl text-[var(--coral)]"
              >
                {birdReactions[(birdTap - 1) % birdReactions.length]}
              </span>
            )}
            <span key={`bird-${birdTap}`} className={birdTap > 0 ? "bird-tap block" : "bird-hop block"}>
              <BirdMascot
                mood={birdTap > 0 ? (birdMoods[(birdTap - 1) % birdMoods.length] ?? "happy") : "think"}
                className="w-full drop-shadow-[5px_6px_0_rgba(0,0,0,0.4)]"
              />
            </span>
          </button>
        </div>

        {/* 手順は3つだけ、絵で */}
        <ol className="mx-auto grid w-full max-w-2xl grid-cols-3 gap-2 pt-5 text-center [@media(max-height:640px)]:pt-3">
          {[
            { n: "1", label: "マスを選ぶ", bg: "var(--accent)", fg: "var(--on-accent)" },
            { n: "2", label: "答える", bg: "var(--teal)", fg: "#ffffff" },
            { n: "3", label: "鳥を黙らせる", bg: "var(--coral)", fg: "#ffffff" },
          ].map((step) => (
            <li key={step.n} className="rounded-[var(--radius)] bg-[var(--surface)] px-2 py-2.5">
              <span
                aria-hidden
                className="font-display mx-auto flex h-8 w-8 items-center justify-center rounded-full text-lg"
                style={{ backgroundColor: step.bg, color: step.fg }}
              >
                {step.n}
              </span>
              <span className="mt-1.5 block text-sm font-black leading-tight sm:text-base">
                {step.label}
              </span>
            </li>
          ))}
        </ol>
        <p className="flex items-center justify-center gap-1.5 text-center text-sm font-black text-[var(--dim)]">
          <Feather className="h-4 w-4 text-[var(--accent)]" />
          挑戦状は3枚だけ。正解で2倍、羽根が盤面に残る。
        </p>

      </section>

      {/* ---- 設定はヒキの後ろ（折りたたみ） ---- */}
      {showSettings && (
      <div ref={settingsRef} className="scroll-mt-4 pt-6">
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
        <div className="order-2 min-w-0 space-y-8 lg:order-1">
      <section aria-labelledby="era-head">
        <StepHead num="1" id="era-head" title="年代" />
        <div className="mt-3 flex flex-wrap gap-2">
          {[{ id: "mix", label: "ミックス" }, ...catalog.eras].map((e) => (
            <button
              key={e.id}
              type="button"
              aria-pressed={era === e.id}
              onClick={() => setEra(e.id)}
              className={`inline-flex min-h-11 items-center rounded-full px-4 text-base font-bold ${
                era === e.id
                  ? "bg-[var(--accent)] text-[var(--on-accent)]"
                  : "bg-[var(--surface)] text-[var(--text)] ring-2 ring-[var(--border)]"
              }`}
            >
              {e.label}
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby="type-head">
        <StepHead num="2" id="type-head" title="タイプ（2〜6個）" />
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {catalog.types.map((t) => {
            const selected = types.includes(t.id);
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={selected}
                onClick={() => toggleType(t.id)}
                className={`min-h-16 rounded-[var(--radius)] px-3 py-3 text-left ${
                  selected
                    ? "bg-[var(--surface2)] ring-2 ring-[var(--accent)]"
                    : "bg-[var(--surface)] ring-2 ring-[var(--border)]"
                }`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="font-bold">{t.label}</span>
                  {selected && (
                    <span
                      aria-hidden
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[var(--accent)] text-xs font-black text-[var(--on-accent)]"
                    >
                      ✓
                    </span>
                  )}
                </span>
                <span className="mt-0.5 block text-[13px] font-bold leading-snug text-[var(--dim)]">
                  {eraLabel(catalog, era)}に{countFor(era, t.id)}問
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="team-head">
        <StepHead num="3" id="team-head" title="チーム（2〜4）" />
        <div className="mt-3 space-y-2">
          {teams.map((name, i) => (
            <div key={i} className="flex items-center gap-2">
              <span
                aria-hidden
                className="h-4 w-4 shrink-0 rounded-full"
                style={{ backgroundColor: TEAM_COLORS[i] }}
              />
              <label className="sr-only" htmlFor={`team-${i}`}>
                チーム{i + 1}の名前
              </label>
              <input
                id={`team-${i}`}
                {...FIELDS.startGame.teams}
                value={name}
                onChange={(e) =>
                  setTeams((prev) =>
                    prev.map((t, j) => (j === i ? e.target.value : t)),
                  )
                }
                className="min-h-11 w-full rounded-lg bg-[var(--surface)] px-3 py-2.5 font-bold ring-2 ring-[var(--border)]"
              />
              {teams.length > 2 && (
                <button
                  type="button"
                  aria-label={`チーム${i + 1}を削除`}
                  onClick={() =>
                    setTeams((prev) => prev.filter((_, j) => j !== i))
                  }
                  className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg bg-[var(--surface)] text-[var(--dim)] ring-2 ring-[var(--border)]"
                >
                  ✕
                </button>
              )}
            </div>
          ))}
        </div>
        {teams.length < 4 && (
          <button
            type="button"
            onClick={() =>
              setTeams((prev) => [...prev, `チーム${prev.length + 1}`])
            }
            className="mt-3 inline-flex min-h-11 items-center rounded-full bg-[var(--surface)] px-4 text-sm font-bold ring-2 ring-[var(--border)]"
          >
            ＋ チームを追加
          </button>
        )}
      </section>

      <section aria-labelledby="points-head">
        <StepHead num="4" id="points-head" title="点数と時間" />
        <div
          className="mt-3 grid grid-cols-3 gap-2"
          role="group"
          aria-label="点数モード"
        >
          {POINT_MODES.map((mode) => (
            <button
              key={mode.id}
              type="button"
              aria-pressed={pointsMode === mode.id}
              onClick={() => setPointsMode(mode.id)}
              className={`min-h-16 rounded-[var(--radius)] px-2 py-3 text-center ${
                pointsMode === mode.id
                  ? "bg-[var(--surface2)] ring-2 ring-[var(--accent)]"
                  : "bg-[var(--surface)] ring-2 ring-[var(--border)]"
              }`}
            >
              <span className="block font-black">{mode.label}</span>
              <span className="font-display mt-0.5 block text-sm text-[var(--accent)]">
                {mode.range}
              </span>
              <span className="mt-0.5 block text-[13px] font-bold leading-snug text-[var(--dim)]">
                {mode.note}
              </span>
            </button>
          ))}
        </div>
        <div
          className="mt-3 flex flex-wrap items-center gap-2"
          role="group"
          aria-label="考える時間タイマー"
        >
          <span className="text-sm font-black">考える時間</span>
          {TIMER_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={timerSeconds === opt.id}
              onClick={() => setTimerSeconds(opt.id)}
              className={`inline-flex min-h-11 items-center rounded-full px-4 font-bold ${
                timerSeconds === opt.id
                  ? "bg-[var(--accent)] text-[var(--on-accent)]"
                  : "bg-[var(--surface)] ring-2 ring-[var(--border)]"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby="turn-head">
        <StepHead num="5" id="turn-head" title="手番" />
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {(
            [
              {
                id: "scorer" as TurnRule,
                label: "得点したチームが次を選ぶ",
                note: "正解が続くと、そのチームが選び続けます",
              },
              {
                id: "rotate" as TurnRule,
                label: "順番に選ぶ",
                note: "結果にかかわらず、1問ごとに次のチームへ",
              },
            ]
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={props.turnRule === opt.id}
              onClick={() => props.onTurnRuleChange(opt.id)}
              className={`min-h-16 rounded-[var(--radius)] px-3 py-3 text-left ${
                props.turnRule === opt.id
                  ? "bg-[var(--surface2)] ring-2 ring-[var(--accent)]"
                  : "bg-[var(--surface)] ring-2 ring-[var(--border)]"
              }`}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="font-bold">{opt.label}</span>
                {props.turnRule === opt.id && (
                  <span
                    aria-hidden
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[var(--accent)] text-xs font-black text-[var(--on-accent)]"
                  >
                    ✓
                  </span>
                )}
              </span>
              <span className="mt-0.5 block text-[13px] font-bold leading-snug text-[var(--dim)]">
                {opt.note}
              </span>
            </button>
          ))}
        </div>
      </section>

        </div>

        <div className="order-1 lg:order-2 lg:sticky lg:top-4">
          <BoardPreview
            catalog={catalog}
            era={era}
            types={types}
            teams={teams}
            pointsMode={pointsMode}
            timerSeconds={timerSeconds}
            turnRule={props.turnRule}
          />
        </div>
      </div>

      {types.length < 2 && (
        <p className="mt-2 text-center text-sm text-[var(--dim)]">
          タイプを2つ以上選んでください
        </p>
      )}
      </div>
      )}

      {/* 開始ボタンは画面下に固定し、設定をスクロール中でも常時押せる */}
      <div className="sticky bottom-24 z-30 mx-auto mt-3 w-full max-w-2xl rounded-3xl bg-[#0b1026]/92 p-2 backdrop-blur [@media(max-height:640px)]:bottom-[72px]">
        {error && (
          <div role="alert" className="mb-2 flex flex-wrap items-center justify-center gap-2 px-2 text-center text-sm font-bold leading-relaxed text-[var(--coral)]">
            <p>{error}</p>
            {types.length >= 2 && (
              <button
                type="button"
                disabled={start.isPending}
                onClick={() => requestStart(true)}
                className="inline-flex min-h-11 items-center rounded-full bg-[var(--coral)] px-4 font-black text-white disabled:opacity-50"
              >
                再試行
              </button>
            )}
          </div>
        )}
        {confirmNew && game?.status === "active" && (
          <div className="mb-2 rounded-2xl bg-[var(--surface)] px-4 py-3 ring-2 ring-[var(--coral)]">
            <p className="text-center font-bold leading-relaxed">
              いまの対戦（残り{game.remaining}問）を終わらせて、新しく始めますか？
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={start.isPending}
                onPointerDown={(e) => {
                  if (e.button === 0) requestStart(true);
                }}
                onClick={(e) => {
                  if (e.detail === 0) requestStart(true);
                }}
                className="min-h-12 rounded-full bg-[var(--coral)] px-4 font-black text-white disabled:opacity-50"
              >
                新しく始める
              </button>
              <button
                type="button"
                onPointerDown={(e) => {
                  if (e.button === 0) setConfirmNew(false);
                }}
                onClick={(e) => {
                  if (e.detail === 0) setConfirmNew(false);
                }}
                className="min-h-12 rounded-full px-4 font-bold ring-2 ring-[var(--border)]"
              >
                やめる
              </button>
            </div>
          </div>
        )}
        <button
          type="button"
          disabled={start.isPending}
          onPointerDown={(e) => {
            if (e.button === 0) requestStart();
          }}
          onClick={(e) => {
            if (e.detail === 0) requestStart();
          }}
          className="board-tile min-h-16 w-full rounded-full bg-[var(--accent)] px-6 py-3 text-[var(--on-accent)] disabled:opacity-60 [@media(max-height:640px)]:min-h-14"
        >
          <span className="font-display block text-2xl leading-tight">
            {start.isPending ? "準備中…" : "すぐ始める"}
          </span>
          <span className="block text-sm font-black">
            {eraLabel(catalog, era)}・全{types.length * 5}問・{teams.length}チーム
          </span>
        </button>
        <button
          type="button"
          aria-expanded={showSettings}
          onClick={() => {
            setShowSettings((v) => !v);
            if (!showSettings) {
              window.setTimeout(
                () => settingsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
                60,
              );
            }
          }}
          className="mt-2 min-h-12 w-full rounded-full bg-[var(--surface)] px-6 py-3 text-base font-black text-[var(--text)]"
        >
          {showSettings ? "設定を閉じる" : "設定を変える（年代・タイプ・チーム）"}
        </button>
      </div>
    </div>
  );
}

/* ---------------- Board ---------------- */

/** スコアのカウントアップ。reduced-motion では即座に最終値を出す。 */
function AnimatedScore(props: { value: number }) {
  const [display, setDisplay] = useState(props.value);
  const prevRef = useRef(props.value);
  useEffect(() => {
    const from = prevRef.current;
    const to = props.value;
    prevRef.current = to;
    if (from === to) {
      setDisplay(to);
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setDisplay(to);
      return;
    }
    const duration = 650;
    let raf = 0;
    let start: number | null = null;
    const tick = (now: number) => {
      if (start === null) start = now;
      const t = Math.max(0, Math.min(1, (now - start) / duration));
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(Math.round(from + (to - from) * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [props.value]);
  return <>{display}</>;
}

/** 優勝演出のマーキーライト列 */
function MarqueeLights() {
  const colors = ["#f5b301", "#e4572e", "#1b9aaa", "#fff8e7"];
  return (
    <div aria-hidden className="pointer-events-none flex items-center justify-center gap-2.5">
      {Array.from({ length: 15 }, (_, i) => (
        <span
          key={i}
          className={`h-2.5 w-2.5 rounded-full marquee-light ${
            i % 2 === 1 ? "marquee-light-alt" : ""
          }`}
          style={{ backgroundColor: colors[i % colors.length] }}
        />
      ))}
    </div>
  );
}

function Board(props: {
  game: Game;
  catalog: Catalog | undefined;
  opened: OpenedCell | null;
  setOpened: (o: OpenedCell | null) => void;
  nextPicker: number;
  stampCellId: string | null;
  announcement: string;
  ending: boolean;
  onEnd: () => void;
  onRematched: () => void;
}) {
  const { game, catalog } = props;
  const queryClient = useQueryClient();
  const [openError, setOpenError] = useState<string | null>(null);
  const [tileNotice, setTileNotice] = useState<string | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [rematchError, setRematchError] = useState<string | null>(null);
  const [lastOpenCell, setLastOpenCell] = useState<string | null>(null);
  const openGuardRef = useRef(false);
  const rematchGuardRef = useRef(false);

  const openCell = useMutation({
    mutationFn: (cellId: string) =>
      api.openCell({ sessionId: game.id, cellId }),
    onSuccess: (res) => {
      openGuardRef.current = false;
      setOpenError(null);
      setTileNotice(null);
      props.setOpened({
        cellId: res.cellId,
        question: res.question,
        challenge: res.challenge,
        awardPoints: res.awardPoints,
      });
    },
    onError: (e) => {
      openGuardRef.current = false;
      const message = e instanceof Error ? e.message : "";
      setOpenError(
        message.includes("使用済み")
          ? message
          : "そのマスを開けませんでした。もう一度お試しください。",
      );
      // 表示が古い可能性があるので、盤面を取り直す
      queryClient.invalidateQueries({ queryKey: ["active-game"] });
    },
  });

  // 二本指で別のマスを同時に押しても、開くのは最初の一枚だけ
  const requestOpen = (cellId: string) => {
    if (openGuardRef.current) return;
    openGuardRef.current = true;
    setLastOpenCell(cellId);
    openCell.mutate(cellId);
  };

  // 同じ設定でもう一回：年代・タイプ・チーム名を保持して即再スタート
  const rematch = useMutation({
    mutationFn: async () => {
      await api.endGame({ sessionId: game.id });
      return api.startGame({
        era: game.era,
        types: game.types as never,
        teams: game.teams,
        pointsMode: game.pointsMode as PointsMode,
        timerSeconds: game.timerSeconds as TimerSeconds,
      });
    },
    onSuccess: () => {
      rematchGuardRef.current = false;
      setRematchError(null);
      props.onRematched();
    },
    onError: (e) => {
      rematchGuardRef.current = false;
      const message = e instanceof Error ? e.message : "";
      setRematchError(
        message.includes("問題がありません")
          ? message
          : "再戦を開始できませんでした。もう一度お試しください。",
      );
      queryClient.invalidateQueries({ queryKey: ["active-game"] });
    },
  });

  const requestRematch = () => {
    if (rematchGuardRef.current) return;
    rematchGuardRef.current = true;
    rematch.mutate();
  };

  const sortedTypes = game.types;
  const leader = useMemo(() => {
    let best = -1;
    let bestScore = -Infinity;
    game.scores.forEach((s, i) => {
      if (s > bestScore) {
        bestScore = s;
        best = i;
      }
    });
    return best;
  }, [game.scores]);

  const finished = game.remaining === 0;
  const totalCells = game.cells.length;
  const doneCells = totalCells - game.remaining;
  const showLeader =
    !finished && leader >= 0 && (game.scores[leader] ?? 0) > 0;
  const picker = Math.min(props.nextPicker, game.teams.length - 1);

  const ranking = useMemo(() => {
    const rows = game.teams
      .map((name, i) => ({ name, i, score: game.scores[i] ?? 0 }))
      .sort((a, b) => b.score - a.score);
    let rank = 0;
    let prevScore: number | null = null;
    return rows.map((row, idx) => {
      if (prevScore === null || row.score !== prevScore) {
        rank = idx + 1;
        prevScore = row.score;
      }
      return { ...row, rank };
    });
  }, [game.teams, game.scores]);

  // もう一回の理由は数字1つ：1位と2位の点差
  const margin = (ranking[0]?.score ?? 0) - (ranking[1]?.score ?? 0);
  const tied = margin === 0;
  const championNames = ranking.filter((r) => r.rank === 1).map((r) => r.name);

  // 挑戦状：3枚だけ。クリアしたチームに羽根が残り、鳥が段階的に黙る。
  const challengeCells = game.cells.filter((c) => c.challenge);
  const feathers = game.teams.map(
    (_, i) =>
      challengeCells.filter((c) => c.status === "done" && c.winner === i)
        .length,
  );
  const feathersCleared = feathers.reduce((s, n) => s + n, 0);
  const birdSilenced =
    challengeCells.length > 0 && feathersCleared >= challengeCells.length;
  const silencerNames = game.teams.filter(
    (_, i) => feathers[i] === Math.max(...feathers) && (feathers[i] ?? 0) > 0,
  );
  // 起伏3波：進行で波が変わる（挑戦状も低→中→最高点の順に眠っている）
  const wave =
    totalCells === 0 || doneCells / totalCells < 1 / 3
      ? 1
      : doneCells / totalCells < 2 / 3
        ? 2
        : 3;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Scoreboard：固定ステージの上段。手番を常時表示する */}
      <section
        aria-label="スコアボード"
        className="shrink-0 rounded-[var(--radius)] bg-[#0d1330]/95 p-2 ring-2 ring-[var(--border)]"
      >
        <div
          className="grid gap-2"
          style={{
            gridTemplateColumns: `repeat(${game.teams.length}, minmax(0,1fr))`,
          }}
        >
          {game.teams.map((name, i) => {
            const isLeader = finished ? leader === i : showLeader && leader === i;
            const isPicker = !finished && picker === i;
            return (
              <div
                key={i}
                className="rounded-[var(--radius)] bg-[var(--surface)] px-2 py-2 text-center"
                style={{
                  boxShadow: isPicker
                    ? `0 0 0 2px ${TEAM_COLORS[i]}`
                    : finished && leader === i
                      ? "0 0 0 2px var(--accent)"
                      : "inset 0 0 0 2px var(--border)",
                }}
              >
                <p className="flex items-center justify-center gap-1.5 truncate text-sm font-bold">
                  <span
                    aria-hidden
                    className="h-3 w-3 shrink-0 rounded-full"
                    style={{ backgroundColor: TEAM_COLORS[i] }}
                  />
                  {name}
                </p>
                <p className="font-display mt-0.5 text-2xl leading-none text-[var(--accent)] sm:text-3xl [@media(max-height:640px)]:text-xl">
                  <AnimatedScore value={game.scores[i] ?? 0} />
                </p>
                <p className="mt-1 flex min-h-5 items-center justify-center gap-1">
                  {isPicker && (
                    <span
                      className="inline-block rounded px-1.5 py-0.5 text-xs font-black"
                      style={{
                        backgroundColor: TEAM_COLORS[i],
                        color: TEAM_TEXT[i],
                      }}
                    >
                      選ぶ番
                    </span>
                  )}
                  {isLeader && (
                    <span className="inline-block rounded bg-[var(--accent)] px-1.5 py-0.5 text-xs font-black text-[var(--on-accent)]">
                      {finished ? "優勝" : "リード中"}
                    </span>
                  )}
                  {(feathers[i] ?? 0) > 0 && (
                    <span
                      className="inline-flex items-center gap-0.5 text-xs font-black text-[var(--accent)]"
                      aria-label={`羽根${feathers[i]}枚`}
                    >
                      {Array.from({ length: feathers[i] ?? 0 }, (_, k) => (
                        <Feather key={k} className="h-3.5 w-3.5" />
                      ))}
                    </span>
                  )}
                </p>
              </div>
            );
          })}
        </div>
        {!finished && (
          <p className="mt-2 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-base font-black sm:text-lg [@media(max-height:640px)]:mt-1 [@media(max-height:640px)]:text-sm">
            <span
              aria-hidden
              className="h-3.5 w-3.5 shrink-0 rounded-full"
              style={{ backgroundColor: TEAM_COLORS[picker] }}
            />
            次は{game.teams[picker] ?? ""}が選びます
            <span className="text-sm font-bold text-[var(--dim)]">
              （残り{game.remaining}問）
            </span>
          </p>
        )}
        {challengeCells.length > 0 && (
          <div className="mt-1.5 flex items-center justify-center gap-2">
            <span aria-hidden className="w-9 shrink-0 [@media(max-height:640px)]:w-7">
              <BirdMascot
                mood={birdSilenced ? "happy" : feathersCleared > 0 ? "think" : "cheer"}
                className="w-full"
              />
            </span>
            <span className="relative rounded-full bg-[var(--paper)] px-3 py-1 text-sm font-black text-[var(--paper-ink)]">
              {!birdSilenced &&
              challengeCells.every((c) => c.status === "done")
                ? "まだしゃべってるよ！"
                : birdPhrase(feathersCleared)}
            </span>
            <span
              className="flex items-center gap-1"
              role="img"
              aria-label={`挑戦状クリア ${feathersCleared}／${challengeCells.length}枚`}
            >
              {challengeCells.map((c, k) => (
                <Feather
                  key={c.cellId}
                  dimmed={k >= feathersCleared}
                  className="h-5 w-5 text-[var(--accent)]"
                />
              ))}
            </span>
            {!finished && (
              <span className="rounded bg-[var(--surface2)] px-1.5 py-0.5 text-xs font-black text-[var(--dim)]">
                第{wave}波
              </span>
            )}
          </div>
        )}
        <div
          role="progressbar"
          aria-label="ゲームの進行"
          aria-valuemin={0}
          aria-valuemax={totalCells}
          aria-valuenow={doneCells}
          aria-valuetext={`全${totalCells}問中${doneCells}問終了`}
          className="mx-auto mt-2 h-2 max-w-md overflow-hidden rounded-full bg-[var(--surface2)]"
        >
          <div
            className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-500"
            style={{
              width: totalCells > 0 ? `${(doneCells / totalCells) * 100}%` : "0%",
            }}
          />
        </div>
        {!finished && props.announcement && (
          <p className="mx-auto mt-2 w-fit max-w-full rounded-full bg-[var(--surface2)] px-3 py-1 text-center text-sm font-black text-[var(--accent)] ring-2 ring-[var(--border)]">
            {props.announcement}
          </p>
        )}
      </section>

      {finished ? (
        <div className="mt-3 flex-1 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-4 text-center ring-2 ring-[var(--accent)] sm:px-8 sm:py-6 [@media(max-height:640px)]:py-3">
          <MarqueeLights />
          <div className="relative mx-auto mt-0 w-24 sm:w-40 [@media(max-height:640px)]:w-20">
            <span className="bird-hop block">
              <BirdMascot mood={birdSilenced ? "happy" : "cheer"} className="w-full" />
            </span>
            <span
              aria-hidden
              className="bubble-pop font-display absolute -top-1 -left-4 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--paper)] text-2xl text-[var(--coral)]"
            >
              {birdSilenced ? "…" : "♪"}
            </span>
          </div>
          <p className="text-base font-black text-[var(--dim)]">
            {tied ? "まさかの同点！" : "優勝は…"}
          </p>
          <p className="font-display hero-title mt-1 text-4xl leading-tight text-[var(--accent)] sm:text-5xl [@media(max-height:640px)]:text-3xl">
            {championNames.join(" と ")}
          </p>
          <p className="font-display mt-1 text-2xl">{game.scores[leader] ?? 0} 点</p>
          {challengeCells.length > 0 && (
            <p className="mt-3 flex flex-wrap items-center justify-center gap-1.5 text-base font-black">
              <Feather className="h-5 w-5 text-[var(--accent)]" />
              {birdSilenced
                ? `鳥を黙らせたのは ${silencerNames.join(" と ")}`
                : feathersCleared > 0
                  ? `鳥はまだしゃべってる（羽根 ${feathersCleared}／${challengeCells.length}枚）`
                  : "鳥はしゃべりっぱなしだった"}
            </p>
          )}

          {/* 点差がドンと出る。これが「もう一回」の理由 */}
          <div className="mx-auto mt-3 w-fit -rotate-2 rounded-[var(--radius)] bg-[var(--coral)] px-6 py-2.5 text-white [@media(max-height:640px)]:mt-2 [@media(max-height:640px)]:py-2">
            <p className="text-sm font-black">
              {tied ? "決着は次回へ" : `${ranking[1]?.name ?? ""}とは`}
            </p>
            <p className="margin-pop font-display text-4xl leading-none sm:text-6xl [@media(max-height:640px)]:text-4xl">
              {margin}
              <span className="ml-1 text-xl">点差</span>
            </p>
            {!tied && (
              <p className="mt-1 text-sm font-black">
                {margin <= Math.max(...game.cells.map((c) => c.points))
                  ? "あと1問で逆転だった"
                  : "次は取り返せる"}
              </p>
            )}
          </div>

          <h2 className="mt-4 text-left text-base font-black [@media(max-height:640px)]:mt-3">最終順位</h2>
          <ol className="mt-2 space-y-1.5 text-left">
            {ranking.map((row) => (
              <li
                key={row.i}
                className={`flex items-center gap-3 rounded-lg px-3 py-2.5 ${
                  row.rank === 1
                    ? "bg-[var(--surface2)] ring-2 ring-[var(--accent)]"
                    : "bg-[#101736]"
                }`}
              >
                <span className="font-display w-10 shrink-0 text-lg text-[var(--accent)]">
                  {row.rank}位
                </span>
                <span
                  aria-hidden
                  className="h-3.5 w-3.5 shrink-0 rounded-full"
                  style={{ backgroundColor: TEAM_COLORS[row.i] }}
                />
                <span className="min-w-0 flex-1 truncate font-bold">
                  {row.name}
                </span>
                {(feathers[row.i] ?? 0) > 0 && (
                  <span
                    className="flex shrink-0 items-center gap-0.5 text-[var(--accent)]"
                    aria-label={`羽根${feathers[row.i]}枚`}
                  >
                    {Array.from({ length: feathers[row.i] ?? 0 }, (_, k) => (
                      <Feather key={k} className="h-4 w-4" />
                    ))}
                  </span>
                )}
                <span className="font-display text-xl">{row.score}</span>
                <span className="text-sm font-bold text-[var(--dim)]">点</span>
              </li>
            ))}
          </ol>

          {rematchError && (
            <div role="alert" className="mt-4 flex flex-wrap items-center justify-center gap-2 text-sm font-bold text-[var(--coral)]">
              <p>{rematchError}</p>
              <button
                type="button"
                disabled={rematch.isPending}
                onClick={requestRematch}
                className="inline-flex min-h-11 items-center rounded-full bg-[var(--coral)] px-4 font-black text-white disabled:opacity-50"
              >
                再試行
              </button>
            </div>
          )}
          {/* 次の行動は画面下に固定し、順位をスクロール中でも押せる */}
          <div className="sticky bottom-24 z-20 mt-6 grid grid-cols-1 gap-2 rounded-3xl bg-[var(--surface)]/95 p-2 backdrop-blur sm:grid-cols-2 [@media(max-height:640px)]:bottom-[72px] [@media(max-height:640px)]:mt-4">
            <button
              type="button"
              disabled={rematch.isPending || props.ending}
              onPointerDown={(e) => {
                if (e.button === 0) requestRematch();
              }}
              onClick={(e) => {
                if (e.detail === 0) requestRematch();
              }}
              className="board-tile min-h-16 rounded-full bg-[var(--accent)] px-6 py-3 text-[var(--on-accent)] disabled:opacity-50 [@media(max-height:640px)]:min-h-14"
            >
              <span className="font-display block text-2xl leading-tight">
                {rematch.isPending ? "準備中…" : "もう一回"}
              </span>
              <span className="block text-sm font-black">同じ設定・新しい問題で</span>
            </button>
            <button
              type="button"
              disabled={rematch.isPending || props.ending}
              onPointerDown={(e) => {
                if (e.button === 0) props.onEnd();
              }}
              onClick={(e) => {
                if (e.detail === 0) props.onEnd();
              }}
              className="min-h-16 rounded-full bg-[var(--surface2)] px-6 py-3.5 text-lg font-black disabled:opacity-50 [@media(max-height:640px)]:min-h-14"
            >
              {props.ending ? "戻っています…" : "設定を変える"}
            </button>
          </div>
          <div className="mt-5">
            <MarqueeLights />
          </div>
        </div>
      ) : (
        <>
          {openError && (
            <div
              role="alert"
              className="mt-3 flex flex-wrap items-center justify-center gap-2 text-center text-sm font-bold text-[var(--coral)]"
            >
              <p>{openError}</p>
              {lastOpenCell && (
                <button
                  type="button"
                  disabled={openCell.isPending}
                  onClick={() => requestOpen(lastOpenCell)}
                  className="inline-flex min-h-11 items-center rounded-full bg-[var(--coral)] px-4 font-black text-white disabled:opacity-50"
                >
                  再試行
                </button>
              )}
            </div>
          )}
          {tileNotice && !openError && (
            <p
              role="status"
              className="mt-3 text-center text-sm font-bold text-[var(--accent)]"
            >
              {tileNotice}
            </p>
          )}
          {openCell.isPending && (
            <p role="status" className="mt-3 text-center text-sm font-bold text-[var(--dim)]">
              問題を開いています…
            </p>
          )}
          <section aria-label="クイズボード" className="mt-3 flex min-h-[400px] flex-1 [@media(max-height:640px)]:min-h-[300px]">
            <div
              className="grid w-full flex-1 gap-1.5"
              style={{
                gridTemplateColumns: `repeat(${sortedTypes.length}, minmax(0,1fr))`,
                gridTemplateRows: "auto repeat(5, minmax(var(--tile-min,52px),1fr))",
              }}
            >
              {sortedTypes.map((t) => (
                <div
                  key={`head-${t}`}
                  className="flex min-h-11 items-center justify-center rounded-lg bg-[var(--surface2)] px-1 py-2 text-center ring-2 ring-[var(--border)]"
                >
                  <span className="text-[12px] font-black leading-tight [word-break:keep-all] sm:text-base">
                    {typeShortLabel(catalog, t)}
                    <span className="sr-only">（{typeLabel(catalog, t)}）</span>
                  </span>
                </div>
              ))}
              {POINTS_LIST.map((basePts) =>
                sortedTypes.map((t) => {
                  const cell = game.cells.find(
                    (c) => c.cellId === `${t}-${basePts}`,
                  );
                  if (!cell) {
                    return (
                      <button
                        key={`${t}-${basePts}`}
                        type="button"
                        aria-label={`${typeLabel(catalog, t)} ${basePts}点（問題がありません）`}
                        onPointerDown={(e) => {
                          if (e.button === 0)
                            setTileNotice(
                              "このマスには問題がありません。問題バンクで追加できます。",
                            );
                        }}
                        onClick={(e) => {
                          if (e.detail === 0)
                            setTileNotice(
                              "このマスには問題がありません。問題バンクで追加できます。",
                            );
                        }}
                        className="flex min-h-0 items-center justify-center rounded-lg bg-[#101736] text-center text-[var(--dim)]"
                      >
                        —
                      </button>
                    );
                  }
                  const pts = cell.points;
                  const done = cell.status === "done";
                  const winnerName =
                    cell.winner !== null ? (game.teams[cell.winner] ?? "") : null;
                  return (
                    <button
                      key={cell.cellId}
                      type="button"
                      disabled={!done && openCell.isPending}
                      aria-label={`${typeLabel(catalog, t)} ${pts}点${
                        cell.challenge ? "（挑戦状、正解で2倍）" : ""
                      }${
                        done
                          ? winnerName
                            ? `（使用済み、${winnerName}が正解）`
                            : "（使用済み、だれも正解なし）"
                          : ""
                      }`}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        if (done) {
                          setTileNotice(
                            winnerName
                              ? `そのマスは使用済みです（${winnerName}が${cell.challenge ? pts * 2 : pts}点を獲得${cell.challenge ? "・挑戦状クリア" : ""}）。`
                              : "そのマスは使用済みです（だれも正解なし）。",
                          );
                        } else {
                          requestOpen(cell.cellId);
                        }
                      }}
                      onClick={(e) => {
                        if (e.detail !== 0) return;
                        if (done) {
                          setTileNotice(
                            winnerName
                              ? `そのマスは使用済みです（${winnerName}が${cell.challenge ? pts * 2 : pts}点を獲得${cell.challenge ? "・挑戦状クリア" : ""}）。`
                              : "そのマスは使用済みです（だれも正解なし）。",
                          );
                        } else {
                          requestOpen(cell.cellId);
                        }
                      }}
                      className={`board-tile relative flex min-h-0 min-w-0 items-center justify-center rounded-lg px-1 py-1 text-center ${
                        cell.challenge && !done ? "challenge-tile" : ""
                      }`}
                      style={{
                        backgroundColor: done
                          ? cell.winner !== null
                            ? TEAM_COLORS[cell.winner]
                            : "#232c52"
                          : TILE_BG[basePts],
                        color: done
                          ? cell.winner !== null
                            ? TEAM_TEXT[cell.winner]
                            : "#aeb8c8"
                          : "var(--on-accent)",
                      }}
                    >
                      {done ? (
                        <span
                          className={`flex flex-col items-center gap-0.5 ${
                            props.stampCellId === cell.cellId
                              ? "tile-stamp"
                              : ""
                          }`}
                        >
                          <span className="flex max-w-full items-center gap-0.5 truncate text-[13px] font-black leading-tight sm:text-base">
                            {cell.challenge && winnerName && (
                              <Feather className="h-3.5 w-3.5 shrink-0" />
                            )}
                            <span className="truncate">{winnerName ?? "—"}</span>
                          </span>
                          <span className="text-xs font-black leading-none sm:text-xs">
                            {winnerName
                              ? `✓ ${cell.challenge ? pts * 2 : pts}`
                              : cell.challenge
                                ? "鳥の勝ち"
                                : "正解なし"}
                          </span>
                        </span>
                      ) : (
                        <span className="font-display text-[clamp(15px,4.5vw,30px)] leading-none">
                          {pts}
                          {cell.challenge && (
                            <span className="absolute top-0.5 right-0.5 flex items-center gap-0.5 rounded bg-[#1c1c2e] px-1 py-0.5 text-[10px] font-black text-[var(--accent)]">
                              <Feather className="h-3 w-3" />
                              2倍
                            </span>
                          )}
                        </span>
                      )}
                    </button>
                  );
                }),
              )}
            </div>
          </section>
        </>
      )}

      {!finished && (
        <div className="mt-3 shrink-0 text-center">
          {confirmEnd ? (
            <div className="mx-auto max-w-md rounded-2xl bg-[var(--surface)] px-4 py-3 ring-2 ring-[var(--coral)]">
              <p className="font-bold leading-relaxed">
                対戦を終わらせて設定に戻りますか？得点は消えます。
              </p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={props.ending}
                  onPointerDown={(e) => {
                    if (e.button === 0) props.onEnd();
                  }}
                  onClick={(e) => {
                    if (e.detail === 0) props.onEnd();
                  }}
                  className="min-h-12 rounded-full bg-[var(--coral)] px-4 font-black text-white disabled:opacity-50"
                >
                  {props.ending ? "戻っています…" : "終わらせる"}
                </button>
                <button
                  type="button"
                  disabled={props.ending}
                  onPointerDown={(e) => {
                    if (e.button === 0) setConfirmEnd(false);
                  }}
                  onClick={(e) => {
                    if (e.detail === 0) setConfirmEnd(false);
                  }}
                  className="min-h-12 rounded-full px-4 font-bold ring-2 ring-[var(--border)] disabled:opacity-50"
                >
                  対戦を続ける
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onPointerDown={(e) => {
                if (e.button === 0) setConfirmEnd(true);
              }}
              onClick={(e) => {
                if (e.detail === 0) setConfirmEnd(true);
              }}
              className="inline-flex min-h-11 items-center rounded-full px-5 text-sm font-bold text-[var(--dim)] ring-2 ring-[var(--border)]"
            >
              ゲームをやめて設定に戻る
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------- Question modal ---------------- */

/** 答え表示に必要な長押し時間。うっかりタップでは開かないが、毎回重くならない長さ。 */
const HOLD_TO_REVEAL_MS = 700;

function QuestionModal(props: {
  game: Game;
  opened: OpenedCell;
  catalog: Catalog | undefined;
  turnRule: TurnRule;
  nextPicker: number;
  savedTimer: {
    key: string;
    secondsLeft: number;
    used: boolean;
    running: boolean;
  } | null;
  onSaveTimer: (snapshot: {
    key: string;
    secondsLeft: number;
    used: boolean;
    running: boolean;
  }) => void;
  onClose: () => void;
  onResolved: (info: {
    cellId: string;
    winner: number;
    points: number;
    challenge?: boolean;
  }) => number;
}) {
  const { game, opened, catalog } = props;
  const queryClient = useQueryClient();
  const [revealed, setRevealed] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    winner: number;
    next: number;
  } | null>(null);
  const q = opened.question;

  // 考える時間タイマー：設定で選んだ秒数で自動開始（0秒＝タイマーなし）。
  // 閉じて開き直しても残り時間は戻らない。タブが隠れている間は進まない。
  const timerDuration = game.timerSeconds;
  const timerKey = `${game.id}:${opened.cellId}`;
  const saved =
    props.savedTimer?.key === timerKey ? props.savedTimer : null;
  const [secondsLeft, setSecondsLeft] = useState(
    saved?.secondsLeft ?? timerDuration,
  );
  const [timerUsed, setTimerUsed] = useState(saved?.used ?? timerDuration > 0);
  const [timerRunning, setTimerRunning] = useState(
    saved
      ? saved.running && saved.used && saved.secondsLeft > 0
      : timerDuration > 0,
  );
  const secondsLeftRef = useRef(secondsLeft);
  secondsLeftRef.current = secondsLeft;
  const timerUsedRef = useRef(timerUsed);
  timerUsedRef.current = timerUsed;
  const timerRunningRef = useRef(timerRunning);
  timerRunningRef.current = timerRunning;
  const resumeOnVisibleRef = useRef(false);
  const saveTimer = (running: boolean) => {
    props.onSaveTimer({
      key: timerKey,
      secondsLeft: secondsLeftRef.current,
      used: timerUsedRef.current,
      running,
    });
  };
  const closeWithSave = () => {
    saveTimer(timerRunningRef.current);
    props.onClose();
  };
  useEffect(() => {
    if (!timerRunning) return;
    // 締切時刻から残りを出すので、描画が詰まっても時間がずれない
    const endAt = Date.now() + secondsLeftRef.current * 1000;
    const id = window.setInterval(() => {
      const next = Math.max(0, (endAt - Date.now()) / 1000);
      setSecondsLeft(next);
      if (next <= 0) setTimerRunning(false);
    }, 100);
    return () => window.clearInterval(id);
  }, [timerRunning]);
  const timerDone = timerUsed && secondsLeft <= 0;
  const ringR = 26;
  const ringC = 2 * Math.PI * ringR;

  // 答え隠しの誤操作防止：ボタンを約0.7秒長押しした時だけ答えを表示する。
  // 途中で指／キーを離すと進み具合はリセットされ、答えは出ない。
  // 短いタップで終わったときは、理由をその場に出す（無反応にしない）。
  const [holdProgress, setHoldProgress] = useState(0);
  const [holdHint, setHoldHint] = useState(false);
  const [shaking, setShaking] = useState(false);
  const holdRafRef = useRef(0);
  const holdingRef = useRef(false);
  const holdPointerRef = useRef<number | null>(null);
  const holdKeyRef = useRef(false);
  const cancelHold = () => {
    cancelAnimationFrame(holdRafRef.current);
    holdingRef.current = false;
    holdPointerRef.current = null;
    holdKeyRef.current = false;
    setHoldProgress(0);
  };
  const releaseHold = (pointerId?: number) => {
    // 2本目の指を離しても、1本目の長押しは途切れない
    if (pointerId !== undefined && holdPointerRef.current !== pointerId) return;
    if (holdingRef.current && !revealed) {
      setHoldHint(true);
      setShaking(true);
    }
    cancelHold();
  };
  const startHold = () => {
    if (revealed || result || holdingRef.current) return;
    cancelAnimationFrame(holdRafRef.current);
    holdingRef.current = true;
    const startedAt = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / HOLD_TO_REVEAL_MS);
      setHoldProgress(progress);
      if (progress >= 1) {
        holdingRef.current = false;
        holdPointerRef.current = null;
        holdKeyRef.current = false;
        setTimerRunning(false);
        setRevealed(true);
        setHoldProgress(0);
        return;
      }
      holdRafRef.current = requestAnimationFrame(tick);
    };
    holdRafRef.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => cancelAnimationFrame(holdRafRef.current), []);

  // タブ非表示・アプリ切替の間はタイマーを止め、戻ったら続きから。
  // 長押し途中で隠れた場合は取り消す（戻った瞬間に開かない）。
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        if (timerRunningRef.current) {
          resumeOnVisibleRef.current = true;
          setTimerRunning(false);
          props.onSaveTimer({
            key: timerKey,
            secondsLeft: secondsLeftRef.current,
            used: timerUsedRef.current,
            running: true,
          });
        }
        cancelAnimationFrame(holdRafRef.current);
        holdingRef.current = false;
        holdPointerRef.current = null;
        holdKeyRef.current = false;
        setHoldProgress(0);
      } else if (resumeOnVisibleRef.current) {
        resumeOnVisibleRef.current = false;
        setTimerRunning(true);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
    // timerKey はこのモーダルの間は固定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timerKey]);

  // フォーカストラップ＋Escで閉じる＋閉じた後のフォーカス復帰
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(closeWithSave);
  onCloseRef.current = closeWithSave;
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    const focusables = () =>
      dialog
        ? Array.from(
            dialog.querySelectorAll<HTMLElement>(
              'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
            ),
          ).filter((el) => el.offsetParent !== null)
        : [];
    // 開いたら「こたえを見る」（無ければ最初のボタン）へフォーカス
    const initial =
      focusables().find((el) => el.dataset.autofocus === "true") ??
      focusables()[0];
    initial?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0] as HTMLElement;
      const last = items[items.length - 1] as HTMLElement;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previouslyFocused?.focus?.();
    };
  }, []);

  const closeTimerRef = useRef(0);
  useEffect(() => () => window.clearTimeout(closeTimerRef.current), []);

  const resolveGuardRef = useRef(false);
  const resolve = useMutation({
    mutationFn: (winner: number) =>
      api.resolveCell({ sessionId: game.id, cellId: opened.cellId, winner }),
    onSuccess: (res) => {
      setResolveError(null);
      // 判定 → 加算 → 手番交代をこの画面で一度見せてからボードへ戻る。
      // スコアボードのカウントアップとセルのスタンプは戻った先で続く。
      // 二重送信だった場合は最初の判定を表示し、手番は進め直さない。
      const next = res.alreadyDone
        ? props.nextPicker
        : props.onResolved({
            cellId: opened.cellId,
            winner: res.winner,
            points: res.awardPoints,
            challenge: res.challenge,
          });
      setResult({ winner: res.winner, next });
      queryClient.invalidateQueries({ queryKey: ["active-game"] });
      const reduced = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      closeTimerRef.current = window.setTimeout(
        () => onCloseRef.current(),
        reduced ? 500 : 1300,
      );
    },
    onError: () => {
      // 失敗時だけ判定をやり直せるようにする（成功後の二度押しは受け付けない）
      resolveGuardRef.current = false;
      setResolveError(
        "得点をつけられませんでした。この画面のまま、もう一度チームを選んでください。",
      );
    },
  });
  // 二本指で別チームを同時に押しても、判定は最初の一回だけ
  const requestResolve = (winner: number) => {
    if (resolveGuardRef.current) return;
    resolveGuardRef.current = true;
    resolve.mutate(winner);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeWithSave();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${typeLabel(catalog, q.type)} ${q.points}点の問題${opened.challenge ? "（挑戦状、正解で2倍）" : ""}`}
        className="modal-pop max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-3xl bg-[var(--paper)] p-4 pb-safe text-[var(--paper-ink)] sm:rounded-3xl sm:p-8"
      >
        <MarqueeLights />
        <div className="sticky top-0 z-10 mt-3 flex items-start justify-between gap-2 bg-[var(--paper)] pb-1">
          <p className="pt-2 text-sm font-black text-[#8a6d00]">
            {eraLabel(catalog, q.era)} ／ {typeLabel(catalog, q.type)}
            {q.custom ? " ／ 自作問題" : ""}
          </p>
          <button
            type="button"
            aria-label="閉じる（あとで開き直す）"
            onPointerDown={(e) => {
              if (e.button === 0) closeWithSave();
            }}
            onClick={(e) => {
              if (e.detail === 0) closeWithSave();
            }}
            className="inline-flex min-h-11 shrink-0 items-center rounded-full bg-[#eee3c2] px-4 font-bold"
          >
            ✕ 閉じる
          </button>
        </div>

        <div className="mt-2 flex items-end justify-between gap-3">
          <p className="font-display text-3xl text-[#c98f00] sm:text-5xl">
            {q.points}
            <span className="ml-1 text-lg">点</span>
            {opened.challenge && (
              <span className="ml-2 inline-flex -rotate-2 items-center gap-1 rounded-lg bg-[var(--coral)] px-2 py-1 align-middle text-sm font-black whitespace-nowrap text-white sm:px-2.5 sm:text-lg">
                <Feather className="h-4 w-4" />
                挑戦状・2倍で{opened.awardPoints}点
              </span>
            )}
          </p>

          {/* 考える時間タイマー：リング表示、止める・使わないも選べる */}
          <div className="flex items-center gap-2">
            {timerUsed && (
              <div
                className={`relative h-16 w-16 shrink-0 ${timerDone ? "timer-done" : ""}`}
                role="timer"
                aria-label={
                  timerDone
                    ? "考える時間は終了しました"
                    : `残り${Math.ceil(secondsLeft)}秒`
                }
              >
                <svg viewBox="0 0 64 64" className="h-16 w-16 -rotate-90" aria-hidden>
                  <circle
                    cx="32"
                    cy="32"
                    r={ringR}
                    fill="none"
                    stroke="#eee3c2"
                    strokeWidth="7"
                  />
                  <circle
                    cx="32"
                    cy="32"
                    r={ringR}
                    fill="none"
                    stroke={secondsLeft <= 5 ? "#e4572e" : "#c98f00"}
                    strokeWidth="7"
                    strokeLinecap="round"
                    strokeDasharray={ringC}
                    strokeDashoffset={
                      ringC * (1 - secondsLeft / timerDuration)
                    }
                  />
                </svg>
                <span
                  aria-hidden
                  className={`font-display absolute inset-0 flex items-center justify-center text-xl ${
                    secondsLeft <= 5 ? "text-[#e4572e]" : "text-[#8a6d00]"
                  }`}
                >
                  {Math.ceil(secondsLeft)}
                </span>
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              {timerDuration === 0 ? null : !timerUsed ? (
                <button
                  type="button"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    setTimerUsed(true);
                    setSecondsLeft(timerDuration);
                    setTimerRunning(true);
                  }}
                  onClick={(e) => {
                    if (e.detail !== 0) return;
                    setTimerUsed(true);
                    setSecondsLeft(timerDuration);
                    setTimerRunning(true);
                  }}
                  className="inline-flex min-h-11 items-center rounded-full bg-[#eee3c2] px-4 text-sm font-black"
                >
                  タイマーを{timerDuration}秒で再開
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      if (timerDone) {
                        setSecondsLeft(timerDuration);
                        setTimerRunning(true);
                      } else {
                        setTimerRunning((r) => !r);
                      }
                    }}
                    onClick={(e) => {
                      if (e.detail !== 0) return;
                      if (timerDone) {
                        setSecondsLeft(timerDuration);
                        setTimerRunning(true);
                      } else {
                        setTimerRunning((r) => !r);
                      }
                    }}
                    className="inline-flex min-h-11 items-center rounded-full bg-[#eee3c2] px-4 text-sm font-black"
                  >
                    {timerDone
                      ? `もう一度${timerDuration}秒`
                      : timerRunning
                        ? "タイマーを止める"
                        : "タイマーを再開"}
                  </button>
                  <button
                    type="button"
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      setTimerRunning(false);
                      setTimerUsed(false);
                      setSecondsLeft(timerDuration);
                    }}
                    onClick={(e) => {
                      if (e.detail !== 0) return;
                      setTimerRunning(false);
                      setTimerUsed(false);
                      setSecondsLeft(timerDuration);
                    }}
                    className="inline-flex min-h-11 items-center justify-center rounded-full px-4 text-sm font-bold text-[#6b6250] ring-2 ring-[#d8cda6]"
                  >
                    タイマーを使わない
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
        {timerDone && (
          <p aria-live="polite" className="mt-1 text-right text-sm font-black text-[#e4572e]">
            時間です！
          </p>
        )}

        <div className="mt-3 flex items-start gap-3 sm:mt-4">
          <div aria-hidden className="w-16 shrink-0 sm:w-24">
            <span className={revealed ? "bird-tap block" : "block"}>
              <BirdMascot mood={result ? "cheer" : revealed ? "happy" : "think"} className="w-full" />
            </span>
          </div>
          <p className="min-w-0 flex-1 pt-1 text-2xl font-black leading-snug sm:text-4xl sm:leading-snug">
            {q.question}
          </p>
        </div>

        {revealed ? (
          <div className="mt-4 sm:mt-6">
            <div className="answer-slide rounded-2xl bg-[#fdf0cd] px-4 py-3 sm:py-4 ring-2 ring-[#e5cf8a]">
              <p className="text-sm font-black text-[#8a6d00]">こたえ</p>
              <p className="mt-1 text-3xl font-black leading-tight sm:text-5xl">{q.answer}</p>
            </div>
            {result ? (
              <div
                aria-live="polite"
                className="answer-slide mt-4 rounded-2xl px-4 py-5 text-center"
                style={{
                  backgroundColor:
                    result.winner >= 0
                      ? TEAM_COLORS[result.winner]
                      : "#6b6250",
                  color:
                    result.winner >= 0 ? TEAM_TEXT[result.winner] : "#ffffff",
                }}
              >
                <p className="font-display text-2xl sm:text-3xl">
                  {result.winner >= 0
                    ? `${game.teams[result.winner] ?? ""} ＋${opened.awardPoints}点！`
                    : opened.challenge
                      ? "鳥の勝ち…"
                      : "正解なし"}
                </p>
                {opened.challenge && (
                  <p className="mt-1.5 flex items-center justify-center gap-1.5 font-black">
                    <Feather className="h-5 w-5" />
                    {result.winner >= 0
                      ? "挑戦状クリア！鳥が少し黙った"
                      : "挑戦状は鳥の勝ち"}
                  </p>
                )}
                <p className="mt-1.5 font-black">
                  次は{game.teams[result.next] ?? ""}が選びます
                </p>
                <button
                  type="button"
                  onPointerDown={(e) => {
                    if (e.button === 0) closeWithSave();
                  }}
                  onClick={(e) => {
                    if (e.detail === 0) closeWithSave();
                  }}
                  className="mt-4 inline-flex min-h-11 items-center rounded-full bg-black/20 px-5 font-black ring-2 ring-white/50"
                >
                  ボードに戻る
                </button>
              </div>
            ) : (
            <div className="award-rise sticky bottom-0 -mx-4 bg-[var(--paper)] px-4 pt-3 pb-1 sm:-mx-8 sm:px-8">
              <p className="text-sm font-bold text-[#6b6250]">
                正解したチームを選んでください。
                {props.turnRule === "rotate"
                  ? `判定のあと、次は${game.teams[(props.nextPicker + 1) % game.teams.length] ?? ""}の番です。`
                  : "正解したチームが次も選びます。"}
              </p>
              {resolveError && (
                <p
                  role="alert"
                  className="mt-2 rounded-lg bg-[#fbe3d9] px-3 py-2.5 text-sm font-bold text-[#8f2f10]"
                >
                  {resolveError}
                </p>
              )}
              <div className="mt-2 grid grid-cols-2 gap-2">
                {game.teams.map((name, i) => (
                  <button
                    key={i}
                    type="button"
                    disabled={resolve.isPending}
                    onPointerDown={(e) => {
                      if (e.button === 0) requestResolve(i);
                    }}
                    onClick={(e) => {
                      if (e.detail === 0) requestResolve(i);
                    }}
                    className="min-h-12 rounded-xl px-3 py-3 font-black disabled:opacity-50"
                    style={{
                      backgroundColor: TEAM_COLORS[i],
                      color: TEAM_TEXT[i],
                    }}
                  >
                    {name} ＋{opened.awardPoints}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={resolve.isPending}
                  onPointerDown={(e) => {
                    if (e.button === 0) requestResolve(-1);
                  }}
                  onClick={(e) => {
                    if (e.detail === 0) requestResolve(-1);
                  }}
                  className="col-span-2 min-h-12 rounded-xl bg-[#e8e2cf] px-3 py-3 font-bold text-[#6b6250] disabled:opacity-50"
                >
                  不正解（だれも正解なし）
                </button>
              </div>
            </div>
            )}
          </div>
        ) : (
          <div className="sticky bottom-0 -mx-4 mt-5 bg-[var(--paper)] px-4 pt-2 pb-1 sm:-mx-8 sm:mt-8 sm:px-8">
          <button
            type="button"
            data-autofocus="true"
            aria-label="長押しでこたえを見る（約0.7秒押し続けてください）"
            onPointerDown={(e) => {
              e.preventDefault();
              // 2本目の指では長押しを始め直さない
              if (holdPointerRef.current !== null || holdKeyRef.current) return;
              holdPointerRef.current = e.pointerId;
              // 指が少しずれても長押しが途切れないよう、ポインタを捕まえる
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                /* 捕まえられなくても長押し自体は動く */
              }
              startHold();
            }}
            onPointerUp={(e) => releaseHold(e.pointerId)}
            onPointerCancel={(e) => releaseHold(e.pointerId)}
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
                e.preventDefault();
                if (holdPointerRef.current !== null) return;
                holdKeyRef.current = true;
                startHold();
              }
            }}
            onKeyUp={(e) => {
              if ((e.key === "Enter" || e.key === " ") && holdKeyRef.current)
                releaseHold();
            }}
            onClick={(e) => e.preventDefault()}
            onAnimationEnd={() => setShaking(false)}
            className={`hold-reveal relative min-h-12 w-full touch-none overflow-hidden rounded-full bg-[#1c1c2e] py-3.5 text-lg font-black text-white select-none sm:min-h-14 sm:py-4 ${
              shaking ? "hold-shake" : ""
            }`}
          >
            <span
              aria-hidden
              className="absolute inset-y-0 left-0 bg-[#f5b301]"
              style={{ width: `${holdProgress * 100}%` }}
            />
            <span
              className="relative"
              style={{ color: holdProgress > 0.5 ? "#231a00" : "#ffffff" }}
            >
              {holdProgress > 0
                ? "そのまま押して…"
                : "長押しでこたえを見る"}
            </span>
          </button>
          <p
            aria-live="polite"
            className={`mt-2 text-center text-sm font-bold ${
              holdHint ? "text-[#c23b14]" : "text-[#6b6250]"
            }`}
          >
            {holdHint
              ? "押し続けてください（約0.7秒）。離すと最初からになります"
              : "約0.7秒押し続けると表示されます"}
          </p>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------- Bank browse ---------------- */

function Bank(props: { catalog: Catalog; onAdd: () => void }) {
  const { catalog } = props;
  const [era, setEra] = useState<string | null>(null);
  const [type, setType] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [flipped, setFlipped] = useState<Set<string>>(new Set());
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const keyword = search.trim();
  const list = useQuery({
    queryKey: ["questions", era, type, keyword],
    queryFn: () =>
      api.listQuestions({ era, type, query: keyword || null }),
  });

  const deleteGuardRef = useRef(false);
  const del = useMutation({
    mutationFn: (id: string) => api.deleteQuestion({ id }),
    onSuccess: () => {
      deleteGuardRef.current = false;
      setConfirmId(null);
      setDeleteError(null);
      queryClient.invalidateQueries({ queryKey: ["questions"] });
      queryClient.invalidateQueries({ queryKey: ["catalog"] });
    },
    onError: () => {
      deleteGuardRef.current = false;
      setDeleteError("削除できませんでした。もう一度お試しください。");
    },
  });
  const requestDelete = (id: string) => {
    if (deleteGuardRef.current) return;
    deleteGuardRef.current = true;
    del.mutate(id);
  };

  const toggleFlip = (id: string) =>
    setFlipped((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const hasFilter = era !== null || type !== null || keyword.length > 0;
  const clearFilters = () => {
    setEra(null);
    setType(null);
    setSearch("");
  };

  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-black">問題バンク（全{catalog.total}問）</h2>
        <button
          type="button"
          onClick={props.onAdd}
          className="inline-flex min-h-11 items-center rounded-full bg-[var(--accent)] px-4 text-sm font-black text-[var(--on-accent)]"
        >
          ＋ 問題を追加
        </button>
      </div>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        タップで答え。編集・削除もできます。
      </p>

      <div className="mt-4">
        <label htmlFor="bank-search" className="mb-1 block font-bold">
          キーワード検索
        </label>
        <div className="flex gap-2">
          <input
            id="bank-search"
            {...FIELDS.listQuestions.query}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="問題文・こたえで検索（例：オリンピック）"
            className="min-h-11 w-full rounded-lg bg-[var(--surface)] px-3 py-2.5 font-bold ring-2 ring-[var(--border)]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="inline-flex min-h-11 shrink-0 items-center rounded-lg bg-[var(--surface)] px-4 font-bold ring-2 ring-[var(--border)]"
            >
              クリア
            </button>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="年代で絞り込み">
        <FilterChip label="全年代" active={era === null} onClick={() => setEra(null)} />
        {catalog.eras.map((e) => (
          <FilterChip
            key={e.id}
            label={e.label}
            active={era === e.id}
            onClick={() => setEra(era === e.id ? null : e.id)}
          />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="タイプで絞り込み">
        <FilterChip label="全タイプ" active={type === null} onClick={() => setType(null)} />
        {catalog.types.map((t) => (
          <FilterChip
            key={t.id}
            label={t.label}
            active={type === t.id}
            onClick={() => setType(type === t.id ? null : t.id)}
          />
        ))}
      </div>

      {list.isPending ? (
        <div aria-label="読み込み中" className="py-10">
          <div className="space-y-2" aria-hidden>
            <div className="h-16 animate-pulse rounded-[var(--radius)] bg-[var(--surface)]" />
            <div className="h-16 animate-pulse rounded-[var(--radius)] bg-[var(--surface)]" />
            <div className="h-16 animate-pulse rounded-[var(--radius)] bg-[var(--surface)]" />
          </div>
          <p className="mt-4 text-center text-[var(--dim)]">読み込み中…</p>
        </div>
      ) : list.error ? (
        <p className="py-10 text-center font-bold text-[var(--coral)]">
          読み込みに失敗しました。
          <button
            type="button"
            className="ml-2 inline-flex min-h-11 items-center px-3 underline"
            onClick={() => list.refetch()}
          >
            再試行
          </button>
        </p>
      ) : list.data.questions.length === 0 ? (
        <div className="py-10 text-center">
          <p className="text-[var(--dim)]">
            {hasFilter
              ? "条件に合う問題がありません。検索や絞り込みを変えてみてください。"
              : "問題はまだありません。「問題を追加」から作れます。"}
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {hasFilter && (
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex min-h-11 items-center rounded-full px-5 font-bold ring-2 ring-[var(--border)]"
              >
                検索・絞り込みをクリア
              </button>
            )}
            <button
              type="button"
              onClick={props.onAdd}
              className="inline-flex min-h-11 items-center rounded-full bg-[var(--accent)] px-5 font-bold text-[var(--on-accent)]"
            >
              問題を追加する
            </button>
          </div>
        </div>
      ) : (
        <>
          <p aria-live="polite" className="mt-4 text-sm font-bold text-[var(--dim)]">
            {list.data.questions.length}問が見つかりました
            {hasFilter ? "（絞り込み中）" : ""}
          </p>
          <ul className="mt-2 space-y-2">
            {list.data.questions.map((q: Question) => {
              const isOpen = flipped.has(q.id);
              const confirming = confirmId === q.id;
              const editing = editingId === q.id;
              return (
                <li
                  key={q.id}
                  className="rounded-[var(--radius)] bg-[var(--surface)] ring-2 ring-[var(--border)]"
                >
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-label={`${q.question} の答えを${isOpen ? "隠す" : "見る"}`}
                    onClick={() => toggleFlip(q.id)}
                    className="min-h-11 w-full px-4 py-3 text-left"
                  >
                    <span className="flex flex-wrap items-center gap-2 text-xs font-bold text-[var(--dim)]">
                      <span className="rounded-full bg-[var(--surface2)] px-2 py-0.5">
                        {eraLabel(catalog, q.era)}
                      </span>
                      <span className="rounded-full bg-[var(--surface2)] px-2 py-0.5">
                        {typeLabel(catalog, q.type)}
                      </span>
                      <span className="text-[var(--accent)]">{q.points}点</span>
                      {q.custom && (
                        <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-[var(--on-accent)]">
                          自作
                        </span>
                      )}
                      {q.edited && (
                        <span className="rounded-full bg-[var(--teal)] px-2 py-0.5 text-white">
                          編集済み
                        </span>
                      )}
                    </span>
                    <span className="mt-1.5 block font-bold leading-relaxed">
                      {q.question}
                    </span>
                    {isOpen && (
                      <span className="mt-2 block rounded-lg bg-[#fdf0cd] px-3 py-2 font-black text-[#231a00]">
                        こたえ：{q.answer}
                      </span>
                    )}
                  </button>

                  {editing ? (
                    <EditQuestionForm
                      question={q}
                      catalog={catalog}
                      onCancel={() => setEditingId(null)}
                      onSaved={() => setEditingId(null)}
                    />
                  ) : confirming ? (
                    <div className="mx-4 mb-3 rounded-lg bg-[var(--surface2)] px-3 py-3 ring-2 ring-[var(--coral)]">
                      <p className="text-sm font-bold leading-relaxed">
                        この問題を削除しますか？問題バンクから消え、元に戻せません。
                      </p>
                      {deleteError && (
                        <p role="alert" className="mt-2 text-sm font-bold text-[var(--coral)]">
                          {deleteError}
                        </p>
                      )}
                      <div className="mt-3 flex gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmId(null);
                            setDeleteError(null);
                          }}
                          className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full px-4 font-bold ring-2 ring-[var(--border)]"
                        >
                          キャンセル
                        </button>
                        <button
                          type="button"
                          disabled={del.isPending}
                          aria-label={`問題「${q.question}」を削除する`}
                          onClick={() => requestDelete(q.id)}
                          className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full bg-[var(--coral)] px-4 font-black text-white disabled:opacity-50"
                        >
                          {del.isPending ? "削除中…" : "削除する"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex justify-end gap-1 px-2 pb-2">
                      <button
                        type="button"
                        aria-label={`問題「${q.question}」を編集`}
                        onClick={() => {
                          setConfirmId(null);
                          setEditingId(q.id);
                        }}
                        className="inline-flex min-h-11 items-center px-3 text-sm font-bold text-[var(--accent)] underline"
                      >
                        編集
                      </button>
                      <button
                        type="button"
                        aria-label={`問題「${q.question}」を削除`}
                        onClick={() => {
                          setDeleteError(null);
                          setEditingId(null);
                          setConfirmId(q.id);
                        }}
                        className="inline-flex min-h-11 items-center px-3 text-sm font-bold text-[var(--coral)] underline"
                      >
                        削除
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

/** 問題1件の編集フォーム。自作・内蔵どちらも保存され、内蔵は元に戻せる。 */
function EditQuestionForm(props: {
  question: Question;
  catalog: Catalog;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { question: q, catalog } = props;
  const queryClient = useQueryClient();
  const [question, setQuestion] = useState(q.question);
  const [answer, setAnswer] = useState(q.answer);
  const [era, setEra] = useState(q.era);
  const [type, setType] = useState(q.type);
  const [points, setPoints] = useState(q.points);
  const [error, setError] = useState<string | null>(null);
  const [questionError, setQuestionError] = useState<string | null>(null);
  const [answerError, setAnswerError] = useState<string | null>(null);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["questions"] });
    queryClient.invalidateQueries({ queryKey: ["catalog"] });
  };

  const busyGuardRef = useRef(false);
  const save = useMutation({
    mutationFn: () =>
      api.updateQuestion({
        id: q.id,
        question: question.trim(),
        answer: answer.trim(),
        era: era as never,
        type: type as never,
        points: points as never,
      }),
    onSuccess: () => {
      busyGuardRef.current = false;
      setError(null);
      invalidate();
      props.onSaved();
    },
    onError: () => {
      busyGuardRef.current = false;
      setError("保存できませんでした。入力を確認してください。");
    },
  });

  const reset = useMutation({
    mutationFn: () => api.resetQuestion({ id: q.id }),
    onSuccess: () => {
      busyGuardRef.current = false;
      setError(null);
      invalidate();
      props.onSaved();
    },
    onError: () => {
      busyGuardRef.current = false;
      setError("元に戻せませんでした。もう一度お試しください。");
    },
  });

  const inputCls =
    "min-h-11 w-full rounded-lg bg-[#101736] px-3 py-2.5 font-bold ring-2 ring-[var(--border)]";
  const busy = save.isPending || reset.isPending;

  return (
    <form
      className="mx-4 mb-3 space-y-3 rounded-lg bg-[var(--surface2)] px-3 py-3 ring-2 ring-[var(--accent)]"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const qOk = question.trim().length > 0;
        const aOk = answer.trim().length > 0;
        setQuestionError(qOk ? null : "問題文を入力してください。");
        setAnswerError(aOk ? null : "こたえを入力してください。");
        if (!qOk || !aOk || busyGuardRef.current) return;
        busyGuardRef.current = true;
        save.mutate();
      }}
    >
      <p className="font-black">問題を編集</p>
      <div>
        <label htmlFor={`edit-q-${q.id}`} className="mb-1 block text-sm font-bold">
          問題文
        </label>
        <textarea
          id={`edit-q-${q.id}`}
          {...FIELDS.updateQuestion.question}
          value={question}
          rows={3}
          aria-invalid={questionError ? true : undefined}
          aria-describedby={questionError ? `edit-q-${q.id}-error` : undefined}
          onChange={(e) => setQuestion(e.target.value)}
          className={inputCls}
        />
        {questionError && (
          <p id={`edit-q-${q.id}-error`} role="alert" className="mt-1 text-sm font-bold text-[var(--coral)]">
            {questionError}
          </p>
        )}
      </div>
      <div>
        <label htmlFor={`edit-a-${q.id}`} className="mb-1 block text-sm font-bold">
          こたえ
        </label>
        <input
          id={`edit-a-${q.id}`}
          {...FIELDS.updateQuestion.answer}
          value={answer}
          aria-invalid={answerError ? true : undefined}
          aria-describedby={answerError ? `edit-a-${q.id}-error` : undefined}
          onChange={(e) => setAnswer(e.target.value)}
          className={inputCls}
        />
        {answerError && (
          <p id={`edit-a-${q.id}-error`} role="alert" className="mt-1 text-sm font-bold text-[var(--coral)]">
            {answerError}
          </p>
        )}
      </div>
      <div className="grid grid-cols-3 gap-2">
        <div>
          <label htmlFor={`edit-era-${q.id}`} className="mb-1 block text-sm font-bold">
            年代
          </label>
          <select
            id={`edit-era-${q.id}`}
            value={era}
            onChange={(e) => setEra(e.target.value)}
            className={inputCls}
          >
            {catalog.eras.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`edit-type-${q.id}`} className="mb-1 block text-sm font-bold">
            タイプ
          </label>
          <select
            id={`edit-type-${q.id}`}
            value={type}
            onChange={(e) => setType(e.target.value)}
            className={inputCls}
          >
            {catalog.types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`edit-points-${q.id}`} className="mb-1 block text-sm font-bold">
            点数
          </label>
          <select
            id={`edit-points-${q.id}`}
            value={points}
            onChange={(e) => setPoints(Number(e.target.value))}
            className={inputCls}
          >
            {POINTS_LIST.map((p) => (
              <option key={p} value={p}>
                {p}点
              </option>
            ))}
          </select>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm font-bold text-[var(--coral)]">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={busy}
          className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full bg-[var(--accent)] px-4 font-black text-[var(--on-accent)] disabled:opacity-50"
        >
          {save.isPending ? "保存中…" : "保存する"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={props.onCancel}
          className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full px-4 font-bold ring-2 ring-[var(--border)] disabled:opacity-50"
        >
          キャンセル
        </button>
      </div>
      {q.edited && !q.custom && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (busyGuardRef.current) return;
            busyGuardRef.current = true;
            reset.mutate();
          }}
          className="inline-flex min-h-11 items-center px-2 text-sm font-bold text-[var(--dim)] underline disabled:opacity-50"
        >
          {reset.isPending ? "戻しています…" : "編集をやめて元の問題に戻す"}
        </button>
      )}
    </form>
  );
}

function FilterChip(props: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={props.active}
      onClick={props.onClick}
      className={`inline-flex min-h-11 items-center rounded-full px-4 text-sm font-bold ${
        props.active
          ? "bg-[var(--accent)] text-[var(--on-accent)]"
          : "bg-[var(--surface)] text-[var(--text)] ring-2 ring-[var(--border)]"
      }`}
    >
      {props.label}
    </button>
  );
}

/* ---------------- Add custom question ---------------- */

function AddForm(props: { catalog: Catalog; onDone: () => void }) {
  const { catalog } = props;
  const queryClient = useQueryClient();
  // 下書きは端末に残し、タブを移動しても消えないようにする
  const [question, setQuestion] = useState(() => {
    try {
      return localStorage.getItem("trivia-add-draft-question") ?? "";
    } catch {
      return "";
    }
  });
  const [answer, setAnswer] = useState(() => {
    try {
      return localStorage.getItem("trivia-add-draft-answer") ?? "";
    } catch {
      return "";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("trivia-add-draft-question", question);
      localStorage.setItem("trivia-add-draft-answer", answer);
    } catch {
      /* 保存できなくても入力は続く */
    }
  }, [question, answer]);
  const [era, setEra] = useState<string>("2020");
  const [type, setType] = useState<string>("history");
  const [points, setPoints] = useState<number>(300);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [questionError, setQuestionError] = useState<string | null>(null);
  const [answerError, setAnswerError] = useState<string | null>(null);

  const addGuardRef = useRef(false);
  const add = useMutation({
    mutationFn: () =>
      api.addQuestion({
        question: question.trim(),
        answer: answer.trim(),
        era: era as never,
        type: type as never,
        points: points as never,
      }),
    onSuccess: () => {
      addGuardRef.current = false;
      setDone(true);
      setError(null);
      setQuestion("");
      setAnswer("");
      queryClient.invalidateQueries({ queryKey: ["catalog"] });
      queryClient.invalidateQueries({ queryKey: ["questions"] });
    },
    onError: () => {
      addGuardRef.current = false;
      setError("追加できませんでした。入力を確認してください。");
    },
  });

  const inputCls =
    "min-h-11 w-full rounded-lg bg-[var(--surface)] px-3 py-2.5 font-bold ring-2 ring-[var(--border)]";

  return (
    <div>
      <h2 className="text-lg font-black">問題を追加する</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        家族の思い出も、内輪ネタも。盤面に混ざって出ます。
      </p>

      {done && (
        <p className="mt-4 rounded-lg bg-[var(--surface2)] px-4 py-3 font-bold text-[var(--accent)]">
          追加しました。問題バンクで確認できます。
          <button
            type="button"
            className="ml-2 inline-flex min-h-11 items-center px-2 underline"
            onClick={props.onDone}
          >
            バンクを見る
          </button>
        </p>
      )}

      <form
        className="mt-5 space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const qOk = question.trim().length > 0;
          const aOk = answer.trim().length > 0;
          setQuestionError(qOk ? null : "問題文を入力してください。");
          setAnswerError(aOk ? null : "こたえを入力してください。");
          if (!qOk || !aOk || addGuardRef.current) return;
          addGuardRef.current = true;
          add.mutate();
        }}
      >
        <div>
          <label htmlFor="q-text" className="mb-1 block font-bold">
            問題文
          </label>
          <textarea
            id="q-text"
            {...FIELDS.addQuestion.question}
            value={question}
            rows={3}
            aria-invalid={questionError ? true : undefined}
            aria-describedby={questionError ? "q-text-error" : undefined}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="例：お父さんが初めて買った車の色は？"
            className={inputCls}
          />
          {questionError && (
            <p id="q-text-error" role="alert" className="mt-1 text-sm font-bold text-[var(--coral)]">
              {questionError}
            </p>
          )}
        </div>
        <div>
          <label htmlFor="q-answer" className="mb-1 block font-bold">
            こたえ
          </label>
          <input
            id="q-answer"
            {...FIELDS.addQuestion.answer}
            value={answer}
            aria-invalid={answerError ? true : undefined}
            aria-describedby={answerError ? "q-answer-error" : undefined}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder="例：赤"
            className={inputCls}
          />
          {answerError && (
            <p id="q-answer-error" role="alert" className="mt-1 text-sm font-bold text-[var(--coral)]">
              {answerError}
            </p>
          )}
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label htmlFor="q-era" className="mb-1 block font-bold">
              年代
            </label>
            <select
              id="q-era"
              value={era}
              onChange={(e) => setEra(e.target.value)}
              className={inputCls}
            >
              {catalog.eras.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="q-type" className="mb-1 block font-bold">
              タイプ
            </label>
            <select
              id="q-type"
              value={type}
              onChange={(e) => setType(e.target.value)}
              className={inputCls}
            >
              {catalog.types.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="q-points" className="mb-1 block font-bold">
              点数（難しさ）
            </label>
            <select
              id="q-points"
              value={points}
              onChange={(e) => setPoints(Number(e.target.value))}
              className={inputCls}
            >
              {POINTS_LIST.map((p) => (
                <option key={p} value={p}>
                  {p}点
                </option>
              ))}
            </select>
          </div>
        </div>
        {error && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm font-bold text-[var(--coral)]">
            <p>{error}</p>
            <button
              type="submit"
              disabled={add.isPending}
              className="inline-flex min-h-11 items-center rounded-full bg-[var(--coral)] px-4 font-black text-white disabled:opacity-50"
            >
              再試行
            </button>
          </div>
        )}
        <button
          type="submit"
          disabled={add.isPending}
          className="min-h-[52px] w-full rounded-full bg-[var(--accent)] py-3.5 font-black text-[var(--on-accent)] disabled:opacity-40"
        >
          {add.isPending ? "追加中…" : "この問題を追加"}
        </button>
      </form>
      <p className="mt-3 text-[13px] leading-relaxed text-[var(--dim)]">
        チーム色の目安：{TEAM_COLOR_NAMES.join(" / ")} の順で割り当てられます。
      </p>
    </div>
  );
}
