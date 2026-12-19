import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";

/* ---------- ゲームの数値（自己テストでも使う） ---------- */
const DURATION = 60;
const JUMP_TIME = 0.4;
const JUMP_HEIGHT = 96;
const FEVER_COMBO = 10;
/* 二重跳び：空中でもう1回タップで賭ける。体力は有限で、ぴったり跳ぶと少し戻る */
export const DOUBLE_COST = 22;
const DOUBLE_JUMP_TIME = 0.78;
const DOUBLE_HEIGHT = 132;
const DOUBLE_ROPE_PERIOD = 0.34;
const TIRED_STAMINA = 15;

export function staminaAfter(stamina: number, delta: number): number {
  return Math.min(100, Math.max(0, stamina + delta));
}
export function canDouble(stamina: number): boolean {
  return stamina >= DOUBLE_COST;
}

/* 称号は通算の二重跳び回数で育つ */
export function titleFor(totalDoubles: number): string {
  if (totalDoubles >= 25) return "伝説の二重跳び";
  if (totalDoubles >= 15) return "縄の王者";
  if (totalDoubles >= 10) return "二重跳び名人";
  if (totalDoubles >= 6) return "二重跳び職人";
  if (totalDoubles >= 3) return "二重跳び見習い";
  if (totalDoubles >= 1) return "二重の芽";
  return "ふつうの鳥";
}

export function periodAt(elapsed: number): number {
  const t = Math.min(1, Math.max(0, elapsed / DURATION));
  return 1.15 - 0.53 * t; // 1.15秒 → 0.62秒
}

export function jumpHeight(u: number, max: number = JUMP_HEIGHT): number {
  if (u <= 0 || u >= 1) return 0;
  return 4 * max * u * (1 - u);
}

export type Judge = "perfect" | "good" | "ok" | "miss";
export function judge(height: number): Judge {
  if (height >= 72) return "perfect";
  if (height >= 45) return "good";
  if (height >= 20) return "ok";
  return "miss";
}

/* 空中・つまずき中に押したタップを、着地直後にジャンプへつなげる猶予 */
export const BUFFER_WINDOW = 0.18;
export function bufferFresh(tapAt: number, now: number): boolean {
  return tapAt > 0 && now - tapAt <= BUFFER_WINDOW;
}

export function pointsFor(j: Judge, combo: number): number {
  const base = j === "perfect" ? 150 : j === "good" ? 100 : j === "ok" ? 60 : 0;
  return combo >= FEVER_COMBO ? base * 2 : base;
}

/* やすんでいる間はタイマーも縄も進まない */
export function isFrozen(screen: string, paused: boolean): boolean {
  return screen === "playing" && paused;
}

export type Rank = "S" | "A" | "B" | "C" | "D";
export function rankFor(score: number): Rank {
  if (score >= 9000) return "S";
  if (score >= 7000) return "A";
  if (score >= 4800) return "B";
  if (score >= 2400) return "C";
  return "D";
}

function runSelfTest(): { label: string; ok: boolean }[] {
  let crossings = 0;
  let phi = 0.7;
  for (let i = 0; i < 3750; i++) {
    const prev = phi;
    phi += 0.016 / periodAt(i * 0.016);
    if (phi >= 1) phi -= 1;
    if (prev < 0.5 && phi >= 0.5) crossings++;
  }
  return [
    { label: "縄はだんだん速くなる", ok: periodAt(0) > periodAt(30) && periodAt(30) > periodAt(60) },
    { label: "ジャンプは真ん中で一番高い", ok: jumpHeight(0.5) === JUMP_HEIGHT && jumpHeight(0) === 0 && jumpHeight(1) === 0 },
    { label: "高いほど良い判定になる", ok: judge(90) === "perfect" && judge(55) === "good" && judge(30) === "ok" && judge(5) === "miss" },
    { label: "フィーバー中は点が2倍", ok: pointsFor("perfect", FEVER_COMBO) === pointsFor("perfect", 0) * 2 },
    { label: "ランクは S〜D の順", ok: rankFor(9500) === "S" && rankFor(7500) === "A" && rankFor(5000) === "B" && rankFor(2600) === "C" && rankFor(100) === "D" },
    { label: "体力が足りないと二重跳びできない", ok: canDouble(DOUBLE_COST) && !canDouble(DOUBLE_COST - 1) },
    { label: "体力は 0〜100 のあいだ", ok: staminaAfter(95, 20) === 100 && staminaAfter(5, -20) === 0 },
    { label: "二重跳びは高く長く跳ぶ", ok: jumpHeight(0.5, DOUBLE_HEIGHT) > jumpHeight(0.5) && DOUBLE_JUMP_TIME > JUMP_TIME },
    { label: "称号は回数で育つ", ok: titleFor(0) === "ふつうの鳥" && titleFor(1) === "二重の芽" && titleFor(10) === "二重跳び名人" && titleFor(25) === "伝説の二重跳び" },
    { label: "60秒で縄が足元を何度も通る", ok: crossings >= 55 && crossings <= 85 },
    { label: "早めに押しても次のジャンプにつながる", ok: bufferFresh(1, 1.1) && !bufferFresh(1, 1.5) && !bufferFresh(0, 1) },
    { label: "やすんでいる間は時間が進まない", ok: isFrozen("playing", true) && !isFrozen("playing", false) && !isFrozen("title", true) },
  ];
}

/* ---------- 状態 ---------- */
type Screen = "title" | "playing" | "result";
interface Popup { id: number; text: string; color: string; born: number; big: boolean }
interface Game {
  phi: number;
  jumpT: number | null;
  stumble: number;
  elapsed: number;
  score: number;
  combo: number;
  maxCombo: number;
  jumps: number;
  perfects: number;
  misses: number;
  toast: string;
  toastUntil: number;
  popups: Popup[];
  speedStage: number;
  finished: boolean;
  bufferedTap: number; // 空中・つまずき中に押された時刻（clock基準、0=なし）
  stamina: number;
  doubles: number; // このプレイで成功した二重跳び（地面に★が残る）
  doubleActive: boolean;
  jumpDur: number;
  jumpMax: number;
  jumpCrossings: number;
  landAt: number;
  tiredAt: number;
  lastSpurt: boolean;
}
const freshGame = (): Game => ({
  phi: 0.6, jumpT: null, stumble: 0, elapsed: 0, score: 0, combo: 0,
  maxCombo: 0, jumps: 0, perfects: 0, misses: 0, toast: "", toastUntil: 0,
  popups: [], speedStage: 0, finished: false, bufferedTap: 0,
  stamina: 100, doubles: 0, doubleActive: false, jumpDur: JUMP_TIME,
  jumpMax: JUMP_HEIGHT, jumpCrossings: 0, landAt: -9, tiredAt: -9, lastSpurt: false,
});

/* ふつうのジャンプ開始（体力を少し使う。疲れていると低く跳ぶ） */
function beginJump(s: Game) {
  s.jumpT = 0;
  s.jumpDur = JUMP_TIME;
  s.jumpMax = s.stamina < TIRED_STAMINA ? 78 : JUMP_HEIGHT;
  s.jumpCrossings = 0;
  s.doubleActive = false;
  s.stamina = staminaAfter(s.stamina, -2);
}

const INK = "#20303c";
const BLUE = "#2e9bd6";
const RED = "#ff6b5a";
const YELLOW = "#ffc53d";
const WHITE = "#ffffff";

export function App() {
  const queryClient = useQueryClient();
  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const [screen, setScreen] = useState<Screen>("title");
  const [paused, setPaused] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [isNewBest, setIsNewBest] = useState(false);
  const [savedTotalDoubles, setSavedTotalDoubles] = useState<number | null>(null);
  const [soundOn, setSoundOn] = useState(true);
  const [showTest, setShowTest] = useState(false);
  const [, setFrame] = useState(0);

  const g = useRef<Game>(freshGame());
  const clock = useRef(0);
  const screenRef = useRef<Screen>("title");
  screenRef.current = screen;
  const pausedRef = useRef(false);
  pausedRef.current = paused;
  const lastSaveRef = useRef<{ score: number; jumps: number; maxCombo: number; rank: Rank; doubles: number } | null>(null);
  const soundRef = useRef(true);
  soundRef.current = soundOn;
  const audioRef = useRef<AudioContext | null>(null);
  const popupId = useRef(0);
  const resultAt = useRef(0);

  const saveScore = useMutation({
    mutationFn: (args: { score: number; jumps: number; maxCombo: number; rank: Rank; doubles: number }) =>
      api.saveScore(args),
    onSuccess: (data, variables) => {
      // 次のプレイに進んでいたら、前の結果の表示は書き換えない
      if (screenRef.current === "result" && lastSaveRef.current?.score === variables.score) {
        setIsNewBest(data.isNewBest);
        setSavedTotalDoubles(data.totalDoubles);
        setSaveFailed(false);
      }
      void queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: (_error, variables) => {
      if (screenRef.current === "result" && lastSaveRef.current?.score === variables.score) {
        setSaveFailed(true);
      }
    },
  });
  const saveRef = useRef(saveScore.mutate);
  saveRef.current = saveScore.mutate;

  const beep = useCallback((freq: number, dur: number, type: OscillatorType, slideTo?: number, delay = 0) => {
    if (!soundRef.current) return;
    try {
      audioRef.current ??= new AudioContext();
      const ctx = audioRef.current;
      if (ctx.state === "suspended") void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t0 = ctx.currentTime + delay;
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
      gain.gain.setValueAtTime(0.12, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur);
    } catch {
      /* 音が出なくてもゲームは続く */
    }
  }, []);

  const popup = useCallback((text: string, color: string, big = false) => {
    popupId.current += 1;
    g.current.popups = [
      ...g.current.popups.slice(-3),
      { id: popupId.current, text, color, born: clock.current, big },
    ];
  }, []);

  const doJump = useCallback(() => {
    const s = g.current;
    if (screenRef.current !== "playing" || s.finished || pausedRef.current) return;
    if (s.stumble > 0) {
      s.bufferedTap = clock.current;
      return;
    }
    if (s.jumpT !== null) {
      // 空中で縄がまだ足元を通っていない：もう1回タップ＝二重跳びに賭ける
      if (!s.doubleActive && s.jumpCrossings === 0 && s.jumpT < 0.72) {
        if (canDouble(s.stamina)) {
          s.stamina = staminaAfter(s.stamina, -DOUBLE_COST);
          s.doubleActive = true;
          s.jumpDur = DOUBLE_JUMP_TIME;
          s.jumpMax = DOUBLE_HEIGHT;
          s.jumpT = 0.18; // ぐっと持ち上がって回る
          popup("二重跳び！", RED, true);
          beep(660, 0.1, "triangle", 990);
          beep(990, 0.12, "triangle", 1320, 0.08);
          try { navigator.vibrate?.(15); } catch { /* 振動なしでも続く */ }
        } else if (clock.current - s.tiredAt > 0.9) {
          s.tiredAt = clock.current;
          popup("つかれた…", INK);
          beep(220, 0.15, "sine", 160);
        }
        return;
      }
      // 縄を通ったあとのタップは捨てず、着地直後の次のジャンプにつなげる
      s.bufferedTap = clock.current;
      return;
    }
    beginJump(s);
    beep(420, 0.14, "sine", 760);
  }, [beep, popup]);

  const pauseGame = useCallback(() => {
    if (screenRef.current !== "playing" || g.current.finished) return;
    g.current.bufferedTap = 0; // 休む直前のタップで再開直後に跳ばない
    setPaused(true);
  }, []);

  const resumeGame = useCallback(() => setPaused(false), []);

  const toTitle = useCallback(() => {
    setPaused(false);
    setSaveFailed(false);
    g.current = freshGame();
    setScreen("title");
  }, []);

  /* タブが隠れたら自動でやすむ（戻ってきたときに縄が進んでいない） */
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) pauseGame();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [pauseGame]);

  const start = useCallback(() => {
    g.current = freshGame();
    setPaused(false);
    setSaveFailed(false);
    setIsNewBest(false);
    setSavedTotalDoubles(null);
    setShowTest(false);
    setScreen("playing");
    g.current.toast = "いくよ！";
    g.current.toastUntil = clock.current + 0.9;
    beep(660, 0.12, "triangle");
    beep(990, 0.16, "triangle", undefined, 0.12);
  }, [beep]);

  /* ---------- メインループ ---------- */
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const s = g.current;
      const scr = screenRef.current;
      if (isFrozen(scr, pausedRef.current)) {
        setFrame((f) => f + 1);
        return;
      }
      clock.current += dt;

      // ジャンプ進行（タイトルでも鳥は跳ぶ）
      if (s.jumpT !== null) {
        s.jumpT += dt / s.jumpDur;
        if (s.jumpT >= 1) {
          s.jumpT = null;
          s.doubleActive = false;
          s.jumpCrossings = 0;
          s.landAt = clock.current;
          // 着地直前に押されていたら、そのまま次のジャンプへ
          if (scr === "playing" && !s.finished && s.stumble <= 0 && bufferFresh(s.bufferedTap, clock.current)) {
            s.bufferedTap = 0;
            beginJump(s);
            beep(420, 0.14, "sine", 760);
          }
        }
      }
      s.popups = s.popups.filter((p) => clock.current - p.born < 0.85);

      if (scr === "title" || scr === "result") {
        const prev = s.phi;
        s.phi += dt / 1.15;
        if (s.phi >= 1) s.phi -= 1;
        if (prev < 0.33 && s.phi >= 0.33 && s.jumpT === null) {
          s.jumpT = 0;
          s.jumpDur = JUMP_TIME;
          s.jumpMax = JUMP_HEIGHT;
          s.doubleActive = false;
        }
      } else if (scr === "playing" && !s.finished) {
        s.elapsed += dt;

        const stage = s.elapsed >= 40 ? 2 : s.elapsed >= 20 ? 1 : 0;
        if (stage > s.speedStage) {
          s.speedStage = stage;
          s.toast = stage === 1 ? "はやくなるよ！" : "もっとはやい！";
          s.toastUntil = clock.current + 1.1;
          beep(880, 0.12, "triangle");
          beep(1174, 0.14, "triangle", undefined, 0.1);
        }

        if (!s.lastSpurt && s.elapsed >= 50) {
          s.lastSpurt = true;
          s.stamina = staminaAfter(s.stamina, 20);
          s.toast = "ラスト！ 体力回復";
          s.toastUntil = clock.current + 1.2;
          beep(1046, 0.12, "triangle");
          beep(1568, 0.18, "triangle", undefined, 0.1);
        }

        if (s.stumble > 0) {
          s.stumble -= dt;
          if (s.stumble <= 0) {
            s.phi = 0.85; // 後ろから回し直す
            s.bufferedTap = 0;
          }
        } else {
          const prev = s.phi;
          s.phi += dt / (s.doubleActive ? DOUBLE_ROPE_PERIOD : periodAt(s.elapsed));
          if (s.phi >= 1) s.phi -= 1;
          // 縄が足元を通る瞬間（phi = 0.5）
          if (prev < 0.5 && s.phi >= 0.5) {
            const h = s.jumpT === null ? 0 : jumpHeight(s.jumpT, s.jumpMax);
            const j = judge(h);
            if (s.jumpT !== null) s.jumpCrossings += 1;
            if (j === "miss") {
              s.combo = 0;
              s.misses += 1;
              s.stumble = 0.75;
              s.phi = 0.5;
              s.jumpT = null;
              s.doubleActive = false;
              s.jumpCrossings = 0;
              s.bufferedTap = 0;
              s.stamina = staminaAfter(s.stamina, 12); // ひっかかって休むと少し戻る
              popup("ひっかかった！", RED, true);
              beep(160, 0.25, "square", 70);
              try { navigator.vibrate?.(60); } catch { /* 振動なしでも続く */ }
            } else {
              s.combo += 1;
              s.maxCombo = Math.max(s.maxCombo, s.combo);
              s.jumps += 1;
              if (j === "perfect") s.perfects += 1;
              const pts = pointsFor(j, s.combo) * (s.doubleActive ? 2 : 1);
              s.score += pts;
              // 体力が戻るのは通常ジャンプの「ぴったり」だけ。二重跳び中は戻らない
              if (!s.doubleActive) {
                s.stamina = staminaAfter(s.stamina, j === "perfect" ? 7 : j === "good" ? 3 : 1);
              }
              const doubleDone = s.doubleActive && s.jumpCrossings >= 2;
              if (doubleDone) {
                s.doubles += 1; // 地面に★が残る
                s.doubleActive = false;
                try { navigator.vibrate?.(30); } catch { /* 振動なしでも続く */ }
              }
              if (s.combo === FEVER_COMBO) {
                s.toast = "フィーバー！ 点が2倍";
                s.toastUntil = clock.current + 1.3;
                beep(784, 0.1, "triangle");
                beep(988, 0.1, "triangle", undefined, 0.09);
                beep(1318, 0.18, "triangle", undefined, 0.18);
              }
              popup(
                doubleDone
                  ? `二重成功！ +${pts}`
                  : j === "perfect" ? `ぴったり！ +${pts}` : j === "good" ? `いいね！ +${pts}` : `セーフ +${pts}`,
                doubleDone || j === "perfect" ? RED : INK,
                doubleDone || j === "perfect",
              );
              beep(doubleDone ? 1568 : j === "perfect" ? 1318 : 1046, 0.1, "sine");
            }
          }
        }

        if (s.elapsed >= DURATION) {
          s.finished = true;
          s.elapsed = DURATION;
          resultAt.current = clock.current;
          setScreen("result");
          const saveArgs = {
            score: s.score,
            jumps: s.jumps,
            maxCombo: s.maxCombo,
            rank: rankFor(s.score),
            doubles: s.doubles,
          };
          lastSaveRef.current = saveArgs;
          saveRef.current(saveArgs);
          beep(784, 0.14, "triangle");
          beep(988, 0.14, "triangle", undefined, 0.13);
          beep(1318, 0.3, "triangle", undefined, 0.26);
        }
      }
      setFrame((f) => f + 1);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [beep, popup]);

  /* ---------- キーボード ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" && e.code !== "ArrowUp" && e.code !== "Enter") return;
      if (screenRef.current === "playing") {
        e.preventDefault();
        if (e.repeat) return;
        if (pausedRef.current) resumeGame();
        else doJump();
        return;
      }
      // ボタンにフォーカスがあるときは、そのボタンの操作を優先する
      if (e.target instanceof HTMLElement && e.target.closest("button")) return;
      e.preventDefault();
      if (e.repeat) return;
      // 結果画面が出た直後の連打で飛ばしてしまわないよう少し待つ
      if (screenRef.current !== "result" || clock.current - resultAt.current > 0.8) start();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doJump, start, resumeGame]);

  const s = g.current;
  const fever = screen === "playing" && s.combo >= FEVER_COMBO;
  const remain = Math.max(0, Math.ceil(DURATION - s.elapsed));
  const best = bestQuery.data?.best ?? null;
  const totalDoubles = savedTotalDoubles ?? bestQuery.data?.totalDoubles ?? 0;
  const wave = screen === "title" ? 0 : s.speedStage;
  const sky = ["#cdeffa", "#b8e2ff", "#ffd9b8"][wave] ?? "#cdeffa";
  const canBetNow =
    screen === "playing" && s.jumpT !== null && !s.doubleActive &&
    s.jumpCrossings === 0 && canDouble(s.stamina);
  const rank = rankFor(s.score);
  const testResults = showTest ? runSelfTest() : [];

  return (
    <div
      className="mx-auto flex h-dvh w-full max-w-[430px] flex-col overflow-hidden transition-colors duration-1000"
      style={{ backgroundColor: sky }}
    >
      <SafeAreaTopScrim backgroundColor={sky} />

      {/* 上部（プレイ中はここを押しても跳ぶ） */}
      <header
        className="touch-none px-4 pt-3"
        onPointerDown={() => {
          if (screen === "playing") doJump();
        }}
      >
        {screen === "title" ? (
          <div className="text-center">
            <h1 className="text-6xl font-extrabold tracking-wide text-[var(--ink)]">なわとび</h1>
            <p className="mt-1 text-base font-bold text-[var(--ink)]">二重跳びに賭けろ。体力は有限</p>
          </div>
        ) : (
          <div>
            <div className="flex items-end justify-between gap-2">
              <div className="shrink-0 rounded-full bg-white px-3 py-1 whitespace-nowrap">
                <span className="text-sm font-bold">のこり</span>
                <span className={`mx-1 text-2xl font-extrabold tabular-nums ${remain <= 10 && screen === "playing" ? "text-[var(--rope)]" : ""}`}>
                  {screen === "result" ? 0 : remain}
                </span>
                <span className="text-sm font-bold">秒</span>
              </div>
              {!(s.combo >= 2 && screen === "playing") && (
                <div className="px-1 py-2 text-base font-extrabold whitespace-nowrap text-[var(--ink)]">
                  {s.jumps}回とんだ
                </div>
              )}
              <div className="shrink-0 rounded-full bg-[var(--ink)] px-3 py-1 whitespace-nowrap text-white">
                <span className="text-2xl font-extrabold tabular-nums">{s.score.toLocaleString("ja-JP")}</span>
                <span className="ml-1 text-sm font-bold">てん</span>
              </div>
            </div>
            <div className="mt-2 h-4 overflow-hidden rounded-full bg-white" aria-hidden="true">
              <div
                className="h-full rounded-full bg-[var(--rope)]"
                style={{ width: `${screen === "result" ? 0 : (1 - s.elapsed / DURATION) * 100}%` }}
              />
            </div>
            <div className="mt-2 flex items-center gap-2" aria-label={`体力 ${Math.round(s.stamina)}`}>
              <span aria-hidden="true" className={`text-lg leading-none ${canDouble(s.stamina) ? "text-[var(--rope)]" : "text-white"}`}>♥</span>
              <div className="h-3 flex-1 overflow-hidden rounded-full bg-white" aria-hidden="true">
                <div
                  className={`h-full rounded-full transition-[width] duration-200 ${s.stamina < DOUBLE_COST ? "bg-[var(--rope)]" : "bg-[#3cb371]"}`}
                  style={{ width: `${s.stamina}%` }}
                />
              </div>
              <span className="flex gap-1" aria-label={`${wave + 1}波目`} aria-hidden="false">
                {[0, 1, 2].map((i) => (
                  <span key={i} aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${i <= wave ? "bg-[var(--ink)]" : "bg-white"}`} />
                ))}
              </span>
            </div>
          </div>
        )}
      </header>

      {/* ステージ */}
      <div
        className={`relative min-h-0 flex-1 ${screen === "result" || showTest ? "touch-auto" : "touch-none"}`}
        role={screen === "playing" || screen === "title" ? "button" : undefined}
        aria-label={screen === "playing" ? "タップでジャンプ" : screen === "title" ? "タップでスタート" : undefined}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={() => {
          if (screen === "playing") doJump();
          else if (screen === "title" && !showTest) start();
        }}
      >
        <Stage s={s} clock={clock.current} fever={fever} wave={wave} />
        {screen === "playing" && s.combo >= 2 && (
          <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center" aria-hidden="true">
            <div className={`rounded-full px-4 py-2 text-lg font-extrabold whitespace-nowrap ${fever ? "wiggle bg-[var(--sun)] text-[var(--ink)]" : "bg-white text-[var(--ink)]"}`}>
              {s.combo}れんぞく{fever ? " ×2" : ""}
            </div>
          </div>
        )}
        {screen === "playing" && !paused && (
          <button
            type="button"
            aria-label="一時停止"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={pauseGame}
            className="absolute top-3 right-3 rounded-full bg-white px-4 py-2 text-base font-extrabold shadow-[0_4px_0_var(--ink)] transition-transform active:translate-y-1 active:shadow-none"
          >
            やすむ
          </button>
        )}
        {screen === "playing" && s.toast && clock.current < s.toastUntil && (
          <div className="pop-in pointer-events-none absolute inset-x-0 top-16 text-center">
            <span className="rounded-full bg-[var(--sun)] px-6 py-2 text-2xl font-extrabold whitespace-nowrap text-[var(--ink)] shadow-[0_4px_0_var(--ink)]">
              {s.toast}
            </span>
          </div>
        )}
        {fever && (
          <div className="pointer-events-none absolute inset-x-0 top-28 text-center" aria-hidden="true">
            <span className="text-lg font-extrabold text-[var(--rope)]">★ フィーバー中 ★</span>
          </div>
        )}
        {screen === "playing" && paused && (
          <div
            className="absolute inset-0 flex items-center justify-center bg-white/60 px-6"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="pop-in w-full max-w-[300px] rounded-[28px] border-4 border-[var(--ink)] bg-white px-6 py-5 text-center shadow-[0_8px_0_var(--ink)]">
              <p className="text-3xl font-extrabold">やすんでるよ</p>
              <p className="mt-1 text-base font-bold">のこり {remain} 秒</p>
              <button
                type="button"
                onClick={resumeGame}
                className="mt-4 w-full rounded-full bg-[var(--rope)] py-3 text-2xl font-extrabold text-white shadow-[0_6px_0_var(--ink)] transition-transform active:translate-y-1 active:shadow-none"
              >
                つづける
              </button>
              <button
                type="button"
                onClick={toTitle}
                className="mt-3 w-full rounded-full bg-white py-3 text-lg font-extrabold shadow-[0_4px_0_var(--ink)] transition-transform active:translate-y-1 active:shadow-none"
              >
                タイトルへ
              </button>
            </div>
          </div>
        )}

        {screen === "result" && (
          <div
            className="absolute inset-0 flex overflow-y-auto px-6 py-3"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="pop-in m-auto w-full max-w-[320px] rounded-[28px] border-4 border-[var(--ink)] bg-white px-6 py-5 text-center shadow-[0_8px_0_var(--ink)]">
              <div className="flex items-center justify-center gap-3">
                <span
                  className="text-[96px] leading-none font-extrabold"
                  style={{ color: rank === "S" ? RED : rank === "A" ? YELLOW : BLUE }}
                  aria-label={`ランク ${rank}`}
                >
                  {rank}
                </span>
                <div className="text-left">
                  <p className="text-4xl font-extrabold tabular-nums">{s.score.toLocaleString("ja-JP")}</p>
                  <p className="text-base font-bold">てん</p>
                  {isNewBest && (
                    <span className="wiggle mt-1 inline-block rounded-full bg-[var(--rope)] px-3 py-0.5 text-sm font-extrabold text-white">
                      ベスト更新！
                    </span>
                  )}
                </div>
              </div>
              <p className="mt-2">
                <span className="rounded-full bg-[var(--sun)] px-4 py-1 text-lg font-extrabold text-[var(--ink)]">
                  称号「{titleFor(totalDoubles)}」
                </span>
              </p>
              <dl className="mt-3 space-y-1 text-left text-lg font-bold">
                <div className="flex justify-between"><dt>二重跳び</dt><dd className="tabular-nums">{s.doubles} 回（通算 {totalDoubles}）</dd></div>
                <div className="flex justify-between"><dt>とんだ回数</dt><dd className="tabular-nums">{s.jumps} 回</dd></div>
                <div className="flex justify-between"><dt>ぴったり</dt><dd className="tabular-nums">{s.perfects} 回</dd></div>
                <div className="flex justify-between"><dt>さいこう連続</dt><dd className="tabular-nums">{s.maxCombo} 回</dd></div>
                <div className="flex justify-between"><dt>ひっかかった</dt><dd className="tabular-nums">{s.misses} 回</dd></div>
                {best && (
                  <div className="flex justify-between text-[var(--bird)]">
                    <dt>ベスト</dt>
                    <dd className="tabular-nums">{Math.max(best.score, s.score).toLocaleString("ja-JP")} てん</dd>
                  </div>
                )}
              </dl>
              <p className="mt-3 text-base font-bold">
                {rank === "S" ? "すごい！ 縄と友だちだね" :
                 rank === "A" ? "あと少しで S だよ" :
                 rank === "B" ? "いいリズムだった！" :
                 rank === "C" ? "空中でもう1回タップで二重跳び" :
                 "ぴったり跳ぶと体力が戻るよ"}
              </p>
            </div>
          </div>
        )}

        {showTest && screen === "title" && (
          <div
            className="absolute inset-0 flex overflow-y-auto px-6 py-3"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="m-auto w-full max-w-[320px] rounded-[28px] border-4 border-[var(--ink)] bg-white px-6 py-5 shadow-[0_8px_0_var(--ink)]">
              <h2 className="text-center text-2xl font-extrabold">うごきチェック</h2>
              <ul className="mt-3 space-y-2 text-base font-bold">
                {testResults.map((t) => (
                  <li key={t.label} className="flex items-center gap-2">
                    <span aria-hidden="true" style={{ color: t.ok ? BLUE : RED }}>{t.ok ? "○" : "×"}</span>
                    {t.label}
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-center text-lg font-extrabold">
                {testResults.every((t) => t.ok) ? "ぜんぶ OK！" : "直すところがあるよ"}
              </p>
              <button
                type="button"
                onClick={() => setShowTest(false)}
                className="mt-3 w-full rounded-full bg-[var(--ink)] py-3 text-lg font-extrabold text-white active:scale-95"
              >
                とじる
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 下部ボタン（プレイ中はボタンの外を押しても跳ぶ） */}
      <footer
        className="touch-none px-4 pb-safe"
        onPointerDown={() => {
          if (screen === "playing") doJump();
        }}
      >
        {screen === "title" && (
          <div className="pb-3">
            <p className="mb-3 text-center">
              <span className="rounded-full bg-white px-5 py-2 text-lg font-extrabold">
                空中でもう1回タップ＝<span className="text-[var(--rope)]">二重跳び</span>
              </span>
            </p>
            {(best || totalDoubles > 0) && (
              <p className="mb-3 text-center text-lg font-extrabold text-[var(--ink)]">
                称号「{titleFor(totalDoubles)}」二重 {totalDoubles}回
                {best && <> ／ ベスト {best.score.toLocaleString("ja-JP")} てん（{best.rank}）</>}
              </p>
            )}
            <button
              type="button"
              onClick={start}
              className="w-full rounded-full bg-[var(--rope)] py-4 text-3xl font-extrabold text-white shadow-[0_6px_0_var(--ink)] transition-transform active:translate-y-1 active:shadow-none"
            >
              スタート
            </button>
            <div className="mt-2 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setShowTest(true)}
                className="rounded-full px-4 py-2 text-sm font-bold text-[var(--ink)] underline underline-offset-4"
              >
                うごきチェック
              </button>
              <button
                type="button"
                onClick={() => setSoundOn((v) => !v)}
                aria-label={soundOn ? "音を消す" : "音を出す"}
                className="rounded-full bg-white px-4 py-2 text-sm font-extrabold"
              >
                おと {soundOn ? "あり" : "なし"}
              </button>
            </div>
          </div>
        )}
        {screen === "playing" && (
          <div className="pb-3">
            <button
              type="button"
              aria-label="とぶ"
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                doJump();
              }}
              className={`w-full touch-none rounded-full py-5 text-4xl font-extrabold text-white shadow-[0_6px_0_var(--ink)] transition-transform active:translate-y-1 active:shadow-none ${canBetNow ? "bg-[var(--sun)] text-[var(--ink)]" : fever ? "bg-[var(--sun)] text-[var(--ink)]" : "bg-[var(--rope)]"}`}
            >
              {canBetNow ? "もう1回で二重！" : "とぶ！"}
            </button>
          </div>
        )}
        {screen === "result" && (
          <div className="pb-3">
            {saveFailed && (
              <div className="mb-3 flex items-center justify-between gap-3 rounded-full bg-white py-2 pr-2 pl-4">
                <span className="text-base font-extrabold">記録を保存できなかったよ</span>
                <button
                  type="button"
                  disabled={saveScore.isPending}
                  onClick={() => {
                    if (lastSaveRef.current) saveScore.mutate(lastSaveRef.current);
                  }}
                  className="shrink-0 rounded-full bg-[var(--rope)] px-4 py-2 text-base font-extrabold whitespace-nowrap text-white disabled:opacity-50"
                >
                  {saveScore.isPending ? "保存中…" : "もう一度保存"}
                </button>
              </div>
            )}
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => {
                  // 終了直後の連打で結果を飛ばさない
                  if (clock.current - resultAt.current > 0.8) toTitle();
                }}
                className="rounded-full bg-white px-6 py-4 text-xl font-extrabold shadow-[0_6px_0_var(--ink)] transition-transform active:translate-y-1 active:shadow-none"
              >
                タイトル
              </button>
              <button
                type="button"
                onClick={() => {
                  if (clock.current - resultAt.current > 0.8) start();
                }}
                className="flex-1 rounded-full bg-[var(--rope)] py-4 text-3xl font-extrabold text-white shadow-[0_6px_0_var(--ink)] transition-transform active:translate-y-1 active:shadow-none"
              >
                もういちど
              </button>
            </div>
          </div>
        )}
      </footer>
    </div>
  );
}

/* ---------- 絵（SVGステージ） ---------- */
function Stage({ s, clock, fever, wave }: { s: Game; clock: number; fever: boolean; wave: number }) {
  const phi = s.phi;
  const cos = Math.cos(phi * Math.PI * 2); // 1=頭の上, -1=足元
  const front = phi < 0.5; // 前を通っている
  const stumbling = s.stumble > 0;
  const h = s.jumpT === null ? 0 : jumpHeight(s.jumpT, s.jumpMax);
  const airborne = s.jumpT !== null;
  const bob = airborne ? 0 : Math.sin(clock * 4) * 2;
  const birdY = 402 - h + bob;
  const shake = stumbling ? Math.sin(clock * 40) * 3 : 0;
  const wingFlap = airborne ? Math.sin(clock * 34) * 38 : Math.sin(clock * 4) * 6;
  const squash = airborne ? 1 + Math.cos((s.jumpT ?? 0) * Math.PI * 2) * 0.04 : 1;

  const handleY = 408;
  const controlY = stumbling ? 500 : handleY - (cos > 0 ? cos * 350 : cos * 155);
  const ropeColor = s.doubleActive ? YELLOW : fever ? YELLOW : RED;
  const flip = s.doubleActive && s.jumpT !== null ? s.jumpT * 360 : 0;
  const tired = s.stamina < DOUBLE_COST;
  const dustAge = clock - s.landAt;
  const ropePath = stumbling
    ? `M 84 ${handleY + 40} Q 140 478 195 462 Q 250 478 306 ${handleY + 40}`
    : `M 84 ${handleY} Q 195 ${controlY} 306 ${handleY}`;
  const handleAngle = stumbling ? 70 : -cos * 45;
  const turnerBob = stumbling ? 0 : Math.abs(Math.sin(phi * Math.PI * 2)) * -6;

  const rope = (
    <g>
      <path
        d={ropePath}
        fill="none"
        stroke={ropeColor}
        strokeWidth={front || stumbling ? 8 : 6}
        strokeLinecap="round"
        opacity={front || stumbling ? 1 : 0.5}
      />
      {[84, 306].map((x, i) => (
        <rect
          key={x}
          x={x - 7}
          y={(stumbling ? handleY + 40 : handleY) - 20}
          width={14}
          height={40}
          rx={7}
          fill={YELLOW}
          stroke={INK}
          strokeWidth={3}
          transform={`rotate(${i === 0 ? handleAngle : -handleAngle} ${x} ${stumbling ? handleY + 40 : handleY})`}
        />
      ))}
    </g>
  );

  return (
    <svg viewBox="0 0 390 560" className="absolute inset-0 h-full w-full" preserveAspectRatio="xMidYMax meet" aria-hidden="true">
      {/* 空 */}
      <circle cx={336} cy={62 + wave * 56} r={30 + wave * 5} fill={wave === 2 ? RED : YELLOW} opacity={wave === 2 ? 0.85 : 1} />
      <g fill={WHITE} opacity={0.9}>
        <ellipse cx={66 + Math.sin(clock * 0.11) * 14} cy={66} rx={42} ry={20} />
        <ellipse cx={96 + Math.sin(clock * 0.11) * 14} cy={54} rx={30} ry={18} />
        <ellipse cx={300 + Math.cos(clock * 0.09) * 12} cy={128} rx={36} ry={16} />
        <ellipse cx={326 + Math.cos(clock * 0.09) * 12} cy={118} rx={24} ry={14} />
      </g>
      {fever &&
        [40, 110, 280, 350, 70, 320].map((x, i) => (
          <text key={x} x={x} y={180 + (i % 3) * 70 + Math.sin(clock * 6 + i) * 8} fontSize={26} fill={i % 2 ? RED : YELLOW} textAnchor="middle">
            ★
          </text>
        ))}

      {/* 地面 */}
      <rect x={0} y={470} width={390} height={90} fill={YELLOW} />
      <g fill={WHITE} opacity={0.75}>
        <ellipse cx={40} cy={512} rx={16} ry={6} />
        <ellipse cx={150} cy={534} rx={20} ry={7} />
        <ellipse cx={262} cy={510} rx={15} ry={6} />
        <ellipse cx={352} cy={536} rx={19} ry={7} />
      </g>
      {/* 二重跳び成功の★が地面に残る */}
      {Array.from({ length: Math.min(s.doubles, 14) }, (_, i) => (
        <text
          key={i}
          x={26 + (i % 7) * 56 + (i >= 7 ? 26 : 0)}
          y={i >= 7 ? 548 : 500}
          fontSize={24}
          fill={RED}
          textAnchor="middle"
          transform={`rotate(${i % 2 ? 14 : -12} ${26 + (i % 7) * 56 + (i >= 7 ? 26 : 0)} ${i >= 7 ? 548 : 500})`}
        >
          ★
        </text>
      ))}
      {dustAge < 0.32 && (
        <g fill={WHITE} opacity={0.75 * (1 - dustAge / 0.32)}>
          <ellipse cx={195 - 44 - dustAge * 90} cy={468} rx={16 + dustAge * 40} ry={7} />
          <ellipse cx={195 + 44 + dustAge * 90} cy={468} rx={16 + dustAge * 40} ry={7} />
        </g>
      )}
      {/* 鳥の影 */}
      <ellipse cx={195} cy={476} rx={52 - h * 0.22} ry={9 - h * 0.03} fill={INK} opacity={0.18} />

      {/* 縄を回す小鳥たち */}
      <TurnerBird x={46} y={434 + turnerBob} flip={false} clock={clock} />
      <TurnerBird x={344} y={434 + turnerBob} flip clock={clock} />

      {!front && !stumbling && rope}

      {/* 主役の青い鳥 */}
      <g transform={`translate(${195 + shake} ${birdY}) rotate(${flip}) scale(1 ${squash})`}>
        {tired && !airborne && (
          <g fill={BLUE}>
            <circle cx={-58} cy={-34 + Math.sin(clock * 7) * 4} r={5} />
            <circle cx={58} cy={-26 + Math.cos(clock * 7) * 4} r={4} />
          </g>
        )}
        {/* 尾羽 */}
        <path d="M -44 18 L -72 34 L -46 40 Z" fill={BLUE} />
        {/* 足 */}
        <ellipse cx={-20} cy={airborne ? 44 : 62} rx={13} ry={7} fill={RED} />
        <ellipse cx={20} cy={airborne ? 44 : 62} rx={13} ry={7} fill={RED} />
        {/* 体 */}
        <circle cx={0} cy={0} r={54} fill={BLUE} />
        <ellipse cx={0} cy={22} rx={32} ry={28} fill={WHITE} />
        {/* 羽 */}
        <ellipse cx={-52} cy={8} rx={15} ry={30} fill={BLUE} transform={`rotate(${24 + wingFlap} -46 -8)`} />
        <ellipse cx={52} cy={8} rx={15} ry={30} fill={BLUE} transform={`rotate(${-24 - wingFlap} 46 -8)`} />
        {/* 頭の羽 */}
        <path d="M -8 -50 Q -16 -74 -30 -78 Q -12 -82 -4 -62 Q 2 -84 14 -86 Q 10 -66 8 -52 Z" fill={BLUE} />
        {/* ほっぺ */}
        <circle cx={-34} cy={2} r={10} fill={RED} opacity={0.5} />
        <circle cx={34} cy={2} r={10} fill={RED} opacity={0.5} />
        {/* 目 */}
        {stumbling ? (
          <g stroke={INK} strokeWidth={5} strokeLinecap="round">
            <path d="M -28 -22 L -14 -8 M -14 -22 L -28 -8" />
            <path d="M 14 -22 L 28 -8 M 28 -22 L 14 -8" />
          </g>
        ) : (
          <g>
            <circle cx={-21} cy={-15} r={7} fill={INK} />
            <circle cx={21} cy={-15} r={7} fill={INK} />
            <circle cx={-18.5} cy={-18} r={2.6} fill={WHITE} />
            <circle cx={23.5} cy={-18} r={2.6} fill={WHITE} />
          </g>
        )}
        {/* くちばし */}
        <path d="M -11 -4 L 11 -4 L 0 10 Z" fill={YELLOW} stroke={INK} strokeWidth={2.5} strokeLinejoin="round" />
      </g>

      {(front || stumbling) && rope}

      {/* 判定ポップアップ */}
      {s.popups.map((p) => {
        const age = clock - p.born;
        return (
          <text
            key={p.id}
            x={195}
            y={250 - age * 70}
            textAnchor="middle"
            fontSize={p.big ? 36 : 27}
            fontWeight={800}
            fill={p.color}
            stroke={WHITE}
            strokeWidth={5}
            paintOrder="stroke"
            opacity={Math.max(0, 1 - age / 0.85)}
            style={{ fontFamily: "inherit" }}
          >
            {p.text}
          </text>
        );
      })}
    </svg>
  );
}

function TurnerBird({ x, y, flip, clock }: { x: number; y: number; flip: boolean; clock: number }) {
  const dir = flip ? -1 : 1;
  return (
    <g transform={`translate(${x} ${y}) scale(${dir} 1)`}>
      <ellipse cx={-6} cy={34} rx={10} ry={5} fill={RED} />
      <ellipse cx={10} cy={34} rx={10} ry={5} fill={RED} />
      <circle cx={0} cy={0} r={30} fill={BLUE} />
      <ellipse cx={2} cy={12} rx={17} ry={15} fill={WHITE} />
      {/* 縄を持つ羽（中心へ伸ばす） */}
      <ellipse cx={34} cy={-16 + Math.sin(clock * 8) * 3} rx={20} ry={9} fill={BLUE} transform={`rotate(-24 22 -10)`} />
      <circle cx={10} cy={-9} r={4.5} fill={INK} />
      <circle cx={11.5} cy={-11} r={1.7} fill={WHITE} />
      <path d="M 20 -2 L 34 2 L 20 8 Z" fill={YELLOW} stroke={INK} strokeWidth={2} strokeLinejoin="round" />
      <circle cx={-14} cy={2} r={6} fill={RED} opacity={0.5} />
    </g>
  );
}
