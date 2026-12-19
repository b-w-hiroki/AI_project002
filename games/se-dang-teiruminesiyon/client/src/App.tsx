import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import {
activeColorCount,
BET_EXTRA_LENGTH,
BUILDINGS,
buildingForRound,
canReplay,
clueBulbs,
CHORD_BONUS,
CHUNK_SIZE,
chordsEnabled,
createSequence,
expectedSteps,
GOLD_BONUS,
GOLD_BULB,
isClimaxRound,
isFinale,
isReliefRound,
isReverseRound,
judgeTap,
playbackInterval,
playbackTimeMs,
rankFor,
RECOVER_COST,
REPLAY_COST,
REPLAYS_PER_ROUND,
roundClearBonus,
sequenceLength,
START_LIVES,
tapPoints,
totalTaps,
type Step,
} from "./gameLogic";

interface Bulb {
  name: string;
  note: string;
  color: string;
  soft: string;
  symbol: string;
  freq: number;
  x: number;
  y: number;
  unlockRound: number;
}

// 型紙：支配色は墨紺#16233f/#1e2f52（60-70%）、副色は紙#fffaf0と
// 低彩度の鳥青#356a8f/#4a9bcb（20-30%）、差し色#f6b73cは10%以下で
// 点灯・成功の瞬間だけ（くちばし・点灯リング・クリア表示）。
// 窓明かりは面積・彩度・グローを落とした暖色#d3a24d。装飾の文字は紙/鳥青。
// 電球の意味色（色相・記号・ラベル維持）は芯だけに縮小し外周は墨/紙リング、
// 待機時は彩度を落とし点灯時のみ強く。光は暖色、影は冷たい紺rgba(8,15,32)。
const BULBS: Bulb[] = [
  { name: "赤", note: "ド", color: "#c25e5e", soft: "#e3a9a9", symbol: "★", freq: 523.25, x: 50, y: 7, unlockRound: 1 },
  { name: "金", note: "レ", color: "#c2a04e", soft: "#e3cf9a", symbol: "●", freq: 587.33, x: 29, y: 27, unlockRound: 1 },
  { name: "青", note: "ミ", color: "#5e8fc2", soft: "#a9c6e3", symbol: "◆", freq: 659.25, x: 71, y: 27, unlockRound: 1 },
  { name: "緑", note: "ソ", color: "#5ea887", soft: "#a9d8c2", symbol: "♥", freq: 783.99, x: 50, y: 47, unlockRound: 1 },
  { name: "桃", note: "ラ", color: "#c27ba6", soft: "#e3b3d0", symbol: "✿", freq: 880.0, x: 17, y: 50, unlockRound: 4 },
  { name: "水", note: "ド′", color: "#5ea6ad", soft: "#a9d4d8", symbol: "☾", freq: 1046.5, x: 83, y: 50, unlockRound: 4 },
  { name: "紫", note: "レ′", color: "#8b78b8", soft: "#c2b3e0", symbol: "▲", freq: 1174.66, x: 31, y: 74, unlockRound: 8 },
  { name: "橙", note: "ミ′", color: "#c2814f", soft: "#e3bd9a", symbol: "■", freq: 1318.51, x: 69, y: 74, unlockRound: 8 },
];

const INK = "rgba(8,15,32,0.55)"; // 影は冷たい紺の透明度で作る（光の暖色と色相差をつける）
const PRIMARY_BTN =
  "rounded-[12px] bg-[#356a8f] font-black text-[#fffaf0] shadow-[0_4px_0_rgba(8,15,32,0.45)] active:translate-y-[3px] active:shadow-[0_1px_0_rgba(8,15,32,0.45)] disabled:bg-[#1e2f52] disabled:text-[#aebfd6] disabled:shadow-none";
const SECONDARY_BTN =
  "rounded-[12px] border-2 border-[rgba(127,178,212,0.5)] bg-[#1e2f52] font-black text-[#fffaf0] shadow-[0_3px_0_rgba(8,15,32,0.45)] active:translate-y-[2px] active:shadow-[0_1px_0_rgba(8,15,32,0.45)] disabled:text-[#aebfd6] disabled:shadow-none";

type Screen = "title" | "game" | "result";
type Phase = "watch" | "input" | "shake" | "wrong" | "clear";

interface Mistake {
  round: number;
  position: number;
  expected: string;
  tapped: string;
}
interface Stats {
  base: number;
  speed: number;
  bonus: number;
}

const ZERO_STATS: Stats = { base: 0, speed: 0, bonus: 0 };

function roundMessage(round: number): string | null {
  if (isReverseRound(round)) return "逆再生！逆の順で";
  if (round === 4) return "音が2つ増えた";
  if (round === 6) return "和音が登場";
  if (round === 8) return "全8音そろった";
  if (round >= 12) return "長い歌";
  return null;
}

/** 起伏の波の名前。導入→点灯が進む→山場→緩和。 */
function waveLabel(round: number): string {
  if (isReverseRound(round)) return "山場";
  if (isReliefRound(round)) return "緩和";
  if (round <= 2) return "導入";
  if (round >= 12) return "長い歌";
  return "点灯中";
}

type Mood = "normal" | "happy" | "sad" | "tense" | "sing";

/** 青い鳥あおまる。体・腹・羽・くちばしだけの簡素な形。表情は目と口で切り替える。 */
function Aomaru({ mood, size = 56 }: { mood: Mood; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role="img"
      aria-label="あおまる"
      className={`shrink-0 ${mood === "happy" ? "anim-aomaru-jump" : "anim-aomaru-bob"}`}
    >
      <ellipse cx="32" cy="60" rx="13" ry="3" fill="#081020" opacity="0.35" />
      <path d="M26 57 L24 61 M38 57 L40 61" stroke="#f6b73c" strokeWidth="2.6" strokeLinecap="round" />
      <ellipse cx="32" cy="38" rx="22" ry="20" fill="#4a9bcb" />
      <ellipse cx="25" cy="29" rx="9" ry="6" fill="#fffaf0" opacity="0.22" transform="rotate(-24 25 29)" />
      <ellipse cx="32" cy="45" rx="12" ry="10" fill="#fffaf0" />
      <path d="M25 43 Q32 47 39 43 M26 48 Q32 52 38 48" stroke="#a9c6e3" strokeWidth="1.8" fill="none" strokeLinecap="round" />
      <path d="M32 19 Q31 9 24 6 Q29 13 28 19 Z" fill="#35749e" />
      <g className={mood === "sing" || mood === "happy" ? "anim-wing-l" : undefined} style={{ transformOrigin: "16px 34px" }}>
        <ellipse cx="13" cy="41" rx="5" ry="9" fill="#35749e" transform="rotate(16 13 41)" />
        <path d="M11 36 Q14 42 12 48" stroke="#16233f" strokeWidth="1.6" fill="none" opacity="0.35" />
      </g>
      <g className={mood === "sing" || mood === "happy" ? "anim-wing-r" : undefined} style={{ transformOrigin: "48px 34px" }}>
        <ellipse cx="51" cy="41" rx="5" ry="9" fill="#35749e" transform="rotate(-16 51 41)" />
        <path d="M53 36 Q50 42 52 48" stroke="#16233f" strokeWidth="1.6" fill="none" opacity="0.35" />
      </g>
      <circle cx="16" cy="38" r="3.4" fill="#e3a9a9" opacity="0.75" />
      <circle cx="48" cy="38" r="3.4" fill="#e3a9a9" opacity="0.75" />
      {mood === "happy" || mood === "sing" ? (
        <>
          <path d="M19 32 Q22 28 25 32" stroke="#16233f" strokeWidth="2.6" fill="none" strokeLinecap="round" />
          <path d="M39 32 Q42 28 45 32" stroke="#16233f" strokeWidth="2.6" fill="none" strokeLinecap="round" />
        </>
      ) : mood === "sad" ? (
        <>
          <path d="M19 29 L25 32 M25 29 L19 32" stroke="#16233f" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M39 29 L45 32 M45 29 L39 32" stroke="#16233f" strokeWidth="2.4" strokeLinecap="round" />
        </>
      ) : (
        <>
          <circle cx="22" cy="31" r="3" fill="#16233f" />
          <circle cx="42" cy="31" r="3" fill="#16233f" />
          {mood === "tense" && (
            <>
              <path d="M18 25 L26 27" stroke="#16233f" strokeWidth="2.4" strokeLinecap="round" />
              <path d="M46 25 L38 27" stroke="#16233f" strokeWidth="2.4" strokeLinecap="round" />
            </>
          )}
        </>
      )}
      {mood === "sing" ? (
        <ellipse cx="32" cy="39" rx="4.5" ry="5.5" fill="#16233f" />
      ) : (
        <path d="M27 36 L37 36 L32 42 Z" fill="#f6b73c" />
      )}
      <path d="M17 47 Q32 54 47 47 L47 52 Q32 59 17 52 Z" fill="#c25e5e" />
      <path d="M20 49 Q32 55 44 49" stroke="#fffaf0" strokeWidth="1.6" fill="none" opacity="0.55" />
      <g className="anim-scarf" style={{ transformOrigin: "44px 51px" }}>
        <path d="M43 51 L50 51 L48 61 L44 58 L41 61 Z" fill="#c25e5e" />
      </g>
    </svg>
  );
}

/** あおまる商店街。点いた建物は窓が金色、未点灯はシルエット。
 *  partialBuilding は「いま歌っている建物」で、正しい1音ごとに窓が点く。 */
function Street({
  litBuildings,
  compact = false,
  partialBuilding = -1,
  partialRatio = 0,
  darkFlash = false,
  hideNames = false,
  rainbow = false,
}: {
  litBuildings: ReadonlySet<number>;
  compact?: boolean;
  partialBuilding?: number;
  partialRatio?: number;
  darkFlash?: boolean;
  hideNames?: boolean;
  /** 全棟点灯のフィナーレ：窓が虹色に点く。 */
  rainbow?: boolean;
}) {
  return (
    <div
      className="relative"
      role="img"
      aria-label={`商店街 ${litBuildings.size}棟点灯、全${BUILDINGS.length}棟`}
      style={darkFlash ? { opacity: 0.45 } : undefined}
    >
      {/* 遠景：奥の屋根並み */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-5 flex items-end justify-center gap-2 opacity-25">
        {BUILDINGS.map((name, i) => (
          <span key={name} className="relative block w-[6%]" style={{ height: (compact ? 26 : 58) + ((i * 11) % 20), background: "#1e2f52", borderRadius: "8px 8px 0 0", opacity: 0.6 }}>
            <span className="absolute left-[30%] top-[26%] block h-[4px] w-[4px]" style={{ background: i % 3 ? "#c9a45c" : "#16233f", opacity: 0.55 }} />
          </span>
        ))}
      </div>
      <div className="relative flex items-end justify-center gap-1">
      {BUILDINGS.map((name, i) => {
        const litB = litBuildings.has(i);
        const isPartial = i === partialBuilding && !litB;
        const litWindows = litB ? 4 : isPartial ? Math.round(partialRatio * 4) : 0;
        const h = compact ? 28 + ((i * 7) % 12) : 64 + ((i * 13) % 32);
        const awning = ["#a85f5f", "#5f8f78", "#a98d55", "#5f7fa3"][i % 4];
        return (
          <div key={name} className="flex w-[7.2%] flex-col items-center">
            {/* 屋根：形を棟ごとに変える */}
            <span aria-hidden="true" className="block w-[112%]" style={{ height: compact ? 5 : 9, background: INK, clipPath: i % 3 === 0 ? "polygon(50% 0,100% 100%,0 100%)" : i % 3 === 1 ? "polygon(12% 0,88% 0,100% 100%,0 100%)" : "polygon(0 55%,100% 55%,100% 100%,0 100%)", boxShadow: "0 2px 0 rgba(8,15,32,.35)" }} />
            <div
              className="relative grid w-full grid-cols-2 content-start justify-items-center gap-1 px-1 pt-2"
              style={{
                height: h,
                background: INK,
                boxShadow: "inset -4px 0 0 rgba(8,15,32,.38), inset 2px 0 0 rgba(255,250,240,.07), 3px 0 0 rgba(8,15,32,.25)",
              }}
            >
              {[0, 1, 2, 3].map((w) => (
                <span
                  key={w}
                  className={`relative block h-[6px] w-[72%] ${w < litWindows ? "anim-window" : ""}`}
                  style={{
                    background: w < litWindows ? (rainbow ? ["#c25e5e", "#c2814f", "#c2a04e", "#5ea887", "#5e8fc2", "#8b78b8"][(i + w) % 6] : "#d3a24d") : "#1e2f52",
                    boxShadow: w < litWindows ? (rainbow ? "0 0 7px 1px rgba(246,183,60,.55), inset 0 -2px 0 rgba(8,15,32,.35)" : "0 0 3px 0 rgba(211,162,77,.3), inset 0 -2px 0 rgba(8,15,32,.35)") : "inset 0 0 0 1px rgba(8,15,32,.3)",
                    animationDelay: `${w * 90}ms`,
                  }}
                >
                  <span aria-hidden="true" className="absolute inset-y-0 left-1/2 w-px bg-[#081020]/40" /><span aria-hidden="true" className="absolute inset-x-0 top-1/2 h-px bg-[#081020]/40" />
                </span>
              ))}
              {/* 縦看板 */}
              <span aria-hidden="true" className="absolute -right-[3px] top-1 flex w-[7px] flex-col items-center gap-[3px] py-[3px]" style={{ background: litB || isPartial ? "#fffaf0" : "#1e2f52", boxShadow: "2px 2px 0 rgba(8,15,32,.4)" }}>
                <span className="block h-[4px] w-[4px] rounded-full" style={{ background: awning }} />
                <span className="block h-[4px] w-[4px] rounded-full" style={{ background: litB ? "#d3a24d" : "rgba(255,250,240,0.35)" }} />
              </span>
              {/* 布のひさし（縞） */}
              <span aria-hidden="true" className="absolute inset-x-0 bottom-0 flex" style={{ height: compact ? 4 : 8 }}>
                {[0,1,2,3].map((k) => (
                  <span key={k} className="h-full flex-1" style={{ background: k % 2 ? "rgba(255,250,240,0.85)" : awning, opacity: litB || isPartial ? 0.55 : 0.18, boxShadow: "0 2px 2px rgba(8,15,32,.4)" }} />
                ))}
              </span>
            </div>
            {/* 地面への映り込み */}
            <span aria-hidden="true" className="mt-[2px] flex h-[9px] w-[86%] justify-center gap-[3px]">
              {[0,1,2].map((k)=>(
                <span key={k} className="block w-[3px]" style={{ height: 5 + ((i + k) % 3) * 2, background: litWindows ? "#d3a24d" : "#1e2f52", opacity: litWindows ? 0.1 + litWindows * 0.04 : 0.25, borderRadius: 999 }} />
              ))}
            </span>
            {!compact && !hideNames && (
              <span
                className="mt-1 px-[2px] py-1 text-[14px] font-bold leading-none"
                style={{
                  color: litB ? "#16233f" : "#aebfd6",
                  background: litB ? "#fffaf0" : "transparent",
                  boxShadow: litB ? "2px 2px 0 rgba(8,15,32,.35)" : "none",
                  writingMode: "vertical-rl",
                }}
              >
                {litB ? name : "？"}
              </span>
            )}
          </div>
        );
      })}
      </div>
      {/* 近景：石畳の地面 */}
      <div aria-hidden="true" className="pointer-events-none relative mx-auto mt-1 max-w-full opacity-30">
        {[0,1].map((row)=>(
          <div key={row} className="flex justify-center gap-1" style={{ marginTop: row ? 2 : 0, paddingLeft: row ? 12 : 0 }}>
            {Array.from({ length: 13 }).map((_, i) => (
              <span key={i} className="h-[4px] flex-1" style={{ background: (i + row) % 2 ? "#1e2f52" : "rgba(127,178,212,0.32)", borderRadius: 999 }} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}


/** 遠景〜近景の層：月・星・奥の屋根・電飾のワイヤー・雪。操作には触れない。 */
function Backdrop() {
  const stars: [number,number][] = [[8,28],[30,22],[62,26],[88,30],[45,36]];
  const snow: [number,number][] = [[12,1],[38,4],[66,2],[90,5]];
  const wire = (y:number, sag:number) => `M-10 ${y} Q 110 ${y+sag} 220 ${y} T 450 ${y}`;
  const bulbsOnWire = (y:number, sag:number) => Array.from({length:11}).map((_,i)=>{
    const x=8+i*42; const t=(x%220)/220; const yy=y + sag*2*t*(1-t)*2 - 2;
    return <g key={i}><line x1={x} y1={yy} x2={x} y2={yy+5} stroke="rgba(8,15,32,0.55)" strokeWidth="2"/><circle cx={x} cy={yy+8} r="2.6" fill={i%3?"#fffaf0":"#c9a45c"} className="anim-twinkle" style={{animationDelay:`${i*0.35}s`}} /></g>;
  });
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden opacity-45">
      <svg className="absolute inset-x-0 top-0 h-[240px] w-full" viewBox="0 0 440 240" preserveAspectRatio="none">
        {/* 月：見出しの右、ボタンと重ならない位置 */}
        <circle cx="414" cy="118" r="15" fill="#fffaf0" opacity="0.5" />
        <circle cx="406" cy="112" r="13" fill="#16233f" />
        {stars.map(([x,y],i)=>(<circle key={i} cx={x*4.4} cy={y*2.2} r={1.3} fill="#fffaf0" opacity="0.6" className="anim-twinkle" style={{animationDelay:`${i*0.5}s`}} />))}
        {/* 電飾ワイヤーは最上部だけ。文字の行には掛けない */}
        <path d={wire(2,13)} stroke="rgba(8,15,32,0.55)" strokeWidth="2.5" fill="none" />
        {bulbsOnWire(2,13)}
      </svg>
      {snow.map(([x,d],i)=>(
        <span key={i} className="anim-snow absolute top-[-8px] block h-[4px] w-[4px] rounded-full bg-[#fffaf0]" style={{ left:`${x}%`, animationDelay:`${-d}s`, opacity:0.4 }} />
      ))}
      {/* 近景：左は手前の屋根影、右は手前の木。石畳が下端に続く */}
      <svg className="absolute inset-x-0 bottom-0 h-[150px] w-full opacity-60" viewBox="0 0 440 150" preserveAspectRatio="none">
        <polygon points="0,150 0,86 58,58 116,86 116,150" fill="rgba(8,15,32,0.22)" />
        <polygon points="0,86 58,58 116,86 104,86 58,66 12,86" fill="#fffaf0" opacity="0.15" />
        <rect x="25" y="103" width="10" height="8" fill="#d3a24d" opacity="0.55" />
        <rect x="73" y="111" width="10" height="8" fill="#d3a24d" opacity="0.4" />
        {/* 手前の木：影・枝の雪・ガーランド・幹 */}
        <polygon points="398,18 430,74 366,74" fill="rgba(8,15,32,0.22)" />
        <polygon points="398,52 438,112 358,112" fill="rgba(8,15,32,0.22)" />
        <path d="M366 74 Q398 66 430 74 M358 112 Q398 102 438 112" stroke="#fffaf0" strokeWidth="2.4" fill="none" opacity="0.4" />
        <path d="M374 62 Q398 72 422 62 M366 98 Q398 110 430 98" stroke="#c9a45c" strokeWidth="2" strokeDasharray="4 4" fill="none" opacity="0.55" />
        <rect x="392" y="112" width="12" height="24" fill="rgba(8,15,32,0.55)" />
        <path d="M396 112 L396 136 M401 112 L401 136" stroke="#fffaf0" strokeWidth="1.2" opacity="0.25" />
        {/* 石畳 */}
        {[0,1,2,3,4,5,6,7,8,9,10,11].map((i)=>(
          <ellipse key={i} cx={18+i*37} cy={142-(i%2)*5} rx="15" ry="3.4" fill={i%2?"#1e2f52":"rgba(127,178,212,0.28)"} />
        ))}
      </svg>
    </div>
  );
}

/** 成功時の紙吹雪と星。 */
function ClearSparkles() {
  const pieces = ["#f6b73c","#fffaf0","#c25e5e","#5ea887","#5e8fc2"];
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      {Array.from({length:14}).map((_,i)=>(
        <span key={i} className="anim-confetti absolute top-[-16px] block" style={{ left:`${(i*37)%100}%`, width:i%3?7:10, height:i%3?11:7, background:pieces[i%pieces.length], animationDelay:`${(i%9)*0.09}s`, borderRadius:2 }} />
      ))}
      {[[18,26],[50,16],[82,28],[34,42],[68,44]].map(([x,y],i)=>(
        <span key={i} className="anim-sparkle absolute text-[22px] font-black text-[#f6b73c]" style={{ left:`${x}%`, top:`${y}%`, animationDelay:`${i*0.12}s`, textShadow:"0 2px 0 rgba(8,15,32,.35)" }}>✦</span>
      ))}
    </div>
  );
}

const BUILDINGS_KEY = "iroate-buildings-v1";

function loadBuildings(): Set<number> {
  try {
    const raw = localStorage.getItem(BUILDINGS_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return new Set();
    return new Set(arr.filter((n): n is number => typeof n === "number" && n >= 0 && n < BUILDINGS.length));
  } catch {
    return new Set();
  }
}

export function App() {
  const queryClient = useQueryClient();
  const statsQuery = useQuery({
    queryKey: ["stats"],
    queryFn: () => api.getStats({}),
  });

  const [screen, setScreen] = useState<Screen>("title");
  const [phase, setPhase] = useState<Phase>("watch");
  const [round, setRound] = useState(1);
  const [lives, setLives] = useState(START_LIVES);
  const [score, setScore] = useState(0);
  const [stats, setStats] = useState<Stats>(ZERO_STATS);
  const [sequence, setSequence] = useState<Step[]>([]);
  const [stepIndex, setStepIndex] = useState(0);
  const [doneInStep, setDoneInStep] = useState<number[]>([]);
  const [lit, setLit] = useState<number[]>([]);
  // 手がかりの光（点灯済み建物の音）。再生中だけ、通常より長く明るく光る。
  const [clueLit, setClueLit] = useState<number[]>([]);
  const [choiceReady, setChoiceReady] = useState(false);
  const [replaysUsed, setReplaysUsed] = useState(0);
  const [mistakes, setMistakes] = useState<Mistake[]>([]);
  const [banner, setBanner] = useState<string | null>(null);
  const [shakeBulb, setShakeBulb] = useState<number | null>(null);
  const [playbackKey, setPlaybackKey] = useState(0);
  const [isNewBest, setIsNewBest] = useState(false);
  const [paused, setPaused] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "pending" | "failed" | "saved">("idle");
  const [soundOn, setSoundOn] = useState<boolean>(() => {
    try {
      return localStorage.getItem("illumination-sound") !== "off";
    } catch {
      return true;
    }
  });
  // 建物コレクション（図鑑）。点灯した棟は再訪でも残る。
  const [collection, setCollection] = useState<Set<number>>(() => loadBuildings());
  const [runLit, setRunLit] = useState<Set<number>>(new Set());
  const [betActive, setBetActive] = useState(false);
  const [watchStep, setWatchStep] = useState(0);
  const [singing, setSinging] = useState(false);
  const [lastMelody, setLastMelody] = useState("");
  const [goldClaimed, setGoldClaimed] = useState(false);
  const [lastMistake, setLastMistake] = useState<{ position: number; expected: string; tapped: string } | null>(null);

  const audioRef = useRef<AudioContext | null>(null);
  const soundOnRef = useRef(soundOn);
  const lastTapAtRef = useRef(0);
  const snapshotRef = useRef<{ score: number; stats: Stats }>({ score: 0, stats: ZERO_STATS });
  const gameIdRef = useRef(0);
  const recordedRef = useRef(0);
  const prevBestRef = useRef(0);
  const flashTimerRef = useRef<number | undefined>(undefined);
  const singTimerRef = useRef<number | undefined>(undefined);
  const correctHintRef = useRef<number | null>(null);
  // Synchronous mirrors of game state: pointerdown taps (fast repeats,
  // two-finger chords) can arrive before React re-renders, so handleTap
  // reads and writes these refs first and mirrors into state for display.
  const screenRef = useRef<Screen>("title");
  const phaseRef = useRef<Phase>("watch");
  const roundRef = useRef(1);
  const livesRef = useRef(START_LIVES);
  const scoreRef = useRef(0);
  const statsRef = useRef<Stats>(ZERO_STATS);
  const sequenceRef = useRef<Step[]>([]);
  const stepIndexRef = useRef(0);
  const doneInStepRef = useRef<number[]>([]);
  const replaysUsedRef = useRef(0);
  const pausedRef = useRef(false);
  const betRef = useRef(false);
  const runLitRef = useRef<Set<number>>(new Set());
  const goldClaimedRef = useRef(false);
  const lastAcceptedTapRef = useRef<{ bulb: number; at: number }>({ bulb: -1, at: 0 });
  const lastStartRef = useRef(0);
  const lastRunRef = useRef<{
    score: number;
    roundReached: number;
    maxLength: number;
    rank: string;
    mistakes: number;
  } | null>(null);

  const changePhase = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  }, []);
  const setPausedBoth = useCallback((p: boolean) => {
    pausedRef.current = p;
    setPaused(p);
  }, []);

  const expected = useMemo(() => expectedSteps(sequence, round), [sequence, round]);
  const activeCount = activeColorCount(round);
  const completedTaps =
    expected.slice(0, stepIndex).reduce((s, st) => s + st.length, 0) + doneInStep.length;

  // ---- audio -------------------------------------------------------------
  // Stable identity (reads soundOn via ref) so toggling sound mid-playback
  // does not restart the sequence the player is watching.
  const tone = useCallback(
    (freq: number, delay = 0, dur = 0.28, type: OscillatorType = "triangle", gain = 0.16) => {
      if (!soundOnRef.current) return;
      try {
        audioRef.current ??= new AudioContext();
        const ctx = audioRef.current;
        if (ctx.state === "suspended") void ctx.resume();
        const t0 = ctx.currentTime + delay;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t0);
        g.gain.setValueAtTime(gain, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
        osc.connect(g).connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + dur + 0.02);
        // chiptune sparkle: quiet square octave above
        const osc2 = ctx.createOscillator();
        const g2 = ctx.createGain();
        osc2.type = "square";
        osc2.frequency.setValueAtTime(freq * 2, t0);
        g2.gain.setValueAtTime(gain * 0.18, t0);
        g2.gain.exponentialRampToValueAtTime(0.001, t0 + dur * 0.7);
        osc2.connect(g2).connect(ctx.destination);
        osc2.start(t0);
        osc2.stop(t0 + dur);
      } catch {
        // audio unavailable; game continues silently
      }
    },
    [],
  );

  const playBulb = useCallback(
    (idx: number, delay = 0) => {
      const bulb = BULBS[idx];
      if (bulb) tone(bulb.freq, delay);
    },
    [tone],
  );

  const toggleSound = () => {
    const next = !soundOnRef.current;
    soundOnRef.current = next;
    setSoundOn(next);
    try {
      localStorage.setItem("illumination-sound", next ? "on" : "off");
    } catch {
      /* ignore */
    }
  };

  const quitToTitle = () => {
    // Cancel pending flash timers so they cannot hijack the next game.
    window.clearTimeout(flashTimerRef.current);
    setShakeBulb(null);
    setLit([]);
    setClueLit([]);
    setBanner(null);
    setPausedBoth(false);
    screenRef.current = "title";
    setScreen("title");
  };

  const pauseGame = useCallback(() => {
    if (screenRef.current !== "game" || pausedRef.current) return;
    window.clearTimeout(flashTimerRef.current);
    setLit([]);
    setClueLit([]);
    setPausedBoth(true);
  }, [setPausedBoth]);

  const resumeGame = () => {
    setPausedBoth(false);
    // Paused time must not eat the speed bonus.
    lastTapAtRef.current = performance.now();
  };

  // ---- game flow ---------------------------------------------------------
  const startRound = useCallback(
    (r: number, snap: { score: number; stats: Stats }, bet = false) => {
      snapshotRef.current = snap;
      scoreRef.current = snap.score;
      statsRef.current = snap.stats;
      roundRef.current = r;
      betRef.current = bet;
      goldClaimedRef.current = false;
      setBetActive(bet);
      setGoldClaimed(false);
      setLastMistake(null);
      // 賭けると手がかりは消える。安全に進むと点いた店の音が歌に一度は現れる。
      const seq = createSequence(
        r,
        Math.random,
        bet ? BET_EXTRA_LENGTH : 0,
        clueBulbs(runLitRef.current, bet),
      );
      setLastMelody(seq.map((st) => st.map((b) => BULBS[b]?.note ?? "?").join("＋")).join("・"));
      correctHintRef.current = null;
      setWatchStep(0);
      sequenceRef.current = seq;
      stepIndexRef.current = 0;
      doneInStepRef.current = [];
      replaysUsedRef.current = 0;
      setRound(r);
      setSequence(seq);
      setStepIndex(0);
      setDoneInStep([]);
      setReplaysUsed(0);
      setLit([]);
    setClueLit([]);
      setChoiceReady(false);
      setBanner(roundMessage(r));
      changePhase("watch");
      setPlaybackKey((k) => k + 1);
    },
    [changePhase],
  );

  const startGame = () => {
    // Ignore double-taps on start/retry so one tap starts exactly one game.
    const now = performance.now();
    if (now - lastStartRef.current < 400) return;
    lastStartRef.current = now;
    window.clearTimeout(flashTimerRef.current);
    setShakeBulb(null);
    gameIdRef.current += 1;
    prevBestRef.current = statsQuery.data?.bestScore ?? 0;
    setIsNewBest(false);
    setSaveState("idle");
    setPausedBoth(false);
    livesRef.current = START_LIVES;
    scoreRef.current = 0;
    statsRef.current = ZERO_STATS;
    setLives(START_LIVES);
    setScore(0);
    setStats(ZERO_STATS);
    setMistakes([]);
    runLitRef.current = new Set();
    setRunLit(new Set());
    screenRef.current = "game";
    setScreen("game");
    // unlock audio inside the tap gesture
    tone(783.99, 0, 0.15);
    startRound(1, { score: 0, stats: ZERO_STATS });
  };

  const recordRun = useMutation({
    mutationFn: (args: {
      score: number;
      roundReached: number;
      maxLength: number;
      rank: string;
      mistakes: number;
    }) => api.recordRun(args),
    onMutate: () => setSaveState("pending"),
    onSuccess: (res) => {
      setSaveState("saved");
      if (res.isBestScore) setIsNewBest(true);
      void queryClient.invalidateQueries({ queryKey: ["stats"] });
    },
    onError: () => {
      // Result screen shows a retry button; best display already falls
      // back to the pre-game best comparison.
      setSaveState("failed");
    },
  });

  const retrySave = () => {
    if (lastRunRef.current && saveState !== "pending") {
      recordRun.mutate(lastRunRef.current);
    }
  };

  const finishGame = useCallback(() => {
    screenRef.current = "result";
    setScreen("result");
    setLit([]);
    setClueLit([]);
    if (recordedRef.current !== gameIdRef.current) {
      recordedRef.current = gameIdRef.current;
      const finalScore = scoreRef.current;
      const finalRound = roundRef.current;
      if (finalScore > prevBestRef.current && prevBestRef.current > 0) setIsNewBest(true);
      if (prevBestRef.current === 0 && finalScore > 0) setIsNewBest(true);
      const args = {
        score: finalScore,
        roundReached: finalRound,
        maxLength: sequenceLength(finalRound),
        rank: rankFor(finalRound).rank,
        mistakes: mistakes.length,
      };
      lastRunRef.current = args;
      recordRun.mutate(args);
    }
    // recordRun identity changes per render; guarded by recordedRef
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mistakes.length]);

  // Playback: 光る歌を一定テンポで、3音のかたまりごとに一拍置いて流す。
  // While paused no timers run; on resume playback restarts from the top
  // so no note is ever missed.
  useEffect(() => {
    if (paused) return;
    if (screen !== "game" || phase !== "watch") return;
    if (sequence.length === 0) return;
    const timers: number[] = [];
    const interval = playbackInterval(round);
    const startDelay = banner ? 1300 : 650;
    // 点いた店の音だけ長く明るく。賭けた歌では手がかりは消え、全部ふつうの光。
    const clues = clueBulbs(runLitRef.current, betRef.current);
    setWatchStep(0);
    sequence.forEach((step, i) => {
      const at = startDelay + playbackTimeMs(i);
      const clueStep = step.filter((b) => clues.has(b));
      const nextAt =
        i + 1 < sequence.length
          ? startDelay + playbackTimeMs(i + 1)
          : at + interval + 300;
      timers.push(
        window.setTimeout(() => {
          setLit(step);
          setClueLit(clueStep);
          setWatchStep(i + 1);
          step.forEach((b) => playBulb(b));
        }, at),
      );
      if (clueStep.length > 0) {
        // ふつうの音は先に消え、手がかりだけ次の音の直前まで残る。
        timers.push(
          window.setTimeout(() => setLit(clueStep), at + interval * 0.68),
        );
        timers.push(
          window.setTimeout(
            () => {
              setLit([]);
              setClueLit([]);
            },
            Math.max(at + interval * 0.95, Math.min(at + interval * 1.6, nextAt - 70)),
          ),
        );
      } else {
        timers.push(
          window.setTimeout(() => {
            setLit([]);
            setClueLit([]);
          }, at + interval * 0.68),
        );
      }
    });
    timers.push(
      window.setTimeout(
        () => {
          setLit([]);
    setClueLit([]);
          setBanner(null);
          changePhase("input");
          lastTapAtRef.current = performance.now();
        },
        startDelay + playbackTimeMs(sequence.length - 1) + interval + 300,
      ),
    );
    return () => timers.forEach((t) => window.clearTimeout(t));
    // banner is read once at playback start; including it would restart playback
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, phase, sequence, round, playbackKey, paused, playBulb, changePhase]);

  // Clear celebration: 虹色点灯。ラウンド1だけ自動で次へ（初成功の勢い）、
  // 以降は「賭ける／安全に進む」を選ぶリスクの波。
  useEffect(() => {
    if (paused) return;
    if (screen !== "game" || phase !== "clear") return;
    setClueLit([]);
    const finale = isFinale(runLitRef.current.size);
    const timers: number[] = [];
    if (finale) {
      // フィナーレ：全棟点灯の虹色が波になって駆け抜けてから、次を選ぶ。
      for (let i = 0; i < activeCount; i++) {
        timers.push(
          window.setTimeout(() => {
            setLit(BULBS.slice(0, i + 1).map((_, k) => k));
            playBulb(i);
          }, i * 170),
        );
      }
      timers.push(
        window.setTimeout(() => {
          setLit(BULBS.slice(0, activeCount).map((_, i) => i));
          for (let i = 0; i < activeCount; i++) playBulb(i, i * 0.07);
        }, activeCount * 170 + 250),
      );
    } else {
      setLit(BULBS.slice(0, activeCount).map((_, i) => i));
      for (let i = 0; i < activeCount; i++) playBulb(i, i * 0.09);
    }
    if (roundRef.current > 1) {
      timers.push(
        window.setTimeout(() => setChoiceReady(true), finale ? 2600 : 0),
      );
      return () => timers.forEach((t) => window.clearTimeout(t));
    }
    const t = window.setTimeout(() => {
      startRound(roundRef.current + 1, { score: scoreRef.current, stats: statsRef.current });
    }, 1600);
    return () => {
      window.clearTimeout(t);
      timers.forEach((x) => window.clearTimeout(x));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, phase, paused]);

  const chooseNext = (bet: boolean) => {
    if (phaseRef.current !== "clear" || pausedRef.current) return;
    startRound(
      roundRef.current + 1,
      { score: scoreRef.current, stats: statsRef.current },
      bet,
    );
  };

  const recoverLife = () => {
    if (phaseRef.current !== "input" || pausedRef.current) return;
    if (livesRef.current >= START_LIVES || scoreRef.current < RECOVER_COST) return;
    livesRef.current += 1;
    scoreRef.current -= RECOVER_COST;
    snapshotRef.current = {
      score: Math.max(0, snapshotRef.current.score - RECOVER_COST),
      stats: snapshotRef.current.stats,
    };
    statsRef.current = { ...statsRef.current, bonus: statsRef.current.bonus - RECOVER_COST };
    setLives(livesRef.current);
    setScore(scoreRef.current);
    setStats(statsRef.current);
    tone(1046.5, 0, 0.3);
  };

  // 間違い：不協和音のあと、正解の音を1回だけ示して入力に戻る。
  // 歌全体は流し直さない（もう一度聞くは1回だけの制限性）。
  useEffect(() => {
    if (paused) return;
    if (screen !== "game" || phase !== "shake") return;
    const t = window.setTimeout(() => {
      setShakeBulb(null);
      const hint = correctHintRef.current;
      if (hint !== null) {
        setClueLit([]);
        setLit([hint]);
        playBulb(hint);
        const b = BULBS[hint];
        setBanner(`正解「${b?.name}・${b?.note}」`);
      }
      changePhase("wrong");
    }, 650);
    return () => window.clearTimeout(t);
  }, [screen, phase, paused, changePhase, playBulb]);

  useEffect(() => {
    if (paused) return;
    if (screen !== "game" || phase !== "wrong") return;
    const t = window.setTimeout(() => {
      setLit([]);
    setClueLit([]);
      setBanner(null);
      correctHintRef.current = null;
      if (livesRef.current <= 0) {
        finishGame();
      } else {
        changePhase("input");
        lastTapAtRef.current = performance.now();
      }
    }, 1300);
    return () => window.clearTimeout(t);
  }, [screen, phase, paused, changePhase, finishGame]);

  // Backgrounding the tab auto-pauses: no timer advances while hidden,
  // and the player resumes explicitly when ready.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") pauseGame();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [pauseGame]);

  // Title twinkle.
  useEffect(() => {
    if (screen !== "title") return;
    let tick = 0;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      tick += 1;
      setClueLit([]);
      setLit([tick % 8, (tick + 3) % 8, (tick + 5) % 8]);
    }, 480);
    return () => window.clearInterval(id);
  }, [screen]);

  const handleTap = (idx: number) => {
    // Judged on pointerdown (see BulbBoard) against synchronous refs, so
    // fast repeats and two-finger chords are never lost to re-render lag.
    if (screenRef.current !== "game" || phaseRef.current !== "input" || pausedRef.current) return;
    const roundNow = roundRef.current;
    if (idx >= activeColorCount(roundNow)) return;
    // A second finger / double-press on a bulb already counted in this
    // chord step is not a mistake; ignore it instead of penalising.
    if (doneInStepRef.current.includes(idx)) return;
    const nowMs = performance.now();
    const last = lastAcceptedTapRef.current;
    if (last.bulb === idx && nowMs - last.at < 50) return; // contact bounce
    const expectedNow = expectedSteps(sequenceRef.current, roundNow);
    const stepNow = stepIndexRef.current;
    const judgement = judgeTap(expectedNow, stepNow, doneInStepRef.current, idx);
    lastAcceptedTapRef.current = { bulb: idx, at: nowMs };
    window.clearTimeout(flashTimerRef.current);

    if (judgement.result === "wrong") {
      // 不協和音：半音ぶつけて「外した」ことを耳で分かるようにする。
      tone(233.08, 0, 0.45, "sawtooth", 0.08);
      tone(246.94, 0, 0.45, "sawtooth", 0.08);
      correctHintRef.current = judgement.expectedBulbs[0] ?? null;
      navigator.vibrate?.(180);
      setShakeBulb(idx);
      setClueLit([]);
      setClueLit([]);
    setLit([idx]);
      const expectedLabel = judgement.expectedBulbs
        .map((b) => `${BULBS[b]?.symbol ?? ""}${BULBS[b]?.name ?? "?"}・${BULBS[b]?.note ?? "?"}`)
        .join(" か ");
      const tappedLabel = `${BULBS[idx]?.symbol ?? ""}${BULBS[idx]?.name ?? "?"}・${BULBS[idx]?.note ?? "?"}`;
      setLastMistake({ position: judgement.position, expected: expectedLabel, tapped: tappedLabel });
      setMistakes((m) => [
        ...m,
        { round: roundNow, position: judgement.position, expected: expectedLabel, tapped: tappedLabel },
      ]);
      livesRef.current -= 1;
      goldClaimedRef.current = false;
      setGoldClaimed(false);
      scoreRef.current = snapshotRef.current.score;
      statsRef.current = snapshotRef.current.stats;
      stepIndexRef.current = 0;
      doneInStepRef.current = [];
      setLives(livesRef.current);
      setScore(scoreRef.current);
      setStats(statsRef.current);
      setStepIndex(0);
      setDoneInStep([]);
      setBanner(null);
      changePhase("shake"); // lock input; shake effect moves to "wrong"
      return;
    }

    playBulb(idx);
    setClueLit([]);
    setLit([idx]);
    setSinging(true);
    window.clearTimeout(singTimerRef.current);
    singTimerRef.current = window.setTimeout(() => setSinging(false), 420);
    flashTimerRef.current = window.setTimeout(() => {
      setLit([]);
      setClueLit([]);
    }, 230);
    const pts = tapPoints(nowMs - lastTapAtRef.current);
    lastTapAtRef.current = nowMs;
    const chordBonus =
      judgement.result !== "correct" && (expectedNow[stepNow]?.length ?? 1) === 2
        ? CHORD_BONUS
        : 0;
    // 驚き：金の電球を正しく押すと1ラウンド1回だけボーナス。
    const goldBonus =
      idx === GOLD_BULB && roundNow >= 3 && !goldClaimedRef.current ? GOLD_BONUS : 0;
    if (goldBonus > 0) {
      goldClaimedRef.current = true;
      setGoldClaimed(true);
      tone(1567.98, 0.08, 0.35);
    }
    const gained = pts.base + pts.speed + chordBonus + goldBonus;
    const newStats: Stats = {
      base: statsRef.current.base + pts.base,
      speed: statsRef.current.speed + pts.speed,
      bonus: statsRef.current.bonus + chordBonus + goldBonus,
    };

    if (judgement.result === "round-complete") {
      const bonus = roundClearBonus(roundNow) * (betRef.current ? 2 : 1);
      statsRef.current = { ...newStats, bonus: newStats.bonus + bonus };
      scoreRef.current += gained + bonus;
      setStats(statsRef.current);
      setScore(scoreRef.current);
      // 建物コレクション：このラウンドの棟が点く（図鑑に保存）。
      const bIdx = buildingForRound(roundNow);
      runLitRef.current = new Set(runLitRef.current).add(bIdx);
      setRunLit(runLitRef.current);
      setCollection((prev) => {
        const next = new Set(prev).add(bIdx);
        try {
          localStorage.setItem(BUILDINGS_KEY, JSON.stringify([...next]));
        } catch {
          /* 保存できなくてもゲームは続く */
        }
        return next;
      });
      setBanner(`+${bonus}点${betRef.current ? "（2倍）" : ""}`);
      changePhase("clear");
      return;
    }
    statsRef.current = newStats;
    scoreRef.current += gained;
    setStats(newStats);
    setScore(scoreRef.current);
    if (judgement.result === "step-complete") {
      stepIndexRef.current = stepNow + 1;
      doneInStepRef.current = [];
      setStepIndex(stepIndexRef.current);
      setDoneInStep([]);
    } else {
      doneInStepRef.current = [...doneInStepRef.current, idx];
      setDoneInStep(doneInStepRef.current);
    }
  };

  const handleReplay = () => {
    if (phaseRef.current !== "input" || pausedRef.current || !canReplay(replaysUsedRef.current)) return;
    replaysUsedRef.current += 1;
    // 代償：もう一度見るたび減点（0未満にはしない）。
    const cost = Math.min(REPLAY_COST, snapshotRef.current.score);
    snapshotRef.current = {
      score: snapshotRef.current.score - cost,
      stats: { ...snapshotRef.current.stats, bonus: snapshotRef.current.stats.bonus - cost },
    };
    scoreRef.current = snapshotRef.current.score;
    statsRef.current = snapshotRef.current.stats;
    stepIndexRef.current = 0;
    doneInStepRef.current = [];
    setReplaysUsed(replaysUsedRef.current);
    setScore(scoreRef.current);
    setStats(statsRef.current);
    setStepIndex(0);
    setDoneInStep([]);
    goldClaimedRef.current = false;
    setGoldClaimed(false);
    setBanner(`-${REPLAY_COST}点`);
    changePhase("watch");
    setPlaybackKey((k) => k + 1);
  };

  const remainingTaps = totalTaps(expected) - completedTaps;
  const chordStep = (expected[stepIndex]?.length ?? 1) === 2;
  const watchRemainSec = Math.max(
    1,
    Math.ceil(
      (playbackTimeMs(Math.max(sequence.length - 1, 0)) -
        playbackTimeMs(Math.max(watchStep - 1, 0))) /
        1000,
    ),
  );
  const phaseSub =
    phase === "watch"
      ? `${totalTaps(expected)}音・あと約${watchRemainSec}秒`
      : phase === "input"
        ? remainingTaps === 1
          ? "最後の1音！"
          : chordStep
            ? `和音・あと${remainingTaps}音`
            : `あと${remainingTaps}音`
        : phase === "clear"
          ? `${BUILDINGS[buildingForRound(round)]} 点灯！`
          : lastMistake
            ? `${lastMistake.position}音目：正解は「${lastMistake.expected}」`
            : "";
  const best = statsQuery.data;
  const displayBestScore = Math.max(best?.bestScore ?? 0, screen === "result" ? score : 0);
  const displayBestRound = Math.max(best?.bestRound ?? 0, screen === "result" ? round : 0);

  return (
    <div className="flex min-h-dvh items-center justify-center bg-[#16233f]">
      <div
        className="relative w-full max-w-[440px] overflow-hidden bg-[#16233f] text-[var(--text)] sm:rounded-[12px]"
        style={{ height: "min(100dvh, 840px)", touchAction: "manipulation", userSelect: "none", WebkitUserSelect: "none" }}
      >
        <Backdrop />
        {screen === "game" && phase === "clear" && <ClearSparkles />}
        {screen === "title" && (
          <TitleScreen
            lit={lit}
            bestScore={displayBestScore}
            bestRound={displayBestRound}
            totalPlays={best?.totalPlays ?? 0}
            recent={best?.recent ?? []}
            soundOn={soundOn}
            collection={collection}
            onToggleSound={toggleSound}
            onPlayNote={playBulb}
            onStart={startGame}
          />
        )}
        {screen === "game" && (
          <div className="relative z-10 flex h-full flex-col px-4 pb-safe pt-safe">
            <header className="shrink-0 pt-3">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
                <p className="whitespace-nowrap text-[17px] font-black tabular-nums">
                  ラウンド{round}
                  <span className="ml-2 text-[14px] font-bold text-[var(--dim)]">{waveLabel(round)}</span>
                </p>
                {isReverseRound(round) && (
                  <span className="rounded-full bg-[#1e2f52] px-2 py-1 text-[14px] font-black text-[#8fc3e3]">逆再生</span>
                )}
                {chordsEnabled(round) && (
                  <span className="rounded-full bg-[#1e2f52] px-2 py-1 text-[14px] font-black text-[#8fc3e3]">和音</span>
                )}
                {betActive && (
                  <span className="rounded-full bg-[#1e2f52] px-2 py-1 text-[14px] font-black text-[#8fc3e3]">アンコール中</span>
                )}
                <div role="img" aria-label={`ライフ ${lives}`} className="text-[17px] leading-none tracking-[0.15em]">
                  {[0, 1, 2].map((i) => (
                    <span key={i} className={i < lives ? "text-[#e3a9a9]" : "text-[#5b7d99]"}>
                      ♥
                    </span>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={pauseGame}
                  className={`ml-auto h-11 shrink-0 px-3 text-[14px] leading-none ${SECONDARY_BTN}`}
                >
                  一時停止
                </button>
              </div>
              <div className="mt-1 flex items-baseline gap-3" aria-label="スコアと進み具合">
                <p className="text-[26px] font-black leading-none tabular-nums">
                  {score.toLocaleString()}<span className="text-[14px]"> 点</span>
                </p>
                <p className="text-[14px] font-bold text-[var(--dim)] tabular-nums">
                  {runLit.size}／{BUILDINGS.length}棟
                </p>
                <p className="text-[14px] font-bold text-[var(--dim)] tabular-nums">
                  {phase === "watch" ? `${watchStep}／${sequence.length}音` : `あと${remainingTaps}音`}
                </p>
              </div>
              {lives < START_LIVES && (
              <div className="mt-1 flex h-11 items-center gap-2">
                  <>
                    <button
                      type="button"
                      onClick={recoverLife}
                      disabled={phase !== "input" || score < RECOVER_COST}
                      className={`h-11 min-w-0 flex-1 whitespace-nowrap px-3 text-[14px] leading-none ${SECONDARY_BTN}`}
                    >
                      ♥を1つ回復する（-{RECOVER_COST}点）
                    </button>
                    {phase === "input" && score < RECOVER_COST && (
                      <p className="shrink-0 text-[14px] font-bold text-[var(--dim)] tabular-nums">
                        あと{RECOVER_COST - score}点
                      </p>
                    )}
                  </>
              </div>
              )}
            </header>

            <div className="pointer-events-none mt-1 shrink-0 px-1">
              <Street
                litBuildings={runLit}
                compact
                partialBuilding={buildingForRound(round)}
                partialRatio={totalTaps(expected) > 0 ? completedTaps / totalTaps(expected) : 0}
                darkFlash={phase === "shake" || phase === "wrong"}
                rainbow={phase === "clear" && isFinale(runLit.size)}
              />
              {round >= 3 && !goldClaimed && (
                <p className="text-center text-[14px] font-bold text-[var(--dim)]">金★+{GOLD_BONUS}点</p>
              )}
            </div>
            <div className="flex shrink-0 items-start gap-3 py-2">
              <Aomaru
                size={48}
                mood={
                  phase === "clear"
                    ? "happy"
                    : phase === "wrong" || phase === "shake"
                      ? "sad"
                      : singing
                        ? "sing"
                        : isClimaxRound(round)
                          ? "tense"
                          : "normal"
                }
              />
              <div className="min-w-0 flex-1">
                <p
                  key={`${phase}-${round}-${playbackKey}`}
                  className="anim-banner rounded-[12px] px-3 py-2 text-[22px] font-black leading-tight"
                  role="status"
                  style={{
                    background:
                      phase === "clear"
                        ? "#f6b73c"
                        : phase === "input"
                          ? "#fffaf0"
                          : phase === "watch"
                            ? "#356a8f"
                            : "#a85454",
                    color: phase === "input" || phase === "clear" ? "#16233f" : "#fffaf0",
                  }}
                >
                  {phase === "watch" && (
                    <>♪ 聞く</>
                  )}
                  {phase === "input" && (
                    <>● 押す！</>
                  )}
                  {(phase === "wrong" || phase === "shake") && (
                    <>外した…！{lastMistake && <span className="text-[14px]"> {lastMistake.position}音目</span>}</>
                  )}
                  {phase === "clear" && <>★ 歌が完成！</>}
                </p>
                <div className="min-h-[44px] pt-1">
                  <p className="text-[14px] font-bold leading-snug">{phaseSub}</p>
                  {banner && phase !== "input" && (
                    <p className={`mt-1 whitespace-pre-line text-[14px] font-black leading-snug ${phase === "clear" ? "text-[#f6b73c]" : "text-[#8fc3e3]"}`}>
                      {banner}
                    </p>
                  )}
                </div>
              </div>
            </div>

            <div
              className="flex min-h-0 flex-1 flex-col rounded-[12px] border-2 px-1 py-1"
              style={{
                borderColor:
                  phase === "clear"
                    ? "#f6b73c"
                    : phase === "input"
                      ? "rgba(255,250,240,0.85)"
                      : phase === "watch"
                        ? "rgba(127,178,212,0.7)"
                        : "#a85454",
                background: "rgba(30,47,82,0.18)",
              }}
            >
              <BulbBoard
                lit={lit}
                clueLit={clueLit}
                activeCount={activeCount}
                interactive={phase === "input"}
                shakeBulb={shakeBulb}
                onTap={handleTap}
              />
            </div>

            <div className="flex min-h-[48px] shrink-0 items-center gap-2 py-1">
              <p className="w-[104px] shrink-0 whitespace-nowrap text-[14px] font-black leading-tight tabular-nums">
                {phase === "watch"
                  ? `聞いた${watchStep}／${sequence.length}音`
                  : phase === "clear"
                    ? "全部押せた！"
                    : phase === "wrong" || phase === "shake"
                      ? `最初から／${totalTaps(expected)}音`
                       : `${completedTaps + 1}音目／${totalTaps(expected)}音`}
              </p>
              <div
                role="img"
                className="pointer-events-none flex min-w-0 flex-1 flex-wrap items-center justify-center gap-1.5"
                aria-label={`進み具合 ${completedTaps} / ${totalTaps(expected)}`}
              >
                {expected.flatMap((step, si) =>
                  step.map((b, bi) => {
                    const tapNo =
                      expected.slice(0, si).reduce((st2, st) => st2 + st.length, 0) + bi;
                    const heardTaps = expected
                      .slice(0, watchStep)
                      .reduce((st2, st) => st2 + st.length, 0);
                    const filled =
                      phase === "watch" ? tapNo < heardTaps : tapNo < completedTaps;
                    const current = tapNo === completedTaps && phase === "input";
                    return (
                      <span
                        key={`${si}-${bi}`}
                        className="flex h-6 w-6 items-center justify-center rounded-full border-2 text-[12px] font-black tabular-nums"
                        style={{
                          marginLeft: si > 0 && si % CHUNK_SIZE === 0 && bi === 0 ? 10 : 0,
                          background: filled ? (BULBS[b]?.color ?? "#fffaf0") : "transparent",
                          borderColor: current
                            ? "#fffaf0"
                            : filled
                              ? (BULBS[b]?.color ?? "#fffaf0")
                              : "rgba(127,178,212,0.65)",
                          color: filled ? "#fffaf0" : "#bfcddd",
                          boxShadow: current ? "0 0 0 2px rgba(255,250,240,0.35)" : "none",
                          textShadow: filled ? "0 1px 0 rgba(8,15,32,.45)" : "none",
                        }}
                      >
                        {tapNo + 1}
                      </span>
                    );
                  }),
                )}
              </div>
            </div>

            <footer className="flex shrink-0 items-stretch justify-between gap-2 pb-4 pt-1">
              <button
                type="button"
                onClick={quitToTitle}
                className={`h-12 shrink-0 whitespace-nowrap px-4 text-[14px] leading-none ${SECONDARY_BTN}`}
              >
                やめる
              </button>
              <button
                type="button"
                onClick={handleReplay}
                disabled={phase !== "input" || !canReplay(replaysUsed)}
                aria-label={`もう一度聞く、${REPLAY_COST}点引かれる、残り${REPLAYS_PER_ROUND - replaysUsed}回`}
                className={`h-12 min-w-0 flex-1 whitespace-nowrap px-2 py-1 text-[14px] ${SECONDARY_BTN}`}
              >
                <span className="block leading-tight">もう一度聞く</span>
                <span className="block leading-tight">-{REPLAY_COST}点・残{REPLAYS_PER_ROUND - replaysUsed}回</span>
              </button>
              <button
                type="button"
                onClick={toggleSound}
                aria-label={soundOn ? "効果音をオフにする" : "効果音をオンにする"}
                className={`h-12 shrink-0 whitespace-nowrap px-3 text-[14px] leading-none ${SECONDARY_BTN}`}
              >
                {soundOn ? "音あり" : "音なし"}
              </button>
            </footer>
            {phase === "clear" && round > 1 && choiceReady && !paused && (
              <div className="absolute inset-x-4 bottom-24 z-30 flex flex-col items-center gap-2 rounded-[12px] border-2 border-[#f6b73c] bg-[#16233f]/95 p-3">
                <p className="text-[17px] font-black">次はどうする？</p>
                <button
                  type="button"
                  onClick={() => chooseNext(true)}
                  className={`min-h-14 w-full max-w-[320px] px-4 text-[17px] ${PRIMARY_BTN}`}
                >
                  アンコール！次は+{BET_EXTRA_LENGTH}音・ボーナス2倍
                </button>
                <button
                  type="button"
                  onClick={() => chooseNext(false)}
                  className={`min-h-12 w-full max-w-[320px] px-4 text-[17px] ${SECONDARY_BTN}`}
                >
                  安全に次の歌へ
                </button>
              </div>
            )}
            {paused && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-[#16233f]/90 px-8">
                <p className="text-[22px] font-black">一時停止中</p>
                <button
                  type="button"
                  onClick={resumeGame}
                  className={`min-h-14 w-full max-w-[280px] text-[17px] ${PRIMARY_BTN}`}
                >
                  再開
                </button>
                <button
                  type="button"
                  onClick={quitToTitle}
                  className={`min-h-12 w-full max-w-[280px] text-[17px] ${SECONDARY_BTN}`}
                >
                  タイトルへ
                </button>
              </div>
            )}
          </div>
        )}
        {screen === "result" && (
          <ResultScreen
            round={round}
            score={score}
            stats={stats}
            mistakes={mistakes}
            isNewBest={isNewBest}
            bestScore={displayBestScore}
            bestRound={displayBestRound}
            recent={best?.recent ?? []}
            saveState={saveState}
            collection={collection}
            runLit={runLit}
            lastMelody={lastMelody}
            onRetrySave={retrySave}
            onRetry={startGame}
            onTitle={quitToTitle}
          />
        )}
      </div>
    </div>
  );
}


function BulbBoard({
  lit,
  clueLit = [],
  activeCount,
  interactive,
  shakeBulb,
  onTap,
  compact = false,
}: {
  lit: number[];
  clueLit?: number[];
  activeCount: number;
  interactive: boolean;
  shakeBulb: number | null;
  onTap?: (idx: number) => void;
  compact?: boolean;
}) {
  // Shrink on short/narrow viewports so bulbs never overlap each other
  // (or the controls below) enough to block a tap.
  const size = compact ? "min(52px, 14vw, 8dvh)" : "min(58px, 15vw, 8dvh)";
  // Active pointers per bulb: a second finger on a bulb already held down
  // must not judge again; long-press fires pointerdown only once.
  const heldPointersRef = useRef(new Map<number, number>());
  // A tap that ends the input phase unmounts the buttons before pointerup
  // can fire, so held entries would go stale and block that bulb forever
  // (pointerIds get reused). Drop them whenever input locks.
  useEffect(() => {
    if (!interactive) heldPointersRef.current.clear();
  }, [interactive]);
  const handlePointerDown = (idx: number) => (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    const held = heldPointersRef.current;
    held.delete(e.pointerId); // stale entry from a reused pointerId
    const alreadyHeld = [...held.values()].includes(idx);
    held.set(e.pointerId, idx);
    if (alreadyHeld) return;
    onTap?.(idx);
  };
  const releasePointer = (e: ReactPointerEvent<HTMLButtonElement>) => {
    heldPointersRef.current.delete(e.pointerId);
  };
  return (
    <div className={compact ? "relative min-h-[210px] flex-1 shrink-0 [@media(max-height:640px)]:min-h-[140px]" : "relative min-h-0 flex-1"}>
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {/* 木は薄い影だけ。主役は電球 */}
        <polygon points="50,0 78,38 22,38" fill="rgba(8,15,32,0.28)" />
        <polygon points="50,20 86,62 14,62" fill="rgba(8,15,32,0.28)" />
        <polygon points="50,42 94,92 6,92" fill="rgba(8,15,32,0.28)" />
        {/* 枝の縁の雪と陰影 */}
        <path d="M22 38 Q36 33 50 38 Q64 33 78 38" stroke="#fffaf0" strokeWidth="2" vectorEffect="non-scaling-stroke" fill="none" opacity="0.18" />
        <path d="M14 62 Q32 56 50 62 Q68 56 86 62" stroke="#fffaf0" strokeWidth="2" vectorEffect="non-scaling-stroke" fill="none" opacity="0.15" />
        <path d="M6 92 Q28 85 50 92 Q72 85 94 92" stroke="#fffaf0" strokeWidth="2" vectorEffect="non-scaling-stroke" fill="none" opacity="0.18" />
        <path d="M50 4 L50 88" stroke="#1e2f52" strokeWidth="3" vectorEffect="non-scaling-stroke" opacity="0.8" />
        {/* 電飾のガーランド */}
        <path d="M28 30 Q50 40 72 30" stroke="#b98f45" strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeDasharray="6 6" fill="none" opacity="0.22" />
        <path d="M20 54 Q50 66 80 54" stroke="#b98f45" strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeDasharray="6 6" fill="none" opacity="0.22" />
        <path d="M12 80 Q50 93 88 80" stroke="#b98f45" strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeDasharray="6 6" fill="none" opacity="0.22" />
        <path d="M30 36 Q38 31 46 36 Q54 31 62 36 Q68 32 72 36" stroke="rgba(8,15,32,0.35)" strokeWidth="3" vectorEffect="non-scaling-stroke" fill="none" />
        <path d="M22 60 Q32 54 42 60 Q52 54 62 60 Q72 54 80 60" stroke="rgba(8,15,32,0.35)" strokeWidth="3" vectorEffect="non-scaling-stroke" fill="none" />
        {[[38,35],[50,38],[62,35],[32,59],[50,63],[68,59],[26,85],[50,90],[74,85]].map(([x,y],i)=>(
          <ellipse key={i} cx={x} cy={y} rx="1.7" ry="0.38" fill={i % 2 ? "#fffaf0" : "#c9a45c"} className="anim-twinkle" style={{ animationDelay: `${i * 0.3}s` }} />
        ))}
        {/* 木の幹（木目） */}
        <rect x="45" y="90" width="10" height="10" fill="rgba(194,129,79,0.45)" />
        <path d="M48 90 L48 100 M52 90 L52 100" stroke="rgba(8,15,32,0.55)" strokeWidth="1" opacity="0.45" />
        {/* 雪の地面 */}
        <ellipse cx="50" cy="99" rx="46" ry="5" fill="#fffaf0" opacity="0.35" />
        <ellipse cx="50" cy="98" rx="30" ry="3.4" fill="#a9c6e3" opacity="0.25" />
      </svg>
      {BULBS.map((bulb, i) => {
        const isLit = lit.includes(i);
        const isClue = isLit && clueLit.includes(i);
        const locked = i >= activeCount;
        const inner = (
          <>
            <span aria-hidden="true" className="relative block h-2 w-4" style={{ background: INK, boxShadow: "inset 0 -2px 0 rgba(255,250,240,.18), 0 1px 2px rgba(8,15,32,.5)" }}>
              <span className="absolute inset-y-0 left-[3px] w-px bg-[#fffaf0]/30" />
              <span className="absolute inset-y-0 right-[3px] w-px bg-[#081020]/40" />
            </span>
            <span className="relative flex items-center justify-center">
              {isLit && !locked && (
                <>
                  {isClue && (
                    <span aria-hidden="true" className="pointer-events-none absolute rounded-full" style={{ width: `calc(${size} * 1.65)`, height: `calc(${size} * 1.65)`, background: bulb.color, opacity: 0.34 }} />
                  )}
                  <span aria-hidden="true" className="anim-ripple pointer-events-none absolute rounded-full border-[3px] border-[#f6b73c]" style={{ width: size, height: size }} />
                  {isClue && (
                    <span aria-hidden="true" className="anim-ripple pointer-events-none absolute rounded-full border-[3px] border-[#fffaf0]" style={{ width: `calc(${size} * 1.3)`, height: `calc(${size} * 1.3)`, animationDelay: "0.18s" }} />
                  )}
                  <span aria-hidden="true" className="anim-sparkle pointer-events-none absolute -right-2 -top-2 text-[14px] font-black text-[#f6b73c]">✦</span>
                  <span aria-hidden="true" className="anim-sparkle pointer-events-none absolute -left-2 bottom-0 text-[14px] font-black text-[#fffaf0]" style={{ animationDelay: "0.15s" }}>✦</span>
                </>
              )}
            {/* 外周は墨＋紙リング、意味色は芯だけ。待機時は彩度を落とし、点灯時のみ強く光る */}
            <span
              className="relative flex items-center justify-center rounded-full transition-transform duration-150"
              style={{
                width: size,
                height: size,
                background: locked ? "#1e2f52" : "#16233f",
                border: `${isClue ? 3 : 2}px solid ${isClue ? "#fffaf0" : isLit && !locked ? "#f6b73c" : locked ? "rgba(127,178,212,0.4)" : "rgba(255,250,240,0.75)"}`,
                boxShadow: isClue
                  ? `0 0 30px 10px ${bulb.color}, 0 0 12px 3px #fffaf0, inset -5px -7px 0 rgba(8,15,32,.25), 0 6px 8px rgba(8,15,32,.45)`
                  : isLit && !locked
                    ? `0 0 12px 2px ${bulb.color}, inset -5px -7px 0 rgba(8,15,32,.35), 0 6px 8px rgba(8,15,32,.45)`
                    : "inset -5px -7px 0 rgba(8,15,32,.35), inset 3px 4px 0 rgba(255,250,240,.1), 0 5px 7px rgba(8,15,32,.45)",
                transform: isClue ? "scale(1.24)" : isLit ? "scale(1.08)" : "scale(1)",
              }}
            >
              <span
                className="relative flex h-[64%] w-[64%] items-center justify-center overflow-hidden rounded-full text-[18px] font-black"
                style={{
                  color: locked ? "#aebfd6" : "#fffaf0",
                  background: locked ? "#24365c" : bulb.color,
                  filter: isClue ? "brightness(1.45) saturate(1.25)" : locked || isLit ? "none" : "saturate(0.35) brightness(0.78)",
                  boxShadow: "inset -4px -5px 0 rgba(8,15,32,.3)",
                }}
              >
                <span aria-hidden="true" className="absolute left-[16%] top-[10%] h-[26%] w-[34%] rounded-full bg-[#fffaf0] opacity-45" style={{ transform: "rotate(-24deg)" }} />
                <span className="relative" style={{ textShadow: "0 2px 0 rgba(8,15,32,.4)" }}>{bulb.symbol}</span>
              </span>
            </span>
            </span>
            <span
              className="mt-1 whitespace-nowrap rounded-full bg-[#16233f]/85 px-2 py-[2px] font-black leading-tight"
              style={{
                color: locked ? "#bfcddd" : bulb.soft,
                fontSize: locked ? 12 : 14,
              }}
            >
              {locked ? `ラウンド${bulb.unlockRound}〜` : `${bulb.symbol} ${bulb.name}・${bulb.note}`}
            </span>
          </>
        );
        const style = {
          left: `${bulb.x}%`,
          top: `${bulb.y}%`,
          transform: "translate(-50%, -50%)",
          // 上の電球ほど手前に：ラベルが下の電球に隠れない
          zIndex: 100 - bulb.y,
        } as const;
        return interactive && !locked ? (
          <button
            key={bulb.name}
            type="button"
            aria-label={`${bulb.name}いライト ${bulb.note}の音`}
            onPointerDown={handlePointerDown(i)}
            onPointerUp={releasePointer}
            onPointerCancel={releasePointer}
            onPointerLeave={releasePointer}
            onContextMenu={(e) => e.preventDefault()}
            onClick={(e) => {
              // Keyboard activation only; pointer taps already judged
              // on pointerdown and must not judge twice.
              if (e.detail === 0) onTap?.(i);
            }}
            data-bulb={i}
            data-lit={isLit ? "true" : undefined}
            data-clue={isClue ? "true" : undefined}
            className={`absolute flex min-h-11 min-w-11 flex-col items-center ${shakeBulb === i ? "anim-shake" : ""}`}
            style={{ ...style, touchAction: "none" }}
          >
            {inner}
          </button>
        ) : (
          <div
            key={bulb.name}
            aria-hidden="true"
            data-bulb={i}
            data-lit={isLit ? "true" : undefined}
            data-clue={isClue ? "true" : undefined}
            className={`pointer-events-none absolute flex flex-col items-center ${shakeBulb === i ? "anim-shake" : ""}`}
            style={style}
          >
            {inner}
          </div>
        );
      })}
    </div>
  );
}

/** 絵で3手順：聞く→覚える→押す。 */
function HowToSteps() {
  const steps = [{ label: "1 聞く" }, { label: "2 覚える" }, { label: "3 押す" }];
  return (
    <div className="mt-3 flex shrink-0 items-stretch gap-1" aria-label="あそびかたの3手順">
      {steps.map((step, i) => (
        <div key={step.label} className="flex min-w-0 flex-1 items-stretch gap-1">
          <div className="min-w-0 flex-1 rounded-[12px] bg-[#1e2f52]/70 px-2 py-2 text-center">
            <svg width="48" height="40" viewBox="0 0 48 40" aria-hidden="true" className="mx-auto block">
              {i === 0 && (
                <>
                  <rect x="19" y="2" width="10" height="6" fill="rgba(8,15,32,0.42)" />
                  <circle cx="24" cy="22" r="13" fill="#16233f" stroke="rgba(255,250,240,0.75)" strokeWidth="2" />
                  <circle cx="24" cy="22" r="8.5" fill="#c2a04e" />
                  <text x="24" y="27" textAnchor="middle" fontSize="13" fontWeight="900" fill="#16233f">♪</text>
                  <path d="M6 14 Q2 22 6 30 M42 14 Q46 22 42 30" stroke="#fffaf0" strokeWidth="2.4" fill="none" strokeLinecap="round" />
                </>
              )}
              {i === 1 && (
                <>
                  {([["#c25e5e", 10, "1"], ["#5e8fc2", 24, "2"], ["#5ea887", 38, "3"]] as const).map(([c, cx, n]) => (
                    <g key={n}>
                      <circle cx={cx} cy="16" r="9" fill="#16233f" stroke="rgba(255,250,240,0.75)" strokeWidth="1.6" />
                      <circle cx={cx} cy="16" r="5.5" fill={c} opacity="0.85" />
                      <text x={cx} y="35" textAnchor="middle" fontSize="12" fontWeight="900" fill="#bfcddd">{n}</text>
                    </g>
                  ))}
                </>
              )}
              {i === 2 && (
                <>
                  <circle cx="22" cy="19" r="16" fill="none" stroke="rgba(255,250,240,0.85)" strokeWidth="2.4" strokeDasharray="4 3" />
                  <circle cx="22" cy="19" r="10" fill="#16233f" stroke="rgba(255,250,240,0.75)" strokeWidth="1.6" />
                  <circle cx="22" cy="19" r="6.5" fill="#5e8fc2" />
                  <text x="22" y="24" textAnchor="middle" fontSize="11" fontWeight="900" fill="#fffaf0">◆</text>
                  <polygon points="32,28 44,36 36,37 39,40 35,40 32,36 28,39" fill="#fffaf0" stroke="#16233f" strokeWidth="1.6" />
                </>
              )}
            </svg>
            <p className="mt-1 text-[17px] font-black leading-tight">{step.label}</p>
          </div>
          {i < 2 && (
            <span aria-hidden="true" className="self-center text-[22px] font-black text-[var(--dim)]">
              →
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

function TitleScreen({
  lit,
  bestScore,
  bestRound,
  soundOn,
  collection,
  onToggleSound,
  onPlayNote,
  onStart,
}: {
  lit: number[];
  bestScore: number;
  bestRound: number;
  totalPlays: number;
  recent: { id: number; score: number; roundReached: number; rank: string }[];
  soundOn: boolean;
  collection: ReadonlySet<number>;
  onToggleSound: () => void;
  onPlayNote: (idx: number) => void;
  onStart: () => void;
}) {
  const [pressed, setPressed] = useState<number | null>(null);
  // 対比の絵：左半分は暗い街、右半分は点いた街。
  const contrastLit = new Set([6, 7, 8, 9, 10, 11]);
  return (
    <div className="relative z-10 flex h-full flex-col overflow-y-auto overscroll-contain px-4 pb-safe pt-safe">
      <div className="flex shrink-0 items-center justify-between pt-3">
        <p className="text-[14px] font-black text-[var(--dim)]">色当てイルミネーション</p>
        <button
          type="button"
          onClick={onToggleSound}
          aria-label={soundOn ? "効果音をオフにする" : "効果音をオンにする"}
          className={`h-11 shrink-0 px-3 text-[14px] leading-none ${SECONDARY_BTN}`}
        >
          {soundOn ? "音あり" : "音なし"}
        </button>
      </div>

      <h1 className="mt-3 shrink-0 text-[32px] font-black leading-[1.3] text-[#fffaf0]">
        光る歌を覚えて、
        <span className="block">同じ順に押す</span>
      </h1>
      <HowToSteps />

      <div className="relative mt-3 shrink-0">
        <Street litBuildings={contrastLit} hideNames />
        <div className="absolute -top-4 left-0 flex items-end gap-2">
          <div className="rounded-[12px] bg-[#fffaf0] px-3 py-2 text-[14px] font-black leading-tight text-[#16233f] shadow-[4px_4px_0_rgba(8,15,32,.35)]">
            歌で街を点けよう！
          </div>
          <Aomaru mood="tense" size={54} />
        </div>
        <p className="mt-2 text-center text-[14px] font-bold text-[var(--dim)]">
          図鑑 {collection.size}／{BUILDINGS.length}棟
        </p>
      </div>

      <div className="mt-3 flex shrink-0 items-start justify-center gap-4">
        {BULBS.slice(0, 4).map((b, i) => {
          const on = pressed === i || lit.includes(i);
          return (
            <button
              key={b.name}
              type="button"
              aria-label={`${b.name}いライト ${b.note}の音を鳴らす`}
              onPointerDown={(e) => {
                e.preventDefault();
                setPressed(i);
                onPlayNote(i);
                window.setTimeout(() => setPressed((cur) => (cur === i ? null : cur)), 350);
              }}
              className="flex min-h-11 min-w-11 flex-col items-center active:scale-95"
            >
              <span aria-hidden="true" className="block h-2 w-4" style={{ background: INK, boxShadow: "inset 0 -2px 0 rgba(255,250,240,.18), 0 1px 2px rgba(8,15,32,.5)" }} />
              <span
                className="relative flex h-12 w-12 items-center justify-center rounded-full transition-transform"
                style={{
                  background: "#16233f",
                  border: `2px solid ${on ? "#f6b73c" : "rgba(255,250,240,0.75)"}`,
                  boxShadow: on
                    ? `0 0 12px 2px ${b.color}, inset -5px -7px 0 rgba(8,15,32,.35), 0 6px 8px rgba(8,15,32,.45)`
                    : "inset -5px -7px 0 rgba(8,15,32,.35), inset 3px 4px 0 rgba(255,250,240,.1), 0 5px 7px rgba(8,15,32,.45)",
                  transform: on ? "scale(1.08)" : "scale(1)",
                }}
              >
                <span
                  className="relative flex h-[64%] w-[64%] items-center justify-center overflow-hidden rounded-full text-[18px] font-black text-[#fffaf0]"
                  style={{
                    background: b.color,
                    filter: on ? "none" : "saturate(0.35) brightness(0.78)",
                    boxShadow: "inset -4px -5px 0 rgba(8,15,32,.3)",
                  }}
                >
                  <span aria-hidden="true" className="absolute left-[16%] top-[10%] h-[26%] w-[34%] rounded-full bg-[#fffaf0] opacity-45" style={{ transform: "rotate(-24deg)" }} />
                  <span className="relative" style={{ textShadow: "0 2px 0 rgba(8,15,32,.4)" }}>{b.symbol}</span>
                </span>
              </span>
              <span className="mt-1 whitespace-nowrap rounded-full bg-[#16233f]/85 px-2 py-[2px] text-[14px] font-black" style={{ color: b.soft }}>
                {b.symbol} {b.name}・{b.note}
              </span>
            </button>
          );
        })}
      </div>

      <p className="mt-3 shrink-0 text-center text-[14px] font-bold text-[var(--dim)]">
        間違えると♥-1・もう一度聞くは1回（-{REPLAY_COST}点）
      </p>
      {bestScore > 0 ? (
        <p className="mt-4 shrink-0 text-center text-[14px] font-black tabular-nums">
          ベスト {bestScore.toLocaleString()}点・ラウンド{bestRound}
        </p>
      ) : (
        <p className="mt-4 shrink-0 text-center text-[14px] font-bold text-[var(--dim)]">
          まずは3音から
        </p>
      )}
      <div className="sticky bottom-0 z-20 mt-auto shrink-0 bg-[#16233f]/95 pb-4 pt-3">
        <button
          type="button"
          onClick={onStart}
          className={`h-14 w-full text-[22px] ${PRIMARY_BTN}`}
        >
          歌を聞きにいく
        </button>
      </div>
    </div>
  );
}

function ResultScreen({
  round,
  score,
  stats,
  mistakes,
  isNewBest,
  bestScore,
  bestRound,
  saveState,
  collection,
  runLit,
  lastMelody,
  onRetrySave,
  onRetry,
  onTitle,
}: {
  round: number;
  score: number;
  stats: Stats;
  mistakes: Mistake[];
  isNewBest: boolean;
  bestScore: number;
  bestRound: number;
  recent: { id: number; score: number; roundReached: number; rank: string }[];
  saveState: "idle" | "pending" | "failed" | "saved";
  collection: ReadonlySet<number>;
  runLit: ReadonlySet<number>;
  lastMelody: string;
  onRetrySave: () => void;
  onRetry: () => void;
  onTitle: () => void;
}) {
  const { rank, title } = rankFor(round);
  const [shown, setShown] = useState(0);
  const [copied, setCopied] = useState(false);
  const grid = [0, 1]
    .map((row) =>
      BUILDINGS.slice(row * 6, row * 6 + 6)
        .map((_, i) => (runLit.has(row * 6 + i) ? "■" : "□"))
        .join(""),
    )
    .join("\n");
  const shareText = `色当てイルミネーション ♪光る歌\n${grid}\n商店街を${runLit.size}棟点けた・全点灯まであと${BUILDINGS.length - runLit.size}棟・${score.toLocaleString()}点（${rank}ランク）\n最後の歌：${lastMelody}\nこの歌、弾き返せる？挑戦状だよ！あおまるより`;
  const copyShare = async () => {
    try {
      await navigator.clipboard.writeText(shareText);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced || score === 0) {
      setShown(score);
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const stepFn = (t: number) => {
      const p = Math.max(0, Math.min(1, (t - t0) / 900));
      setShown(Math.round(score * (1 - (1 - p) ** 3)));
      if (p < 1) raf = requestAnimationFrame(stepFn);
    };
    raf = requestAnimationFrame(stepFn);
    return () => cancelAnimationFrame(raf);
  }, [score]);

  return (
    <div className="relative z-10 h-full overflow-y-auto overscroll-contain px-4 pb-safe pt-safe">
      <div className="flex min-h-full flex-col items-center py-6 text-center">
                <p className="mt-2 text-[32px] font-black leading-tight tabular-nums">
          {rank}ランク　{shown.toLocaleString()}点
        </p>
        <p className="mt-1 text-[17px] font-black">{title}</p>
        <p className="mt-1 text-[14px] font-bold text-[var(--dim)] tabular-nums">
          ラウンド{round}・{sequenceLength(round)}音
        </p>

        {isNewBest && (
          <p className="mt-3 text-[14px] font-black">ベスト記録更新！</p>
        )}

        <p className="mt-2 text-[14px] font-bold text-[var(--dim)] tabular-nums">
          ベスト {bestScore.toLocaleString()}点・ラウンド{bestRound}
        </p>
        <div className="mt-4 flex items-center gap-3">
          <Aomaru mood={runLit.size >= 5 ? "happy" : "sad"} size={52} />
          <p className="rounded-[12px] bg-[#fffaf0] px-3 py-2 text-left text-[14px] font-black leading-snug text-[#16233f]">
            {runLit.size >= 5 ? "まるっと点いたね！" : "もう一回まるっと！"}
            <span className="block">
              {isNewBest
                ? "ベスト更新だよ！"
                : bestScore > score
                  ? `ベストまであと${(bestScore - score).toLocaleString()}点`
                  : ""}
              {collection.size < BUILDINGS.length
                ? `・全点灯まであと${BUILDINGS.length - collection.size}棟`
                : "・商店街は全点灯！"}
            </span>
          </p>
        </div>
        <div className="mt-4 w-full">
          <Street litBuildings={collection} rainbow={isFinale(collection.size)} />
          <p className="mt-2 text-[14px] font-bold text-[var(--dim)]">
            図鑑 {collection.size}／{BUILDINGS.length}棟・今回{runLit.size}棟
          </p>
        </div>

        <dl className="mt-4 grid w-full grid-cols-3 rounded-[12px] bg-[#1e2f52] py-3 text-center">
          {[
            { label: "再現", value: stats.base },
            { label: "速さ", value: stats.speed },
            { label: "ボーナス", value: stats.bonus },
          ].map((row, i) => (
            <div
              key={row.label}
              className={i > 0 ? "border-l-2 border-[rgba(127,178,212,0.5)] px-2" : "px-2"}
            >
              <dt className="text-[14px] font-bold text-[var(--dim)]">{row.label}</dt>
              <dd className="mt-1 text-[17px] font-black tabular-nums">{row.value.toLocaleString()}</dd>
            </div>
          ))}
        </dl>

        <div className="mt-4 flex w-full gap-3">
          <button
            type="button"
            onClick={onRetry}
            className={`h-14 min-w-0 flex-1 text-[17px] ${PRIMARY_BTN}`}
          >
            すぐもう一回
          </button>
          <button
            type="button"
            onClick={onTitle}
            className={`h-14 min-w-0 flex-1 text-[17px] ${SECONDARY_BTN}`}
          >
            タイトルへ
          </button>
        </div>
        <section className="mt-4 w-full rounded-[12px] bg-[#1e2f52] px-4 py-3 text-left">
          <h2 className="text-[17px] font-black">間違い</h2>
          {mistakes.length === 0 ? (
            <p className="mt-1 text-[14px] font-semibold text-[var(--dim)]">ミスなし！</p>
          ) : (
            <ul className="mt-1 space-y-1 text-[14px] font-bold">
              {mistakes.map((m, i) => (
                <li key={i} className="tabular-nums">
                  R{m.round}・{m.position}音目：正解「{m.expected}」／押した「{m.tapped}」
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="mt-4 w-full rounded-[12px] bg-[#1e2f52] px-4 py-3 text-left">
          <button
            type="button"
            onClick={copyShare}
            className={`min-h-11 px-4 text-[14px] ${SECONDARY_BTN}`}
          >
            {copied ? "コピーしたよ！" : "挑戦状をコピー"}
          </button>
        </section>

        {saveState === "failed" && (
          <div className="mt-4 flex w-full items-center justify-between gap-3 rounded-[12px] bg-[#1e2f52] px-4 py-3 text-left">
            <p className="text-[14px] font-black">記録の保存に失敗しました</p>
            <button
              type="button"
              onClick={onRetrySave}
              className={`min-h-11 shrink-0 px-4 text-[14px] ${PRIMARY_BTN}`}
            >
              保存を再試行
            </button>
          </div>
        )}
        {saveState === "pending" && (
          <p className="mt-3 text-[14px] font-bold text-[var(--dim)]" role="status">記録を保存中…</p>
        )}

      </div>
    </div>
  );
}
