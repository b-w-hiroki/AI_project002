import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import {
  FOUL_TAUNTS,
  MAX_FOULS,
  MISSED_TAUNTS,
  ROUNDS,
  SIGNAL_TIMEOUT_MS,
  formatSec,
  hitLine,
  judgeTap,
  nextMood,
  nextRankGap,
  pickLine,
  planRound,
  pointsForMs,
  summarize,
  titleFor,
  totalMultiplier,
  type Rank,
  type RoundResult,
} from "./game";
import { setSoundEnabled, sfx, unlockAudio } from "./audio";

type Screen = "title" | "playing" | "result";
type Phase = "waiting" | "feint" | "signal" | "judge";
type Outcome =
  | { kind: "hit"; ms: number; gain: number; base: number; mult: number; gold: boolean }
  | { kind: "foul"; earlyByMs: number; reason: "early" | "feint" }
  | { kind: "missed" };
type BirdMood = "signal" | "laugh" | "smug" | "dizzy" | "proud" | "half" | "reverse";

interface Ripple {
  id: number;
  x: number;
  y: number;
}

const RANK_COLOR: Record<Rank, string> = {
  S: "#9a6a00", // gold-brown: #f6b73c on paper is only 1.7:1
  A: "#2a729f",
  B: "#2b2620",
  C: "#6f665c",
};



/**
 * あおまる — the blue bird whose facing is the game.
 * view "back": waiting (no face). "half": feint tease. "front": signal/judge.
 */
function AoMaru({
  view,
  mood = "proud",
  sweat = false,
  flap = false,
  className = "",
}: {
  view: "back" | "half" | "front";
  mood?: BirdMood;
  sweat?: boolean;
  flap?: boolean;
  className?: string;
}) {
  const ink = "#2b2620";
  const clipId = useId().replace(/[^a-zA-Z0-9]/g, "");
  // Flat shade + highlight clipped to the body: volume without gradients.
  const shading = (
    <>
      <defs>
        <clipPath id={clipId}>
          <circle cx="100" cy="106" r="74" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <ellipse cx="152" cy="156" rx="72" ry="66" fill="#2a729f" opacity="0.5" />
        <ellipse cx="64" cy="56" rx="40" ry="24" fill="#fff0cf" opacity="0.38" transform="rotate(-24 64 56)" />
        <path d="M34 138 Q52 152 74 154" stroke="#2a729f" strokeWidth="5" fill="none" strokeLinecap="round" opacity="0.55" />
        <path d="M126 154 Q148 152 166 138" stroke="#2a729f" strokeWidth="5" fill="none" strokeLinecap="round" opacity="0.55" />
      </g>
    </>
  );
  const crest = (
    <>
      <ellipse cx="86" cy="26" rx="10" ry="20" fill="#2a729f" transform="rotate(-18 86 26)" />
      <ellipse cx="112" cy="24" rx="10" ry="21" fill="#3f9fd8" transform="rotate(14 112 24)" />
    </>
  );
  const feet = (
    <>
      <path d="M78 180 L70 188 M78 180 L86 188" stroke="#2b2620" strokeWidth="5" strokeLinecap="round" />
      <path d="M122 180 L114 188 M122 180 L130 188" stroke="#2b2620" strokeWidth="5" strokeLinecap="round" />
    </>
  );
  const sweatDrop = sweat && (
    <path d="M168 52 Q178 68 168 76 Q158 68 168 52" fill="#3f9fd8" opacity="0.55" />
  );

  if (view === "back") {
    return (
      <svg viewBox="0 0 200 190" className={className} role="img" aria-label="後ろ向きのあおまる">
        {crest}
        <ellipse cx="30" cy="122" rx="16" ry="34" fill="#2a729f" transform="rotate(18 30 122)" />
        <ellipse cx="170" cy="122" rx="16" ry="34" fill="#2a729f" transform="rotate(-18 170 122)" />
        <circle cx="100" cy="106" r="74" fill="#3f9fd8" />
        {shading}
        {/* back-of-head feather swirl */}
        <path d="M78 78 Q100 62 122 78" stroke="#2a729f" strokeWidth="6" fill="none" strokeLinecap="round" />
        <path d="M84 98 Q100 86 116 98" stroke="#2a729f" strokeWidth="6" fill="none" strokeLinecap="round" />
        {/* tail feathers, wagging while waiting */}
        <g className="tail-wag">
          <ellipse cx="82" cy="162" rx="11" ry="22" fill="#2a729f" transform="rotate(24 82 162)" />
          <ellipse cx="100" cy="166" rx="11" ry="24" fill="#2a729f" />
          <ellipse cx="118" cy="162" rx="11" ry="22" fill="#2a729f" transform="rotate(-24 118 162)" />
          <path d="M100 148 L100 182" stroke="#3f9fd8" strokeWidth="4" strokeLinecap="round" />
        </g>
        {sweatDrop}
        {feet}
      </svg>
    );
  }

  if (view === "half") {
    // Half-turned: one eye glancing back, beak at the edge.
    return (
      <svg viewBox="0 0 200 190" className={className} role="img" aria-label="ちらっと振り向くあおまる">
        {crest}
        <ellipse cx="30" cy="122" rx="16" ry="34" fill="#2a729f" transform="rotate(18 30 122)" />
        <ellipse cx="170" cy="122" rx="16" ry="34" fill="#2a729f" transform="rotate(-18 170 122)" />
        <circle cx="100" cy="106" r="74" fill="#3f9fd8" />
        {shading}
        <ellipse cx="128" cy="146" rx="34" ry="30" fill="#fffaf0" />
        <path d="M70 82 Q88 70 104 80" stroke="#2a729f" strokeWidth="6" fill="none" strokeLinecap="round" />
        <circle cx="136" cy="96" r="13" fill="#fff" />
        <circle cx="130" cy="96" r="6" fill={ink} />
        <circle cx="132" cy="92" r="2.5" fill="#fff" />
        <polygon points="152,108 182,118 152,132" fill="#f6b73c" />
        {sweatDrop}
        {feet}
      </svg>
    );
  }

  const eyes = (() => {
    switch (mood) {
      case "signal":
        return (
          <>
            <circle cx="72" cy="94" r="15" fill="#fff" />
            <circle cx="128" cy="94" r="15" fill="#fff" />
            <circle cx="72" cy="94" r="6.5" fill={ink} />
            <circle cx="128" cy="94" r="6.5" fill={ink} />
            <path d="M54 70 Q72 60 90 70" stroke={ink} strokeWidth="6" fill="none" strokeLinecap="round" />
            <path d="M110 70 Q128 60 146 70" stroke={ink} strokeWidth="6" fill="none" strokeLinecap="round" />
          </>
        );
      case "laugh":
        return (
          <>
            <path d="M56 86 L84 96 L56 106" stroke={ink} strokeWidth="7" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M144 86 L116 96 L144 106" stroke={ink} strokeWidth="7" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </>
        );
      case "smug":
        return (
          <>
            <path d="M56 92 L88 92" stroke={ink} strokeWidth="6" strokeLinecap="round" />
            <path d="M112 92 L144 92" stroke={ink} strokeWidth="6" strokeLinecap="round" />
            <circle cx="80" cy="100" r="5" fill={ink} />
            <circle cx="136" cy="100" r="5" fill={ink} />
          </>
        );
      case "dizzy":
        return (
          <>
            <path d="M60 84 L84 108 M84 84 L60 108" stroke={ink} strokeWidth="7" strokeLinecap="round" />
            <path d="M116 84 L140 108 M140 84 L116 108" stroke={ink} strokeWidth="7" strokeLinecap="round" />
          </>
        );
      case "reverse":
        return (
          <>
            <circle cx="72" cy="96" r="11" fill="#fff" />
            <circle cx="128" cy="96" r="11" fill="#fff" />
            <circle cx="66" cy="96" r="5.5" fill={ink} />
            <circle cx="122" cy="96" r="5.5" fill={ink} />
            <path d="M56 78 L88 84" stroke={ink} strokeWidth="6" strokeLinecap="round" />
            <path d="M144 78 L112 84" stroke={ink} strokeWidth="6" strokeLinecap="round" />
          </>
        );
      default: // proud: happy arcs
        return (
          <>
            <path d="M56 100 Q72 84 88 100" stroke={ink} strokeWidth="7" fill="none" strokeLinecap="round" />
            <path d="M112 100 Q128 84 144 100" stroke={ink} strokeWidth="7" fill="none" strokeLinecap="round" />
          </>
        );
    }
  })();

  const beak = (() => {
    if (mood === "signal" || mood === "laugh") {
      return (
        <>
          <ellipse cx="100" cy="122" rx="17" ry="14" fill="#2b2620" />
          <path d="M80 112 Q100 102 120 112 Q100 120 80 112" fill="#f6b73c" />
          <ellipse cx="100" cy="128" rx="9" ry="5" fill="#f6b73c" />
        </>
      );
    }
    if (mood === "smug") {
      return <path d="M82 114 Q104 130 122 110 Q104 118 82 114" fill="#f6b73c" />;
    }
    if (mood === "reverse") {
      return <path d="M84 122 Q100 112 116 122" stroke="#f6b73c" strokeWidth="6" fill="none" strokeLinecap="round" />;
    }
    return <polygon points="82,110 118,110 100,134" fill="#f6b73c" />;
  })();

  const wingsUp = mood === "signal" || mood === "laugh" || mood === "proud";
  return (
    <svg viewBox="0 0 200 190" className={className} role="img" aria-label="あおまる">
      {crest}
      <g className={flap ? "wing-flap-l" : undefined}>
        <ellipse
          cx="30" cy={wingsUp ? 88 : 122} rx="16" ry="34" fill="#2a729f"
          transform={`rotate(${wingsUp ? -38 : 18} 30 ${wingsUp ? 88 : 122})`}
        />
      </g>
      <g className={flap ? "wing-flap-r" : undefined}>
        <ellipse
          cx="170" cy={wingsUp ? 88 : 122} rx="16" ry="34" fill="#2a729f"
          transform={`rotate(${wingsUp ? 38 : -18} 170 ${wingsUp ? 88 : 122})`}
        />
      </g>
      <circle cx="100" cy="106" r="74" fill="#3f9fd8" />
      {shading}
      <ellipse cx="100" cy="146" rx="42" ry="32" fill="#fffaf0" />
      {eyes}
      {beak}
      {sweatDrop}
      {feet}
    </svg>
  );
}

function SpeechBubble({ children }: { children: string }) {
  return (
    <div className="max-w-[280px] rounded-[12px] border-2 border-[#2b2620] bg-[#fffaf0] px-3 py-1 text-sm font-black text-[#2b2620] shadow-[2px_2px_0_rgba(43,38,32,0.55)]">
      {children}
    </div>
  );
}

type LanternMode = "on" | "off" | "flicker-left" | "flicker-right";

function Lantern({ lit, flicker }: { lit: boolean; flicker: boolean }) {
  return (
    <svg viewBox="0 0 44 58" className={`w-[24px] ${flicker ? "lantern-flicker" : ""}`} aria-hidden>
      <path d="M22 0 L22 10" stroke="#2b2620" strokeWidth="2.5" />
      {lit && <ellipse cx="22" cy="34" rx="21" ry="22" fill="#eec27a" opacity="0.07" />}
      <rect x="15" y="9" width="14" height="6" fill="#2b2620" />
      <ellipse cx="22" cy="34" rx="16" ry="19" fill={lit ? "#eec27a" : "#fffaf0"} fillOpacity={lit ? 0.32 : 0.55} stroke="#2b2620" strokeWidth="2.5" />
      <path d="M8 26 Q22 31 36 26 M6.5 34 Q22 39 37.5 34 M8 42 Q22 47 36 42" stroke="#2b2620" strokeWidth="1.8" fill="none" opacity="0.4" />
      <rect x="15" y="52" width="14" height="5" fill="#2b2620" />
    </svg>
  );
}

/** One shopfront edge: striped cloth awning, noren, wooden sign, lanterns.
 *  Everything is flat shapes in the existing palette (opacity tints only),
 *  so the center of the panel stays plain paper and readable. */
function ShopSide({ side, mode }: { side: "left" | "right"; mode: LanternMode }) {
  const flicker = mode === `flicker-${side}`;
  const lit = mode === "on" || flicker;
  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute top-[196px] z-0 flex w-[40px] flex-col items-center opacity-30 ${
        side === "left" ? "left-0" : "right-0 -scale-x-100"
      }`}
    >
      {/* cloth awning with scalloped edge + stitch line */}
      <svg viewBox="0 0 56 34" className="w-[42px]">
        <polygon points="4,2 52,2 56,24 0,24" fill="#3f9fd8" />
        <polygon points="16,2 28,2 28,24 14,24" fill="#fffaf0" />
        <polygon points="40,2 48,2 52,24 42,24" fill="#fffaf0" />
        <path d="M2 19 L54 19" stroke="#fffaf0" strokeWidth="2" strokeDasharray="4 3" opacity="0.8" />
        <circle cx="7" cy="24" r="6" fill="#2a729f" />
        <circle cx="21" cy="24" r="6" fill="#3f9fd8" />
        <circle cx="35" cy="24" r="6" fill="#2a729f" />
        <circle cx="49" cy="24" r="6" fill="#3f9fd8" />
      </svg>
      {/* noren curtain: slits + stitched hem */}
      <svg viewBox="0 0 48 52" className="-mt-1 w-[34px]">
        <rect x="2" y="0" width="13" height="48" fill="#2a729f" />
        <rect x="18" y="0" width="13" height="44" fill="#3f9fd8" />
        <rect x="34" y="0" width="13" height="48" fill="#2a729f" />
        <path d="M4 42 L13 42 M20 38 L29 38 M36 42 L45 42" stroke="#fffaf0" strokeWidth="2" strokeDasharray="3.5 2.5" />
        <circle cx="24" cy="16" r="6" fill="#fffaf0" />
        <circle cx="24" cy="16" r="2.6" fill="#f6b73c" />
      </svg>
      <div className="mt-1">
        <Lantern lit={lit} flicker={flicker} />
      </div>
    </div>
  );
}

/** Arcade street depth behind the game: roof silhouette far away,
 *  shopfronts at the edges, wooden stage floor in front. */
function Scenery({ mode }: { mode: LanternMode }) {
  return (
    <>
      {/* paper stipple */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-0"
        style={{
          backgroundImage:
            "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14'%3E%3Ccircle cx='3' cy='4' r='1.1' fill='%232b2620' fill-opacity='0.03'/%3E%3Ccircle cx='10' cy='11' r='0.9' fill='%232b2620' fill-opacity='0.02'/%3E%3C/svg%3E\")",
        }}
      />
      {/* far: arcade roof + roofline silhouette, low contrast */}
      <svg
        aria-hidden
        viewBox="0 0 360 76"
        preserveAspectRatio="none"
        className="pointer-events-none absolute top-0 left-0 z-0 h-[76px] w-full"
      >
        <path d="M0 76 L0 34 Q180 -14 360 34 L360 76 L336 76 L336 44 Q180 4 24 44 L24 76 Z" fill="#2b2620" opacity="0.035" />
        <path d="M24 44 Q180 4 336 44" stroke="#2b2620" strokeWidth="3" fill="none" opacity="0.06" />
        <rect x="52" y="30" width="34" height="20" fill="#2b2620" opacity="0.03" />
        <rect x="274" y="30" width="34" height="20" fill="#2b2620" opacity="0.03" />
        <rect x="158" y="12" width="44" height="16" fill="#2b2620" opacity="0.03" />
      </svg>
      <ShopSide side="left" mode={mode} />
      <ShopSide side="right" mode={mode} />
      {/* near: wooden counter / stage floor with plank seams + grain */}
      <svg
        aria-hidden
        viewBox="0 0 360 62"
        preserveAspectRatio="none"
        className="pointer-events-none absolute bottom-0 left-0 z-0 h-[62px] w-full"
      >
        <rect x="0" y="0" width="360" height="62" fill="#eec27a" opacity="0.06" />
        <rect x="0" y="46" width="360" height="16" fill="#eec27a" opacity="0.08" />
        <path d="M0 3 L360 3" stroke="#2b2620" strokeWidth="2.5" opacity="0.09" />
        <path d="M0 46 L360 46" stroke="#2b2620" strokeWidth="2" opacity="0.14" />
        {[-160, -80, 0, 80, 160].map((dx) => (
          <path
            key={dx}
            d={`M${180 + dx * 0.45} 4 L${180 + dx} 46`}
            stroke="#2b2620"
            strokeWidth="2.2"
            opacity="0.09"
          />
        ))}
        <path d="M18 16 Q90 11 160 16 M200 24 Q280 19 344 24 M40 36 Q120 31 210 36" stroke="#2b2620" strokeWidth="1.8" fill="none" opacity="0.07" />
        <path d="M60 50 L60 62 M140 50 L140 62 M220 50 L220 62 M300 50 L300 62" stroke="#2b2620" strokeWidth="2.2" opacity="0.09" />
      </svg>
    </>
  );
}

/** Paper confetti burst on a successful tap. Deterministic per round. */
function Confetti({ seed }: { seed: number }) {
  const colors = ["#3f9fd8", "#f6b73c", "#2a729f", "#2b2620"];
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      {Array.from({ length: 12 }, (_, i) => (
        <span
          key={i}
          className="confetti-piece absolute top-[16%] block"
          style={{
            left: `${6 + ((i * 43 + seed * 17) % 88)}%`,
            width: i % 3 === 0 ? 7 : 5,
            height: i % 3 === 0 ? 11 : 8,
            background: colors[i % colors.length],
            animationDelay: `${(i % 7) * 0.045}s`,
          }}
        />
      ))}
    </div>
  );
}

/** Soft ground shadow under あおまる so he stands on the stage. */
function BirdShadow() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute bottom-0 left-1/2 h-3 w-[46%] -translate-x-1/2 rounded-full bg-[#33566e] opacity-[0.14]"
    />
  );
}

/** One finished round left on the board as a feather. */
interface FeatherRecord {
  kind: "hit" | "foul" | "missed";
  ms: number | null;
  gold: boolean;
}

function Feather({
  record,
  current,
  final,
  index,
  size,
}: {
  record: FeatherRecord | undefined;
  current: boolean;
  final: boolean;
  index: number;
  size: number;
}) {
  const fill = !record
    ? "none"
    : record.kind === "hit"
      ? record.gold
        ? "#f6b73c"
        : "#3f9fd8"
      : record.kind === "foul"
        ? "#c93a3a"
        : "#cfc4b2";
  const stroke = record
    ? "rgba(43,38,32,0.35)"
    : current
      ? "#d99a1f"
      : final
        ? "rgba(217,154,31,0.65)"
        : "rgba(43,38,32,0.22)";
  const tilt = record?.kind === "foul" ? 64 : index % 2 === 0 ? -13 : 13;
  return (
    <svg
      viewBox="0 0 24 32"
      width={size}
      height={Math.round(size * 1.33)}
      aria-hidden
      className={`${record ? "feather-in" : ""} ${current && !record ? "wait-breathe" : ""}`}
      style={{ transform: `rotate(${tilt}deg)` }}
    >
      <path
        d="M12 2 C19 7 20 18 12 29 C4 18 5 7 12 2 Z"
        fill={fill}
        stroke={stroke}
        strokeWidth={record ? 1.4 : 2}
      />
      <path
        d="M12 5 L12 29"
        stroke={record ? "rgba(255,250,240,0.75)" : stroke}
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      {record?.kind === "foul" && (
        <path d="M6 12 L18 20" stroke="#fffaf0" strokeWidth="2.4" strokeLinecap="round" />
      )}
    </svg>
  );
}

/** The 10 rounds as a strip of feathers that stays on the board:
 *  blue = hit, gold = gold hit, red fallen = foul, pale = missed.
 *  On the result screen each feather keeps its time under it. */
function FeatherStrip({
  records,
  withTimes = false,
}: {
  records: FeatherRecord[];
  withTimes?: boolean;
}) {
  return (
    <div
      className="flex w-full items-start justify-between"
      role="img"
      aria-label={`記録の羽 ${records.length} / ${ROUNDS}回`}
    >
      {Array.from({ length: ROUNDS }, (_, i) => {
        const record = records[i];
        return (
          <span key={i} className="flex w-[10%] flex-col items-center">
            <Feather
              record={record}
              current={!withTimes && i === records.length}
              final={i === ROUNDS - 1}
              index={i}
              size={withTimes ? 21 : 17}
            />
            {withTimes && (
              <span
                className="mt-0.5 text-[11px] leading-none font-black whitespace-nowrap"
                style={{
                  color: !record
                    ? "rgba(43,38,32,0.25)"
                    : record.kind === "hit"
                      ? "#2b2620"
                      : "#6f665c",
                }}
              >
                {!record ? "—" : record.ms === null ? "✕" : (record.ms / 1000).toFixed(2)}
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}

/** Mood made visible in posture: leaning in when happy, hunched and
 *  turned away when sulking. The wait itself does the rest. */
function moodStyle(mood: number): CSSProperties {
  if (mood > 0) {
    return {
      transform: `translateY(${mood * 5}px) scale(${1 + mood * 0.045}) rotate(${mood}deg)`,
      transition: "transform 350ms ease-out",
    };
  }
  if (mood < 0) {
    return {
      transform: `translateY(7px) scale(${1 + mood * 0.03}) rotate(${mood * 2.6}deg)`,
      transition: "transform 350ms ease-out",
    };
  }
  return { transition: "transform 350ms ease-out" };
}

/** Small mood mark by the bird: gold sparkles when leaning in,
 *  a grey puff when sulking. No words needed. */
function MoodMark({ mood }: { mood: number }) {
  if (mood >= 2) {
    return (
      <svg viewBox="0 0 44 30" aria-hidden className="wait-breathe pointer-events-none absolute -top-1 -right-7 z-10 w-11">
        <path d="M12 2 L15 11 L24 14 L15 17 L12 26 L9 17 L0 14 L9 11 Z" fill="#f6b73c" />
        <path d="M34 8 L36 14 L42 16 L36 18 L34 24 L32 18 L26 16 L32 14 Z" fill="#eec27a" />
      </svg>
    );
  }
  if (mood <= -1) {
    return (
      <svg viewBox="0 0 48 30" aria-hidden className="pointer-events-none absolute -top-2 -left-8 z-10 w-12 opacity-70">
        <circle cx="16" cy="19" r="9" fill="#b8aa98" />
        <circle cx="28" cy="13" r="11" fill="#cfc4b2" />
        <circle cx="39" cy="20" r="8" fill="#b8aa98" />
      </svg>
    );
  }
  return null;
}

export function App() {
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: ["state"], queryFn: () => api.getState({}) });

  const [screen, setScreen] = useState<Screen>("title");
  const [round, setRound] = useState(0);
  const [phase, setPhase] = useState<Phase>("waiting");
  const [feintKind, setFeintKind] = useState<"half" | "reverse">("half");
  const [gold, setGold] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [results, setResults] = useState<RoundResult[]>([]);
  const [records, setRecords] = useState<FeatherRecord[]>([]);
  const [mood, setMood] = useState(0);
  const [score, setScore] = useState(0);
  const [streak, setStreak] = useState(0);
  const [fouls, setFouls] = useState(0);
  const [birdLine, setBirdLine] = useState("");
  const [waitDots, setWaitDots] = useState(1);
  const [ripples, setRipples] = useState<Ripple[]>([]);
  const [demoStep, setDemoStep] = useState(0);
  const [soundOverride, setSoundOverride] = useState<boolean | null>(null);
  const [copied, setCopied] = useState(false);
  const [showChallenge, setShowChallenge] = useState(false);
  const [saveInfo, setSaveInfo] = useState<{
    isNewBest: boolean;
    previousBestMs: number | null;
    isNewBestScore: boolean;
    previousBestScore: number | null;
  } | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);

  const timersRef = useRef<number[]>([]);
  const phaseRef = useRef<Phase>("waiting");
  const screenRef = useRef<Screen>("title");
  const signalAtRef = useRef(0);
  const roundStartRef = useRef(0);
  const planSignalMsRef = useRef(0);
  const goldRef = useRef(false);
  const resultsRef = useRef<RoundResult[]>([]);
  const scoreRef = useRef(0);
  const streakRef = useRef(0);
  const moodRef = useRef(0);
  const foulsRef = useRef(0);
  const savedRef = useRef(false);
  const rippleIdRef = useRef(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(false);
  const gameIdRef = useRef(0);
  // Taps landing right after はじめる/もう一回 (the second half of a
  // double-tap) or right after returning to the page (the tap that
  // refocuses it) must not foul round 1. The earliest signal is 1s out,
  // so a short grace window can never swallow a real reaction.
  const tapGraceUntilRef = useRef(0);

  const soundOn = soundOverride ?? state.data?.soundOn ?? true;
  useEffect(() => {
    setSoundEnabled(soundOn);
  }, [soundOn]);

  // Title: cycle the highlight across the 3 picture steps.
  useEffect(() => {
    if (screen !== "title") return;
    const id = window.setInterval(() => setDemoStep((v) => (v + 1) % 3), 1200);
    return () => window.clearInterval(id);
  }, [screen]);

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((t) => window.clearTimeout(t));
    timersRef.current = [];
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const later = useCallback((ms: number, fn: () => void) => {
    const id = window.setTimeout(fn, ms);
    timersRef.current.push(id);
  }, []);

  const setPhaseBoth = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  }, []);

  const savePlay = useMutation({
    mutationFn: (vars: { rounds: RoundResult[]; score: number; fouls: number; gameId: number }) =>
      api.savePlay({ rounds: vars.rounds, score: vars.score, fouls: vars.fouls }),
    onSuccess: (data, vars) => {
      void queryClient.invalidateQueries({ queryKey: ["state"] });
      // A slow save may land after the player already restarted; its
      // banner/sound belong to the finished game, not the new one.
      if (vars.gameId !== gameIdRef.current) return;
      setSaveInfo({
        isNewBest: data.isNewBest,
        previousBestMs: data.previousBestMs,
        isNewBestScore: data.isNewBestScore,
        previousBestScore: data.previousBestScore,
      });
      setSaveFailed(false);
      if (data.isNewBest || data.isNewBestScore) sfx.newBest();
    },
    onError: (_error, vars) => {
      if (vars.gameId === gameIdRef.current) setSaveFailed(true);
    },
  });

  const finishGame = useCallback(
    (finalResults: RoundResult[]) => {
      screenRef.current = "result";
      setScreen("result");
      const summary = summarize(finalResults, foulsRef.current);
      sfx.result(summary.rank);
      if (!savedRef.current) {
        savedRef.current = true;
        savePlay.mutate({
          rounds: finalResults,
          score: scoreRef.current,
          fouls: foulsRef.current,
          gameId: gameIdRef.current,
        });
      }
    },
    [savePlay],
  );

  const beginRound = useCallback(
    (index: number) => {
      clearTimers();
      setRound(index);
      setOutcome(null);
      setWaitDots(1);
      const plan = planRound(index, Math.random, moodRef.current);
      planSignalMsRef.current = plan.signalAtMs;
      goldRef.current = plan.gold;
      setGold(plan.gold);
      roundStartRef.current = performance.now();
      setPhaseBoth("waiting");
      sfx.start();

      // Tension made visible: dots pile up the longer the wait runs.
      for (let d = 2; d <= 5; d++) {
        later((d - 1) * 650, () => {
          if (phaseRef.current === "waiting" || phaseRef.current === "feint") {
            setWaitDots(d);
            if (d >= 4) sfx.heartbeat();
          }
        });
      }
      for (const feint of plan.feints) {
        later(feint.atMs, () => {
          if (phaseRef.current !== "waiting") return;
          setFeintKind(feint.kind);
          setPhaseBoth("feint");
          if (feint.kind === "reverse") sfx.reverse();
          else sfx.feint();
          later(feint.durationMs, () => {
            if (phaseRef.current === "feint") setPhaseBoth("waiting");
          });
        });
      }
      later(plan.signalAtMs, () => {
        if (phaseRef.current !== "waiting" && phaseRef.current !== "feint") return;
        signalAtRef.current = performance.now();
        setPhaseBoth("signal");
        if (plan.gold) sfx.gold();
        else sfx.signal();
        navigator.vibrate?.(12);
        later(SIGNAL_TIMEOUT_MS, () => {
          if (phaseRef.current !== "signal") return;
          sfx.missed();
          navigator.vibrate?.([45, 30, 45]);
          settleRound({ kind: "missed" });
        });
      });
    },
    // settleRound is stable via refs below
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [clearTimers, later, setPhaseBoth],
  );

  const settleRound = useCallback(
    (result: Outcome) => {
      clearTimers();
      setOutcome(result);
      setPhaseBoth("judge");
      let gain = 0;
      if (result.kind === "hit") {
        gain = result.gain;
        scoreRef.current += gain;
        setScore(scoreRef.current);
        streakRef.current += 1;
        setStreak(streakRef.current);
        setBirdLine(hitLine(result.ms));
        if (gain >= 200) later(220, () => sfx.coins(true));
        else later(220, () => sfx.coins(false));
      } else {
        // Foul or miss: streak (and its multiplier) resets to ×1.
        streakRef.current = 0;
        setStreak(0);
        if (result.kind === "foul") {
          foulsRef.current += 1;
          setFouls(foulsRef.current);
          setBirdLine(pickLine(FOUL_TAUNTS));
          later(200, () => sfx.laugh());
        } else {
          setBirdLine(pickLine(MISSED_TAUNTS));
        }
      }
      const newMood = nextMood(moodRef.current, result.kind);
      moodRef.current = newMood;
      setMood(newMood);
      setRecords((prev) => [
        ...prev,
        {
          kind: result.kind,
          ms: result.kind === "hit" ? result.ms : null,
          gold: result.kind === "hit" && result.gold,
        },
      ]);
      const value: RoundResult = result.kind === "hit" ? result.ms : null;
      const next = [...resultsRef.current, value];
      resultsRef.current = next;
      setResults(next);
      const gameOver = next.length >= ROUNDS || foulsRef.current >= MAX_FOULS;
      later(result.kind === "foul" ? 1500 : 1200, () => {
        if (gameOver) finishGame(next);
        else beginRound(next.length);
      });
    },
    [beginRound, clearTimers, finishGame, later, setPhaseBoth],
  );

  const startGame = useCallback(() => {
    if (screenRef.current === "playing") return;
    unlockAudio();
    gameIdRef.current += 1;
    pausedRef.current = false;
    tapGraceUntilRef.current = performance.now() + 400;
    resultsRef.current = [];
    setResults([]);
    setRecords([]);
    moodRef.current = 0;
    setMood(0);
    scoreRef.current = 0;
    setScore(0);
    streakRef.current = 0;
    setStreak(0);
    foulsRef.current = 0;
    setFouls(0);
    setSaveInfo(null);
    setSaveFailed(false);
    setCopied(false);
    setShowChallenge(false);
    savedRef.current = false;
    screenRef.current = "playing";
    setScreen("playing");
    beginRound(0);
  }, [beginRound]);

  const quitToTitle = useCallback(() => {
    pausedRef.current = false;
    clearTimers();
    screenRef.current = "title";
    setScreen("title");
  }, [clearTimers]);

  const handleTap = useCallback(
    (x: number, y: number) => {
      if (screenRef.current !== "playing") return;
      if (phaseRef.current === "judge") return;
      if (performance.now() < tapGraceUntilRef.current) return;
      const id = ++rippleIdRef.current;
      setRipples((prev) => [...prev.slice(-4), { id, x, y }]);
      window.setTimeout(
        () => setRipples((prev) => prev.filter((r) => r.id !== id)),
        500,
      );
      const p = phaseRef.current;
      const ms = Math.round(performance.now() - signalAtRef.current);
      const judgment = judgeTap(p, ms);
      if (judgment === "foul") {
        sfx.foul();
        navigator.vibrate?.([45, 30, 45]);
        const earlyByMs =
          p === "signal"
            ? 0
            : Math.max(0, Math.round(planSignalMsRef.current - (performance.now() - roundStartRef.current)));
        settleRound({ kind: "foul", earlyByMs, reason: p === "feint" ? "feint" : "early" });
      } else if (judgment === "missed") {
        // The timeout timer normally settles this first; guard anyway so a
        // suspended page can never record an impossible reaction time.
        sfx.missed();
        settleRound({ kind: "missed" });
      } else if (judgment === "hit") {
        const base = pointsForMs(ms);
        const mult = totalMultiplier(streakRef.current, moodRef.current);
        const gain = base * mult * (goldRef.current ? 2 : 1);
        sfx.tap(ms);
        navigator.vibrate?.(18);
        settleRound({ kind: "hit", ms, gain, base, mult, gold: goldRef.current });
      }
    },
    [settleRound],
  );

  // Space / Enter: tap while playing, start/restart elsewhere.
  // A focused button keeps native handling.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" && e.code !== "Enter") return;
      if (e.repeat) return;
      if ((e.target as HTMLElement | null)?.closest("button")) return;
      e.preventDefault();
      if (screenRef.current === "playing") handleTap(50, 50);
      else startGame();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleTap, startGame]);

  // Leaving the page mid-round must not let the signal fire unseen and
  // count as a miss: freeze timers while away and restart the current
  // round (same streak/hearts) on return.
  useEffect(() => {
    const pause = () => {
      if (screenRef.current !== "playing" || pausedRef.current) return;
      pausedRef.current = true;
      clearTimers();
      if (phaseRef.current !== "judge") setPhaseBoth("waiting");
    };
    const resume = () => {
      if (!pausedRef.current || document.hidden) return;
      pausedRef.current = false;
      if (screenRef.current !== "playing") return;
      // The tap/click that brings the page back must not foul the round.
      tapGraceUntilRef.current = performance.now() + 400;
      const done = resultsRef.current.length;
      if (done >= ROUNDS || foulsRef.current >= MAX_FOULS) finishGame(resultsRef.current);
      else beginRound(done);
    };
    const onVisibility = () => (document.hidden ? pause() : resume());
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", pause);
    window.addEventListener("focus", resume);
    window.addEventListener("pagehide", pause);
    window.addEventListener("pageshow", resume);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", pause);
      window.removeEventListener("focus", resume);
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("pageshow", resume);
    };
  }, [beginRound, clearTimers, finishGame, setPhaseBoth]);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOverride(next);
    setSoundEnabled(next);
    if (next) unlockAudio();
    api.setSound({ soundOn: next }).catch(() => {
      // The toggle still works for this session if saving fails.
    });
  };

  const best = state.data?.best ?? null;
  const bestScore = state.data?.bestScore ?? null;
  const gameDone =
    screen === "result" && (results.length >= ROUNDS || fouls >= MAX_FOULS);
  const summary = gameDone ? summarize(results, fouls) : null;
  const title = summary ? titleFor(score, fouls) : "";
  const rankGap = summary ? nextRankGap(summary.hitAverageMs, fouls) : null;
  const mult = totalMultiplier(streak, mood);

  const challengeText = summary
    ? `まって！タップ 平均${summary.hitAverageMs === null ? "なし" : formatSec(summary.hitAverageMs)}・最速${summary.fastestMs === null ? "なし" : formatSec(summary.fastestMs)}・${score}点「${title}」フライング${fouls}回！あと0.01秒速ければ勝ち。振り向く前に押したら負けだよ`
    : "";

  const copyChallenge = async () => {
    try {
      await navigator.clipboard.writeText(challengeText);
      setCopied(true);
      setShowChallenge(false);
    } catch {
      // Clipboard can be blocked in the iframe; show the text to copy by hand.
      setShowChallenge(true);
    }
  };

  // Paper ground on every screen. Red/green/yellow appear only as the
  // frame (and the signal word), never as a full-bleed fill: the bird's
  // facing and the word carry the meaning, color just reinforces it.
  const panelStyle = (): { frame: string } => {
    if (screen !== "playing") return { frame: "rgba(43,38,32,0.18)" };
    switch (phase) {
      case "signal":
        return { frame: gold ? "#f6b73c" : "#1f7a3d" };
      case "feint":
        return { frame: "#f6b73c" };
      case "judge":
        if (outcome?.kind === "hit") return { frame: "#1f7a3d" };
        if (outcome?.kind === "foul") return { frame: "#c93a3a" };
        return { frame: "#2b2620" };
      default:
        return { frame: "#c0857a" };
    }
  };
  const panel = panelStyle();
  const lanternMode: LanternMode =
    screen !== "playing"
      ? "on"
      : phase === "signal"
        ? "on"
        : phase === "feint"
          ? round % 2 === 0
            ? "flicker-left"
            : "flicker-right"
          : phase === "judge" && outcome?.kind === "hit"
            ? "on"
            : "off";
  const birdSize = "w-[clamp(152px,31dvh,232px)]";

  return (
    <div
      className="mx-auto flex h-dvh w-full max-w-[430px] touch-manipulation flex-col bg-[var(--bg)] px-4 pt-safe pb-safe select-none"
      style={{ WebkitTouchCallout: "none" }}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        // Right/middle mouse buttons and pen erasers never count as a tap.
        if (e.button !== 0) return;
        // While playing, a tap anywhere counts — header, footer and the
        // margins included — so a thumb landing off the panel still plays.
        // Header buttons stopPropagation, so they never foul a round.
        if (screenRef.current !== "playing") return;
        const rect = panelRef.current?.getBoundingClientRect();
        const x = rect
          ? Math.min(100, Math.max(0, ((e.clientX - rect.left) / rect.width) * 100))
          : 50;
        const y = rect
          ? Math.min(100, Math.max(0, ((e.clientY - rect.top) / rect.height) * 100))
          : 50;
        handleTap(x, y);
      }}
    >
      {/* Header: hearts / round + sound toggle. Fixed height. */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3">
        {screen === "playing" ? (
          <span aria-hidden />
        ) : best ? (
          <div className="text-sm font-bold text-[var(--dim)]">
            ベスト {formatSec(best.averageMs)}
            <span style={{ color: RANK_COLOR[best.rank] }}> {best.rank}</span>
            {bestScore !== null && <span> ・ {bestScore}点</span>}
          </div>
        ) : (
          <span aria-hidden />
        )}
        <div className="flex items-center gap-2">
          {screen === "playing" && (
            <button
              type="button"
              aria-label="やめてタイトルに戻る"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={quitToTitle}
              className="min-h-11 shrink-0 rounded-[12px] border-2 border-[#2b2620] bg-[#fffaf0] px-3 text-sm font-bold whitespace-nowrap text-[#2b2620] shadow-[3px_3px_0_#2b2620] active:translate-x-[2px] active:translate-y-[2px] active:shadow-[1px_1px_0_#2b2620]"
            >
              やめる
            </button>
          )}
          <button
            type="button"
            aria-label={soundOn ? "音を切る" : "音を入れる"}
            aria-pressed={soundOn}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={toggleSound}
            className="min-h-11 shrink-0 rounded-[12px] border-2 border-[#2b2620] bg-[#fffaf0] px-3 text-sm font-bold whitespace-nowrap text-[#2b2620] shadow-[3px_3px_0_#2b2620] active:translate-x-[2px] active:translate-y-[2px] active:shadow-[1px_1px_0_#2b2620]"
          >
            音 {soundOn ? "ON" : "OFF"}
          </button>
        </div>
      </header>

      {screen === "playing" && (
        <div
          className="flex shrink-0 items-baseline justify-between px-1 pb-1"
          aria-label={`いま${Math.min(round + 1, ROUNDS)}回目、${score}点、ハート残り${MAX_FOULS - fouls}つ`}
        >
          <span className="text-2xl leading-none font-black">
            {Math.min(round + 1, ROUNDS)}
            <span className="text-sm font-bold text-[var(--dim)]"> / {ROUNDS}回</span>
          </span>
          <span className="text-3xl leading-none font-black text-[#2a729f]">
            {score}
            <span className="text-sm">点</span>
            {mult > 1 && <span className="ml-1 text-sm text-[#9a6a00]">×{mult}</span>}
          </span>
          <span className="text-base leading-none" aria-hidden>
            {Array.from({ length: MAX_FOULS }, (_, i) => (
              <span key={i} style={{ color: i < MAX_FOULS - fouls ? (MAX_FOULS - fouls === 1 ? "#c93a3a" : "#8a5a3c") : "rgba(43,38,32,0.16)" }}>♥</span>
            ))}
          </span>
        </div>
      )}

      {/* The signal panel — the whole game. Same size on every screen. */}
      <main className="flex min-h-0 flex-1 flex-col">
        <div
          ref={panelRef}
          role={screen === "playing" ? "button" : undefined}
          tabIndex={screen === "playing" ? 0 : undefined}
          aria-label={
            screen === "playing"
              ? phase === "signal"
                ? "いまだ！タップ！"
                : "まって…振り向くまで押さない"
              : undefined
          }
          className={`relative flex min-h-0 flex-1 flex-col items-center rounded-[12px] px-4 text-center select-none focus-visible:outline-4 focus-visible:outline-[#2a729f] focus-visible:[outline-offset:-4px] ${
            screen === "playing" ? "touch-none justify-center overflow-hidden" : "overflow-y-auto"
          } ${screen === "playing" && phase === "signal" ? "signal-pop" : ""} ${
            screen === "playing" && phase === "judge" && outcome?.kind === "foul" ? "foul-shake" : ""
          }`}
          style={{
            background: "#fffaf0",
            color: "#2b2620",
            border: screen === "playing" ? `${phase === "signal" ? 5 : 3}px solid ${panel.frame}` : "3px solid transparent",
            transition: "border-color 90ms linear",
            cursor: screen === "playing" ? "pointer" : "default",
            WebkitTouchCallout: "none",
          }}
        >
          <Scenery mode={lanternMode} />
          {screen === "playing" && (
            <div className="pointer-events-none absolute top-2 right-3 left-3 z-20">
              <FeatherStrip records={records} />
            </div>
          )}
          {screen === "playing" && phase === "judge" && outcome?.kind === "hit" && (
            <Confetti seed={round} />
          )}
          {ripples.map((r) => (
            <span
              key={r.id}
              aria-hidden
              className="ring-burst pointer-events-none absolute z-20 h-28 w-28 rounded-full border-4 border-[#2a729f]"
              style={{ left: `${r.x}%`, top: `${r.y}%` }}
            />
          ))}

          {screen === "title" && (
            <div className="rise-in relative z-10 my-auto flex w-full flex-col items-center py-2">
              <h1 className="text-4xl leading-tight font-black whitespace-nowrap">
                まって！タップ
              </h1>
              <p className="mt-3 max-w-[330px] text-lg leading-[1.6] font-black">
                「いまだ！」でタップ、早すぎは✕。
                <br />
                あおまるの機嫌で、待ちが変わる。
              </p>
              <span className="relative mt-3 block">
                <BirdShadow />
                <AoMaru view="front" mood="proud" className="relative w-[clamp(140px,21dvh,180px)]" />
              </span>
              <ol className="mt-4 flex w-full max-w-[330px] items-start justify-center gap-1" aria-label="あそびかた3手順">
                {[
                  { view: "back" as const, mood: "proud" as const, word: "まつ", color: "#b84a42" },
                  { view: "front" as const, mood: "signal" as const, word: "いまだ！", color: "#357a4e" },
                ].map((step, i) => (
                  <li key={step.word} className="flex min-w-0 flex-1 items-start">
                    <div
                      className={`flex w-full min-w-0 flex-col items-center border-b-[4px] pb-2 transition ${
                        demoStep === i ? "border-[#2a729f]" : "border-transparent"
                      }`}
                    >
                      <AoMaru view={step.view} mood={step.mood} className="w-[72px]" />
                      <p className="mt-1 text-base leading-[1.4] font-black whitespace-nowrap" style={{ color: step.color }}>
                        {step.word}
                      </p>
                    </div>
                    <span aria-hidden className="shrink-0 pt-8 text-lg font-black text-[var(--dim)]">→</span>
                  </li>
                ))}
                <li
                  className={`flex min-w-0 flex-1 flex-col items-center border-b-[4px] pb-2 transition ${
                    demoStep === 2 ? "border-[#2a729f]" : "border-transparent"
                  }`}
                >
                  <span className="flex h-[69px] w-[72px] items-center justify-center">
                    <span className="flex h-14 w-14 items-center justify-center rounded-full border-4 border-[#2a729f]">
                      <span className="h-4 w-4 rounded-full bg-[#2a729f]" />
                    </span>
                  </span>
                  <p className="mt-1 text-base leading-[1.4] font-black whitespace-nowrap text-[#2a729f]">タップ</p>
                </li>
              </ol>
              <p className="mt-3 text-sm font-bold text-[var(--dim)]">
                {ROUNDS}回 ・ ♥×{MAX_FOULS}
              </p>
            </div>
          )}

          {screen === "playing" && phase === "waiting" && (
            <div className="relative z-10 flex flex-col items-center">
              <span className="relative block" style={moodStyle(mood)}>
                <BirdShadow />
                <MoodMark mood={mood} />
                <AoMaru
                  view="back"
                  sweat={waitDots >= 4}
                  className={`${birdSize} relative ${waitDots >= 5 ? "bird-tremble" : "bird-bob"}`}
                />
              </span>
              <p className="wait-breathe mt-3 text-6xl leading-[1.15] font-black whitespace-nowrap">
                まって<span className="text-3xl">{"・".repeat(waitDots)}</span>
              </p>
            </div>
          )}
          {screen === "playing" && phase === "feint" && (
            <div className="relative z-10 flex flex-col items-center">
              <span className="relative block" style={moodStyle(mood)}>
                <BirdShadow />
                <MoodMark mood={mood} />
                {feintKind === "reverse" ? (
                  <AoMaru view="front" mood="reverse" className={`${birdSize} foul-shake relative`} />
                ) : (
                  <AoMaru view="half" className={`${birdSize} bird-tilt relative`} />
                )}
              </span>
              <p className="judge-pop mt-3 text-[40px] leading-[1.2] font-black whitespace-nowrap text-[#9a6a00]">
                {feintKind === "reverse" ? "いま…じゃない！" : "まだだよ！"}
              </p>
            </div>
          )}
          {screen === "playing" && phase === "signal" && (
            <div className="relative z-10 flex flex-col items-center">
              <span className="relative block" style={moodStyle(mood)}>
                <BirdShadow />
                <MoodMark mood={mood} />
                <AoMaru view="front" mood="signal" className={`${birdSize} relative`} />
              </span>
              <p
                className="judge-pop mt-2 text-7xl leading-[1.1] font-black whitespace-nowrap"
                style={{ color: gold ? "#9a6a00" : "#1f7a3d" }}
              >
                いまだ！
              </p>
            </div>
          )}
          {screen === "playing" && phase === "judge" && outcome && (
            <div className="judge-pop relative z-10 flex flex-col items-center">
              <SpeechBubble>{birdLine}</SpeechBubble>
              <span className="relative mt-2 block">
                <BirdShadow />
                {outcome.kind === "foul" ? (
                  <AoMaru view="front" mood="dizzy" className={`${birdSize} bird-fall relative`} />
                ) : (
                  <AoMaru
                    view="front"
                    flap={outcome.kind === "hit"}
                    mood={
                      outcome.kind === "missed"
                        ? "smug"
                        : outcome.ms < 200
                          ? "dizzy"
                          : "proud"
                    }
                    className={`${birdSize} relative ${outcome.kind === "hit" ? "bird-hop" : ""}`}
                  />
                )}
              </span>
              {outcome.kind === "hit" && (
                <>
                  <p className="mt-2 text-6xl leading-none font-black">
                    {formatSec(outcome.ms)}
                  </p>
                  <p className="score-pop mt-2 text-xl font-black text-[#2a729f]">
                    +{outcome.gain}点
                    {(outcome.mult > 1 || outcome.gold) && (
                      <span className="text-sm font-bold text-[var(--dim)]">
                        （{outcome.base}点
                        {outcome.mult > 1 && ` ×${outcome.mult}`}
                        {outcome.gold && " ×2"}）
                      </span>
                    )}
                  </p>
                </>
              )}
              {outcome.kind === "foul" && (
                <>
                  <p className="mt-3 text-4xl leading-[1.3] font-black whitespace-nowrap text-[#c93a3a]">
                    ✕ はやすぎ！
                  </p>
                  <p className="mt-1 text-base font-bold">
                    {outcome.reason === "feint"
                      ? "フェイントだよ"
                      : outcome.earlyByMs >= 100
                        ? `合図まであと${formatSec(outcome.earlyByMs)}`
                        : "あとちょっとだった"}
                  </p>
                </>
              )}
              {outcome.kind === "missed" && (
                <>
                  <p className="mt-3 text-5xl leading-[1.2] font-black whitespace-nowrap">✕ おそすぎ！</p>
                  <p className="mt-1 text-base font-bold">1.5秒すぎ・0点</p>
                </>
              )}
            </div>
          )}

          {screen === "result" && summary && (
            <div className="relative z-10 my-auto flex w-full max-w-[340px] flex-col items-center py-4">
              <FeatherStrip records={records} withTimes />
              <div className="mt-2 flex items-end gap-3">
                <AoMaru
                  view="front"
                  mood={fouls >= MAX_FOULS ? "laugh" : summary.rank === "S" ? "dizzy" : "proud"}
                  className="w-[clamp(88px,16dvh,112px)]"
                />
                <div
                  className="rank-in flex h-16 w-16 items-center justify-center rounded-full text-4xl font-black [@media(max-height:640px)]:h-14 [@media(max-height:640px)]:w-14"
                  style={{
                    border: `3px solid ${RANK_COLOR[summary.rank]}`,
                    color: RANK_COLOR[summary.rank],
                    background: "#fffaf0",
                    boxShadow: "4px 4px 0 #2b2620",
                  }}
                  aria-label={`ランク${summary.rank}`}
                >
                  {summary.rank}
                </div>
              </div>
              <p className="mt-2 text-2xl font-black">「{title}」</p>
              {fouls >= MAX_FOULS && results.length < ROUNDS && (
                <p className="mt-1 text-sm font-bold text-[var(--dim)]">
                  ♥0で終了（{results.length}回目）
                </p>
              )}
              {(saveInfo?.isNewBest || saveInfo?.isNewBestScore) && (
                <p className="judge-pop mt-2 border-b-4 border-[#2a729f] pb-0.5 text-sm font-black text-[#2b2620]">
                  {saveInfo.previousBestMs === null && saveInfo.previousBestScore === null
                    ? "初記録！"
                    : saveInfo.isNewBestScore && saveInfo.previousBestScore !== null
                      ? `新記録！ ベスト ${saveInfo.previousBestScore}点 → ${score}点`
                      : saveInfo.previousBestMs !== null
                        ? `新記録！ ベスト平均 ${formatSec(saveInfo.previousBestMs)} → ${formatSec(summary.penaltyAverageMs)}`
                        : "新記録！"}
                </p>
              )}
              <p className="judge-pop mt-1 text-5xl leading-none font-black">
                {score}
                <span className="text-2xl">点</span>
              </p>
              <p className="mt-2 text-sm font-bold whitespace-nowrap">
                平均 {summary.hitAverageMs === null ? "—" : formatSec(summary.hitAverageMs)}
                {" ／ 最速 "}
                {summary.fastestMs === null ? "—" : formatSec(summary.fastestMs)}
                <span>
                  {" ／ ✕"}
                  {fouls}回
                </span>
              </p>
              <p className="mt-1 text-sm font-bold text-[var(--dim)]">
                {rankGap
                  ? `あと${formatSec(rankGap.gapMs)}でランク${rankGap.rank}`
                  : fouls >= MAX_FOULS
                    ? "✕を減らすとランクが上がる"
                    : "最高ランク！"}
              </p>
              <button
                type="button"
                onClick={() => void copyChallenge()}
                className="mt-3 min-h-11 rounded-[12px] border-2 border-[#2a729f] bg-[#fffaf0] px-4 text-sm font-black text-[#2a729f] shadow-[3px_3px_0_#2a729f] active:translate-x-[2px] active:translate-y-[2px] active:shadow-[1px_1px_0_#2a729f]"
              >
                {copied ? "コピーした！" : "挑戦状をコピー"}
              </button>
              {showChallenge && (
                <textarea
                  readOnly
                  aria-label="挑戦状のテキスト"
                  value={challengeText}
                  rows={3}
                  onFocus={(e) => e.target.select()}
                  className="mt-2 w-full max-w-[320px] rounded-[12px] border-2 border-[#2b2620] bg-[#fffaf0] p-2 text-sm font-bold text-[#2b2620]"
                />
              )}
            </div>
          )}
        </div>
      </main>

      <footer className={`flex shrink-0 flex-col items-center justify-center gap-2 ${screen === "playing" ? "h-3" : "py-3"}`}>
        {screen === "title" && (
          <button
            type="button"
            onClick={startGame}
            className="min-h-14 w-full max-w-[320px] rounded-[12px] bg-[#2a729f] text-2xl font-black text-[#fffaf0] shadow-[0_5px_0_#2b2620] transition active:translate-y-[3px] active:shadow-[0_2px_0_#2b2620]"
          >
            はじめる
          </button>
        )}
        {screen === "playing" && (
          <p aria-live="polite" className="sr-only">
            {phase === "signal" ? "いまだ！タップ！" : phase === "judge" ? "判定中" : "まって、まだ押すな"}
          </p>
        )}
        {screen === "result" && (
          <>
            <div className="flex w-full max-w-[320px] gap-3">
              <button
                type="button"
                onClick={startGame}
                className="min-h-16 flex-[2] rounded-[12px] bg-[#2a729f] text-2xl font-black text-[#fffaf0] shadow-[0_5px_0_#2b2620] transition active:translate-y-[3px] active:shadow-[0_2px_0_#2b2620]"
              >
                もう一回
              </button>
              <button
                type="button"
                onClick={quitToTitle}
                className="min-h-16 flex-1 rounded-[12px] border-2 border-[#2b2620]/50 bg-transparent text-sm font-bold text-[var(--dim)] active:scale-[0.98]"
              >
                タイトルへ
              </button>
            </div>
            {saveFailed && (
              <>
                <button
                  type="button"
                  disabled={savePlay.isPending}
                  onClick={() =>
                    savePlay.mutate({
                      rounds: results,
                      score,
                      fouls,
                      gameId: gameIdRef.current,
                    })
                  }
                  className="min-h-11 rounded-[12px] border-2 border-[#c93a3a] px-4 text-sm font-bold text-[#c93a3a] active:scale-95 disabled:opacity-50"
                >
                  {savePlay.isPending ? "保存中…" : "記録の保存を再試行"}
                </button>
                <p className="text-sm font-bold text-[#c93a3a]">記録を保存できませんでした</p>
              </>
            )}
          </>
        )}
      </footer>
    </div>
  );
}
