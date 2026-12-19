import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";

// 6色だけ
const C = {
  night: "#16283F",
  paper: "#FFF6E5",
  red: "#D93A2B",
  blue: "#3E8FE0",
  yellow: "#FFC53D",
  ink: "#22252A",
};
const FONT = "ui-rounded, 'Hiragino Maru Gothic ProN', 'M PLUS Rounded 1c', 'Yu Gothic', sans-serif";

const GAME_SEC = 60;
const BPM = 132;
const BEAT = 60 / BPM;
const TRAVEL = 1.6; // 音符が流れてくる時間
const PERFECT = 0.09;
const GOOD = 0.18;

type NoteType = "don" | "ka";
type Note = { t: number; type: NoteType; state: "wait" | "hit" | "miss"; climax: boolean };
type Rank = "S" | "A" | "B" | "C" | "D";

// 山場の小節範囲（カッとドンが交互に来る間違えやすい区間）
const CLIMAX_BARS: [number, number][] = [
  [9, 12],
  [22, 26],
];
const barStart = (bar: number) => (bar * 4 + 4) * BEAT; // 最初の1小節は入り待ち
const CLIMAX_ZONES = CLIMAX_BARS.map(([from, to]) => ({ start: barStart(from), end: barStart(to + 1) }));
const inClimax = (t: number) => CLIMAX_ZONES.some((z) => t >= z.start && t < z.end);

function buildChart(): Note[] {
  const D: NoteType = "don";
  const K: NoteType = "ka";
  const bars: [number, NoteType][][] = [];
  // 3波: 覚える → 山場1 → 緩んで休符 → 山場2 → 締め
  for (let bar = 0; bar < 33; bar++) {
    if (bar < 3) bars.push([[0, D], [2, D]]);
    else if (bar === 3) bars.push([[0, D], [2, D], [3, K]]);
    else if (bar < 8)
      bars.push(bar % 2 === 0 ? [[0, D], [1, D], [2, K], [3, D]] : [[0, D], [1.5, K], [2, D], [3, K]]);
    else if (bar === 8) bars.push([[0, D], [2, K]]); // 山場前の緩み
    else if (bar < 13)
      // 山場1: 交互が続く。開始の種類が小節ごとに変わる
      bars.push(
        bar % 2 === 1
          ? [[0, D], [0.5, K], [1, D], [2, K], [2.5, D], [3, K]]
          : [[0, K], [0.5, D], [1, K], [2, D], [2.5, K], [3, D]],
      );
    else if (bar < 17)
      bars.push(
        bar % 2 === 0
          ? [[0, D], [1, D], [1.5, K], [2, D], [3, K], [3.5, D]]
          : [[0, K], [1, D], [2, D], [2.5, K], [3, D]],
      );
    else if (bar === 17) bars.push([[0, D]]); // 休符の間（驚きの緩み）
    else if (bar < 22)
      bars.push(
        bar % 2 === 0
          ? [[0, D], [0.5, D], [1, K], [2, D], [2.5, K], [3, D]]
          : [[0, D], [1, K], [1.5, D], [2, K], [3, D], [3.5, D]],
      );
    else if (bar < 26)
      // 山場2: 8分で交互。間違えたらおてつき
      bars.push(
        bar % 2 === 0
          ? [[0, D], [0.5, K], [1, D], [1.5, K], [2, D], [2.5, K], [3, D]]
          : [[0, K], [0.5, D], [1, K], [1.5, D], [2, K], [2.5, D], [3, K]],
      );
    else if (bar === 26)
      // 交互と思わせて連打に変わる（パターン破り）
      bars.push([[0, D], [0.5, D], [1, D], [1.5, D], [2, K], [2.5, K], [3, K], [3.5, K]]);
    else if (bar < 31)
      bars.push(
        bar % 2 === 0
          ? [[0, D], [1, D], [1.5, K], [2, D], [3, K]]
          : [[0, K], [1, D], [2, D], [2.5, K], [3, D]],
      );
    else if (bar === 31)
      bars.push([[0, D], [0.5, K], [1, D], [1.5, K], [2, D], [2.5, K], [3, D], [3.5, D]]);
    else bars.push([[0, D]]);
  }
  const notes: Note[] = [];
  bars.forEach((pattern, bar) => {
    for (const [offset, type] of pattern) {
      const t = barStart(bar) + offset * BEAT;
      if (t < GAME_SEC - 0.5) notes.push({ t, type, state: "wait", climax: inClimax(t) });
    }
  });
  return notes.sort((a, b) => a.t - b.t);
}

// 称号: コンボを伸ばすほど上がり、盤面に残る。フルコンボが頂点
const TITLES: { combo: number; name: string }[] = [
  { combo: 20, name: "かけだし" },
  { combo: 50, name: "まつり男" },
  { combo: 90, name: "たいこ名人" },
  { combo: 130, name: "まつりの主役" },
];
function titleFor(maxCombo: number, fullCombo: boolean): string {
  if (fullCombo) return "たいこの神様";
  let name = "見習い";
  for (const t of TITLES) if (maxCombo >= t.combo) name = t.name;
  return name;
}

function judge(dtAbs: number): "perfect" | "good" | null {
  if (dtAbs <= PERFECT) return "perfect";
  if (dtAbs <= GOOD) return "good";
  return null;
}

function rankFor(perfect: number, good: number, total: number): Rank {
  const acc = total === 0 ? 0 : (perfect + good * 0.5) / total;
  if (acc >= 0.92) return "S";
  if (acc >= 0.8) return "A";
  if (acc >= 0.65) return "B";
  if (acc >= 0.45) return "C";
  return "D";
}

function selfTest(): boolean {
  const chart = buildChart();
  const checks = [
    judge(0) === "perfect",
    judge(0.12) === "good",
    judge(0.3) === null,
    rankFor(100, 0, 100) === "S",
    rankFor(0, 0, 100) === "D",
    chart.length > 80,
    chart.every((n, i) => i === 0 || (chart[i - 1]?.t ?? 0) <= n.t),
    chart.every((n) => n.t > 0 && n.t < GAME_SEC),
    chart.some((n) => n.type === "ka") && chart.some((n) => n.type === "don"),
    chart.some((n) => n.climax) && chart.some((n) => !n.climax),
    CLIMAX_ZONES.every((z) => z.start > 0 && z.end < GAME_SEC && z.start < z.end),
    titleFor(0, false) === "見習い",
    titleFor(50, false) === "まつり男",
    titleFor(10, true) === "たいこの神様",
  ];
  return checks.every(Boolean);
}

type GameState = {
  notes: Note[];
  score: number;
  combo: number;
  maxCombo: number;
  perfect: number;
  good: number;
  miss: number;
  gauge: number;
  feverUntil: number;
  popup: { text: string; color: string; at: number } | null;
  lastHit: { type: NoteType; at: number } | null;
  zones: { failed: boolean; done: boolean }[];
  climaxCleared: number;
  startedAt: number;
};

function freshGame(): GameState {
  return {
    notes: buildChart(),
    score: 0,
    combo: 0,
    maxCombo: 0,
    perfect: 0,
    good: 0,
    miss: 0,
    gauge: 0,
    feverUntil: -1,
    popup: null,
    lastHit: null,
    zones: CLIMAX_ZONES.map(() => ({ failed: false, done: false })),
    climaxCleared: 0,
    startedAt: performance.now(),
  };
}

export function App() {
  const [screen, setScreen] = useState<"title" | "play" | "result">("title");
  const [, setFrame] = useState(0);
  const [muted, setMuted] = useState(false);
  const [testOk] = useState(selfTest);
  const [savedBest, setSavedBest] = useState<{ score: number; updated: boolean } | null>(null);
  const [saveError, setSaveError] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reducedMotion] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const pausedAtRef = useRef<number | null>(null);
  const gameRef = useRef<GameState | null>(null);
  const audioRef = useRef<AudioContext | null>(null);
  const nextBeatRef = useRef(0);
  const savedRef = useRef(false);
  const lastSaveRef = useRef<{ score: number; rank: Rank; maxCombo: number } | null>(null);
  const lastTickRef = useRef<number | null>(null);
  const queryClient = useQueryClient();

  const best = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const save = useMutation({
    mutationFn: (args: { score: number; rank: Rank; maxCombo: number }) => api.saveScore(args),
    onSuccess: (data) => {
      setSaveError(false);
      setSavedBest({ score: data.best.score, updated: data.updated });
      queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: () => setSaveError(true),
  });

  const playSound = useCallback(
    (type: NoteType, when = 0, vol = 1, force = false) => {
      const ctx = audioRef.current;
      if (!ctx || (muted && !force)) return;
      const t = when || ctx.currentTime;
      if (type === "don") {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(165, t);
        osc.frequency.exponentialRampToValueAtTime(55, t + 0.22);
        gain.gain.setValueAtTime(0.55 * vol, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.3);
      } else {
        const len = Math.floor(ctx.sampleRate * 0.07);
        const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.value = 1900;
        filter.Q.value = 1.1;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.5 * vol, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
        src.connect(filter).connect(gain).connect(ctx.destination);
        src.start(t);
      }
    },
    [muted],
  );

  const ensureAudio = useCallback(() => {
    if (!audioRef.current) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AC) audioRef.current = new AC();
    }
    void audioRef.current?.resume();
  }, []);

  // タイトルでカッ／ドンを押すと音が聞ける（説明がボタンに見えるので実際に押せるように）
  const preview = useCallback(
    (type: NoteType) => {
      ensureAudio();
      if (muted) setMuted(false);
      playSound(type, 0, 1, true);
    },
    [ensureAudio, muted, playSound],
  );

  const start = useCallback(() => {
    ensureAudio();
    gameRef.current = freshGame();
    nextBeatRef.current = 0;
    savedRef.current = false;
    lastSaveRef.current = null;
    lastTickRef.current = null;
    pausedAtRef.current = null;
    setPaused(false);
    setSavedBest(null);
    setSaveError(false);
    setScreen("play");
  }, [ensureAudio]);

  const pauseGame = useCallback(() => {
    if (pausedAtRef.current !== null) return;
    pausedAtRef.current = performance.now();
    setPaused(true);
    void audioRef.current?.suspend();
  }, []);

  const resumeGame = useCallback(() => {
    const g = gameRef.current;
    if (g && pausedAtRef.current !== null) {
      g.startedAt += performance.now() - pausedAtRef.current;
    }
    pausedAtRef.current = null;
    lastTickRef.current = null;
    setPaused(false);
    ensureAudio();
  }, [ensureAudio]);

  const quitToTitle = useCallback(() => {
    pausedAtRef.current = null;
    setPaused(false);
    ensureAudio();
    setScreen("title");
  }, [ensureAudio]);

  // アプリを離れた／画面が消えたら自動で止める（戻った瞬間に全ミスにならないように）
  useEffect(() => {
    if (screen !== "play") return;
    const onVisibility = () => {
      if (document.hidden) pauseGame();
    };
    const onLeave = () => pauseGame();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onLeave);
    window.addEventListener("pagehide", onLeave);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onLeave);
      window.removeEventListener("pagehide", onLeave);
    };
  }, [screen, pauseGame]);

  const finish = useCallback(() => {
    const g = gameRef.current;
    setScreen("result");
    if (g && !savedRef.current) {
      savedRef.current = true;
      const args = {
        score: g.score,
        rank: rankFor(g.perfect, g.good, g.notes.length),
        maxCombo: g.maxCombo,
      };
      lastSaveRef.current = args;
      save.mutate(args);
    }
    // save は安定した参照として扱う
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const retrySave = () => {
    const args = lastSaveRef.current;
    if (!args || save.isPending) return;
    setSaveError(false);
    save.mutate(args);
  };

  const hit = useCallback(
    (type: NoteType) => {
      const g = gameRef.current;
      if (!g || screen !== "play" || pausedAtRef.current !== null) return;
      const now = (performance.now() - g.startedAt) / 1000;
      playSound(type);
      g.lastHit = { type, at: now };
      // 判定窓の中では押した種類の音符を優先する（密な場面で隣の音符に吸われないように）
      let target: Note | null = null;
      let bestDt = Infinity;
      let other: Note | null = null;
      for (const note of g.notes) {
        if (note.state !== "wait") continue;
        const dt = Math.abs(note.t - now);
        if (dt <= GOOD) {
          if (note.type === type && dt < bestDt) {
            bestDt = dt;
            target = note;
          } else if (note.type !== type && !other) {
            other = note;
          }
        }
        if (note.t - now > GOOD) break;
      }
      if (!target && other) {
        target = other;
        bestDt = Math.abs(other.t - now);
      }
      if (!target || judge(bestDt) === null) return; // 空振りは音だけ
      if (target.type !== type) {
        // 山場で間違えるとおてつき: ゲージが大きく減る（制限性）
        target.state = "miss";
        g.miss++;
        g.combo = 0;
        if (target.climax) {
          const zone = g.zones[CLIMAX_ZONES.findIndex((z) => target.t >= z.start && target.t < z.end)];
          if (zone) zone.failed = true;
          g.gauge = Math.max(0, g.gauge - 14);
          g.popup = { text: "おてつき！", color: C.red, at: now };
        } else {
          g.gauge = Math.max(0, g.gauge - 6);
          g.popup = { text: "はずれ", color: C.paper, at: now };
        }
        return;
      }
      const result = judge(bestDt);
      target.state = "hit";
      g.combo++;
      g.maxCombo = Math.max(g.maxCombo, g.combo);
      const fever = now < g.feverUntil;
      const base = result === "perfect" ? 300 : 100;
      g.score += (base + Math.min(g.combo, 50) * 2) * (fever ? 2 : 1);
      if (result === "perfect") {
        g.perfect++;
        g.gauge += 4;
        g.popup = { text: "ぴったり！", color: C.yellow, at: now };
      } else {
        g.good++;
        g.gauge += 2.5;
        g.popup = { text: "いいね", color: C.paper, at: now };
      }
      if (g.gauge >= 100 && !fever) {
        g.gauge = 0;
        g.feverUntil = now + 8;
        g.popup = { text: "フィーバー！", color: C.yellow, at: now };
      }
      const earned = TITLES.find((t) => t.combo === g.combo);
      if (earned) g.popup = { text: `称号「${earned.name}」`, color: C.yellow, at: now };
    },
    [playSound, screen],
  );

  useEffect(() => {
    if (screen !== "play" || paused) return;
    let raf = 0;
    const loop = () => {
      const g = gameRef.current;
      if (g) {
        let now = (performance.now() - g.startedAt) / 1000;
        // タブ非表示・スリープ等でフレームが大きく空いたら、その分は時計を止める
        if (lastTickRef.current !== null && now - lastTickRef.current > 1) {
          g.startedAt += (now - lastTickRef.current) * 1000;
          now = lastTickRef.current;
          nextBeatRef.current = Math.ceil(now / BEAT);
        }
        lastTickRef.current = now;
        for (const note of g.notes) {
          if (note.state === "wait" && now - note.t > GOOD) {
            note.state = "miss";
            g.miss++;
            g.combo = 0;
            g.gauge = Math.max(0, g.gauge - 6);
            if (note.climax) {
              const zone = g.zones[CLIMAX_ZONES.findIndex((z) => note.t >= z.start && note.t < z.end)];
              if (zone) zone.failed = true;
            }
            g.popup = { text: "はずれ", color: C.paper, at: now };
          }
          if (note.t - now > 1) break;
        }
        // 山場をノーミスで抜けたら突破ボーナス（結果が点数と称号に残る）
        CLIMAX_ZONES.forEach((z, i) => {
          const zone = g.zones[i];
          if (!zone || zone.done) return;
          if (now >= z.start && now < z.start + 0.1) {
            g.popup = { text: "山場！間違えるな", color: C.red, at: now };
          }
          if (now >= z.end + GOOD) {
            zone.done = true;
            if (!zone.failed) {
              g.climaxCleared++;
              g.score += 1000;
              g.gauge = Math.min(100, g.gauge + 30);
              g.popup = { text: "山場突破！+1000", color: C.yellow, at: now };
            }
          }
        });
        // 伴奏: 拍ごとに締太鼓、4拍ごとに低いドン
        const ctx = audioRef.current;
        if (ctx && !muted) {
          while (nextBeatRef.current * BEAT < now + 0.15) {
            const beat = nextBeatRef.current;
            const at = ctx.currentTime + Math.max(0, beat * BEAT - now);
            // 過ぎた拍は鳴らさない（止まっていた分が一気に鳴らないように）
            if (beat >= 4 && beat * BEAT >= now - 0.05) {
              if (beat % 4 === 0) playSound("don", at, 0.35);
              else playSound("ka", at, 0.16);
              // 山場は裏拍も鳴らして煽る
              if (inClimax(beat * BEAT)) playSound("ka", at + BEAT / 2, 0.12);
            }
            nextBeatRef.current++;
          }
        } else {
          nextBeatRef.current = Math.ceil(now / BEAT);
        }
        if (now >= GAME_SEC) {
          finish();
          return;
        }
      }
      setFrame((f) => f + 1);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [screen, paused, finish, muted, playSound]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      const btn = (e.target as HTMLElement | null)?.closest?.("button");
      const hitType = btn?.getAttribute("data-hit");
      if ((key === " " || key === "enter") && btn && !hitType) return; // ボタンの通常操作に任せる
      if (key === " " || key.startsWith("arrow")) e.preventDefault();
      if ((key === " " || key === "enter") && (hitType === "ka" || hitType === "don")) {
        e.preventDefault();
        if (screen === "play" && pausedAtRef.current === null) hit(hitType);
        return;
      }
      if (screen === "play") {
        if (key === "p" || key === "escape") {
          if (pausedAtRef.current !== null) resumeGame();
          else pauseGame();
          return;
        }
        if (pausedAtRef.current !== null) {
          if (key === "enter" || key === " ") resumeGame();
          return;
        }
        if (key === "f" || key === "d" || key === "arrowleft") hit("ka");
        if (key === "j" || key === "k" || key === " " || key === "arrowright") hit("don");
      } else if (key === "enter" || key === " ") {
        e.preventDefault();
        start();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [screen, hit, start, pauseGame, resumeGame]);

  const g = gameRef.current;
  const now =
    g && screen !== "title" ? ((pausedAtRef.current ?? performance.now()) - g.startedAt) / 1000 : 0;
  const fever = !!g && screen === "play" && now < g.feverUntil;
  const climaxNow = screen === "play" && inClimax(now);
  const fullCombo = !!g && g.miss === 0 && g.perfect + g.good === g.notes.length && g.notes.length > 0;
  const bestScore = savedBest?.score ?? best.data?.best?.score ?? null;

  return (
    <OneScreen
      maxWidth="430px"
      className="select-none overscroll-none px-4"
      onContextMenu={(e) => e.preventDefault()}
      style={{ backgroundColor: C.night, color: C.paper, fontFamily: FONT }}
    >
      <Lanterns fever={(fever || climaxNow) && !reducedMotion} />

        {screen === "title" && (
          <>
            <h1 className="mt-2 text-center text-5xl font-black tracking-wide [@media(max-height:640px)]:text-4xl">たいこたたき</h1>
            <p className="mt-2 text-center text-lg font-bold">カッとドン、山場で間違えるな</p>
            <OneScreen.Fill scroll>
              <div className="flex min-h-full flex-col">
              <div className="pointer-events-none flex min-h-[110px] flex-1 items-center justify-center">
                <BirdDrum hitType={null} hitAge={9} fever={false} bounce={0} />
              </div>
            <div className="mt-1 flex w-full items-stretch justify-center gap-3">
              <div className="flex flex-1 flex-col items-center gap-1">
                <NoteBall type="ka" size={44} />
                <button
                  type="button"
                  aria-label="カッの音を聞く"
                  onClick={() => preview("ka")}
                  className="w-full py-2 text-center text-2xl font-black active:translate-y-1"
                  style={{ backgroundColor: C.blue, borderRadius: 16 }}
                >
                  カッ
                </button>
                <p className="text-sm font-bold">青は左ボタン</p>
              </div>
              <div className="flex flex-1 flex-col items-center gap-1">
                <NoteBall type="don" size={44} />
                <button
                  type="button"
                  aria-label="ドンの音を聞く"
                  onClick={() => preview("don")}
                  className="w-full py-2 text-center text-2xl font-black active:translate-y-1"
                  style={{ backgroundColor: C.red, borderRadius: 16 }}
                >
                  ドン
                </button>
                <p className="text-sm font-bold">赤は右ボタン</p>
              </div>
            </div>
            <p className="mt-3 text-center text-base font-bold">わっかに重なった瞬間にたたく！60びょう</p>
            <p className="mt-1 text-center text-xs font-bold opacity-70">
              山場をノーミスで抜けると+1000。コンボで称号、フルコンボで神様。F＝カッ、J＝ドン
            </p>
            {bestScore !== null && (
              <p className="mt-2 text-center text-lg font-black" style={{ color: C.yellow }}>
                ベスト {bestScore.toLocaleString()} 点
                {best.data?.best ? `（ランク${best.data.best.rank}）` : ""}
              </p>
            )}
              </div>
            </OneScreen.Fill>
            <button
              type="button"
              onClick={start}
              className="mt-4 w-full py-4 text-3xl font-black active:translate-y-1"
              style={{ backgroundColor: C.yellow, color: C.ink, borderRadius: 20, boxShadow: `0 6px 0 ${C.red}` }}
            >
              スタート
            </button>
            <div className="flex w-full items-center justify-between pb-3 pt-4">
              <span className="text-xs font-bold opacity-70">じこテスト {testOk ? "○" : "×"}</span>
              <button
                type="button"
                aria-label={muted ? "音を出す" : "音を消す"}
                onClick={() => setMuted((m) => !m)}
                className="px-3 py-2 text-sm font-black"
                style={{ border: `3px solid ${C.paper}`, borderRadius: 999 }}
              >
                音 {muted ? "なし" : "あり"}
              </button>
            </div>
          </>
        )}

        {screen === "play" && g && (
          <>
            <div className="flex items-end justify-between">
              <div>
                <div className="text-sm font-black">てんすう</div>
                <div className="text-4xl font-black leading-none tabular-nums">{g.score.toLocaleString()}</div>
              </div>
              <div className="text-center">
                <div className="text-4xl font-black leading-none" style={{ color: C.yellow }}>
                  {g.combo >= 2 ? g.combo : " "}
                </div>
                <div
                  className="mt-1 inline-block px-2 py-0.5 text-sm font-black"
                  style={{ border: `3px solid ${C.yellow}`, color: C.yellow, borderRadius: 999 }}
                >
                  {titleFor(g.maxCombo, false)}
                </div>
              </div>
              <div className="text-right">
                <div className="text-sm font-black">のこり</div>
                <div className="text-4xl font-black leading-none tabular-nums">
                  {Math.max(0, Math.ceil(GAME_SEC - now))}
                </div>
              </div>
            </div>

            <div className="mt-2 h-3 w-full overflow-hidden" style={{ backgroundColor: C.ink, borderRadius: 999 }}>
              <div
                className="h-full"
                style={{
                  width: `${Math.max(0, 100 - (now / GAME_SEC) * 100)}%`,
                  backgroundColor: C.yellow,
                  borderRadius: 999,
                }}
              />
            </div>
            <div className="mt-2 flex items-center gap-2">
              <span className="text-sm font-black" style={{ color: fever ? C.yellow : C.paper }}>
                {fever ? "フィーバー中！点数2倍" : "フィーバー"}
              </span>
              <div className="h-3 flex-1 overflow-hidden" style={{ backgroundColor: C.ink, borderRadius: 999 }}>
                <div
                  className="h-full"
                  style={{
                    width: fever ? `${Math.max(0, ((g.feverUntil - now) / 8) * 100)}%` : `${Math.min(100, g.gauge)}%`,
                    backgroundColor: C.red,
                    borderRadius: 999,
                  }}
                />
              </div>
              <button
                type="button"
                aria-label="いったん止める"
                onClick={pauseGame}
                className="shrink-0 px-3 py-1.5 text-sm font-black active:translate-y-0.5"
                style={{ border: `3px solid ${C.paper}`, borderRadius: 999 }}
              >
                止める
              </button>
            </div>

            {/* 音符レーン */}
            <div
              className="pointer-events-none relative mt-3 h-24 w-full shrink-0 overflow-hidden"
              style={{
                backgroundColor: C.paper,
                borderRadius: 20,
                border: `5px solid ${fever ? C.yellow : climaxNow ? C.red : "transparent"}`,
              }}
            >
              {climaxNow && (
                <div
                  className="absolute right-2 top-1 px-2 py-0.5 text-sm font-black"
                  style={{ backgroundColor: C.red, color: C.paper, borderRadius: 999 }}
                >
                  山場
                </div>
              )}
              {now < BEAT * 4 && (
                <div
                  className="absolute left-1/2 top-1 -translate-x-1/2 text-2xl font-black"
                  style={{ color: C.ink }}
                >
                  よーい…
                </div>
              )}
              <div
                className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
                style={{
                  left: 58,
                  width: 62,
                  height: 62,
                  border: `6px solid ${C.ink}`,
                  borderRadius: "50%",
                }}
              />
              {g.lastHit && now - g.lastHit.at < 0.28 && (
                <div
                  className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
                  style={{
                    left: 58,
                    width: 62 + (now - g.lastHit.at) * 160,
                    height: 62 + (now - g.lastHit.at) * 160,
                    border: `5px solid ${g.lastHit.type === "don" ? C.red : C.blue}`,
                    borderRadius: "50%",
                    opacity: 1 - (now - g.lastHit.at) / 0.28,
                  }}
                />
              )}
              {g.notes.map((note, i) => {
                const dt = note.t - now;
                if (dt > TRAVEL || dt < -0.3 || note.state === "hit") return null;
                const frac = dt / TRAVEL;
                return (
                  <div
                    key={i}
                    className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
                    style={{
                      left: `calc(58px + ${frac} * (100% - 96px))`,
                      opacity: note.state === "miss" ? 0.25 : 1,
                    }}
                  >
                    <NoteBall type={note.type} size={52} />
                  </div>
                );
              })}
              {g.popup && now - g.popup.at < 0.55 && (
                <div
                  className="absolute left-1/2 top-1 -translate-x-1/2 text-2xl font-black"
                  style={{
                    color: g.popup.color === C.paper ? C.ink : g.popup.color,
                    transform: `translateX(-50%) scale(${1.25 - (now - g.popup.at) * 0.45})`,
                  }}
                >
                  {g.popup.text}
                </div>
              )}
            </div>

            <OneScreen.Fill>
              <div className="pointer-events-none flex h-full items-center justify-center">
                <BirdDrum
                  hitType={g.lastHit?.type ?? null}
                  hitAge={g.lastHit ? now - g.lastHit.at : 9}
                  fever={fever}
                  bounce={reducedMotion ? 0 : Math.abs(Math.sin((now / BEAT) * Math.PI))}
                />
              </div>
            </OneScreen.Fill>

            <div className="flex gap-3 pb-3">
              <button
                type="button"
                aria-label="カッ（青い音符）"
                data-hit="ka"
                onPointerDown={(e) => {
                  if (e.pointerType === "mouse" && e.button !== 0) return;
                  e.preventDefault();
                  hit("ka");
                }}
                className="flex-1 touch-none select-none py-6 [-webkit-touch-callout:none] text-4xl font-black active:translate-y-1"
                style={{ backgroundColor: C.blue, borderRadius: 24, boxShadow: `0 7px 0 ${C.ink}` }}
              >
                カッ
              </button>
              <button
                type="button"
                aria-label="ドン（赤い音符）"
                data-hit="don"
                onPointerDown={(e) => {
                  if (e.pointerType === "mouse" && e.button !== 0) return;
                  e.preventDefault();
                  hit("don");
                }}
                className="flex-1 touch-none select-none py-6 [-webkit-touch-callout:none] text-4xl font-black active:translate-y-1"
                style={{ backgroundColor: C.red, borderRadius: 24, boxShadow: `0 7px 0 ${C.ink}` }}
              >
                ドン
              </button>
            </div>

            {paused && (
              <div
                className="fixed inset-0 z-10 flex flex-col items-center justify-center gap-3 px-6 pb-safe"
                style={{ backgroundColor: "rgba(22,40,63,0.94)" }}
                role="dialog"
                aria-label="いったん休憩"
              >
                <p className="text-3xl font-black">いったん休憩</p>
                <button
                  type="button"
                  onClick={resumeGame}
                  className="w-full max-w-[320px] py-4 text-3xl font-black active:translate-y-1"
                  style={{ backgroundColor: C.yellow, color: C.ink, borderRadius: 20, boxShadow: `0 6px 0 ${C.red}` }}
                >
                  つづける
                </button>
                <button
                  type="button"
                  aria-label={muted ? "音を出す" : "音を消す"}
                  onClick={() => setMuted((m) => !m)}
                  className="w-full max-w-[320px] py-3 text-xl font-black active:translate-y-1"
                  style={{ border: `4px solid ${C.paper}`, borderRadius: 20 }}
                >
                  音 {muted ? "なし" : "あり"}
                </button>
                <button
                  type="button"
                  onClick={quitToTitle}
                  className="w-full max-w-[320px] py-3 text-xl font-black active:translate-y-1"
                  style={{ border: `4px solid ${C.paper}`, borderRadius: 20 }}
                >
                  やめてタイトルへ
                </button>
              </div>
            )}
          </>
        )}

        {screen === "result" && g && (
          <>
            <OneScreen.Fill scroll>
              <div className="flex flex-col items-center">
                <p className="mt-2 text-2xl font-black">おわり！</p>
                <div
                  className="mt-3 flex items-center justify-center"
                  style={{
                    width: "min(150px, 36vw)",
                    height: "min(150px, 36vw)",
                    borderRadius: "50%",
                    backgroundColor: C.yellow,
                    border: `8px solid ${C.red}`,
                  }}
                >
              <span className="text-8xl font-black leading-none" style={{ color: C.ink }}>
                {rankFor(g.perfect, g.good, g.notes.length)}
              </span>
            </div>
            <p className="mt-3 text-lg font-black">ランク</p>
            <p className="text-3xl font-black" style={{ color: C.yellow }}>
              称号「{titleFor(g.maxCombo, fullCombo)}」
            </p>
            {fullCombo && (
              <p className="mt-1 text-2xl font-black" style={{ color: C.yellow }}>
                フルコンボ！
              </p>
            )}
            <p className="mt-1 text-base font-bold">山場突破 {g.climaxCleared}／{CLIMAX_ZONES.length}</p>
            <p className="text-5xl font-black tabular-nums">{g.score.toLocaleString()} 点</p>
            {savedBest?.updated && g.score > 0 && (
              <p className="mt-1 text-xl font-black" style={{ color: C.yellow }}>
                ベスト更新！
              </p>
            )}
            {bestScore !== null && !savedBest?.updated && (
              <p className="mt-1 text-base font-bold">ベスト {bestScore.toLocaleString()} 点</p>
            )}
            {saveError && (
              <div className="mt-2 flex flex-wrap items-center justify-center gap-3">
                <p className="text-base font-bold" style={{ color: C.yellow }}>
                  ベストを保存できませんでした
                </p>
                <button
                  type="button"
                  onClick={retrySave}
                  disabled={save.isPending}
                  className="px-4 py-2 text-base font-black active:translate-y-0.5 disabled:opacity-60"
                  style={{ border: `3px solid ${C.yellow}`, color: C.yellow, borderRadius: 999 }}
                >
                  {save.isPending ? "保存中…" : "もう一度保存"}
                </button>
              </div>
            )}
            <div className="mt-4 grid w-full grid-cols-2 gap-3 text-center">
              <Stat label="ぴったり" value={`${g.perfect}`} color={C.yellow} />
              <Stat label="いいね" value={`${g.good}`} color={C.paper} />
              <Stat label="はずれ" value={`${g.miss}`} color={C.paper} />
              <Stat label="さいだいコンボ" value={`${g.maxCombo}`} color={C.yellow} />
            </div>
              </div>
            </OneScreen.Fill>
            <button
              type="button"
              onClick={start}
              className="mt-4 w-full py-4 text-3xl font-black active:translate-y-1"
              style={{ backgroundColor: C.yellow, color: C.ink, borderRadius: 20, boxShadow: `0 6px 0 ${C.red}` }}
            >
              もういちど
            </button>
            <button
              type="button"
              onClick={() => setScreen("title")}
              className="mb-3 mt-3 w-full py-3 text-xl font-black active:translate-y-1"
              style={{ border: `4px solid ${C.paper}`, borderRadius: 20 }}
            >
              タイトルへ
            </button>
          </>
        )}
    </OneScreen>
  );
}

function Stat({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <div className="py-3" style={{ backgroundColor: C.ink, borderRadius: 16 }}>
      <div className="text-sm font-black">{label}</div>
      <div className="text-3xl font-black tabular-nums" style={{ color }}>
        {value}
      </div>
    </div>
  );
}

function NoteBall({ type, size }: { type: NoteType; size: number }) {
  return (
    <div
      aria-hidden
      className="flex items-center justify-center font-black"
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        backgroundColor: type === "don" ? C.red : C.blue,
        border: `${Math.max(3, size / 11)}px solid ${C.paper}`,
        outline: `${Math.max(2, size / 16)}px solid ${C.ink}`,
        color: C.paper,
        fontSize: size * 0.34,
        lineHeight: 1,
      }}
    >
      {type === "don" ? "ド" : "カ"}
    </div>
  );
}

function Lanterns({ fever }: { fever: boolean }) {
  return (
    <div aria-hidden className="pointer-events-none flex justify-between px-1 pt-2 [@media(max-height:640px)]:hidden">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="flex flex-col items-center">
          <div style={{ width: 3, height: 10, backgroundColor: C.ink }} />
          <div
            style={{
              width: 34,
              height: 42,
              borderRadius: "50%",
              backgroundColor: i % 2 === 0 ? C.yellow : C.red,
              border: `3px solid ${C.ink}`,
              transform: fever ? `translateY(${i % 2 === 0 ? -3 : 3}px)` : undefined,
              transition: "transform 120ms",
            }}
          />
        </div>
      ))}
    </div>
  );
}

function BirdDrum({
  hitType,
  hitAge,
  fever,
  bounce,
}: {
  hitType: NoteType | null;
  hitAge: number;
  fever: boolean;
  bounce: number;
}) {
  const striking = hitAge < 0.16;
  const leftStick = striking && hitType === "ka" ? 38 : -18 - bounce * 14;
  const rightStick = striking && hitType === "don" ? -38 : 18 + bounce * 14;
  const drumScale = striking && hitType === "don" ? 1.06 : 1;
  return (
    <svg viewBox="0 0 320 240" className="h-full w-full max-w-[340px]" role="img" aria-label="太鼓をたたく青い鳥">
      {/* 鳥 */}
      <g transform={`translate(0 ${-bounce * (fever ? 10 : 5)})`}>
        <ellipse cx="160" cy="60" rx="52" ry="46" fill={C.blue} stroke={C.ink} strokeWidth="5" />
        <ellipse cx="160" cy="80" rx="28" ry="24" fill={C.paper} />
        {/* はちまき */}
        <path d="M110 42 Q160 22 210 42 L210 56 Q160 38 110 56 Z" fill={C.red} stroke={C.ink} strokeWidth="4" />
        <circle cx="212" cy="44" r="8" fill={C.red} stroke={C.ink} strokeWidth="4" />
        <path d="M218 50 L238 72 L224 76 L212 58 Z" fill={C.red} stroke={C.ink} strokeWidth="4" />
        {/* 目・くちばし・ほっぺ */}
        <circle cx="142" cy="66" r="6" fill={C.ink} />
        <circle cx="178" cy="66" r="6" fill={C.ink} />
        <path d="M150 76 L170 76 L160 88 Z" fill={C.yellow} stroke={C.ink} strokeWidth="3" />
        <circle cx="124" cy="78" r="8" fill={C.red} opacity="0.55" />
        <circle cx="196" cy="78" r="8" fill={C.red} opacity="0.55" />
        {/* 羽とバチ */}
        <g transform={`rotate(${leftStick} 112 82)`}>
          <ellipse cx="104" cy="88" rx="20" ry="13" fill={C.blue} stroke={C.ink} strokeWidth="4" />
          <rect x="66" y="38" width="9" height="58" rx="4.5" fill={C.yellow} stroke={C.ink} strokeWidth="3.5" transform="rotate(24 70 66)" />
        </g>
        <g transform={`rotate(${rightStick} 208 82)`}>
          <ellipse cx="216" cy="88" rx="20" ry="13" fill={C.blue} stroke={C.ink} strokeWidth="4" />
          <rect x="245" y="38" width="9" height="58" rx="4.5" fill={C.yellow} stroke={C.ink} strokeWidth="3.5" transform="rotate(-24 250 66)" />
        </g>
      </g>
      {/* 太鼓の台 */}
      <path d="M96 234 L128 200 L146 200 L128 234 Z" fill={C.ink} />
      <path d="M224 234 L192 200 L174 200 L192 234 Z" fill={C.ink} />
      {/* 太鼓 */}
      <g transform={`translate(160 182) scale(${drumScale}) translate(-160 -182)`}>
        <path d="M84 146 L236 146 L224 218 L96 218 Z" fill={C.red} stroke={C.ink} strokeWidth="5" />
        <circle cx="160" cy="152" r="44" fill={C.paper} stroke={C.ink} strokeWidth="5" />
        <circle cx="160" cy="152" r="13" fill={C.ink} />
        <circle cx="160" cy="125" r="7" fill={C.ink} />
        <circle cx="137" cy="166" r="7" fill={C.ink} />
        <circle cx="183" cy="166" r="7" fill={C.ink} />
        <circle cx="104" cy="182" r="5" fill={C.yellow} />
        <circle cx="216" cy="182" r="5" fill={C.yellow} />
        <circle cx="160" cy="205" r="5" fill={C.yellow} />
      </g>
    </svg>
  );
}
