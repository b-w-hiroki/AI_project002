import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";
import {
C,
COMPLETE_BONUS,
DISCOVERY_BONUS,
GAME_SEC,
MAX_DISTANCE,
SPOTS,
SoundBox,
TAP_CELLS,
clampDistance,
cueWindowMs,
gapMs,
nextCue,
rankFor,
runSelfTests,
scoreFor,
waveFor,
type Rank,
type Spot,
} from "./game";

/* ================= types & state ================= */

type Screen = "title" | "play" | "result";
type Phase = "wait" | "cue" | "feedback" | "caught" | "dawn";
type Mood = "scared" | "happy" | "panic" | "sleepy" | "hide";

interface LastResult {
  tapped: number | null;
  correctSpot: number;
  ok: boolean;
  points: number;
  recovered: boolean;
  discovered: boolean;
  completed: boolean;
}

interface GameState {
  phase: Phase;
  spot: number;
  decoy: number | null;
  cueStart: number;
  deadline: number;
  windowMs: number;
  nextAt: number;
  feedbackUntil: number;
  startAt: number;
  endAt: number;
  caughtAt: number;
  score: number;
  combo: number;
  maxCombo: number;
  correct: number;
  total: number;
  distance: number;
  history: number[];
  found: boolean[];
  wave: 1 | 2 | 3;
  waveNoticeUntil: number;
  last: LastResult | null;
  lastSec: number;
  saved: boolean;
}

interface ResultData {
  score: number;
  rank: Rank;
  correct: number;
  total: number;
  survivedSec: number;
  maxCombo: number;
  caught: boolean;
  isBest: boolean;
  found: boolean[];
}

function freshGame(now: number): GameState {
  return {
    phase: "wait",
    spot: 0,
    decoy: null,
    cueStart: now,
    deadline: now,
    windowMs: 2000,
    nextAt: now + 1000,
    feedbackUntil: now,
    startAt: now,
    endAt: now + GAME_SEC * 1000,
    caughtAt: 0,
    score: 0,
    combo: 0,
    maxCombo: 0,
    correct: 0,
    total: 0,
    distance: MAX_DISTANCE,
    history: [],
    found: SPOTS.map(() => false),
    wave: 1,
    waveNoticeUntil: 0,
    last: null,
    lastSec: GAME_SEC,
    saved: false,
  };
}

function spotAt(i: number): Spot {
  return SPOTS[i] ?? (SPOTS[0] as Spot);
}

const BEST_KEY = "yorunoheya-best";
const SETTINGS_KEY = "yorunoheya-settings";

function loadLocalBest(): { score: number; rank: Rank } | null {
  try {
    const raw = localStorage.getItem(BEST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { score?: number; rank?: Rank };
    if (typeof parsed.score === "number" && parsed.rank) {
      return { score: parsed.score, rank: parsed.rank };
    }
  } catch {
    /* ignore */
  }
  return null;
}

/* ================= the blue bird ================= */

function Bird({ mood, look, size }: { mood: Mood; look: number; size: number }) {
  const pupilDx = look * 5;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      role="img"
      aria-label="案内役の青い鳥"
      className={mood === "scared" || mood === "panic" ? "anim-tremble" : undefined}
    >
      {/* tail */}
      <path d="M22 84 L4 100 L26 102 Z" fill={C.bird} stroke={C.night} strokeWidth="4" strokeLinejoin="round" />
      {/* body */}
      <ellipse cx="62" cy="68" rx="42" ry="40" fill={C.bird} stroke={C.night} strokeWidth="4" />
      {/* belly */}
      <ellipse cx="66" cy="84" rx="24" ry="20" fill={C.moon} />
      {/* head tuft */}
      <path d="M52 32 Q46 14 34 12 M62 30 Q62 12 52 6 M72 32 Q78 16 90 14" fill="none" stroke={C.bird} strokeWidth="7" strokeLinecap="round" />
      {/* wings */}
      {mood === "panic" ? (
        <>
          <ellipse cx="16" cy="44" rx="10" ry="22" fill={C.bird} stroke={C.night} strokeWidth="4" transform="rotate(-38 16 44)" />
          <ellipse cx="108" cy="44" rx="10" ry="22" fill={C.bird} stroke={C.night} strokeWidth="4" transform="rotate(38 108 44)" />
        </>
      ) : mood === "hide" ? (
        <>
          <ellipse cx="44" cy="56" rx="15" ry="20" fill={C.bird} stroke={C.night} strokeWidth="4" transform="rotate(24 44 56)" />
          <ellipse cx="80" cy="56" rx="15" ry="20" fill={C.bird} stroke={C.night} strokeWidth="4" transform="rotate(-24 80 56)" />
        </>
      ) : (
        <ellipse cx="30" cy="74" rx="11" ry="24" fill={C.bird} stroke={C.night} strokeWidth="4" transform="rotate(18 30 74)" />
      )}
      {/* eyes */}
      {mood === "happy" ? (
        <>
          <path d="M38 58 Q46 48 54 58" fill="none" stroke={C.night} strokeWidth="5" strokeLinecap="round" />
          <path d="M70 58 Q78 48 86 58" fill="none" stroke={C.night} strokeWidth="5" strokeLinecap="round" />
        </>
      ) : mood === "sleepy" ? (
        <>
          <path d="M38 56 Q46 62 54 56" fill="none" stroke={C.night} strokeWidth="5" strokeLinecap="round" />
          <path d="M70 56 Q78 62 86 56" fill="none" stroke={C.night} strokeWidth="5" strokeLinecap="round" />
        </>
      ) : mood === "hide" ? null : (
        <>
          <circle cx="46" cy="56" r={mood === "panic" ? 11 : 9} fill={C.moon} stroke={C.night} strokeWidth="3.5" />
          <circle cx="78" cy="56" r={mood === "panic" ? 11 : 9} fill={C.moon} stroke={C.night} strokeWidth="3.5" />
          <circle cx={46 + pupilDx} cy="58" r={mood === "panic" ? 3 : 4} fill={C.night} />
          <circle cx={78 + pupilDx} cy="58" r={mood === "panic" ? 3 : 4} fill={C.night} />
          {/* worried brows */}
          <path d="M36 48 L54 41 M88 48 L70 41" stroke={C.night} strokeWidth="4.5" strokeLinecap="round" />
        </>
      )}
      {/* beak */}
      {mood === "happy" ? (
        <path d="M54 70 Q62 80 70 70 Q62 74 54 70 Z" fill={C.orange} stroke={C.night} strokeWidth="3.5" strokeLinejoin="round" />
      ) : mood === "panic" || mood === "scared" ? (
        <ellipse cx="62" cy="74" rx="6" ry={mood === "panic" ? 8 : 5} fill={C.orange} stroke={C.night} strokeWidth="3.5" />
      ) : (
        <path d="M54 68 L70 68 L62 78 Z" fill={C.orange} stroke={C.night} strokeWidth="3.5" strokeLinejoin="round" />
      )}
      {/* sweat */}
      {(mood === "scared" || mood === "panic") && (
        <path
          className="anim-sweat"
          d="M100 30 Q108 44 100 50 Q92 44 100 30 Z"
          fill={C.bird}
          stroke={C.moon}
          strokeWidth="3"
        />
      )}
      {/* feet */}
      <path d="M48 108 L48 114 M42 114 L54 114 M76 108 L76 114 M70 114 L82 114" stroke={C.orange} strokeWidth="4.5" strokeLinecap="round" />
    </svg>
  );
}

/* ================= shadow figure ================= */

function ShadowFigure({ height, opacity = 1 }: { height: number; opacity?: number }) {
  const w = height * 0.52;
  return (
    <svg width={w} height={height} viewBox="0 0 52 100" style={{ opacity }} aria-hidden="true">
      <path
        d="M26 4 a15 15 0 1 1 -0.01 0 M8 100 Q6 52 26 44 Q46 52 44 100 Z"
        fill={C.night}
        stroke={C.wall}
        strokeWidth="3"
      />
      <g className="anim-blink">
        <circle cx="19" cy="20" r="3.2" fill={C.moon} />
        <circle cx="33" cy="20" r="3.2" fill={C.moon} />
      </g>
    </svg>
  );
}

/* ================= furniture (layer 2) ================= */

function Furniture({ id, active, dawn, minuteDeg }: { id: string; active: boolean; dawn: boolean; minuteDeg: number }) {
  const ink = C.night;
  const frame = dawn ? ink : C.moon;
  const fill = dawn ? ink : C.wall;
  const sw = 4;
  switch (id) {
    case "window":
      return (
        <g>
          <rect x="10" y="14" width="92" height="150" rx="8" fill={dawn ? C.orange : ink} stroke={frame} strokeWidth={sw} />
          <line x1="56" y1="14" x2="56" y2="164" stroke={frame} strokeWidth={sw} />
          <line x1="10" y1="89" x2="102" y2="89" stroke={frame} strokeWidth={sw} />
          {dawn ? (
            <circle cx="56" cy="120" r="24" fill={C.moon} stroke={ink} strokeWidth={sw} />
          ) : (
            <>
              <path d="M78 34 a17 17 0 1 0 10 30 a13 13 0 1 1 -10 -30 Z" fill={C.moon} />
              <circle cx="30" cy="44" r="3.5" fill={C.moon} />
              <circle cx="38" cy="120" r="3" fill={C.moon} />
              <circle cx="84" cy="132" r="3.5" fill={C.moon} />
            </>
          )}
          <path d="M10 14 h20 v150 h-8 q-12 -40 0 -75 q-12 -35 -12 -75 Z" fill={C.bird} stroke={ink} strokeWidth={sw} strokeLinejoin="round" />
          <path d="M102 14 h-20 v150 h8 q12 -40 0 -75 q12 -35 12 -75 Z" fill={C.bird} stroke={ink} strokeWidth={sw} strokeLinejoin="round" />
          <rect x="4" y="164" width="104" height="10" rx="5" fill={fill} stroke={ink} strokeWidth={sw} />
        </g>
      );
    case "clock":
      return (
        <g>
          <circle cx="56" cy="62" r="46" fill={C.moon} stroke={ink} strokeWidth={sw + 1} />
          <circle cx="56" cy="24" r="4" fill={ink} />
          <circle cx="56" cy="100" r="4" fill={ink} />
          <circle cx="18" cy="62" r="4" fill={ink} />
          <circle cx="94" cy="62" r="4" fill={ink} />
          <line x1="56" y1="62" x2="56" y2="36" stroke={ink} strokeWidth="6" strokeLinecap="round" transform={`rotate(${minuteDeg} 56 62)`} />
          <line x1="56" y1="62" x2="74" y2="74" stroke={C.red} strokeWidth="6" strokeLinecap="round" />
          <circle cx="56" cy="62" r="6" fill={ink} />
          <g className="anim-sway">
            <line x1="56" y1="108" x2="56" y2="156" stroke={frame} strokeWidth={sw} />
            <circle cx="56" cy="166" r="13" fill={C.orange} stroke={ink} strokeWidth={sw} />
          </g>
        </g>
      );
    case "door":
      return (
        <g>
          <rect x="16" y="8" width="80" height="178" rx="8" fill={fill} stroke={frame} strokeWidth={sw} />
          <rect x="30" y="26" width="52" height="62" rx="6" fill="none" stroke={ink} strokeWidth={sw} />
          <rect x="30" y="104" width="52" height="62" rx="6" fill="none" stroke={ink} strokeWidth={sw} />
          <circle cx="86" cy="100" r="7" fill={C.orange} stroke={ink} strokeWidth={sw} />
          {active && <rect x="20" y="180" width="72" height="6" rx="3" fill={C.orange} />}
        </g>
      );
    case "shelf": {
      const bookColors = [C.bird, C.orange, C.red, C.moon];
      return (
        <g>
          <rect x="8" y="10" width="96" height="176" rx="8" fill={fill} stroke={ink} strokeWidth={sw} />
          {[66, 122].map((y) => (
            <line key={y} x1="8" y1={y} x2="104" y2={y} stroke={ink} strokeWidth={sw} />
          ))}
          {[0, 1, 2].map((row) =>
            [0, 1, 2, 3, 4].map((i) => {
              const h = 34 + ((row * 5 + i * 7) % 14);
              const baseY = row === 0 ? 66 : row === 1 ? 122 : 186;
              return (
                <rect
                  key={`${row}-${i}`}
                  x={16 + i * 17}
                  y={baseY - h}
                  width="13"
                  height={h}
                  rx="3"
                  fill={bookColors[(row + i) % 4]}
                  stroke={ink}
                  strokeWidth="3"
                />
              );
            }),
          )}
        </g>
      );
    }
    case "bed":
      return (
        <g>
          <rect x="6" y="58" width="18" height="118" rx="8" fill={fill} stroke={ink} strokeWidth={sw} />
          <rect x="88" y="92" width="18" height="84" rx="8" fill={fill} stroke={ink} strokeWidth={sw} />
          <rect x="18" y="100" width="76" height="40" rx="10" fill={C.moon} stroke={ink} strokeWidth={sw} />
          <rect x="22" y="86" width="46" height="28" rx="14" fill={C.moon} stroke={ink} strokeWidth={sw} />
          <path d="M18 130 h76 v32 q0 14 -14 14 h-48 q-14 0 -14 -14 Z" fill={C.bird} stroke={ink} strokeWidth={sw} strokeLinejoin="round" />
          <circle cx="44" cy="146" r="5" fill={C.moon} />
          <circle cx="72" cy="158" r="5" fill={C.moon} />
          <circle cx="60" cy="138" r="4" fill={C.orange} />
        </g>
      );
    case "tansu":
      return (
        <g>
          <rect x="10" y="16" width="92" height="170" rx="8" fill={fill} stroke={ink} strokeWidth={sw} />
          {[16, 72, 128].map((y) => (
            <g key={y}>
              <rect x="20" y={y + 8} width="72" height="44" rx="6" fill="none" stroke={ink} strokeWidth={sw} />
              <rect x="44" y={y + 24} width="24" height="9" rx="4.5" fill={C.orange} stroke={ink} strokeWidth="3" />
            </g>
          ))}
        </g>
      );
    default:
      return null;
  }
}

/* ============ discovery marks: found secrets stay on the board ============ */

function DiscoveryMark({ id }: { id: string }) {
  // One small permanent stamp per spot, drawn in the shared palette.
  const ink = C.night;
  const glyph = (() => {
    switch (id) {
      case "window": // star
        return <path d="M0 -9 L2.6 -2.8 L9 -2.8 L4 1.4 L5.8 8 L0 4.2 L-5.8 8 L-4 1.4 L-9 -2.8 L-2.6 -2.8 Z" fill={C.orange} stroke={ink} strokeWidth="2" strokeLinejoin="round" />;
      case "clock": // spiral of stopped time
        return <path d="M0 0 a3 3 0 1 1 3 3 a6 6 0 1 1 -6 -6 a9 9 0 1 1 9 9" fill="none" stroke={ink} strokeWidth="2.6" strokeLinecap="round" />;
      case "door": // keyhole
        return (<><circle cx="0" cy="-3" r="4.4" fill={ink} /><path d="M-2.6 0 L2.6 0 L4 9 L-4 9 Z" fill={ink} /></>);
      case "shelf": // open book
        return <path d="M0 -6 Q-6 -9 -10 -7 V7 Q-6 5 0 8 Q6 5 10 7 V-7 Q6 -9 0 -6 Z M0 -6 V8" fill={C.bird} stroke={ink} strokeWidth="2.2" strokeLinejoin="round" />;
      case "bed": // moon
        return <path d="M6 -8 A9.5 9.5 0 1 0 6 8 A7.5 7.5 0 1 1 6 -8 Z" fill={C.orange} stroke={ink} strokeWidth="2" strokeLinejoin="round" />;
      default: // tansu: footprint
        return (<><ellipse cx="0" cy="3" rx="5" ry="7" fill={ink} /><circle cx="-6" cy="-6" r="2.2" fill={ink} /><circle cx="-2" cy="-8.5" r="2.4" fill={ink} /><circle cx="2.5" cy="-8.5" r="2.4" fill={ink} /><circle cx="6.5" cy="-6" r="2.2" fill={ink} /></>);
    }
  })();
  return (
    <g className="anim-pop">
      <circle cx="0" cy="0" r="17" fill={C.moon} stroke={ink} strokeWidth="3.5" />
      {glyph}
    </g>
  );
}

/* ================= room stage (layers 1-3) ================= */

interface RoomProps {
  screen: Screen;
  phase: Phase;
  cueSpot: number;
  decoy: number | null;
  last: LastResult | null;
  elapsedSec: number;
  gentle: boolean;
  dawn: boolean;
  found: boolean[];
  wave: 1 | 2 | 3;
  interactive: boolean;
  demo?: boolean;
  onTapSpot: (i: number) => void;
}

function Room({ screen, phase, cueSpot, decoy, last, elapsedSec, gentle, dawn, found, wave, interactive, demo, onTapSpot }: RoomProps) {
  const showCue = (screen === "play" && phase === "cue") || demo === true;
  const showFeedback = screen === "play" && (phase === "feedback" || phase === "caught");
  // Wave 3: the shadow thins out — ears over eyes before dawn.
  const shadowOpacity = gentle || demo ? 1 : wave === 3 ? 0.5 : wave === 2 ? 0.82 : 1;
  const minuteDeg = (elapsedSec / GAME_SEC) * 360;

  return (
    <div className="relative h-full w-full">
      <svg viewBox="0 0 390 460" className="block h-full w-full" role="img" aria-label="暗い部屋">
        {/* layer 1: wall & floor */}
        <rect x="0" y="0" width="390" height="460" fill={dawn ? C.moon : C.wall} />
        <rect x="0" y="404" width="390" height="56" fill={dawn ? C.orange : C.night} />
        <ellipse cx="195" cy="432" rx="130" ry="18" fill={dawn ? C.moon : C.wall} />
        {!dawn && (
          <>
            <circle cx="132" cy="238" r="3" fill={C.moon} opacity="0.7" />
            <circle cx="258" cy="238" r="3" fill={C.moon} opacity="0.7" />
            <circle cx="195" cy="18" r="3" fill={C.moon} opacity="0.7" />
          </>
        )}

        {/* layer 2: furniture */}
        {SPOTS.map((spot, i) => {
          const rattling = showCue && (i === cueSpot || i === decoy);
          return (
            <g key={spot.id} transform={`translate(${spot.x} ${spot.y})`}>
              <g className={rattling ? "anim-rattle" : undefined}>
                <Furniture id={spot.id} active={showCue && i === cueSpot} dawn={dawn} minuteDeg={minuteDeg} />
              </g>
            </g>
          );
        })}

        {!dawn && wave === 3 && screen === "play" && (
          <rect x="0" y="372" width="390" height="32" fill={C.orange} opacity="0.16" />
        )}

        {/* discovery marks stay for the rest of the night */}
        {SPOTS.map((spot, i) =>
          found[i] ? (
            <g key={`found-${spot.id}`} transform={`translate(${spot.x + 20} ${spot.y + 22})`}>
              <DiscoveryMark id={spot.id} />
            </g>
          ) : null,
        )}

        {/* layer 3: shadow, sound marks, feedback */}
        {showCue &&
          (() => {
            const s = spotAt(cueSpot);
            const cx = s.x + s.w / 2;
            return (
              <g key={`cue-${cueSpot}-${elapsedSec.toFixed(0)}`}>
                <g transform={`translate(${cx - 30} ${s.y + s.h - 116})`}>
                  <g className="anim-peek">
                    <ShadowFigure height={116} opacity={shadowOpacity} />
                  </g>
                </g>
                {/* sound arcs */}
                <g fill="none" stroke={C.orange} strokeWidth="5" strokeLinecap="round">
                  <path d={`M ${s.x + s.w - 26} ${s.y + 16} q 14 14 0 28`} />
                  <path d={`M ${s.x + s.w - 12} ${s.y + 6} q 22 24 0 48`} />
                </g>
                <circle cx={s.x + s.w - 34} cy={s.y + 30} r="6" fill={C.orange} />
              </g>
            );
          })()}

        {showFeedback && last && (
          <g>
            {(() => {
              const s = spotAt(last.correctSpot);
              const cx = s.x + s.w / 2;
              const cy = s.y + s.h / 2;
              return last.ok ? (
                <g>
                  <circle cx={cx} cy={cy} r="46" fill="none" stroke={C.moon} strokeWidth="7" className="anim-ring" />
                  <circle cx={cx} cy={cy} r="30" fill={C.moon} opacity="0.35" />
                  <path d={`M ${cx - 18} ${cy} l 12 13 l 24 -28`} fill="none" stroke={C.moon} strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />
                </g>
              ) : (
                <g>
                  <g transform={`translate(${cx - 30} ${s.y + s.h - 116})`}>
                    <ShadowFigure height={116} />
                  </g>
                  <circle cx={cx} cy={cy} r="46" fill="none" stroke={C.orange} strokeWidth="6" strokeDasharray="12 10" />
                </g>
              );
            })()}
            {!last.ok && last.tapped !== null && last.tapped !== last.correctSpot &&
              (() => {
                const s = spotAt(last.tapped);
                const cx = s.x + s.w / 2;
                const cy = s.y + s.h / 2;
                return (
                  <g stroke={C.red} strokeWidth="11" strokeLinecap="round">
                    <line x1={cx - 20} y1={cy - 20} x2={cx + 20} y2={cy + 20} />
                    <line x1={cx + 20} y1={cy - 20} x2={cx - 20} y2={cy + 20} />
                  </g>
                );
              })()}
          </g>
        )}
      </svg>

      {/* tap targets tile the whole room: no dead gaps between furniture */}
      {SPOTS.map((spot, i) => {
        const cell = TAP_CELLS[i] ?? spot;
        return (
          <button
            key={spot.id}
            type="button"
            aria-label={`${spot.name}をタップ`}
            disabled={!interactive}
            // Pointer taps are judged on pointerdown at the stage level
            // (see tapSpotFromPointer; the event bubbles up from here).
            // These buttons additionally carry keyboard / assistive-tech
            // activation, which arrives as a click with detail 0; pointer
            // clicks (detail >= 1) were already judged on pointerdown.
            onClick={(e) => {
              if (e.detail === 0) onTapSpot(i);
            }}
            className="absolute focus-visible:outline-4 focus-visible:outline-offset-[-4px] focus-visible:outline-[#e8a33d]"
            style={{
              left: `${(cell.x / 390) * 100}%`,
              top: `${(cell.y / 460) * 100}%`,
              width: `${(cell.w / 390) * 100}%`,
              height: `${(cell.h / 460) * 100}%`,
              minHeight: 0,
              background: "transparent",
              touchAction: "none",
              WebkitTapHighlightColor: "transparent",
            }}
          />
        );
      })}

      {/* floating points */}
      {showFeedback && last?.ok &&
        (() => {
          const s = spotAt(last.correctSpot);
          return (
            <div
              className="anim-floatup pointer-events-none absolute -translate-x-1/2 text-base font-bold"
              style={{
                left: `${((s.x + s.w / 2) / 390) * 100}%`,
                top: `${((s.y + 30) / 460) * 100}%`,
                color: C.moon,
                textShadow: `3px 3px 0 ${C.night}`,
              }}
              aria-hidden="true"
            >
              {last.completed ? `ぜんぶ はっけん！ +${last.points}` : last.discovered ? `はっけん +${last.points}` : `+${last.points}`}
            </div>
          );
        })()}
    </div>
  );
}

/* ================= app ================= */

export function App() {
  const queryClient = useQueryClient();
  const [screen, setScreen] = useState<Screen>("title");
  const [paused, setPaused] = useState(false);
  const [gentle, setGentle] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
  const [showTests, setShowTests] = useState(false);
  const [result, setResult] = useState<ResultData | null>(null);
  const [demoSpot, setDemoSpot] = useState(0);
  const [version, setVersion] = useState(0);
  const [earlyTap, setEarlyTap] = useState<{ spot: number; key: number } | null>(null);
  // Brief input lock after every screen/pause transition, so the second
  // half of a double-tap cannot fall through onto whatever replaced the
  // button that was just tapped (e.g. resume -> room spot).
  const [inputLocked, setInputLocked] = useState(false);
  const lockUntilRef = useRef(0);
  const lockTimerRef = useRef(0);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const lockInput = (ms = 300) => {
    lockUntilRef.current = Date.now() + ms;
    setInputLocked(true);
    window.clearTimeout(lockTimerRef.current);
    lockTimerRef.current = window.setTimeout(() => setInputLocked(false), ms);
  };

  const gameRef = useRef<GameState>(freshGame(Date.now()));
  const soundRef = useRef<SoundBox | null>(null);
  if (!soundRef.current) soundRef.current = new SoundBox();
  const gentleRef = useRef(gentle);
  gentleRef.current = gentle;
  const pauseStartRef = useRef(0);

  const tests = useMemo(() => runSelfTests(), []);
  const testsPassed = tests.filter((t) => t.ok).length;

  const bestQuery = useQuery({
    queryKey: ["best"],
    queryFn: () => api.getBest({}),
  });
  const [localBest, setLocalBest] = useState(loadLocalBest);

  const saveMutation = useMutation({
    mutationFn: (r: ResultData) =>
      api.saveScore({
        score: r.score,
        rank: r.rank,
        correct: r.correct,
        total: r.total,
        survivedSec: r.survivedSec,
        gentle: gentleRef.current,
      }),
    onSuccess: (data) => {
      setResult((prev) => (prev ? { ...prev, isBest: data.isBest || prev.isBest } : prev));
      void queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: () => {},
  });
  const saveRef = useRef(saveMutation.mutate);
  saveRef.current = saveMutation.mutate;

  // restore settings
  useEffect(() => {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const s = JSON.parse(raw) as { gentle?: boolean; soundOn?: boolean };
        if (typeof s.gentle === "boolean") setGentle(s.gentle);
        if (typeof s.soundOn === "boolean") setSoundOn(s.soundOn);
      }
    } catch {
      /* ignore */
    }
    const failed = tests.filter((t) => !t.ok);
    if (failed.length > 0) console.warn("自己テスト失敗:", failed);
    else console.info(`自己テスト全${tests.length}件パス`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const box = soundRef.current;
    if (box) {
      box.enabled = soundOn;
      box.gentle = gentle;
    }
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ gentle, soundOn }));
    } catch {
      /* ignore */
    }
  }, [gentle, soundOn]);

  /* ---------- game flow ---------- */

  const finish = () => {
    const g = gameRef.current;
    if (g.saved) return;
    g.saved = true;
    const caught = g.phase === "caught";
    const survivedSec = caught
      ? Math.max(0, Math.min(GAME_SEC, Math.floor((g.caughtAt - g.startAt) / 1000)))
      : GAME_SEC;
    const rank = rankFor(g.score, !caught);
    const prevLocal = loadLocalBest();
    const isLocalBest = !prevLocal || g.score > prevLocal.score;
    if (isLocalBest) {
      try {
        localStorage.setItem(BEST_KEY, JSON.stringify({ score: g.score, rank }));
      } catch {
        /* ignore */
      }
      setLocalBest({ score: g.score, rank });
    }
    const data: ResultData = {
      score: g.score,
      rank,
      correct: g.correct,
      total: g.total,
      survivedSec,
      maxCombo: g.maxCombo,
      caught,
      isBest: isLocalBest,
      found: [...g.found],
    };
    setResult(data);
    setScreen("result");
    lockInput();
    saveRef.current(data);
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;

  const startCue = (now: number) => {
    const g = gameRef.current;
    const elapsed = (now - g.startAt) / 1000;
    const { spot, decoy } = nextCue(g.history, elapsed, gentleRef.current, Math.random, g.found);
    g.spot = spot;
    g.decoy = decoy;
    g.history.push(spot);
    g.windowMs = cueWindowMs(elapsed, gentleRef.current);
    g.cueStart = now;
    g.deadline = now + g.windowMs;
    g.phase = "cue";
    g.last = null;
    soundRef.current?.cue(spotAt(spot));
    if (g.distance <= 1) {
      window.setTimeout(() => soundRef.current?.heartbeat(), 420);
    }
  };

  const resolve = (ok: boolean, tapped: number | null, now: number) => {
    const g = gameRef.current;
    g.total += 1;
    let points = 0;
    let recovered = false;
    let discovered = false;
    let completed = false;
    if (ok) {
      points = scoreFor(g.deadline - now, g.windowMs, g.combo);
      if (!g.found[g.spot]) {
        discovered = true;
        g.found[g.spot] = true;
        points += DISCOVERY_BONUS;
        if (g.found.every(Boolean)) {
          completed = true;
          points += COMPLETE_BONUS;
          if (g.distance < MAX_DISTANCE) {
            g.distance = clampDistance(g.distance + 1);
            recovered = true;
          }
        }
      }
      g.score += points;
      g.combo += 1;
      g.maxCombo = Math.max(g.maxCombo, g.combo);
      g.correct += 1;
      if (g.combo % 4 === 0 && g.distance < MAX_DISTANCE) {
        g.distance = clampDistance(g.distance + 1);
        recovered = true;
      }
      soundRef.current?.correct(g.combo);
      if (discovered) window.setTimeout(() => soundRef.current?.discover(completed), 140);
      try { navigator.vibrate?.(discovered ? [18, 40, 18] : 14); } catch { /* no haptics */ }
    } else {
      g.combo = 0;
      g.distance = clampDistance(g.distance - 1);
      soundRef.current?.wrong();
      try { navigator.vibrate?.(gentleRef.current ? 20 : [45, 35, 45]); } catch { /* no haptics */ }
    }
    g.last = { tapped, correctSpot: g.spot, ok, points, recovered, discovered, completed };
    g.phase = "feedback";
    g.feedbackUntil = now + (ok ? 540 : 780);
  };

  // main loop: sleep until the next event (cue, deadline, feedback end,
  // dawn, or the next whole second for the countdown) instead of polling.
  useEffect(() => {
    if (screen !== "play" || paused) return;
    const g = gameRef.current;
    const now = Date.now();
    const transitionAt =
      g.phase === "wait"
        ? g.nextAt
        : g.phase === "cue"
          ? g.deadline
          : g.feedbackUntil;
    const nextSecondAt = now + (Math.max(0, g.endAt - now) % 1000 || 1000);
    const wakeAt = Math.min(transitionAt, g.endAt, nextSecondAt);
    const id = window.setTimeout(
      () => {
        const at = Date.now();
        for (let i = 0; i < 12; i++) {
          if (g.phase === "caught" || g.phase === "dawn") {
            if (at >= g.feedbackUntil) finishRef.current();
            break;
          }
          if (at >= g.endAt) {
            g.phase = "dawn";
            g.feedbackUntil = at + 1600;
            soundRef.current?.dawn();
            break;
          }
          const w = waveFor((at - g.startAt) / 1000);
          if (w > g.wave) {
            g.wave = w;
            g.waveNoticeUntil = at + 2200;
            soundRef.current?.wave(w);
          }
          const secLeft = Math.ceil((g.endAt - at) / 1000);
          if (secLeft !== g.lastSec) {
            g.lastSec = secLeft;
            if (secLeft <= 10) soundRef.current?.tickSecond();
          }
          if (g.phase === "wait" && at >= g.nextAt) {
            startCue(at);
          } else if (g.phase === "cue" && at > g.deadline) {
            resolve(false, null, at);
          } else if (g.phase === "feedback" && at >= g.feedbackUntil) {
            if (g.distance <= 0) {
              g.phase = "caught";
              g.caughtAt = at;
              g.feedbackUntil = at + (gentleRef.current ? 1400 : 1800);
              soundRef.current?.caught();
            } else {
              g.phase = "wait";
              g.last = null;
              g.nextAt = at + gapMs((at - g.startAt) / 1000, gentleRef.current);
            }
          } else {
            break;
          }
        }
        setVersion((v) => v + 1);
      },
      Math.max(30, wakeAt - now),
    );
    return () => window.clearTimeout(id);
    // version bumps after every transition/tap, which reschedules the wake-up
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, paused, version]);

  const startGame = () => {
    soundRef.current?.unlock();
    soundRef.current?.uiTap();
    gameRef.current = freshGame(Date.now());
    setResult(null);
    setEarlyTap(null);
    setPaused(false);
    saveMutation.reset();
    setScreen("play");
    lockInput();
    setVersion((v) => v + 1);
  };

  const tapSpot = (i: number, fromPointer = false) => {
    const g = gameRef.current;
    if (screen !== "play" || paused) return;
    // The transition lock only guards pointer double-tap bleed-through;
    // keyboard / assistive activation is deliberate and always counts.
    if (fromPointer && Date.now() < lockUntilRef.current) return;
    if (g.phase !== "cue") {
      // Acknowledge taps between cues instead of silently ignoring them,
      // so the room never feels unresponsive. No penalty.
      if (g.phase === "wait" || g.phase === "feedback") {
        setEarlyTap({ spot: i, key: Date.now() });
        soundRef.current?.uiTap();
      }
      return;
    }
    setEarlyTap(null);
    resolve(i === g.spot, i, Date.now());
    setVersion((v) => v + 1);
  };

  // Judge on pointerdown, at the position where the finger landed:
  // fast taps, slide-off releases and scroll gestures cannot lose the
  // tap, a held finger judges exactly once, and a second finger lands
  // in the feedback phase (no penalty). Coordinates clamp to the stage
  // edge, so taps just outside the room still count for the nearest spot.
  const tapSpotFromPointer = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    const col = Math.max(0, Math.min(2, Math.floor(((e.clientX - rect.left) / rect.width) * 3)));
    const row = Math.max(0, Math.min(1, Math.floor(((e.clientY - rect.top) / rect.height) * 2)));
    tapSpot(row * 3 + col, true);
  };

  const pauseGame = () => {
    if (screen !== "play" || paused) return;
    pauseStartRef.current = Date.now();
    setPaused(true);
    lockInput();
  };

  const resumeGame = () => {
    if (!paused) return;
    // +300ms grace offsets the input lock, so resuming never eats into
    // the time left to answer a cue that was already showing.
    const shift = Date.now() - pauseStartRef.current + 300;
    const g = gameRef.current;
    g.startAt += shift;
    g.endAt += shift;
    g.nextAt += shift;
    // cueStart is the cue bar's animation key: leaving it unshifted
    // keeps the bar's remaining length truthful after a pause.
    g.deadline += shift;
    g.feedbackUntil += shift;
    if (g.caughtAt > 0) g.caughtAt += shift;
    setPaused(false);
    lockInput();
    setVersion((v) => v + 1);
  };

  const quitToTitle = () => {
    setPaused(false);
    setEarlyTap(null);
    setScreen("title");
    lockInput();
  };

  useEffect(() => {
    if (!earlyTap) return;
    const id = window.setTimeout(() => setEarlyTap(null), 800);
    return () => window.clearTimeout(id);
  }, [earlyTap]);

  // Auto-pause when the app is backgrounded / screen locks, so the night
  // does not run out (or a cue expire) while the player cannot see it.
  useEffect(() => {
    const autoPause = () => {
      if (screen === "play" && !paused) pauseGame();
    };
    const onVisibility = () => {
      if (document.hidden) autoPause();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", autoPause);
    window.addEventListener("blur", autoPause);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", autoPause);
      window.removeEventListener("blur", autoPause);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, paused]);

  // title demo: the shadow peeks from a different spot every 1.6s
  useEffect(() => {
    if (screen !== "title") return;
    const order = [0, 2, 4, 1, 5, 3];
    let i = 0;
    const id = window.setInterval(() => {
      i = (i + 1) % order.length;
      setDemoSpot(order[i] ?? 0);
    }, 1600);
    return () => window.clearInterval(id);
  }, [screen]);

  // keyboard: 1-6 tap, Esc pause, Enter start
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (showTests) {
        if (e.key === "Escape") setShowTests(false);
        return;
      }
      if (screen === "play") {
        const n = Number(e.key);
        if (n >= 1 && n <= 6) tapSpot(n - 1);
        if (e.key === "Escape") {
          if (paused) resumeGame();
          else pauseGame();
        }
      } else if (
        e.key === "Enter" &&
        !(e.target instanceof HTMLButtonElement)
      ) {
        // A focused button handles Enter itself; don't also start the game.
        startGame();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, paused, showTests]);

  /* ---------- derived display ---------- */

  const g = gameRef.current;
  const nowForDisplay = paused ? pauseStartRef.current : Date.now();
  const remainingMs = Math.max(0, g.endAt - nowForDisplay);
  const remainingSec = Math.ceil(remainingMs / 1000);
  const elapsedSec = screen === "play" ? GAME_SEC - remainingMs / 1000 : 0;

  const serverBest = bestQuery.data?.best ?? null;
  const best =
    serverBest && (!localBest || serverBest.score >= localBest.score)
      ? { score: serverBest.score, rank: serverBest.rank, plays: serverBest.plays }
      : localBest
        ? { score: localBest.score, rank: localBest.rank, plays: serverBest?.plays ?? null }
        : null;

  const mood: Mood =
    screen === "title"
      ? "scared"
      : screen === "result"
        ? result?.caught
          ? gentle
            ? "hide"
            : "panic"
          : "happy"
        : g.phase === "caught"
          ? gentle
            ? "hide"
            : "panic"
          : g.phase === "dawn"
            ? "happy"
            : g.phase === "feedback" && g.last
              ? g.last.ok
                ? "happy"
                : "panic"
              : g.distance <= 1
                ? "panic"
                : "scared";

  const look =
    screen === "play" && g.phase === "cue" && gentle
      ? Math.sign(spotAt(g.spot).pan)
      : screen === "play" && g.phase === "feedback" && g.last
        ? Math.sign(spotAt(g.last.correctSpot).pan)
        : 0;

  const speech =
    screen === "title"
      ? "ねえ… へやのどこかで おとがするの"
      : screen === "result"
        ? result?.caught
          ? "つかまっちゃった… また あしたね"
          : "あさだ！ よく がんばったね"
        : paused
          ? "ひとやすみ…"
          : earlyTap && g.phase === "wait"
            ? "まだだよ… おとが したら タップ！"
            : g.phase === "caught"
            ? "みつかった！"
            : g.phase === "dawn"
              ? "あさだ！ あさだよ！"
              : g.phase === "cue"
                ? "どこ！？ おとの ほうこう！"
                : g.phase === "feedback" && g.last
                  ? g.last.ok
                    ? g.last.completed
                      ? "ぜんぶ みつけた！ かげが さがった"
                      : g.last.discovered
                        ? "はっけん！ あとが のこったよ"
                        : g.last.recovered
                          ? "やった！ すこし はなれたよ"
                          : "やった！ あたった！"
                    : g.distance <= 1
                      ? "ちかい…！ もうすぐ そこ…！"
                      : "はずれ… ちかづいてくる"
                  : Date.now() < g.waveNoticeUntil
                    ? g.wave === 2
                      ? "ざわざわ… にせの おとが まじるよ"
                      : "よあけは ちかい。でも かげも ちかい"
                    : g.distance <= 1
                      ? "しーっ… すぐ そこに いる"
                      : "しーっ… よく きいて";

  const dawn = (screen === "play" && g.phase === "dawn") || (screen === "result" && !result?.caught);

  return (
    <div className="mx-auto flex h-dvh w-full max-w-[430px] flex-col overflow-hidden" style={{ background: C.night, color: C.moon }}>
      <SafeAreaTopScrim backgroundColor={C.night} />

      {/* header */}
      <header
        className="flex min-h-[68px] shrink-0 items-center justify-between px-4 pt-safe"
        style={{ pointerEvents: inputLocked ? "none" : "auto" }}
      >
        {screen === "play" ? (
          <>
            <div className="flex items-baseline gap-2">
              <span className="text-xs font-bold opacity-80">のこり</span>
              <span
                className="text-lg font-bold tabular-nums"
                style={{ color: remainingSec <= 10 ? C.red : C.moon }}
              >
                {remainingSec}
              </span>
              <span className="text-xs font-bold opacity-80">びょう</span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-xs font-bold opacity-80">てん</span>
              <span className="text-lg font-bold tabular-nums">{g.score}</span>
            </div>
            <button
              type="button"
              aria-label={paused ? "つづける" : "ひとやすみ"}
              onClick={() => (paused ? resumeGame() : pauseGame())}
              className="flex w-11 items-center justify-center rounded-2xl text-base font-bold"
              style={{ background: C.wall, color: C.moon, border: `3px solid ${C.moon}` }}
            >
              {paused ? "▶" : "❚❚"}
            </button>
          </>
        ) : (
          <>
            <h1 className="text-xl font-bold tracking-wide" style={{ textShadow: `4px 4px 0 ${C.red}` }}>
              {screen === "result" ? (result?.caught ? "つかまった…" : "あさが きた！") : "よるのへや"}
            </h1>
            <div
              className="rounded-2xl px-3 py-1 text-xs font-bold"
              style={{ background: C.wall, border: `3px solid ${C.night}` }}
            >
              60びょう
            </div>
          </>
        )}
      </header>

      {/* distance + combo strip (play) / subtitle (title) */}
      <div className="flex h-[40px] shrink-0 items-center justify-between px-4">
        {screen === "play" ? (
          <>
            <div className="flex items-center gap-2" aria-label={`かげまでの きょり ${g.distance}`}>
              <span className="text-xs font-bold opacity-80">きょり</span>
              {[0, 1, 2, 3].map((i) => (
                <span
                  key={i}
                  className="inline-block h-4 w-4 rounded-full"
                  style={{
                    background: i < g.distance ? C.moon : C.red,
                    border: `3px solid ${C.night}`,
                    outline: `2px solid ${i < g.distance ? C.moon : C.red}`,
                  }}
                />
              ))}
            </div>
            <div className="flex items-center gap-1" aria-label={`はっけん ${g.found.filter(Boolean).length} / 6`}>
              <span className="mr-1 text-xs font-bold" style={{ color: C.orange }}>
                {g.wave === 1 ? "Ⅰ" : g.wave === 2 ? "Ⅱ" : "Ⅲ"}
              </span>
              {g.found.map((f, i) => (
                <span
                  key={i}
                  className="inline-block h-3 w-3 rotate-45"
                  style={{
                    background: f ? C.orange : "transparent",
                    border: `2.5px solid ${f ? C.orange : C.moon}`,
                    opacity: f ? 1 : 0.45,
                  }}
                />
              ))}
            </div>
            <div className="min-w-[72px] text-right text-sm font-bold" style={{ color: g.combo >= 3 ? C.orange : C.moon }}>
              {g.combo >= 2 ? `${g.combo}れんぞく！` : " "}
            </div>
          </>
        ) : (
          <p className="text-sm font-bold">おとの ほうを あてろ。はずすと かげが ちかづく</p>
        )}
      </div>

      {/* stage — fixed aspect, sized to the space left (see .stage-fit),
          never scrolls; taps land on main so the margin around the room
          still counts for the nearest spot */}
      <main
        className="flex min-h-0 flex-1 items-center justify-center px-3"
        style={{ containerType: "size", touchAction: "none" }}
        onPointerDown={tapSpotFromPointer}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div
          ref={stageRef}
          className="stage-fit relative overflow-hidden rounded-2xl"
          style={{
            aspectRatio: "390 / 460",
            border: `4px solid ${C.night}`,
            outline: `3px solid ${C.wall}`,
            background: C.wall,
          }}
        >
          <Room
            screen={screen}
            phase={g.phase}
            cueSpot={screen === "title" ? demoSpot : g.spot}
            demo={screen === "title"}
            decoy={g.decoy}
            last={g.last}
            elapsedSec={elapsedSec}
            gentle={gentle}
            dawn={dawn}
            found={screen === "result" && result ? result.found : screen === "play" ? g.found : SPOTS.map(() => false)}
            wave={g.wave}
            interactive={screen === "play" && !paused}
            onTapSpot={tapSpot}
          />

          {/* early-tap ripple: the tap registered, it is just not time yet */}
          {screen === "play" && earlyTap && g.phase !== "cue" &&
            (() => {
              const s = spotAt(earlyTap.spot);
              return (
                <div
                  key={earlyTap.key}
                  className="anim-ring pointer-events-none absolute h-16 w-16 -translate-x-1/2 -translate-y-1/2 rounded-full"
                  style={{
                    left: `${((s.x + s.w / 2) / 390) * 100}%`,
                    top: `${((s.y + s.h / 2) / 460) * 100}%`,
                    border: `5px solid ${C.moon}`,
                  }}
                  aria-hidden="true"
                />
              );
            })()}

          {/* cue time bar */}
          {screen === "play" && g.phase === "cue" && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2" style={{ background: C.night }} aria-hidden="true">
              <div
                key={g.cueStart}
                className="anim-cuebar h-full"
                style={{
                  background: C.orange,
                  animationDuration: `${g.windowMs}ms`,
                  animationPlayState: paused ? "paused" : "running",
                }}
              />
            </div>
          )}

          {/* wrong-answer lunge: modest, from the side */}
          {screen === "play" && g.phase === "feedback" && g.last && !g.last.ok && !gentle && (
            <div className="anim-lunge pointer-events-none absolute right-1 bottom-6" aria-hidden="true">
              <ShadowFigure height={120 + (MAX_DISTANCE - g.distance) * 26} opacity={0.92} />
            </div>
          )}

          {/* caught overlay */}
          {screen === "play" && g.phase === "caught" && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center" style={{ background: "rgba(16,19,31,0.72)" }}>
              <div className="anim-pop">
                <ShadowFigure height={gentle ? 150 : 230} />
              </div>
              <p className="mt-2 text-lg font-bold" style={{ color: C.moon, textShadow: `3px 3px 0 ${C.night}` }}>
                みつかった！
              </p>
            </div>
          )}

          {/* dawn overlay */}
          {screen === "play" && g.phase === "dawn" && (
            <div className="pointer-events-none absolute inset-x-0 top-6 flex justify-center">
              <p className="anim-pop text-xl font-bold" style={{ color: C.night, textShadow: `3px 3px 0 ${C.orange}` }}>
                あさだ！
              </p>
            </div>
          )}

          {/* pause overlay */}
          {paused && screen === "play" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-4" style={{ background: "rgba(16,19,31,0.85)" }}>
              <p className="text-lg font-bold">ひとやすみ</p>
              <button
                type="button"
                onClick={resumeGame}
                className="w-44 rounded-2xl px-4 py-3 text-base font-bold"
                style={{ background: C.orange, color: C.night, border: `3px solid ${C.night}` }}
              >
                つづける
              </button>
              <button
                type="button"
                onClick={quitToTitle}
                className="w-44 rounded-2xl px-4 py-3 text-base font-bold"
                style={{ background: C.wall, color: C.moon, border: `3px solid ${C.moon}` }}
              >
                タイトルへ
              </button>
            </div>
          )}

          {/* result rank overlay */}
          {screen === "result" && result && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div
                className="anim-pop flex h-36 w-36 flex-col items-center justify-center rounded-full"
                style={{ background: C.moon, border: `5px solid ${C.night}`, boxShadow: `6px 6px 0 ${C.night}` }}
              >
                <span className="text-xs font-bold" style={{ color: C.night }}>ランク</span>
                <span className="font-bold leading-none" style={{ color: result.rank === "S" ? C.red : C.night, fontSize: 76 }}>
                  {result.rank}
                </span>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* bottom panel — layer 4: bird guide + controls */}
      <section
        className="flex shrink-0 flex-col justify-center px-4 pt-2 pb-safe"
        style={{ pointerEvents: inputLocked ? "none" : "auto" }}
      >
        <div className="flex items-end gap-2">
          <div className="shrink-0">
            <Bird mood={mood} look={look} size={screen === "play" ? 104 : 72} />
          </div>
          <div
            className="relative mb-3 flex-1 rounded-2xl px-3 py-2"
            style={{ background: C.moon, color: C.night, border: `3px solid ${C.night}` }}
            aria-live="polite"
          >
            <span
              className="absolute top-1/2 -left-[9px] h-4 w-4 -translate-y-1/2 rotate-45"
              style={{ background: C.moon, borderLeft: `3px solid ${C.night}`, borderBottom: `3px solid ${C.night}` }}
              aria-hidden="true"
            />
            <p className="text-sm font-bold">{speech}</p>
          </div>
        </div>

        {screen === "title" && (
          <div className="mt-1 flex flex-col gap-2">
            <button
              type="button"
              onClick={startGame}
              className="w-full rounded-2xl py-3 text-lg font-bold active:translate-y-[3px]"
              style={{ background: C.orange, color: C.night, border: `3px solid ${C.night}`, boxShadow: `0 5px 0 ${C.red}` }}
            >
              はじめる
            </button>

            <div className="grid grid-cols-2 gap-2">
              <fieldset className="rounded-2xl px-2 py-1" style={{ background: C.wall, border: `3px solid ${C.night}` }}>
                <legend className="px-1 text-xs font-bold">こわさ</legend>
                <div className="flex gap-1 pb-1">
                  {[
                    { label: "ひかえめ", value: true },
                    { label: "ふつう", value: false },
                  ].map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      aria-pressed={gentle === opt.value}
                      onClick={() => setGentle(opt.value)}
                      className="min-w-0 flex-1 rounded-2xl px-0 text-sm font-bold whitespace-nowrap"
                      style={
                        gentle === opt.value
                          ? { background: C.orange, color: C.night, border: `3px solid ${C.night}` }
                          : { background: C.night, color: C.moon, border: `3px solid ${C.night}` }
                      }
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </fieldset>
              <fieldset className="rounded-2xl px-2 py-1" style={{ background: C.wall, border: `3px solid ${C.night}` }}>
                <legend className="px-1 text-xs font-bold">おと</legend>
                <div className="flex gap-1 pb-1">
                  {[
                    { label: "あり", value: true },
                    { label: "なし", value: false },
                  ].map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      aria-pressed={soundOn === opt.value}
                      onClick={() => {
                        setSoundOn(opt.value);
                        if (opt.value) {
                          soundRef.current?.unlock();
                          window.setTimeout(() => soundRef.current?.uiTap(), 30);
                        }
                      }}
                      className="min-w-0 flex-1 rounded-2xl px-0 text-sm font-bold whitespace-nowrap"
                      style={
                        soundOn === opt.value
                          ? { background: C.orange, color: C.night, border: `3px solid ${C.night}` }
                          : { background: C.night, color: C.moon, border: `3px solid ${C.night}` }
                      }
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </fieldset>
            </div>

            <div className="flex items-center justify-between">
              <p className="text-xs font-bold opacity-90">
                {best
                  ? `ベスト ${best.score}てん（${best.rank}）${best.plays ? `・${best.plays}かい あそんだ` : ""}`
                  : "まだ きろくは ないよ"}
              </p>
              <button
                type="button"
                onClick={() => setShowTests(true)}
                className="rounded-2xl px-2 text-xs font-bold underline underline-offset-4"
                style={{ color: C.moon }}
              >
                自己テスト {testsPassed}/{tests.length}
              </button>
            </div>
          </div>
        )}

        {screen === "play" && (
          <>
          <div className="mt-2 flex items-center gap-2" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24"><path d="M20 14 A9 9 0 1 1 10 4 A7 7 0 1 0 20 14 Z" fill={C.moon} /></svg>
            <div className="h-3 flex-1 overflow-hidden rounded-full" style={{ background: C.wall, border: `3px solid ${C.night}`, outline: `2px solid ${C.wall}` }}>
              <div className="h-full rounded-full" style={{ width: `${Math.min(100, (elapsedSec / GAME_SEC) * 100)}%`, background: C.orange }} />
            </div>
            <svg width="22" height="22" viewBox="0 0 24 24"><circle cx="12" cy="12" r="6" fill={C.orange} stroke={C.night} strokeWidth="2.5" /><g stroke={C.orange} strokeWidth="3" strokeLinecap="round"><path d="M12 1v4M12 19v4M1 12h4M19 12h4M4 4l3 3M17 17l3 3M20 4l-3 3M7 17l-3 3" /></g></svg>
          </div>
          <p className="mt-1 text-center text-xs font-bold opacity-80">
            {gentle
              ? "とりの めの むきも ヒントだよ。6か所の あとを みつけよう"
              : g.wave === 3
                ? "かげは うすい。おとの ほうこうを たよりに"
                : g.wave === 2
                  ? "にせの おとに だまされないで。かげを みて"
                  : "6か所の あとを みつけると ボーナス"}
          </p>
          </>
        )}

        {screen === "result" && result && (
          <div className="mt-1 flex flex-col gap-2">
            <div
              className="grid grid-cols-4 gap-2 rounded-2xl px-2 py-2 text-center"
              style={{ background: C.wall, border: `3px solid ${C.night}` }}
            >
              {[
                { label: "てんすう", value: `${result.score}` },
                { label: "あてた", value: `${result.correct}/${result.total}` },
                { label: "れんぞく", value: `${result.maxCombo}` },
                { label: "にげた", value: `${result.survivedSec}びょう` },
              ].map((s) => (
                <div key={s.label}>
                  <div className="text-base font-bold tabular-nums">{s.value}</div>
                  <div className="text-xs font-bold opacity-80">{s.label}</div>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-center gap-2" aria-label={`はっけん ${result.found.filter(Boolean).length} / 6`}>
              {SPOTS.map((spot, i) => (
                <span
                  key={spot.id}
                  className="rounded-full px-2 py-0.5 text-xs font-bold"
                  style={
                    result.found[i]
                      ? { background: C.orange, color: C.night, border: `2.5px solid ${C.night}` }
                      : { background: "transparent", color: C.moon, border: `2.5px solid ${C.wall}`, opacity: 0.55 }
                  }
                >
                  {spot.name}
                </span>
              ))}
            </div>
            {result.isBest && (
              <p className="anim-pop text-center text-base font-bold" style={{ color: C.orange }}>
                ベストこうしん！
              </p>
            )}
            {saveMutation.isPending && (
              <p className="text-center text-xs font-bold opacity-80">きろくを ほぞん中…</p>
            )}
            {saveMutation.isError && (
              <div className="flex items-center justify-center gap-2">
                <p className="text-sm font-bold" style={{ color: C.red }}>
                  ほぞんできなかった
                </p>
                <button
                  type="button"
                  onClick={() => saveMutation.mutate(result)}
                  className="rounded-2xl px-3 text-sm font-bold"
                  style={{ background: C.orange, color: C.night, border: `3px solid ${C.night}` }}
                >
                  もう一度ほぞん
                </button>
              </div>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={startGame}
                className="flex-[2] rounded-2xl py-3 text-lg font-bold active:translate-y-[3px]"
                style={{ background: C.orange, color: C.night, border: `3px solid ${C.night}`, boxShadow: `0 5px 0 ${C.red}` }}
              >
                もういちど
              </button>
              <button
                type="button"
                onClick={quitToTitle}
                className="flex-1 rounded-2xl py-3 text-base font-bold"
                style={{ background: C.wall, color: C.moon, border: `3px solid ${C.moon}` }}
              >
                タイトルへ
              </button>
            </div>
            {best && (
              <p className="text-center text-xs font-bold opacity-90">
                ベスト {Math.max(best.score, result.score)}てん
              </p>
            )}
          </div>
        )}
      </section>

      {/* self-test panel */}
      {showTests && (
        <div
          className="fixed inset-0 z-10 flex items-center justify-center p-4"
          style={{ background: "rgba(16,19,31,0.88)" }}
          role="dialog"
          aria-label="自己テストの結果"
        >
          <div
            className="anim-pop max-h-full w-full max-w-[380px] overflow-y-auto rounded-2xl p-4"
            style={{ background: C.wall, border: `4px solid ${C.night}` }}
          >
            <h2 className="text-base font-bold">
              自己テスト {testsPassed}/{tests.length} パス
            </h2>
            <ul className="mt-3 flex flex-col gap-2">
              {tests.map((t) => (
                <li key={t.name} className="flex items-start gap-2 text-sm font-bold">
                  <span
                    className="mt-[1px] flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs"
                    style={{
                      background: t.ok ? C.bird : C.red,
                      color: C.night,
                      border: `3px solid ${C.night}`,
                    }}
                    aria-hidden="true"
                  >
                    {t.ok ? "✓" : "✗"}
                  </span>
                  <span>{t.name}</span>
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => setShowTests(false)}
              className="mt-4 w-full rounded-2xl py-3 text-base font-bold"
              style={{ background: C.orange, color: C.night, border: `3px solid ${C.night}` }}
            >
              とじる
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
