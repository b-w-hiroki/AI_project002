// 島の場面とキャラクターのSVGイラスト。6色（空色・濃紺・生成り・珊瑚・若葉・山吹）だけ使う。
import type { CompanionId, EndingId, SpeakerId } from "./story";

const SKY = "#35a7e0";
const INK = "#173a5e";
const PAPER = "#fff6e5";
const CORAL = "#ff7a59";
const LEAF = "#3fa46a";
const SUN = "#ffc93c";
const SW = 3; // 輪郭の太さ

export function FeatherIcon({ size = 22, dim = false }: { size?: number; dim?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" opacity={dim ? 0.28 : 1} className="pointer-events-none shrink-0">
      <path d="M30 4 C16 6 8 16 8 30 L8 36 L14 36 C28 36 36 24 36 10 C36 6 34 4 30 4 Z"
        fill={SUN} stroke={INK} strokeWidth={2.4} strokeLinejoin="round" />
      <path d="M12 32 C18 22 26 14 34 8" fill="none" stroke={INK} strokeWidth={2.4} strokeLinecap="round" />
      <path d="M14 24 L24 24 M18 17 L28 17" stroke={CORAL} strokeWidth={3} strokeLinecap="round" />
    </svg>
  );
}

export function HeartIcon({ size = 16, filled = true }: { size?: number; filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="pointer-events-none shrink-0">
      <path d="M12 21 C6 16 3 12.5 3 9 C3 5.8 5.4 3.5 8.2 3.5 C9.8 3.5 11.2 4.3 12 5.5 C12.8 4.3 14.2 3.5 15.8 3.5 C18.6 3.5 21 5.8 21 9 C21 12.5 18 16 12 21 Z"
        fill={filled ? CORAL : "none"} stroke={INK} strokeWidth={1.8} strokeLinejoin="round" opacity={filled ? 1 : 0.35} />
    </svg>
  );
}

/** キャラクター1体。原点が体の中心、だいたい100x100の箱に収まる */
export function CharacterShape({ who }: { who: SpeakerId }) {
  switch (who) {
    case "sora":
    case "kage": {
      const body = who === "kage" ? INK : SKY;
      const op = who === "kage" ? 0.55 : 1;
      return (
        <g opacity={op} stroke={INK} strokeWidth={SW} strokeLinejoin="round" strokeLinecap="round">
          <path d="M-34 18 L-52 30 L-30 34 Z" fill={body} />
          <ellipse cx="0" cy="8" rx="36" ry="34" fill={body} />
          <ellipse cx="8" cy="20" rx="20" ry="18" fill={PAPER} stroke="none" />
          <path d="M-16 -2 C-30 8 -28 24 -14 30 C-4 20 -4 6 -16 -2 Z" fill={body} />
          <path d="M-4 -34 C-2 -44 6 -48 12 -46 C8 -40 6 -36 8 -32" fill="none" />
          <circle cx="16" cy="-12" r="4.5" fill={INK} stroke="none" />
          <circle cx="17.5" cy="-13.5" r="1.6" fill={PAPER} stroke="none" />
          <path d="M30 -8 L46 -3 L30 3 Z" fill={CORAL} />
          <circle cx="24" cy="2" r="6" fill={CORAL} stroke="none" opacity="0.55" />
          <path d="M-8 42 L-8 50 M10 42 L10 50" stroke={CORAL} fill="none" />
        </g>
      );
    }
    case "mimi":
      return (
        <g stroke={INK} strokeWidth={SW} strokeLinejoin="round" strokeLinecap="round">
          <ellipse cx="-14" cy="-42" rx="9" ry="26" fill={PAPER} transform="rotate(-8 -14 -42)" />
          <ellipse cx="12" cy="-44" rx="9" ry="26" fill={PAPER} transform="rotate(8 12 -44)" />
          <ellipse cx="-14" cy="-42" rx="4" ry="17" fill={CORAL} stroke="none" transform="rotate(-8 -14 -42)" />
          <ellipse cx="12" cy="-44" rx="4" ry="17" fill={CORAL} stroke="none" transform="rotate(8 12 -44)" />
          <ellipse cx="0" cy="16" rx="28" ry="30" fill={PAPER} />
          <ellipse cx="0" cy="28" rx="15" ry="16" fill={SUN} stroke="none" opacity="0.5" />
          <circle cx="-10" cy="6" r="4" fill={INK} stroke="none" />
          <circle cx="12" cy="6" r="4" fill={INK} stroke="none" />
          <path d="M1 14 L5 14 L3 18 Z" fill={CORAL} />
          <circle cx="-18" cy="15" r="6" fill={CORAL} stroke="none" opacity="0.5" />
          <circle cx="20" cy="15" r="6" fill={CORAL} stroke="none" opacity="0.5" />
          <path d="M24 -16 L38 -24 L36 -10 Z M24 -16 L12 -26 L12 -11 Z" fill={CORAL} />
          <circle cx="24" cy="-16" r="4.5" fill={SUN} />
        </g>
      );
    case "ho":
      return (
        <g stroke={INK} strokeWidth={SW} strokeLinejoin="round" strokeLinecap="round">
          <path d="M-26 -26 L-34 -44 L-14 -34 Z M26 -26 L34 -44 L14 -34 Z" fill={LEAF} />
          <ellipse cx="0" cy="6" rx="34" ry="40" fill={LEAF} />
          <ellipse cx="0" cy="24" rx="19" ry="20" fill={PAPER} stroke="none" />
          <circle cx="-13" cy="-12" r="12" fill={PAPER} />
          <circle cx="13" cy="-12" r="12" fill={PAPER} />
          <circle cx="-13" cy="-12" r="4.5" fill={INK} stroke="none" />
          <circle cx="13" cy="-12" r="4.5" fill={INK} stroke="none" />
          <path d="M-5 0 L5 0 L0 8 Z" fill={SUN} />
          <path d="M-34 10 C-44 20 -42 34 -32 38 M34 10 C44 20 42 34 32 38" fill="none" />
          <path d="M-10 46 L-10 52 M10 46 L10 52" stroke={SUN} fill="none" />
        </g>
      );
    case "pon":
      return (
        <g stroke={INK} strokeWidth={SW} strokeLinejoin="round" strokeLinecap="round">
          <path d="M30 30 C52 26 56 2 42 -10 C54 8 48 22 34 20 Z" fill={INK} />
          <path d="M44 6 L52 2 M42 16 L50 14" stroke={PAPER} fill="none" />
          <circle cx="-22" cy="-28" r="10" fill={INK} />
          <circle cx="22" cy="-28" r="10" fill={INK} />
          <ellipse cx="0" cy="10" rx="34" ry="36" fill={INK} />
          <ellipse cx="0" cy="26" rx="19" ry="18" fill={PAPER} stroke="none" />
          <ellipse cx="0" cy="-12" rx="24" ry="19" fill={PAPER} />
          <ellipse cx="-11" cy="-14" rx="8" ry="6" fill={INK} stroke="none" transform="rotate(-18 -11 -14)" />
          <ellipse cx="11" cy="-14" rx="8" ry="6" fill={INK} stroke="none" transform="rotate(18 11 -14)" />
          <circle cx="-11" cy="-14" r="2.4" fill={PAPER} stroke="none" />
          <circle cx="11" cy="-14" r="2.4" fill={PAPER} stroke="none" />
          <ellipse cx="0" cy="-4" rx="5" ry="4" fill={INK} stroke="none" />
          <path d="M-26 6 Q0 16 26 6 L26 16 Q0 26 -26 16 Z" fill={CORAL} />
        </g>
      );
    case "gray":
      return (
        <g stroke={INK} strokeWidth={SW} strokeLinejoin="round" strokeLinecap="round">
          <path d="M-30 22 L-54 38 L-28 38 Z" fill={INK} />
          <ellipse cx="0" cy="6" rx="38" ry="36" fill={INK} />
          <path d="M-20 -6 C-34 6 -30 26 -14 32 C-4 20 -6 4 -20 -6 Z" fill={INK} opacity="0.85" />
          <circle cx="18" cy="-16" r="4.5" fill={PAPER} stroke="none" />
          <path d="M8 -24 L28 -20" fill="none" />
          <path d="M32 -12 L54 -6 L32 0 Z" fill={INK} />
          <path d="M-8 42 L-8 50 M12 42 L12 50" fill="none" />
        </g>
      );
    case "kame":
      return (
        <g stroke={INK} strokeWidth={SW} strokeLinejoin="round" strokeLinecap="round">
          <path d="M-44 34 C-44 -6 -20 -26 0 -26 C24 -26 42 -4 42 34 Z" fill={LEAF} />
          <path d="M-26 30 C-26 2 -12 -14 0 -14 C14 -14 26 2 26 30" fill="none" opacity="0.55" />
          <path d="M-44 34 L42 34" fill="none" />
          <circle cx="52" cy="16" r="14" fill={LEAF} />
          <circle cx="57" cy="12" r="3" fill={INK} stroke="none" />
          <path d="M58 22 Q64 24 68 20" fill="none" />
          <path d="M-30 40 L-30 48 M24 40 L24 48" fill="none" />
        </g>
      );
    case "tsubaki":
      return (
        <g stroke={INK} strokeWidth={SW} strokeLinejoin="round" strokeLinecap="round">
          <path d="M-28 14 L-52 34 L-34 34 L-46 20 Z" fill={INK} />
          <ellipse cx="0" cy="6" rx="32" ry="28" fill={INK} />
          <ellipse cx="8" cy="16" rx="18" ry="15" fill={PAPER} stroke="none" />
          <path d="M14 -8 C22 -4 24 4 20 10 C12 8 10 0 14 -8 Z" fill={CORAL} stroke="none" />
          <circle cx="14" cy="-12" r="4" fill={PAPER} stroke="none" />
          <path d="M28 -8 L42 -4 L28 1 Z" fill={INK} />
          <rect x="-6" y="30" width="22" height="15" rx="3" fill={PAPER} transform="rotate(-8 5 37)" />
          <path d="M-4 32 L6 40 L16 31" fill="none" strokeWidth={2} />
        </g>
      );
    default:
      return null;
  }
}

export function Character({ who, size = 72 }: { who: SpeakerId; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="-60 -60 120 120" aria-hidden="true" className="pointer-events-none shrink-0">
      <CharacterShape who={who} />
    </svg>
  );
}

const ISLAND_NPC: Record<number, SpeakerId> = {
  1: "kame", 2: "mimi", 3: "ho", 4: "pon", 5: "tsubaki", 6: "kage", 7: "gray",
};

function IslandProps({ island }: { island: number }) {
  switch (island) {
    case 1:
      return (
        <g stroke={INK} strokeWidth={SW} strokeLinejoin="round">
          <circle cx="338" cy="52" r="26" fill={SUN} />
          <path d="M66 232 L74 150 L86 150 L92 232 Z" fill={INK} />
          <circle cx="52" cy="128" r="34" fill={LEAF} />
          <circle cx="96" cy="112" r="38" fill={LEAF} />
          <circle cx="74" cy="86" r="30" fill={LEAF} />
          <ellipse cx="96" cy="140" rx="20" ry="9" fill={SUN} />
          <circle cx="60" cy="104" r="6" fill={CORAL} stroke="none" />
          <circle cx="104" cy="86" r="6" fill={CORAL} stroke="none" />
          <circle cx="84" cy="126" r="6" fill={CORAL} stroke="none" />
        </g>
      );
    case 2:
      return (
        <g stroke={INK} strokeWidth={SW} strokeLinejoin="round">
          <path d="M330 30 A30 30 0 1 0 330 92 A24 24 0 1 1 330 30 Z" fill={SUN} />
          {([[40, 40], [110, 26], [180, 52], [250, 30], [70, 96], [300, 110], [150, 100]] as [number, number][]).map(([x, y], i) => (
            <path key={i} className="anim-twinkle" style={{ animationDelay: `${i * 0.3}s` }}
              d={`M${x} ${y - 9} L${x + 3} ${y - 3} L${x + 9} ${y} L${x + 3} ${y + 3} L${x} ${y + 9} L${x - 3} ${y + 3} L${x - 9} ${y} L${x - 3} ${y - 3} Z`}
              fill={SUN} stroke="none" />
          ))}
          <path d="M316 232 L336 176 L348 182 L338 232 Z" fill={INK} />
          <rect x="322" y="156" width="42" height="16" rx="8" fill={CORAL} transform="rotate(-32 343 164)" />
        </g>
      );
    case 3:
      return (
        <g stroke={INK} strokeWidth={SW} strokeLinejoin="round">
          <circle cx="52" cy="48" r="24" fill={SUN} />
          <g>
            <rect x="286" y="196" width="84" height="38" rx="6" fill={CORAL} />
            <rect x="296" y="160" width="70" height="38" rx="6" fill={LEAF} transform="rotate(-3 331 179)" />
            <rect x="290" y="124" width="78" height="38" rx="6" fill={SKY} transform="rotate(2 329 143)" />
            <rect x="302" y="90" width="58" height="36" rx="6" fill={SUN} transform="rotate(-4 331 108)" />
            <path d="M300 196 L300 234 M312 160 L312 196 M306 126 L306 160" fill="none" opacity="0.5" />
          </g>
          <rect x="52" y="186" width="64" height="48" rx="6" fill={PAPER} transform="rotate(-6 84 210)" />
          <path d="M62 200 L106 194 M64 214 L108 208" stroke={INK} strokeWidth={3} opacity="0.4" />
        </g>
      );
    case 4:
      return (
        <g stroke={INK} strokeWidth={SW} strokeLinejoin="round">
          <path d="M0 26 Q200 84 400 20" fill="none" />
          {[36, 96, 156, 216, 276, 336].map((x, i) => (
            <g key={x}>
              <ellipse cx={x} cy={44 + Math.sin(i * 1.1) * 8} rx="15" ry="19"
                fill={i % 2 ? SUN : CORAL} />
              <path d={`M${x - 8} ${44 + Math.sin(i * 1.1) * 8} L${x + 8} ${44 + Math.sin(i * 1.1) * 8}`} fill="none" opacity="0.45" />
            </g>
          ))}
          <rect x="292" y="168" width="86" height="66" rx="6" fill={PAPER} />
          <path d="M284 168 L335 138 L386 168 Z" fill={CORAL} />
          <rect x="306" y="192" width="58" height="42" rx="6" fill={SUN} />
          <circle cx="66" cy="196" r="30" fill={CORAL} />
          <circle cx="66" cy="196" r="19" fill={PAPER} />
          <circle cx="66" cy="196" r="7" fill={INK} stroke="none" />
        </g>
      );
    case 5:
      return (
        <g stroke={INK} strokeWidth={SW} strokeLinejoin="round">
          <circle cx="52" cy="48" r="24" fill={SUN} />
          <g className="anim-drift">
            <ellipse cx="150" cy="56" rx="42" ry="17" fill={PAPER} />
            <ellipse cx="292" cy="38" rx="34" ry="14" fill={PAPER} />
          </g>
          <path d="M316 234 L330 128 L348 128 L358 234 Z" fill={PAPER} />
          <g className="anim-spin-slow" style={{ transformOrigin: "339px 116px" }}>
            {[0, 90, 180, 270].map((deg) => (
              <path key={deg} d="M339 116 L339 62 L356 70 L346 116 Z" fill={CORAL}
                transform={`rotate(${deg} 339 116)`} />
            ))}
          </g>
          <circle cx="339" cy="116" r="9" fill={SUN} />
          <path d="M30 130 Q90 112 140 130 M16 164 Q80 146 128 164" fill="none" stroke={PAPER} strokeWidth={5} strokeLinecap="round" />
        </g>
      );
    case 6:
      return (
        <g stroke={INK} strokeWidth={SW} strokeLinejoin="round">
          <rect x="282" y="66" width="88" height="168" rx="44" fill={PAPER} strokeWidth={5} />
          <rect x="296" y="80" width="60" height="140" rx="30" fill={SKY} opacity="0.45" stroke="none" />
          <path d="M306 200 L344 104" stroke={PAPER} strokeWidth={9} strokeLinecap="round" />
          <path d="M52 234 L66 182 L82 234 Z" fill={SKY} />
          <path d="M88 234 L98 200 L110 234 Z" fill={SUN} />
          <circle cx="60" cy="66" r="20" fill={SUN} opacity="0.85" />
        </g>
      );
    case 7:
      return (
        <g stroke={INK} strokeWidth={SW} strokeLinejoin="round">
          <circle cx="338" cy="52" r="24" fill={PAPER} opacity="0.7" />
          <path d="M268 234 L316 108 L344 150 L372 96 L400 234 Z" fill={INK} opacity="0.55" />
          <ellipse cx="330" cy="104" rx="26" ry="11" fill={INK} opacity="0.8" />
          <path d="M64 234 L72 160 M72 182 L44 156 M72 172 L100 144" fill="none" strokeWidth={6} strokeLinecap="round" />
          <path d="M20 96 Q80 80 140 96 M240 70 Q300 56 360 70" fill="none" stroke={INK} strokeWidth={5} strokeLinecap="round" opacity="0.35" />
        </g>
      );
    default:
      return null;
  }
}

const SKY_BG: Record<number, string> = {
  1: SKY, 2: INK, 3: SKY, 4: INK, 5: SKY, 6: PAPER, 7: INK,
};

export function Scene({
  island, speaker, joined, ending,
}: {
  island: number;
  speaker?: SpeakerId;
  joined: CompanionId[];
  ending?: EndingId;
}) {
  const npc = ISLAND_NPC[island] ?? "kame";
  const night = island === 2 || island === 4;
  const gray = island === 7 && !ending;
  const bg = ending
    ? ending === "bad_gray" || ending === "bad_alone" ? INK : SKY
    : SKY_BG[island] ?? SKY;
  const companions = joined.filter((c) => c !== npc);
  return (
    <svg viewBox="0 0 400 300" className="pointer-events-none h-full w-full" preserveAspectRatio="xMidYMax meet"
      style={{ background: bg }} role="img" aria-label="島の場面">
      <rect width="400" height="300" fill={bg} />
      {gray && <rect width="400" height="300" fill={PAPER} opacity="0.45" />}
      {ending && ending !== "bad_gray" && ending !== "bad_alone" && (
        <g fill="none" strokeLinecap="round">
          <path d="M-20 250 A230 230 0 0 1 420 250" stroke={CORAL} strokeWidth="17" />
          <path d="M4 250 A206 206 0 0 1 396 250" stroke={SUN} strokeWidth="17" />
          <path d="M28 250 A182 182 0 0 1 372 250" stroke={LEAF} strokeWidth="17" />
          <path d="M52 250 A158 158 0 0 1 348 250" stroke={SKY} strokeWidth="17" />
        </g>
      )}
      {!ending && <IslandProps island={island} />}
      {/* 海と島 */}
      <path d="M0 252 Q60 240 120 252 T240 252 T400 252 L400 300 L0 300 Z"
        fill={night || gray ? INK : SKY} opacity={night ? 0.65 : gray ? 0.35 : 0.55} />
      <ellipse cx="200" cy="262" rx="215" ry="52" fill={gray ? INK : LEAF} opacity={gray ? 0.5 : 1} />
      <ellipse cx="200" cy="248" rx="185" ry="40" fill={gray ? INK : LEAF} opacity={gray ? 0.35 : 0.75} />
      {/* 仲間たち（後ろ） */}
      {companions.map((c, i) => (
        <g key={c} transform={`translate(${104 + i * 44} 212) scale(0.58)`}>
          <g className={speaker === c ? "anim-bob" : undefined}>
            <CharacterShape who={c} />
          </g>
        </g>
      ))}
      {/* 主人公と相手（スマホで左右が切れても収まる中央寄せ） */}
      <g transform="translate(176 196) scale(1.08)">
        <g className={speaker === "sora" ? "anim-bob" : undefined}>
          <CharacterShape who="sora" />
        </g>
      </g>
      {!ending && (
        <g transform="translate(262 200) scale(0.98)">
          <g className={speaker === npc ? "anim-bob" : undefined}>
            <CharacterShape who={npc} />
          </g>
        </g>
      )}
      {ending === "true" && (
        <g transform="translate(262 200) scale(0.98)">
          <CharacterShape who="gray" />
        </g>
      )}
      {(ending === "mimi" || ending === "ho" || ending === "pon") && (
        <g transform="translate(262 200) scale(0.98)">
          <CharacterShape who={ending} />
        </g>
      )}
    </svg>
  );
}

const MAP_POS: [number, number][] = [
  [52, 228], [104, 168], [162, 206], [214, 138], [268, 178], [318, 112], [356, 58],
];

export function MapScene({ current }: { current: number }) {
  const [bx = 52, by = 228] = MAP_POS[current - 1] ?? [];
  return (
    <svg viewBox="0 0 400 300" className="pointer-events-none h-full w-full" preserveAspectRatio="xMidYMax meet"
      style={{ background: SKY }} role="img" aria-label="7つの島の地図">
      <rect width="400" height="300" fill={SKY} />
      <circle cx="356" cy="262" r="24" fill={SUN} stroke={INK} strokeWidth={SW} />
      <g className="anim-drift">
        <ellipse cx="90" cy="52" rx="40" ry="15" fill={PAPER} />
        <ellipse cx="270" cy="34" rx="32" ry="12" fill={PAPER} />
      </g>
      <path
        d={`M${MAP_POS.map(([x, y]) => `${x} ${y}`).join(" L")}`}
        fill="none" stroke={PAPER} strokeWidth={4} strokeDasharray="2 10" strokeLinecap="round" />
      {MAP_POS.map(([x, y], i) => {
        const n = i + 1;
        const done = n < current;
        const here = n === current;
        return (
          <g key={n}>
            <ellipse cx={x} cy={y + 12} rx="34" ry="15" fill={INK} opacity="0.18" />
            <ellipse cx={x} cy={y} rx="32" ry="17"
              fill={n === 7 ? INK : LEAF} opacity={here || done ? 1 : 0.45}
              stroke={INK} strokeWidth={SW} />
            <path d={`M${x} ${y - 8} L${x} ${y - 26}`} stroke={INK} strokeWidth={3} strokeLinecap="round" />
            <path d={`M${x} ${y - 26} L${x + 16} ${y - 20} L${x} ${y - 14} Z`}
              fill={here ? CORAL : done ? SUN : PAPER} stroke={INK} strokeWidth={2.4} strokeLinejoin="round" />
            <text x={x} y={y + 6} textAnchor="middle" fontSize="15" fontWeight="800"
              fill={PAPER}>{n}</text>
          </g>
        );
      })}
      <g transform={`translate(${bx - 6} ${by - 58}) scale(0.55)`}>
        <g className="anim-bob">
          <CharacterShape who="sora" />
        </g>
      </g>
    </svg>
  );
}
