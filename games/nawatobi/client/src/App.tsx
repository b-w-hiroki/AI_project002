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

      {/* 主役の青い鳥（あおまるv2正面PNG。つまずき=surprised、疲れ=sleepy） */}
      <g transform={`translate(${195 + shake} ${birdY}) rotate(${flip}) scale(1 ${squash})`}>
        {tired && !airborne && (
          <g fill={BLUE}>
            <circle cx={-58} cy={-34 + Math.sin(clock * 7) * 4} r={5} />
            <circle cx={58} cy={-26 + Math.cos(clock * 7) * 4} r={4} />
          </g>
        )}
        <image
          href={stumbling ? AOMARU.surprised : tired ? AOMARU.sleepy : AOMARU.normal}
          x={-62}
          y={-72}
          width={124}
          height={134}
        />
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

/* あおまる基準v2（ゲーム色 #3f9fd8）透過PNGをbase64埋め込み。外部リクエストなし。 */
const AOMARU = {
  normal: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAeAAAAIICAYAAAC2Kz3nAAAQAElEQVR4nOzdCZwV1Z0+/Kd6gQZ6A5pNlm5BNhEEQcUtNsY1o4maGCeJiZjJuOSfzERnkviayYjZk0liJmYRs4hJjDEmasYkrgkQXFBBUBEQFZpNduhmh4aut363udA0t+69depU1amq55tPfzD0be2uPree+p21BERERBS6EhAREVHoGMBEREQRYAATERFFgAFMREQUAQYwERFRBBjAREREEWAAExERRYABTEREFAEGMBERUQQYwERERBFgABMREUWAAUxERBQBBjAREVEEGMBEREQRYAATERFFgAFMREQUAQYwERFRBBjAREREEWAAExERRaAMRJQuDTc2HvX/m+6eBSIKnQUiSiYnaC3bvl3+0XmjNxZ8vW1Pkz/aSkpmM5SJgscAJkoKJ3BL2trOtS2rsajAzScbxqvuuQNEFAgGMFHcHap0fYduLk4QM4SJgsEAJoqrIIO3MwYxkXalIKLYKRlyvQTvDOejAWGQbu2aibBb5s8GEWnBACaKGav+hpmWZU1F2BjCRFoxgIniQiZZ1UxcEVrVmwtDmEgbjgETxYGEr23PhCHaLGsKlyoR+cOdsIgMJ+O9JoWvyK4vJiJ1DGAig0n4Ot2+02CYzMzrzjtqEZEnDGAiQ5kavlmsgon8YQATGcj08BWsgon84WEMRIYJKnxrGgbl/PuWpjVQJVWwDcwCEXnGWdBEJtE821lCt77xjMP/7GblrBewatZcqOCMaCI1rICJDKJrXDUbvPlCtyN5rVTCKtWwHADRxiqYyDOOARMZ4tD2ko3wadzUqzIfxYZvx69TIacvgYg8YwATGUDHuK8ErkrwdjSkcTKIKBwMYKKImRK+orZhMLwK5TQmogRiABNFzG8XbjZ8dZB/l1KIczkSkWechEUUoUz166OClC7j7CznKHEiFpF3rICJoiJVo4+u545LjHTy241NRMVhBUwUEb9LjnR1OxNRNFgBE0XA75KjIMNXZSIWEXnHCpgoCj66nmXcl93ERPHHACYK2aGJV0pMmXRFRP4xgInC5qP6DSN8m5tWg4iCxwAmCpHf6peIkoOTsIhCpLrpBrueiZKHFTBRSPxsusHwJUoeBjCR4cLuelY5krCtpGQ2iMgTBjBRCPwcuBB29asSwGi6exaIyBMGMJHBOPGKKLkYwERhiEn1u3LWC/DK5iEMREo4C5ooYKpLj+JS/Vq2PQtE5BkrYCJDRTHzedWsuSCicDCAiYKm0P0cRfWrNPkKnAFNpIoBTBQgPztfhU15C0rOgCZSwgAmMlBsup9texqISAkDmChIMel+Vpn9TET+cBY0UVAabmxEwrWtuucOEJESBjBRQEra2s6Fgrh0P3P9L5E/DGAig8Sp+5nrf4n8YQATBUT16MEwydIj1bW/8vPFaZY3kWk4CYsoIJbC0YO1DYMRJj+TrzI/n4Rw/Q3TsrOhOSZMVDxWwERBUJyAVdMwCGGR8FXdfOMYMtvb+WBFTFQ8BjBRAFQmYIUZviKQbScZwkRFYwATGSLs6jcwDGGiojCAiQJg+gSswA9dkC7pFKyDJvKDAUxkiLAnYAXNsm1WwUR5MICJAqAyAzrsMeCgZa4Bq2AiVwxgIgqM6m5gRGnAACYyQNjVb1g7bsVhMxKiqDCAiXSLQber7DcdRuirdMUTpQUDmCilojj0gYiOYAATpZRUwOdMuzlvd7S8Rj7kNSoVM09MInLHvaCJUk4q4Y7VsGxPmStstW5dSUQMYCI6mlulG/jmHUQpwy5oIt2a7p4Fj0yvLHlmMJF+rICJqCDV6pfHExK5YwVMFACVyUemVsGq1S8nYBHlxwAmIlcSvqrVL7ufifJjFzQR5SQVuZ+JV+x+JsqPFTBRAFSqv+am1TDJazMegjLbngYiyosBTBSAtpKS2fDIpDFgX+ELVr9ExWAAExlCAtiEEJbw9fV9sPolKgrHgIn86HTwQvb4Pdu2GxFDvsMXrH6JisUAJirGoaCVgM0esZc56ce2j36dZeHQ55TIrONxU69CFLSEr2VNAREVhQFM1NmhsLVs+/bMnx2D1glY1XAtRhRd0PLf1LLPs3Q9r5w+C0RUFAYwpZsTtgWr2pC5HYYQBD/rfI/ihC+7nom8YQBTunQI3MNhG3BV65UsRwojgLWFLzjuS6SCAUzJ1qE72dTA7SzobmhtXc6HcNyXSA0DmJLHCd3D47cxnY0cBN3Bm8FxXyJlDGCKv1xVbowF0f2sY4ZzZ3LYgq2w4QgRtTO5J44ov0OVbiZ0E0SWIekK4UCqXhfZ04+y23Ae3g1M4XxkojRgAFO8JDR0syR4da0DltD1u6WkThLQR4Uzg5lSjgFM5us8czmhdIav0DnLOVCHtq7kTGpKGwYwmSvh1W5HQxono77xDOg0Z9qdiKVsILNKpoRjAJNZEhy6Hcd1s/9c2zA4kElXsal+i8FApoRiAJMZYhq8bqGa6/NhMm38Vyt2WVNCMIApWjEK3myYZruKowrXYiQ6gDvITuxiGFMcMYApGgYHbzZY5c9sNWty2LqJ7RiwKlbGFDMMYAqXgcEr4ZoN2zgGrZtEjQN7xTCmGGAAUzgMCt6OXclJCtxcgtgBK3Z4UhMZigFMwTIkeCVo4zB2GwSGcDuOF5NpGMAUiJIh198Oy5qGiKSpyi2GBLAcc5j9Z1bF7KKm6DGASa8IK96kjuVGxS2ks0GefU2sw5xBTBFiAJMeEQcvK93odayys/8/NuHMIKYIMIDJN6v+hplhBy9DN16yQZwNaGNnZzOIKUQMYFIWxTgvgzdZZKmUMC2QOWGLwsAAJu9C7m5m6KaHkYHMZUwUEAYweRJm1RvECUEUL0YFMoOYNGMAU3FCrHoZvOTGiN29GMSkCQOYCgqr6mXwUrGyM64jC2OGMGnAACZ3IVW9DF7yI9JuagYx+cAAptyc8C2x7ZkIEIOXdIsijGXGtG1Zd6Dp7lkg8oABTMcIusuZwUthCH28mNUwecQApqMEuakGg5eiEPp4MYOYisQApnYBdjlzHS+ZIrSqmCFMRWAAU2BdzgxeMhWDmExQCkq1TJezZU2FZtLdPPLyi1BRWw0i08iJWdnhkEAPjLCsRqtmIuyW+bNB1Akr4LQKaIkRq16Ko1AqYlbD1Akr4BSSLmcneGc4Hw3QiFUvxVUoFTGrYeqEFXDKBDHeK9XuuKlXgSgpgqyIM+uGV06fAko9BnCKBBG+ErzsbqakCjKI2yxrCjfvSDd2QaeE7slWErrS3czwpSSTrmkRRLe0U/1MZZd0ujGAU0D35hoc66U0CXR8mOPCqcYATrggwpe7WVEaBVYNM4RTi2PASaV5mRGXFxEdEdTYMMeF04UVcBId2lZS1zIjdjkTHS2oapjjwunCAE4azXs6s8uZKLfAxobZJZ0aDOAk0Ri+2VnO/caPARG5kyCWj65OD5G2IGYIpwLHgJNCc/hyYw0i73SPDXPTjmRjBZwA2a0loUF2vJeIvNM9NpyZx1E7qREt8+8DJQ4r4LjTWPlyvJdIDwng12Y8BF1YCScTAzjOGL5ERtPZJc0QTh52QcdYSc3EFdCA4UsUDJ1d0uyOTh4GcEwd2uGqAT4xfImCxRAmN+yCjiFdpxrxJCOi8OgcF2Z3dDIwgGOG4UsUb7rGhRnC8ccu6Bhh+BLFn64uaXZHxx8DOCZ0hC/P8CUyA0OYBAM4DuRkI58bbWR3t+KBCkRmYAgTA9h0mtb68jQjIvMwhNONAWw4HWt9OeZLZC6dIcwDHOKFAWwwHWt9ZZ0vTzQiMpu2tcI8RSlWGMCGyhywYFlT4QM32SCKD50hbPc8dTaa5zWBjFYCMo6OGc8MX6L4kfesvHf90rVHPAWLFbCBrNpJs+ADw5covrRVwpyUZTwGsGEOVb+NUJRd60tE8aUjhDkpy3wMYIP47XrOrvUlovjTUglzUpbRGMAG8dv1zLW+RMmiK4Q5KctMDGBD+O165lpfomTS1B09lSFsHs6CNoDfrmeZdMXwJUoumVTp9z1u2fbtIKOwAo6az32eOeOZKB1kQx2pgvc1b4cKTsoyDwM4Yn63muSkK6L0qKitwYaFi6GMk7KMwgCOkI5xX066IkoPeb/LmLDfEOZ4sBkYwBHRMe7LPZ6J0if70O1zo44GbtIRPQZwRPwsOeK4L1G6SRXM8eD44yzoCGSqXx8YvkTke+mh9MA13NgIigwDOGzS4H12PRMRCb8P41yaFC12QYespPqUa1UnXrHrmYg68jspi13R0WIAh8jvxCsuOSKiznxPyuKs6MiwCzpM7HomogD43SmLXdHRYACHxM/EK3Y9E1EhfnrInK7oRr+TQ8k7BnAYfE68YvgSUTF8DVP5uEeRGgZwCEra2s6FInY9E1GxpBvaV1d0/Q0zQaFhAAfMz8Qrdj0TkVd+7hnSFc21weFhAAfM9rHXM8OXiLySCthPz1mJbbMKDgkDOEBS/WaeKBWw65mIVPmdFc0JWeFgAAeJE6+IKCK+7iHcpjIUDOCA+F12RETkh9+uaK4NDh53wgqI6mlHnHhFRLr4OTVJtqnkDlnBYgUcAD/VL8OXiHTyNSuaVXCgGMAGYdczEenmpyuay5KCxQDWzM+6X1a/RBQEP7OiWQUHhwFsCFa/RBQk1Qd81aWUVFgZSC9Wv57YbW3Yt2Mn9jXvwH7nz9Zdu3Fgzz4cPHAAtvMhrLIylDofZd26orxHd3SpqkTX2ip0df60SvgMmWZsP8XLblOpcmyh9Oy1rbrnDpBWDGCNVCdfpan63b52HXasdj7WrMeudRuxe8s2+NG9d0/0GNAXVYP6o2rwAFQPHABKLrYff+RB/7UZD8Gz9sKCAayZBdKmpP4GGwrOmXYzkurg/lZsXfoOtixbjm3vrHSqk70IUlm3CvQcVo/eI4ai16hhKO1SDoovth/9JIBVqmDY9jRWwXoxgDVRnXyV1HW/W50b5sbXlmLTG8vkjYtIWBb6jBmBvuNGoZdzQ6X4YPsJjoSvUhXsaFs5nZmhETfi0ER14w0Zk5HF8klgHzyId19aiLcefQrvvrgQuzduQdTke9j0+pvY/MZbznjhQVQ53Y0cNzYT2084Kmqr1TfnqJkIu2X+bJAWfJrRIO3Vr9w41zw/H2tfmI/W3cF2EfpV3r0CA8+YiEFnToRVyudPE7D9hI9VsBl4B9LAeSpshMKxg0mofte9/CoWP/gYtjjjdG2tB+BXSYmF3j0r0a+u2vmoQp3zz9WV3VBWVoK9+1p990bK99i8YjXWL1iE0vIyVA3sD4oO2080WAWbgU8yPvnZeCPOk6+aV65B0zPPYcfqd6GiurICp004HhPGDMZJIwbihOP7oGFQHfr3qc77des3bUfTms14e8UmLFq2FgveWI2XFqzA9p1qlVPV4OPQcP5ZqK1XP7qNvGP7iR6r4OjxIvqUxu7nFc/MwZpn58Gryc4N85IpJ+H8c07M/LNOc52b6DNzFuPxmYsy/+zVoLMn4fjz14zIiAAAEABJREFUzwEFj+3HHJwRHS0GsE9pWnq0e/M2LHv4cex4d0PRXzPi+H742BWn4er3n4rhDX0RhmUrNuD3j83H/Y+8mPnnYlUd1w8jrrwE3et6gvRj+zGPahXs3PRm2SunTwH5wgD2IU3V7+Y3lmHJQ38p+vXvPXs0brrmPbji4gmI0iNPLMBPf/MP/O3ZJUV/zeir/gl1Y0aA9GH7MZdqFdxmWVPQdPcskDJOwvKjdtI0OTMTHo2behXiZNU/XsLbf/lbUa8976xR+MnXP4ppN1+G0SdEv6uQfA8fv3IyzjhlKNZtbMGK1ZsLfs3mxW/BKilFTf1AkH9sP2arqK3BhoWLoaABLfPvAyljAPtQUjtpBjyS6jdOM5/f/utMZ7zu5YKvO6GhD+76ykfwnds+iGH1fWAa+Z4+8cHJGDm0H15bsgZbm3fnfX3LitWZJTG9husda0wbth/z24/qjGgpPuyW+RwH9oEBrOhQ93MjPIrN0iPbxtJHnsCGVxYVfOl/XH8B/vTzT2PsKPOf+E8aORCfuXYKdu3ZjxfmL8/72p1r12PP1mbUjTohsysSecD2E6v2o1oF2z1PnY3meU0gJQxgVQrdzxK+Iy+/CMZzbp5L/vBXbF70Zt6XSVVw/12fcsbqznXuL/EJKPleL5CZtE634txXlmNbi3s1s3vDZuzevBV9ThzOEC4W289hcWk/UgWvmjUXCtgN7QMDWJFK93O/8SfGovpd+uiT2Px6/pvnB993Ch679zMYM+I4xNUJ0q34oTPw9spNWPLWOtfX7d60BXuaW1A3+gRQYWw/R4tL+1HuhmYVrIyP9ApUZz/HYenR24/PxLoXF+Z9za2fvhhf/8Ll0OngwTa8tXw1Vq/diI2bt6Flxy7s27s/87muFV1QU9UDfet6YvDAvhg+dDBKS/Xux3vbtx/Bt3/6ZN7XDDhtPE54H1de5MP248709qO8MQfXBCvjecAKbGfs1+uTi3Q/m271sy8XvHn+4PYP47PXnQe/Nmzcir8/+wqee/F1vLRgCV5f/I6nrx974jCcNmE0zjp9LM47+xT069sLfnzji1dgQN9afO6OB11fs+6lhehaXYnBZ58KOhbbT7zbj9yj5MPrkiS7fS4MA1gBK2AFKptvmL72d/OSt7Hkwcfyvubn3/kErvvwmVAlVcmDj/wND/95NmY/vxA6nXvmeFx56bm4+or3ZqodVff+/nl86gu/yvua0Vdfxu7oTth+2sW9/XBNcLgYwB4lsft5z7ZmzL/rPthtba6v8XPzXLysCdNn/Am//O1fcODAQQSprKwUn/zoP+GGqR/AiSMaoOKXDz6Hf/3ir10/L8fRTfzstejWsxbE9tNZnNsPd8YKFydheaU4+7nf+DEw1Ru//RP2tbhPvrjT6Ta88Zr3wKsVq9bhtq9Ox6c//z3Mf/VNtLUFf7C6/Dfkv3XPff+Hte9uwphRx6NnTZWnf8eEk4agtrobnpztsizDtrHj3Y3of8pJILafzuLcfrgmOFwMYI+SNvu56e/PYdPrS10///kbL8SXPvs+ePXtH96Pqz75ZSxc9DaiIv/tH//iYZSXleHs08d5+trJE4Ziz979eH5e7rHF/dt3ZCq+2uOHIM3YfnKLc/vhmuDwMIA9UN18w9StJ7evXodlj7rP3Lz8ovH42bc/Di+anKrlAx///3D/H56GKWY9twBPz3oZU86agFoP1cz5Z4/Gq4tX4813cm/Iv33lWvQc1oCuHiukpGD7yS+u7YdrgsOjdy5+wtmKO1+ZSqoXN/UDe+Geb3m7eT78l39g9JnX4KVXit+4PizyPcn3Jt+jFz/79icy18JNvmuYdGw/hcW1/ajct5xu6EY03NgIKhorYA+S1P28YcEbeHfuAtfP//oHn8TJJxb/JvyfH/0Wn731TphOZtB27VKOs04bW9Tru3frghMa+uKB/8u9n7GMlVXUVKNyQDhH5ZmC7SfZ7Ue5G9qy7mM3dPEYwEVKWvfzkt//GQf27sv5OVmn+W8e1mp+8Y6f4lvOmF1czHx2AXbs2I0LGotbjzliaL/MdoMvLcx9UPuujZsxcHK0x+aFje0n2e2H3dDhYAAXK0Gzn9e+MB+bFi3L+bkhx/XCn37xaZQVuVPQzf91F378y4cRNy++shhbtm7HxeedXtTrG88Ygd88/CJaduw55nMSRGVdu6B6cHy3VfSC7Scd7YezoYPHMeAiZcY3PDJ1/HftC+5dh9NuuczpYitug7TbvjYdd894FHEl37v8DMWo6FqeuTZu8l3TpGH7aZf09qO8cRDHgYvGCrgYToNyAngqPDKx+3n9vNex0WXZyJmThuF/p12NYvzwnj/gq99T72maMG6EUz2chinnTMTJY05Aj+4VWLlmA8I2d94bqK7sgdMnnljwteNPHIxnnl2C1e9uO+ZzB/ftR9fKSlQe1w9JxvZztCS3H+U1wbbd5FTBs0EFcS/oIpS0tZ3r9SgxU6vf9a+85vq5L9xQ3FGJT/z9RXzxKz+Fig+9vxG3fe4TGD2i/pjPbd22HT+59xF8/fu/QpjkZxlxwuCiuhO/cONFuPxTP8n5Obm2/ScVNzknrth+jsX2czTuDV08dkEHxMQAbnaeZmUHnlykernsgsKbDWzZ2oKP/Os0qPjxd27Br3/y5Zw3T9GrZzX+65Zr8cLjd2P40HCvn/xM8rMVctn543DGxKE5PyfXtllhH924iFP7GTEs3JUHSW0/Kt3QKsN1acUALobC3s8myrdj0Y0fK26rwE/+2zexd99+ePWLH9ya2WO3GOPHDsejv/5m5vi4sMjPJD9bMeQAeTf5rnHcxan9PPKrb7D9aKBcSHAcuCgM4ICYePLRpkW5D0kf2L8WH7uicPfZz379GJ6a9TK8uuHaD+CjH7rA09cMrT8Od37tswiT/GzyMxYi10quWS5u1zgJ2H7yS2r7UQnhzLAdFcQALiCz/jcBtrz5TmaiRy7F3Dx37tqDr3z3XnhVXlaKr3/peqiQ4+G87sHrl/yMu3bvLfg6t2sm11iuddKw/RSH7aedyq6BacQADoCc/WuarW+tcP3chy+dhEK+95PfYfOWwmNcnV1y/uTMDFVVH7ysEWGSn/G7P36g4OvyXbN81zqu2H6Kk8T2w3Hg4DCAC0jKk1zz2ytz/v1JI4/DhDH5J6w0b9+J/53u/YxQceqEwssz8jnz1PA3MpGfVQ5/z0eumVy7XNyudZyx/RRPflb5mfOJU/vhOHBwGMAFqDzJmbb38+7NW7HXZS3fxY2FzyT9uTOutcdl28FCBvavgx8DB/RB2ORn/dmv/q/g69yunVxrueZJwfbjjfysPy9iLDhO7UfpcAbbTsTwXZAYwPkoPsGZtgRpx+p1rp9771mjUMiMBx6HqtYDB+DHgYMHEYVifuZ81y7fNY8bth/vktZ+TD7VLc4YwHmozOQzsaFuX+P+Zj538gjk88zseXinaS1U+flaseyd1YiCfN/ys+eT79rlu+Zxw/bjXdLaj0qvHseBC2MAa2ZiAO9evznn3592ckPBfXsf/esc+PGPF16FH3+f8wqiUuhnl2sn1zAXt2seR2w/apLUfjgOHAwGcD4J2YBj16bcb+bxYwo/1f71mRfgh+yV+9pi9WUVP703us36i/nZ3a6h2zWPI7YfNUlrPxwH1o8B7Ebxyc20DTj279yFg/tbc35uzIj8x58tfP0trNuwBX599bszoOKWL9+FlgKzSYMkP7tcg3zcrqFcc7n2ccf2oy5p7YfjwPoxgF0kZSeXvc07XD83/Pi+yOf5eYugw5+feh63f/sXnr5GNtWPsnrJKnQN8l3DfNc+Lth+/ElS++E4sH4MYI1M3ICjdYd7BTBkYG/k88qry6DLd+76LT73pR/Ctu2Cr5327V/iP778I5ig0DXIdw3zXfu4YPvxJ0nth+PA+jGAE6519x7Xzw3oW4N8Fi1dDp2m3/cnjDrjY7jzpw9i5er1R32uuWUHfvPQUxjfeB2+fdf9MEWha5DvGua79nHB9uNP0toPu6H14nnALmQHLG8nAJu3AYc44LIBQmlpCWqru+X92ndW+FsCksuqNRtw29fvyXzU9a5Br9pq7HJuNGvXmTlpqdA1kGso1/LgwbZjPndAcfMJk7D9+JO09iMB3OLxyEQZznN+ulmgY7ACdqEydmHi0+HB1twTaHp065L367Y540+ygX6QZN9cWadp6s1TyDXYVmAszu1aul37OGH78Sdp7UelyODBDO4YwAlnt7Xl/PsuBdZvbtrSDGpX6Fq4XUu3ax8nbD/+pbn9UH4M4FwUJg3EbWyk0GSWHTt3g9oVuhbFTAxKGraf4qW9/XAmtDsGcA5JOky6pLQ059/v359/j9zWVn978CZJoWvhdi3drn2csP34l6T2w0lYejGANTG1YZaU5+7e2rEr/6HhluV1ClpyFboWbtfS7drHCduPf0lrP0r3Oi5FyokBnHDl3dxnqm7e6r7OsFu3rqB2+a5FvmuY79rHBduPf2luP5QfAzgHlVl7Ji5BEuXd3d/E725wnxzSs6YK1C7ftch3DfNd+7hg+/Evae1HpQJO0rCeTgzgHJI0aaBLdaXr51atdT/0u1/fnqB2+a5FvmuY79rHBduPf0lrP1yKpA8DWBNTx4AraqtdP7dsxUbXz3UpL8fAAX2QdnIN5Fq4yXcN8137uGD78Sft7YfyYwAnXFm3isxHLovezL9Lz6jhQ5B2ha6B2zXMd93jhO3HnyS2H6VjCbkUKScGcGcJXAPcvW9dzr9fsGhV3q8bN+YEpF2ha+B2Dd2ueRyx/ahj++mAM6GPwQDuRGWygOkBXNk/d1fga0vXonm7+3aBp00YhbTLdw3k2sk1zMXtmscR24+6pLYfrgfWgwGcAtWD+rt+bvbcN10/d/bp45B2+a5BvmuX75rHDduPOrYfyocBnAJVQ45z/dzTc5a4fq6udy3OPO0kpJX87HIN3OS7dvmuedyw/ahJcvtRGge27dtBR2EAd5KkNcBZFTXV6N4n98Hfj89clPdrL7vwLKRVoZ/d7drJtZZrnhRsP2qS3H5Mv+fFBQNYgziMh/QcVp/z75vWbMHsF5e5ft2Vl6Z3/Xy+n12umVy7XNyudZyx/XjH9kOFMIA7Sep0+Z4jjnf93O8fm+/6uSGD+uH9F5+NtJGfWX52N/muWb5rHVdsP96w/VAxGMAp0XPoEHR12VnnN4/Mxb797ie2/Ms1lyJt8v3Mcq3kmuUi11iuddKw/XiT9PbDWdB6MIBTpG7MyJx/v3PXPvz8gWddv+7CxlNTNaNVflb5md3ItZJrlovbNU4Ctp/isP3kxs04jsUATpG+49zXJN79m9nI5+abrkZaFPpZ812rfNc47th+isP2Q8ViAPsUp66YygF9UevSvbX4rXW47w8vuH7t+86fnIqxPPkZ5Wd1I9dIrlUucm3lGicV209hbD/kBQM4ZQacMtb1c/9z9yNjShgAABAASURBVFPI5/bPX4ekK/Qz/s/dT7p+Lt+1TQq2n/zYfsgLBnBHKdirtO6kEejRL/c+s0veXofv3fO069eeOLIB3/jS9Ugq+dnkZ3Qj12bJ2+tzfk6uqVzbpGP7cZe29sOJWP6Vgo6ondRgAVO9fIkcGdZv/BjESUl5ObYsfSfn5559+W18/MozUFOV+zDwM049Ca8uehvL3lmNJLn0wjPx/a991vXzq9/dhg/deDcOHGjL+fnjLzgn8P17W5rWYF/zdmxY+AZWzZrr/Lk487HX+Tv5nHxYzv+CPsaO7edYcWg/uknbk/bohd3z1NlontcEyigDpU6/8Sdi3UsLsePdDcd8bs/eVnzxm3/Eb+/6lOvX//jbt2DRkuVoWr0eSdAwuH/mZ8pHrolcm1yqjuuXuaa6SaCunPVC5s9Cr8tahSPLW4Y0TkZ94xnQje3naKa2HzIfu6BTavC5p7t+7sHH5uGXDz7n+vm+fXri3rtuQ1lZ/DtQ5GeQn0V+JjdyLeSauMl3LVVIoL4246HMR6HwzUeq5DnT7syEuHzoxPbTzsT2Q/HBAPYpruMgvUcOQ92Y4a6f/+x//w5vLHvX9fOTJ43Bb6fHf291+RnkZ3Ej10CuhRu5hnItddAVvJ1JEHcMYx3YftqZ1H4ofhjAHaicBRxnDe89G5Zl5fzc3n2tuP6Lv8779ZdddBbuv/u/EVfyvcvPkI9cA7kWuci1k2voV1DBm0s2iHX8d9h+zGg/UeEkLP8YwCnWrVcthl7k/swxd8EKXHvLDOQjG87/ccbX0a2iK+JCvlf5ngsdFCA/u1wDN3Lt5Br6IRVpGMHbmfw3/VbDbD/Rtx+KN86C7sCqmdgIj8cRylNgnI/mqho0ALs2bMaezVtzfv61JWuwe89+XHDOaNd/x/ChgzJb7z3/0iJs3toCk40eXu/cPL+G95xxct7XffGbD+fdsaj36BMw9GJ/HSYSghsXLkZUsqHvp/2y/eQWRvuJWnbmvReWbTfZLfNngzIYwIeUDLn+did8p8GjuAew6DViKDa+uhgH9+3P+fnn57+DEqe77NzJ7usUB/TrjY9ddSFWr92ARUvdn/qj9M9XvBcP/fKrqB/cP+/rvvq/f8E3fvS46+dlw/yx134IJaVqbx+5ab38g194XsIRBPlepFtaqLZjtp+jBd1+TKESwFLgOIUOGMLtGMAOq/6Gmc54zFQoSEIAy42gctBx2LDA/XD1WXOXyWbqeW+iXbqU4/L3nYPj+tfh2Rdexb79rTBBTVWPzBrNO774L5nvMZ+v/ODPuMP5yGfMNVc6XYc1UCHdvssefQqm8VMNs/0cEXT7MYlSAAuG8GHpDuCGG6Uh3OvnlA5ZZxn0xgdhqKipcn6OGtcNFsRs5ya6c9deXPie/GsWJ4wdgU98+GLs2LkHC15fhij9y8cuxQP3TMM5k08u+NrPf/0P+NZPnsj7mhGXX4TeI4dChYRvttr045wRu1DfuxXXnNGc+Wf5EKu2dIEffkKY7Sf49mMa2fRlg+oQioRw7aRpaQ9iCyml2uXc2bipVyVqNuDqOS+h6W/P5X3NRz5wGn5153UoKSncfF559U384J6H8NCfZiJMV31gCj53/VU45eTCx7u1tdn4xM334oE/vZT3dQ3vPQuDzzkNKvyGr4TsbZduOhy2+Xzjz32cD/VN/f1s4MH2485P+zFRdva+b7Y9rW3VPXcghdIXwFL12vbtus6mPGfazUiaFU/PwZrn5uV9zaknN2D6t67ByaOLe/hY/GYTZvzucfz2j09jS0ATbXo73Xof/eAFmPrPl+Tdk7ejV5eswQ23/gYvv9qU93WDzpqU2S5QhWr4egndXPwEsZ8QZvs5lp/2YzJZ0qaD7YxS2CunT0HKpCqAdVW9WVL5SgWcRMufnI21L7yS9zVlZSX44R3/jBs+9h548diTz+HxZ+bimX/Mw+q1G+HH4IF9cf57JuGS8ycXXJPZ2fT7/4F/u/13rvvzZg0845S8y23yUQ3f2y7dmAlfHVSD2E8Is/0c4af9mE77ErqUVcOpCWDd4SuC2mvXFCueeRZrnn254OuuvOQUfOvWKzCs3vtm8rIp/3ynm/H1JcvxlvPPK9dswMZN29CyfSf2HppVW9G1C2qqKzPb/dUP6ofhwwZj7OihmOh0D44Y5n288p2Vm3Drtx7Bw4+/UvC1g84+Fcefr7ZZgmr4Pn5Lk3LV6yaKEGb78dd+4kBbN3RHKQrhVARwEOHbd/wo9Bs/GhW1tZmPpFrt3ECbnBtpIaWlJZh282W47TOXwGSyPGTanY/h4MG2gq9tcG6cg50bqAqV8J08bDcevGkVgnTnU3X4wVN1nr7G15gw2w+S6sDevdjb3Iy1cxdg48Kl0ColIZz4AM4sMdI03puVDd+spIfwxteW4s2HHy/qtccPrsN/3nABbrzGrC432RThu9OfxorVm4t6/cgrL0HfcaOgKtfYmDPOZfwbzu179DPZkO0neSR45SNrw8Il2kM4DePCiQ7gIMJ36MXnoEf/YyuIpIfw9jXr8OZDf8Helh1Fvb5hUO/MTfRf/vks9KrtgShsbd6FX/zuuczNs2nNlqK+RpbTjLzqn1A9aABU6VpuZBK/8x3YfpKjc/hmMYS9S2YAa57pLCR0perNFb5ZSQ/hg62tWPanp7B5UfFrM2Wv/o9dcTquvnQS3nfeWIThr39/HQ/+eR7uf+RFpyer+K+rO2kERnzgQpSWl8OPKPZ2DpqOCYdsP/G3c/36TNdzPrqDOBPClnUHmu6ehYRJXgA74Vti21oXDXbuci6ksn9/lFVUwHQlTtPui33oZbWiym5FN7ShzGq/47TaFnajFDvsMmyxumATjmyWv27ea5lZrm2tB+BF7549cMmUsTj/rFF4z+QRqB/YCzqsXLsV/5i7DM88txSPz3wdW7Z5m8BUUl6WmaU6YNI46JDEANY54TAN7aeP877qbe9HlXUA3XEQ5YfeVwec99Ue5523A2XYivb31cEY3Iaz472FwjcriGq4zbKmJC2EkxXAmsO3mKrXjYnV8GhrJ0Y7b/0R2IkG7MJAFPdmEm1OU1ntRPRyuzuWoRILd5Xib0/Od8b3lkBV/cDeGD9mMMaMGIDhDX1R74z/Dehbjd61laiqrECX8vaN2va3HsSOnXuxpXkn1m3cjpXOONxbTRvxxrJ1WPjGaucGWlz3YC59x41Gw/lnoWt1FXQJZGZoxHTP+N+3fQeannkuEe3nvRdNxPgeBzPvq6HWbgzORGzxpfNaVKAJPfCW875abFdiCfS1RR0kdKXy9WrX+s1Y/sQc6JS0EE5MAOue6ey16s3FhEr4dGzDmdZWnOY8b1c6z9o6bXae3v/RUorfP9eEJ158B3FSPWQgBp97OnoNq0cQClfBR9+gp4zaifNG61165ObvS3pg5tLKTn/rfisIcr371ndWYvXsF7F91VrEycWnD8OHz2rAe2oOos6pdnXa6fQ8vYReeN7uiRehp8pX5Tbe64X2ajhBM6QTEcC6w9dtopWKKEK40j6ARmsTPmit135zcPPO3lJ8/9l1uH+O2UFcPXAABp45AXVjCm8x6JfXrmidm2+4UVkPHMZub5vfeBNrn1+A7WvXwWSfOm84bjq9H4ZV6H2YdSMPuQ/b/THTGSzaGfLW/aqVby4M4dxiH8A6w1dCV8JXtzBD+CqnQ+sj1lqUo/A6xSBsPlCKHy1sxg8eWwST9Bo5FAMmjkOvEccjLCpd0UGGsEr4hr3X+dZlK7Bu/mvY+uZymORzl52Ez4yvRV1ZOMHbWavTqf2APRAPOQNHYdAZvh1pDeIEhHCsA1hn+Orocs4n6BA+zelqvtJ6F2NQ3DKPoL2wvxI/WrQTM597E7tdDmsPWve6XpmZqX3HjkK33j0RBVNC+JLvN2DOMm/LeaLc6W3Plm3Y+PrSzIzpKNvPlDNH4DNjq3BGl50wwbvOePEv7Hqnizq49hxU+GbpDOG4jwnHN4A1TrgKOnyzggrhq52K9xqshol+ZA/FH9a2YetbTWh+ewW2rwnujS2qB/VH7QnHo9fwBlQN7A8TqKwLlq0oZUtKvyR0pfKNU/h2tmPt+kjaz4cGluAzllmVeNYv7SF4BMdBt6DDN4sh3C62AVxSf4OHFXruwgrfLN0hfAvexhSruN15ovIH+zjchyGZfz6wd19mws2Odzdi17qN2L1pC/ZsVZvk0a1XLbr36Y0eA/qi6ri+mYlVZRVdYaIoDmWIYv/noIXVfj6AdfiUtRImm2nX4fs4ATo1NzUhLLpCOM6bdcQygHXtcBV2+AoJXwlhHf7Detu5CGaHb9YfnbGrGXbuje/ttjbs3bYd+3bsxIFduzM3Wdm0wT60365VWpLZ3EBujmU9uqNrVSUqelbDKilBnPjZIctLEEd1DGFUdLefqdZqfBDxmJU9C3X4nq0nhIvZZEO3tIdw7AJY17ivzpnOXulYI/wJrMJVzphvnPwEQ/G4rX5QfBL43aZSuqazJyWdM2L34b+fs6x7ppvZa1dzR0k+XrNYl1gb8WmY2e3s5iGnh+lXh3qYVOlYbqRK23rhGE7KilUAJyF8s/yE8ARrO76CxYibNucx9SaMz0wkSTMT94pO+tGaxTgOe3G39apzU9QyuhWq/8aJWGBXQ0WU4ZuV1hAOd2GZDzrCV0J38NkTIw9fIV090h1dUlYGr25xup77YD/iRvb17WEdxNyINxeIWm1De1e8KdtVMnzbyZjvUISzGYpu/Z2Hh6fhvXdJ7kO7N0c/jNWlsntmOFCCuHXnbiizrEarZiLslvmzEQPxCGA5XAGYAR+ya3zlF22K/Tt3eq6CJ6AFH7bitWtQR8djN550bhR74vPsFwgJYfnYsDDangzpcu43fgzSrpfzQHuLFa/d3DqSB/KlqMJ6j71L29eYtWd5zxPqtYSw3fPU2Wie1wTDmT+LRcNyo6A22NDB65R/2VYy7k52utCpfcxVdpkKc6OLjv/tsDfZMFkS2qTXe0PU3c5udAwRZjLDyQ4YzvgAlmMF4ZOp4SukC8jLzMMTEf8bxWhDNgsxhQShdAOHheF7rCS0SS/3BhPGffPRcc/WkR1BM7ofUMZ9LcuaCh9M63bOxUtX9KesVc4vLX6TRDraaZdhptNpRkdId3R2HDaosWEJ3JGXX8Tx3hwuczpvB1jh7JselO5ow4NFblUZxmYbflX274Ntb6+CKmfYssH08WBzA1jDuK+s85UxhbgoZoOOaywzd7zyYqvVFc8wgHMKIog7Bm9FrdpM2aS7yNqUORs7zuTB/AEU7tXwcq5vlKRw8hvCpo8He5+CGxK/3QdRbLLhh7wpJIALhbAc5F0FbweZm2ZHyidgFUPCUj78LFmS4JV/B7uaC0tCm9xRxO3c9K7nzmQsWO7lfjbrkCyRjTpgICMDOLPkyMdOV3EL3yx5YxTaJWul09F0UszHgeVnoOJkg1iq4eamI70f8v+dnhbsAAAQAElEQVSzFXI2YOXP7BInhq430iYnYxvirJj3VRwq386y93LVEJZdEy0nU0xcH2xmBexjvW9cw1fIm0NCON948ALUxj6AX7XZDeqVBCpDNTjSJq+O8fI+IfeGfOLS9ZxLdo2wfCiRTGm4cbZphzYYNwv6UPWrRLor4hq+WYW6h/5h90acNaMcr6MGRCaRNiltM84K3Rvi1PWci9/lSSbOijZq4MPvbleyy5XpM56L5TYWvNPptKixDmAEzDif1Kvf2oMzGwYQmcfCBKsFcfQX9M8czOAmztVvR10qeyhPyjJxVrRZFbDPrmcTtpjUodCT6v32IGyx4/e0vsQJ3kcwAEQmkra5JIYPh3IvkHtCPnGvfrN8b6qk4SwBnYwJYD9dz3Ee93WT7w0jsx1/hKGIk91OZ8uPY/Y9U/pIG90dsxnRci/INwM6KeGbJSHsqyu6/gZfOyvqZEQA++16Tlr4ikJvmnnoif/FMMRBm9P58184ESvtbiAymbTRb2Fkps3GgdwD5F6QT9ICWPipgjNnyRuyTaUZFbDPruekKjRm84zdB3fYI2GyZrsMt9qj8Zatfk4tUZjkWD9ps9J2TfZNjMjcA/JJYvhm+Qlhv+cL6BJ5X8uh6rcRCpLY9dxR24ED6FJZmfc176Ib5qMWw61dznNwK0wyx+6N7zg3iZVg+FK8bEZXPGfVoZe9H/XWHphkAWrwXfsELETh7WvjsOWkKplw6+fkJBMmZEUewFbtpFlQZPIhCzpIABdzZvAWdMET6JfZiu4kK/pN5fc5HSszMAS/RD12mbvZGlFeu5x31HPojd1WKcZkRlmj34P9QXtgptt5i/OAUEhSZj7n42dWdGabypb5kW7OEWkA+61+ZZ/QpCumCs56zXkynuPcMLajHGMjOF5Nbk+/d24Q/4PheJVrfSkh3kQVnkLfTATLsYVRjA7/ye6fCd5nUfw+AF5PWouj7LJT1Q06ot4nOtKZBiX1Nyg9Upp8vm8Qahsa4JWc7HKhvQFTrC3OWzbYTeZXozv+6NwgXnY6wbfHfDMDonyqnWGeC7ER5znvq8HwcWh8EaTKnekM40j4r0Phg1o6a25qQlosf2KOUgjLHtH2yulTEJHIAtjPzGcdBzbHiewPXcxJSW7GWy2YZG/DeLRoG89ahsrMWNQ8uyeWorgKnShJRmEnJlnbMMF5X+naGEf2c16YeV/VZv5UFbdDF/yS8JUQVtFmWVOi2qIyugBWrH6TPvEqFwnfQoc0FKvWOoAT7B1ocJ7eB1l70c/ei15Wa+aEpe44ePis4VanaeyxS9FilWOL3QXrra5Yi25YYXfHW+jhfDXHdomyujvvn+HOqPHx1m4MxB70t/eht7UfNXYrulkHnX6h9vfVQed9JeuMpTt7q12ODVYF1tgVaHL+DW87D7K6tsOUyVdJ737ubMPCJUoHNkRZBUcSwH6q37FTr0Aa+a2CiSg90tT93NHrMx6BiqiqYOMOY8gnyWt+C0lTdxIRqUvzvUI1I6I6qCH0APZT/aat65mIyKs0B7BqRkS1O1ZsKuA0V78iu6Qgewg7EVGW3Bd4b2gXpyo43DFg5wlDdQuwtI79CpnhJxMMOk+zH9I4GbUNg3lQO1EKSeCunPXC4X/Oyu6RkKaVIh3FaUZ0qBtxlFSfcq3Kxhtp2XQjFwneNc++knO7NXnTbVi4OBPCFbXVIKJ0kPf+azMewr7m7ZmPjiSAZHcouWcm5Xx0L3xuUdmAlvn3ISThdkFz7NeTYqfVyxuR3U9E6ZAN30JUN6dIAl9jwSEKLYBVz/tN89ivlzdPtiuKiJKtuWl10a+Vh/g08nVmcIiTsYyfhJXWrmfhJYBZAROlw6pZc4t+rdxDWAV7E+ZkrPACWKH7WarftE4kUHlyZQgTJRvf48VTrYLD7IYOJYBVu5/JGy9dU0SUDjvXb0JaKc8fCqkb2uguaG684Y3MhiYionbKVXBI3dDhBLBi93OapXXchoj04r3Eu7C6oQMPYNXu5zRPviIiIj1M7oY2tgs6rZOviIhIH5O7oYMPYHY/ExFRzITRDR1oALP7OVzcE5oo2fgeV2NqN7SRXdDsfubECSIiXUzthg42gNn9TEQUKT7Mqwu6Gzq4AI7gcGMiIqJcTOyGDiyAS9razoUCbr5BRES6qQ5tqmZZUf9uGITdz+o4OYMoHVTe6+yGbqcSwrbCGfbFCi6AFc/+Jb5ZiIiCoNLDGuQ4sFEVMLuf26lsns4KmIgoP9POCA4kgHn6ERFRMFQettN8IlJnJi1zNaYC5vjvEeyCJiI3Kqee8Z7iT1DrgcsQABm0tkBh4lGEySXvpcouJehebqGb847tUlqCMufRucRqf5e12TYOtAH7D7ZhzwFgd6uNnfvbYIOIOpOhzuVPzIEJAglglUFrbj95hMrTKseA46tXt1IMrirFQOdjQI9S9K0sQ59uJejdvQQ9u5aguqtaR9X2fW3Y5nxs2d2GTXvasHHnAazbdRBrdxzEaudj656DoPjhLOjwSaYF8UCrP4BlsNr2/q1y+8l2fKMkW0NNKUb2Ksfw3l0wrGcZhlaXoaYimJGg6kPhXV+d+/Mte9uwvOUA3mk+gLe27MebW1vR1MJQjgMJ4ZamNZ6+Ru4tvM/6nIjVdPcsaKQ9gDOLli1vHdBsFP6w+jXX6LoyjO/TFWP7dcFJdeXK1WwQJPgnVHTBBOd7A7pn/k6q5kWbW/Haxla8umEvlmw5AKKkkcwxodgJpAvaKwbwEVyCFG+1TqhNPq4rTh3QBZMGdEWNQYFbDHlAOHNg18yHMzCEFieQ563bh5fX7cfcd/eh2amaKZ7k3sJ7rTqZiOX07c6CRvoDmBtwUMrUdS/FOYMrcM6grjilfxckiTxAvLehW+ZDvLJ+P+as2Yc5q/di8252V0dFtQua2pkyEcuICpgbcByxceFSeMUZ0OErLbFwfn0FzmuowOnHdUVayAOGfPz7pCq86FTEf2/ai2dW7sXBNs65DpO851dhrqevYQD7E8RELL0BrDgBi9qpvkHYBR2eUb3LcfHQbrjQ+ehelu7FdvLgIR//flo1nlq+B084H0u3tILMxYlY7UyZiBV5BczGcAR3qzGXdMFeOrwbJvRNVhezDvIgcvmI7pmPBRv3489v7cHfmvaAgiMP3Srd0BwHPsKEiVhaA5gzoP1RaQxDGieDguH0MuNKCZaRPTCoqhRUmDygyMd143rg0Td34+Flu8HeaXOwG/oIlQCWjGvTOBErXlM0E45vDjOUO1n7sTGV+OOVffGZSdUMXwWDqsoy106uoVzLcl5C7eobz4BXvMeYRWsAq5ybyB2w2m1YuAQqVN6E5O7qEyvx0OV98a/jK9Gzgs+nfsk1lGsp11SuLemjOveDIdxOJXt0nw3MO0yMcfKVPv80rBse+EAf3DShMrOWl/SSayrXVq6xXGvSQ+UeoPqwT/ppHQNW2QOaY8DtuP9zNCYOcMYrx1bipD6cXBWGAZWl+PzkGlzihPC9r+/E/HX7QRQFlezRvRSJj/qGUAlgrv9VJwcgfMEJgu+d14vhGwG55nLt5XcgvwtSozoOzG5oM+gLYFkf5RGr33aqXUKsgNV8YER3/Pr9dXgfu0IjJ7+DX19Wl/mdkHeq9wB2Q7dTyiCFrHNjxE5Yaaey+xWXH3k3pLoMnz6lCpMHpmfnqjjoUW7h5lOrccZxXfGTV3Zg1XYeAOGFynpgMoO2CjizBtgjVsB8Eg3LFSN7YMaldQxfg8nvRn5H8rui4rEbOr44BhxTXH5UHFkGc8fZtZm9i0vSvXNkLMjvSH5X8jvjMrBg8eFfrQhUKTZd/12gyMgbQKX7mWO/xZEj9X72vjqcW18Bihf5ncnv7kz2WBSU3ZbSK1bB0a8F1hbA3IQjPAzgwq4dW4lvNPZEXTc+Y8aV/O7kdyi/S8pPtUeMVXC0tN2dVNYAp51K9SvY/eyuW7mFO86pxXXjeNNOCvldyu9UfreUm59dsTgWHJ1Iy4M0T8JSffLk7Gd3w3uW4ccX9sa5Q9jlnDTyO5XfrfyOKTcuSfJOdTMOaML+uQiojv0KVr+5nT2oK+66sBeG1vIGnVTyu5Xfsfyu6Viq9wZWwdFhAEdANXxZ/eYm59B+7dyeqChjc046+R3L75q9HMdSnYwlOBYcDd6xQsaGrtcVTvh+7tRqULrImPAV3D3rGH6qYN6bwhdZAKd1/NdP9cvu56NdO7YH/p3hm1ryu5c2QEf4qYLl3pTGrugos4gVcIj4hKnPTadU4bpxVaB0kzYgbYGO8POgzntUuPQEsMbNqZPKz8QrVr9Hk8rn6tGsfKidtAX2hBzhpwrmhKwiaco8VsAhUQ1fwWMHj5DDFDj2R51Jm/g0K+HD/DywL39iDigcDOAQ+GnQUv1y56t2/8+5wX6YlS+5kLbx/xjCGXLP8LNqgiEcDgZwwKTr2U+XDrue290woQpXMXypAGkj0lbI372Ds6LDwQAOkJ9xX8F1v+2uG9sDHzmR4UvFkbZyHWdHZ4ybehVUyb2LIRysyLYNisMypM5PgfI9ywESxXzvOsKX1a9UNN1xLWc7k0fSZnYesPHQkt1Is+yErJamNVCRvYf1Gz+64Gtz3S+L/dq04r59OWQbUueuY/n/G7EUfcePytuoMq/zEb6C4Quc31DhjOlxdiupkbazbU8bnmnaizSTe8lrMx6CKrmXFSo8chUc2fun/P3Qi88xtuiS7yuqmd9auqB1HlBsApmAkO8XIg3KbZKCfJ3fCQzsegbG9u2C/zqrFkR+SBuStpRmfidkCbmnuXVHF9Pbx67s3DgG3EmxDSXXejn5Wh2zB9Ne/dZ1L8WXzqwBkQ7SlqRNpZncU/yupsg1JlzsUJuOwsQkuopOBnAHXsdtOzYov2O+WX4mTSTFrWdUo3+PdN8wSR9pS9Km0k7Hg33nEPZyz+PM6mNpCeC2kpLZSACVAM1WvTrCl2t+gc9MrMak/jxujvSSNiVtK83k3qLjAT87BKcSpjruk0kSWQVs2nZnqk9mujYw56xn4JJh3fGhUdzlioIhbUvaWJrpGA8WfiaaJqEK1lV0sgv6kCifzBi+wLDaMvznaVxuRMGSNiZtLc3kXhPlRE/TTl2K8nvRE8BNd89CjEX5RCZPpFxyBNx8WjVKSywQBUnamLS1tNMxKcsPk6pgpQDWlHmp74LWNXlKFSddAddPqMJJfdK9VITCI23tem5Xmbn3RBXCPHWpnbYAtoFZ8MiEXwDDN1qnHdcVH+U2kxQyaXPS9tIuyt63QvsthEGlElfJOjeRjgFH3Q0R5bq0KJ8+TVFqIfUzUyk60vZKUz7qoWtmtKq0L0uKNICjfPrxe0qRKmnw50y7mUcMOm5yboBDqrnel6Ihbe8mPgBGek+KeoMOlR5Qy7ZnQRN9XdCWdQcURBGCUY37ysxDdju3O6V/F3xoJJccUbSkDUpbpPZeuShmR0e1QYcJ1be+8qN5KHveIwAAD75JREFUXhNqJzU6PToNXr5s/87d6HlCPcISZfhytvMR086uTf32gGSGhpoy/PntPSCgtmFw5k/V05NUZQsxOfQhLCueeBYq2lbdMwWaaL0DWrWTpnoN4Nad7ceFhXHhowpfebLsN34MqJ1MgLloaDcQmUAeBPcftPH6plZQOkJYeQjStqfZLfO17fyotwTpeepKJ4CnwqMwLryMMzS/vQphkjGVkZdfxPHeDvr1KMXXzq1FicU1v2SOk/t1wZMr9mJXqw1qD2HpsZMQ3te8HWEJIwv8FGJtJSV3ZHp7NdEbwIrd0CKoCy//3jXPzg99rDk7u7CilpM8OpKZpyN7l4PIJPJAWFlegufW7AMdke25C7Mazm5zKVnQpVLvPBG/vaD2yunXQSP9g3CKVbDQGcLZ4JWLne3mDouM90rlS0c7uW85PjuJDyRkpuG9yrFgwz5s2NUGOkKq4bArYbHtUI+lrqLM9xCk5u5noT+Aayc1qAawyIaw/Kly4aMM3o445nus/5xcg4GV6d6Hl8xW16MMT6/ghKzO9jrhG/aYsOh46INqEGczwe8QpM7JV1n6A9jphrZqJgKW1QhFHbcpkz8t53/5uiLkNRK2JgSvkCdFzng+2nsGV+CaMZUgMtnAylIsbz6AldsPgI54fcYfEKVsEMufsnIm9EwIoPoVgc2EsepvmOn8yxuhUY/+dcf8XaBju85Fl2OnSmx7JjzisqOj/fTi3hjNsV+KgSVbWnHTE1tA7VbOegGrZs2FZ879M/OnZU1DQMLKhLaV0wPJysD6A2VjDsu2G6FRqBOpJHxX3dO+uUj9DfBKGiwDuN35DRUMX4oNaavSZp9p2guCWvgi02WbuX+WDLk+sBAOJROyDxIBCG4rSjmuKcBvPEiy2fbh8IX65tvy5EjAh0fzsAWKF7bZdsr3sA73frmX6jzAIFQdC7EABLoXdBwvvHy/9srpRw22q26zqfrkmCRThnTFiF6sfilepM1OGVKBtNN1D8vcU+NWkAUcviL4vQBb5t+nujY4dDLQvuqeY9d5+VjfLLI7y6TRLafXZjbfIIqb3t1K8Pjy9M6IlupXdeZzrhnDMonJ7wTdsGQKsVxZoFkopyHF4emnzbKm5HvaYRXs3aQBXTGuD6tfiqexfbtk2nBaKd+78tzrM/dYw7MgVy9oUEIrTUx9+slcbMu6LjNmnQ+rYM9uPKUK9TVc90vxVVFmYebK9E3G0l39diRZYPc8dbaf/SIC49YLGpBQzwM27enn8JNOofDNvp5VcNHqq8sya3+J4kzasLTltAmi+j2Kc8/NLO0xqRoOYcy3s9AH50yohA9XvSune7vYsslI7aRpUCAVcJr2hf7omB44qQ/PWaX4299mY966/UiLIKvfzg7ngUzWjbJ3NILwFZHMjsl0QbTMvyPsID4qeBVPtFD9nmUrt7RsTykr1r98di26lvLEI4o/GUb53eJdSAvlXa8Ud4s6lAeRBHE2E5ye0PsQgcjvkCVDrr898w8B7pZy6CLfUWxXcyEl9TconVkmpyOl4WjCi4d2w61n1IAoKb71wnY8sTzaLW7DoLzrFfTtFhXHTFAV+fqQ7NOP7opYLrBl2zMy5zf6qHhzYRWc302nVOO4Si49ouToVm7hqRQc0hB29ZvzX5XNBJmoZdtNTlBCxzLWIDNBlbF9hNmnIOfiNxazp3R2w4+wnmpYBec2uLoMv76sDkRJ8/HHNmN1gg9pMKH6zUclE5zAnSX7+Udd6bqJ1yBdw42NOf8+goubaQwKXSQSvhLCSfWJsZX45DieekTJ88vXduJXr+9EUs2ZdieURDSBKcOgTFDBWTI+qFbBST4p6d739cbxPbn5BiXPiuZWXPeXZJ6SZHr1m1ShrgNOHMU1bNLQozjcOmgje5czfCmxjq8tz7TxJAp83S/lxAD2wU+3SxJPSjp7UHq37aN0SGIb93MviqzrOSEYwH4pPgFKBZy0KvisQdz5ipItaW3cT9czq1//GMA++XkCfG3GQ0iKhppSDK3lvs+UbNLGpa0nhZ9tcln9+scA1sHHk2BSQvj0Aax+KR2S0tZ9DYOx+tWCAayBnyfBpHRFTxrI8V9KhyS0dV9dz2D1qwsDWBM5TxiK4j4hq0uphUn9efACpYO09S4x3+fc1wltrH61YQDr0nT3rOxuXF5JBRznED6lXzkXlFNqSFuXNh9XfrueWf3qwwDWSPW8YBHntcEn92f3M6VLnNs8u57NwQDWSbY/89E9E9cq+OQ+3HyD0iWubZ4Tr8zCANZMnhD9dEXHrQqucMbCTqzj+C+li7T5irJ4Dbz4mXgl9zRWv/oxgAPgpys6bsuSTmT1Syl1Yl282r6frmc5VQikHQM4CD67ouMUwqMSujcuUSFxavuceGUmBnBA/K4Njst48KheDGBKp7i0fa75NRcDOEB+1gbLGyYOITycAUwpFYe27zd8OfEqWAzgIPlYGyxMX5pU3bUEAyqTsy8ukRfS9uU9YCq5d/gNX1a/wWIAB8zPhCxhchV8fA0PX6B0M/k94PfewfANHgM4aD4nZMlTrKmTshp4+hGlnKnvAQlfX71n7HoOBQM4BH7WBgtTJ2UNqWYAU7qZ+B7wO+7LNb/hYQCHxG9XtInjwYOrOP5L6Wbae8D3pCv4v1dR8RjAYfHZFS2kK9qkEB7ICViUcqa9B/yGb+YeJfcqCgUDOESZbh2fIWxSV/SAKnZBU7qZ9B7wPVeEs55DxwAOWVLGg2srSlDCMwgp5eQ9IO+FqPmddMVx32gwgCNgr5yuvEGHMGGTjp4Gr38kClPU7wUt474+70mkhnfRiPjZJUtEHcImb0BAFKYo3ws6wtfvvYjU8S4aFQ2TsqIM4Z4GdLsRmSCq94KO8OWkq2hxGmuE7Jb5s62aiYBlNUJRdtyntmEwwjS+XxdMHtgVRGm3cON+LN3SijDpCl+O+0aLZUzE/E7KElFUwuyCJmoX9ntBy5gvJ10ZgXdRA+hY+B52CFd2YdMhEmG+F7RUvuCkK1PwLmoCZwxGx0SIMEO4kkuAiTLCei/oCl/u82wOBrApNEzKEmGFcLdyNh0iEcZ7QWf4suvZHLyLGkTHeLAII4S7lnEXDiIR9HuB4ZtcDGDDyNhMHEK4C7fBIsoI8r2gbcyXk66MxAA2kM4QDurwhlIGMFFGUO8FneHLSVdmYgAbSlcIywbtQVTCpZYNIgrmvcDwTQcGsMHi0h1NRPowfNODAWw4U0O4DeyCJhI63wvSY8XwTQ8GcAzoDOE50+7UMi58sK0NRKTnvSDvSQlfHe9Nhm98MIBjQlcICx3jwq0HQUTw/15g+KYXAzhGdIaw3y7pfQxgogw/7wV5D0r46sDwjR8GcMyYEsJ7D7ALmkiovhd0jfcKhm88MYBjSHcIqzyB7zrAZUhEwut7QWeXs2D4xhcDOKZ0hrDcCGRylpdqeOd+VsBEwst7geFLHfFMmxiTYwwt226EJtnusPrGMwq+dsc+VsBEotj3grY9nQ/JhK+Go0wpOgzgOJNjDAGrZMj1t8OypkGD7PaVEsI1DYNcX9fMWVhEGYXeC/J+kvDVuS0sK99kKAXFnt0yf7ZVM9GJYqsRGuxr3o4NCxdn/rm2YXDO1/SqKMWFQ7uBKO3+b9kevLszdwhL8C579KnMe0ob255mr7rnOlDsMYATQncIC3liz3aZdQ7iHuUW3j+8O4jS7qGlu7B179HjwPLeWfbok9h46EFWGx4pmCjsgk6QzBuz4cbZJbY9ExrlGhtu4RgwUUbn94Lusd6sNsuagpXTZ4ESgxv6JpRVf8NM55fbCM2GNE7OBHF5CfD0R/qDKO0ueGA9WtuCGesVHO9NLnZBJ1XL/Pt0d0ln/rWHbi5V9YNx6Qnd0b2cz3CUXpt3t+F3S3Yd3lRD61iv4HhvojGAEyyIcWGRHRvesd/GP51zAojS6nd/fws/+sJP9Aev4Hhv4jGAEy6oEBbzF6zI/Nl4+jAQpcnsF5fjk7f+Hnf97O8Igoz3Ot3O94ESjf2HadFwY6Nl27cHMS4s/vuz5+P2f7sAREkmwXvHXU9n/gzC4c01mu6eBUo8BnDK6Ny0IxcGMSVR0MErONkqfRjAKRR0CAsGMSVBGMErMkuMWPWmDgM4xRjERO7u+OHT+MpdzyBIrHrTjQGccmGEsGAQU1yEFrwc6009BjBlMIgp7cII3gwuL6JDGMB0WFghLCSIZfnSuacPBVFUwhrjFax6qTMGMB0jzCAWrIopbGEGbwarXsqBAUy5BbxuOBcJYsEwpiCEHrpg1Uv5MYApr7Cr4SxWxaRDNmzDDt4MVr1UAAOYCnOq4ZK2tnOjCmLBMCYvoqh2s1j1UrEYwFS0TDUsIghiwaqY8pGwnfXiO5j90nIGL8UCA5g8izqIZeb0uacN5SxqOlzpZv85CgxeUsUAJmVRjQ93xm7q9Ih0TLcTBi/5xQAm30wJYsHqOHmi7lrujMFLujCASRuTgjiL1XE8RTmJyg2Dl3RjAJN2JgaxyFbHgoFsjmzImlTldsbTiigIDGAKjKlB3BFDOVxxCNssVrwUNAYwBS7qWdNeMZT1MW38thgMXgoLA5hCFYeqOJfsWLJM7hKc4HW0zpVtx7+Lg8OhKxi8FBIGMEUiblWxm2wQZyvmpAZ0x4DN/P8YhmwurHYpSgxgipyEsXMTbAzz4IewxCWgkxqwuTB0yRQMYDJHhHtOm6BzKGdDu6NsgLvJBmhWNkiP+rsEhmoxGLxkGgYwGSnJVTGFh6FLJmMAk/EYxuQFJ1RRXDCAKVaSMnmL9JHAzfzJSpdihgFM8XVozJjVcfqwyqUkYABTYrA6TjaO51LSMIApmVgdxx67linpGMCUDtklToIVsnGyYWvZ9qy2kpLZDFxKAwYwpRdDORIMW6J2DGCijhjKWjFsidwxgIkK6RDKMqYsf3Jc+WjZoBUMW6LiMICJ/OhYMSO5AZ0zYAVDlkgZA5goSC4BLUwI6Y7BmsWAJQoHA5jIJE5gd/y/HcO7o45BniXB2fH/Hw7RjhioRMZgABMREUWgBERERBQ6BjAREVEEGMBEREQRYAATERFFgAFMREQUAQYwERFRBBjAREREEWAAExERRYABTEREFAEGMBERUQQYwERERBFgABMREUWAAUxERBQBBjAREVEEGMBEREQRYAATERFFgAFMREQUAQYwERFRBBjAREREEWAAExERRYABTEREFAEGMBERUQQYwERERBFgABMREUWAAUxERBQBBjAREVEEGMBEREQRYAATERFFgAFMREQUAQYwERFRBBjAREREEWAAExERRYABTEREFAEGMBERUQQYwERERBFgABMREUWAAUxERBQBBjAREVEEGMBEREQRYAATERFF4P8HAAD//9sPPG8AAAAGSURBVAMAgwH5vqHr3PMAAAAASUVORK5CYII=",
  sleepy: "data:image/png;base64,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",
  surprised: "data:image/png;base64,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",
  side: "data:image/png;base64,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",
} as const;

function TurnerBird({ x, y, flip, clock }: { x: number; y: number; flip: boolean; clock: number }) {
  const dir = flip ? -1 : 1;
  return (
    <g transform={`translate(${x} ${y}) scale(${dir} 1)`}>
      <image href={AOMARU.side} x={-36} y={-42} width={72} height={78} />
      {/* 縄を持つ羽（小物1点。中心へ伸ばす従来描画を重ねる） */}
      <ellipse cx={34} cy={-16 + Math.sin(clock * 8) * 3} rx={20} ry={9} fill={BLUE} transform={`rotate(-24 22 -10)`} />
    </g>
  );
}
