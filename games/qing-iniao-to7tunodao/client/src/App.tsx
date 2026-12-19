import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { OneScreen, SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";
import {
COMPANIONS, ENDINGS, ISLANDS, ITEMS, NODES, SPEAKERS,
advanceMap, advanceSay, chooseOption, emptyMeta, gameResult, newRun,
resolveEnding, settle, skipRead, visibleOptions,
type CompanionId, type EndingId, type Meta, type RunState,
} from "./game/story";
import { Character, FeatherIcon, HeartIcon, MapScene, Scene } from "./game/Scene";
import { Minigame } from "./game/Minigames";

type Screen = "title" | "game" | "gallery" | "ending";
type Modal = null | "menu" | "history" | "howto" | "confirmNew" | "confirmReset" | "confirmRestart";

interface EndingSnapshot {
  id: EndingId;
  feathers: number;
  choices: number;
  affection: Record<CompanionId, number>;
  joined: CompanionId[];
}

const btnBase =
  "rounded-[16px] border-[3px] border-[var(--ink)] font-extrabold transition-transform";
const btnCoral = `${btnBase} bg-[var(--coral)] text-[var(--paper)]`;
const btnPaper = `${btnBase} bg-[var(--paper)] text-[var(--ink)]`;

function hearts(affection: number) {
  return Math.max(0, Math.min(5, Math.round((affection / 12) * 5)));
}

function HeartRow({ affection, size = 15 }: { affection: number; size?: number }) {
  const filled = hearts(affection);
  return (
    <span className="flex gap-0.5" aria-label={`好感度 ${affection}`}>
      {Array.from({ length: 5 }, (_, i) => (
        <HeartIcon key={i} size={size} filled={i < filled} />
      ))}
    </span>
  );
}

export function App() {
  const [loaded, setLoaded] = useState(false);
  const [meta, setMeta] = useState<Meta>(emptyMeta());
  const [run, setRun] = useState<RunState | null>(null);
  const [screen, setScreen] = useState<Screen>("title");
  const [modal, setModal] = useState<Modal>(null);
  const [endingSnap, setEndingSnap] = useState<EndingSnapshot | null>(null);
  const [epiloguePage, setEpiloguePage] = useState(0);
  const [galleryDetail, setGalleryDetail] = useState<EndingId | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saveError, setSaveError] = useState("");
  const [resetError, setResetError] = useState("");
  const lastSavedRef = useRef<string>("");
  // 画面・会話が切り替わった直後のタップ（高速タップ・二度押しの2回目）を無視する
  const guardBlockedRef = useRef(false);
  const guardTimerRef = useRef(0);
  const armGuard = () => {
    guardBlockedRef.current = true;
    window.clearTimeout(guardTimerRef.current);
    guardTimerRef.current = window.setTimeout(() => { guardBlockedRef.current = false; }, 300);
  };
  const guardBlocked = () => guardBlockedRef.current;

  const load = useQuery({ queryKey: ["game-save"], queryFn: () => api.loadGame({}) });

  useEffect(() => {
    if (loaded || !load.data) return;
    try {
      const m = load.data.metaJson ? (JSON.parse(load.data.metaJson) as Meta) : emptyMeta();
      const r = load.data.runJson ? (JSON.parse(load.data.runJson) as RunState) : null;
      const safeMeta: Meta = { ...emptyMeta(), ...m };
      setMeta(safeMeta);
      setRun(r && NODES[r.nodeId] ? settle(r, safeMeta) : null);
      lastSavedRef.current = JSON.stringify({ run: r, meta: safeMeta });
    } catch {
      setMeta(emptyMeta());
      setRun(null);
    }
    setLoaded(true);
  }, [load.data, loaded]);

  const save = useMutation({
    mutationFn: (payload: { runJson: string | null; metaJson: string; snapshot: string }) =>
      api.saveGame({ runJson: payload.runJson, metaJson: payload.metaJson }),
    onSuccess: (data, variables) => {
      lastSavedRef.current = variables.snapshot;
      setSavedAt(data.updatedAt);
      setSaveError("");
    },
    onError: () => setSaveError("保存できなかった。通信を確認してね"),
  });
  const retrySave = () => {
    if (save.isPending) return;
    save.mutate({
      runJson: run ? JSON.stringify(run) : null,
      metaJson: JSON.stringify(meta),
      snapshot: JSON.stringify({ run, meta }),
    });
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  // 自動セーブ：進行や図鑑が変わるたびに、少し待って保存する
  useEffect(() => {
    if (!loaded) return;
    const snapshot = JSON.stringify({ run, meta });
    if (snapshot === lastSavedRef.current) return;
    const t = window.setTimeout(() => {
      saveRef.current.mutate({
        runJson: run ? JSON.stringify(run) : null,
        metaJson: JSON.stringify(meta),
        snapshot,
      });
    }, 500);
    return () => window.clearTimeout(t);
  }, [run, meta, loaded]);

  const node = run ? NODES[run.nodeId] : undefined;

  // 既読ノードを記録（周回時の早送り用）
  useEffect(() => {
    if (!run || !node || node.kind !== "say") return;
    setMeta((m) =>
      m.visited.includes(node.id) ? m : { ...m, visited: [...m.visited, node.id] },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.nodeId]);

  // エンディング到達：図鑑に記録して周回を進める
  useEffect(() => {
    if (!run || !node || node.kind !== "ending") return;
    const id = resolveEnding(run);
    setEndingSnap({
      id,
      feathers: run.feathers,
      choices: run.history.length,
      affection: run.affection,
      joined: run.joined,
    });
    setEpiloguePage(0);
    setMeta((m) => ({
      ...m,
      clears: m.clears + 1,
      totalFeathers: m.totalFeathers + run.feathers,
      endings: {
        ...m.endings,
        [id]: { date: new Date().toISOString(), feathers: run.feathers },
      },
    }));
    setRun(null);
    armGuard();
    setScreen("ending");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.nodeId]);

  const startNew = () => {
    if (guardBlocked()) return;
    armGuard();
    setRun(newRun(meta));
    setModal(null);
    setScreen("game");
  };
  const goScreen = (next: Screen) => {
    if (guardBlocked()) return;
    armGuard();
    setScreen(next);
  };
  const openModal = (next: Modal) => {
    if (guardBlocked()) return;
    armGuard();
    setModal(next);
  };
  const closeModal = () => {
    if (guardBlocked()) return;
    armGuard();
    setModal(null);
  };
  const transitionRun = (next: RunState) => {
    if (guardBlocked()) return;
    armGuard();
    setRun(next);
  };
  const closeModalGoScreen = (next: Screen) => {
    if (guardBlocked()) return;
    armGuard();
    setModal(null);
    setScreen(next);
  };

  const unlockedCount = ENDINGS.filter((e) => meta.endings[e.id]).length;

  if (!loaded) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-[var(--sky)] px-4">
        <div className="anim-bob">
          <Character who="sora" size={96} />
        </div>
        {load.isError ? (
          <>
            <p className="text-center text-base font-extrabold text-[var(--paper)]">
              セーブを読み込めなかった。通信を確認してね
            </p>
            <button
              type="button"
              disabled={load.isFetching}
              onClick={() => void load.refetch()}
              className={`${btnCoral} min-h-14 px-10 text-base`}
            >
              もう一度読み込む
            </button>
          </>
        ) : (
          <p className="text-base font-extrabold text-[var(--paper)]">読み込んでいるよ…</p>
        )}
      </div>
    );
  }

  return (
    <div className="bg-[var(--sky)] text-[var(--ink)]">
      {screen === "title" && (
        <TitleScreen
          meta={meta}
          run={run}
          unlockedCount={unlockedCount}
          onContinue={() => goScreen("game")}
          onNew={() => (run ? openModal("confirmNew") : startNew())}
          onGallery={() => goScreen("gallery")}
          onHowto={() => openModal("howto")}
        />
      )}

      {screen === "game" && run && node && (
        <OneScreen maxWidth="42rem" className="bg-[var(--sky)]">
          <StatusBar run={run} island={node.island} onMenu={() => openModal("menu")} />
          {node.kind === "game" ? (
            <OneScreen.Fill scroll className="bg-[var(--paper)]">
              <Minigame
                key={node.id}
                kind={node.game}
                title={node.title}
                howto={node.howto}
                state={run}
                paused={modal !== null}
                onDone={(success) => transitionRun(gameResult(run, meta, success))}
              />
            </OneScreen.Fill>
          ) : node.kind === "map" ? (
            <>
              <OneScreen.Fill className="relative overflow-hidden">
                <MapScene current={node.island} />
              </OneScreen.Fill>
              <div className="flex flex-col items-center gap-2 bg-[var(--paper)] px-4 py-4">
                <p className="text-xs font-extrabold">
                  {node.island}つ目の島
                </p>
                <p className="text-lg font-extrabold">{ISLANDS[node.island]?.name}</p>
                <p className="text-sm font-bold opacity-70">{ISLANDS[node.island]?.desc}</p>
                <button
                  type="button"
                  onClick={() => transitionRun(advanceMap(run, meta))}
                  className={`${btnCoral} min-h-14 w-full max-w-sm text-base`}
                >
                  {ISLANDS[node.island]?.name}へ着いた
                </button>
              </div>
            </>
          ) : (
            <>
              <OneScreen.Fill className="relative overflow-hidden">
                <Scene
                  island={node.island}
                  speaker={node.kind === "say" ? node.who : undefined}
                  joined={run.joined}
                />
              </OneScreen.Fill>
              {node.kind === "say" && (
                <div className="bg-[var(--paper)] px-4 pb-4 pt-3">
                  <button
                    type="button"
                    aria-label="次の会話へ"
                    onClick={() => transitionRun(advanceSay(run, meta))}
                    className="relative block min-h-28 w-full rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--paper)] p-4 text-left"
                  >
                    {SPEAKERS[node.who] && (
                      <span className="pointer-events-none absolute -top-4 left-4 rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--sun)] px-3 py-0.5 text-xs font-extrabold">
                        {SPEAKERS[node.who]}
                      </span>
                    )}
                    <span className="block text-base font-bold leading-relaxed">{node.text}</span>
                    <span className="anim-bob pointer-events-none absolute bottom-2 right-4 text-sm font-extrabold" aria-hidden="true">
                      ▼
                    </span>
                  </button>
                  {meta.visited.includes(node.id) && meta.clears > 0 && (
                    <button
                      type="button"
                      onClick={() => transitionRun(skipRead(run, meta))}
                      className={`${btnPaper} mt-2 min-h-11 px-4 text-sm`}
                    >
                      既読を早送り ≫
                    </button>
                  )}
                </div>
              )}
              {node.kind === "choice" && (
                <div className="flex max-h-[52dvh] flex-col gap-2 overflow-y-auto bg-[var(--paper)] px-4 pb-4 pt-3">
                  <p className="text-center text-base font-extrabold">{node.prompt}</p>
                  {visibleOptions(node, run, meta).map((opt, i) => (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => transitionRun(chooseOption(run, meta, opt))}
                      className={`${i === 0 ? btnPaper : btnPaper} anim-rise min-h-14 px-4 py-2 text-left text-base`}
                      style={{ animationDelay: `${i * 70}ms` }}
                    >
                      {opt.label}
                      {opt.sub && (
                        <span className="block text-xs font-bold opacity-65">{opt.sub}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </OneScreen>
      )}

      {screen === "gallery" && (
        <GalleryScreen
          meta={meta}
          onBack={() => goScreen(run ? "game" : endingSnap ? "ending" : "title")}
          onDetail={(id) => { if (!guardBlocked()) { armGuard(); setGalleryDetail(id); } }}
        />
      )}

      {screen === "ending" && endingSnap && (
        <EndingScreen
          snap={endingSnap}
          page={epiloguePage}
          onNextPage={() => {
            if (guardBlocked()) return;
            armGuard();
            setEpiloguePage((p) => p + 1);
          }}
          unlockedCount={unlockedCount}
          clears={meta.clears}
          onAgain={startNew}
          onGallery={() => goScreen("gallery")}
          onTitle={() => goScreen("title")}
        />
      )}

      {saveError && !modal && (
        <div className="pointer-events-none fixed inset-x-0 top-0 z-40 flex justify-center px-4 pt-safe">
          <div
            role="alert"
            className="anim-pop pointer-events-auto mt-16 flex items-center gap-3 rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--paper)] px-4 py-2"
          >
            <span className="text-sm font-extrabold">{saveError}</span>
            <button
              type="button"
              disabled={save.isPending}
              onClick={retrySave}
              className={`${btnCoral} min-h-11 px-4 text-sm`}
            >
              再試行
            </button>
          </div>
        </div>
      )}

      {modal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[rgba(23,58,94,0.55)] p-3 sm:items-center"
          role="dialog"
          aria-modal="true"
        >
          <div className="anim-pop max-h-[86dvh] w-full max-w-md overflow-y-auto rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--paper)] p-4 pb-safe">
            {modal === "menu" && run && (
              <div className="flex flex-col gap-2">
                <h2 className="mb-1 text-center text-base font-extrabold">メニュー</h2>
                <button type="button" onClick={closeModal} className={`${btnCoral} min-h-14 text-base`}>
                  つづける
                </button>
                <button type="button" onClick={() => openModal("history")} className={`${btnPaper} min-h-14 text-base`}>
                  持ち物と選択の記録
                </button>
                <button
                  type="button"
                  disabled={save.isPending}
                  onClick={retrySave}
                  className={`${btnPaper} min-h-14 text-base`}
                >
                  {save.isPending ? "保存しているよ…" : "セーブする"}
                </button>
                {savedAt && (
                  <p className="text-center text-xs font-bold opacity-70" role="status">
                    保存済み {new Date(savedAt).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })}
                    （自動でも保存されるよ）
                  </p>
                )}
                {saveError && (
                  <div className="flex items-center justify-center gap-3" role="alert">
                    <p className="text-xs font-bold text-[var(--coral)]">{saveError}</p>
                    <button
                      type="button"
                      disabled={save.isPending}
                      onClick={retrySave}
                      className={`${btnCoral} min-h-11 px-4 text-sm`}
                    >
                      再試行
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => closeModalGoScreen("gallery")}
                  className={`${btnPaper} min-h-14 text-base`}
                >
                  エンディング図鑑（{unlockedCount} / 8）
                </button>
                <button
                  type="button"
                  onClick={() => closeModalGoScreen("title")}
                  className={`${btnPaper} min-h-14 text-base`}
                >
                  タイトルへ（続きは保存されている）
                </button>
                <button type="button" onClick={() => openModal("confirmRestart")} className={`${btnPaper} min-h-14 text-base`}>
                  最初からやり直す
                </button>
              </div>
            )}

            {modal === "history" && run && (
              <HistoryPanel run={run} onClose={() => openModal("menu")} />
            )}

            {modal === "howto" && (
              <div className="flex flex-col gap-3">
                <h2 className="text-center text-base font-extrabold">あそびかた</h2>
                <ul className="flex list-none flex-col gap-2 text-sm font-bold leading-relaxed">
                  <li>・会話はタップで進む。選択肢で物語が分岐する。</li>
                  <li>・島ごとに種類の違う課題がある。成功すると虹の羽根がもらえる（全部で7枚）。失敗しても旅は続く。</li>
                  <li>・仲間は3人。好感度を上げると、結末が変わる。</li>
                  <li>・エンディングは8種類。真・通常・仲間別・バッド・隠し。図鑑にヒントがある。</li>
                  <li>・進行は自動で保存される。「つづきから」で再開できる。</li>
                  <li>・クリアすると周回引き継ぎ：図鑑、既読の早送り、好感度ボーナス、2周目だけの秘密。</li>
                  <li>・1周は20〜30分ほど。途中でやめても大丈夫。</li>
                </ul>
                <button type="button" onClick={closeModal} className={`${btnCoral} min-h-14 text-base`}>
                  わかった
                </button>
                <button type="button" onClick={() => openModal("confirmReset")} className={`${btnPaper} min-h-11 text-sm`}>
                  データを全部消す
                </button>
              </div>
            )}

            {modal === "confirmNew" && (
              <ConfirmPanel
                text="進行中の旅を消して、最初から始める？"
                okLabel="最初から始める"
                onOk={startNew}
                onCancel={closeModal}
              />
            )}
            {modal === "confirmRestart" && (
              <ConfirmPanel
                text="今の旅をやめて、最初からやり直す？（図鑑は残る）"
                okLabel="やり直す"
                onOk={startNew}
                onCancel={() => openModal("menu")}
              />
            )}
            {modal === "confirmReset" && (
              <ConfirmPanel
                text="セーブも図鑑も、全部消してしまう？ 元に戻せないよ。"
                okLabel="全部消す"
                error={resetError}
                onOk={() => {
                  if (guardBlocked()) return;
                  armGuard();
                  setResetError("");
                  void api.resetGame({}).then(
                    () => {
                      lastSavedRef.current = JSON.stringify({ run: null, meta: emptyMeta() });
                      setMeta(emptyMeta());
                      setRun(null);
                      setEndingSnap(null);
                      setSaveError("");
                      armGuard();
                      setModal(null);
                      setScreen("title");
                    },
                    () => setResetError("消せなかった。通信を確認して、もう一度押してね"),
                  );
                }}
                onCancel={() => { setResetError(""); openModal("howto"); }}
              />
            )}
          </div>
        </div>
      )}

      {galleryDetail && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[rgba(23,58,94,0.55)] p-3 sm:items-center"
          role="dialog"
          aria-modal="true"
        >
          <div className="anim-pop w-full max-w-md rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--paper)] p-4 pb-safe">
            {(() => {
              const ending = ENDINGS.find((e) => e.id === galleryDetail);
              if (!ending) return null;
              return (
                <div className="flex flex-col gap-3">
                  <p className="text-center text-xs font-extrabold">{ending.kind}</p>
                  <h2 className="text-center text-lg font-extrabold">「{ending.title}」</h2>
                  {ending.epilogue.map((line) => (
                    <p key={line} className="text-sm font-bold leading-relaxed">{line}</p>
                  ))}
                  <button type="button" onClick={() => { if (!guardBlocked()) { armGuard(); setGalleryDetail(null); } }} className={`${btnCoral} min-h-14 text-base`}>
                    閉じる
                  </button>
                </div>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}

function StatusBar({ run, island, onMenu }: { run: RunState; island: number; onMenu: () => void }) {
  return (
    <div className="flex items-center gap-1.5 bg-[var(--ink)] px-2 pb-2 pt-safe text-[var(--paper)] sm:gap-2 sm:px-3">
      <span className="min-w-0 truncate text-xs font-extrabold">
        {island}. {ISLANDS[island]?.name}
      </span>
      <span className="ml-auto flex shrink-0 items-center" aria-label={`虹の羽根 ${run.feathers}枚`}>
        {Array.from({ length: 7 }, (_, i) => (
          <FeatherIcon key={i} size={15} dim={i >= run.feathers} />
        ))}
      </span>
      {run.joined.map((c) => (
        <span key={c} className="flex shrink-0 items-center gap-0.5" aria-label={`${COMPANIONS[c].name}の好感度`}>
          <span className="hidden min-[430px]:block">
            <Character who={c} size={26} />
          </span>
          <HeartIcon size={14} filled={run.affection[c] > 0} />
          <span className="text-xs font-extrabold">{run.affection[c]}</span>
        </span>
      ))}
      <button
        type="button"
        onClick={onMenu}
        className="min-h-11 shrink-0 rounded-[16px] border-[3px] border-[var(--paper)] px-2 text-sm font-extrabold text-[var(--paper)] sm:px-3"
      >
        メニュー
      </button>
    </div>
  );
}

function TitleScreen({
  meta, run, unlockedCount, onContinue, onNew, onGallery, onHowto,
}: {
  meta: Meta;
  run: RunState | null;
  unlockedCount: number;
  onContinue: () => void;
  onNew: () => void;
  onGallery: () => void;
  onHowto: () => void;
}) {
  const runIsland = run ? (NODES[run.nodeId]?.island ?? 1) : 1;
  return (
    <OneScreen maxWidth="42rem" className="bg-[var(--sky)]">
      <div className="relative">
        <div className="h-[46dvh] min-h-44">
          <Scene island={1} joined={["mimi", "ho", "pon"]} ending="true" />
        </div>
        <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-col items-center pt-safe text-center">
          <h1
            className="mt-4 px-4 text-xl font-extrabold leading-tight text-[var(--paper)]"
            style={{ textShadow: "3px 3px 0 var(--ink), -2px -2px 0 var(--ink), 2px -2px 0 var(--ink), -2px 2px 0 var(--ink)" }}
          >
            青い鳥と7つの島
          </h1>
          <p className="mt-1 rounded-[16px] bg-[rgba(23,58,94,0.55)] px-3 py-1 text-xs font-extrabold text-[var(--paper)]">
            選択で結末が変わる、7つの島の冒険
          </p>
        </div>
      </div>
      <OneScreen.Fill scroll className="bg-[var(--paper)]">
        <div className="mx-auto flex w-full max-w-sm flex-col gap-3 px-4 py-5">
          {run && (
            <button type="button" onClick={onContinue} className={`${btnCoral} min-h-16 text-base`}>
              つづきから
              <span className="block text-xs font-bold opacity-90">
                {runIsland}つ目の島「{ISLANDS[runIsland]?.name}」・羽根{run.feathers}枚
              </span>
            </button>
          )}
          <button type="button" onClick={onNew} className={`${run ? btnPaper : btnCoral} min-h-16 text-base`}>
            {meta.clears > 0 ? `もう一度旅する（${meta.clears + 1}周目）` : "はじめから"}
            {meta.clears > 0 && (
              <span className="block text-xs font-bold opacity-75">
                図鑑と好感度ボーナスを引き継ぐ
              </span>
            )}
          </button>
          <button type="button" onClick={onGallery} className={`${btnPaper} min-h-14 text-base`}>
            エンディング図鑑（{unlockedCount} / 8）
          </button>
          <button type="button" onClick={onHowto} className={`${btnPaper} min-h-14 text-base`}>
            あそびかた
          </button>
          {meta.clears > 0 && (
            <p className="text-center text-xs font-bold opacity-70">
              クリア {meta.clears}回・集めた羽根 合計{meta.totalFeathers}枚
            </p>
          )}
        </div>
      </OneScreen.Fill>
    </OneScreen>
  );
}

function GalleryScreen({
  meta, onBack, onDetail,
}: {
  meta: Meta;
  onBack: () => void;
  onDetail: (id: EndingId) => void;
}) {
  return (
    <div className="min-h-dvh bg-[var(--sky)]">
      <SafeAreaTopScrim backgroundColor="var(--sky)" />
      <div className="mx-auto w-full max-w-xl px-4 pb-8">
        <div className="flex items-center gap-3 py-4">
          <button type="button" onClick={onBack} className={`${btnPaper} min-h-11 px-4 text-sm`}>
            ◀ 戻る
          </button>
          <h2 className="text-lg font-extrabold text-[var(--paper)]" style={{ textShadow: "2px 2px 0 var(--ink)" }}>
            エンディング図鑑
          </h2>
          <span className="ml-auto rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--sun)] px-3 py-1 text-sm font-extrabold">
            {ENDINGS.filter((e) => meta.endings[e.id]).length} / 8
          </span>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {ENDINGS.map((ending) => {
            const got = meta.endings[ending.id];
            return (
              <button
                key={ending.id}
                type="button"
                disabled={!got}
                onClick={() => onDetail(ending.id)}
                aria-label={got ? `エンディング「${ending.title}」の詳細` : `未発見のエンディング。ヒント：${ending.hint}`}
                className="rounded-[16px] border-[3px] border-[var(--ink)] p-4 text-left"
                style={{ background: got ? "var(--paper)" : "rgba(23,58,94,0.75)", color: got ? "var(--ink)" : "var(--paper)" }}
              >
                <span className="flex items-center justify-between">
                  <span className="text-xs font-extrabold">{ending.kind}</span>
                  <FeatherIcon size={26} dim={!got} />
                </span>
                <span className="mt-1 block text-base font-extrabold">
                  {got ? `「${ending.title}」` : "？？？"}
                </span>
                {got ? (
                  <span className="mt-1 block text-xs font-bold opacity-70">
                    {new Date(got.date).toLocaleDateString("ja-JP")} 到達・羽根{got.feathers}枚
                  </span>
                ) : (
                  <span className="mt-1 block text-xs font-bold leading-relaxed opacity-90">
                    ヒント：{ending.hint}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function EndingScreen({
  snap, page, onNextPage, unlockedCount, clears, onAgain, onGallery, onTitle,
}: {
  snap: EndingSnapshot;
  page: number;
  onNextPage: () => void;
  unlockedCount: number;
  clears: number;
  onAgain: () => void;
  onGallery: () => void;
  onTitle: () => void;
}) {
  const ending = ENDINGS.find((e) => e.id === snap.id) ?? ENDINGS[1];
  if (!ending) return null;
  const done = page >= ending.epilogue.length;
  return (
    <OneScreen maxWidth="42rem" className="bg-[var(--sky)]">
      <OneScreen.Fill className="relative overflow-hidden">
        <Scene island={7} joined={snap.joined} ending={snap.id} />
        <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-col items-center pt-safe text-center">
          <p className="mt-3 rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--sun)] px-3 py-0.5 text-xs font-extrabold">
            {ending.kind}
          </p>
          <h2
            className="mt-2 px-4 text-xl font-extrabold text-[var(--paper)]"
            style={{ textShadow: "3px 3px 0 var(--ink), -2px -2px 0 var(--ink), 2px -2px 0 var(--ink), -2px 2px 0 var(--ink)" }}
          >
            「{ending.title}」
          </h2>
        </div>
      </OneScreen.Fill>
      <div className="max-h-[64dvh] overflow-y-auto bg-[var(--paper)] px-4 pb-5 pt-4">
        {!done ? (
          <button
            type="button"
            aria-label="エピローグの続きへ"
            onClick={onNextPage}
            className="relative block min-h-24 w-full rounded-[16px] border-[3px] border-[var(--ink)] bg-[var(--paper)] p-4 text-left"
          >
            <span className="block text-base font-bold leading-relaxed">
              {ending.epilogue[page]}
            </span>
            <span className="anim-bob pointer-events-none absolute bottom-2 right-4 text-sm font-extrabold" aria-hidden="true">▼</span>
          </button>
        ) : (
          <div className="anim-rise mx-auto flex w-full max-w-sm flex-col gap-3">
            <div className="flex items-center justify-center gap-2" aria-label={`虹の羽根 ${snap.feathers}枚`}>
              {Array.from({ length: 7 }, (_, i) => (
                <FeatherIcon key={i} size={26} dim={i >= snap.feathers} />
              ))}
            </div>
            <p className="text-center text-sm font-extrabold">
              羽根 {snap.feathers} / 7枚・選択 {snap.choices}回・図鑑 {unlockedCount} / 8
            </p>
            {(Object.keys(COMPANIONS) as CompanionId[])
              .filter((c) => snap.joined.includes(c))
              .map((c) => (
                <div key={c} className="flex items-center justify-center gap-2">
                  <Character who={c} size={34} />
                  <span className="text-sm font-extrabold">{COMPANIONS[c].name}</span>
                  <HeartRow affection={snap.affection[c]} />
                </div>
              ))}
            <button type="button" onClick={onAgain} className={`${btnCoral} min-h-16 text-base`}>
              もう一度旅する（{clears + 1}周目）
              <span className="block text-xs font-bold opacity-90">
                違う選択で、違う結末へ。図鑑は引き継がれる
              </span>
            </button>
            <div className="flex gap-3">
              <button type="button" onClick={onGallery} className={`${btnPaper} min-h-14 flex-1 text-base`}>
                図鑑を見る
              </button>
              <button type="button" onClick={onTitle} className={`${btnPaper} min-h-14 flex-1 text-base`}>
                タイトルへ
              </button>
            </div>
          </div>
        )}
      </div>
    </OneScreen>
  );
}

function HistoryPanel({ run, onClose }: { run: RunState; onClose: () => void }) {
  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-center text-base font-extrabold">持ち物と選択の記録</h2>
      <section>
        <h3 className="mb-2 text-sm font-extrabold">虹の羽根 {run.feathers} / 7枚</h3>
        <div className="flex gap-1">
          {Array.from({ length: 7 }, (_, i) => (
            <FeatherIcon key={i} size={28} dim={i >= run.feathers} />
          ))}
        </div>
      </section>
      <section>
        <h3 className="mb-2 text-sm font-extrabold">仲間</h3>
        <div className="flex flex-col gap-2">
          {(Object.keys(COMPANIONS) as CompanionId[]).map((c) => (
            <div key={c} className="flex items-center gap-3">
              <Character who={c} size={44} />
              <div className="flex-1">
                <p className="text-sm font-extrabold">
                  {COMPANIONS[c].name}
                  {run.joined.includes(c) ? "" : "（一緒には旅していない）"}
                </p>
                <p className="text-xs font-bold opacity-65">{COMPANIONS[c].desc}</p>
              </div>
              <HeartRow affection={run.affection[c]} />
            </div>
          ))}
        </div>
      </section>
      <section>
        <h3 className="mb-2 text-sm font-extrabold">持ち物</h3>
        {run.items.length === 0 ? (
          <p className="text-sm font-bold opacity-65">まだ何も持っていない</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {run.items.map((item) => (
              <li key={item} className="text-sm font-bold">
                ・{ITEMS[item]?.name ?? item}
                <span className="block pl-4 text-xs opacity-65">{ITEMS[item]?.desc}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h3 className="mb-2 text-sm font-extrabold">選択の記録（{run.history.length}件）</h3>
        {run.history.length === 0 ? (
          <p className="text-sm font-bold opacity-65">まだ選択していない</p>
        ) : (
          <ol className="flex flex-col gap-1.5">
            {run.history.map((h, i) => (
              <li key={i} className="flex gap-2 text-sm font-bold">
                <span className="shrink-0 rounded-full border-[3px] border-[var(--ink)] bg-[var(--sun)] px-2 text-xs font-extrabold leading-5">
                  {h.island}島目
                </span>
                <span>{h.label}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
      <button type="button" onClick={onClose} className={`${btnCoral} min-h-14 text-base`}>
        閉じる
      </button>
    </div>
  );
}

function ConfirmPanel({
  text, okLabel, onOk, onCancel, error,
}: {
  text: string;
  okLabel: string;
  onOk: () => void;
  onCancel: () => void;
  error?: string;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-center text-base font-extrabold leading-relaxed">{text}</p>
      {error && (
        <p className="text-center text-sm font-bold text-[var(--coral)]" role="alert">{error}</p>
      )}
      <button type="button" onClick={onOk} className={`${btnCoral} min-h-14 text-base`}>
        {okLabel}
      </button>
      <button type="button" onClick={onCancel} className={`${btnPaper} min-h-14 text-base`}>
        やめておく
      </button>
    </div>
  );
}
