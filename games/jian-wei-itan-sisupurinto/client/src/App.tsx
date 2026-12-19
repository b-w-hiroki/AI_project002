import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";
import { sfx } from "./audio";
import {
ANOMALY_LABEL,
FEVER_MS,
GAME_MS,
GOLD_MARKERS,
GOLD_TIME_BONUS_MS,
HINT_MAX,
MARKER_MAX,
TIME_BONUS_EVERY,
TYPE_LABEL,
WRONG_PENALTY_MS,
addMarkers,
anomalyDue,
applyTimeBonus,
dailySeed,
epithetFor,
generateQuestion,
gridForLevel,
hintCost,
isFeverActive,
isGoldDue,
loseMarkerOnWrong,
levelForCorrect,
makeTypeBag,
markerCell,
markerCells,
markerForCell,
mulberry32,
pointsFor,
rankFor,
runSelfTests,
secondMarkerCell,
shouldStartFever,
tallyMisses,
timeBonusForCorrect,
todayKeyJst,
type Marker,
type Question,
type QuestionType,
type TileSpec,
} from "./game";

// ---------------------------------------------------------------------------
// Tile rendering
// ---------------------------------------------------------------------------

function ShapePath({ tile, gold = false }: { tile: TileSpec; gold?: boolean }) {
  const fill = gold
    ? "#f6b73c"
    : `hsl(${tile.hue} ${tile.saturation}% ${tile.lightness}%)`;
  const p = tile.shapeParam;
  switch (tile.shape) {
    case "circle":
      return <ellipse cx={50} cy={50} rx={38 * (1 - 0.6 * p)} ry={38} fill={fill} />;
    case "square":
      return <rect x={14} y={14} width={72} height={72} rx={4 + 34 * p} fill={fill} />;
    case "triangle": {
      const apexX = 50 + (p - 0.5) * 56;
      return <polygon points={`${apexX},14 88,86 12,86`} fill={fill} />;
    }
    case "diamond": {
      const w = 18 + 24 * p;
      return <polygon points={`50,10 ${50 + w},50 50,90 ${50 - w},50`} fill={fill} />;
    }
    case "capsule": {
      const w = 34 + 48 * p;
      return <rect x={50 - w / 2} y={29} width={w} height={42} rx={21} fill={fill} />;
    }
    case "hexagon":
      return (
        <polygon points="50,10 85,30 85,70 50,90 15,70 15,30" fill={fill} />
      );
    case "arrow":
      return (
        <polygon
          points="50,8 84,46 64,46 64,92 36,92 36,46 16,46"
          fill={fill}
        />
      );
    case "star": {
      // Morph: inner radius — skinny star ↔ plump star.
      const inner = 13 + 19 * p;
      const points = Array.from({ length: 10 }, (_, i) => {
        const r = i % 2 === 0 ? 40 : inner;
        const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
        return `${(50 + r * Math.cos(a)).toFixed(1)},${(50 + r * Math.sin(a)).toFixed(1)}`;
      }).join(" ");
      return <polygon points={points} fill={fill} />;
    }
    case "droplet": {
      // Morph: width — slim drop ↔ round drop.
      const sx = 0.72 + 0.56 * p;
      return (
        <path
          d="M50 6 C60 26 84 44 84 64 a34 28 0 1 1 -68 0 C16 44 40 26 50 6 Z"
          fill={fill}
          transform={`translate(50 0) scale(${sx} 1) translate(-50 0)`}
        />
      );
    }
    case "heart": {
      // Morph: width — narrow heart ↔ wide heart.
      const sx = 0.78 + 0.44 * p;
      return (
        <path
          d="M50 88 C20 64 10 46 10 32 a20 20 0 0 1 40 -6 a20 20 0 0 1 40 6 C90 46 80 64 50 88 Z"
          fill={fill}
          transform={`translate(50 0) scale(${sx} 1) translate(-50 0)`}
        />
      );
    }
    case "moon": {
      // Morph: crescent thickness via the cut-out circle's offset.
      const offset = 8 + 28 * p;
      const circle = (cx: number, r: number) =>
        `M ${cx - r} 50 a ${r} ${r} 0 1 0 ${2 * r} 0 a ${r} ${r} 0 1 0 ${-2 * r} 0`;
      return (
        <path
          d={`${circle(50, 38)} ${circle(50 + offset, 32)}`}
          fill={fill}
          fillRule="evenodd"
        />
      );
    }
    case "cross": {
      // Morph: arm thickness — thin plus ↔ chunky plus.
      const t = 9 + 15 * p;
      const a = 50 - t;
      const b = 50 + t;
      return (
        <polygon
          points={`${a},12 ${b},12 ${b},${a} 88,${a} 88,${b} ${b},${b} ${b},88 ${a},88 ${a},${b} 12,${b} 12,${a} ${a},${a}`}
          fill={fill}
        />
      );
    }
    case "pentagon": {
      // Morph: how pointy the top vertex is.
      const topY = 50 - (28 + 16 * p);
      return (
        <polygon
          points={`50,${topY} 88,42 74,88 26,88 12,42`}
          fill={fill}
        />
      );
    }
  }
}

function TileSvg({ tile, gold = false }: { tile: TileSpec; gold?: boolean }) {
  return (
    <svg viewBox="0 0 100 100" className="h-[94%] w-[94%]" aria-hidden="true">
      <g transform={`rotate(${tile.rotation} 50 50)`}>
        <ShapePath tile={tile} gold={gold} />
      </g>
    </svg>
  );
}

/**
 * The gold ring a found odd tile leaves behind. It stays on the cell
 * for later questions (the odd tile never appears there), so the
 * search area visibly shrinks. The oldest ring is dashed and faint:
 * it is the next to be replaced or broken.
 */
function MarkerRing({
  oldest = false,
  pop = false,
  broken = false,
}: {
  oldest?: boolean;
  pop?: boolean;
  broken?: boolean;
}) {
  return (
    <svg
      viewBox="0 0 100 100"
      className={`marker-ring absolute inset-0 z-[5] h-full w-full ${
        broken ? "marker-break" : pop ? "marker-pop" : ""
      }`}
      aria-hidden="true"
    >
      {broken ? (
        <>
          <path d="M18 38 a34 34 0 0 1 30 -24" fill="none" stroke="#f6b73c" strokeWidth="7" strokeLinecap="round" />
          <path d="M82 62 a34 34 0 0 1 -30 24" fill="none" stroke="#f6b73c" strokeWidth="7" strokeLinecap="round" />
          <path d="M30 82 l10 -8 M70 18 l-10 8" stroke="#c23a36" strokeWidth="6" strokeLinecap="round" />
        </>
      ) : (
        <>
          <circle
            cx="50"
            cy="50"
            r="42"
            fill="none"
            stroke="#f6b73c"
            strokeWidth="7"
            strokeDasharray={oldest ? "10 8" : undefined}
            opacity={oldest ? 0.5 : 0.95}
          />
          <circle cx="50" cy="8" r="5" fill="#f6b73c" opacity={oldest ? 0.5 : 1} />
        </>
      )}
    </svg>
  );
}

/** Marker pips for the HUD: filled = rings on the board, of MARKER_MAX. */
function MarkerPips({ count }: { count: number }) {
  return (
    <span
      className="whitespace-nowrap"
      role="img"
      aria-label={`目印 ${count}/${MARKER_MAX}個`}
    >
      <span aria-hidden="true">
        {"◉".repeat(count)}
        <span className="opacity-35">{"○".repeat(MARKER_MAX - count)}</span>
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

function SoundButton({
  soundOn,
  onToggle,
}: {
  soundOn: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={soundOn ? "効果音をオフにする" : "効果音をオンにする"}
      aria-pressed={soundOn}
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] text-[var(--text)] active:scale-95"
    >
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor" stroke="none" />
        {soundOn ? (
          <>
            <path d="M15.5 8.5a5 5 0 0 1 0 7" />
            <path d="M18.4 5.6a9 9 0 0 1 0 12.8" />
          </>
        ) : (
          <>
            <line x1="16" y1="9" x2="22" y2="15" />
            <line x1="22" y1="9" x2="16" y2="15" />
          </>
        )}
      </svg>
    </button>
  );
}

type AomaruMood = "normal" | "happy" | "dizzy" | "surprised";

/**
 * あおまる, the blue-bird shopkeeper of あおまる商店街. Simple round
 * silhouette on purpose: the same face, failure face and catchphrases
 * repeat across the street's games so players remember him.
 */
function Aomaru({
  mood = "normal",
  size = 48,
  bob = false,
}: {
  mood?: AomaruMood;
  size?: number;
  bob?: boolean;
}) {
  // Happy hops once, dizzy tilts once (callers re-key on each reaction
  // so the hop/tilt replays); otherwise the idle squash-bounce. Wings
  // flap and normal eyes blink in every state via CSS.
  const motion =
    mood === "happy"
      ? "aomaru-hop"
      : mood === "dizzy"
        ? "aomaru-tilt"
        : bob
          ? "aomaru-bob"
          : "";
  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      className={`shrink-0 ${motion}`}
      role="img"
      aria-label="あおまる"
    >
      {/* crest */}
      <path d="M50 12 q-3 -9 -11 -10 q6 6 6 12 Z" fill="#2b6a94" />
      <path d="M54 11 q2 -10 11 -12 q-4 7 -5 13 Z" fill="#3f9fd8" />
      {/* body: flat blue with a lit top-left crescent and shaded
          bottom edge, so he sits in the scene's light */}
      <circle cx="50" cy="56" r="38" fill="#3f9fd8" />
      <path
        d="M22 34 a38 38 0 0 1 30 -15 a34 34 0 0 0 -24 22 Z"
        fill="#fffaf0"
        opacity="0.35"
      />
      <path
        d="M24 82 a38 38 0 0 0 52 0 a42 42 0 0 1 -52 0 Z"
        fill="#2b6a94"
        opacity="0.55"
      />
      <ellipse cx="50" cy="72" rx="22" ry="17" fill="#fffaf0" />
      {/* wings (flap around their shoulders) */}
      <ellipse className="aomaru-wing-l" cx="15" cy="62" rx="8" ry="14" fill="#2b6a94" transform="rotate(18 15 62)" />
      <ellipse className="aomaru-wing-r" cx="85" cy="62" rx="8" ry="14" fill="#2b6a94" transform="rotate(-18 85 62)" />
      {/* eyes by mood */}
      {mood === "happy" ? (
        <>
          <path d="M28 48 q6 -7 12 0" fill="none" stroke="#1f2a33" strokeWidth="4" strokeLinecap="round" />
          <path d="M60 48 q6 -7 12 0" fill="none" stroke="#1f2a33" strokeWidth="4" strokeLinecap="round" />
        </>
      ) : mood === "dizzy" ? (
        <>
          <path d="M29 42 l10 10 M39 42 l-10 10" stroke="#1f2a33" strokeWidth="4" strokeLinecap="round" />
          <path d="M61 42 l10 10 M71 42 l-10 10" stroke="#1f2a33" strokeWidth="4" strokeLinecap="round" />
        </>
      ) : mood === "surprised" ? (
        <>
          <circle cx="34" cy="47" r="6" fill="#fffaf0" />
          <circle cx="66" cy="47" r="6" fill="#fffaf0" />
          <circle cx="34" cy="47" r="2.6" fill="#1f2a33" />
          <circle cx="66" cy="47" r="2.6" fill="#1f2a33" />
        </>
      ) : (
        <g className="aomaru-eyes">
          <circle cx="34" cy="47" r="4" fill="#1f2a33" />
          <circle cx="66" cy="47" r="4" fill="#1f2a33" />
          <circle cx="35.5" cy="45.5" r="1.3" fill="#fffaf0" />
          <circle cx="67.5" cy="45.5" r="1.3" fill="#fffaf0" />
        </g>
      )}
      {/* beak */}
      {mood === "surprised" ? (
        <ellipse cx="50" cy="60" rx="5" ry="6.5" fill="#f6b73c" />
      ) : (
        <polygon points="42,55 58,55 50,65" fill="#f6b73c" />
      )}
    </svg>
  );
}

const PARTICLE_COLORS = ["#f6b73c", "#3f9fd8", "#2b6a94", "#fffaf0"];

/**
 * Success burst from the found tile: flat paper confetti in the game's
 * own colours plus an expanding ring. Combo/fever finds burst wider.
 * Positioned by % of the board so it never affects layout or taps.
 */
function ConfettiBurst({
  seed,
  strong,
  leftPct,
  topPct,
}: {
  seed: number;
  strong: boolean;
  leftPct: number;
  topPct: number;
}) {
  const pieces = useMemo(() => {
    const rng = mulberry32(seed * 7919 + 13);
    const count = strong ? 24 : 15;
    return Array.from({ length: count }, (_, i) => {
      const angle = (i / count) * Math.PI * 2 + rng() * 0.6;
      const dist = (strong ? 52 : 38) + rng() * (strong ? 52 : 36);
      return {
        x: Math.cos(angle) * dist,
        // +26: paper flutters back down as it spreads.
        y: Math.sin(angle) * dist * 0.82 + 26,
        w: 5 + rng() * 5,
        h: 4 + rng() * 7,
        round: rng() < 0.3,
        rot: `${Math.round(rng() * 540 - 270)}deg`,
        delay: `${Math.round(rng() * 60)}ms`,
        color: PARTICLE_COLORS[i % PARTICLE_COLORS.length] as string,
      };
    });
  }, [seed, strong]);
  return (
    <span
      className="pointer-events-none absolute z-20"
      style={{ left: `${leftPct}%`, top: `${topPct}%` }}
      aria-hidden="true"
    >
      <span
        className="ring-expand absolute left-0 top-0 block rounded-full border-4 border-[var(--yellow)]"
        style={{ width: strong ? 58 : 46, height: strong ? 58 : 46 }}
      />
      {pieces.map((p, i) => (
        <span
          key={i}
          className="confetti-piece absolute left-0 top-0 block"
          style={
            {
              width: p.w,
              height: p.h,
              background: p.color,
              borderRadius: p.round ? "50%" : "1px",
              animationDelay: p.delay,
              "--px": `${p.x}px`,
              "--py": `${p.y}px`,
              "--rot": p.rot,
            } as React.CSSProperties
          }
        />
      ))}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Scene layers: far shopping-street silhouettes, wooden stall, and the
// near foreground (noren ends + hanging lanterns). All decoration is
// pointer-events:none and sits outside the board's tap mapping, so
// judging, rules and timing are untouched.
// ---------------------------------------------------------------------------

/** Far layer: pale flat roofs, awnings and signboards + paper grain. */
function SceneBackdrop() {
  return (
    <svg
      className="pointer-events-none absolute inset-0 z-0 h-full w-full"
      viewBox="0 0 390 720"
      preserveAspectRatio="xMidYMin slice"
      aria-hidden="true"
    >
      <defs>
        <pattern id="paper-grain" width="26" height="26" patternUnits="userSpaceOnUse">
          <circle cx="4" cy="7" r="1.1" fill="#1f2a33" opacity="0.03" />
          <circle cx="17" cy="18" r="0.9" fill="#1f2a33" opacity="0.025" />
          <path d="M8 22 q5 -2 10 0" fill="none" stroke="#1f2a33" strokeWidth="0.8" opacity="0.035" />
        </pattern>
      </defs>
      <rect width="390" height="720" fill="url(#paper-grain)" />
      {/* distant rooftops across the top */}
      <g fill="#1f2a33" opacity="0.025">
        <path d="M-10 118 L52 74 L116 118 Z" />
        <rect x="2" y="118" width="102" height="52" />
        <path d="M96 104 L168 58 L242 104 Z" />
        <rect x="110" y="104" width="118" height="66" />
        <path d="M228 116 L292 76 L358 116 Z" />
        <rect x="240" y="116" width="106" height="54" />
        <path d="M336 102 L392 68 L448 102 Z" />
        <rect x="348" y="102" width="96" height="64" />
      </g>
      {/* awning scallops + hanging signboards, a touch stronger */}
      <g fill="#2b6a94" opacity="0.03">
        {Array.from({ length: 9 }, (_, i) => (
          <circle key={i} cx={18 + i * 44} cy={172} r="22" />
        ))}
        <rect x="-6" y="146" width="402" height="26" />
      </g>
      <g opacity="0.035">
        <rect x="34" y="196" width="30" height="58" rx="4" fill="#1f2a33" />
        <circle cx="49" cy="216" r="8" fill="#fffaf0" />
        <rect x="326" y="196" width="30" height="58" rx="4" fill="#1f2a33" />
        <circle cx="341" cy="216" r="8" fill="#fffaf0" />
        <rect x="168" y="188" width="54" height="26" rx="4" fill="#8a5c2e" />
        <circle cx="195" cy="201" r="7" fill="#fffaf0" />
      </g>
      {/* street-level silhouettes along the bottom */}
      <g fill="#1f2a33" opacity="0.02">
        <rect x="-10" y="646" width="120" height="80" />
        <path d="M-14 646 L50 612 L114 646 Z" />
        <rect x="286" y="640" width="118" height="86" />
        <path d="M282 640 L345 604 L408 640 Z" />
        <rect x="128" y="668" width="134" height="58" />
      </g>
      <g fill="#f6b73c" opacity="0.04">
        <circle cx="52" cy="664" r="9" />
        <circle cx="338" cy="660" r="9" />
        <circle cx="195" cy="686" r="7" />
      </g>
    </svg>
  );
}

/** One hanging paper lantern with its flat disc of light. */
function Lantern({
  side,
  flareKey,
  strong,
}: {
  side: "left" | "right";
  flareKey: number;
  strong: boolean;
}) {
  return (
    <div
      className={`absolute top-[8.75rem] w-[22px] ${
        side === "left" ? "-left-1 sway" : "-right-1 sway-slow"
      }`}
      aria-hidden="true"
    >
      <span
        key={flareKey}
        className={`lantern-glow ${flareKey > 0 ? "glow-flare" : ""}`}
        style={{ "--flare": strong ? 1.9 : 1.55 } as React.CSSProperties}
      />
      <svg viewBox="0 0 40 84" className="relative block w-full">
        <line x1="20" y1="0" x2="20" y2="16" stroke="#1f2a33" strokeWidth="2.5" />
        <rect x="12" y="15" width="16" height="6" rx="2" fill="#1f2a33" />
        <ellipse cx="20" cy="44" rx="17" ry="23" fill="#f6b73c" />
        <ellipse cx="14" cy="36" rx="6" ry="12" fill="#fffaf0" opacity="0.45" />
        <path d="M6 32 q14 6 28 0 M4.5 44 q15.5 6 31 0 M6 56 q14 6 28 0" fill="none" stroke="#8a5c2e" strokeWidth="2" opacity="0.65" />
        <circle cx="20" cy="44" r="6.5" fill="#68401c" />
        <rect x="12" y="66" width="16" height="6" rx="2" fill="#1f2a33" />
        <path d="M15 72 v9 M20 72 v11 M25 72 v9" stroke="#68401c" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
    </div>
  );
}

/** Noren curtain end: woven stripes, stitched hem, shop emblem. */
function NorenEnd({ side }: { side: "left" | "right" }) {
  return (
    <svg
      viewBox="0 0 84 34"
      className={`absolute top-0 w-[54px] ${
        side === "left" ? "-left-2 sway-slow" : "-right-2 sway"
      }`}
      aria-hidden="true"
    >
      <rect x="0" y="0" width="84" height="34" fill="#2b6a94" />
      {Array.from({ length: 7 }, (_, i) => (
        <rect key={i} x={6 + i * 12} y="0" width="5" height="34" fill="#1f2a33" opacity="0.16" />
      ))}
      <rect x="0" y="0" width="84" height="5" fill="#1f2a33" opacity="0.28" />
      <line x1="3" y1="28" x2="81" y2="28" stroke="#fffaf0" strokeWidth="2" strokeDasharray="5 4" opacity="0.8" />
      <circle cx={side === "left" ? 58 : 26} cy="16" r="8" fill="#fffaf0" />
      <circle cx={side === "left" ? 58 : 26} cy="16" r="4" fill="#3f9fd8" />
      <path d="M28 34 v-9 M56 34 v-9" stroke="#fffaf0" strokeWidth="2.5" opacity="0.85" />
    </svg>
  );
}

/** Near layer over every screen; never intercepts a tap. */
function SceneForeground({
  flareKey,
  strong,
}: {
  flareKey: number;
  strong: boolean;
}) {
  return (
    <div
      className="pointer-events-none absolute inset-0 z-30 overflow-hidden opacity-45"
      aria-hidden="true"
    >
      <NorenEnd side="left" />
      <NorenEnd side="right" />
      <Lantern side="left" flareKey={flareKey} strong={strong} />
      <Lantern side="right" flareKey={flareKey} strong={strong} />
    </div>
  );
}

/** Wood planks with grain lines, seams and nails (flat SVG pattern). */
function WoodPanel() {
  return (
    <svg
      className="absolute inset-0 h-full w-full"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <rect width="100" height="100" fill="#8a5c2e" />
      <g stroke="#68401c" strokeWidth="1.6" opacity="0.55">
        <path d="M0 25 H100 M0 50 H100 M0 75 H100" />
      </g>
      <g fill="none" stroke="#68401c" strokeWidth="0.9" opacity="0.4">
        <path d="M2 12 q24 -4 48 0 t48 0" />
        <path d="M2 37 q24 4 48 0 t48 0" />
        <path d="M2 62 q24 -4 48 0 t48 0" />
        <path d="M2 88 q24 4 48 0 t48 0" />
        <path d="M14 18 q10 -3 22 0 M60 43 q12 -3 24 0 M20 69 q10 3 22 0" />
      </g>
      <g fill="#1f2a33" opacity="0.6">
        <circle cx="4" cy="4" r="1.7" />
        <circle cx="96" cy="4" r="1.7" />
        <circle cx="4" cy="96" r="1.7" />
        <circle cx="96" cy="96" r="1.7" />
        <circle cx="50" cy="4" r="1.7" />
        <circle cx="50" cy="96" r="1.7" />
      </g>
    </svg>
  );
}

/**
 * The stall counter the board stands on: thick wooden frame with
 * corner joints, a counter front with top thickness, legs, a hard
 * ground shadow and a flat pool of lantern light underneath.
 */
function StallFrame({
  children,
  fever = false,
  className = "",
  style,
}: {
  children: React.ReactNode;
  fever?: boolean;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div
      className={`relative ${fever ? "stall-fever" : ""} ${className}`}
      style={style}
    >
      <span className="light-pool" aria-hidden="true" />
      <div className="stall-frame relative overflow-hidden rounded-[12px] p-[4px]">
        <WoodPanel />
        {/* corner joints: darker blocks where frame timbers meet */}
        <span className="absolute left-0 top-0 h-[16px] w-[16px] bg-[var(--wood-dark)] opacity-45" aria-hidden="true" />
        <span className="absolute right-0 top-0 h-[16px] w-[16px] bg-[var(--wood-dark)] opacity-45" aria-hidden="true" />
        <span className="absolute bottom-0 left-0 h-[16px] w-[16px] bg-[var(--wood-dark)] opacity-45" aria-hidden="true" />
        <span className="absolute bottom-0 right-0 h-[16px] w-[16px] bg-[var(--wood-dark)] opacity-45" aria-hidden="true" />
        <div className="relative">{children}</div>
      </div>
      {/* counter front: the top slab's thickness, wider than the frame */}
      <div className="stall-counter relative -mx-1 h-2 overflow-hidden rounded-b-[12px]">
        <WoodPanel />
      </div>
      <div className="relative flex justify-between px-7" aria-hidden="true">
        <span className="block h-2 w-3 bg-[var(--wood-dark)]" />
        <span className="block h-2 w-3 bg-[var(--wood-dark)]" />
      </div>
    </div>
  );
}

function CountUp({ value, reduced }: { value: number; reduced: boolean }) {
  const [shown, setShown] = useState(reduced ? value : 0);
  useEffect(() => {
    if (reduced) {
      setShown(value);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - start) / 800));
      setShown(Math.round(value * (1 - (1 - t) * (1 - t))) + 0);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    const settle = window.setTimeout(() => setShown(value), 900);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(settle);
    };
  }, [value, reduced]);
  return <>{shown.toLocaleString("ja-JP")}</>;
}

// ---------------------------------------------------------------------------
// Game state
// ---------------------------------------------------------------------------

type Screen = "title" | "playing" | "result";

interface Feedback {
  kind: "correct" | "wrong";
  index: number;
  points: number;
  /** Cells whose marker ring just appeared (1, or 2 for gold). */
  newMarkerCells?: number[];
  /** Cell whose marker ring just broke on a wrong tap. */
  brokenMarkerCell?: number | null;
  gold?: boolean;
  /** Net marker change (less than added when the oldest is replaced). */
  markerDelta?: number;
  markerReplaced?: boolean;
}

type GameMode = "normal" | "daily";

interface HintBand {
  axis: "row" | "col";
  index: number;
}

interface RunStats {
  score: number;
  correct: number;
  maxLevel: number;
  maxCombo: number;
  avgFindMs: number;
  misses: QuestionType[];
  attempts: Record<QuestionType, number>;
  feverCount: number;
  levelHistory: number[];
  mode: GameMode;
  dateKey: string;
  hintsUsed: number;
  anomalyCleared: number;
  goldFound: number;
  maxMarkers: number;
  markersLeft: number;
}

interface RunState {
  score: number;
  combo: number;
  maxCombo: number;
  correct: number;
  level: number;
  maxLevel: number;
  misses: QuestionType[];
  attempts: Record<QuestionType, number>;
  findTimes: number[];
  bag: QuestionType[];
  question: Question;
  questionStart: number;
  endAt: number;
  remainingWhenPaused: number;
  pauseStartedAt: number;
  feverUntil: number;
  feverRemainingWhenPaused: number;
  feverCount: number;
  levelHistory: number[];
  easeNext: boolean;
  saved: boolean;
  mode: GameMode;
  dateKey: string;
  rng: () => number;
  hintsUsed: number;
  hintBand: HintBand | null;
  anomalyCount: number;
  anomalyCleared: number;
  markers: Marker[];
  maxMarkers: number;
  goldFound: number;
}

function freshRun(now: number, mode: GameMode, dateKey: string): RunState {
  // Daily mode draws every question from a date-seeded rng, so everyone
  // who plays today meets the same boards in the same order.
  const rng =
    mode === "daily" ? mulberry32(dailySeed(dateKey)) : Math.random;
  const bag = makeTypeBag(rng);
  const type = bag.shift() as QuestionType;
  return {
    score: 0,
    combo: 0,
    maxCombo: 0,
    correct: 0,
    level: 1,
    maxLevel: 1,
    misses: [],
    attempts: { color: 0, shape: 0, direction: 0 },
    findTimes: [],
    bag,
    question: generateQuestion(1, type, rng),
    questionStart: now,
    endAt: now + GAME_MS,
    remainingWhenPaused: GAME_MS,
    pauseStartedAt: 0,
    feverUntil: 0,
    feverRemainingWhenPaused: 0,
    feverCount: 0,
    levelHistory: [],
    easeNext: false,
    saved: false,
    mode,
    dateKey,
    rng,
    hintsUsed: 0,
    hintBand: null,
    anomalyCount: 0,
    anomalyCleared: 0,
    markers: [],
    maxMarkers: 0,
    goldFound: 0,
  };
}

/** 失敗理由：どの種類の違いだったかを言葉で伝える。 */
const WRONG_REASON: Record<QuestionType, string> = {
  color: "× 同じ絵。今回は色違い、○が正解",
  shape: "× 同じ絵。今回は形違い、○が正解",
  direction: "× 同じ絵。今回は向き違い、○が正解",
};

function dateLabel(dateKey: string): string {
  const [, m = "1", d = "1"] = dateKey.split("-");
  return `${Number(m)}/${Number(d)}`;
}

function vibrate(pattern: number | number[]) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // Haptics are a bonus; never break the game for them.
  }
}

export function App() {
  const isSelfTest =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).has("selftest");
  if (isSelfTest) return <SelfTestScreen />;
  return <Game />;
}

function SelfTestScreen() {
  const results = useMemo(() => runSelfTests(), []);
  const passed = results.filter((r) => r.pass).length;
  return (
    <main className="mx-auto max-w-xl px-4 py-8 text-[var(--text)]">
      <h1 className="text-xl font-bold">
        自己テスト {passed}/{results.length} PASS
      </h1>
      <ul className="mt-4 space-y-2">
        {results.map((r) => (
          <li
            key={r.name}
            className="rounded-[12px] bg-[var(--surface)] px-4 py-3 text-sm"
          >
            <span className={r.pass ? "text-[var(--accent)]" : "font-black"}>
              {r.pass ? "PASS" : "FAIL"}
            </span>{" "}
            {r.name}
            <span className="block text-[var(--dim)]">{r.detail}</span>
          </li>
        ))}
      </ul>
    </main>
  );
}

function Game() {
  const queryClient = useQueryClient();
  const stateQuery = useQuery({
    queryKey: ["game-state"],
    queryFn: () => api.getState({}),
  });

  const [screen, setScreen] = useState<Screen>("title");
  const [paused, setPaused] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
  const soundRef = useRef(true);
  const [question, setQuestion] = useState<Question | null>(null);
  const [questionId, setQuestionId] = useState(0);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [timeLeft, setTimeLeft] = useState(GAME_MS);
  const [hud, setHud] = useState({
    score: 0,
    combo: 0,
    level: 1,
    correct: 0,
    hintsUsed: 0,
    markers: [] as Marker[],
  });
  const [mode, setMode] = useState<GameMode>("normal");
  const [speech, setSpeech] = useState<{
    text: string;
    mood: AomaruMood;
  }>({ text: "違う1つ、見つけて！", mood: "normal" });
  const [hintBand, setHintBand] = useState<HintBand | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [feverMs, setFeverMs] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [bonusPop, setBonusPop] = useState<{ label: string; id: number } | null>(
    null,
  );
  const [result, setResult] = useState<RunStats | null>(null);
  const [isNewBest, setIsNewBest] = useState(false);
  const [isFirstRecord, setIsFirstRecord] = useState(false);
  const [previousBest, setPreviousBest] = useState(0);
  const [saveState, setSaveState] = useState<
    "idle" | "saving" | "saved" | "failed"
  >("idle");
  const [saveRetrying, setSaveRetrying] = useState(false);

  const runRef = useRef<RunState | null>(null);
  const screenRef = useRef<Screen>("title");
  const pausedRef = useRef(false);
  const feedbackRef = useRef<Feedback | null>(null);
  const advanceTimer = useRef<number | null>(null);
  const advanceDueAt = useRef(0);
  const advanceRemaining = useRef<number | null>(null);
  const bannerTimer = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);
  const bonusTimer = useRef<number | null>(null);
  const feverWasActive = useRef(false);
  const lastTickSecond = useRef(-1);
  // Pointers currently held on the board. A second finger landing while
  // the first is still down never judges, even if the question advances
  // in between (two-finger / long-press false taps).
  const activePointers = useRef<Set<number>>(new Set());
  // Brief grace after resuming from pause, so the second press of a
  // double-tap on 「つづける」 cannot judge the tile underneath it.
  const resumeGraceUntil = useRef(0);
  // Identifies the run whose result is on screen; a late save response
  // from a previous run must not mark the next run as saved/new-best.
  const saveToken = useRef(0);

  const reduced = useMemo(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    [],
  );

  const play = useCallback((fn: () => void) => {
    if (soundRef.current) fn();
  }, []);

  const showBanner = useCallback((text: string) => {
    setBanner(text);
    if (bannerTimer.current) window.clearTimeout(bannerTimer.current);
    bannerTimer.current = window.setTimeout(() => setBanner(null), 1100);
  }, []);

  const showToast = useCallback((text: string) => {
    setToast(text);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 1450);
  }, []);

  // Sync the saved sound setting once it loads.
  const serverSound = stateQuery.data?.soundOn;
  useEffect(() => {
    if (serverSound !== undefined) {
      setSoundOn(serverSound);
      soundRef.current = serverSound;
    }
  }, [serverSound]);

  const soundMutation = useMutation({
    mutationFn: (on: boolean) => api.setSound({ soundOn: on }),
    onError: (_error, on) => {
      // The setting did not save; put the toggle back so it never lies.
      if (soundRef.current === on) {
        soundRef.current = !on;
        setSoundOn(!on);
      }
    },
  });

  const toggleSound = useCallback(() => {
    const next = !soundRef.current;
    soundRef.current = next;
    setSoundOn(next);
    soundMutation.mutate(next);
    if (next) sfx.tap();
  }, [soundMutation]);

  const saveMutation = useMutation({
    mutationFn: ({ stats }: { stats: RunStats; token: number }) => {
      const tally = tallyMisses(stats.misses);
      return api.saveResult({
        score: stats.score,
        correct: stats.correct,
        maxLevel: stats.maxLevel,
        maxCombo: stats.maxCombo,
        avgFindMs: stats.avgFindMs,
        missColor: tally.color,
        missShape: tally.shape,
        missDirection: tally.direction,
      });
    },
    onSuccess: ({ isNewBest: nb }, { token }) => {
      void queryClient.invalidateQueries({ queryKey: ["game-state"] });
      if (token !== saveToken.current) return;
      if (nb) setIsNewBest(true);
      setSaveRetrying(false);
      setSaveState("saved");
    },
    onError: (_error, { token }) => {
      if (token === saveToken.current) {
        setSaveRetrying(false);
        setSaveState("failed");
      }
    },
  });
  const saveRef = useRef(saveMutation.mutate);
  saveRef.current = saveMutation.mutate;

  const retrySave = useCallback(() => {
    if (!result || saveState !== "failed") return;
    setSaveRetrying(true);
    setSaveState("saving");
    saveRef.current({ stats: result, token: saveToken.current });
  }, [result, saveState]);

  const syncHud = useCallback(() => {
    const run = runRef.current;
    if (!run) return;
    setHud({
      score: run.score,
      combo: run.combo,
      level: run.level,
      correct: run.correct,
      hintsUsed: run.hintsUsed,
      markers: [...run.markers],
    });
  }, []);

  const finish = useCallback(() => {
    const run = runRef.current;
    if (!run || screenRef.current !== "playing") return;
    if (advanceTimer.current) window.clearTimeout(advanceTimer.current);
    advanceTimer.current = null;
    advanceRemaining.current = null;
    screenRef.current = "result";
    setScreen("result");
    setFeedback(null);
    feedbackRef.current = null;
    setTimeLeft(0);
    const avgFindMs =
      run.findTimes.length > 0
        ? Math.round(
            run.findTimes.reduce((a, b) => a + b, 0) / run.findTimes.length,
          )
        : 0;
    const stats: RunStats = {
      score: run.score,
      correct: run.correct,
      maxLevel: run.maxLevel,
      maxCombo: run.maxCombo,
      avgFindMs,
      misses: [...run.misses],
      attempts: { ...run.attempts },
      feverCount: run.feverCount,
      levelHistory: [...run.levelHistory],
      mode: run.mode,
      dateKey: run.dateKey,
      hintsUsed: run.hintsUsed,
      anomalyCleared: run.anomalyCleared,
      goldFound: run.goldFound,
      maxMarkers: run.maxMarkers,
      markersLeft: run.markers.length,
    };
    setFeverMs(0);
    feverWasActive.current = false;
    setResult(stats);
    play(() => sfx.finish());
    if (!run.saved) {
      run.saved = true;
      saveToken.current += 1;
      setSaveRetrying(false);
      setSaveState("saving");
      saveRef.current({ stats, token: saveToken.current });
    }
  }, [play]);

  const scheduleAdvance = useCallback((ms: number) => {
    if (advanceTimer.current) window.clearTimeout(advanceTimer.current);
    advanceRemaining.current = null;
    advanceDueAt.current = performance.now() + ms;
    advanceTimer.current = window.setTimeout(() => {
      advanceTimer.current = null;
      nextQuestionRef.current();
    }, ms);
  }, []);
  const nextQuestionRef = useRef<() => void>(() => {});

  const nextQuestion = useCallback(() => {
    const run = runRef.current;
    if (!run || screenRef.current !== "playing") return;
    if (pausedRef.current) {
      // Paused mid-feedback: hold the advance until resume re-arms it.
      advanceRemaining.current = 0;
      return;
    }
    if (performance.now() >= run.endAt) {
      finish();
      return;
    }
    if (run.bag.length === 0) run.bag = makeTypeBag(run.rng);
    const type = run.bag.shift() as QuestionType;
    run.level = levelForCorrect(run.correct);
    run.maxLevel = Math.max(run.maxLevel, run.level);
    const anomaly = anomalyDue(
      run.correct,
      run.anomalyCount,
      // Daily board must be identical for everyone: anomaly timing is
      // decided by correct count alone, never by play speed.
      run.mode === "daily"
        ? GAME_MS
        : Math.max(0, run.endAt - performance.now()),
    );
    const gold = isGoldDue(run.correct);
    run.question = generateQuestion(run.level, type, run.rng, {
      ease: run.easeNext,
      anomaly,
      gold,
      // Marked cells are safe: the odd tile never appears on a ring.
      excludeCells: markerCells(run.markers, gridForLevel(run.level)),
    });
    run.easeNext = false;
    run.hintBand = null;
    setHintBand(null);
    if (anomaly) {
      run.anomalyCount += 1;
      showToast(`異変！${ANOMALY_LABEL[anomaly]} ×2`);
      setSpeech({
        text:
          anomaly === "moving"
            ? "ゆれてる！？でも×2！"
            : "色が変わる…！×2だよ",
        mood: "surprised",
      });
      play(() => sfx.anomaly());
      vibrate([20, 30, 20]);
    } else if (gold) {
      showToast("金の間違い！+3秒＆目印2個");
      setSpeech({ text: "金だ！タップで+3秒", mood: "surprised" });
      play(() => sfx.gold());
      vibrate([15, 25, 15]);
    }
    run.questionStart = performance.now();
    setQuestion(run.question);
    setQuestionId((id) => id + 1);
    setFeedback(null);
    feedbackRef.current = null;
    syncHud();
  }, [finish, syncHud, showToast, play]);
  nextQuestionRef.current = nextQuestion;

  const startGame = useCallback(
    (useMode?: GameMode) => {
      const now = performance.now();
      const runMode = useMode ?? mode;
      const dateKey = todayKeyJst();
    const prevBest = stateQuery.data?.bestScore ?? 0;
    setPreviousBest(prevBest);
    setIsFirstRecord(prevBest === 0);
    setIsNewBest(false);
    setFeverMs(0);
    setBanner(null);
    setToast(null);
    setBonusPop(null);
    feverWasActive.current = false;
    saveToken.current += 1; // a previous run's late save reply is now stale
    setSaveRetrying(false);
    setSaveState("idle");
    activePointers.current.clear();
    resumeGraceUntil.current = 0;
    setResult(null);
    if (advanceTimer.current) window.clearTimeout(advanceTimer.current);
    advanceTimer.current = null;
    advanceRemaining.current = null;
      runRef.current = freshRun(now, runMode, dateKey);
      setHintBand(null);
      setSpeech({
        text:
          runMode === "daily"
            ? `今日はみんな同じ盤面（${dateLabel(dateKey)}）`
            : "違う1つ、見つけて！目印を残そう",
        mood: "normal",
      });
    lastTickSecond.current = -1;
    screenRef.current = "playing";
    pausedRef.current = false;
    setPaused(false);
    setScreen("playing");
    setQuestion(runRef.current.question);
    setQuestionId((id) => id + 1);
    setFeedback(null);
    feedbackRef.current = null;
    setTimeLeft(GAME_MS);
    syncHud();
      play(() => sfx.start());
    },
    [play, stateQuery.data?.bestScore, syncHud, mode],
  );

  const tapTile = useCallback(
    (index: number, pointerId?: number) => {
      const now = performance.now();
      if (pointerId !== undefined) {
        // Register every board press, judged or not: while any finger is
        // still down, another finger's press never judges. This covers
        // two-finger taps and a finger held through the next question.
        const alreadyDown = activePointers.current.size > 0;
        activePointers.current.add(pointerId);
        if (alreadyDown) return;
      }
      const run = runRef.current;
      if (!run || screenRef.current !== "playing" || pausedRef.current) return;
      if (now < resumeGraceUntil.current) return;
      if (feedbackRef.current) return; // one judgement per question
      const q = run.question;
      run.attempts[q.type] += 1;
      run.levelHistory.push(run.level);

      if (index === q.oddIndex) {
        const elapsed = now - run.questionStart;
        const wasFever = isFeverActive(run.feverUntil, now);
        run.combo += 1;
        run.maxCombo = Math.max(run.maxCombo, run.combo);
        run.correct += 1;
        run.findTimes.push(elapsed);
        const points = pointsFor(
          elapsed,
          run.combo,
          wasFever,
          q.anomaly !== null,
        );
        run.score += points;
        // The found cell keeps a gold marker ring for later questions;
        // a gold find leaves a second ring on a spread-out safe cell.
        const newMarkerCells = [index];
        let added = [markerForCell(index, q.grid)];
        if (q.gold) {
          run.goldFound += 1;
          const second = secondMarkerCell(index, run.markers, q.grid, run.rng);
          if (second !== null) {
            newMarkerCells.push(second);
            added = [...added, markerForCell(second, q.grid)];
          }
        }
        const markersBefore = run.markers.length;
        run.markers = addMarkers(run.markers, added, q.grid);
        run.maxMarkers = Math.max(run.maxMarkers, run.markers.length);
        const markerDelta = run.markers.length - markersBefore;
        const markerReplaced = added.length > markerDelta;
        if (q.anomaly) run.anomalyCleared += 1;
        if (q.gold) {
          setSpeech({ text: "金！+3秒、目印2個", mood: "happy" });
        } else if (markersBefore === 0) {
          setSpeech({ text: "目印が残った！そこには出ない", mood: "happy" });
        } else if (run.markers.length >= MARKER_MAX && markersBefore >= MARKER_MAX) {
          setSpeech({ text: "目印5個！古い順に入れ替え", mood: "happy" });
        } else if (q.anomaly) {
          setSpeech({ text: "異変突破！", mood: "happy" });
        } else if (run.combo === 5) {
          setSpeech({ text: "いい目！その調子", mood: "happy" });
        } else if (run.combo === 12) {
          setSpeech({ text: "速い…！すごい", mood: "surprised" });
        } else if (speech.mood === "dizzy") {
          setSpeech({ text: "取り返した！", mood: "happy" });
        }
        const fb: Feedback = {
          kind: "correct",
          index,
          points,
          newMarkerCells,
          gold: q.gold,
          markerDelta,
          markerReplaced,
        };
        feedbackRef.current = fb;
        setFeedback(fb);
        play(() => sfx.correct(run.combo));
        if (q.gold) {
          play(() => sfx.gold());
          vibrate([20, 30, 20, 30, 50]);
        } else {
          vibrate(12);
        }

        // Fever starts (or refreshes) at every 8-combo milestone.
        const feverStarted = shouldStartFever(run.combo);
        if (feverStarted) {
          run.feverUntil = now + FEVER_MS;
          run.feverCount += 1;
          feverWasActive.current = true;
          setFeverMs(FEVER_MS);
          play(() => sfx.fever());
          vibrate([30, 40, 30]);
        }

        // Every 10 correct answers +3s; a gold find also +3s. Applied
        // together, capped at 60 remaining.
        const bonus =
          timeBonusForCorrect(run.correct) +
          (q.gold ? GOLD_TIME_BONUS_MS : 0);
        if (bonus > 0) {
          const applied = applyTimeBonus(run.endAt, now, bonus);
          run.endAt = applied.endAt;
          setTimeLeft(Math.max(0, run.endAt - now));
          const label =
            applied.addedMs >= bonus
              ? `+${bonus / 1000}秒`
              : applied.addedMs > 0
                ? `+${(applied.addedMs / 1000).toFixed(1)}秒`
                : "時間MAX";
          setBonusPop({ label, id: run.correct });
          if (bonusTimer.current) window.clearTimeout(bonusTimer.current);
          bonusTimer.current = window.setTimeout(() => setBonusPop(null), 1200);
          play(() => sfx.timeBonus());
        }

        const newLevel = levelForCorrect(run.correct);
        const leveledUp = newLevel > run.level;
        if (leveledUp) {
          run.level = newLevel;
          run.easeNext = true; // first question of the new level is eased
          play(() => sfx.levelUp());
        }
        if (q.gold) {
          showBanner(
            markerReplaced
              ? "金！+3秒・目印入れ替え"
              : `金！+3秒・目印+${GOLD_MARKERS}`,
          );
        } else if (feverStarted && leveledUp) {
          showBanner(`Lv${newLevel}＆フィーバー！`);
        } else if (feverStarted) {
          showBanner("フィーバー！×2");
        } else if (leveledUp) {
          showBanner(`Lv${newLevel}！`);
        }
        syncHud();
        // Gold gets a longer beat so both rings landing can be seen.
        scheduleAdvance(q.gold ? 650 : 340);
      } else {
        run.misses.push(q.type);
        const hadFever = isFeverActive(run.feverUntil, now);
        run.combo = 0;
        run.feverUntil = 0;
        feverWasActive.current = false;
        setFeverMs(0);
        run.endAt -= WRONG_PENALTY_MS;
        // A wrong tap breaks one marker (the stepped-on ring, else the
        // oldest): the safe area shrinks back.
        const loss = loseMarkerOnWrong(run.markers, index, q.grid);
        run.markers = loss.markers;
        const fb: Feedback = {
          kind: "wrong",
          index,
          points: 0,
          brokenMarkerCell: loss.removedCell,
        };
        feedbackRef.current = fb;
        setFeedback(fb);
        setTimeLeft(Math.max(0, run.endAt - now));
        play(() => sfx.wrong());
        if (loss.removedCell !== null) play(() => sfx.markerBreak());
        vibrate([40, 30, 40]);
        setSpeech({
          text:
            loss.removedCell !== null
              ? `${WRONG_REASON[q.type]}。目印が1つ消えた`
              : hadFever
                ? `${WRONG_REASON[q.type]}。フィーバー消滅`
                : WRONG_REASON[q.type],
          mood: "dizzy",
        });
        if (hadFever) showToast("フィーバー終了");
        syncHud();
        // Keep the correct tile revealed a beat longer so it can be learned.
        scheduleAdvance(900);
      }
    },
    [scheduleAdvance, play, showBanner, showToast, syncHud, speech.mood],
  );

  /**
   * Buy a hint with score: reveals the row (1st/3rd) or column (2nd)
   * band holding the odd tile. Costs escalate, max three per run, one
   * per question, and only when the score can pay — the risk is real.
   */
  const useHint = useCallback(() => {
    const run = runRef.current;
    if (!run || screenRef.current !== "playing" || pausedRef.current) return;
    if (feedbackRef.current || run.hintBand) return;
    const cost = hintCost(run.hintsUsed);
    if (cost === null) {
      setSpeech({ text: "ヒント売り切れ！", mood: "surprised" });
      return;
    }
    if (run.score < cost) {
      setSpeech({
        text: `ヒントは${cost}点から！`,
        mood: "surprised",
      });
      play(() => sfx.wrong());
      return;
    }
    run.score -= cost;
    const axis: HintBand["axis"] = run.hintsUsed % 2 === 0 ? "row" : "col";
    run.hintsUsed += 1;
    const q = run.question;
    const band: HintBand = {
      axis,
      index:
        axis === "row"
          ? Math.floor(q.oddIndex / q.grid)
          : q.oddIndex % q.grid,
    };
    run.hintBand = band;
    setHintBand(band);
    setSpeech({
      text: `光る${axis === "row" ? "横" : "縦"}の列！（−${cost}点）`,
      mood: "happy",
    });
    play(() => sfx.hint());
    vibrate(15);
    syncHud();
  }, [play, syncHud]);

  // Countdown.
  useEffect(() => {
    if (screen !== "playing") return;
    const id = window.setInterval(() => {
      const run = runRef.current;
      if (!run || pausedRef.current) return;
      const now = performance.now();
      const remaining = run.endAt - now;
      setTimeLeft(Math.max(0, remaining));
      // Fever countdown and its ending cue.
      const feverLeft = Math.max(0, run.feverUntil - now);
      setFeverMs(feverLeft);
      if (feverWasActive.current && feverLeft <= 0) {
        feverWasActive.current = false;
        if (remaining > 0) {
          showToast("フィーバー終了");
          play(() => sfx.feverEnd());
        }
      }
      const whole = Math.ceil(remaining / 1000);
      if (whole > 10) lastTickSecond.current = -1;
      if (whole <= 10 && whole >= 1 && whole !== lastTickSecond.current) {
        lastTickSecond.current = whole;
        play(() => sfx.countdown(whole));
      }
      if (remaining <= 0) finish();
    }, 40);
    return () => window.clearInterval(id);
  }, [screen, finish, play, showToast]);

  const setPausedBoth = useCallback((value: boolean) => {
    const run = runRef.current;
    if (!run || screenRef.current !== "playing") return;
    if (value && !pausedRef.current) {
      const now = performance.now();
      if (advanceTimer.current) {
        // Freeze the feedback -> next-question advance too, so the
        // question cannot change behind the pause cover.
        window.clearTimeout(advanceTimer.current);
        advanceTimer.current = null;
        advanceRemaining.current = Math.max(0, advanceDueAt.current - now);
      }
      run.remainingWhenPaused = Math.max(0, run.endAt - now);
      run.feverRemainingWhenPaused = Math.max(0, run.feverUntil - now);
      run.pauseStartedAt = now;
    } else if (!value && pausedRef.current) {
      const now = performance.now();
      resumeGraceUntil.current = now + 250;
      run.endAt = now + run.remainingWhenPaused;
      if (run.feverRemainingWhenPaused > 0) {
        run.feverUntil = now + run.feverRemainingWhenPaused;
      }
      run.questionStart += now - run.pauseStartedAt;
      if (advanceRemaining.current !== null) {
        const ms = advanceRemaining.current;
        advanceRemaining.current = null;
        advanceDueAt.current = now + ms;
        advanceTimer.current = window.setTimeout(() => {
          advanceTimer.current = null;
          nextQuestionRef.current();
        }, ms);
      }
    }
    pausedRef.current = value;
    setPaused(value);
  }, []);

  // Keyboard: Esc toggles pause; Enter starts/retries when no control
  // has focus (a focused button keeps its native Enter/Space behavior).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && screenRef.current === "playing") {
        e.preventDefault();
        setPausedBoth(!pausedRef.current);
      } else if (
        e.key === "Enter" &&
        e.target === document.body &&
        screenRef.current !== "playing"
      ) {
        e.preventDefault();
        startGame();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setPausedBoth, startGame]);

  // Auto-pause whenever the game leaves the foreground: tab hidden,
  // app switched away (pagehide), or the window/iframe losing focus.
  // The countdown is deadline-based, so pausing here is what stops the
  // timer from silently running on in the background.
  useEffect(() => {
    const pause = () => setPausedBoth(true);
    const onVisibility = () => {
      if (document.hidden) pause();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", pause);
    window.addEventListener("blur", pause);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("blur", pause);
    };
  }, [setPausedBoth]);

  // A held board pointer stops blocking other fingers once it lifts,
  // wherever it lifts (including off-board and cancelled touches).
  useEffect(() => {
    const release = (e: PointerEvent) => {
      activePointers.current.delete(e.pointerId);
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, []);

  useEffect(
    () => () => {
      if (advanceTimer.current) window.clearTimeout(advanceTimer.current);
      if (bannerTimer.current) window.clearTimeout(bannerTimer.current);
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
      if (bonusTimer.current) window.clearTimeout(bonusTimer.current);
    },
    [],
  );

  const quitToTitle = useCallback(() => {
    if (advanceTimer.current) window.clearTimeout(advanceTimer.current);
    advanceTimer.current = null;
    advanceRemaining.current = null;
    screenRef.current = "title";
    pausedRef.current = false;
    setPaused(false);
    setScreen("title");
    setFeedback(null);
    feedbackRef.current = null;
    void queryClient.invalidateQueries({ queryKey: ["game-state"] });
  }, [queryClient]);

  const bestScore = Math.max(
    stateQuery.data?.bestScore ?? 0,
    result?.score ?? 0,
  );

  return (
    <OneScreen maxWidth="34rem" className="game-root relative isolate bg-[var(--bg)]">
      <SceneBackdrop />
      {screen !== "playing" && (
        <SceneForeground flareKey={0} strong={false} />
      )}
      {screen === "title" && (
        <TitleScreen
          bestScore={stateQuery.data?.bestScore ?? 0}
          playCount={stateQuery.data?.playCount ?? 0}
          history={stateQuery.data?.history ?? []}
          soundOn={soundOn}
          onToggleSound={toggleSound}
          mode={mode}
          onModeChange={setMode}
          onStart={() => startGame()}
        />
      )}
      {screen === "playing" && question && (
        <>
          <header className="relative z-10 shrink-0 pt-2">
            {/* 主役は盤面。HUDは「のこり秒」と「点」だけを大きく出す。 */}
            <div className="flex items-stretch gap-2">
              <div className={`min-w-0 flex-1 rounded-[12px] border-[3px] px-3 py-1 ${timeLeft <= 10_000 ? "border-[var(--coral)] bg-[var(--surface)]" : "border-[var(--border)] bg-[var(--surface)]"}`}>
                <p className={`hud-time font-black leading-none tabular-nums ${timeLeft <= 10_000 ? "urgent text-[var(--coral)]" : ""}`}>
                  {Math.ceil(timeLeft / 1000)}<span className="ml-1 text-base">秒</span>
                </p>
              </div>
              <div className="min-w-0 flex-1 rounded-[12px] border-[3px] border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-right">
                <p className="hud-score truncate font-black leading-none tabular-nums">
                  {hud.score.toLocaleString("ja-JP")}<span className="ml-1 text-base">点</span>
                </p>
              </div>
              <div className="flex shrink-0 flex-col gap-1">
                <button type="button" onClick={() => setPausedBoth(!paused)} aria-label={paused ? "再開する" : "一時停止する"} aria-pressed={paused} className="flex h-11 w-11 items-center justify-center rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] active:scale-95">
                  <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden="true">{paused ? <path d="M7 4.5v15l13-7.5z" /> : <><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></>}</svg>
                </button>
                <SoundButton soundOn={soundOn} onToggle={toggleSound} />
              </div>
            </div>
            <div className="relative mt-2 flex items-center gap-3">
              <div className="time-track h-3 min-w-0 flex-1 overflow-hidden rounded-[12px] border-[2px] border-[var(--border)] bg-[var(--surface-2)]" role="progressbar" aria-label={feverMs > 0 ? "残り時間（フィーバー中・得点2倍）" : "残り時間"} aria-valuemin={0} aria-valuemax={60} aria-valuenow={Math.ceil(timeLeft / 1000)}>
                <div className={`h-full rounded-[12px] transition-[width] duration-100 ease-linear ${feverMs > 0 ? "fever-bar" : timeLeft <= 10_000 ? "urgent bg-[var(--coral)]" : "bg-[var(--accent)]"}`} style={{ width: `${Math.min(100, (timeLeft / GAME_MS) * 100)}%` }} />
              </div>
              {bonusPop && <span key={bonusPop.id} className="bonus-pop score-pop pointer-events-none absolute -top-1 right-2 z-10 rounded-[12px] bg-[var(--accent)] px-2 py-1 text-sm font-black text-[var(--on-accent)]" aria-hidden="true">{bonusPop.label}</span>}
              <p className="flex shrink-0 items-center gap-2 whitespace-nowrap text-sm font-bold leading-[1.5] text-[var(--dim)]"><span>○{hud.correct}・{hud.combo}コンボ・Lv{hud.level}</span><MarkerPips count={hud.markers.length} /></p>
            </div>
            {/* 次に何をすればいいか、常に見える1行。色だけでなく○×と文字で伝える。 */}
            <div className="mt-2 flex min-h-9 items-center justify-center rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-3 py-1" aria-live="polite">
              {feedback?.kind === "correct" ? (
                <p className="text-center text-base font-black leading-[1.5]">{feedback.gold ? `金！○ +${feedback.points}点 +3秒 ${feedback.markerReplaced ? "目印入れ替え" : `目印+${feedback.markerDelta ?? GOLD_MARKERS}`}` : `○ +${feedback.points}点 ${feedback.markerReplaced ? "目印入れ替え" : "目印+1"}`}</p>
              ) : feedback?.kind === "wrong" ? (
                <p className="text-center text-base font-black leading-[1.5] text-[var(--coral)]">{feedback.brokenMarkerCell != null ? "× 同じ絵 −2秒 目印−1。正解は○" : "× 同じ絵 −2秒。正解は○"}</p>
              ) : banner !== null ? (
                <p className="banner-in text-center text-base font-black leading-[1.5]">{banner}</p>
              ) : toast !== null ? (
                <p className="toast-in text-center text-base font-black leading-[1.5]">{toast}</p>
              ) : feverMs > 0 ? (
                <p className="text-center text-base font-black leading-[1.5]">フィーバー ×2（あと{(feverMs / 1000).toFixed(1)}秒）</p>
              ) : question.gold ? (
                <p className="text-center text-base font-black leading-[1.5]">金の間違い！+3秒＆目印2個</p>
              ) : question.anomaly ? (
                <p className="text-center text-base font-black leading-[1.5]">異変：{ANOMALY_LABEL[question.anomaly]} ×2</p>
              ) : hintBand ? (
                <p className="text-center text-base font-black leading-[1.5]">光る列の中！</p>
              ) : (
                <p className="text-center text-base font-black leading-[1.5]">違う1つをタップ！</p>
              )}
            </div>
          </header>

          {/* Board is centered both axes in the fill area, so a small
              3x3 board sits in the middle instead of hugging the top
              with all the empty space below it. */}
          <OneScreen.Fill className="stage-fill relative z-10 flex items-center justify-center py-2">
            <div
              className={`flex items-center justify-center ${
                paused ? "board-paused pointer-events-none" : ""
              }`}
              aria-hidden={paused || undefined}
            >
              <StallFrame fever={feverMs > 0}>
                <Board
                  question={question}
                  questionId={questionId}
                  feedback={feedback}
                  markers={hud.markers}
                  reduced={reduced}
                  fever={feverMs > 0}
                  strong={feverMs > 0 || hud.combo >= 5}
                  hintBand={hintBand}
                  disabled={paused}
                  onTap={tapTile}
                />
              </StallFrame>
            </div>
            {paused && (
              // Nearly opaque cover + backdrop blur over an already
              // blurred board: the odd tile cannot be searched for
              // while paused.
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 rounded-[12px] bg-[rgba(31,42,51,0.96)] backdrop-blur-md">
                <p className="text-3xl font-black text-[var(--bg)]">一時停止中</p>
                <button
                  type="button"
                  onClick={() => setPausedBoth(false)}
                  className="rounded-[12px] bg-[var(--accent)] px-8 py-3 text-xl font-black text-[var(--on-accent)] active:scale-95"
                >
                  つづける
                </button>
                <button
                  type="button"
                  onClick={quitToTitle}
                  className="rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-8 py-3 text-lg font-black active:scale-95"
                >
                  タイトルへ戻る
                </button>
              </div>
            )}
          </OneScreen.Fill>
          <div className="stage-footer relative z-10">
            {/* Re-keyed per reaction so the hop / head-tilt replays. */}
            <Aomaru
              key={`${speech.mood}:${speech.text}:${hud.correct}:${hud.combo}`}
              mood={speech.mood}
              size={52}
              bob={!reduced}
            />
            <p
              className="min-w-0 flex-1 rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base font-black leading-[1.6]"
              aria-live="polite"
            >
              {speech.text}
            </p>
            {(() => {
              const cost = hintCost(hud.hintsUsed);
              const afford = cost !== null && hud.score >= cost;
              return (
                <button
                  type="button"
                  onClick={useHint}
                  disabled={paused || cost === null || hintBand !== null}
                  aria-label={
                    cost === null
                      ? "ヒントは売り切れ"
                      : `ヒントを${cost}点で買う（残り${HINT_MAX - hud.hintsUsed}回）`
                  }
                  className={`h-14 shrink-0 rounded-[12px] px-3 text-center font-black leading-[1.5] active:scale-95 disabled:opacity-45 ${
                    afford
                      ? "border-[3px] border-[var(--accent)] bg-[var(--surface)] text-[var(--text)]"
                      : "border-2 border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
                  }`}
                >
                  <span className="block text-base">ヒント</span>
                  <span className="block text-xs tabular-nums">
                    {cost === null
                      ? "売り切れ"
                      : hintBand
                        ? "使用中"
                        : `−${cost}点・残${HINT_MAX - hud.hintsUsed}`}
                  </span>
                </button>
              );
            })()}
          </div>
        </>
      )}
      {screen === "result" && result && (
        <ResultScreen
          stats={result}
          bestScore={bestScore}
          previousBest={previousBest}
          isNewBest={isNewBest}
          isFirstRecord={isFirstRecord}
          saveState={saveState}
          saveRetrying={saveRetrying}
          onRetrySave={retrySave}
          reduced={reduced}
          soundOn={soundOn}
          onToggleSound={toggleSound}
          onRetry={() => startGame(result.mode)}
          onTitle={quitToTitle}
        />
      )}
    </OneScreen>
  );
}

// ---------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------

function Board({
  question,
  questionId,
  feedback,
  markers,
  reduced,
  fever,
  strong,
  hintBand,
  disabled,
  onTap,
}: {
  question: Question;
  questionId: number;
  feedback: Feedback | null;
  markers: Marker[];
  reduced: boolean;
  fever: boolean;
  strong: boolean;
  hintBand: HintBand | null;
  disabled: boolean;
  onTap: (index: number, pointerId?: number) => void;
}) {
  const { grid, tiles, oddIndex } = question;
  const markedCells = markerCells(markers, grid);
  const oldestCell =
    markers.length > 0 ? markerCell(markers[0] as Marker, grid) : -1;
  const boardRef = useRef<HTMLDivElement>(null);
  const onBoardKeyDown = (e: React.KeyboardEvent) => {
    const delta =
      e.key === "ArrowRight"
        ? 1
        : e.key === "ArrowLeft"
          ? -1
          : e.key === "ArrowDown"
            ? grid
            : e.key === "ArrowUp"
              ? -grid
              : 0;
    if (delta === 0) return;
    const active = document.activeElement as HTMLElement | null;
    const current = Number(active?.dataset.tileIndex);
    if (!Number.isInteger(current)) return;
    e.preventDefault();
    const next = Math.min(tiles.length - 1, Math.max(0, current + delta));
    boardRef.current
      ?.querySelector<HTMLElement>(`[data-tile-index="${next}"]`)
      ?.focus();
  };
  const onBoardPointerDown = (e: React.PointerEvent) => {
    // Judge on touch-down (pointerdown), mapped from board coordinates
    // so taps landing in the 4px gaps or padding still hit the nearest
    // tile instead of being dropped. Right/middle buttons never judge;
    // a finger sliding off afterwards cannot un-judge or re-judge.
    if (disabled || e.button !== 0) return;
    const rect = boardRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    const col = Math.min(
      grid - 1,
      Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * grid)),
    );
    const row = Math.min(
      grid - 1,
      Math.max(0, Math.floor(((e.clientY - rect.top) / rect.height) * grid)),
    );
    onTap(row * grid + col, e.pointerId);
  };
  return (
    <div
      ref={boardRef}
      onKeyDown={onBoardKeyDown}
      onPointerDown={onBoardPointerDown}
      onContextMenu={(e) => e.preventDefault()}
      className={`board-size relative overflow-hidden rounded-[12px] border-[3px] border-[var(--border)] bg-[var(--board)] p-1 ${
        fever ? "fever-board" : ""
      }`}
    >
      <div
        className={`grid h-full gap-1 ${
          question.anomaly === "colorShift" && !reduced ? "anomaly-hue" : ""
        }`}
        style={{
          gridTemplateColumns: `repeat(${grid}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${grid}, minmax(0, 1fr))`,
        }}
      >
        {tiles.map((tile, i) => {
          const isOdd = i === oddIndex;
          const isTapped = feedback?.index === i;
          const showCorrectPop = feedback?.kind === "correct" && isOdd;
          const showReveal = feedback?.kind === "wrong" && isOdd;
          const showWrong = feedback?.kind === "wrong" && isTapped;
          // Ripple: neighbors of a correct tap bounce a beat later.
          const dist =
            feedback?.kind === "correct"
              ? Math.abs((i % grid) - (feedback.index % grid)) +
                Math.abs(Math.floor(i / grid) - Math.floor(feedback.index / grid))
              : 99;
          const showWave = !reduced && dist >= 1 && dist <= 2;
          const inHintBand =
            hintBand !== null &&
            (hintBand.axis === "row"
              ? Math.floor(i / grid) === hintBand.index
              : i % grid === hintBand.index);
          const isMarked = markedCells.includes(i);
          const isGoldTile = question.gold && isOdd;
          const isNewMarker =
            feedback?.kind === "correct" &&
            (feedback.newMarkerCells?.includes(i) ?? false);
          const isBrokenMarker =
            feedback?.kind === "wrong" && feedback.brokenMarkerCell === i;
          return (
            <button
              key={i}
              type="button"
              disabled={disabled}
              data-tile-index={i}
              aria-label={
                isGoldTile
                  ? `金のタイル ${i + 1}`
                  : isMarked
                    ? `タイル ${i + 1}（目印あり）`
                    : `タイル ${i + 1}`
              }
              onClick={(e) => {
                // Pointer taps already judged on pointerdown; only a
                // keyboard-generated click (detail 0) judges here.
                if (e.detail === 0) onTap(i);
              }}
              className={`tile-btn relative flex h-full min-h-0 w-full min-w-0 items-center justify-center overflow-hidden rounded-[12px] bg-[var(--tile)] ${
                showCorrectPop ? "pop-correct z-10 ring-4 ring-[var(--yellow)]" : ""
              } ${showReveal ? "pop-correct z-10 ring-pulse" : ""} ${
                showWrong ? "shake-x" : ""
              } ${showWave ? "wave-neighbor" : ""} ${
                inHintBand ? "hint-band" : ""
              }`}
              style={{
                animationDelay:
                  !reduced && showWave ? `${dist * 55}ms` : "0ms",
              }}
            >
              <span
                key={questionId}
                className="tile-in flex h-full w-full items-center justify-center"
                style={{
                  animationDelay: reduced
                    ? "0ms"
                    : `${Math.min(i * 10, 160)}ms`,
                }}
              >
                <span
                  className={`flex h-full w-full items-center justify-center ${
                    question.anomaly === "moving" && !reduced
                      ? "anomaly-sway"
                      : ""
                  }`}
                  style={{
                    animationDelay: `${((i % grid) + Math.floor(i / grid)) * 90}ms`,
                  }}
                >
                  <TileSvg tile={tile} gold={isGoldTile} />
                </span>
              </span>
              {isGoldTile && !feedback && (
                <span
                  className={`absolute inset-[3%] z-[4] rounded-full border-4 border-[var(--yellow)] ${reduced ? "" : "gold-halo"}`}
                  aria-hidden="true"
                />
              )}
              {isMarked && (
                <MarkerRing
                  oldest={i === oldestCell && markers.length >= MARKER_MAX}
                  pop={isNewMarker && !reduced}
                />
              )}
              {isBrokenMarker && <MarkerRing broken />}
              {showWrong && (
                <svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full" aria-hidden="true">
                  <line x1="22" y1="22" x2="78" y2="78" stroke="#c23a36" strokeWidth="11" strokeLinecap="round" />
                  <line x1="78" y1="22" x2="22" y2="78" stroke="#c23a36" strokeWidth="11" strokeLinecap="round" />
                </svg>
              )}
              {(showCorrectPop || showReveal) && (
                <span className="absolute right-1 top-1 z-10 flex h-8 w-8 items-center justify-center rounded-full border-[3px] border-[var(--text)] bg-[var(--yellow)]" aria-hidden="true"><svg viewBox="0 0 24 24" className="h-5 w-5"><circle cx="12" cy="12" r="7" fill="none" stroke="#1f2a33" strokeWidth="3.5" /></svg></span>
              )}
            </button>
          );
        })}
      </div>
      {feedback?.kind === "correct" && !reduced && (
        <ConfettiBurst
          key={`burst-${questionId}`}
          seed={questionId}
          strong={strong}
          leftPct={((feedback.index % grid) + 0.5) * (100 / grid)}
          topPct={(Math.floor(feedback.index / grid) + 0.5) * (100 / grid)}
        />
      )}
      {feedback?.kind === "correct" && (
        <span
          key={questionId}
          className="float-up score-pop pointer-events-none absolute z-20 rounded-[12px] bg-[var(--accent)] px-3 py-1 text-base font-black leading-[1.5] text-[var(--on-accent)]"
          style={{
            left: `${Math.min(86, Math.max(14, ((feedback.index % grid) + 0.5) * (100 / grid)))}%`,
            top: `max(2.75rem, ${Math.floor(feedback.index / grid) * (100 / grid)}%)`,
          }}
          aria-hidden="true"
        >
          {feedback.gold ? `金！+3秒 ${feedback.markerReplaced ? "目印入れ替え" : `目印+${feedback.markerDelta ?? GOLD_MARKERS}`}` : `○ +${feedback.points}点`}
        </span>
      )}
      {feedback?.kind === "wrong" && (
        <span
          key={`wrong-${questionId}`}
          className="float-up score-pop pointer-events-none absolute z-20 rounded-[12px] bg-[var(--coral)] px-3 py-1 text-base font-black leading-[1.5] text-[#fffaf0]"
          style={{
            left: `${Math.min(86, Math.max(14, ((feedback.index % grid) + 0.5) * (100 / grid)))}%`,
            top: `max(2.75rem, ${Math.floor(feedback.index / grid) * (100 / grid)}%)`,
          }}
          aria-hidden="true"
        >
          {feedback.brokenMarkerCell != null ? "× −2秒 目印−1" : "× 同じ絵 −2秒"}
        </span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Title screen
// ---------------------------------------------------------------------------


/** 遊び方を絵で3手順：見る → 違う1つを探す → タップ。文字だけに頼らない。 */
function HowToSteps() {
  const mini = (odd: boolean, tap: boolean) => (
    <svg viewBox="0 0 64 64" className="mx-auto block h-14 w-14" aria-hidden="true">
      <rect x="2" y="2" width="60" height="60" rx="10" fill="#1f2a33" />
      {[0,1,2,3].map((i)=>{
        const cx=i%2?46:18, cy=i<2?18:46, isOdd=odd&&i===1;
        return <g key={i}>
          <circle cx={cx} cy={cy} r="10" fill={isOdd?"#f6b73c":"#3f9fd8"} />
          {isOdd && <circle cx={cx} cy={cy} r="14" fill="none" stroke="#fffaf0" strokeWidth="3" />}
        </g>;
      })}
      {tap && <g stroke="#fffaf0" strokeWidth="3" fill="none" strokeLinecap="round">
        <circle cx="46" cy="18" r="17" opacity="0.65" />
        <path d="M46 34 v12 M38 52 q8 6 16 0" />
      </g>}
    </svg>
  );
  const items=[
    {n:"1",label:"見る",el:mini(false,false)},
    {n:"2",label:"探す",el:mini(true,false)},
    {n:"3",label:"タップ",el:mini(true,true)},
  ];
  return (
    <ol className="mt-3 grid grid-cols-[1fr_auto_1fr_auto_1fr] items-center gap-1" aria-label="遊び方：見る、探す、タップ">
      {items.map((it,i)=>(
        <Fragment key={it.n}>
          <li className="rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-1 py-2 text-center">
            {it.el}
            <p className="mt-1 text-sm font-black leading-[1.5]">{it.n}．{it.label}</p>
          </li>
          {i<2 && <span className="text-xl font-black text-[var(--dim)]" aria-hidden="true">→</span>}
        </Fragment>
      ))}
    </ol>
  );
}

/**
 * The title screen IS the board: a playable teaser question. Tap the one
 * different tile before starting; あおまる reacts either way, and a miss
 * reveals the answer so the rule teaches itself in three seconds.
 */
function DemoBoard({
  onLine,
}: {
  onLine: (text: string, mood: AomaruMood) => void;
}) {
  const [round, setRound] = useState(0);
  const [state, setState] = useState<"idle" | "found" | "wrong">("idle");
  const [wrongIndex, setWrongIndex] = useState(-1);
  const [markers, setMarkers] = useState<Marker[]>([]);
  const [brokenCell, setBrokenCell] = useState<number | null>(null);
  const timer = useRef<number | null>(null);
  const types: QuestionType[] = ["color", "shape", "direction"];
  const demo = useMemo(
    () =>
      generateQuestion(
        4,
        types[round % types.length] as QuestionType,
        mulberry32(424242 + round * 131),
        { excludeCells: markerCells(markers, 5) },
      ),
    // Markers are read at round start only; adding one mid-round must
    // not regenerate the board under the player's finger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [round],
  );
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );
  const tap = (i: number) => {
    if (state !== "idle") return;
    if (i === demo.oddIndex) {
      setState("found");
      setMarkers((prev) =>
        addMarkers(prev, [markerForCell(i, demo.grid)], demo.grid),
      );
      onLine("○ 目印が残った！そこには出ない", "happy");
    } else {
      setState("wrong");
      setWrongIndex(i);
      const loss = loseMarkerOnWrong(markers, i, demo.grid);
      setMarkers(loss.markers);
      setBrokenCell(loss.removedCell);
      onLine(
        loss.removedCell !== null
          ? "× 目印が1つ消えた…"
          : "× 同じ絵。正解は○",
        "dizzy",
      );
    }
    timer.current = window.setTimeout(() => {
      setRound((r) => r + 1);
      setState("idle");
      setWrongIndex(-1);
      setBrokenCell(null);
    }, 1500);
  };
  return (
    <StallFrame
      className="mx-auto"
      style={{ width: "min(94%, 420px)" }}
    >
    <div className="relative rounded-[12px] border-[3px] border-[var(--border)] bg-[var(--board)] p-1">
      <p className="mb-1 rounded-[12px] bg-[var(--surface)] px-3 py-2 text-center text-base font-black leading-[1.5]" aria-live="polite">
        {state === "found" ? "○ 目印が残った！" : state === "wrong" ? (brokenCell !== null ? "× 目印が消えた" : "× 同じ絵。正解は○") : markers.length > 0 ? `お試し：目印の所には出ない（${markers.length}/${MARKER_MAX}）` : "お試し：違う1つをタップ"}
      </p>
      <div
        className="grid gap-1"
        style={{
          gridTemplateColumns: `repeat(${demo.grid}, minmax(0, 1fr))`,
        }}
      >
        {demo.tiles.map((tile, i) => (
          <button
            key={`${round}-${i}`}
            type="button"
            onClick={() => tap(i)}
            aria-label={
              markerCells(markers, demo.grid).includes(i)
                ? `お試しタイル ${i + 1}（目印あり）`
                : `お試しタイル ${i + 1}`
            }
            className={`tile-btn relative flex aspect-square items-center justify-center rounded-[12px] bg-[var(--tile)] ${
              state !== "idle" && i === demo.oddIndex
                ? "pop-correct z-10 ring-4 ring-[var(--yellow)]"
                : ""
            } ${state === "wrong" && i === wrongIndex ? "shake-x" : ""}`}
          >
            <TileSvg tile={tile} />
            {markerCells(markers, demo.grid).includes(i) && (
              <MarkerRing
                oldest={
                  markers.length >= MARKER_MAX &&
                  i === markerCell(markers[0] as Marker, demo.grid)
                }
                pop={state === "found" && i === demo.oddIndex}
              />
            )}
            {state === "wrong" && brokenCell === i && <MarkerRing broken />}
            {state !== "idle" && i === demo.oddIndex && (
              <span className="absolute right-1 top-1 z-10 flex h-8 w-8 items-center justify-center rounded-full border-[3px] border-[var(--text)] bg-[var(--yellow)]" aria-hidden="true"><svg viewBox="0 0 24 24" className="h-5 w-5"><circle cx="12" cy="12" r="7" fill="none" stroke="#1f2a33" strokeWidth="3.5" /></svg></span>
            )}
            {state === "wrong" && i === wrongIndex && (
              <svg
                viewBox="0 0 100 100"
                className="absolute inset-0 h-full w-full"
                aria-hidden="true"
              >
                <line x1="22" y1="22" x2="78" y2="78" stroke="#c23a36" strokeWidth="11" strokeLinecap="round" />
                <line x1="78" y1="22" x2="22" y2="78" stroke="#c23a36" strokeWidth="11" strokeLinecap="round" />
              </svg>
            )}
          </button>
        ))}
      </div>
      {state === "found" && (
        <ConfettiBurst
          seed={round + 1}
          strong={false}
          leftPct={((demo.oddIndex % demo.grid) + 0.5) * (100 / demo.grid)}
          topPct={
            (Math.floor(demo.oddIndex / demo.grid) + 0.5) * (100 / demo.grid)
          }
        />
      )}
    </div>
    </StallFrame>
  );
}

interface HistoryRow {
  id: number;
  score: number;
  correct: number;
  maxLevel: number;
  createdAt: string;
}

function TitleScreen({
  bestScore,
  playCount,
  history,
  soundOn,
  onToggleSound,
  mode,
  onModeChange,
  onStart,
}: {
  bestScore: number;
  playCount: number;
  history: HistoryRow[];
  soundOn: boolean;
  onToggleSound: () => void;
  mode: GameMode;
  onModeChange: (mode: GameMode) => void;
  onStart: () => void;
}) {
  const [line, setLine] = useState<{ text: string; mood: AomaruMood }>({
    text: "お試しで違う1つをタップ！",
    mood: "normal",
  });
  const today = todayKeyJst();
  return (
    <>
      <OneScreen.Fill scroll className="stage-scroll relative z-10 pt-9">
        <div className="rise-in">
          <div className="flex items-start justify-end">
            <SoundButton soundOn={soundOn} onToggle={onToggleSound} />
          </div>
          {/* Hanging shop sign: board on two strings, gentle sway. */}
          <div className="hanging-sign relative mx-auto mt-5 w-fit max-w-full rounded-[12px] border-[3px] border-[var(--wood-dark)] bg-[var(--surface)] px-5 py-3">
            <span className="absolute -top-5 left-[18%] block h-5 w-[3px] bg-[var(--text)]" aria-hidden="true" />
            <span className="absolute -top-5 right-[18%] block h-5 w-[3px] bg-[var(--text)]" aria-hidden="true" />
            <span className="absolute left-2 top-2 block h-[6px] w-[6px] rounded-full bg-[rgba(31,42,51,0.55)]" aria-hidden="true" />
            <span className="absolute right-2 top-2 block h-[6px] w-[6px] rounded-full bg-[rgba(31,42,51,0.55)]" aria-hidden="true" />
            <h1 className="text-center text-[22px] font-black leading-[1.5]">
              <span className="text-[var(--accent)]">違う1つ</span>をタップ！
            </h1>
            <p className="mt-1 text-center text-sm font-bold leading-[1.6] text-[var(--dim)]">60秒で何個見つけられる？</p>
          </div>
          <HowToSteps />
          <div className="mt-3">
            <DemoBoard
              onLine={(text, mood) => setLine({ text, mood })}
            />
          </div>
          <div className="mt-2 flex items-center gap-2">
            <Aomaru key={`${line.mood}:${line.text}`} mood={line.mood} size={46} bob />
            <p
              className="min-w-0 flex-1 rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base font-black leading-[1.6]"
              aria-live="polite"
            >
              {line.text}
            </p>
          </div>

          <div
            className="mt-3 grid grid-cols-2 gap-2"
            role="group"
            aria-label="モード選択"
          >
            <button
              type="button"
              aria-pressed={mode === "normal"}
              onClick={() => onModeChange("normal")}
              className={`rounded-[12px] px-3 py-3 text-left font-black leading-tight active:scale-95 ${
                mode === "normal"
                  ? "border-[3px] border-[var(--accent)] bg-[var(--surface)] text-[var(--text)]"
                  : "border-2 border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
              }`}
            >
              <span className="block text-base">通常モード</span>
              <span className="block text-xs font-bold opacity-80">
                毎回ちがう盤面
              </span>
            </button>
            <button
              type="button"
              aria-pressed={mode === "daily"}
              onClick={() => onModeChange("daily")}
              className={`rounded-[12px] px-3 py-3 text-left font-black leading-tight active:scale-95 ${
                mode === "daily"
                  ? "border-[3px] border-[var(--accent)] bg-[var(--surface)] text-[var(--text)]"
                  : "border-2 border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
              }`}
            >
<span className="block text-base">今日の盤面 {dateLabel(today)}</span>
              <span className="block text-xs font-bold opacity-80">
                みんな同じ問題順
              </span>
            </button>
          </div>

          <p className="mt-3 rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-center text-sm font-black leading-[1.6]">
            ○で目印が残る（最大{MARKER_MAX}・そこには出ない）／×で目印−1・−2秒
            <span className="block">金は+3秒＆目印2個　・　8連続で×2　・　10個で+3秒</span>
          </p>

          {playCount > 0 && (
            <p className="mt-3 text-center text-sm font-black tabular-nums text-[var(--dim)]">
              ベスト <span className="text-base text-[var(--accent)]">{bestScore.toLocaleString("ja-JP")}点</span> ・ {playCount}回プレイ
            </p>
          )}

          {history.length > 0 ? (
            <section className="mt-6" aria-label="最近の記録">
              <h2 className="text-sm font-black text-[var(--dim)]">最近の記録</h2>
              <ul className="mt-2 rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-4 py-1">
                {history.slice(0, 3).map((row) => (
                  <li
                    key={row.id}
                    className="flex items-baseline justify-between gap-2 py-3 text-sm"
                  >
                    <span className="font-bold text-[var(--dim)]">
                      {new Date(row.createdAt).toLocaleString("ja-JP", {
                        month: "numeric",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                    <span className="min-w-0 truncate font-bold">
                      正解 {row.correct} ・ Lv{row.maxLevel}
                    </span>
                    <span className="text-base font-black tabular-nums">
                      {row.score.toLocaleString("ja-JP")}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <div className="h-4" />
        </div>
      </OneScreen.Fill>
      <div className="stage-footer relative z-10">
        <button
          type="button"
          onClick={onStart}
          className="h-14 w-full rounded-[12px] bg-[var(--accent)] text-xl font-black text-[var(--on-accent)] active:scale-[0.98]"
        >
          {mode === "daily" ? "今日の盤面でスタート" : "スタート"}
        </button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Result screen
// ---------------------------------------------------------------------------

function LevelGraph({ history }: { history: number[] }) {
  if (history.length < 2) {
    return (
      <p className="mt-2 text-sm font-bold text-[var(--dim)]">
        問題数が少ないため省略
      </p>
    );
  }
  const maxLevel = Math.max(...history, 2);
  const w = 100;
  const h = 34;
  const pad = 3;
  const x = (i: number) => pad + (i / (history.length - 1)) * (w - pad * 2);
  const y = (level: number) =>
    h - pad - ((level - 1) / (maxLevel - 1)) * (h - pad * 2);
  // Step line: level holds, then jumps at the question where it rose.
  let d = `M ${x(0)} ${y(history[0] ?? 1)}`;
  for (let i = 1; i < history.length; i++) {
    d += ` L ${x(i)} ${y(history[i - 1] ?? 1)} L ${x(i)} ${y(history[i] ?? 1)}`;
  }
  return (
    <div className="mt-2">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-16 w-full"
        role="img"
        aria-label={`レベル推移：${history.length}問でレベル1から${history[history.length - 1]}まで`}
        preserveAspectRatio="none"
      >
        <path
          d={`${d} L ${x(history.length - 1)} ${h - pad} L ${x(0)} ${h - pad} Z`}
          fill="rgba(63,159,216,0.18)"
        />
        <path
          d={d}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        <circle
          cx={x(history.length - 1)}
          cy={y(history[history.length - 1] ?? 1)}
          r="2.4"
          fill="var(--accent)"
        />
      </svg>
      <div className="flex justify-between text-xs font-black text-[var(--dim)]">
        <span>1問目 Lv{history[0]}</span>
        <span>
          {history.length}問目 Lv{history[history.length - 1]}
        </span>
      </div>
    </div>
  );
}

function ResultScreen({
  stats,
  bestScore,
  previousBest,
  isNewBest,
  isFirstRecord,
  saveState,
  saveRetrying,
  onRetrySave,
  reduced,
  soundOn,
  onToggleSound,
  onRetry,
  onTitle,
}: {
  stats: RunStats;
  bestScore: number;
  previousBest: number;
  isNewBest: boolean;
  isFirstRecord: boolean;
  saveState: "idle" | "saving" | "saved" | "failed";
  saveRetrying: boolean;
  onRetrySave: () => void;
  reduced: boolean;
  soundOn: boolean;
  onToggleSound: () => void;
  onRetry: () => void;
  onTitle: () => void;
}) {
  const rank = rankFor(stats.score);
  const epithet = epithetFor({
    correct: stats.correct,
    maxCombo: stats.maxCombo,
    avgFindMs: stats.avgFindMs,
    misses: stats.misses.length,
    feverCount: stats.feverCount,
  });
  const bestDiff = isFirstRecord
    ? "最初の記録です"
    : stats.score > previousBest
      ? `ベストを${(stats.score - previousBest).toLocaleString("ja-JP")}点更新！`
      : stats.score === previousBest
        ? "ベストと同点！"
        : `あと${(previousBest - stats.score).toLocaleString("ja-JP")}点でベストだった`;
  const tally = tallyMisses(stats.misses);
  const totalMisses = stats.misses.length;
  const [copied, setCopied] = useState(false);
  // The "one more" that makes you retry: closest unreached milestone.
  const nearMiss =
    stats.correct > 0 && stats.correct % TIME_BONUS_EVERY === TIME_BONUS_EVERY - 1
      ? "あと1問で+3秒だった…！"
      : stats.maxCombo > 0 && stats.maxCombo % 8 === 7
        ? "あと1コンボでフィーバーだった…！"
        : rank.nextAt !== null && rank.nextAt - stats.score <= 400
          ? `あと${(rank.nextAt - stats.score).toLocaleString("ja-JP")}点で上のランクだった…！`
          : null;
  const aomaruLine =
    stats.correct === 0
      ? "0個…次こそ！"
      : totalMisses >= 5
        ? `誤タップ${totalMisses}回！`
        : totalMisses === 0 && stats.correct >= 10
          ? "ノーミス！すごい目"
          : stats.goldFound > 0
            ? `金${stats.goldFound}個ゲット！`
            : stats.anomalyCleared > 0
              ? "異変も突破！"
              : "いい目！もう一回？";
  const aomaruMood: AomaruMood =
    stats.correct === 0 || totalMisses >= 5
      ? "dizzy"
      : totalMisses === 0 && stats.correct >= 10
        ? "happy"
        : "normal";
  const challengeText = [
    `【挑戦状】間違い探しスプリント${stats.mode === "daily" ? ` 今日の盤面（${dateLabel(stats.dateKey)}）` : ""}`,
    `1つだけ違う。観客より先に見つけろ`,
    `スコア ${stats.score.toLocaleString("ja-JP")}点（ランク${rank.grade}・${rank.title}）`,
    `見つけた ${stats.correct}個 / 誤タップ ${totalMisses}回 / 最大${stats.maxCombo}コンボ`,
    `金の間違い ${stats.goldFound}個 / 目印 最大${stats.maxMarkers}個`,
    stats.mode === "daily"
      ? `今日はみんな同じ盤面。超えられる？`
      : `超えられる？`,
  ].join("\n");
  const copyChallenge = async () => {
    try {
      await navigator.clipboard.writeText(challengeText);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = challengeText;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  const celebrate = isNewBest || (isFirstRecord && stats.score > 0);
  const weakest = (Object.entries(tally) as Array<[QuestionType, number]>)
    .sort((a, b) => b[1] - a[1])[0];
  const confetti = useMemo(() => {
    const rng = mulberry32(stats.score + 5);
    return Array.from({ length: 26 }, (_, i) => ({
      left: rng() * 100,
      delay: rng() * 0.5,
      size: 6 + rng() * 6,
      color: PARTICLE_COLORS[i % PARTICLE_COLORS.length] as string,
      round: rng() < 0.5,
    }));
  }, [stats.score]);

  return (
    <>
      <OneScreen.Fill scroll className="stage-scroll relative z-10 pt-9">
        {celebrate && !reduced && (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-40 overflow-hidden" aria-hidden="true">
            {confetti.map((c, i) => (
              <span
                key={i}
                className="confetti absolute top-0"
                style={{
                  left: `${c.left}%`,
                  width: c.size,
                  height: c.size,
                  background: c.color,
                  borderRadius: c.round ? "50%" : "2px",
                  animationDelay: `${c.delay}s`,
                }}
              />
            ))}
          </div>
        )}
        <div className="rise-in">
          <div className="flex items-start justify-between gap-2">
<p className="pt-1 text-xl font-black leading-[1.5]">時間切れ</p>
            <SoundButton soundOn={soundOn} onToggle={onToggleSound} />
          </div>

          {(saveState === "failed" || saveRetrying) && (
            <div
              className="mt-3 flex items-center justify-between gap-3 rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-4 py-3"
              role="alert"
            >
              <p className="min-w-0 text-sm font-bold">
                {saveRetrying
                  ? "記録を保存しています…"
                  : "記録の保存に失敗しました"}
              </p>
              <button
                type="button"
                onClick={onRetrySave}
                disabled={saveState !== "failed"}
                className="h-11 shrink-0 rounded-[12px] bg-[var(--accent)] px-4 text-base font-black text-[var(--on-accent)] active:scale-95 disabled:opacity-50"
              >
                保存を再試行
              </button>
            </div>
          )}

          {celebrate && (
            <p className={`banner-in mx-auto mt-2 w-fit rounded-[12px] px-4 py-1 text-base font-black bg-[var(--accent)] text-[var(--on-accent)]`}>
              {isFirstRecord && !isNewBest ? "初記録！" : "ベスト更新！"}
            </p>
          )}

          <div className="mt-3 flex items-center justify-center gap-4">
            <div className="shrink-0 text-center">
              <p className="text-xs font-black text-[var(--dim)]">
                ランク
              </p>
              {/* Boxed, extra-large uppercase letter in a Latin display
                  face, so e.g. C can never read as a lowercase c sitting
                  next to kana text. */}
              <p
                className="result-grade mt-1 rounded-[12px] border-2 border-[var(--accent)] bg-[var(--surface)] px-4 py-2 font-black uppercase leading-none text-[var(--accent)]"
                aria-label={`ランク ${rank.grade}`}
              >
                {rank.grade}
              </p>
              <p className="mt-1 whitespace-nowrap text-base font-black">{rank.title}</p>
              <p className="mt-1 whitespace-nowrap text-xs font-black text-[var(--dim)]">
                {epithet}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-xs font-black text-[var(--dim)]">スコア</p>
              <p className="result-score truncate font-black leading-none tabular-nums">
                <CountUp value={stats.score} reduced={reduced} />
              </p>
              <p className="mt-2 text-sm font-bold text-[var(--dim)]">
                ベスト {bestScore.toLocaleString("ja-JP")}点
                {rank.nextAt !== null &&
                  ` ・ 次まで ${(rank.nextAt - stats.score).toLocaleString("ja-JP")}点`}
              </p>
              <p
                className={`mt-1 text-sm font-black ${
                  stats.score >= previousBest && !isFirstRecord
                    ? "text-[var(--accent)]"
                    : "text-[var(--text)]"
                }`}
              >
                {bestDiff}
              </p>
            </div>
          </div>

          <div className="mx-auto mt-4 flex max-w-md items-center gap-2">
            <Aomaru mood={aomaruMood} size={52} bob={!reduced} />
            <p className="min-w-0 flex-1 rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base font-black leading-[1.6]">
              {aomaruLine}
              {nearMiss && (
                <span className="block text-[var(--accent)]">{nearMiss}</span>
              )}
            </p>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2 text-center">
            <div className="rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-3 py-3">
              <p className="text-sm font-black text-[var(--dim)]">○ 見つけた</p>
              <p className="text-3xl font-black tabular-nums">
                {stats.correct}
                <span className="text-base">個</span>
              </p>
            </div>
            <div className="rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-3 py-3">
              <p className="text-xs font-black text-[var(--dim)]">
                × 誤タップ
              </p>
              <p className="text-3xl font-black tabular-nums">
                {totalMisses}
                <span className="text-base">回</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={copyChallenge}
            aria-live="polite"
            className="mt-3 h-12 w-full rounded-[12px] border-2 border-[var(--accent)] bg-[var(--surface)] text-base font-black text-[var(--accent)] active:scale-95"
          >
            {copied ? "コピーした！" : "挑戦状をコピー"}
          </button>

          <dl className="mt-6 grid grid-cols-2 gap-2">
            {[
              ["レベル", `Lv ${stats.maxLevel}`],
              [
                "異変突破",
                stats.anomalyCleared > 0
                  ? `${stats.anomalyCleared} 回`
                  : "なし",
              ],
              [
                "ヒント",
                stats.hintsUsed > 0 ? `${stats.hintsUsed} 回` : "なし",
              ],
              [
                "金の間違い",
                stats.goldFound > 0 ? `${stats.goldFound} 個` : "なし",
              ],
              [
                "目印",
                `最大${stats.maxMarkers}個・残${stats.markersLeft}個`,
              ],
              [
                "平均発見",
                stats.correct > 0
                  ? `${(stats.avgFindMs / 1000).toFixed(2)} 秒`
                  : "—",
              ],
              ["最大コンボ", `${stats.maxCombo} 連続`],
              [
                "フィーバー",
                stats.feverCount > 0 ? `${stats.feverCount} 回` : "なし",
              ],
              [
                "時間ボーナス",
                stats.correct >= TIME_BONUS_EVERY
                  ? `+${Math.floor(stats.correct / TIME_BONUS_EVERY) * 3} 秒分`
                  : "なし",
              ],
            ].map(([label, value]) => (
              <div
                key={label}
                className="rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-4 py-3"
              >
                <dt className="text-xs font-black text-[var(--dim)]">{label}</dt>
                <dd className="mt-1 text-xl font-black tabular-nums">
                  {value}
                </dd>
              </div>
            ))}
          </dl>

          <section
            className="mt-6 rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-4 py-4"
            aria-label="到達レベルの推移"
          >
<h2 className="text-sm font-black">レベル推移</h2>
            <LevelGraph history={stats.levelHistory} />
          </section>

          <section className="mt-6 rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-4 py-4" aria-label="間違えた種類の内訳">
<h2 className="text-sm font-black">間違えた種類（全{totalMisses}回）</h2>
            <ul className="mt-3 space-y-3">
              {(Object.keys(TYPE_LABEL) as QuestionType[]).map((type) => {
                const miss = tally[type];
                const attempts = stats.attempts[type];
                const width =
                  totalMisses > 0 ? Math.max(4, (miss / totalMisses) * 100) : 0;
                return (
                  <li key={type}>
                    <div className="flex items-baseline justify-between text-sm font-bold">
                      <span>{TYPE_LABEL[type]}</span>
                      <span className="tabular-nums text-[var(--dim)]">
                        {miss}回 / {attempts}問中
                      </span>
                    </div>
                    <div className="mt-1 h-3 overflow-hidden rounded-[12px] bg-[var(--surface-2)]">
                      <div
                        className="h-full rounded-[12px] bg-[var(--accent)] transition-[width] duration-500"
                        style={{ width: miss > 0 ? `${width}%` : "0%" }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 text-sm font-bold text-[var(--dim)]">
              {totalMisses === 0 && stats.correct === 0
                ? "タップなし。次は1つ見つけよう。"
                : totalMisses === 0
                  ? "ノーミス！"
                : weakest && weakest[1] > 0
                  ? `次は「${TYPE_LABEL[weakest[0]]}」を意識して。`
                  : ""}
            </p>
          </section>


          <div className="h-4" />
        </div>
      </OneScreen.Fill>
      <div className="stage-footer relative z-10">
        <button
          type="button"
          onClick={onRetry}
          className="h-14 min-w-0 flex-1 rounded-[12px] bg-[var(--accent)] text-xl font-black text-[var(--on-accent)] active:scale-[0.98]"
        >
          もう一回
        </button>
        <button
          type="button"
          onClick={onTitle}
          className="h-14 shrink-0 rounded-[12px] border-2 border-[var(--border)] bg-[var(--surface)] px-6 text-base font-black active:scale-95"
        >
          タイトルへ
        </button>
      </div>
    </>
  );
}
