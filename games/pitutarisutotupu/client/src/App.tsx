import {
useCallback,
useEffect,
useMemo,
useReducer,
useRef,
useState,
type CSSProperties,
type PointerEvent as ReactPointerEvent,
} from "react";
import { useMutation, useQuery, useQueryClient} from "@tanstack/react-query";
import { OneScreen, SafeAreaTopScrim} from "@hatch/space-sdk/client";
import { api} from "./api";

// ---------------------------------------------------------------------------
// ぴったりストップ — フック「誤差の足跡が、次の賭けを決める」
// 針を的の中心で止める全10ラウンド。誤差は秒0.01刻みで表示し、
// 止めた位置は盤面下のレールに足跡として残る（左右の寄りが見える）。
// 賭けチップ3枚: 当たれば3倍、外せば−300。最良誤差を更新すると
// チップが1枚戻るので、足跡を見て賭ける回を選ぶ。時間波（上り→
// 7Rほっと一息→8Rから的が動く山場）。3連続成功でフィーバー（得点2倍）。
// 文字少なめ、背景は空気。紙色＋墨＋鳥青、赤は賭けの瞬間だけ。
// 検証済み実装 ~/workspace/game-harness/games/pittari-stop/index.html の移植。
// ---------------------------------------------------------------------------

const TOTAL_ROUNDS = 10;
const CORE_RATIO = 0.4;
const FEVER_COMBO = 3;
const BET_CHIPS = 3;
const BET_MULTIPLIER = 3;
const BET_PENALTY = 300;
const READY_MS = 650;
const STOPPED_MS = 1250;

// 速度上昇とゾーン縮小を同じラウンドで重ねない。7Rは谷、8Rから的が動く。
const SPECS: Array<{ speed: number; zoneHalf: number; move?: number}> = [
{ speed: 55, zoneHalf: 9},
{ speed: 70, zoneHalf: 9},
{ speed: 70, zoneHalf: 7.5},
{ speed: 88, zoneHalf: 7.5},
{ speed: 88, zoneHalf: 6},
{ speed: 108, zoneHalf: 6},
{ speed: 70, zoneHalf: 8},
{ speed: 120, zoneHalf: 5, move: 6},
{ speed: 132, zoneHalf: 5, move: 8},
{ speed: 132, zoneHalf: 4, move: 12},
];

const RANKS = [
{ min: 12000, rank: "S", label: "中心の主"},
{ min: 9000, rank: "A", label: "ピタッと職人"},
{ min: 6000, rank: "B", label: "あと少しの名人"},
{ min: 3500, rank: "C", label: "ズレと仲良し"},
{ min: 0, rank: "D", label: "まずは目慣らし"},
] as const;

type Judge = "pittari" | "oshii" | "miss";
type Mood = "idle" | "watch" | "joy" | "sad" | "fever";
type Screen = "title" | "play" | "result";
type Phase = "ready" | "moving" | "stopped" | "done";

const JUDGE_LABEL: Record<Judge, string> = {
pittari: "ぴったり",
oshii: "おしい",
miss: "はずれ",
};

function specOf(round: number) {
return SPECS[Math.min(TOTAL_ROUNDS, Math.max(1, round)) - 1]?? SPECS[0]!;
}
function judgeOf(diff: number, zoneHalf: number): Judge {
if (diff <= zoneHalf * CORE_RATIO) return "pittari";
if (diff <= zoneHalf) return "oshii";
return "miss";
}
function baseScore(diff: number, zoneHalf: number): number {
const core = zoneHalf * CORE_RATIO;
const j = judgeOf(diff, zoneHalf);
if (j === "pittari") return 800 + Math.round(200 * (1 - diff / core));
if (j === "oshii") return 300 + Math.round(400 * (1 - (diff - core) / (zoneHalf - core)));
return Math.max(0, 200 - Math.round((diff - zoneHalf) * 8));
}
function rankOf(score: number) {
return RANKS.find((r) => score >= r.min)?? RANKS[RANKS.length - 1]!;
}

interface RoundResult {
round: number;
judge: Judge;
err: number;
// 中心からの符号付き誤差（秒）。負=中心の左、正=中心の右で止めた。
signedErr: number;
pts: number;
fever: boolean;
bet: boolean;
}
interface Feedback {
judge: Judge;
err: number;
signedErr: number;
pts: number;
fever: boolean;
bet: boolean;
success: boolean;
// 最良誤差の更新でチップが戻ったか
chipBack: boolean;
}
interface Game {
screen: Screen;
phase: Phase;
round: number;
score: number;
combo: number;
maxCombo: number;
fever: boolean;
pittariCount: number;
successCount: number;
centers: number[];
results: RoundResult[];
chips: number;
bet: boolean;
paused: boolean;
banner: string;
bannerStay: boolean;
bannerKey: number;
speech: string;
mood: Mood;
feedback: Feedback | null;
minErr: number;
prevBest: number;
isNewBest: boolean;
burstKey: number;
}

function freshGame(): Game {
return {
screen: "title",
phase: "ready",
round: 1,
score: 0,
combo: 0,
maxCombo: 0,
fever: false,
pittariCount: 0,
successCount: 0,
centers: [],
results: [],
chips: BET_CHIPS,
bet: false,
paused: false,
banner: "",
bannerStay: false,
bannerKey: 0,
speech: "中心で止めて！",
mood: "watch",
feedback: null,
minErr: 9,
prevBest: 0,
isNewBest: false,
burstKey: 0,
};
}

// 青い鳥（見守る役）。判定で表情と動きが変わる。
function Bird({
mood,
motionOn,
className,
}: {
mood: Mood;
motionOn: boolean;
className?: string;
}) {
const ink = "#2b2118";
const happy = mood === "joy" || mood === "fever";
return (
<div className={`${motionOn? `bird-${mood}`: ""} ${className?? ""}`} aria-hidden="true">
<svg viewBox="0 0 120 112" className="h-auto w-full overflow-visible">
<polygon points="28,70 6,82 14,96 32,88" fill="#2f7fb8" stroke={ink} strokeWidth="3" strokeLinejoin="round" />
<path d="M58 34 Q54 14 42 10 Q50 22 50 36 Z" fill="#2f7fb8" stroke={ink} strokeWidth="3" strokeLinejoin="round" />
<ellipse cx="60" cy="64" rx="38" ry="34" fill="#3f9fd8" stroke={ink} strokeWidth="3" />
<ellipse cx="66" cy="76" rx="22" ry="18" fill="#fffaf0" />
<ellipse className="bird-wing" cx="31" cy="74" rx="11" ry="16" fill="#2f7fb8" stroke={ink} strokeWidth="3" transform="rotate(18 31 74)" />
<ellipse cx="80" cy="64" rx="7" ry="4.5" fill="#f2a0a0" />
{happy? (
<path d="M64 52 Q72 42 80 52" fill="none" stroke={ink} strokeWidth="4" strokeLinecap="round" />
): mood === "sad"? (
<path d="M65 45 L79 55 M79 45 L65 55" stroke={ink} strokeWidth="4" strokeLinecap="round" />
): (
<>
<circle cx="72" cy="50" r="8.5" fill="#fffaf0" stroke={ink} strokeWidth="3" />
<circle cx="74" cy="50" r="4.2" fill={ink} />
<circle cx="75.5" cy="48.5" r="1.6" fill="#fffaf0" />
</>
)}
{happy? (
<polygon points="89,53 106,58 91,71 87,62" fill="#f6b73c" stroke={ink} strokeWidth="3" strokeLinejoin="round" />
): (
<polygon points="89,55 104,60 89,66" fill="#f6b73c" stroke={ink} strokeWidth="3" strokeLinejoin="round" />
)}
<path d="M48 98 L48 106 M72 98 L72 106" stroke={ink} strokeWidth="3" strokeLinecap="round" />
</svg>
</div>
);
}

// 的と針の絵。zone/needle は ref で直接動かす（毎フレーム再描画しない）。
function TrackView({
center,
zoneHalf,
pos,
stopped,
showGap,
gapLo,
gapHi,
showStamp,
burstKey,
motionOn,
zoneRef,
needleRef,
ghost1Ref,
ghost2Ref,
className,
}: {
center: number;
zoneHalf: number;
pos: number;
stopped: boolean;
showGap?: boolean;
gapLo?: number;
gapHi?: number;
showStamp?: boolean;
burstKey?: number;
motionOn: boolean;
zoneRef?: React.RefObject<HTMLDivElement | null>;
needleRef?: React.RefObject<HTMLDivElement | null>;
ghost1Ref?: React.RefObject<HTMLDivElement | null>;
ghost2Ref?: React.RefObject<HTMLDivElement | null>;
className?: string;
}) {
const coreHalf = zoneHalf * CORE_RATIO;
const particles = useMemo(
() =>
Array.from({ length: 16}, (_, i) => {
const ang = (Math.PI * 2 * i) / 16 + ((i * 37) % 10) / 25;
const dist = 60 + ((i * 53) % 90);
return {
dx: `${Math.round(Math.cos(ang) * dist)}px`,
dy: `${Math.round(Math.sin(ang) * dist)}px`,
color: ["var(--accent)", "var(--yellow)", "var(--ink)", "var(--card)"][i % 4],
delay: `${(i % 5) * 0.03}s`,
};
}),
[],
);
return (
<div
className={`relative overflow-hidden rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--card)] ${className?? ""}`}
>
<div className="absolute left-0 right-0 top-1/2 h-[2px] bg-[var(--sub)] opacity-45" aria-hidden />
<div
ref={zoneRef}
className="absolute inset-y-0 bg-[var(--yellow)]"
style={{ left: `${center - zoneHalf}%`, width: `${zoneHalf * 2}%`}}
aria-hidden
>
<div
className="absolute inset-y-0 bg-[var(--accent)]"
style={{
left: `${((zoneHalf - coreHalf) / (zoneHalf * 2)) * 100}%`,
width: `${((coreHalf * 2) / (zoneHalf * 2)) * 100}%`,
}}
/>
<div className="absolute inset-y-0 left-1/2 -ml-[2px] w-[3px] bg-[var(--ink)]" />
</div>
{showGap && gapLo!== undefined && gapHi!== undefined && (
<div
className="absolute top-[64%] z-[1] h-2 rounded-[12px] bg-[var(--sub)]"
style={{ left: `${gapLo}%`, width: `${Math.max(0.6, gapHi - gapLo)}%`}}
aria-hidden
/>
)}
<div ref={ghost2Ref} className="absolute bottom-[6%] top-[6%] z-[1] hidden w-2 -translate-x-1/2 rounded-[12px] bg-[var(--ink)] opacity-10" aria-hidden />
<div ref={ghost1Ref} className="absolute bottom-[6%] top-[6%] z-[1] hidden w-2 -translate-x-1/2 rounded-[12px] bg-[var(--ink)] opacity-[0.22]" aria-hidden />
<div
ref={needleRef}
className={`absolute bottom-[6%] top-[6%] z-[2] w-2 -translate-x-1/2 rounded-[12px] ${stopped? `${motionOn? "needle-stop ": ""}bg-[var(--accent)]`: "bg-[var(--ink)]"}`}
style={{ left: `${pos}%`}}
aria-hidden
>
<div className="absolute -top-[2px] left-1/2 h-7 w-7 -translate-x-1/2 rounded-full border-[3px] border-[var(--ink)] bg-[var(--accent)]" />
</div>
{showStamp && (
<>
{motionOn && (
<div
key={`ring-${burstKey?? 0}`}
className="ring-out pointer-events-none absolute top-1/2 z-[3] h-20 w-20 rounded-full border-[3px] border-[var(--accent)]"
style={{ left: `${center}%`}}
aria-hidden
/>
)}
<div
key={`stamp-${burstKey?? 0}`}
className="stamp-in pointer-events-none absolute left-1/2 top-1/2 z-[4] whitespace-nowrap rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--card)] px-4 py-1 text-2xl font-black text-[var(--accent)]"
aria-hidden
>
ぴったり！
</div>
{motionOn &&
particles.map((p, i) => (
<span
key={`${burstKey?? 0}-${i}`}
className="particle-fly pointer-events-none absolute left-1/2 top-1/2 z-[4] h-2.5 w-2.5 rounded-[12px]"
style={
{
background: p.color,
animationDelay: p.delay,
"--dx": p.dx,
"--dy": p.dy,
} as CSSProperties
}
aria-hidden
/>
))}
</>
)}
</div>
);
}

// 誤差の足跡レール: 止めた位置が中心の左右に残り続ける。
// 最良の足跡（黄）を超えるとチップが戻るので、次の賭けの判断材料になる。
function ErrorRail({ results, minErr }: { results: RoundResult[]; minErr: number }) {
const clamp = (v: number) => Math.max(-0.2, Math.min(0.2, v));
return (
<div className="mt-2" aria-label="これまでの誤差の記録">
<div className="flex items-baseline justify-between text-xs font-black text-[var(--sub)]">
<span>誤差の足跡</span>
{results.length > 0 && (
<span>
最良 <b className="text-[var(--ink)]">{minErr.toFixed(2)}秒</b>
</span>
)}
</div>
<div className="relative mt-1 h-[26px] rounded-[12px] border-2 border-[var(--ink)] bg-[var(--card)]">
<div className="absolute inset-y-0 left-1/2 w-[3px] -translate-x-1/2 bg-[var(--ink)]" aria-hidden />
{results.map((r, i) => {
const isBest = r.err === minErr;
const isLast = i === results.length - 1;
return (
<span
key={r.round}
className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-[12px] border-2 border-[var(--ink)] ${
isBest
? "bg-[var(--yellow)]"
: r.judge === "miss"
? "bg-[var(--sub)] opacity-50"
: "bg-[var(--accent)]"
} ${isLast ? "h-[20px] w-[7px]" : "h-[14px] w-[5px]"}`}
style={{ left: `${50 + (clamp(r.signedErr) / 0.2) * 47}%` }}
aria-hidden
/>
);
})}
</div>
</div>
);
}

const SPEED_STEPS = [...new Set(SPECS.map((s) => s.speed))];
const ZONE_STEPS = [...new Set(SPECS.map((s) => s.zoneHalf))].sort((a, b) => b - a);

export function App() {
const queryClient = useQueryClient();
const stateQuery = useQuery({ queryKey: ["state"], queryFn: () => api.getState({})});

const [soundOverride, setSoundOverride] = useState<boolean | null>(null);
const [soundSaveError, setSoundSaveError] = useState(false);
const soundOn = soundOverride?? stateQuery.data?.soundOn?? true;
const soundOnRef = useRef(soundOn);
soundOnRef.current = soundOn;

const [motionOn, setMotionOn] = useState(
() =>
typeof window === "undefined" ||
!window.matchMedia("(prefers-reduced-motion: reduce)").matches,
);
const motionOnRef = useRef(motionOn);
motionOnRef.current = motionOn;

const gRef = useRef<Game>(freshGame());
const g = gRef.current;
const [, force] = useReducer((x: number) => x + 1, 0);

const posRef = useRef(0);
const dirRef = useRef(1);
const centerRef = useRef(50);
const centerBaseRef = useRef(50);
const moveMsRef = useRef(0);
const phaseMsRef = useRef(0);
const lastTickSideRef = useRef(0);
const gameGenRef = useRef(0);
const audioRef = useRef<AudioContext | null>(null);
const finalPayloadRef = useRef<{
score: number;
pitCount: number;
oshiiCount: number;
missCount: number;
maxCombo: number;
} | null>(null);
const bestScoreRef = useRef(0);
bestScoreRef.current = stateQuery.data?.best?.score?? bestScoreRef.current;

const zoneRef = useRef<HTMLDivElement | null>(null);
const needleRef = useRef<HTMLDivElement | null>(null);
const ghost1Ref = useRef<HTMLDivElement | null>(null);
const ghost2Ref = useRef<HTMLDivElement | null>(null);
const farRef = useRef<HTMLDivElement | null>(null);
const midRef = useRef<HTMLDivElement | null>(null);
const camRef = useRef(0);

const [saveError, setSaveError] = useState<string | null>(null);
const [copyState, setCopyState] = useState<"idle" | "done" | "fallback">("idle");
const [copyText, setCopyText] = useState("");

const setSoundMutation = useMutation({
mutationFn: (on: boolean) => api.setSound({ soundOn: on}),
onSuccess: () => setSoundSaveError(false),
onError: () => setSoundSaveError(true),
onSettled: () => queryClient.invalidateQueries({ queryKey: ["state"]}),
});

const recordMutation = useMutation({
mutationFn: (args: {
payload: NonNullable<typeof finalPayloadRef.current>;
gen: number;
}) => api.recordPlay(args.payload),
onSuccess: (_data, args) => {
if (args.gen!== gameGenRef.current) return;
setSaveError(null);
void queryClient.invalidateQueries({ queryKey: ["state"]});
},
onError: (error, args) => {
if (args.gen!== gameGenRef.current) return;
setSaveError(error instanceof Error? error.message: "保存に失敗しました");
},
});
const recordMutateRef = useRef(recordMutation.mutate);
recordMutateRef.current = recordMutation.mutate;

// --- sound ---------------------------------------------------------------
const ensureAudio = useCallback(() => {
try {
if (!audioRef.current) {
const AC =
window.AudioContext??
(window as unknown as { webkitAudioContext?: typeof AudioContext})
.webkitAudioContext;
if (AC) audioRef.current = new AC();
}
if (audioRef.current?.state === "suspended") {
void audioRef.current.resume().catch(() => {});
}
} catch {
audioRef.current = null;
}
return audioRef.current;
}, []);

const tone = useCallback(
(freq: number, dur = 0.1, type: OscillatorType = "square", vol = 0.09, delay = 0) => {
if (!soundOnRef.current) return;
try {
const ctx = ensureAudio();
if (!ctx) return;
const t0 = ctx.currentTime + delay;
const osc = ctx.createOscillator();
const gain = ctx.createGain();
osc.type = type;
osc.frequency.setValueAtTime(freq, t0);
gain.gain.setValueAtTime(vol, t0);
gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
osc.connect(gain).connect(ctx.destination);
osc.start(t0);
osc.stop(t0 + dur + 0.02);
} catch {
// 無音で続行する
}
},
[ensureAudio],
);

const sfx = useMemo(
() => ({
tick: () => tone(1180, 0.03, "square", 0.03),
oshii: (closeness: number) => tone(520 + closeness * 260, 0.1, "triangle", 0.1),
pittari: () => [784, 988, 1319].forEach((f, i) => tone(f, 0.14, "square", 0.09, i * 0.055)),
miss: () => {
tone(196, 0.2, "sawtooth", 0.07);
tone(147, 0.24, "sawtooth", 0.06, 0.08);
},
fever: () =>
[523, 659, 784, 1046, 1319].forEach((f, i) => tone(f, 0.13, "square", 0.09, i * 0.06)),
roundUp: () => {
tone(660, 0.08, "triangle", 0.08);
tone(880, 0.1, "triangle", 0.08, 0.07);
},
finish: () => [659, 784, 988].forEach((f, i) => tone(f, 0.15, "triangle", 0.09, i * 0.1)),
}),
[tone],
);
const sfxRef = useRef(sfx);
sfxRef.current = sfx;

// --- track DOM -------------------------------------------------------------
const renderTrack = useCallback(() => {
const game = gRef.current;
const spec = specOf(game.round);
if (zoneRef.current) {
zoneRef.current.style.left = `${centerRef.current - spec.zoneHalf}%`;
zoneRef.current.style.width = `${spec.zoneHalf * 2}%`;
}
if (needleRef.current) needleRef.current.style.left = `${posRef.current}%`;
const gapPct = spec.speed * 0.045;
const ghosts: Array<[HTMLDivElement | null, number]> = [
[ghost1Ref.current, posRef.current - dirRef.current * gapPct],
[ghost2Ref.current, posRef.current - dirRef.current * gapPct * 2],
];
for (const [el, p] of ghosts) {
if (!el) continue;
const show = game.phase === "moving" && motionOnRef.current && p >= 0 && p <= 100;
el.style.display = show? "": "none";
el.style.left = `${p}%`;
}
// 背景は空気: 針に合わせてわずかに寄るだけ
const target = motionOnRef.current? (posRef.current - 50) * 0.12: 0;
camRef.current += (target - camRef.current) * 0.1;
if (farRef.current)
farRef.current.style.transform = `translate3d(${(-camRef.current * 0.15).toFixed(1)}px,0,0)`;
if (midRef.current)
midRef.current.style.transform = `translate3d(${(-camRef.current * 0.4).toFixed(1)}px,0,0)`;
}, []);

// --- game flow ---------------------------------------------------------------
const setBanner = useCallback((text: string, stay = false) => {
const game = gRef.current;
game.banner = text;
game.bannerStay = stay;
game.bannerKey += 1;
}, []);

const beginRound = useCallback(() => {
const game = gRef.current;
const spec = specOf(game.round);
centerRef.current = game.centers[game.round - 1]?? 50;
centerBaseRef.current = centerRef.current;
moveMsRef.current = 0;
if (game.round % 2 === 1) {
posRef.current = 0;
dirRef.current = 1;
} else {
posRef.current = 100;
dirRef.current = -1;
}
game.phase = "ready";
phaseMsRef.current = 0;
lastTickSideRef.current = 0;
game.bet = false;
game.feedback = null;
game.mood = "watch";
// 足跡が同じ側に2回続けて寄っていたら、次の一手の読みとして鳥が伝える
const lastTwo = game.results.slice(-2);
const bias =
lastTwo.length === 2 &&
Math.sign(lastTwo[0]!.signedErr) === Math.sign(lastTwo[1]!.signedErr) &&
Math.abs(lastTwo[0]!.signedErr) >= 0.03 &&
Math.abs(lastTwo[1]!.signedErr) >= 0.03
? (() => {
const right = lastTwo[1]!.signedErr > 0;
// 針の来る向きで「早め／遅め」が逆になるので、次の一手まで言う
const fromLeft = game.round % 2 === 1;
const early = right === fromLeft;
return `${right ? "右" : "左"}寄り。次は${early ? "早め" : "遅め"}に`;
})()
: null;
game.speech =
game.round === 1? "中心で止めて！": (bias?? "次、いくよ");
if (game.round > 1) {
const prev = specOf(game.round - 1);
if (game.round === 7) {
setBanner("ほっと一息", true);
game.mood = "joy";
game.speech = "ここで稼ぎ直し！";
} else if (game.round === 8) {
setBanner("的が動く！", true);
sfxRef.current.roundUp();
game.speech = "的、逃げるよ！";
} else if (game.round === 10) {
setBanner("最終ラウンド！", true);
sfxRef.current.roundUp();
} else if (spec.speed > prev.speed) {
setBanner("速くなる！", true);
sfxRef.current.roundUp();
} else if (spec.zoneHalf < prev.zoneHalf) {
setBanner("的が狭くなる！", true);
sfxRef.current.roundUp();
} else {
setBanner(`ラウンド ${game.round}`, true);
}
} else {
setBanner("ラウンド 1", true);
}
force();
renderTrack();
}, [renderTrack, setBanner]);

const finishGame = useCallback(() => {
const game = gRef.current;
if (game.screen === "result") return;
game.phase = "done";
game.prevBest = bestScoreRef.current;
game.isNewBest = game.prevBest > 0 && game.score > game.prevBest;
const payload = {
score: game.score,
pitCount: game.results.filter((r) => r.judge === "pittari").length,
oshiiCount: game.results.filter((r) => r.judge === "oshii").length,
missCount: game.results.filter((r) => r.judge === "miss").length,
maxCombo: game.maxCombo,
};
finalPayloadRef.current = payload;
setSaveError(null);
setCopyState("idle");
game.screen = "result";
force();
recordMutateRef.current({ payload, gen: gameGenRef.current});
sfxRef.current.finish();
}, []);

const startGame = useCallback(() => {
const game = freshGame();
game.screen = "play";
game.centers = Array.from({ length: TOTAL_ROUNDS}, () => 36 + Math.random() * 28);
gRef.current = game;
gameGenRef.current += 1;
camRef.current = 0;
setSaveError(null);
setCopyState("idle");
ensureAudio();
beginRound();
}, [beginRound, ensureAudio]);

const quitToTitle = useCallback(() => {
const game = gRef.current;
game.screen = "title";
game.paused = false;
force();
}, []);

const setPaused = useCallback((p: boolean) => {
const game = gRef.current;
if (game.screen!== "play") return;
game.paused = p;
force();
}, []);

const placeBet = useCallback(() => {
const game = gRef.current;
if (
game.screen!== "play" ||
game.paused ||
game.bet ||
game.chips <= 0 ||
game.phase === "stopped" ||
game.phase === "done"
)
return;
game.bet = true;
game.chips -= 1;
setBanner("賭けた！ 当たれば3倍");
game.mood = "fever";
game.speech = "賭けたね…！";
sfxRef.current.roundUp();
force();
}, [setBanner]);

const stopNeedle = useCallback(() => {
const game = gRef.current;
if (game.screen!== "play" || game.paused || game.phase!== "moving") return;
const spec = specOf(game.round);
const diff = Math.abs(posRef.current - centerRef.current);
const judge = judgeOf(diff, spec.zoneHalf);
const success = judge!== "miss";
let feverStarted = false;
if (success) {
game.combo += 1;
game.maxCombo = Math.max(game.maxCombo, game.combo);
game.successCount += 1;
if (judge === "pittari") game.pittariCount += 1;
if (game.combo % FEVER_COMBO === 0 &&!game.fever) {
game.fever = true;
feverStarted = true;
setBanner("フィーバー！ 得点2倍");
sfxRef.current.fever();
}
} else {
game.combo = 0;
game.fever = false;
}
let pts = baseScore(diff, spec.zoneHalf);
if (game.fever && success) pts *= 2;
if (game.bet) pts = success? pts * BET_MULTIPLIER: -BET_PENALTY;
game.score = Math.max(0, game.score + pts);
const err = Math.round((diff / spec.speed) * 100) / 100;
const signedErr =
Math.round(((posRef.current - centerRef.current) / spec.speed) * 100) / 100;
// 足跡の最良誤差を更新したらチップが1枚戻る（上限3枚）。
// 1ラウンド目は比べる記録がないので対象外。
const recordUpdated = game.results.length >= 1 && err < game.minErr;
game.minErr = Math.min(game.minErr, err);
let chipBack = false;
if (recordUpdated && game.chips < BET_CHIPS) {
game.chips += 1;
chipBack = true;
}
const rec: RoundResult = {
round: game.round,
judge,
err,
signedErr,
pts,
fever: game.fever && success,
bet: game.bet,
};
game.results.push(rec);
game.feedback = {
judge,
err,
signedErr,
pts,
fever: rec.fever,
bet: game.bet,
success,
chipBack,
};
game.phase = "stopped";
phaseMsRef.current = 0;

if (judge === "pittari") {
game.burstKey += 1;
game.mood = game.fever? "fever": "joy";
game.speech = game.fever? "フィーバー中！": "ピタッと来た！";
if (!feverStarted) sfxRef.current.pittari();
} else if (judge === "oshii") {
game.mood = "joy";
game.speech = err <= 0.01? "誤差0.01！店主も二度見": "おしい！あと少し";
sfxRef.current.oshii(1 - diff / spec.zoneHalf);
} else {
game.mood = "sad";
game.speech = game.bet
? "賭け、外れた…チップが飛んだ"
: err <= 0.03
? `0.0${Math.round(err * 100)}秒！笑うしかない`
: "ずれた…次で取り返す";
sfxRef.current.miss();
}
if (chipBack &&!feverStarted) game.speech = "記録更新！チップ戻った";
try {
if (navigator.vibrate) navigator.vibrate(judge === "pittari"? [30, 40, 30]: 25);
} catch {
// 振動なしで続行する
}
force();
renderTrack();
}, [renderTrack, setBanner]);

// --- main loop -----------------------------------------------------------------
useEffect(() => {
if (g.screen!== "play") return;
let raf = 0;
let last = performance.now();
const tick = (now: number) => {
const dt = Math.max(0, Math.min(100, now - last));
last = now;
const game = gRef.current;
if (game.screen === "play" &&!game.paused) {
phaseMsRef.current += dt;
if (game.phase === "ready") {
if (phaseMsRef.current >= READY_MS) {
game.phase = "moving";
phaseMsRef.current = 0;
game.banner = "";
game.mood = "watch";
// 吹き出し（寄りの読み）は針が動く間も残す
force();
renderTrack();
}
} else if (game.phase === "moving") {
const spec = specOf(game.round);
let next = posRef.current + (dirRef.current * spec.speed * dt) / 1000;
let guard = 0;
while ((next < 0 || next > 100) && guard++ < 8) {
if (next < 0) {
next = -next;
dirRef.current = 1;
}
if (next > 100) {
next = 200 - next;
dirRef.current = -1;
}
}
posRef.current = Math.min(100, Math.max(0, next));
if (spec.move) {
moveMsRef.current += dt;
centerRef.current =
centerBaseRef.current + Math.sin(moveMsRef.current / 900) * spec.move;
}
const side = posRef.current < centerRef.current? -1: 1;
if (lastTickSideRef.current!== 0 && side!== lastTickSideRef.current)
sfxRef.current.tick();
lastTickSideRef.current = side;
renderTrack();
} else if (game.phase === "stopped") {
if (phaseMsRef.current >= STOPPED_MS) {
if (game.round >= TOTAL_ROUNDS) {
finishGame();
} else {
game.round += 1;
beginRound();
}
}
}
}
if (gRef.current.screen === "play") raf = requestAnimationFrame(tick);
};
raf = requestAnimationFrame(tick);
return () => cancelAnimationFrame(raf);
// g.screen の変化でループを張り直す（g 自体は ref の中身）
// eslint-disable-next-line react-hooks/exhaustive-deps
}, [g.screen, beginRound, finishGame, renderTrack]);

// 画面が隠れたら一時停止（見ていない間に進まない）
useEffect(() => {
const onVisibility = () => {
if (document.hidden) setPaused(true);
};
document.addEventListener("visibilitychange", onVisibility);
return () => document.removeEventListener("visibilitychange", onVisibility);
}, [setPaused]);

const toggleSound = useCallback(() => {
const next =!soundOnRef.current;
setSoundOverride(next);
soundOnRef.current = next;
setSoundMutation.mutate(next);
if (next) tone(880, 0.1, "triangle", 0.1);
// setSoundMutation は安定参照として扱う
// eslint-disable-next-line react-hooks/exhaustive-deps
}, [tone]);

// --- keyboard --------------------------------------------------------------------
useEffect(() => {
const onKey = (e: KeyboardEvent) => {
if (e.metaKey || e.ctrlKey || e.altKey) return;
const game = gRef.current;
if (e.code === "Space" || e.code === "Enter") {
e.preventDefault();
if (e.repeat) return;
if (game.screen === "play") {
if (game.paused) setPaused(false);
else stopNeedle();
} else {
startGame();
}
} else if (e.key === "b" || e.key === "B") {
if (game.screen === "play") placeBet();
} else if (e.key === "m" || e.key === "M") {
toggleSound();
} else if (e.key === "Escape" || e.key === "p" || e.key === "P") {
if (game.screen === "play") setPaused(!game.paused);
}
};
const onKeyUp = (e: KeyboardEvent) => {
if (e.code === "Space") e.preventDefault();
};
window.addEventListener("keydown", onKey);
window.addEventListener("keyup", onKeyUp);
return () => {
window.removeEventListener("keydown", onKey);
window.removeEventListener("keyup", onKeyUp);
};
}, [placeBet, setPaused, startGame, stopNeedle, toggleSound]);

const onStagePointerDown = (e: ReactPointerEvent) => {
if (!e.isPrimary || e.button!== 0) return;
e.preventDefault();
stopNeedle();
};

const copyChallenge = async () => {
const rk = rankOf(g.score);
const text = `ぴったりストップ ${g.score.toLocaleString()}点（${rk.rank}ランク）最小誤差${g.minErr.toFixed(2)}秒。誤差0.01、超えてみて。`;
try {
await navigator.clipboard.writeText(text);
setCopyState("done");
window.setTimeout(() => setCopyState("idle"), 2000);
} catch {
setCopyText(text);
setCopyState("fallback");
}
};

const best = stateQuery.data?.best?? null;
const spec = specOf(g.round);
const speedIdx = SPEED_STEPS.indexOf(spec.speed);
const zoneIdx = ZONE_STEPS.indexOf(spec.zoneHalf);

return (
<div
className="relative bg-[var(--bg)] text-[var(--text)]"
onContextMenu={(e) => e.preventDefault()}
>
<SafeAreaTopScrim backgroundColor="var(--bg)" />
{/* 背景は空気: 的の輪と日よけだけ、薄く */}
<div ref={farRef} className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
<div className="absolute -left-[14%] bottom-[-10%] h-[52vw] max-h-[280px] w-[52vw] max-w-[280px] rounded-full border-[3px] border-[var(--sub)] opacity-35">
<div className="absolute inset-[18%] rounded-full border-[3px] border-[var(--sub)]" />
</div>
</div>
<div ref={midRef} className="pointer-events-none absolute inset-0 overflow-hidden opacity-55" aria-hidden>
<div className="absolute left-0 right-0 top-0 flex h-[18px]">
{Array.from({ length: 10}, (_, i) => (
<i key={i} className={`flex-1 ${i % 2 === 0? "bg-[var(--accent)]": "bg-[var(--card)]"}`} />
))}
</div>
<div className="absolute bottom-0 left-0 right-0 h-[20px] bg-[var(--sub)] opacity-[0.28]" />
</div>

<OneScreen maxWidth="430px" className="relative mx-auto w-full select-none px-6">
{g.screen === "title" && (
<div className="flex min-h-0 flex-1 flex-col pb-4 pt-8">
<OneScreen.Fill scroll className="flex flex-col justify-center">
<p className="rise-in text-center text-xs font-black tracking-[0.18em] text-[var(--sub)]">
あおまる商店街・ぴったり屋
</p>
<h1 className="rise-in mt-1 text-center text-[40px] font-black leading-[1.1]" style={{ animationDelay: "0.05s"}}>
ぴったりストップ
</h1>
<p className="rise-in mt-2 text-center text-sm text-[var(--sub)]" style={{ animationDelay: "0.1s"}}>
<b className="text-[var(--ink)]">誤差の足跡が、次の賭けを決める。</b>針を中心で止めろ。全10ラウンド。
</p>
<div className="rise-in relative mt-4" style={{ animationDelay: "0.15s"}} aria-hidden>
<Bird mood="joy" motionOn={motionOn} className="absolute right-[3%] top-[4%] z-[2] w-[76px]" />
<TrackView
center={50}
zoneHalf={9}
pos={50}
stopped
showStamp
motionOn={false}
className="h-[118px]"
/>
</div>
<div className="rise-in mt-4 flex gap-2" style={{ animationDelay: "0.2s"}}>
{[
"針が左右に往復する",
"中心に来たらタップで止める",
"チップ3枚：賭けて当たれば3倍、誤差の記録更新で戻る",
].map((text, i) => (
<div
key={text}
className="min-w-0 flex-1 rounded-[12px] border-2 border-[var(--ink)] bg-[var(--card)] px-2 py-3 text-center"
>
<span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--ink)] text-sm font-black text-[var(--paper)]">
{i + 1}
</span>
<p className="mt-2 text-xs leading-[1.5]">{text}</p>
</div>
))}
</div>
</OneScreen.Fill>
<div className="mt-4 flex items-center gap-3">
<button
type="button"
onClick={startGame}
className="min-h-[56px] flex-1 rounded-[12px] border-2 border-[var(--ink)] bg-[var(--accent)] px-4 text-2xl font-black text-[var(--card)] shadow-[0_4px_0_var(--ink)] transition-transform active:translate-y-[3px] active:shadow-[0_1px_0_var(--ink)]"
>
スタート
</button>
<span className="whitespace-nowrap text-xs text-[var(--sub)]">
ベスト{" "}
<b className="text-lg text-[var(--ink)]">
{stateQuery.isPending? "…": (best?.score?? 0).toLocaleString()}
</b>
</span>
</div>
{stateQuery.isError? (
<div className="mt-3 flex items-center justify-center gap-3 text-sm font-black">
記録を読み込めませんでした
<button
type="button"
onClick={() => void stateQuery.refetch()}
className="rounded-[12px] border-2 border-[var(--ink)] bg-[var(--card)] px-3 py-1.5 text-xs font-black shadow-[0_3px_0_var(--ink)] active:translate-y-[2px] active:shadow-none"
>
もう一度読み込む
</button>
</div>
): (
<div className="mt-3 flex justify-center gap-2">
<button
type="button"
aria-pressed={soundOn}
onClick={toggleSound}
className={`min-h-[40px] rounded-[12px] border-2 border-[var(--ink)] px-4 text-xs font-black shadow-[0_3px_0_var(--ink)] active:translate-y-[2px] active:shadow-none ${soundOn? "bg-[var(--ink)] text-[var(--paper)]": "bg-[var(--card)]"}`}
>
音：{soundOn? "オン": "オフ"}
</button>
<button
type="button"
aria-pressed={motionOn}
onClick={() => setMotionOn((v) =>!v)}
className={`min-h-[40px] rounded-[12px] border-2 border-[var(--ink)] px-4 text-xs font-black shadow-[0_3px_0_var(--ink)] active:translate-y-[2px] active:shadow-none ${motionOn? "bg-[var(--ink)] text-[var(--paper)]": "bg-[var(--card)]"}`}
>
動き：{motionOn? "オン": "オフ"}
</button>
</div>
)}
</div>
)}

{g.screen === "play" && (
<div
className={`relative flex min-h-0 flex-1 touch-none flex-col pb-3 pt-5 ${
motionOn && g.phase === "stopped" && g.feedback?.judge === "miss"? "shake-x": ""
}`}
onPointerDown={onStagePointerDown}
role="presentation"
>
{/* HUD */}
<div className="flex items-start gap-2">
<div className="min-w-[68px]">
<div className="whitespace-nowrap text-xs font-black tracking-[0.08em] text-[var(--sub)]">スコア</div>
<div className="text-2xl font-black leading-[1.15]">
<span key={g.score} className={motionOn? "pop-num": ""}>
{g.score.toLocaleString()}
</span>
</div>
</div>
<div className="min-w-[68px]">
<div className="whitespace-nowrap text-xs font-black tracking-[0.08em] text-[var(--sub)]">
ラウンド {g.round} / {TOTAL_ROUNDS}
</div>
<div className="text-2xl font-black leading-[1.15]">{g.round}</div>
</div>
<div className="ml-auto text-right">
<div className="whitespace-nowrap text-xs font-black tracking-[0.08em] text-[var(--sub)]">連続成功</div>
<div className="text-2xl font-black leading-[1.15]">{g.combo}</div>
{g.fever && (
<span className="fever-pulse mt-1 inline-block whitespace-nowrap rounded-[12px] border-2 border-[var(--ink)] bg-[var(--yellow)] px-3 py-0.5 text-xs font-black">
フィーバー ×2
</span>
)}
</div>
<button
type="button"
aria-label="一時停止"
onPointerDown={(e) => e.stopPropagation()}
onClick={() => setPaused(true)}
className="min-h-[40px] shrink-0 rounded-[12px] border-2 border-[var(--ink)] bg-[var(--card)] px-4 text-xs font-black shadow-[0_3px_0_var(--ink)] active:translate-y-[2px] active:shadow-none"
>
止める
</button>
</div>

{/* dots */}
<div className="mt-2 flex justify-center gap-1" aria-hidden>
{Array.from({ length: TOTAL_ROUNDS}, (_, i) => {
const r = g.results[i];
const cls = r
? r.judge === "pittari"
? "bg-[var(--yellow)]"
: r.judge === "oshii"
? "bg-[var(--accent)]"
: "bg-[var(--sub)] opacity-45"
: i + 1 === g.round
? "bg-[var(--ink)]"
: "bg-[var(--card)]";
return (
<span key={i} className={`h-[18px] w-[18px] rounded-full border-2 border-[var(--ink)] ${cls}`} />
);
})}
</div>

{/* bird + speech */}
<div className="mt-1 flex min-h-[80px] items-end justify-center gap-3">
<Bird mood={g.mood} motionOn={motionOn} className="w-[80px] shrink-0" />
<div className="min-w-[136px] rounded-[12px] border-2 border-[var(--ink)] bg-[var(--card)] px-3 py-2 text-center text-sm font-black">
{g.speech}
</div>
</div>

{/* banner */}
<div className="flex min-h-[28px] items-center justify-center">
{g.banner && (
<div
key={g.bannerKey}
role="status"
className={`text-center text-lg font-black ${g.bannerStay? "": "banner-in"}`}
>
{g.banner}
</div>
)}
</div>

<TrackView
center={centerRef.current}
zoneHalf={spec.zoneHalf}
pos={posRef.current}
stopped={g.phase === "stopped"}
showGap={g.phase === "stopped" && g.feedback!== null && g.feedback.judge!== "pittari"}
gapLo={Math.min(posRef.current, centerRef.current)}
gapHi={Math.max(posRef.current, centerRef.current)}
showStamp={g.phase === "stopped" && g.feedback?.judge === "pittari"}
burstKey={g.burstKey}
motionOn={motionOn}
zoneRef={zoneRef}
needleRef={needleRef}
ghost1Ref={ghost1Ref}
ghost2Ref={ghost2Ref}
className="h-[104px] shrink-0 [@media(max-height:700px)]:h-[84px]"
/>

<ErrorRail results={g.results} minErr={g.minErr} />

<div className="mt-2 flex items-center justify-center gap-4 text-xs font-black text-[var(--sub)]" aria-hidden>
<span className="inline-flex items-center">
速さ
<span className="ml-1 inline-flex gap-1">
{SPEED_STEPS.map((s, i) => (
<i
key={s}
className={`h-3 w-3 rounded-[12px] border-2 border-[var(--ink)] ${i <= speedIdx? "bg-[var(--accent)]": "bg-[var(--card)]"}`}
/>
))}
</span>
</span>
<span className="inline-flex items-center">
的の広さ
<span className="ml-1 inline-flex gap-1">
{ZONE_STEPS.map((z, i) => (
<i
key={z}
className={`h-3 w-3 rounded-[12px] border-2 border-[var(--ink)] ${i < ZONE_STEPS.length - zoneIdx? "bg-[var(--yellow)]": "bg-[var(--card)]"}`}
/>
))}
</span>
</span>
</div>

<div className="mt-1 min-h-[24px] text-center text-sm font-black" aria-live="polite">
{g.phase === "stopped" && g.feedback && (
<>
{JUDGE_LABEL[g.feedback.judge]}　誤差 {g.feedback.err.toFixed(2)}秒　
<span className="text-lg text-[var(--accent)]">
{g.feedback.pts >= 0? "+": ""}
{g.feedback.pts.toLocaleString()}
{g.feedback.bet
? g.feedback.success
? "（賭け3倍）"
: "（賭け外れ）"
: g.feedback.fever
? "（2倍）"
: ""}
</span>
{g.feedback.chipBack && <span>　チップ+1</span>}
</>
)}
</div>

<div className="mt-auto">
<button
type="button"
aria-label="ストップ"
onPointerDown={(e) => {
e.stopPropagation();
if (!e.isPrimary || e.button!== 0) return;
e.preventDefault();
stopNeedle();
}}
onClick={stopNeedle}
className="w-full rounded-[12px] bg-[var(--ink)] px-3 py-2 text-center text-lg font-black text-[var(--paper)]"
>
タップで止める
<small className="mt-0.5 block text-xs font-medium opacity-85">
画面のどこでも・スペースキーでも止まる
</small>
</button>
<div className="mt-2 flex items-center justify-center gap-2">
<button
type="button"
disabled={g.bet || g.chips <= 0 || g.phase === "stopped"}
onPointerDown={(e) => {
e.stopPropagation();
if (!e.isPrimary || e.button!== 0) return;
e.preventDefault();
placeBet();
}}
onClick={placeBet}
className={`min-h-[44px] rounded-[12px] border-[3px] border-[var(--ink)] px-4 font-black disabled:opacity-40 ${
g.bet? "bg-[var(--red)] text-[var(--card)]": "bg-[var(--card)] text-[var(--ink)]"
}`}
>
{g.bet
? "賭けた！ ×3"
: g.chips <= 0
? "記録更新でチップ+1"
: "賭ける ×3"}
</button>
<span className="text-sm font-black" aria-label={`賭けチップ残り${g.chips}枚`}>
チップ {"●".repeat(g.chips)}
{"○".repeat(BET_CHIPS - g.chips)}
</span>
</div>
</div>

{g.paused && (
<div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-[var(--paper)]">
<Bird mood="idle" motionOn={motionOn} className="w-[104px]" />
<div className="text-2xl font-black">一時停止中</div>
<button
type="button"
onPointerDown={(e) => e.stopPropagation()}
onClick={() => setPaused(false)}
className="min-h-[56px] rounded-[12px] border-2 border-[var(--ink)] bg-[var(--accent)] px-8 text-2xl font-black text-[var(--card)] shadow-[0_4px_0_var(--ink)] active:translate-y-[3px] active:shadow-[0_1px_0_var(--ink)]"
>
つづける
</button>
<button
type="button"
onPointerDown={(e) => e.stopPropagation()}
onClick={quitToTitle}
className="min-h-[40px] rounded-[12px] border-2 border-[var(--ink)] bg-[var(--card)] px-4 text-xs font-black shadow-[0_3px_0_var(--ink)] active:translate-y-[2px] active:shadow-none"
>
タイトルへ
</button>
</div>
)}
</div>
)}

{g.screen === "result" && (
<ResultScreen
game={g}
motionOn={motionOn}
saving={recordMutation.isPending}
saveError={saveError}
onRetrySave={() => {
if (finalPayloadRef.current)
recordMutation.mutate({
payload: finalPayloadRef.current,
gen: gameGenRef.current,
});
}}
copyState={copyState}
copyText={copyText}
onCopy={() => void copyChallenge()}
onRestart={startGame}
onTitle={quitToTitle}
/>
)}

{soundSaveError && (
<div className="mb-3 flex items-center gap-3 rounded-[12px] border-2 border-[var(--ink)] bg-[var(--card)] px-4 py-2">
<div className="text-sm font-black">音の設定を保存できませんでした</div>
<button
type="button"
onClick={() => setSoundMutation.mutate(soundOn)}
className="ml-auto shrink-0 rounded-[12px] border-2 border-[var(--ink)] bg-[var(--yellow)] px-3 py-1.5 text-xs font-black shadow-[0_3px_0_var(--ink)] active:translate-y-[2px] active:shadow-none"
>
もう一度保存する
</button>
</div>
)}
</OneScreen>
</div>
);
}

function ResultScreen(props: {
game: Game;
motionOn: boolean;
saving: boolean;
saveError: string | null;
onRetrySave: () => void;
copyState: "idle" | "done" | "fallback";
copyText: string;
onCopy: () => void;
onRestart: () => void;
onTitle: () => void;
}) {
const g = props.game;
const rk = rankOf(g.score);
const nextRank = [...RANKS].reverse().find((r) => r.min > g.score);
const [shownScore, setShownScore] = useState(0);
useEffect(() => {
if (!props.motionOn) {
setShownScore(g.score);
return;
}
let raf = 0;
    let t0: number | null = null;
    const step = (t: number) => {
      if (t0 === null) t0 = t;
      const p = Math.max(0, Math.min(1, (t - t0) / 700));
setShownScore(Math.round(g.score * (1 - Math.pow(1 - p, 3))));
if (p < 1) raf = requestAnimationFrame(step);
};
raf = requestAnimationFrame(step);
return () => cancelAnimationFrame(raf);
}, [g.score, props.motionOn]);

return (
<div className="flex min-h-0 flex-1 flex-col pb-3 pt-5">
<OneScreen.Fill scroll className="flex flex-col justify-center">
<div className="rise-in flex items-center justify-center gap-4">
<Bird
mood={rk.rank === "S" || rk.rank === "A"? "joy": rk.rank === "D"? "sad": "idle"}
motionOn={props.motionOn}
className="w-[72px] shrink-0"
/>
<div className="text-center">
<div className="text-[64px] font-black leading-none text-[var(--accent)]" aria-label={`ランク${rk.rank}`}>
{rk.rank}
</div>
<div className="mt-1 text-lg font-black">{rk.label}</div>
</div>
</div>

<div className="rise-in mt-1 text-center text-[40px] font-black leading-[1.1]" style={{ animationDelay: "0.05s"}}>
{shownScore.toLocaleString()}
<small className="ml-1 text-sm text-[var(--sub)]">点</small>
</div>
<div className="rise-in mt-1 text-center text-sm text-[var(--sub)]" style={{ animationDelay: "0.1s"}}>
{props.saving? (
"記録を保存中…"
): props.saveError? (
<>
記録の保存に失敗しました
<button
type="button"
onClick={props.onRetrySave}
className="ml-2 rounded-[12px] border-2 border-[var(--ink)] bg-[var(--yellow)] px-3 py-1 text-xs font-black text-[var(--ink)] shadow-[0_3px_0_var(--ink)] active:translate-y-[2px] active:shadow-none"
>
もう一度保存する
</button>
</>
): g.isNewBest? (
<b className="text-[var(--ink)]">
前のベスト {g.prevBest.toLocaleString()} 点を {(g.score - g.prevBest).toLocaleString()} 点更新
</b>
): g.prevBest > 0? (
<>
ベスト {g.prevBest.toLocaleString()} 点まであと {(g.prevBest - g.score).toLocaleString()} 点
</>
): (
<>ベスト {g.score.toLocaleString()} 点</>
)}
</div>
{g.isNewBest && (
<div className="rise-in mt-2 text-center text-lg font-black text-[var(--accent)]" style={{ animationDelay: "0.12s"}}>
ベスト更新！
</div>
)}
<div className="rise-in mt-1 text-center text-sm font-black" style={{ animationDelay: "0.15s"}}>
{nextRank
? `あと ${(nextRank.min - g.score).toLocaleString()} 点で ${nextRank.rank}ランク`
: "最高ランク到達！"}
</div>

<div className="rise-in mt-4 flex gap-2" style={{ animationDelay: "0.2s"}}>
{[
{ label: "ぴったり", value: `${g.pittariCount}回`},
{ label: "最大連続", value: `${g.maxCombo}`},
{ label: "成功", value: `${g.successCount} / ${TOTAL_ROUNDS}`},
].map((cell) => (
<div
key={cell.label}
className="flex-1 rounded-[12px] border-2 border-[var(--ink)] bg-[var(--card)] px-2 py-2 text-center"
>
<div className="text-xs font-black text-[var(--sub)]">{cell.label}</div>
<div className="text-2xl font-black leading-[1.2]">{cell.value}</div>
</div>
))}
</div>

<div
className="rise-in mt-3 rounded-[12px] border-2 border-[var(--ink)] bg-[var(--card)] px-3 py-2"
style={{ animationDelay: "0.25s"}}
>
<div className="grid grid-cols-2 gap-x-4">
{g.results.map((r) => (
<div key={r.round} className="flex justify-between gap-1 whitespace-nowrap py-0.5 text-xs">
<span>
{r.round}{" "}
<span
className={`font-black ${
r.judge === "pittari"
? "text-[var(--accent)]"
: r.judge === "miss"
? "text-[var(--sub)]"
: ""
}`}
>
{JUDGE_LABEL[r.judge]}
</span>
</span>
<span>
{r.signedErr < 0? "←": r.signedErr > 0? "→": "◎"}
{r.err.toFixed(2)}秒 {r.pts >= 0? "+": ""}
{r.pts.toLocaleString()}
{r.bet? " 賭": ""}
</span>
</div>
))}
</div>
</div>
</OneScreen.Fill>

{props.copyState === "fallback" && (
<p className="mt-2 select-text rounded-[12px] border-2 border-[var(--ink)] bg-[var(--card)] px-3 py-2 text-xs">
{props.copyText}
</p>
)}
<div className="mt-3 flex gap-2">
<button
type="button"
onClick={props.onRestart}
className="min-h-[56px] flex-[1.2] rounded-[12px] border-2 border-[var(--ink)] bg-[var(--accent)] px-2 text-lg font-black text-[var(--card)] shadow-[0_4px_0_var(--ink)] active:translate-y-[3px] active:shadow-[0_1px_0_var(--ink)]"
>
もう一回
</button>
<button
type="button"
onClick={props.onCopy}
className="min-h-[56px] flex-1 rounded-[12px] border-2 border-[var(--ink)] bg-[var(--card)] px-2 text-sm font-black shadow-[0_4px_0_var(--ink)] active:translate-y-[3px] active:shadow-[0_1px_0_var(--ink)]"
>
{props.copyState === "done"? "コピーした！": "挑戦状をコピー"}
</button>
<button
type="button"
onClick={props.onTitle}
className="min-h-[56px] flex-1 rounded-[12px] border-2 border-[var(--ink)] bg-[var(--card)] px-2 text-sm font-black shadow-[0_4px_0_var(--ink)] active:translate-y-[3px] active:shadow-[0_1px_0_var(--ink)]"
>
タイトルへ
</button>
</div>
<p className="mt-2 text-center text-xs text-[var(--sub)]">隣の店：まって！タップ ／ ジャンプ台</p>
</div>
);
}
