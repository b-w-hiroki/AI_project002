import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { AOMARU } from "./aomaru";
import { AudioEngine } from "./audio";
import {
EMPTY_TAP_LIMIT,
EMPTY_TAP_WINDOW_SEC,
FEVER_COMBO,
GOLD_LIGHTS,
LIGHTS_TOTAL,
MISS_DIM,
JUDGE_BASE,
JUDGE_WINDOWS_MS,
SONGS,
accuracyPercent,
buildSong,
clampLights,
isFever,
isPlausibleScore,
judgeDelta,
longCompleteBonus,
longTickScore,
phaseFor,
rankFor,
registerEmptyTap,
sanitizeCounts,
sanitizeScore,
scoreFor,
type BuiltSong,
type ChartNote,
type Counts,
type Judge,
type SongDef,
} from "./game";

const LANE_COLORS = ["#2e7fb8", "#3a9ad9", "#256b9c", "#57b0e0"];
const GOLD = "#f2c230";
const INK = "#22303c";
const LANE_KEYS = ["D", "F", "J", "K"];
const JUDGE_LABEL: Record<Judge, string> = {
  perfect: "PERFECT",
  great: "GREAT",
  good: "GOOD",
  miss: "MISS",
};
const JUDGE_COLOR: Record<Judge, string> = {
  perfect: "#c99300",
  great: "#2e7fb8",
  good: "#5b7a8c",
  miss: "#a33b2e",
};

type Screen = "title" | "play" | "result";
type NoteState = "pending" | "holding" | "done" | "miss" | "broken";

interface LiveNote {
  note: ChartNote;
  state: NoteState;
  tickAcc: number;
  // Released inside the end-of-hold grace window: completion bonus earned.
  // A hold merely forgotten by a pause earns no bonus.
  graceRelease: boolean;
}

interface Ring {
  lane: number;
  at: number; // performance.now() of the tap
  big: boolean;
  empty: boolean;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  color: string;
}

interface PlayState {
  playId: number;
  song: SongDef;
  built: BuiltSong;
  notes: LiveNote[];
  combo: number;
  maxCombo: number;
  score: number;
  counts: Counts;
  // Every physical input (one finger, the mouse, one key) is tracked by id,
  // so lifting one of two fingers on the same lane does not release the
  // lane, and a missed pointerup/keyup can be cleared without killing it.
  inputs: Map<string, number>;
  pressed: Set<number>;
  flashAt: number[];
  particles: Particle[];
  rings: Ring[];
  laneGlow: number[]; // afterglow of recent taps, decays over seconds
  feverAnnounced: boolean;
  lights: number;
  goldHits: number;
  phaseAnnounced: number;
  emptyTapTimes: number[];
  countClicked: number;
  finished: boolean;
  paused: boolean;
  lastPos: number;
}

interface ResultData {
  playId: number;
  song: SongDef;
  score: number;
  counts: Counts;
  maxCombo: number;
  accuracy: number;
  lights: number;
  goldHits: number;
  rank: string;
  title: string;
  isBest: boolean | null;
  previousBest: number | null;
  saveState: "saving" | "saved" | "error" | "rejected";
}

interface Settings {
  offsetMs: number;
  musicOn: boolean;
  sfxOn: boolean;
}

const buzz = (ms: number) => {
  try {
    navigator.vibrate?.(ms);
  } catch {
    // Haptics are a garnish; never let them break a tap.
  }
};

const reducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function App() {
  const queryClient = useQueryClient();
  const stateQuery = useQuery({
    queryKey: ["state"],
    queryFn: () => api.getState({}),
  });

  const [screen, setScreen] = useState<Screen>("title");
  const [selectedId, setSelectedId] = useState(SONGS[0]?.id ?? "");
  const [localSettings, setLocalSettings] = useState<Settings | null>(null);
  const settings: Settings =
    localSettings ??
    stateQuery.data?.settings ?? { offsetMs: 0, musicOn: true, sfxOn: true };
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const [previewId, setPreviewId] = useState<string | null>(null);
  const [result, setResult] = useState<ResultData | null>(null);
  const [hud, setHud] = useState({ score: 0, combo: 0, fever: false, lights: 0, phase: "ゆうがた" });
  const [phaseBanner, setPhaseBanner] = useState<{ text: string; key: number } | null>(null);
  const [judgePop, setJudgePop] = useState<{ judge: Judge; key: number } | null>(null);
  const [feverBanner, setFeverBanner] = useState(0);
  const [comboBreakBanner, setComboBreakBanner] = useState(0);
  const [paused, setPaused] = useState(false);
  const [countIn, setCountIn] = useState<number | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [settingsSaveError, setSettingsSaveError] = useState(false);
  // Brief input lockout after returning to the title: the second tap of a
  // double-tap on 「曲をえらぶ」/「やめる」 must not land on the start button
  // or a song card underneath.
  const [titleLocked, setTitleLocked] = useState(false);

  const engineRef = useRef<AudioEngine | null>(null);
  const playRef = useRef<PlayState | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const progressRef = useRef<HTMLDivElement | null>(null);
  const previewTimer = useRef<number | null>(null);
  const judgeKey = useRef(0);
  const playSeq = useRef(0);
  const pauseBusy = useRef(false);
  const settingsSaveTimer = useRef<number | null>(null);
  const titleLockTimer = useRef<number | null>(null);

  const arriveTitle = useCallback(() => {
    setScreen("title");
    setTitleLocked(true);
    if (titleLockTimer.current !== null)
      window.clearTimeout(titleLockTimer.current);
    titleLockTimer.current = window.setTimeout(() => {
      titleLockTimer.current = null;
      setTitleLocked(false);
    }, 300);
  }, []);

  const engine = () => {
    if (!engineRef.current) engineRef.current = new AudioEngine();
    const e = engineRef.current;
    e.setMusicOn(settingsRef.current.musicOn);
    e.setSfxOn(settingsRef.current.sfxOn);
    return e;
  };

  const saveSettings = useMutation({
    mutationFn: (s: Settings) => api.saveSettings(s),
    onSuccess: () => setSettingsSaveError(false),
    onError: () => setSettingsSaveError(true),
  });
  const updateSettings = (patch: Partial<Settings>) => {
    const next = { ...settingsRef.current, ...patch };
    setLocalSettings(next);
    settingsRef.current = next;
    engineRef.current?.setMusicOn(next.musicOn);
    engineRef.current?.setSfxOn(next.sfxOn);
    // The offset slider fires per step; debounce so saves cannot land out
    // of order and silently revert the value the player just chose.
    if (settingsSaveTimer.current !== null)
      window.clearTimeout(settingsSaveTimer.current);
    settingsSaveTimer.current = window.setTimeout(() => {
      settingsSaveTimer.current = null;
      saveSettings.mutate(settingsRef.current);
    }, 400);
  };

  const recordPlay = useMutation({
    mutationFn: (r: ResultData) =>
      api.recordPlay({
        songId: r.song.id,
        score: r.score,
        perfect: r.counts.perfect,
        great: r.counts.great,
        good: r.counts.good,
        miss: r.counts.miss,
        maxCombo: r.maxCombo,
        accuracy: Math.round(r.accuracy * 10) / 10,
        rank: r.rank,
      }),
    onSuccess: (data, r) => {
      setResult((prev) =>
        // Only merge into the result this save belongs to: a slow save from
        // the previous play must not decorate the next play's result.
        prev && prev.playId === r.playId
          ? {
              ...prev,
              // A rejected (implausible) result is never celebrated.
              isBest: data.accepted && data.isBest,
              previousBest: data.previousBest,
              saveState: data.accepted ? "saved" : "rejected",
            }
          : prev,
      );
      void queryClient.invalidateQueries({ queryKey: ["state"] });
    },
    onError: (_err, r) => {
      setResult((prev) =>
        prev && prev.playId === r.playId
          ? { ...prev, saveState: "error" }
          : prev,
      );
    },
  });

  const retryRecord = () => {
    if (!result) return;
    setResult({ ...result, saveState: "saving" });
    recordPlay.mutate(result);
  };

  const selected = SONGS.find((s) => s.id === selectedId) ?? SONGS[0]!;
  const builtCache = useMemo(() => {
    const map = new Map<string, BuiltSong>();
    for (const s of SONGS) map.set(s.id, buildSong(s));
    return map;
  }, []);
  const bests = stateQuery.data?.bests ?? [];
  const history = stateQuery.data?.history ?? [];

  // ------------------------------------------------------------ preview
  const stopPreview = useCallback(() => {
    if (previewTimer.current !== null) {
      window.clearTimeout(previewTimer.current);
      previewTimer.current = null;
    }
    engineRef.current?.stopScheduler();
    engineRef.current?.setPreviewOverride(false);
    setPreviewId(null);
  }, []);

  const togglePreview = (song: SongDef) => {
    if (previewId === song.id) {
      stopPreview();
      return;
    }
    stopPreview();
    const built = builtCache.get(song.id);
    if (!built) return;
    try {
      const e = engine();
      e.ensure();
      setAudioError(null);
      // Audible even when the music setting is off (explicit request).
      e.setPreviewOverride(true);
      const previewSec = 8;
      e.startSong(
        built.events.filter((ev) => ev.time < previewSec),
        0.05,
      );
      setPreviewId(song.id);
      previewTimer.current = window.setTimeout(stopPreview, previewSec * 1000 + 200);
    } catch {
      setAudioError("音を出せませんでした。もう一度試聴ボタンを押してください");
    }
  };

  // ------------------------------------------------------------ play flow
  const finishPlay = useCallback(() => {
    const p = playRef.current;
    if (!p || p.finished) return;
    p.finished = true;
    p.inputs.clear();
    p.pressed.clear();
    engineRef.current?.stopScheduler();
    const counts = sanitizeCounts(p.counts);
    // Never display or save a score that disagrees with the judgment
    // breakdown; fall back to the base sum recomputed from the counts.
    const score = sanitizeScore(p.score, counts);
    const accuracy = accuracyPercent(counts);
    const { rank, title } = rankFor(accuracy);
    const data: ResultData = {
      playId: p.playId,
      song: p.song,
      score,
      counts,
      maxCombo: p.maxCombo,
      accuracy,
      lights: clampLights(p.lights),
      goldHits: p.goldHits,
      rank,
      title,
      isBest: null,
      previousBest: null,
      saveState: "saving",
    };
    setResult(data);
    setScreen("result");
    if (rank === "S" || rank === "A") engineRef.current?.fanfare();
    recordPlay.mutate(data);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startPlay = (song: SongDef) => {
    stopPreview();
    const built = builtCache.get(song.id) ?? buildSong(song);
    let e: AudioEngine;
    try {
      e = engine();
      e.ensure();
      setAudioError(null);
    } catch {
      setAudioError("音を出せませんでした。もう一度スタートを押してください");
      return;
    }
    playSeq.current += 1;
    playRef.current = {
      playId: playSeq.current,
      song,
      built,
      notes: built.notes.map((note) => ({
        note,
        state: "pending" as NoteState,
        tickAcc: 0,
        graceRelease: false,
      })),
      combo: 0,
      maxCombo: 0,
      score: 0,
      counts: { perfect: 0, great: 0, good: 0, miss: 0 },
      inputs: new Map(),
      pressed: new Set(),
      flashAt: [0, 0, 0, 0],
      particles: [],
      rings: [],
      laneGlow: [0, 0, 0, 0],
      feverAnnounced: false,
      lights: 0,
      goldHits: 0,
      phaseAnnounced: 0,
      emptyTapTimes: [],
      countClicked: 0,
      finished: false,
      paused: false,
      lastPos: -999,
    };
    setHud({ score: 0, combo: 0, fever: false, lights: 0, phase: "ゆうがた" });
    setPhaseBanner(null);
    setJudgePop(null);
    setPaused(false);
    setScreen("play");
    const beat = 60 / song.bpm;
    e.startSong(built.events, beat * 4 + 0.1); // 4-beat count-in
  };

  const quitPlay = () => {
    engineRef.current?.stopScheduler();
    void engineRef.current?.resume().catch(() => {});
    playRef.current = null;
    setPaused(false);
    setCountIn(null);
    arriveTitle();
  };

  // Serialized: a fast double-tap on pause/resume must not leave the audio
  // clock and the paused flag disagreeing (song running behind the pause
  // overlay, or a frozen song with no overlay).
  const setPausedState = useCallback(async (want: boolean) => {
    const p = playRef.current;
    if (!p || p.finished || pauseBusy.current || p.paused === want) return;
    pauseBusy.current = true;
    try {
      if (want) {
        // Stop judging/miss processing immediately; inputs held through the
        // pause are forgotten without breaking a long note.
        p.paused = true;
        p.inputs.clear();
        p.pressed.clear();
        setPaused(true);
        await engineRef.current?.pause();
      } else {
        p.paused = false;
        setPaused(false);
        await engineRef.current?.resume();
      }
    } catch {
      // Audio would not change state: stay paused rather than run blind.
      if (playRef.current === p) {
        p.paused = true;
        setPaused(true);
      }
    } finally {
      pauseBusy.current = false;
    }
  }, []);

  const togglePause = useCallback(() => {
    const p = playRef.current;
    if (p) void setPausedState(!p.paused);
  }, [setPausedState]);

  const syncHud = (p: PlayState) =>
    setHud({
      score: Number.isFinite(p.score) ? Math.max(0, Math.round(p.score)) : 0,
      combo: Math.max(0, p.combo),
      fever: isFever(p.combo),
      lights: clampLights(p.lights),
      phase: phaseFor(
        p.built.durationSec > 0
          ? (engineRef.current?.position() ?? 0) / p.built.durationSec
          : 0,
      ).label,
    });

  const showJudge = (judge: Judge) => {
    judgeKey.current += 1;
    setJudgePop({ judge, key: judgeKey.current });
  };

  const burst = (p: PlayState, lane: number, big: boolean) => {
    if (reducedMotion()) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const x = (lane + 0.5) * (w / 4);
    const y = h * 0.78;
    const n = big ? 16 : 8;
    for (let i = 0; i < n; i++) {
      const ang = Math.random() * Math.PI * 2;
      const sp = 60 + Math.random() * (big ? 220 : 130);
      p.particles.push({
        x,
        y,
        vx: Math.cos(ang) * sp,
        vy: Math.sin(ang) * sp - 60,
        life: 0.45,
        color: LANE_COLORS[lane] ?? "#fff",
      });
    }
  };

  const pressLane = useCallback((lane: number, inputId: string) => {
    const p = playRef.current;
    const e = engineRef.current;
    if (!p || !e || p.finished || p.paused) return;
    if (p.inputs.has(inputId)) return; // key repeat / duplicate pointer
    p.inputs.set(inputId, lane);
    p.flashAt[lane] = performance.now();
    p.laneGlow[lane] = Math.max(p.laneGlow[lane] ?? 0, 0.5);
    // The lane was already held by another finger/key: it stays down, and
    // this press does not judge again. Re-pressing requires a release.
    if (p.pressed.has(lane)) return;
    p.pressed.add(lane);
    // Re-pressing a lane whose long note is already holding (e.g. after a
    // pause forgot the held finger) resumes the hold; it is not a new
    // judgment and never an empty tap.
    if (p.notes.some((ln) => ln.state === "holding" && ln.note.lane === lane))
      return;
    const judgedPos = e.position() + settingsRef.current.offsetMs / 1000;

    let best: LiveNote | null = null;
    let bestAbs = Infinity;
    for (const ln of p.notes) {
      if (ln.state !== "pending" || ln.note.lane !== lane) continue;
      const d = Math.abs(judgedPos - ln.note.time);
      if (d < bestAbs) {
        bestAbs = d;
        best = ln;
      }
      if (ln.note.time > judgedPos + 0.3) break;
    }
    const judge = best ? judgeDelta((judgedPos - best.note.time) * 1000) : null;
    if (!best || !judge) {
      // Taps during the count-in (or after the last note) are the player
      // getting ready, not mashing: they never count toward the streak.
      const pos = e.position();
      if (pos < 0 || pos > p.built.durationSec) {
        e.emptyTap();
        return;
      }
      // Empty tap: one or two stray taps keep the combo, but mashing
      // (3 empty taps within 0.5s) resets it, so fishing for judgments
      // by tapping every lane cannot build a combo.
      p.rings.push({ lane, at: performance.now(), big: false, empty: true });
      const streak = registerEmptyTap(p.emptyTapTimes, judgedPos);
      p.emptyTapTimes = streak.times;
      if (streak.resetCombo && p.combo > 0) {
        p.combo = 0;
        p.lights = clampLights(p.lights - MISS_DIM);
        p.feverAnnounced = false;
        setComboBreakBanner((v) => v + 1);
        e.miss();
        syncHud(p);
      } else {
        e.emptyTap();
      }
      return;
    }
    p.emptyTapTimes = []; // a landed hit clears the empty-tap streak
    const comboBefore = p.combo;
    p.counts[judge] += 1;
    p.combo += 1;
    p.maxCombo = Math.max(p.maxCombo, p.combo);
    p.score += scoreFor(judge, comboBefore);
    p.lights = clampLights(p.lights + (best.note.gold ? GOLD_LIGHTS : 1));
    if (best.note.gold) p.goldHits += 1;
    best.state = best.note.long ? "holding" : "done";
    best.tickAcc = 0;
    showJudge(judge);
    burst(p, lane, judge === "perfect" || !!best.note.gold);
    p.rings.push({
      lane,
      at: performance.now(),
      big: judge === "perfect" || !!best.note.gold,
      empty: false,
    });
    p.laneGlow[lane] = 1;
    buzz(best.note.gold ? 18 : judge === "perfect" ? 12 : 6);
    e.tap(p.combo, judge === "perfect");
    if (isFever(p.combo) && !p.feverAnnounced) {
      p.feverAnnounced = true;
      setFeverBanner((v) => v + 1);
      e.feverStart();
    }
    syncHud(p);
  }, []);

  const releaseLane = useCallback((lane: number, inputId: string) => {
    const p = playRef.current;
    const e = engineRef.current;
    if (!p || !e) return;
    if (p.inputs.get(inputId) !== lane) return;
    p.inputs.delete(inputId);
    // Another finger/key still holds this lane: the lane stays down and a
    // long note keeps holding.
    for (const held of p.inputs.values()) if (held === lane) return;
    p.pressed.delete(lane);
    // Releasing while paused (or after the finish) never breaks a hold.
    if (p.paused || p.finished) return;
    const pos = e.position() + settingsRef.current.offsetMs / 1000;
    for (const ln of p.notes) {
      if (ln.state === "holding" && ln.note.lane === lane) {
        if (pos < ln.note.endTime - 0.18) {
          ln.state = "broken";
          buzz(25);
          p.combo = 0;
          p.lights = clampLights(p.lights - MISS_DIM);
          p.emptyTapTimes = [];
          p.feverAnnounced = false;
          showJudge("miss");
          e.miss();
          syncHud(p);
        } else {
          ln.graceRelease = true;
        }
      }
    }
  }, []);

  // Keyboard: D F J K (by physical key position, so IME/layout cannot
  // remap them) or the arrow keys; Esc / P pauses.
  useEffect(() => {
    if (screen !== "play") return;
    const laneOf = (ev: KeyboardEvent): number => {
      const byCode = ["KeyD", "KeyF", "KeyJ", "KeyK"].indexOf(ev.code);
      if (byCode >= 0) return byCode;
      return ["ArrowLeft", "ArrowDown", "ArrowUp", "ArrowRight"].indexOf(ev.code);
    };
    const down = (ev: KeyboardEvent) => {
      if (ev.code === "Escape" || ev.code === "KeyP") {
        if (!ev.repeat) togglePause();
        return;
      }
      const lane = laneOf(ev);
      if (lane < 0) return;
      if (ev.code.startsWith("Arrow")) ev.preventDefault();
      // Repeats are harmless: pressLane ignores an input id already held,
      // and a repeat after a focus-loss clear re-registers a held key.
      pressLane(lane, `key:${ev.code}`);
    };
    const up = (ev: KeyboardEvent) => {
      const lane = laneOf(ev);
      if (lane >= 0) releaseLane(lane, `key:${ev.code}`);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [screen, pressLane, releaseLane, togglePause]);

  // Leaving the page must not let the song play out unseen (a screenful of
  // misses) or strand a lane in the pressed state when its keyup/pointerup
  // is delivered elsewhere. Auto-pause, and forget held inputs.
  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState !== "hidden") return;
      stopPreview();
      const p = playRef.current;
      if (p && !p.finished) void setPausedState(true);
    };
    const onBlur = () => {
      const p = playRef.current;
      if (p && !p.finished) void setPausedState(true);
    };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("blur", onBlur);
    };
  }, [setPausedState, stopPreview]);

  // ------------------------------------------------------------ render loop
  useEffect(() => {
    if (screen !== "play") return;
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const p = playRef.current;
      const e = engineRef.current;
      const canvas = canvasRef.current;
      if (!p || !e || !canvas) return;
      const pos = e.position();
      const judgedPos = pos + settingsRef.current.offsetMs / 1000;
      const dt = Math.min(0.05, Math.max(0, pos - p.lastPos));
      p.lastPos = pos;

      // count-in clicks + number
      const beat = 60 / p.song.bpm;
      if (pos < 0) {
        const beatsLeft = Math.ceil(-pos / beat);
        setCountIn(beatsLeft >= 1 && beatsLeft <= 4 ? beatsLeft : null);
        const clickIdx = 4 - beatsLeft;
        if (clickIdx > p.countClicked) {
          p.countClicked = clickIdx;
          e.countClick(beatsLeft === 1);
        }
      } else if (p.countClicked < 99) {
        p.countClicked = 99;
        setCountIn(null);
      }

      if (!p.paused && !p.finished) {
        const phase = phaseFor(pos / p.built.durationSec);
        if (phase.id > p.phaseAnnounced && pos > 0) {
          p.phaseAnnounced = phase.id;
          setPhaseBanner({
            text: phase.id === 1 ? "ひと息" : phase.id === 2 ? "サビ！" : "ラスト",
            key: phase.id,
          });
          syncHud(p);
        }
        let changed = false;
        for (const ln of p.notes) {
          if (ln.state === "pending" && judgedPos > ln.note.time + 0.18) {
            ln.state = "miss";
            p.counts.miss += 1;
            p.lights = clampLights(p.lights - MISS_DIM);
            p.emptyTapTimes = [];
            if (p.combo > 0) {
              p.combo = 0;
              p.feverAnnounced = false;
            }
            showJudge("miss");
            e.miss();
            changed = true;
          } else if (ln.state === "holding") {
            if (pos >= ln.note.endTime) {
              ln.state = "done";
              // Bonus only when actually held to the tail (or released in
              // the grace window), not when a pause forgot the finger and
              // the hold was never resumed.
              if (p.pressed.has(ln.note.lane) || ln.graceRelease) {
                p.score += longCompleteBonus(p.combo);
                burst(p, ln.note.lane, true);
                p.rings.push({ lane: ln.note.lane, at: performance.now(), big: true, empty: false });
                p.lights = clampLights(p.lights + 1);
              }
              changed = true;
            } else if (p.pressed.has(ln.note.lane) && pos >= ln.note.time) {
              ln.tickAcc += dt;
              while (ln.tickAcc >= 0.1) {
                ln.tickAcc -= 0.1;
                p.score += longTickScore(p.combo);
                changed = true;
              }
            }
          }
          if (ln.note.time > judgedPos + 2) break;
        }
        if (changed) syncHud(p);
        if (pos > p.built.durationSec + 0.8) finishPlay();
      }

      if (progressRef.current) {
        const pct = Math.max(0, Math.min(100, (pos / p.built.durationSec) * 100));
        progressRef.current.style.width = `${pct}%`;
      }
      drawStage(canvas, p, pos);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, finishPlay]);

  // verification hook (harness): pure logic + state snapshot
  useEffect(() => {
    (window as unknown as { __GAME__: unknown }).__GAME__ = {
      judgeDelta,
      scoreFor,
      registerEmptyTap,
      sanitizeScore,
      isPlausibleScore,
      buildSong,
      SONGS,
      getState: () => {
        const p = playRef.current;
        return p
          ? {
              score: p.score,
              combo: p.combo,
              lights: p.lights,
              goldHits: p.goldHits,
              counts: { ...p.counts },
              finished: p.finished,
              paused: p.paused,
              pressed: [...p.pressed],
              inputs: p.inputs.size,
              position: engineRef.current?.position() ?? null,
            }
          : null;
      },
      debugPress: (lane: number) => pressLane(lane, "debug"),
      debugRelease: (lane: number) => releaseLane(lane, "debug"),
      debugFinish: () => {
        const p = playRef.current;
        if (!p) return;
        for (const ln of p.notes) {
          if (ln.state === "pending") {
            ln.state = "miss";
            p.counts.miss += 1;
          }
        }
        finishPlay();
      },
    };
  }, [finishPlay, pressLane, releaseLane]);

  // ------------------------------------------------------------ screens
  return (
    <div className="mx-auto flex h-dvh w-full max-w-[430px] flex-col bg-[var(--bg)]">
      {screen === "title" && (
        <TitleScreen
          selected={selected}
          onSelect={(s) => {
            setSelectedId(s.id);
            if (previewId && previewId !== s.id) stopPreview();
          }}
          previewId={previewId}
          onPreview={togglePreview}
          builtCache={builtCache}
          bests={bests}
          history={history}
          settings={settings}
          onSettings={updateSettings}
          onStart={() => startPlay(selected)}
          recordsState={
            stateQuery.isPending ? "loading" : stateQuery.isError ? "error" : "ok"
          }
          audioError={audioError}
          settingsSaveError={settingsSaveError}
          locked={titleLocked}
          onRetryRecords={() => void stateQuery.refetch()}
          onRetrySettingsSave={() => saveSettings.mutate(settingsRef.current)}
          settingsSaving={saveSettings.isPending}
        />
      )}

      {screen === "play" && playRef.current && (
        <div className="flex min-h-0 flex-1 flex-col pt-safe">
          <div className="flex items-center gap-2 px-3 pt-2">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-bold">{playRef.current.song.title}</div>
              <div className="text-xs font-bold text-[var(--dim)]">
                {hud.phase} ・ 明かり {hud.lights}/{LIGHTS_TOTAL}
              </div>
            </div>
            <div className="text-right">
              <div className="text-xs text-[var(--dim)]">スコア</div>
              <div className="text-xl font-black tabular-nums leading-none">
                {hud.score.toLocaleString()}
              </div>
            </div>
            <button
              type="button"
              aria-label={paused ? "再開する" : "一時停止する"}
              onClick={(ev) => {
                ev.currentTarget.blur();
                togglePause();
              }}
              className="h-11 w-11 shrink-0 rounded-full bg-[var(--surface)] text-base font-bold"
            >
              {paused ? "▶" : "❚❚"}
            </button>
            <button
              type="button"
              aria-label="やめて曲選択に戻る"
              onClick={(ev) => {
                ev.currentTarget.blur();
                quitPlay();
              }}
              className="h-11 w-11 shrink-0 rounded-full bg-[var(--surface)] text-base font-bold"
            >
              ✕
            </button>
          </div>
          <div className="mx-3 mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--surface)]">
            <div
              ref={progressRef}
              className="h-full rounded-full bg-[var(--accent)]"
              style={{ width: "0%" }}
            />
          </div>

          <div
            ref={stageRef}
            className="relative min-h-0 flex-1 touch-none select-none [-webkit-touch-callout:none]"
          >
            <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
            {/* lane touch areas */}
            <div className="absolute inset-0 flex">
              {LANE_COLORS.map((_, lane) => (
                <div
                  key={lane}
                  role="button"
                  aria-label={`レーン${lane + 1}（${LANE_KEYS[lane]}キー）`}
                  className="h-full flex-1"
                  style={{ touchAction: "none" }}
                  onPointerDown={(ev) => {
                    ev.preventDefault();
                    if (ev.button > 0) return; // right/middle click is not a tap
                    // Capture so a finger drifting across a lane boundary
                    // (normal during a hold) does not release this lane,
                    // and the matching up/cancel always reaches us.
                    try {
                      ev.currentTarget.setPointerCapture(ev.pointerId);
                    } catch {
                      // Capture is best-effort; up/cancel still fire here.
                    }
                    pressLane(lane, `pointer:${ev.pointerId}`);
                  }}
                  onPointerUp={(ev) => releaseLane(lane, `pointer:${ev.pointerId}`)}
                  onPointerCancel={(ev) =>
                    releaseLane(lane, `pointer:${ev.pointerId}`)
                  }
                  onLostPointerCapture={(ev) =>
                    releaseLane(lane, `pointer:${ev.pointerId}`)
                  }
                  onContextMenu={(ev) => ev.preventDefault()}
                />
              ))}
            </div>

            {/* combo + judge */}
            <div className="pointer-events-none absolute inset-x-0 top-[16%] flex flex-col items-center">
              {hud.combo >= 2 && (
                <div
                  className={`text-4xl font-black tabular-nums ${
                    hud.fever ? "text-[#c99300]" : "text-[var(--text)]"
                  }`}
                  style={{ textShadow: "0 2px 0 rgba(247,240,221,.9)" }}
                >
                  {hud.combo}
                  <span className="ml-1 text-base font-bold">コンボ</span>
                </div>
              )}
              {hud.fever && (
                <div className="fever-pulse mt-1 rounded-full bg-[var(--accent)] px-3 py-0.5 text-sm font-black text-[var(--on-accent)]">
                  FEVER ×2
                </div>
              )}
              {judgePop && (
                <div
                  key={judgePop.key}
                  className="judge-pop mt-2 text-3xl font-black tracking-wide"
                  style={{
                    color: JUDGE_COLOR[judgePop.judge],
                    textShadow: "0 2px 0 rgba(247,240,221,.9)",
                  }}
                >
                  {JUDGE_LABEL[judgePop.judge]}
                </div>
              )}
            </div>

            {feverBanner > 0 && (
              <div
                key={feverBanner}
                className="judge-pop pointer-events-none absolute inset-x-0 top-[42%] text-center text-2xl font-black text-[#c99300]"
                style={{ textShadow: "0 2px 0 rgba(247,240,221,.9)" }}
                onAnimationEnd={() => setFeverBanner(0)}
              >
                フィーバー突入！
              </div>
            )}

            {phaseBanner && (
              <div
                key={phaseBanner.key}
                className="judge-pop pointer-events-none absolute inset-x-0 top-[34%] text-center text-3xl font-black text-[#2e7fb8]"
                style={{ textShadow: "0 2px 0 rgba(247,240,221,.9)" }}
                onAnimationEnd={() => setPhaseBanner(null)}
              >
                {phaseBanner.text}
              </div>
            )}

            {comboBreakBanner > 0 && (
              <div
                key={comboBreakBanner}
                className="judge-pop pointer-events-none absolute inset-x-0 top-[42%] text-center text-2xl font-black text-[#a33b2e]"
                style={{ textShadow: "0 2px 0 rgba(247,240,221,.9)" }}
                onAnimationEnd={() => setComboBreakBanner(0)}
              >
                連打でコンボリセット
              </div>
            )}

            {countIn !== null && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <div className="text-7xl font-black text-[var(--text)]">
                  {countIn}
                </div>
                <div className="mt-2 text-sm font-bold text-[var(--dim)]">
                  ラインでタップ。金は明かり3つ
                </div>
              </div>
            )}

            {paused && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-[#f7f0dd]/85">
                <div className="text-2xl font-black">一時停止中</div>
                <button
                  type="button"
                  autoFocus
                  onClick={(ev) => {
                    ev.currentTarget.blur();
                    togglePause();
                  }}
                  className="rounded-full bg-[var(--accent)] px-8 py-3 text-lg font-black text-[var(--on-accent)]"
                >
                  再開する
                </button>
                <button
                  type="button"
                  onClick={(ev) => {
                    ev.currentTarget.blur();
                    quitPlay();
                  }}
                  className="rounded-full bg-[var(--surface)] px-6 py-2.5 font-bold"
                >
                  やめる
                </button>
              </div>
            )}
          </div>
          <div className="pb-safe" />
        </div>
      )}

      {screen === "result" && result && (
        <ResultScreen
          result={result}
          onRetry={() => startPlay(result.song)}
          onTitle={arriveTitle}
          onRetrySave={retryRecord}
          audioError={audioError}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ canvas

function drawStage(canvas: HTMLCanvasElement, p: PlayState, pos: number) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w === 0 || h === 0) return;
  // Round: comparing against a fractional w*dpr would resize (and clear)
  // the canvas on every frame.
  const tw = Math.round(w * dpr);
  const th = Math.round(h * dpr);
  if (canvas.width !== tw || canvas.height !== th) {
    canvas.width = tw;
    canvas.height = th;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const fever = isFever(p.combo);
  const laneW = w / 4;
  const lineY = h * 0.78;
  const approach = p.song.approachSec;
  const now = performance.now();
  const rm = reducedMotion();

  // background: paper dusk that deepens as the song goes on (time wave);
  // the street stays as air behind the lanes.
  const progress = Math.max(0, Math.min(1, pos / p.built.durationSec));
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, mix("#f7f0dd", "#b9c9d6", progress));
  sky.addColorStop(1, mix("#f3e6c8", "#8fa9bd", progress));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  if (fever && !rm) {
    const pulse = 0.1 + 0.06 * Math.sin(now / 90);
    ctx.fillStyle = `rgba(242,194,48,${pulse})`;
    ctx.fillRect(0, 0, w, h);
  }
  drawStreet(ctx, w, h, p, pos, rm);

  // lanes
  for (let lane = 0; lane < 4; lane++) {
    const x = lane * laneW;
    if (lane % 2 === 1) {
      ctx.fillStyle = "rgba(34,48,60,0.045)";
      ctx.fillRect(x, 0, laneW, h);
    }
    const flashAge = (now - (p.flashAt[lane] ?? 0)) / 1000;
    const pressed = p.pressed.has(lane);
    if (pressed || flashAge < 0.18) {
      const alpha = pressed ? 0.28 : 0.28 * (1 - flashAge / 0.18);
      ctx.fillStyle = hexA(LANE_COLORS[lane] ?? "#fff", alpha);
      ctx.fillRect(x, 0, laneW, h);
    }
    ctx.strokeStyle = "rgba(34,48,60,0.14)";
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
    // afterglow: where the player has been tapping stays faintly lit
    const glow = p.laneGlow[lane] ?? 0;
    if (glow > 0.02) {
      ctx.fillStyle = hexA(LANE_COLORS[lane] ?? "#2e7fb8", glow * 0.13);
      ctx.fillRect(x, 0, laneW, h);
      p.laneGlow[lane] = glow * (rm ? 0.9 : 0.985);
    }
  }

  // beat lines sweeping toward the judgment line
  const beat = 60 / p.song.bpm;
  const firstBeat = Math.max(0, Math.floor(pos / beat));
  ctx.strokeStyle = "rgba(34,48,60,0.10)";
  for (let b = firstBeat; b < firstBeat + 8; b++) {
    const t = b * beat;
    const y = lineY - ((t - pos) / approach) * lineY;
    if (y < 0 || y > lineY) continue;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const yOf = (t: number) => lineY - ((t - pos) / approach) * lineY;

  // notes
  for (const ln of p.notes) {
    const n = ln.note;
    if (ln.state === "done") continue;
    if (n.time > pos + approach + 0.5) break; // not spawned yet (sorted by time)
    const headY = yOf(n.time);
    const tailY = yOf(n.endTime);
    if (tailY < -40 || headY > h + 60) continue; // already past the line
    const x = n.lane * laneW + laneW * 0.11;
    const nw = laneW * 0.78;
    const color = n.gold ? GOLD : (LANE_COLORS[n.lane] ?? "#2e7fb8");
    const dead = ln.state === "miss" || ln.state === "broken";

    if (n.long) {
      const top = Math.min(headY, tailY);
      const bottom = ln.state === "holding" ? lineY : Math.max(headY, tailY);
      ctx.fillStyle = dead
        ? "rgba(107,98,80,0.35)"
        : hexA(color, ln.state === "holding" ? 0.75 : 0.45);
      roundRect(ctx, x + nw * 0.18, top, nw * 0.64, Math.max(0, bottom - top), 10);
      ctx.fill();
      // tail cap
      if (ln.state !== "holding") {
        ctx.fillStyle = dead ? "#8a7f68" : color;
        roundRect(ctx, x, tailY - 9, nw, 18, 9);
        ctx.fill();
      }
    }
    if (!(ln.state === "holding")) {
      ctx.fillStyle = dead ? "#8a7f68" : color;
      ctx.shadowColor = dead ? "transparent" : color;
      ctx.shadowBlur = dead ? 0 : 14;
      roundRect(ctx, x, headY - 11, nw, 22, 11);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = "rgba(255,250,240,0.9)";
      roundRect(ctx, x + 6, headY - 7, nw - 12, 6, 3);
      ctx.fill();
    }
  }

  // judgment line + receptors
  ctx.fillStyle = fever ? GOLD : INK;
  ctx.fillRect(0, lineY - 1.5, w, 3);
  for (let lane = 0; lane < 4; lane++) {
    const cx = lane * laneW + laneW / 2;
    const pressed = p.pressed.has(lane);
    ctx.beginPath();
    ctx.arc(cx, lineY, pressed ? 26 : 22, 0, Math.PI * 2);
    ctx.fillStyle = pressed
      ? hexA(LANE_COLORS[lane] ?? "#2e7fb8", 0.9)
      : "rgba(255,250,240,0.92)";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = LANE_COLORS[lane] ?? "#2e7fb8";
    ctx.stroke();
    ctx.fillStyle = pressed ? "#fffaf0" : (LANE_COLORS[lane] ?? "#2e7fb8");
    ctx.font = '900 16px "Hiragino Maru Gothic ProN", "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", "Meiryo", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(LANE_KEYS[lane] ?? "", cx, lineY + 1);
  }

  // tap echoes: each tapped sound leaves an expanding ring on the line
  if (!rm) {
    p.rings = p.rings.filter((r) => now - r.at < 550);
    for (const r of p.rings) {
      const age = (now - r.at) / 1000;
      const cx = r.lane * laneW + laneW / 2;
      ctx.beginPath();
      ctx.arc(cx, lineY, 24 + age * (r.big ? 150 : 95), 0, Math.PI * 2);
      ctx.lineWidth = r.big ? 4 : 2.5;
      ctx.strokeStyle = r.empty
        ? `rgba(107,98,80,${0.35 * (1 - age / 0.55)})`
        : hexA(r.big ? GOLD : (LANE_COLORS[r.lane] ?? "#2e7fb8"), 0.75 * (1 - age / 0.55));
      ctx.stroke();
    }
  } else {
    p.rings = [];
  }

  // particles
  if (!rm) {
    p.particles = p.particles.filter((pt) => pt.life > 0);
    for (const pt of p.particles) {
      pt.life -= 1 / 60;
      pt.x += pt.vx / 60;
      pt.y += pt.vy / 60;
      pt.vy += 500 / 60;
      ctx.globalAlpha = Math.max(0, pt.life / 0.45);
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}

/** Shop windows + onlookers that stay on the board as hits land. */
function drawStreet(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  p: PlayState,
  pos: number,
  rm: boolean,
) {
  const lights = clampLights(p.lights);
  // rooftops: one quiet ink line across the top
  ctx.strokeStyle = "rgba(34,48,60,0.35)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  const shops = 6;
  for (let i = 0; i <= shops; i++) {
    const x = (i / shops) * w;
    const y = 34 + (i % 2) * 10;
    if (i === 0) ctx.moveTo(x, y);
    else {
      ctx.lineTo(x - w / shops / 2, y - 12);
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
  // windows: 24, lit ones stay yellow
  const cols = 12;
  const ww = Math.min(18, (w - 32) / cols - 6);
  const gap = (w - 24 - cols * ww) / (cols - 1);
  for (let i = 0; i < LIGHTS_TOTAL; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = 12 + col * (ww + gap);
    const y = 52 + row * 26;
    const lit = i < lights;
    ctx.fillStyle = lit ? GOLD : "rgba(34,48,60,0.14)";
    roundRect(ctx, x, y, ww, 16, 3);
    ctx.fill();
    if (lit) {
      ctx.fillStyle = "rgba(255,250,240,0.85)";
      ctx.fillRect(x + 3, y + 3, ww - 6, 4);
    }
  }
  // onlookers along the bottom, bouncing on the beat
  const beat = 60 / p.song.bpm;
  const bounce = rm ? 0 : Math.abs(Math.sin((pos / beat) * Math.PI)) * 4;
  const spacing = Math.min(30, (w - 32) / Math.max(1, LIGHTS_TOTAL - 1));
  for (let i = 0; i < lights; i++) {
    const x = w / 2 + (i - (lights - 1) / 2) * spacing;
    const y = h - 22 - (i % 2) * bounce;
    ctx.fillStyle = i % 3 === 0 ? "#2e7fb8" : INK;
    ctx.beginPath();
    ctx.arc(x, y - 8, 5, 0, Math.PI * 2); // head
    ctx.fill();
    roundRect(ctx, x - 6, y - 2, 12, 12, 5); // body
    ctx.fill();
  }
}

function mix(hexA_: string, hexB: string, t: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(hexA_.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(hexB.slice(i, i + 2), 16));
  const c = pa.map((v, i) => Math.round(v + ((pb[i] ?? v) - v) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.min(r, w / 2, Math.max(0, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function hexA(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** あおまる基準v2 PNG：タイトル／結果の案内役（操作領域には置かない）。 */
function AomaruGuide({ mood, size = 76 }: { mood: "normal" | "smile" | "worried"; size?: number }) {
  return (
    <img src={AOMARU[mood]} alt="案内役のあおまる" width={size} height={size} draggable={false}
      className="pointer-events-none mx-auto block"
      style={{ width: size, height: size, maxWidth: "100%", objectFit: "contain" }} />
  );
}

// ------------------------------------------------------------------ title

function TitleScreen(props: {
  selected: SongDef;
  onSelect: (s: SongDef) => void;
  previewId: string | null;
  onPreview: (s: SongDef) => void;
  builtCache: Map<string, BuiltSong>;
  bests: { songId: string; score: number; rank: string }[];
  history: {
    id: number;
    songId: string;
    score: number;
    rank: string;
    accuracy: number;
    playedAt: string;
  }[];
  settings: Settings;
  onSettings: (patch: Partial<Settings>) => void;
  onStart: () => void;
  recordsState: "loading" | "error" | "ok";
  audioError: string | null;
  settingsSaveError: boolean;
  locked: boolean;
  onRetryRecords: () => void;
  onRetrySettingsSave: () => void;
  settingsSaving: boolean;
}) {
  const { settings, onSettings } = props;
  return (
    <div
      className={`flex min-h-0 flex-1 flex-col pt-safe ${
        props.locked ? "pointer-events-none" : ""
      }`}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <div className="rise-in pt-5 text-center">
          <div className="flex justify-center gap-1.5" aria-hidden>
            {LANE_COLORS.map((c) => (
              <span
                key={c}
                className="h-3.5 w-9 rounded-full"
                style={{ background: c }}
              />
            ))}
          </div>
          <div className="mt-2"><AomaruGuide mood="normal" size={72} /></div>
          <h1 className="mt-1 text-4xl font-black tracking-wide">リズムタップ</h1>
          <p className="mt-1 text-[15px] font-medium text-[var(--dim)]">
            拍を叩くほど、商店街に明かりと観客が増える
          </p>
        </div>

        {/* how to play: 3 steps with pictures */}
        <div className="rise-in mt-5 grid grid-cols-3 gap-2" style={{ animationDelay: "60ms" }}>
          {[
            { label: "落ちてくる", art: "fall" },
            { label: "ラインでタップ", art: "tap" },
            { label: "長いのは押す", art: "hold" },
          ].map((step, i) => (
            <div key={step.label} className="rounded-2xl bg-[var(--surface)] px-2 py-3 text-center">
              <StepArt kind={step.art} />
              <div className="mt-2 text-xs font-black leading-snug">
                <span className="mr-1 text-[var(--accent)]">{i + 1}</span>
                {step.label}
              </div>
            </div>
          ))}
        </div>
        <p className="mt-2 text-center text-[13px] font-medium leading-relaxed text-[var(--dim)]">
          金ノーツは明かり3つ、ミスで2つ消える。キー D・F・J・K
        </p>
        {props.audioError && (
          <p role="alert" className="mt-2 rounded-xl bg-[#a33b2e]/15 px-3 py-2 text-center text-sm font-bold text-[#a33b2e]">
            {props.audioError}
          </p>
        )}
        {props.recordsState === "error" && (
          <div role="alert" className="mt-2 rounded-xl bg-[#a33b2e]/15 px-3 py-2 text-center">
            <p className="text-sm font-bold text-[#a33b2e]">
              記録を読み込めませんでした。プレイはできますが、ベストや履歴は表示されません
            </p>
            <button
              type="button"
              onClick={props.onRetryRecords}
              className="mt-2 rounded-full bg-[#a33b2e] px-5 py-2 font-black text-[#fffaf0]"
            >
              読み直す
            </button>
          </div>
        )}

        {/* songs */}
        <h2 className="mt-6 text-base font-black">曲をえらぶ</h2>
        <div className="mt-2 flex flex-col gap-2">
          {SONGS.map((song, i) => {
            const active = song.id === props.selected.id;
            const best = props.bests.find((b) => b.songId === song.id);
            const built = props.builtCache.get(song.id);
            return (
              <div
                key={song.id}
                className="rise-in rounded-2xl border-2 p-3"
                style={{
                  animationDelay: `${120 + i * 60}ms`,
                  borderColor: active ? song.accent : "transparent",
                  background: "var(--surface)",
                }}
              >
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    aria-label={`${song.title}（${song.difficulty}）をえらぶ`}
                    aria-pressed={active}
                    onClick={() => props.onSelect(song)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="text-lg font-black">{song.title}</span>
                      <span
                        className="rounded-full px-2 py-0.5 text-xs font-black text-[#22303c]"
                        style={{ background: song.accent }}
                      >
                        {song.difficulty}
                      </span>
                      <span className="text-[13px] font-bold text-[var(--dim)]">
                        BPM {song.bpm}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[13px] font-medium leading-relaxed text-[var(--dim)]">{song.blurb}</div>
                    <div className="mt-1 text-[13px] font-bold">
                      {built ? `ノーツ ${built.notes.length} ・ 約${Math.round(built.durationSec)}秒` : ""}
                      {best ? (
                        <span className="ml-2 text-[var(--accent)]">
                          ベスト {best.score.toLocaleString()}（{best.rank}）
                        </span>
                      ) : props.recordsState === "loading" ? (
                        <span className="ml-2 text-[var(--dim)]">記録を読み込み中…</span>
                      ) : props.recordsState === "error" ? (
                        <span className="ml-2 text-[var(--dim)]">記録なし（読込失敗）</span>
                      ) : (
                        <span className="ml-2 text-[var(--dim)]">まだ未プレイ</span>
                      )}
                    </div>
                  </button>
                  <button
                    type="button"
                    aria-label={
                      props.previewId === song.id
                        ? `${song.title}の試聴を止める`
                        : `${song.title}を試聴する`
                    }
                    onClick={() => props.onPreview(song)}
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-lg font-black"
                    style={{
                      background: props.previewId === song.id ? song.accent : "#e7dcc0",
                      color: "#22303c",
                    }}
                  >
                    {props.previewId === song.id ? "■" : "▶"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* settings */}
        <h2 className="mt-6 text-base font-black">設定</h2>
        <div className="mt-2 rounded-2xl bg-[var(--surface)] p-3">
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="offset" className="text-sm font-bold">
              判定のずれ調整
            </label>
            <span className="text-sm font-black tabular-nums">
              {settings.offsetMs > 0 ? "+" : ""}
              {settings.offsetMs}ms
            </span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <button
              type="button"
              aria-label="判定のずれを10ミリ秒減らす"
              disabled={settings.offsetMs <= -200}
              onClick={() =>
                onSettings({ offsetMs: Math.max(-200, settings.offsetMs - 10) })
              }
              className="h-11 w-11 shrink-0 rounded-full bg-[#e7dcc0] text-xl font-black disabled:opacity-40"
            >
              −
            </button>
            <input
              id="offset"
              type="range"
              min={-200}
              max={200}
              step={10}
              value={settings.offsetMs}
              aria-label="判定のずれ調整（ミリ秒）"
              onChange={(ev) => onSettings({ offsetMs: Number(ev.target.value) })}
              className="min-w-0 flex-1 accent-[#2e7fb8]"
            />
            <button
              type="button"
              aria-label="判定のずれを10ミリ秒増やす"
              disabled={settings.offsetMs >= 200}
              onClick={() =>
                onSettings({ offsetMs: Math.min(200, settings.offsetMs + 10) })
              }
              className="h-11 w-11 shrink-0 rounded-full bg-[#e7dcc0] text-xl font-black disabled:opacity-40"
            >
              ＋
            </button>
          </div>
          <p className="text-[13px] font-medium leading-relaxed text-[var(--dim)]">
            早く押す人は＋、遅れる人は−
          </p>
          {props.settingsSaveError && (
            <div role="alert" className="mt-1">
              <p className="text-[13px] font-bold text-[#a33b2e]">
                設定を保存できませんでした。今のプレイには効きますが、次回起動時は前の設定に戻るかもしれません
              </p>
              <button
                type="button"
                disabled={props.settingsSaving}
                onClick={props.onRetrySettingsSave}
                className="mt-2 rounded-full bg-[#a33b2e] px-5 py-2 font-black text-[#fffaf0] disabled:opacity-50"
              >
                {props.settingsSaving ? "保存中…" : "保存し直す"}
              </button>
            </div>
          )}
          <div className="mt-3 flex gap-2">
            <ToggleButton
              label="曲"
              on={settings.musicOn}
              onClick={() => onSettings({ musicOn: !settings.musicOn })}
            />
            <ToggleButton
              label="効果音"
              on={settings.sfxOn}
              onClick={() => onSettings({ sfxOn: !settings.sfxOn })}
            />
          </div>
        </div>

        {/* history */}
        {props.history.length > 0 && (
          <>
            <h2 className="mt-6 text-base font-black">さいきんの記録</h2>
            <ul className="mt-2 divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-3">
              {props.history.map((h) => {
                const song = SONGS.find((s) => s.id === h.songId);
                return (
                  <li key={h.id} className="flex items-center gap-2 py-2 text-sm">
                    <span className="min-w-0 flex-1 truncate font-bold">
                      {song?.title ?? h.songId}
                    </span>
                    <span className="text-xs text-[var(--dim)]">
                      正確さ {h.accuracy.toFixed(1)}%
                    </span>
                    <span className="font-black tabular-nums">{h.score.toLocaleString()}</span>
                    <span
                      className="flex h-6 w-6 items-center justify-center rounded-full text-xs font-black text-[#22303c]"
                      style={{ background: song?.accent ?? "#ddd0ae" }}
                    >
                      {h.rank}
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}

        <SpecSheet builtCache={props.builtCache} />
      </div>

      <div className="px-4 pb-safe pt-2">
        <button
          type="button"
          onClick={props.onStart}
          className="w-full rounded-full bg-[var(--accent)] py-4 text-xl font-black text-[var(--on-accent)] shadow-[0_6px_24px_rgba(242,194,48,0.45)] active:scale-[0.98]"
        >
          「{props.selected.title}」をスタート
        </button>
        <div className="h-3" />
      </div>
    </div>
  );
}

/** Spec sheet: numbers only, derived from the game constants. */
function SpecSheet(props: { builtCache: Map<string, BuiltSong> }) {
  const rows: [string, string][] = [
    [
      "判定",
      `PERFECT ±${JUDGE_WINDOWS_MS.perfect}ms / GREAT ±${JUDGE_WINDOWS_MS.great}ms / GOOD ±${JUDGE_WINDOWS_MS.good}ms`,
    ],
    [
      "得点",
      `${JUDGE_BASE.perfect} / ${JUDGE_BASE.great} / ${JUDGE_BASE.good}点 × コンボ倍率（10コンボ毎+10%、最大×2）`,
    ],
    ["フィーバー", `${FEVER_COMBO}コンボから得点×2`],
    ["明かり", `ヒットで1つ、金ノーツで${GOLD_LIGHTS}つ灯る（全${LIGHTS_TOTAL}）。ミス・連打リセット・長押し離しで${MISS_DIM}つ消える`],
    ["流れ", "ゆうがた（疎→密）→ひと息（42%、疎・長押し）→サビ（57%、密・同時押し）→ラスト（86%）"],
    ["長押し", "0.1秒毎10点、完走150点（各倍率適用）。終端0.18秒前までの離し可"],
    [
      "空振り",
      `${EMPTY_TAP_WINDOW_SEC}秒に${EMPTY_TAP_LIMIT}回でコンボリセット（1〜2回は不問）`,
    ],
    ["正確さ", "(PERFECT + GREAT×0.7 + GOOD×0.4) ÷ 総ノーツ"],
    ["ランク", "S 95% / A 85% / B 70% / C 50% / D それ未満"],
    ["操作", "タップ・同時押し / D・F・J・K / ←↓↑→ / Esc・P 一時停止"],
    ...SONGS.map((song): [string, string] => {
      const built = props.builtCache.get(song.id);
      return [
        song.title,
        `${song.difficulty}・BPM ${song.bpm}・${built ? `${built.notes.length}ノーツ・約${Math.round(built.durationSec)}秒` : ""}`,
      ];
    }),
  ];
  return (
    <details className="mt-6">
      <summary className="cursor-pointer text-base font-black">仕様</summary>
      <dl className="mt-2 divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-3">
        {rows.map(([term, desc]) => (
          <div key={term} className="flex gap-3 py-2 text-sm">
            <dt className="w-24 shrink-0 font-black">{term}</dt>
            <dd className="min-w-0 flex-1 font-medium text-[var(--dim)]">{desc}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function ToggleButton(props: { label: string; on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={props.on}
      aria-label={`${props.label}を${props.on ? "オフ" : "オン"}にする`}
      onClick={props.onClick}
      className="flex-1 rounded-full py-3 text-base font-black"
      style={{
        background: props.on ? "#f2c230" : "#e7dcc0",
        color: "#22303c",
      }}
    >
      {props.label} {props.on ? "オン" : "オフ"}
    </button>
  );
}

function StepArt({ kind }: { kind: string }) {
  // tiny lane diagram: notes, judgment line, receptor
  const lanes = [8, 26, 44, 62];
  return (
    <svg viewBox="0 0 80 64" className="mx-auto h-16 w-20" aria-hidden>
      {lanes.map((x) => (
        <line key={x} x1={x + 7} y1={2} x2={x + 7} y2={62} stroke="#ddd0ae" strokeWidth={2} />
      ))}
      <line x1={2} y1={48} x2={78} y2={48} stroke="#22303c" strokeWidth={2.5} />
      {kind === "fall" && (
        <>
          <rect x={10} y={6} width={14} height={7} rx={3.5} fill={LANE_COLORS[0]} />
          <rect x={46} y={18} width={14} height={7} rx={3.5} fill={LANE_COLORS[2]} />
          <rect x={28} y={30} width={14} height={7} rx={3.5} fill={LANE_COLORS[1]} />
          <path d="M70 8 v14 M64 16 l6 7 6-7" stroke="#6b6250" strokeWidth={2.5} fill="none" />
        </>
      )}
      {kind === "tap" && (
        <>
          <rect x={28} y={44.5} width={14} height={7} rx={3.5} fill={LANE_COLORS[1]} />
          <circle cx={35} cy={48} r={11} fill="none" stroke={LANE_COLORS[1]} strokeWidth={2.5} />
          <path d="M20 30 l-5-7 M50 30 l5-7 M35 26 v-9" stroke="#c99300" strokeWidth={2.5} />
        </>
      )}
      {kind === "hold" && (
        <>
          <rect x={47} y={10} width={8} height={38} rx={4} fill={LANE_COLORS[2]} opacity={0.55} />
          <rect x={44} y={6} width={14} height={7} rx={3.5} fill={LANE_COLORS[2]} />
          <rect x={44} y={44.5} width={14} height={7} rx={3.5} fill={LANE_COLORS[2]} />
          <circle cx={51} cy={48} r={11} fill="none" stroke={LANE_COLORS[2]} strokeWidth={2.5} />
        </>
      )}
    </svg>
  );
}

// ------------------------------------------------------------------ result

function ResultScreen(props: {
  result: ResultData;
  onRetry: () => void;
  onTitle: () => void;
  onRetrySave: () => void;
  audioError: string | null;
}) {
  const r = props.result;
  const [shownScore, setShownScore] = useState(0);
  // A rhythm tap landing just as the song ends must not hit もう一回.
  const [actionsLocked, setActionsLocked] = useState(true);
  useEffect(() => {
    const t = window.setTimeout(() => setActionsLocked(false), 300);
    return () => window.clearTimeout(t);
  }, []);
  useEffect(() => {
    if (reducedMotion()) {
      setShownScore(Math.max(0, r.score));
      return;
    }
    const start = performance.now();
    let raf = 0;
    const tick = () => {
      const p = Math.max(0, Math.min(1, (performance.now() - start) / 900));
      setShownScore(Math.max(0, Math.round(r.score * (1 - Math.pow(1 - p, 3)))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [r.score]);

  const total = r.counts.perfect + r.counts.great + r.counts.good + r.counts.miss;
  const rows: { judge: Judge; count: number }[] = [
    { judge: "perfect", count: r.counts.perfect },
    { judge: "great", count: r.counts.great },
    { judge: "good", count: r.counts.good },
    { judge: "miss", count: r.counts.miss },
  ];

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {r.isBest && !reducedMotion() && (
        <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-around" aria-hidden>
          {Array.from({ length: 24 }).map((_, i) => (
            <span
              key={i}
              className="confetti-piece inline-block h-3 w-2 rounded-[2px]"
              style={{
                background: LANE_COLORS[i % 4],
                animationDelay: `${(i % 8) * 0.09}s`,
              }}
            />
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-safe">
      <div className="pt-8 text-center">
        <div className="text-sm font-bold text-[var(--dim)]">
          {r.song.title}（{r.song.difficulty}）の結果
        </div>
        <div
          className="rank-in mx-auto mt-3 flex h-28 w-28 items-center justify-center rounded-full text-6xl font-black text-[#22303c]"
          style={{ background: r.song.accent, boxShadow: `0 10px 36px ${hexA(r.song.accent, 0.45)}` }}
        >
          {r.rank}
        </div>
        <div className="mt-2"><AomaruGuide mood={r.rank === "S" || r.rank === "A" ? "smile" : r.rank === "D" ? "worried" : "normal"} size={64} /></div>
        <div className="mt-1 text-xl font-black">{r.title}</div>
        {r.isBest && (
          <div className="mt-2 inline-block rounded-full bg-[var(--accent)] px-4 py-1 font-black text-[var(--on-accent)]">
            ベスト更新！
            {r.previousBest !== null && (
              <span className="ml-1 text-sm">
                （{r.previousBest.toLocaleString()} → {r.score.toLocaleString()}）
              </span>
            )}
          </div>
        )}
        <div className="mt-4 text-5xl font-black tabular-nums">
          {shownScore.toLocaleString()}
        </div>
        <div className="mx-auto mt-4 flex max-w-[320px] flex-wrap justify-center gap-1.5" aria-label={`明かり ${r.lights}/${LIGHTS_TOTAL}`}>
          {Array.from({ length: LIGHTS_TOTAL }).map((_, i) => (
            <span
              key={i}
              className="h-4 w-5 rounded-[3px]"
              style={{ background: i < r.lights ? GOLD : "rgba(34,48,60,0.14)" }}
            />
          ))}
        </div>
        <div className="mt-2 text-base font-black">
          明かり {r.lights}/{LIGHTS_TOTAL}
          {r.lights >= LIGHTS_TOTAL ? " ・ 商店街が満開！" : ""}
          <span className="ml-2 text-sm font-bold text-[var(--dim)]">金 {r.goldHits}</span>
        </div>
        <div className="mt-1 text-sm font-bold text-[var(--dim)]">
          正確さ {r.accuracy.toFixed(1)}% ・ 最大コンボ {r.maxCombo}
          {total > 0 && r.maxCombo >= total ? " ・ フルコンボ！" : ""}
        </div>
      </div>

      <div className="mt-6 rounded-2xl bg-[var(--surface)] p-4">
        {rows.map(({ judge, count }) => (
          <div key={judge} className="mb-2.5 flex items-center gap-3 last:mb-0">
            <span
              className="w-24 shrink-0 text-sm font-black"
              style={{ color: JUDGE_COLOR[judge] }}
            >
              {JUDGE_LABEL[judge]}
            </span>
            <div className="h-3 flex-1 overflow-hidden rounded-full bg-[#e7dcc0]">
              <div
                className="h-full rounded-full transition-all duration-700"
                style={{
                  width: total > 0 ? `${(count / total) * 100}%` : "0%",
                  background: JUDGE_COLOR[judge],
                }}
              />
            </div>
            <span className="w-10 shrink-0 text-right font-black tabular-nums">{count}</span>
          </div>
        ))}
        <p className="mt-3 text-[13px] font-medium leading-relaxed text-[var(--dim)]">
          {r.counts.miss === 0
            ? "ミスなし。次はPERFECTの数を増やそう"
            : r.accuracy >= 85
              ? "あと少しでSランク。PERFECT（±50ms）を狙おう"
              : "ラインに重なる瞬間を見て、拍に合わせてタップしよう"}
        </p>
      </div>

      {r.saveState === "rejected" && (
        <p role="alert" className="mt-4 rounded-2xl bg-[#a33b2e]/15 px-4 py-3 text-center text-sm font-bold text-[#a33b2e]">
          この記録は保存されませんでした
        </p>
      )}
      {props.audioError && (
        <p role="alert" className="mt-4 rounded-2xl bg-[#a33b2e]/15 px-4 py-3 text-center text-sm font-bold text-[#a33b2e]">
          {props.audioError}
        </p>
      )}
      <div className="h-4" />
      </div>

      {/* Actions stay pinned in thumb reach, clear of the shell tab bar.
          The save-failure retry lives here too, never below the fold. */}
      <div className="px-4 pb-safe pt-2">
        {r.saveState === "error" && (
          <div role="alert" className="mb-2 rounded-2xl bg-[#a33b2e]/15 px-4 py-3 text-center">
            <p className="text-sm font-bold text-[#a33b2e]">
              記録を保存できませんでした。ベストや履歴には残りません
            </p>
            <button
              type="button"
              onClick={props.onRetrySave}
              className="mt-2 rounded-full bg-[#a33b2e] px-5 py-2 font-black text-[#fffaf0]"
            >
              保存し直す
            </button>
          </div>
        )}
        <button
          type="button"
          disabled={actionsLocked}
          onClick={props.onRetry}
          className="w-full rounded-full bg-[var(--accent)] py-4 text-xl font-black text-[var(--on-accent)] shadow-[0_6px_24px_rgba(242,194,48,0.45)] active:scale-[0.98]"
        >
          もう一回
        </button>
        <button
          type="button"
          disabled={actionsLocked}
          onClick={props.onTitle}
          className="mt-2 w-full rounded-full bg-[var(--surface)] py-3.5 font-black active:scale-[0.98]"
        >
          曲をえらぶ
        </button>
        <div className="h-3" />
      </div>
    </div>
  );
}
