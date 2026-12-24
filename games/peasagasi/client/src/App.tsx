import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";
import { AOMARU } from "./aomaru";
import {
BOARD_CLEAR_BONUS,
CLEAR_TIME_BONUS_MS,
FEVER_COMBO,
GOLD_TIME_BONUS_MS,
HINT_EVERY,
MAX_TIME_MS,
MISS_TIME_PENALTY_MS,
TIME_LIMIT_MS,
boardSpec,
dealBoard,
faceForPair,
pairPoints,
rankFor,
type Card,
type CardFace,
type Rank,
} from "./game";
import { sound } from "./sound";

type Screen = "title" | "playing" | "result";

interface RunResult {
  score: number;
  pairs: number;
  maxCombo: number;
  boards: number;
  gold: number;
  nest: CardFace[];
  rank: Rank;
}

interface Floater {
  id: number;
  x: number; // percent within board
  y: number;
  text: string;
  fever: boolean;
  bad?: boolean;
}

interface PendingTimer {
  callback: () => void;
  dueAt: number;
  remainingMs: number;
  handle: number | null;
}

const SOUND_KEY = "peasagasi-sound";

function buzz(pattern: number | number[]) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // vibration unavailable; sound and motion still carry the feedback
  }
}

export function App() {
  const queryClient = useQueryClient();
  const stateQuery = useQuery({
    queryKey: ["peasagasi-state"],
    queryFn: () => api.getState({}),
  });

  const [screen, setScreen] = useState<Screen>("title");
  const [paused, setPaused] = useState(false);
  const [soundOn, setSoundOn] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SOUND_KEY) !== "off";
    } catch {
      return true;
    }
  });

  const [cards, setCards] = useState<Card[]>([]);
  const [boardIndex, setBoardIndex] = useState(0);
  const [flipped, setFlipped] = useState<number[]>([]);
  const [shaking, setShaking] = useState<number[]>([]);
  const [popPair, setPopPair] = useState<number | null>(null);
  const [score, setScore] = useState(0);
  const [combo, setCombo] = useState(0);
  const [pairsTotal, setPairsTotal] = useState(0);
  const [boardsCleared, setBoardsCleared] = useState(0);
  const [timeLeftMs, setTimeLeftMs] = useState(TIME_LIMIT_MS);
  const [banner, setBanner] = useState<string | null>(null);
  const [floaters, setFloaters] = useState<Floater[]>([]);
  const [queuedIndices, setQueuedIndices] = useState<number[]>([]);
  const [nestFaces, setNestFaces] = useState<CardFace[]>([]);
  const [hintPair, setHintPair] = useState<number | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const [saveInfo, setSaveInfo] = useState<{
    isNewBest: boolean;
    best: number;
    previousBest: number | null;
  } | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);

  // Mirrors for timers/timeouts, which must never read stale state.
  const screenRef = useRef<Screen>("title");
  const pausedRef = useRef(false);
  const lockRef = useRef(false);
  const runIdRef = useRef(0);
  const cardsRef = useRef<Card[]>([]);
  const flippedRef = useRef<number[]>([]);
  const scoreRef = useRef(0);
  const comboRef = useRef(0);
  const maxComboRef = useRef(0);
  const pairsRef = useRef(0);
  const boardsRef = useRef(0);
  const goldRef = useRef(0);
  const nestRef = useRef<CardFace[]>([]);
  const hintRef = useRef<number | null>(null);
  const boardIndexRef = useRef(0);
  const endAtRef = useRef(0);
  const remainingRef = useRef(TIME_LIMIT_MS);
  const timerRef = useRef<number | null>(null);
  const lastTickSecRef = useRef(-1);
  const floaterIdRef = useRef(0);
  const pendingTimersRef = useRef(new Map<number, PendingTimer>());
  const pendingTimerSeqRef = useRef(0);
  const queuedTapsRef = useRef<number[]>([]);
  // Position/time of the tap that caused a screen transition, so the second
  // half of a double-tap landing on whatever is now underneath (a card, the
  // start button) is ignored instead of misfiring.
  const transitionGuardRef = useRef<{ x: number; y: number; until: number } | null>(null);
  const pausedAtRef = useRef(0);
  const resumedAtRef = useRef(0);
  const resultShownAtRef = useRef(0);
  // When the current press on a result button began. A normal click presses
  // the button after the result is shown and must go through immediately;
  // only a tap already in flight when time ran out (no press on the button,
  // or one that started before the result appeared) is held back briefly.
  const resultPressAtRef = useRef<number | null>(null);
  const boardTransitionRef = useRef(false);
  // Time ran out (or a miss penalty spent the last seconds) while a pair is
  // still resolving: let the reveal finish, then end the run at unlock
  // unless a gold/clear bonus earned the seconds back.
  const pendingFinishRef = useRef(false);
  const resultTokenRef = useRef(0);
  const onCardTapRef = useRef<(index: number) => void>(() => {});

  const fever = combo >= FEVER_COMBO;
  const spec = boardSpec(boardIndex);
  const rows = (spec.pairs * 2) / spec.cols;
  const matchedPairsOnBoard = cards.filter((c) => c.matched).length / 2;

  useEffect(() => {
    sound.enabled = soundOn;
    try {
      localStorage.setItem(SOUND_KEY, soundOn ? "on" : "off");
    } catch {
      // storage unavailable; toggle still works for this session
    }
  }, [soundOn]);

  const saveMutation = useMutation({
    mutationFn: (input: { result: RunResult; token: number }) =>
      api.savePlay({
        score: input.result.score,
        pairs: input.result.pairs,
        maxCombo: input.result.maxCombo,
        boards: input.result.boards,
      }),
    onMutate: (input) => {
      if (input.token === resultTokenRef.current) setSaveFailed(false);
    },
    onSuccess: (data, input) => {
      void queryClient.invalidateQueries({ queryKey: ["peasagasi-state"] });
      // A slow save from an earlier run must not overwrite the current
      // result screen (or play the new-record jingle mid-game).
      if (input.token !== resultTokenRef.current) return;
      setSaveInfo(data);
      setSaveFailed(false);
      if (data.isNewBest) sound.newRecord();
    },
    onError: (_error, input) => {
      if (input.token === resultTokenRef.current) setSaveFailed(true);
    },
  });
  const saveRef = useRef(saveMutation.mutate);
  saveRef.current = saveMutation.mutate;

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // Card-resolution timers are managed explicitly so pausing freezes the
  // whole game — not just the countdown. Without this, pausing right after
  // flipping a second card let the pair resolve (or the next board deal)
  // behind the pause overlay while the clock stayed stopped.
  const armPendingTimer = useCallback((id: number, timer: PendingTimer) => {
    timer.dueAt = Date.now() + timer.remainingMs;
    timer.handle = window.setTimeout(() => {
      pendingTimersRef.current.delete(id);
      timer.callback();
    }, timer.remainingMs);
  }, []);

  const scheduleGameTimeout = useCallback(
    (callback: () => void, delayMs: number) => {
      const id = ++pendingTimerSeqRef.current;
      const timer: PendingTimer = {
        callback,
        dueAt: 0,
        remainingMs: delayMs,
        handle: null,
      };
      pendingTimersRef.current.set(id, timer);
      if (!pausedRef.current) armPendingTimer(id, timer);
      return id;
    },
    [armPendingTimer],
  );

  const freezePendingTimers = useCallback(() => {
    const now = Date.now();
    for (const timer of pendingTimersRef.current.values()) {
      if (timer.handle !== null) {
        window.clearTimeout(timer.handle);
        timer.handle = null;
        timer.remainingMs = Math.max(0, timer.dueAt - now);
      }
    }
  }, []);

  const resumePendingTimers = useCallback(() => {
    for (const [id, timer] of pendingTimersRef.current) {
      if (timer.handle === null) armPendingTimer(id, timer);
    }
  }, [armPendingTimer]);

  const clearPendingTimers = useCallback(() => {
    for (const timer of pendingTimersRef.current.values()) {
      if (timer.handle !== null) window.clearTimeout(timer.handle);
    }
    pendingTimersRef.current.clear();
  }, []);

  const clearQueuedTap = useCallback(() => {
    queuedTapsRef.current = [];
    setQueuedIndices([]);
  }, []);

  const armTransitionGuard = useCallback(
    (event?: ReactMouseEvent<HTMLButtonElement>) => {
      if (!event || event.detail === 0) return;
      transitionGuardRef.current = {
        x: event.clientX,
        y: event.clientY,
        until: Date.now() + 350,
      };
    },
    [],
  );

  const isGuardedTap = useCallback((x: number, y: number) => {
    const guard = transitionGuardRef.current;
    return (
      guard !== null &&
      Date.now() < guard.until &&
      Math.hypot(x - guard.x, y - guard.y) < 72
    );
  }, []);

  // Result buttons: a press that began on the button after the result was
  // shown is a deliberate, normal click and activates right away, however
  // fast it comes. Anything else (a tap in flight at time-up landing on the
  // button, a held key releasing into the auto-focused button) keeps the
  // short settling guard so the score is seen before a restart.
  const canActivateResult = useCallback(() => {
    const pressAt = resultPressAtRef.current;
    if (pressAt !== null && pressAt >= resultShownAtRef.current) return true;
    return Date.now() - resultShownAtRef.current >= 600;
  }, []);

  // Taps made while a pair is still resolving are queued (up to a full
  // pair, so a fast player can tap the next two cards during the resolve
  // animation) and flipped as soon as input unlocks, instead of dropped.
  const processQueuedTap = useCallback((runId: number) => {
    if (runIdRef.current !== runId) return;
    while (
      queuedTapsRef.current.length > 0 &&
      !lockRef.current &&
      screenRef.current === "playing" &&
      !pausedRef.current
    ) {
      const next = queuedTapsRef.current[0];
      queuedTapsRef.current = queuedTapsRef.current.slice(1);
      setQueuedIndices(queuedTapsRef.current);
      if (next === undefined) break;
      onCardTapRef.current(next);
    }
  }, []);

  const finishRun = useCallback(() => {
    if (screenRef.current !== "playing") return;
    runIdRef.current += 1;
    stopTimer();
    clearPendingTimers();
    clearQueuedTap();
    boardTransitionRef.current = false;
    pendingFinishRef.current = false;
    lockRef.current = true;
    pausedRef.current = false;
    setPaused(false);
    resultShownAtRef.current = Date.now();
    resultPressAtRef.current = null;
    setBanner(null);
    setFloaters([]);
    hintRef.current = null;
    setHintPair(null);
    setTimeLeftMs(0);
    const r: RunResult = {
      score: scoreRef.current,
      pairs: pairsRef.current,
      maxCombo: maxComboRef.current,
      boards: boardsRef.current,
      gold: goldRef.current,
      nest: nestRef.current,
      rank: rankFor(scoreRef.current),
    };
    setResult(r);
    setSaveInfo(null);
    setSaveFailed(false);
    screenRef.current = "result";
    setScreen("result");
    sound.finish();
    const token = ++resultTokenRef.current;
    saveRef.current({ result: r, token });
  }, [clearPendingTimers, clearQueuedTap, stopTimer]);

  const startTimer = useCallback(() => {
    stopTimer();
    timerRef.current = window.setInterval(() => {
      const remaining = endAtRef.current - Date.now();
      if (remaining <= 0) {
        if (lockRef.current) {
          pendingFinishRef.current = true;
          setTimeLeftMs(0);
          return;
        }
        finishRun();
        return;
      }
      setTimeLeftMs(remaining);
      const sec = Math.ceil(remaining / 1000);
      if (sec <= 5 && sec !== lastTickSecRef.current) {
        lastTickSecRef.current = sec;
        sound.tick();
      }
    }, 50);
  }, [finishRun, stopTimer]);

  const dealNextBoard = useCallback(
    (index: number) => {
      const next = dealBoard(boardSpec(index));
      cardsRef.current = next;
      flippedRef.current = [];
      boardTransitionRef.current = false;
      clearQueuedTap();
      hintRef.current = null;
      setHintPair(null);
      setCards(next);
      setFlipped([]);
      setShaking([]);
      setPopPair(null);
      boardIndexRef.current = index;
      setBoardIndex(index);
    },
    [clearQueuedTap],
  );

  const startGame = useCallback((event?: ReactMouseEvent<HTMLButtonElement>) => {
    armTransitionGuard(event);
    runIdRef.current += 1;
    resultTokenRef.current += 1;
    clearPendingTimers();
    clearQueuedTap();
    boardTransitionRef.current = false;
    pendingFinishRef.current = false;
    scoreRef.current = 0;
    comboRef.current = 0;
    maxComboRef.current = 0;
    pairsRef.current = 0;
    boardsRef.current = 0;
    goldRef.current = 0;
    nestRef.current = [];
    hintRef.current = null;
    lockRef.current = false;
    pausedRef.current = false;
    resumedAtRef.current = Date.now();
    lastTickSecRef.current = -1;
    setScore(0);
    setCombo(0);
    setPairsTotal(0);
    setBoardsCleared(0);
    setNestFaces([]);
    setHintPair(null);
    setBanner(null);
    setFloaters([]);
    setResult(null);
    setSaveInfo(null);
    setPaused(false);
    dealNextBoard(0);
    setTimeLeftMs(TIME_LIMIT_MS);
    remainingRef.current = TIME_LIMIT_MS;
    endAtRef.current = Date.now() + TIME_LIMIT_MS;
    screenRef.current = "playing";
    setScreen("playing");
    sound.click();
    startTimer();
  }, [armTransitionGuard, clearPendingTimers, clearQueuedTap, dealNextBoard, startTimer]);

  const pauseGame = useCallback((fromAuto = false) => {
    if (screenRef.current !== "playing" || pausedRef.current) return;
    // Unmounting the focused resume button can fire a window blur in some
    // webviews; without this grace the game re-pauses the instant it resumes.
    if (fromAuto && Date.now() - resumedAtRef.current < 800) return;
    remainingRef.current = Math.max(0, endAtRef.current - Date.now());
    stopTimer();
    freezePendingTimers();
    pausedRef.current = true;
    pausedAtRef.current = Date.now();
    setPaused(true);
  }, [freezePendingTimers, stopTimer]);

  const resumeGame = useCallback(
    (event?: ReactMouseEvent<HTMLButtonElement>) => {
      if (screenRef.current !== "playing" || !pausedRef.current) return;
      // The resume button is auto-focused; a key held from activating the
      // pause button must not release into an instant resume, and the
      // second half of a double-tap on pause must not cancel the pause.
      const sincePause = Date.now() - pausedAtRef.current;
      if (sincePause < (event?.detail === 0 ? 500 : 350)) return;
      armTransitionGuard(event);
      endAtRef.current = Date.now() + remainingRef.current;
      pausedRef.current = false;
      resumedAtRef.current = Date.now();
      setPaused(false);
      sound.click();
      resumePendingTimers();
      startTimer();
    },
    [armTransitionGuard, resumePendingTimers, startTimer],
  );

  const quitToTitle = useCallback((event?: ReactMouseEvent<HTMLButtonElement>) => {
    armTransitionGuard(event);
    runIdRef.current += 1;
    resultTokenRef.current += 1;
    stopTimer();
    clearPendingTimers();
    clearQueuedTap();
    boardTransitionRef.current = false;
    pendingFinishRef.current = false;
    setBanner(null);
    setFloaters([]);
    pausedRef.current = false;
    setPaused(false);
    screenRef.current = "title";
    setScreen("title");
    sound.click();
  }, [armTransitionGuard, clearPendingTimers, clearQueuedTap, stopTimer]);

  // Auto-pause when the tab/app goes to the background or loses focus
  // mid-run, so the countdown never advances while the player can't act.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) pauseGame(true);
    };
    const onBlur = () => pauseGame(true);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("pagehide", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pagehide", onBlur);
    };
  }, [pauseGame]);

  useEffect(
    () => () => {
      stopTimer();
      clearPendingTimers();
    },
    [clearPendingTimers, stopTimer],
  );

  const addFloater = useCallback(
    (x: number, y: number, text: string, isFever: boolean, bad = false) => {
      const id = ++floaterIdRef.current;
      setFloaters((prev) => [...prev.slice(-5), { id, x, y, text, fever: isFever, bad }]);
      scheduleGameTimeout(() => {
        setFloaters((prev) => prev.filter((f) => f.id !== id));
      }, 950);
    },
    [scheduleGameTimeout],
  );

  // Seconds are earned (gold pair, board clear) and spent (a miss that
  // breaks a combo or fumbles gold). Applied when the result is revealed,
  // never at the tap, so the clock cannot spoil a card still flipping.
  const adjustTime = (deltaMs: number) => {
    const now = Date.now();
    endAtRef.current =
      deltaMs > 0
        ? Math.min(endAtRef.current + deltaMs, now + MAX_TIME_MS)
        : endAtRef.current + deltaMs;
    const remaining = endAtRef.current - now;
    setTimeLeftMs(Math.max(0, remaining));
    if (remaining <= 0) {
      pendingFinishRef.current = true;
      clearQueuedTap();
    } else if (remaining > 350) {
      pendingFinishRef.current = false;
    }
  };

  const finishIfPending = (runId: number): boolean => {
    if (runIdRef.current !== runId) return true;
    if (pendingFinishRef.current && endAtRef.current - Date.now() <= 350) {
      finishRun();
      return true;
    }
    pendingFinishRef.current = false;
    return false;
  };

  const onCardTap = (index: number) => {
    if (screenRef.current !== "playing" || pausedRef.current) return;
    if (pendingFinishRef.current) return;
    const card = cardsRef.current[index];
    if (!card || card.matched || flippedRef.current.includes(index)) return;
    if (lockRef.current) {
      // Queue the tap for when the current pair finishes resolving. During
      // a board transition the index would point at a different card on the
      // next board, so those taps are ignored instead.
      if (
        !boardTransitionRef.current &&
        queuedTapsRef.current.length < 2 &&
        !queuedTapsRef.current.includes(index)
      ) {
        queuedTapsRef.current = [...queuedTapsRef.current, index];
        setQueuedIndices(queuedTapsRef.current);
      }
      return;
    }
    if (Date.now() >= endAtRef.current) {
      finishRun();
      return;
    }

    sound.flip();
    const nowFlipped = [...flippedRef.current, index];
    flippedRef.current = nowFlipped;
    setFlipped(nowFlipped);
    if (nowFlipped.length < 2) return;

    lockRef.current = true;
    const runId = runIdRef.current;
    const [firstIdx = -1, secondIdx = -1] = nowFlipped;
    const first = cardsRef.current[firstIdx];
    const second = cardsRef.current[secondIdx];
    if (!first || !second) return;

    if (first.pairId === second.pairId) {
      const newCombo = comboRef.current + 1;
      comboRef.current = newCombo;
      maxComboRef.current = Math.max(maxComboRef.current, newCombo);
      const points = pairPoints(newCombo);
      scoreRef.current += points;
      pairsRef.current += 1;
      nestRef.current = [...nestRef.current, first.face];
      if (first.gold) goldRef.current += 1;
      if (hintRef.current === first.pairId) {
        hintRef.current = null;
        setHintPair(null);
      }
      const updated = cardsRef.current.map((c) =>
        c.pairId === first.pairId ? { ...c, matched: true } : c,
      );
      cardsRef.current = updated;

      scheduleGameTimeout(() => {
        if (runIdRef.current !== runId) return;
        setCards(updated);
        setCombo(newCombo);
        setScore(scoreRef.current);
        setPairsTotal(pairsRef.current);
        setNestFaces(nestRef.current);
        setPopPair(first.pairId);
        sound.match(newCombo);
        buzz(first.gold ? [15, 40, 15, 40, 30] : newCombo >= FEVER_COMBO ? [12, 40, 24] : 12);
        if (first.gold) {
          sound.gold();
          adjustTime(GOLD_TIME_BONUS_MS);
        }
        if (newCombo === FEVER_COMBO) sound.feverStart();
        const specNow = boardSpec(boardIndexRef.current);
        const rowsNow = (specNow.pairs * 2) / specNow.cols;
        const midX =
          (((firstIdx % specNow.cols) + (secondIdx % specNow.cols)) / 2 + 0.5) /
          specNow.cols;
        const midY =
          ((Math.floor(firstIdx / specNow.cols) +
            Math.floor(secondIdx / specNow.cols)) /
            2 +
            0.5) /
          rowsNow;
        addFloater(midX * 100, midY * 100, `+${points}`, newCombo >= FEVER_COMBO);
        if (first.gold) {
          addFloater(midX * 100, Math.max(6, midY * 100 - 9), `金ペア +${GOLD_TIME_BONUS_MS / 1000}秒`, true);
        }
      }, 170);

      const boardDone = updated.every((c) => c.matched);
      if (boardDone) {
        boardTransitionRef.current = true;
        clearQueuedTap();
        boardsRef.current += 1;
        scoreRef.current += BOARD_CLEAR_BONUS;
        scheduleGameTimeout(() => {
          if (runIdRef.current !== runId) return;
          setBoardsCleared(boardsRef.current);
          setScore(scoreRef.current);
          setBanner(`盤面クリア！ +${CLEAR_TIME_BONUS_MS / 1000}秒`);
          sound.boardClear();
          buzz([20, 50, 20]);
          adjustTime(CLEAR_TIME_BONUS_MS);
        }, 400);
        scheduleGameTimeout(() => {
          if (finishIfPending(runId)) return;
          setBanner(null);
          dealNextBoard(boardIndexRef.current + 1);
          lockRef.current = false;
        }, 1080);
        if (pairsRef.current % HINT_EVERY === 0) {
          scheduleGameTimeout(() => {
            if (runIdRef.current !== runId || screenRef.current !== "playing") return;
            const remaining = [...new Set(cardsRef.current.filter((c) => !c.matched).map((c) => c.pairId))];
            const hinted = remaining[Math.floor(Math.random() * remaining.length)];
            if (hinted === undefined) return;
            hintRef.current = hinted;
            setHintPair(hinted);
            sound.hint();
            scheduleGameTimeout(() => {
              if (runIdRef.current !== runId) return;
              if (hintRef.current === hinted) {
                hintRef.current = null;
                setHintPair(null);
              }
            }, 2200);
          }, 1500);
        }
      } else {
        if (pairsRef.current % HINT_EVERY === 0) {
          // The nest flashes one remaining pair: what you matched stays on
          // the board as information for the next decision.
          const remaining = [...new Set(updated.filter((c) => !c.matched).map((c) => c.pairId))];
          const hinted = remaining[Math.floor(Math.random() * remaining.length)];
          if (hinted !== undefined) {
            scheduleGameTimeout(() => {
              if (runIdRef.current !== runId) return;
              hintRef.current = hinted;
              setHintPair(hinted);
              sound.hint();
            }, 460);
            scheduleGameTimeout(() => {
              if (runIdRef.current !== runId) return;
              if (hintRef.current === hinted) {
                hintRef.current = null;
                setHintPair(null);
              }
            }, 2800);
          }
        }
        scheduleGameTimeout(() => {
          if (finishIfPending(runId)) return;
          flippedRef.current = [];
          setFlipped([]);
          lockRef.current = false;
          processQueuedTap(runId);
        }, 380);
      }
    } else {
      const staking = comboRef.current >= 2 || first.gold || second.gold;
      comboRef.current = 0;
      scheduleGameTimeout(() => {
        if (runIdRef.current !== runId) return;
        setCombo(0);
        setShaking(nowFlipped);
        sound.miss();
        buzz(35);
        if (staking) {
          adjustTime(-MISS_TIME_PENALTY_MS);
          const specNow = boardSpec(boardIndexRef.current);
          const rowsNow = (specNow.pairs * 2) / specNow.cols;
          const midX = (((firstIdx % specNow.cols) + (secondIdx % specNow.cols)) / 2 + 0.5) / specNow.cols;
          const midY = ((Math.floor(firstIdx / specNow.cols) + Math.floor(secondIdx / specNow.cols)) / 2 + 0.5) / rowsNow;
          addFloater(midX * 100, midY * 100, `-${MISS_TIME_PENALTY_MS / 1000}秒`, false, true);
        }
      }, 260);
      scheduleGameTimeout(() => {
        if (finishIfPending(runId)) return;
        flippedRef.current = [];
        setFlipped([]);
        setShaking([]);
        lockRef.current = false;
        processQueuedTap(runId);
      }, 680);
    }
  };

  onCardTapRef.current = onCardTap;

  // Flip on pointer-down, not on click (which fires on release): rapid and
  // two-finger taps register immediately and a finger sliding off the card
  // no longer cancels the flip. Keyboard activation still arrives as a
  // click with detail === 0.
  const onCardPointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    if (isGuardedTap(event.clientX, event.clientY)) return;
    onCardTap(index);
  };

  const best = stateQuery.data?.best ?? null;
  const totalPlays = stateQuery.data?.totalPlays ?? 0;
  const secondsLeft = Math.ceil(timeLeftMs / 1000);
  const timeRatio = Math.max(0, Math.min(1, timeLeftMs / TIME_LIMIT_MS));

  return (
    <OneScreen maxWidth="430px">
      <div className="h-full p-2">
        <div
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (event.repeat && (event.key === "Enter" || event.key === " ")) {
              event.preventDefault();
            }
          }}
          className={`relative flex h-full touch-manipulation flex-col overflow-hidden rounded-[24px] border-[3px] px-4 py-3 transition-colors duration-500 select-none ${
            fever && screen === "playing"
              ? "border-[#e8a812] bg-[#faf0cd]"
              : "border-[#26303a] bg-[#f6f0dd]"
          }`}
        >
          {screen === "title" && (
            <TitleScreen
              bestScore={best?.score ?? null}
              totalPlays={totalPlays}
              recordStatus={
                stateQuery.isPending
                  ? "loading"
                  : stateQuery.isError
                    ? "error"
                    : "ready"
              }
              onRetryRecords={() => void stateQuery.refetch()}
              soundOn={soundOn}
              onToggleSound={() => setSoundOn((v) => !v)}
              onStart={(event) => {
                if (event.detail !== 0 && isGuardedTap(event.clientX, event.clientY)) return;
                startGame(event);
              }}
            />
          )}

          {screen === "playing" && (
            <>
              {/* HUD */}
              <div className="flex shrink-0 items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-bold tracking-wide text-[#707a86]">
                    スコア
                  </div>
                  <div className="text-[clamp(1.5rem,8vw,1.875rem)] font-black leading-none whitespace-nowrap text-[#26303a]">
                    <CountUp value={score} />
                  </div>
                </div>
                <div className="flex min-w-0 flex-col items-center">
                  <div
                    className={`text-[clamp(1.5rem,8vw,1.875rem)] font-black leading-none whitespace-nowrap ${
                      secondsLeft <= 10 ? "time-danger text-[#d6452b]" : "text-[#26303a]"
                    }`}
                    aria-label={`残り${secondsLeft}秒`}
                  >
                    {secondsLeft}
                    <span className="ml-0.5 text-sm font-bold">秒</span>
                  </div>
                  <div className="mt-1 text-xs font-bold whitespace-nowrap text-[#707a86]">
                    盤面{boardIndex + 1}・{matchedPairsOnBoard}/{spec.pairs}ペア
                  </div>
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <IconButton
                    label={soundOn ? "音を消す" : "音を出す"}
                    onClick={() => setSoundOn((v) => !v)}
                  >
                    <SpeakerIcon on={soundOn} />
                  </IconButton>
                  <IconButton label="一時停止" onClick={() => pauseGame()}>
                    <PauseIcon />
                  </IconButton>
                </div>
              </div>

              {/* time bar */}
              <div
                className="mt-2 h-2.5 shrink-0 overflow-hidden rounded-full bg-[#ece1c6]"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={75}
                aria-valuenow={secondsLeft}
                aria-label="残り時間"
              >
                <div
                  className={`h-full rounded-full transition-[width] duration-100 ease-linear ${
                    secondsLeft <= 10
                      ? "bg-[#d6452b]"
                      : secondsLeft <= 20
                        ? "bg-[#f2c230]"
                        : "bg-[#2f7fc4]"
                  }`}
                  style={{ width: `${timeRatio * 100}%` }}
                />
              </div>

              {/* combo / fever line (fixed height so the board never jumps) */}
              <div className="flex h-9 shrink-0 items-center justify-center">
                {fever ? (
                  <span className="fever-pulse max-w-full rounded-full bg-[#f2c230] px-3 py-1 text-sm font-black whitespace-nowrap text-[#26303a] shadow-[0_0_18px_rgba(242,194,48,0.7)] min-[380px]:px-4 min-[380px]:text-base">
                    フィーバー 得点2倍 ・ {combo}コンボ
                  </span>
                ) : combo >= 2 ? (
                  <span className="max-w-full rounded-full bg-[#f2c230] px-3 py-1 text-sm font-black whitespace-nowrap text-[#5b3d00] min-[380px]:px-4 min-[380px]:text-base">
                    {combo}コンボ！
                  </span>
                ) : (
                  <span className="text-sm font-bold whitespace-nowrap text-[#707a86]">
                    そろえたペア {pairsTotal}
                    {boardsCleared > 0 && ` ・ クリア盤面 ${boardsCleared}`}
                  </span>
                )}
              </div>

              {/* nest: matched pairs stay here and grow across boards */}
              <div className="mb-2 flex h-9 shrink-0 items-center gap-1 overflow-hidden rounded-full border border-[#26303a]/15 bg-[#fffaf0]/80 px-2.5" aria-label={`巣の羽根${nestFaces.length}枚`}>
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#2f7fc4]" aria-hidden="true">
                  <svg viewBox="0 0 100 100" className="h-4 w-4"><path d="M62 12 C44 24 34 44 36 66 L24 88 L46 74 C68 70 82 50 80 26 C74 32 68 34 62 12 Z" fill="none" stroke="#fff" strokeWidth="9" strokeLinejoin="round" /></svg>
                </span>
                {nestFaces.length === 0 ? (
                  <span className="text-xs font-bold text-[#707a86]">そろえたペアが巣にたまる</span>
                ) : (
                  nestFaces.slice(-14).map((face, i) => (
                    <span key={i} className="nest-in flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#f6f0dd]" aria-hidden="true">
                      <ShapeSvg face={face} className="h-4 w-4" />
                    </span>
                  ))
                )}
                <span className="ml-auto shrink-0 text-xs font-black text-[#707a86]">羽根 {nestFaces.length}</span>
              </div>

              {/* board */}
              <OneScreen.Fill className="relative min-h-0">
                <div
                  className="grid h-full"
                  style={{
                    gridTemplateColumns: `repeat(${spec.cols}, 1fr)`,
                    gridTemplateRows: `repeat(${rows}, 1fr)`,
                    gap: spec.cols >= 5 ? 6 : 8,
                  }}
                >
                  {cards.map((card, i) => {
                    const isUp = card.matched || flipped.includes(i);
                    return (
                      <button
                        key={`${boardIndex}-${card.id}`}
                        type="button"
                        aria-label={
                          isUp
                            ? `${card.gold ? "金の" : ""}${card.face.color.label}の${card.face.shape.label}${card.matched ? "（そろった）" : ""}`
                            : `カード${i + 1}`
                        }
                        disabled={paused}
                        aria-disabled={card.matched || undefined}
                        onPointerDown={(event) => onCardPointerDown(event, i)}
                        onClick={(event) => {
                          if (event.detail === 0) onCardTap(i);
                        }}
                        className={`deal-in card-scene block h-full min-h-0 w-full touch-none rounded-[14px] select-none active:brightness-110 focus-visible:outline-3 focus-visible:outline-[#f2c230] ${
                          card.matched ? "cursor-default" : "cursor-pointer"
                        } ${
                          queuedIndices.includes(i)
                            ? "outline-3 outline-solid outline-[#f2c230] outline-offset-2"
                            : ""
                        }`}
                        style={{ animationDelay: `${i * 16}ms` }}
                      >
                        <span
                          className={`card-inner ${isUp ? "is-up" : ""} ${
                            shaking.includes(i) ? "miss-shake" : ""
                          } ${card.matched && popPair === card.pairId ? "match-pop" : ""}`}
                        >
                          <span className={`card-face card-back ${hintPair === card.pairId && !card.matched ? "hint-glow" : ""}`} aria-hidden="true">
                            <svg viewBox="0 0 100 100" className="max-h-[62%] w-[46%] opacity-90">
                              <path
                                d="M62 12 C44 24 34 44 36 66 L24 88 L46 74 C68 70 82 50 80 26 C74 32 68 34 62 12 Z"
                                fill="none"
                                stroke="#ffffff"
                                strokeWidth="7"
                                strokeLinejoin="round"
                              />
                            </svg>
                          </span>
                          <span
                            className={`card-face card-front ${card.gold ? "card-gold" : ""} ${
                              card.matched
                                ? "shadow-[inset_0_0_0_4px_#2f7fc4]"
                                : card.gold
                                  ? "shadow-[inset_0_0_0_3px_#96690a]"
                                  : "shadow-[inset_0_0_0_2px_#d8cdb0]"
                            }`}
                            aria-hidden="true"
                          >
                            {card.gold && (
                              <span className="absolute top-1 right-1 rounded-full bg-[#26303a] px-1.5 py-0.5 text-[10px] leading-none font-black text-[#f2c230]">金</span>
                            )}
                            <ShapeSvg face={card.face} className={`max-h-[72%] w-[64%] transition-opacity duration-300 ${card.matched && popPair !== card.pairId && !card.gold ? "opacity-45" : ""}`} />
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>

                {floaters.map((f) => (
                  <span
                    key={f.id}
                    className={`float-up pointer-events-none absolute z-10 text-2xl font-black whitespace-nowrap ${
                      f.bad ? "text-[#d6452b]" : f.fever ? "text-[#96690a]" : "text-[#2f7fc4]"
                    }`}
                    style={{
                      left: `${f.x}%`,
                      top: `${f.y}%`,
                      textShadow: "0 2px 0 rgba(246,240,221,0.9)",
                    }}
                    aria-hidden="true"
                  >
                    {f.text}
                  </span>
                ))}

                {banner && (
                  <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
                    <span className="banner-in rounded-full bg-[#26303a] px-6 py-2.5 text-2xl font-black text-[#f6f0dd] shadow-lg">
                      {banner}
                    </span>
                  </div>
                )}
              </OneScreen.Fill>

              {paused && (
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label="一時停止中"
                  className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 overflow-y-auto bg-[#26303a]/70 px-8 py-6"
                >
                  <p className="mb-2 text-3xl font-black text-[#f6f0dd]">一時停止中</p>
                  <button
                    type="button"
                    autoFocus
                    onClick={resumeGame}
                    className="w-full max-w-64 shrink-0 rounded-full bg-[#2f7fc4] py-3.5 text-xl font-black text-white shadow-[0_5px_0_#1f5c94] transition-transform active:translate-y-1 active:shadow-none"
                  >
                    再開する
                  </button>
                  <button
                    type="button"
                    onClick={startGame}
                    className="w-full max-w-64 shrink-0 rounded-full bg-[#e9dfc6] py-3 text-base font-bold text-[#26303a] shadow-[0_4px_0_#cbbd97] transition-transform active:translate-y-1 active:shadow-none"
                  >
                    最初からやり直す
                  </button>
                  <button
                    type="button"
                    onClick={() => setSoundOn((v) => !v)}
                    className="w-full max-w-64 shrink-0 rounded-full bg-[#e9dfc6] py-3 text-base font-bold text-[#26303a] shadow-[0_4px_0_#cbbd97] transition-transform active:translate-y-1 active:shadow-none"
                  >
                    音：{soundOn ? "オン" : "オフ"}
                  </button>
                  <button
                    type="button"
                    onClick={quitToTitle}
                    className="w-full max-w-64 shrink-0 rounded-full bg-[#e9dfc6] py-3 text-base font-bold text-[#26303a] shadow-[0_4px_0_#cbbd97] transition-transform active:translate-y-1 active:shadow-none"
                  >
                    タイトルへ戻る
                  </button>
                </div>
              )}
            </>
          )}

          {screen === "result" && result && (
            <ResultScreen
              result={result}
              isNewBest={saveInfo?.isNewBest ?? false}
              bestScore={saveInfo?.best ?? best?.score ?? null}
              saveFailed={saveFailed}
              savePending={saveMutation.isPending}
              onRetrySave={() =>
                saveMutation.mutate({ result, token: resultTokenRef.current })
              }
              onPress={() => {
                resultPressAtRef.current = Date.now();
              }}
              onRetry={(event) => {
                if (!canActivateResult()) return;
                startGame(event);
              }}
              onTitle={(event) => {
                if (!canActivateResult()) return;
                quitToTitle(event);
              }}
            />
          )}
        </div>
      </div>
    </OneScreen>
  );
}

// ---------------------------------------------------------------------------

/** あおまる基準v2 PNG：タイトル／結果の案内役（カード操作には重ねない）。 */
function AomaruGuide({ mood, size = 72 }: { mood: "normal" | "smile" | "worried"; size?: number }) {
  return (
    <img src={AOMARU[mood]} alt="案内役のあおまる" width={size} height={size} draggable={false}
      className="pointer-events-none mx-auto block"
      style={{ width: size, height: size, maxWidth: "100%", objectFit: "contain" }} />
  );
}

function TitleScreen(props: {
  bestScore: number | null;
  totalPlays: number;
  recordStatus: "loading" | "error" | "ready";
  onRetryRecords: () => void;
  soundOn: boolean;
  onToggleSound: () => void;
  onStart: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
  const demoPairs = [faceForPair(3), faceForPair(3)];
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 justify-end">
        <IconButton
          label={props.soundOn ? "音を消す" : "音を出す"}
          onClick={props.onToggleSound}
        >
          <SpeakerIcon on={props.soundOn} />
        </IconButton>
      </div>

      <OneScreen.Fill scroll className="min-h-0">
        <div className="flex min-h-full flex-col items-center justify-center py-2">
        <p className="rise-in text-sm font-black tracking-[0.3em] text-[#96690a]">
          神経衰弱 ・ 60秒
        </p>
        <h1
          className="rise-in mt-1 text-[clamp(2.75rem,15vw,3.75rem)] font-black leading-tight whitespace-nowrap text-[#26303a]"
          style={{ animationDelay: "60ms" }}
        >
          ペアさがし
        </h1>
        <p className="rise-in mt-2 text-base font-black text-[#26303a]" style={{ animationDelay: "110ms" }}>
          金のペアを追うか、確実にそろえるか。
        </p>

        <div className="mt-3"><AomaruGuide mood="normal" size={68} /></div>

        {/* demo cards: a matched pair and two backs */}
        <div className="mt-5 flex w-full max-w-80 gap-2.5" aria-hidden="true">
          {demoPairs.map((face, i) => (
            <div
              key={i}
              className="card-gold rise-in relative flex h-24 min-w-0 flex-1 items-center justify-center rounded-[14px] shadow-[inset_0_0_0_3px_#96690a]"
              style={{ animationDelay: `${140 + i * 90}ms` }}
            >
              <span className="absolute top-1.5 right-1.5 rounded-full bg-[#26303a] px-1.5 py-0.5 text-[10px] leading-none font-black text-[#f2c230]">金</span>
              <ShapeSvg face={face} className="max-h-[72%] w-[64%]" />
            </div>
          ))}
          {[0, 1].map((i) => (
            <div
              key={i}
              className="card-back rise-in flex h-24 min-w-0 flex-1 items-center justify-center rounded-[14px]"
              style={{ animationDelay: `${320 + i * 90}ms` }}
            >
              <svg viewBox="0 0 100 100" className="max-h-[62%] w-[46%] opacity-90">
                <path
                  d="M62 12 C44 24 34 44 36 66 L24 88 L46 74 C68 70 82 50 80 26 C74 32 68 34 62 12 Z"
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth="7"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          ))}
        </div>

        <ul className="mt-6 space-y-2 text-left text-base font-bold leading-snug text-[#26303a]">
          <li>同じ絵柄を2枚。{FEVER_COMBO}連続で<span className="text-[#96690a]">フィーバー2倍</span></li>
          <li><span className="text-[#96690a]">金ペア +{GOLD_TIME_BONUS_MS / 1000}秒</span>、盤面クリア +{CLEAR_TIME_BONUS_MS / 1000}秒</li>
          <li>2コンボ以上・金追いのミスは <span className="text-[#d6452b]">-{MISS_TIME_PENALTY_MS / 1000}秒</span>。{HINT_EVERY}ペアごとに巣がひらめく</li>
        </ul>

        {props.bestScore !== null ? (
          <p className="mt-2 rounded-full bg-[#ece1c6] px-4 py-1.5 text-base font-black text-[#96690a]">
            ベスト {props.bestScore.toLocaleString()}点
            <span className="ml-2 text-sm font-bold text-[#707a86]">
              プレイ{props.totalPlays}回
            </span>
          </p>
        ) : props.recordStatus === "loading" ? (
          <p className="mt-2 text-sm font-bold text-[#707a86]">
            記録を読み込み中…
          </p>
        ) : props.recordStatus === "error" ? (
          <p className="mt-2 flex items-center gap-2 text-sm font-bold text-[#d6452b]">
            記録を取得できませんでした
            <button
              type="button"
              onClick={props.onRetryRecords}
              className="rounded-full bg-[#e9dfc6] px-3.5 py-1.5 text-sm font-bold text-[#26303a]"
            >
              再読み込み
            </button>
          </p>
        ) : (
          <p className="mt-2 text-sm font-bold text-[#707a86]">
            まだ記録なし。最初のベストを作ろう
          </p>
        )}
        </div>
      </OneScreen.Fill>

      <button
        type="button"
        onClick={props.onStart}
        className="w-full shrink-0 rounded-full bg-[#2f7fc4] py-4 text-2xl font-black text-white shadow-[0_6px_0_#1f5c94] transition-transform active:translate-y-1.5 active:shadow-none"
      >
        スタート
      </button>
    </div>
  );
}

function ResultScreen(props: {
  result: RunResult;
  isNewBest: boolean;
  bestScore: number | null;
  saveFailed: boolean;
  savePending: boolean;
  onRetrySave: () => void;
  onPress: () => void;
  onRetry: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onTitle: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
  const { result } = props;
  const rankColor =
    result.rank === "S"
      ? "#e8a812"
      : result.rank === "A"
        ? "#2f7fc4"
        : result.rank === "B"
          ? "#2a9d8f"
          : "#707a86";
  return (
    <div className="relative flex h-full flex-col">
      {props.isNewBest && <Confetti />}
      <OneScreen.Fill scroll className="min-h-0">
        <div className="flex min-h-full flex-col items-center justify-center py-2">
        <p className="text-sm font-black tracking-[0.3em] text-[#707a86]">
          タイムアップ！
        </p>

        <div className="mt-2"><AomaruGuide mood={result.rank === "C" ? "worried" : result.rank === "B" ? "normal" : "smile"} size={60} /></div>
        <div className="relative mt-2">
          <div
            className="stamp-in flex h-32 w-32 items-center justify-center rounded-full border-8 bg-[#fffaf0]/70"
            style={{ borderColor: rankColor }}
            aria-label={`ランク${result.rank}`}
          >
            <span
              className="text-7xl font-black leading-none"
              style={{ color: rankColor }}
            >
              {result.rank}
            </span>
          </div>
          {props.isNewBest && (
            <span className="fever-pulse absolute -right-12 top-1 rounded-full bg-[#f2c230] px-3.5 py-1.5 text-base font-black whitespace-nowrap text-[#26303a] shadow-lg">
              新記録！
            </span>
          )}
        </div>

        <p className="mt-4 text-sm font-bold text-[#707a86]">スコア</p>
        <p className="text-[clamp(2.75rem,15vw,3.75rem)] font-black leading-none whitespace-nowrap text-[#26303a]">
          <CountUp value={result.score} durationMs={900} fromZero />
          <span className="ml-1 text-2xl font-bold">点</span>
        </p>

        <dl className="mt-6 grid w-full max-w-80 grid-cols-3 gap-2 text-center">
          <Stat label="そろえたペア" value={`${result.pairs}`} />
          <Stat label="最大コンボ" value={`${result.maxCombo}`} />
          <Stat label="クリア盤面" value={`${result.boards}`} />
        </dl>

        {result.nest.length > 0 && (
          <div className="mt-4 flex max-w-80 flex-wrap items-center justify-center gap-1" aria-label={`巣の羽根${result.nest.length}枚、金ペア${result.gold}組`}>
            {result.nest.slice(-16).map((face, i) => (
              <span key={i} className="flex h-7 w-7 items-center justify-center rounded-full bg-[#fffaf0]" aria-hidden="true">
                <ShapeSvg face={face} className="h-4.5 w-4.5" />
              </span>
            ))}
            <span className="ml-1 text-sm font-black text-[#96690a]">金ペア ×{result.gold}</span>
          </div>
        )}

        {props.bestScore !== null ? (
          <p className="mt-5 rounded-full bg-[#ece1c6] px-4 py-1.5 text-base font-black text-[#96690a]">
            ベスト {props.bestScore.toLocaleString()}点
          </p>
        ) : props.savePending ? (
          <p className="mt-5 text-sm font-bold text-[#707a86]">
            記録を保存中…
          </p>
        ) : null}
        {props.saveFailed && (
          <p className="mt-3 flex items-center gap-2 text-sm font-bold text-[#d6452b]">
            記録の保存に失敗しました
            <button
              type="button"
              disabled={props.savePending}
              onClick={props.onRetrySave}
              className="rounded-full bg-[#e9dfc6] px-3.5 py-1.5 text-sm font-bold text-[#26303a] disabled:opacity-60"
            >
              {props.savePending ? "保存中…" : "再試行"}
            </button>
          </p>
        )}
        </div>
      </OneScreen.Fill>

      <div className="flex shrink-0 flex-col gap-2.5">
        <button
          type="button"
          autoFocus
          onPointerDown={props.onPress}
          onClick={props.onRetry}
          className="w-full rounded-full bg-[#2f7fc4] py-4 text-2xl font-black text-white shadow-[0_6px_0_#1f5c94] transition-transform active:translate-y-1.5 active:shadow-none"
        >
          もう一度
        </button>
        <button
          type="button"
          onPointerDown={props.onPress}
          onClick={props.onTitle}
          className="w-full rounded-full bg-[#e9dfc6] py-3 text-base font-bold text-[#26303a] shadow-[0_4px_0_#cbbd97] transition-transform active:translate-y-1 active:shadow-none"
        >
          タイトルへ
        </button>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl bg-[#ece1c6] px-2 py-3">
      <dd className="text-3xl font-black leading-none text-[#26303a]">{value}</dd>
      <dt className="mt-1.5 text-xs font-bold text-[#707a86]">{label}</dt>
    </div>
  );
}

function Confetti() {
  const colors = ["#2f7fc4", "#f2c230", "#e4572e", "#2a9d8f", "#26303a"];
  const pieces = Array.from({ length: 42 }, (_, i) => {
    const rand = (seed: number) => {
      const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
      return x - Math.floor(x);
    };
    return {
      left: rand(i + 1) * 100,
      delay: rand(i + 101) * 0.7,
      duration: 2.4 + rand(i + 201) * 1.6,
      size: 7 + rand(i + 301) * 7,
      color: colors[i % colors.length] ?? "#f2c230",
      round: i % 3 === 0,
    };
  });
  return (
    <div
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
      aria-hidden="true"
    >
      {pieces.map((p, i) => (
        <span
          key={i}
          className="confetti-piece absolute top-0"
          style={{
            left: `${p.left}%`,
            width: p.size,
            height: p.round ? p.size : p.size * 0.45,
            backgroundColor: p.color,
            borderRadius: p.round ? "50%" : 2,
            animationDelay: `${p.delay}s`,
            animationDuration: `${p.duration}s`,
          }}
        />
      ))}
    </div>
  );
}

function CountUp({
  value,
  durationMs = 320,
  fromZero = false,
}: {
  value: number;
  durationMs?: number;
  fromZero?: boolean;
}) {
  const [display, setDisplay] = useState(fromZero ? 0 : value);
  const fromRef = useRef(fromZero ? 0 : value);
  useEffect(() => {
    const from = fromRef.current;
    if (from === value) {
      setDisplay(value);
      return;
    }
    let raf = 0;
    let start: number | null = null;
    const step = (now: number) => {
      if (start === null) start = now;
      const t = Math.max(0, Math.min(1, (now - start) / durationMs));
      const eased = 1 - Math.pow(1 - t, 3);
      const current = Math.round(from + (value - from) * eased);
      fromRef.current = current;
      setDisplay(current);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, durationMs]);
  return <>{display.toLocaleString()}</>;
}

function ShapeSvg({ face, className }: { face: CardFace; className?: string }) {
  return (
    <svg viewBox="0 0 100 100" className={className} aria-hidden="true">
      <path
        d={face.shape.path}
        fill={face.color.value}
        stroke={face.color.value}
        strokeWidth="9"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function IconButton(props: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      onClick={props.onClick}
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#e9dfc6] text-[#26303a] shadow-[0_3px_0_#cbbd97] transition-transform active:translate-y-0.5 active:shadow-none"
    >
      {props.children}
    </button>
  );
}

function SpeakerIcon({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" aria-hidden="true">
      <path
        d="M4 9v6h4l5 4V5L8 9H4Z"
        fill="currentColor"
        stroke="currentColor"
        strokeLinejoin="round"
      />
      {on ? (
        <path
          d="M16 9c1.2 1.6 1.2 4.4 0 6M18.5 6.5c2.4 3.2 2.4 7.8 0 11"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      ) : (
        <path
          d="M16 9.5l5 5m0-5l-5 5"
          stroke="#d6452b"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-6 w-6"
      fill="currentColor"
      aria-hidden="true"
    >
      <rect x="6" y="5" width="4" height="14" rx="1.4" />
      <rect x="14" y="5" width="4" height="14" rx="1.4" />
    </svg>
  );
}
