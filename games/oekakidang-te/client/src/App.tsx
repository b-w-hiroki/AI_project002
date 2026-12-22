import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";

const INK = "#1e2a3a";
const BLUE = "#2b7fff";
const YELLOW = "#ffc93c";
const RED = "#ff5a4e";
const GREEN = "#2fbf71";
const PAPER = "#fff8e7";

type Stroke = { d: string; c?: string; f?: string; w?: number };
type Item = { name: string; wrong: [string, string]; strokes: Stroke[] };

const circ = (cx: number, cy: number, r: number) =>
  `M ${cx - r} ${cy} a ${r} ${r} 0 1 0 ${r * 2} 0 a ${r} ${r} 0 1 0 ${-r * 2} 0`;
const ell = (cx: number, cy: number, rx: number, ry: number) =>
  `M ${cx - rx} ${cy} a ${rx} ${ry} 0 1 0 ${rx * 2} 0 a ${rx} ${ry} 0 1 0 ${-rx * 2} 0`;
const dot = (cx: number, cy: number, r = 6): Stroke => ({ d: circ(cx, cy, r), f: INK, c: INK, w: 2 });

const ITEMS: Item[] = [
  { name: "りんご", wrong: ["さくらんぼ", "ふうせん"], strokes: [
    { d: "M150 98 C132 72 86 74 76 116 C66 160 96 234 126 240 C141 243 159 243 174 240 C204 234 234 160 224 116 C214 74 168 72 150 98" },
    { d: "M150 94 C150 68 163 52 184 46", c: INK },
    { d: "M184 46 C202 32 226 38 230 40 C224 62 202 72 184 46", f: GREEN },
    { d: "M106 122 C100 144 104 168 116 184", c: RED },
  ]},
  { name: "さかな", wrong: ["くじら", "いるか"], strokes: [
    { d: "M62 152 C112 94 188 86 238 152 C188 218 112 210 62 152 Z" },
    { d: "M62 152 L24 108 C34 138 34 166 24 198 Z", f: BLUE },
    { d: "M196 114 C182 138 182 166 196 192" },
    dot(216, 138, 6),
    { d: "M132 156 C150 132 176 130 184 154 C172 178 146 178 132 156", f: YELLOW },
  ]},
  { name: "くるま", wrong: ["バス", "でんしゃ"], strokes: [
    { d: "M42 196 L50 148 C52 138 60 134 72 134 L228 134 C242 134 250 140 254 152 L260 196 C260 206 252 210 242 210 L58 210 C48 210 42 206 42 196 Z", f: RED },
    { d: "M84 134 L108 92 C112 84 120 80 130 80 L182 80 C192 80 198 84 204 92 L224 134" },
    { d: "M154 82 L154 134 M112 104 L196 104", c: BLUE },
    { d: circ(92, 212, 24), f: PAPER },
    { d: circ(212, 212, 24), f: PAPER },
    dot(92, 212, 7), dot(212, 212, 7),
  ]},
  { name: "いえ", wrong: ["テント", "おしろ"], strokes: [
    { d: "M48 142 L150 56 L252 142", c: RED, w: 10 },
    { d: "M78 126 L78 244 L222 244 L222 126" },
    { d: "M196 88 L196 54 L224 54 L224 110" },
    { d: "M128 244 L128 178 C128 168 136 164 150 164 C164 164 172 168 172 178 L172 244", f: YELLOW },
    dot(162, 208, 5),
    { d: circ(104, 172, 15), f: BLUE },
  ]},
  { name: "ねこ", wrong: ["いぬ", "うさぎ"], strokes: [
    { d: "M92 104 L78 50 L128 78" },
    { d: "M208 104 L222 50 L172 78" },
    { d: ell(150, 162, 76, 70) },
    dot(118, 152, 7), dot(182, 152, 7),
    { d: "M142 178 L158 178 L150 190 Z", f: RED, c: RED },
    { d: "M150 190 C150 200 138 204 130 198 M150 190 C150 200 162 204 170 198" },
    { d: "M62 172 L100 180 M66 198 L102 192 M238 172 L200 180 M234 198 L198 192", w: 5 },
  ]},
  { name: "いぬ", wrong: ["ねこ", "くま"], strokes: [
    { d: ell(150, 156, 74, 72) },
    { d: "M84 104 C52 116 48 176 70 204 C86 222 104 208 102 178 C100 148 96 118 84 104", f: YELLOW },
    { d: "M216 104 C248 116 252 176 230 204 C214 222 196 208 198 178 C200 148 204 118 216 104", f: YELLOW },
    dot(118, 142, 7), dot(182, 142, 7),
    { d: ell(150, 192, 34, 24), f: PAPER },
    { d: ell(150, 180, 13, 9), f: INK },
    { d: "M138 206 C138 228 162 228 162 206", f: RED },
  ]},
  { name: "ひこうき", wrong: ["ロケット", "へりこぷたー"], strokes: [
    { d: "M38 208 C104 176 192 112 252 66 C264 57 274 68 264 82 C224 142 142 210 68 226 C48 230 30 218 38 208 Z" },
    { d: "M142 162 L108 234 L166 228 L190 178 Z", f: BLUE },
    { d: "M58 202 L34 148 L82 168 L84 196 Z", f: RED },
    dot(222, 96, 5), dot(196, 116, 5), dot(170, 136, 5),
  ]},
  { name: "ふね", wrong: ["さかな", "かさ"], strokes: [
    { d: "M150 196 L150 64", w: 8 },
    { d: "M162 76 L162 182 L230 182 Z", f: PAPER },
    { d: "M138 96 L138 182 L78 182 Z", f: YELLOW },
    { d: "M48 198 L252 198 L224 246 L82 246 Z", f: RED },
    { d: "M36 268 q18 -14 36 0 t36 0 t36 0 t36 0 t36 0 t36 0", c: BLUE, w: 6 },
  ]},
  { name: "はな", wrong: ["たいよう", "ちょうちょ"], strokes: [
    { d: ell(150, 66, 26, 34), f: RED },
    { d: ell(96, 104, 34, 26), f: RED },
    { d: ell(204, 104, 34, 26), f: RED },
    { d: ell(112, 152, 30, 24), f: RED },
    { d: ell(188, 152, 30, 24), f: RED },
    { d: circ(150, 116, 24), f: YELLOW },
    { d: "M150 142 C148 186 150 220 146 252", c: GREEN, w: 8 },
    { d: "M148 208 C122 192 98 198 90 200 C100 224 130 230 148 208", f: GREEN },
  ]},
  { name: "かさ", wrong: ["きのこ", "ぼうし"], strokes: [
    { d: "M42 156 C54 78 112 52 150 52 C188 52 246 78 258 156 C240 138 222 138 206 156 C190 138 168 138 150 156 C132 138 110 138 94 156 C78 138 60 138 42 156 Z", f: BLUE },
    { d: "M150 52 L150 34", w: 7 },
    { d: "M150 156 L150 232 C150 254 186 254 186 230", w: 8 },
    { d: "M150 66 C128 84 112 112 106 146 M150 66 C172 84 188 112 194 146", c: PAPER, w: 5 },
  ]},
  { name: "めがね", wrong: ["とけい", "カメラ"], strokes: [
    { d: circ(96, 158, 48) },
    { d: circ(204, 158, 48) },
    { d: "M144 146 C150 136 150 136 156 146" },
    { d: "M50 140 L24 112 M250 140 L276 112", w: 7 },
    dot(96, 158, 6), dot(204, 158, 6),
  ]},
  { name: "とけい", wrong: ["めがね", "たいよう"], strokes: [
    { d: circ(150, 152, 96), f: PAPER },
    { d: "M150 72 L150 88 M150 216 L150 232 M70 152 L86 152 M214 152 L230 152", w: 6 },
    { d: "M150 152 L150 102", w: 9 },
    { d: "M150 152 L192 176", c: RED, w: 9 },
    dot(150, 152, 8),
  ]},
  { name: "ロケット", wrong: ["ひこうき", "つき"], strokes: [
    { d: "M150 30 C192 72 202 140 186 208 L114 208 C98 140 108 72 150 30 Z" },
    { d: circ(150, 118, 26), f: BLUE },
    { d: "M116 172 C88 196 78 228 82 252 L118 226 Z", f: RED },
    { d: "M184 172 C212 196 222 228 218 252 L182 226 Z", f: RED },
    { d: "M132 224 C136 252 146 266 150 274 C154 266 164 252 168 224 C158 234 142 234 132 224 Z", f: YELLOW },
  ]},
  { name: "バナナ", wrong: ["つき", "さかな"], strokes: [
    { d: "M66 62 C70 160 128 232 234 244 C246 245 248 230 236 226 C150 202 104 142 96 58 C94 44 64 46 66 62 Z", f: YELLOW },
    { d: "M92 84 C104 156 150 204 214 226", c: INK, w: 5 },
    { d: "M72 58 L88 34 L108 44 L96 62", c: GREEN, w: 8 },
  ]},
  { name: "ケーキ", wrong: ["プリン", "パン"], strokes: [
    { d: "M58 244 L242 244", w: 8 },
    { d: "M74 244 L74 176 L226 176 L226 244 Z", f: PAPER },
    { d: "M74 176 C92 196 108 196 124 176 C140 196 160 196 176 176 C192 196 210 196 226 176 L226 158 L74 158 Z", f: RED },
    { d: "M142 158 L142 104 L160 104 L160 158 Z", f: BLUE },
    { d: "M151 76 C164 90 162 102 151 104 C140 102 138 90 151 76 Z", f: YELLOW },
    { d: circ(104, 216, 8), f: RED, c: RED },
    { d: circ(196, 216, 8), f: RED, c: RED },
  ]},
  { name: "きのこ", wrong: ["かさ", "ぼうし"], strokes: [
    { d: "M44 148 C52 82 100 52 150 52 C200 52 248 82 256 148 C210 164 90 164 44 148 Z", f: RED },
    { d: circ(104, 104, 15), f: PAPER, c: PAPER },
    { d: circ(188, 92, 19), f: PAPER, c: PAPER },
    { d: circ(162, 130, 11), f: PAPER, c: PAPER },
    { d: "M112 160 L104 238 C104 250 196 250 196 238 L188 160", f: PAPER },
  ]},
  { name: "ゆきだるま", wrong: ["ペンギン", "くま"], strokes: [
    { d: circ(150, 198, 58), f: PAPER },
    { d: circ(150, 104, 42), f: PAPER },
    { d: "M104 76 L196 76 M118 76 L118 40 L182 40 L182 76", f: INK },
    dot(134, 98, 5), dot(166, 98, 5),
    { d: "M150 108 L186 118 L150 126 Z", f: RED, c: RED },
    { d: "M96 186 L52 152 M204 186 L248 152", w: 6 },
    dot(150, 186, 6), dot(150, 216, 6),
  ]},
  { name: "ちょうちょ", wrong: ["はな", "とんぼ"], strokes: [
    { d: ell(92, 106, 52, 40), f: BLUE },
    { d: ell(208, 106, 52, 40), f: BLUE },
    { d: ell(98, 188, 44, 36), f: YELLOW },
    { d: ell(202, 188, 44, 36), f: YELLOW },
    { d: ell(150, 152, 15, 62), f: INK },
    { d: "M142 94 C126 66 106 54 88 52 M158 94 C174 66 194 54 212 52", w: 5 },
    dot(88, 52, 6), dot(212, 52, 6),
  ]},
  { name: "さくらんぼ", wrong: ["りんご", "ぶどう"], strokes: [
    { d: "M196 44 C160 84 124 122 104 168 M196 44 C204 96 206 140 202 178", c: GREEN, w: 7 },
    { d: "M196 44 C216 26 244 30 250 32 C242 56 214 62 196 44", f: GREEN },
    { d: circ(98, 206, 42), f: RED },
    { d: circ(206, 216, 40), f: RED },
    { d: "M78 188 C72 200 74 214 82 224 M188 198 C182 210 184 222 192 232", c: PAPER, w: 6 },
  ]},
  { name: "カメラ", wrong: ["テレビ", "めがね"], strokes: [
    { d: "M52 104 C52 92 60 86 74 86 L226 86 C240 86 248 92 248 104 L248 224 C248 236 240 242 226 242 L74 242 C60 242 52 236 52 224 Z", f: BLUE },
    { d: "M112 86 L126 60 L174 60 L188 86 Z", f: BLUE },
    { d: circ(150, 166, 46), f: PAPER },
    { d: circ(150, 166, 26), f: INK },
    dot(150, 166, 8),
    { d: "M70 108 L96 108 L96 128 L70 128 Z", f: YELLOW },
    dot(224, 108, 7),
  ]},
  { name: "ぶどう", wrong: ["さくらんぼ", "りんご"], strokes: [
    { d: "M150 78 C150 56 162 42 182 36", c: GREEN, w: 8 },
    { d: "M182 36 C202 20 228 26 234 28 C226 52 198 58 182 36", f: GREEN },
    { d: circ(112, 112, 30), f: BLUE },
    { d: circ(164, 108, 30), f: BLUE },
    { d: circ(88, 158, 30), f: BLUE },
    { d: circ(140, 156, 30), f: BLUE },
    { d: circ(192, 154, 30), f: BLUE },
    { d: circ(114, 204, 30), f: BLUE },
    { d: circ(166, 202, 30), f: BLUE },
    { d: circ(140, 246, 28), f: BLUE },
  ]},
  { name: "ペンギン", wrong: ["ゆきだるま", "ふくろう"], strokes: [
    { d: ell(150, 156, 68, 96), f: INK },
    { d: ell(150, 182, 42, 62), f: PAPER },
    dot(124, 104, 7), dot(176, 104, 7),
    { d: "M132 122 L168 122 L150 142 Z", f: YELLOW, c: YELLOW },
    { d: "M86 150 C58 176 54 210 66 228 C84 214 92 184 86 150", f: INK },
    { d: "M214 150 C242 176 246 210 234 228 C216 214 208 184 214 150", f: INK },
    { d: "M112 256 L140 256 M160 256 L188 256", c: YELLOW, w: 10 },
  ]},
  { name: "つき", wrong: ["バナナ", "たいよう"], strokes: [
    { d: "M196 44 C140 66 106 112 106 158 C106 212 146 250 202 262 C160 274 96 246 74 188 C54 134 82 66 144 42 C162 35 182 36 196 44 Z", f: YELLOW },
    { d: "M226 84 L234 108 L258 108 L238 122 L246 146 L226 132 L206 146 L214 122 L194 108 L218 108 Z", f: YELLOW },
    dot(120, 120, 5), dot(104, 176, 5),
  ]},
  { name: "たいよう", wrong: ["はな", "つき"], strokes: [
    { d: circ(150, 150, 62), f: YELLOW },
    { d: "M150 44 L150 72 M150 228 L150 256 M44 150 L72 150 M228 150 L256 150 M76 76 L96 96 M204 204 L224 224 M224 76 L204 96 M96 204 L76 224", c: RED, w: 9 },
    dot(128, 140, 6), dot(172, 140, 6),
    { d: "M126 168 C140 182 160 182 174 168", w: 6 },
    { d: circ(108, 164, 9), f: RED, c: RED },
    { d: circ(192, 164, 9), f: RED, c: RED },
  ]},
];

function readBest(): number {
  try { return Number(localStorage.getItem("oekaki-best") ?? 0) || 0; } catch { return 0; }
}
function writeBest(v: number) {
  try { localStorage.setItem("oekaki-best", String(v)); } catch { /* 保存できなくても遊べる */ }
}

/* 日替わり問題：その日の順番・選択肢の並びは全員同じ。覚えて速く当てるのが深さ */
function seedFrom(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function seededShuffle<T>(arr: T[], seed: number): T[] {
  const a = [...arr];
  let s = seed || 1;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = a[i] as T; a[i] = a[j] as T; a[j] = t;
  }
  return a;
}
function dailyKey(d = new Date()): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}
function dailyQueue(): Item[] {
  return seededShuffle(ITEMS, seedFrom(`oekaki-${dailyKey()}`));
}
function readDailyBest(): number {
  try { return Number(localStorage.getItem(`oekaki-daily-${dailyKey()}`) ?? 0) || 0; } catch { return 0; }
}

function rankOf(score: number): { rank: string; color: string; word: string } {
  if (score >= 2600) return { rank: "S", color: RED, word: "かんぺき！ 絵が完成する前に見抜いてる" };
  if (score >= 2000) return { rank: "A", color: YELLOW, word: "すごい！ 青い鳥もびっくり" };
  if (score >= 1400) return { rank: "B", color: GREEN, word: "いい目をしてる！" };
  if (score >= 800) return { rank: "C", color: BLUE, word: "あと少し早く当ててみよう" };
  return { rank: "D", color: BLUE, word: "線の形をよく見てみよう" };
}

/* あおまる基準v2（ゲーム色 #3f9fd8）透過PNGをbase64埋め込み。外部リクエストなし。 */
const AOMARU = {
  side: "data:image/png;base64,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",
} as const;

function Bird({ mood, className = "" }: { mood: "draw" | "happy" | "sad" | "fever"; className?: string }) {
  return (
    <div className={className} role="img" aria-label="青い鳥">
      <div style={{ position: "relative" }}>
        <img
          src={AOMARU.side}
          alt=""
          draggable={false}
          style={{
            width: "100%",
            display: "block",
            filter: mood === "sad" ? "saturate(0.45)" : undefined,
          }}
        />
        {/* 鉛筆（小物1点。従来位置のまま重ねる） */}
        <svg viewBox="0 0 180 180" aria-hidden="true" style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}>
          <g className={mood === "draw" || mood === "fever" ? "anim-scribble" : ""} style={{ transformOrigin: "118px 116px" }}>
            <path d="M112 108 L158 148 L146 162 L104 126 Z" fill={YELLOW} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
            <path d="M146 162 L158 148 L166 168 Z" fill={PAPER} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
            <path d="M160 160 L166 168 L156 166 Z" fill={INK} />
            <path d="M112 108 L122 98 L134 110 L122 120 Z" fill={RED} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
          </g>
        </svg>
      </div>
    </div>
  );
}

function Drawing({ item, revealed, full, order }: { item: Item; revealed: number; full?: boolean; order?: number[] }) {
  const n = full ? item.strokes.length : revealed;
  const idxs = (order ?? item.strokes.map((_, i) => i)).slice(0, n);
  return (
    <svg viewBox="0 0 300 300" className="h-full w-full" role="img" aria-label="描かれている絵">
      <defs>
        <pattern id="dots" width="26" height="26" patternUnits="userSpaceOnUse">
          <circle cx="3" cy="3" r="2.4" fill={INK} opacity="0.1" />
        </pattern>
      </defs>
      <rect x="0" y="0" width="300" height="300" fill="url(#dots)" />
      {idxs.map((si) => { const s = item.strokes[si] as Stroke; return (
        <path
          key={`${item.name}-${si}`}
          d={s.d}
          pathLength={100}
          className="stroke-draw"
          fill={s.f ?? "none"}
          stroke={s.c ?? INK}
          strokeWidth={s.w ?? 7}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ); })}
    </svg>
  );
}

/* 答えた絵のスタンプ。盤面に残って積み上がる */
function Stamp({ item, ok, miss, size = 34 }: { item: Item; ok: boolean; miss?: boolean; size?: number }) {
  return (
    <span className="anim-pop relative inline-block shrink-0 overflow-hidden rounded-[8px] border-2" style={{ width: size, height: size, borderColor: INK, background: PAPER }} title={item.name}>
      <Drawing item={item} revealed={item.strokes.length} full />
      <span className="absolute right-0 bottom-0 flex h-[15px] w-[15px] items-center justify-center rounded-tl-[6px] text-[10px] font-black" style={{ background: ok ? GREEN : RED, color: PAPER }}>
        {ok ? "○" : "✕"}
      </span>
      {miss && ok && <span className="absolute top-0 left-0 h-[7px] w-[7px] rounded-br-[5px]" style={{ background: RED }} />}
    </span>
  );
}

const GAME_MS = 60000;
/* 起伏3波：第1波ふつう → 第2波へたっぴ（線の順番バラバラ）→ 第3波ラスト（速い・点1.5倍・猶予短い） */
const WAVE_DRAW = [4400, 3800, 3200];
const WAVE_GRACE = [2800, 2200, 1500];
const WAVE_LABEL = ["", "第2波　へたっぴ！", "第3波　ラスト！点1.5倍"];
function waveOf(gameElapsed: number): number {
  if (gameElapsed >= 42000) return 2;
  if (gameElapsed >= 20000) return 1;
  return 0;
}

type Screen = "title" | "play" | "result";
type Phase = "answer" | "correct" | "timeout";

export function App() {
  const [saveFailed, setSaveFailed] = useState(false);
  const queryClient = useQueryClient();
  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const saveScore = useMutation({
    mutationFn: (v: { score: number; correct: number; total: number }) => api.saveScore(v),
    onSuccess: () => {
      setSaveFailed(false);
      queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: () => setSaveFailed(true),
  });

  const [screen, setScreen] = useState<Screen>("title");
  const [muted, setMuted] = useState(false);
  const [selfTest, setSelfTest] = useState<string>("");
  const [titleTick, setTitleTick] = useState(0);

  const [queue, setQueue] = useState<Item[]>([]);
  const [qIndex, setQIndex] = useState(0);
  const [choices, setChoices] = useState<string[]>([]);
  const [phase, setPhase] = useState<Phase>("answer");
  const [disabled, setDisabled] = useState<string[]>([]);
  const [picked, setPicked] = useState<string>("");
  const [score, setScore] = useState(0);
  const [streak, setStreak] = useState(0);
  const [maxStreak, setMaxStreak] = useState(0);
  const [correctCount, setCorrectCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [timeLeft, setTimeLeft] = useState(GAME_MS);
  const [now, setNow] = useState(0);
  const [popup, setPopup] = useState<{ text: string; key: number; color: string } | null>(null);
  const [burstKey, setBurstKey] = useState(0);
  const [feverUntil, setFeverUntil] = useState(0);
  const [isNewBest, setIsNewBest] = useState(false);
  const [shownScore, setShownScore] = useState(0);
  const [paused, setPaused] = useState(false);
  const [wave, setWave] = useState(0);
  const [banner, setBanner] = useState<{ text: string; key: number } | null>(null);
  const [history, setHistory] = useState<{ item: Item; ok: boolean; miss: boolean }[]>([]);
  const [strokeOrder, setStrokeOrder] = useState<number[] | undefined>(undefined);
  const [dailyBest, setDailyBest] = useState(() => readDailyBest());

  const startRef = useRef(0);
  const qStartRef = useRef(0);
  const savedRef = useRef(false);
  const countedRef = useRef(false);
  const waveRef = useRef(0);
  const prevWaveRef = useRef(0);
  const missRef = useRef(0);
  // 一時停止・タブ非表示で時間を凍結するための管理
  const freezeSetRef = useRef<Set<string>>(new Set());
  const freezeStartRef = useRef(0);
  const pendingRef = useRef<{ id: ReturnType<typeof setTimeout> | null; fireAt: number; remaining: number; cb: () => void } | null>(null);
  const activePointerRef = useRef<number | null>(null);
  const gameStartedAtRef = useRef(0);
  const lastStartRef = useRef(0);
  const finalRef = useRef<{ score: number; correct: number; total: number }>({ score: 0, correct: 0, total: 0 });
  const audioRef = useRef<AudioContext | null>(null);
  const stateRef = useRef({ screen, phase, timeLeft });
  stateRef.current = { screen, phase, timeLeft };
  const dataRef = useRef({ score, correctCount, totalCount, qIndex, queue });
  dataRef.current = { score, correctCount, totalCount, qIndex, queue };

  const item = queue[qIndex] ?? ITEMS[0] as Item;
  const fever = now > 0 && now < feverUntil && screen === "play";
  const localBest = readBest();
  const best = Math.max(bestQuery.data?.best ?? 0, localBest);

  const tone = useCallback((freq: number, delay = 0, dur = 0.12) => {
    if (muted) return;
    try {
      audioRef.current ??= new AudioContext();
      const ctx = audioRef.current;
      if (ctx.state === "suspended") void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.16, ctx.currentTime + delay);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + delay);
      osc.stop(ctx.currentTime + delay + dur);
    } catch { /* 音が出なくても遊べる */ }
  }, [muted]);

  const runSelfTest = useCallback(() => {
    const names = new Set(ITEMS.map((i) => i.name));
    const problems: string[] = [];
    if (names.size !== ITEMS.length) problems.push("名前の重複");
    for (const it of ITEMS) {
      if (it.strokes.length < 3) problems.push(`${it.name}:線が少ない`);
      if (new Set([it.name, ...it.wrong]).size !== 3) problems.push(`${it.name}:選択肢の重複`);
      if (it.strokes.some((s) => !s.d.startsWith("M"))) problems.push(`${it.name}:線の形式`);
    }
    const d1 = dailyQueue().map((i) => i.name).join(",");
    const d2 = dailyQueue().map((i) => i.name).join(",");
    if (d1 !== d2) problems.push("日替わり順が固定でない");
    if (waveOf(0) !== 0 || waveOf(25000) !== 1 || waveOf(50000) !== 2) problems.push("波の切替");
    setSelfTest(problems.length === 0 ? `チェックOK：絵${ITEMS.length}種類・今日の順番固定・3波` : `問題：${problems.join("、")}`);
  }, []);

  useEffect(() => {
    if (window.location.search.includes("selftest")) runSelfTest();
  }, [runSelfTest]);

  useEffect(() => {
    if (screen !== "title") return;
    const id = setInterval(() => setTitleTick((t) => t + 1), 650);
    return () => clearInterval(id);
  }, [screen]);

  const setupQuestion = useCallback((q: Item[], idx: number) => {
    const it = q[idx] as Item;
    const w = waveOf(performance.now() - startRef.current);
    waveRef.current = w;
    setWave(w);
    if (w > prevWaveRef.current) {
      setBanner({ text: WAVE_LABEL[w] as string, key: performance.now() });
    }
    prevWaveRef.current = w;
    /* 第2波から鳥がへたっぴに：線を描く順番がバラバラになる */
    setStrokeOrder(w >= 1
      ? seededShuffle(it.strokes.map((_, i) => i), seedFrom(`strokes-${dailyKey()}-${idx}-${it.name}`))
      : undefined);
    setChoices(seededShuffle([it.name, ...it.wrong], seedFrom(`choices-${dailyKey()}-${idx}-${it.name}`)));
    setDisabled([]);
    setPicked("");
    setPopup(null);
    countedRef.current = false;
    missRef.current = 0;
    setPhase("answer");
    qStartRef.current = performance.now();
    setNow(performance.now());
  }, []);

  // 次問への送り。凍結中は残り時間を保持して止める
  const scheduleNext = useCallback((delay: number, cb: () => void) => {
    if (pendingRef.current?.id) clearTimeout(pendingRef.current.id);
    const id = setTimeout(() => { pendingRef.current = null; cb(); }, delay);
    pendingRef.current = { id, fireAt: performance.now() + delay, remaining: delay, cb };
  }, []);

  const clearPending = useCallback(() => {
    if (pendingRef.current?.id) clearTimeout(pendingRef.current.id);
    pendingRef.current = null;
  }, []);

  const beginFreeze = useCallback((reason: string) => {
    if (freezeSetRef.current.has(reason)) return;
    if (freezeSetRef.current.size === 0) {
      freezeStartRef.current = performance.now();
      const p = pendingRef.current;
      if (p?.id) {
        clearTimeout(p.id);
        p.remaining = Math.max(0, p.fireAt - freezeStartRef.current);
        p.id = null;
      }
    }
    freezeSetRef.current.add(reason);
  }, []);

  const endFreeze = useCallback((reason: string) => {
    if (!freezeSetRef.current.has(reason)) return;
    freezeSetRef.current.delete(reason);
    if (freezeSetRef.current.size > 0) return;
    const t = performance.now();
    const delta = t - freezeStartRef.current;
    startRef.current += delta;
    qStartRef.current += delta;
    setFeverUntil((u) => (u > freezeStartRef.current ? u + delta : u));
    const p = pendingRef.current;
    if (p && p.id === null) {
      p.fireAt = t + p.remaining;
      p.id = setTimeout(() => { pendingRef.current = null; p.cb(); }, p.remaining);
    }
    setNow(t);
  }, []);

  const startGame = useCallback(() => {
    // スタート／もう一回の二度押しで即再スタートしない
    if (performance.now() - lastStartRef.current < 350) return;
    lastStartRef.current = performance.now();
    gameStartedAtRef.current = performance.now();
    clearPending();
    freezeSetRef.current.clear();
    activePointerRef.current = null;
    setPaused(false);
    setSaveFailed(false);
    const q = dailyQueue();
    setQueue(q);
    setHistory([]);
    setBanner(null);
    prevWaveRef.current = 0;
    waveRef.current = 0;
    setWave(0);
    setQIndex(0);
    setScore(0); setStreak(0); setMaxStreak(0);
    setCorrectCount(0); setTotalCount(0);
    setTimeLeft(GAME_MS);
    setFeverUntil(0);
    setPopup(null);
    setIsNewBest(false);
    savedRef.current = false;
    startRef.current = performance.now();
    setScreen("play");
    setupQuestion(q, 0);
    tone(660, 0, 0.1); tone(880, 0.1, 0.14);
  }, [clearPending, setupQuestion, tone]);

  const nextQuestion = useCallback(() => {
    const q = dataRef.current.queue;
    let nq = q;
    let ni = dataRef.current.qIndex + 1;
    if (ni >= q.length) {
      nq = seededShuffle(ITEMS, seedFrom(`oekaki-${dailyKey()}-lap2`));
      if (nq[0]?.name === q[q.length - 1]?.name) nq = [...nq.slice(1), nq[0] as Item];
      ni = 0;
      setQueue(nq);
    }
    setQIndex(ni);
    setupQuestion(nq, ni);
  }, [setupQuestion]);

  const finish = useCallback(() => {
    const { score: finalScore, correctCount: finalCorrect, totalCount: finalTotal } = dataRef.current;
    clearPending();
    freezeSetRef.current.clear();
    setPaused(false);
    setScreen("result");
    if (!savedRef.current) {
      savedRef.current = true;
      finalRef.current = { score: finalScore, correct: finalCorrect, total: finalTotal };
      setSaveFailed(false);
      if (finalScore > localBest) {
        writeBest(finalScore);
        setIsNewBest(true);
      }
      if (finalScore > readDailyBest()) {
        try { localStorage.setItem(`oekaki-daily-${dailyKey()}`, String(finalScore)); } catch { /* 保存できなくても遊べる */ }
        setDailyBest(finalScore);
      }
      saveScore.mutate(
        { score: finalScore, correct: finalCorrect, total: finalTotal },
        { onSuccess: (r) => { if (r.isNewBest) setIsNewBest(true); } },
      );
    }
    tone(523, 0, 0.14); tone(659, 0.14, 0.14); tone(784, 0.28, 0.22);
  }, [clearPending, localBest, saveScore, tone]);

  const retrySave = useCallback(() => {
    if (saveScore.isPending) return;
    saveScore.mutate(finalRef.current, {
      onSuccess: (r) => { if (r.isNewBest) setIsNewBest(true); },
    });
  }, [saveScore]);

  const pauseGame = useCallback(() => {
    setPaused(true);
    beginFreeze("manual");
  }, [beginFreeze]);

  const resumeGame = useCallback(() => {
    setPaused(false);
    endFreeze("manual");
  }, [endFreeze]);

  const quitToTitle = useCallback(() => {
    clearPending();
    freezeSetRef.current.clear();
    setPaused(false);
    setScreen("title");
  }, [clearPending]);

  // 画面が見えない間はタイマーも次問送りも止める（戻った瞬間に終わらない・進まない）
  useEffect(() => {
    if (screen !== "play") return;
    const onVis = () => {
      if (document.hidden) beginFreeze("hidden");
      else endFreeze("hidden");
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [screen, beginFreeze, endFreeze]);

  // 回答に使った指が離れたら、次の指を受け付ける
  useEffect(() => {
    const clear = (e: PointerEvent) => {
      if (activePointerRef.current === e.pointerId) activePointerRef.current = null;
    };
    window.addEventListener("pointerup", clear);
    window.addEventListener("pointercancel", clear);
    return () => {
      window.removeEventListener("pointerup", clear);
      window.removeEventListener("pointercancel", clear);
    };
  }, []);

  // メインループ
  useEffect(() => {
    if (screen !== "play") return;
    const id = setInterval(() => {
      if (freezeSetRef.current.size > 0 || document.hidden) return;
      const t = performance.now();
      setNow(t);
      const left = GAME_MS - (t - startRef.current);
      setTimeLeft(Math.max(0, left));
      if (left <= 0) {
        clearInterval(id);
        finish();
        return;
      }
      if (stateRef.current.phase === "answer") {
        const elapsed = t - qStartRef.current;
        const w = waveRef.current;
        if (elapsed > (WAVE_DRAW[w] as number) + (WAVE_GRACE[w] as number) && !countedRef.current) {
          countedRef.current = true;
          setPhase("timeout");
          setStreak(0);
          setFeverUntil(0);
          setHistory((h) => [...h, { item, ok: false, miss: missRef.current > 0 }]);
          setTotalCount((c) => c + 1);
          setPopup({ text: `こたえは「${item.name}」`, key: t, color: RED });
          tone(220, 0, 0.2);
          scheduleNext(1250, () => { if (stateRef.current.screen === "play") nextQuestion(); });
        }
      }
    }, 50);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, item.name]);

  useEffect(() => {
    if (screen !== "result") return;
    setShownScore(0);
    const started = performance.now();
    const id = setInterval(() => {
      const p = Math.min(1, (performance.now() - started) / 900);
      setShownScore(Math.round(score * p));
      if (p >= 1) clearInterval(id);
    }, 30);
    return () => clearInterval(id);
  }, [screen, score]);

  const elapsed = Math.max(0, now - qStartRef.current);
  const drawMs = WAVE_DRAW[wave] as number;
  const revealed = phase === "answer"
    ? Math.min(item.strokes.length, Math.floor((elapsed / drawMs) * item.strokes.length) + 1)
    : item.strokes.length;
  const progress = Math.min(1, elapsed / drawMs);

  const answer = (choice: string) => {
    if (phase !== "answer" || disabled.includes(choice)) return;
    if (paused || freezeSetRef.current.size > 0) return;
    // スタート／もう一回の二度押しが最初の回答に化けない
    if (performance.now() - gameStartedAtRef.current < 400) return;
    if (choice === item.name) {
      if (countedRef.current) return;
      countedRef.current = true;
      const base = Math.round((330 - 230 * progress) / 10) * 10;
      const pts = Math.round((base * (fever ? 2 : 1) * (wave === 2 ? 1.5 : 1)) / 10) * 10;
      setHistory((h) => [...h, { item, ok: true, miss: missRef.current > 0 }]);
      try { navigator.vibrate?.(18); } catch { /* 振動なしでも遊べる */ }
      const newStreak = streak + 1;
      setScore((s) => s + pts);
      setStreak(newStreak);
      setMaxStreak((m) => Math.max(m, newStreak));
      setCorrectCount((c) => c + 1);
      setTotalCount((c) => c + 1);
      setPicked(choice);
      setPhase("correct");
      setPopup({ text: `+${pts}`, key: performance.now(), color: fever ? RED : GREEN });
      setBurstKey((k) => k + 1);
      if (newStreak >= 3 && !fever) {
        setFeverUntil(performance.now() + 9000);
        tone(784, 0.16, 0.12); tone(988, 0.28, 0.12); tone(1175, 0.4, 0.2);
      } else if (fever) {
        setFeverUntil((u) => Math.max(u, performance.now() + 4000));
      }
      tone(880, 0, 0.1); tone(1175, 0.09, 0.16);
      scheduleNext(780, () => { if (stateRef.current.screen === "play") nextQuestion(); });
    } else {
      missRef.current += 1;
      try { navigator.vibrate?.([12, 30, 12]); } catch { /* 振動なしでも遊べる */ }
      setDisabled((d) => [...d, choice]);
      setStreak(0);
      setFeverUntil(0);
      setScore((s) => Math.max(0, s - 30));
      setPopup({ text: "-30", key: performance.now(), color: RED });
      tone(196, 0, 0.18);
    }
  };

  // 押した瞬間に判定。二本指の同時押し・長押し・右クリックでは誤爆しない
  const choicePointerDown = (e: ReactPointerEvent<HTMLButtonElement>, choice: string) => {
    if (!e.isPrimary || e.button !== 0) return;
    if (activePointerRef.current !== null) return;
    activePointerRef.current = e.pointerId;
    e.preventDefault();
    answer(choice);
  };

  const titleItem = ITEMS[0] as Item;
  const titleRevealed = (titleTick % (titleItem.strokes.length + 3)) + 1;
  const rank = useMemo(() => rankOf(score), [score]);
  const seconds = Math.ceil(timeLeft / 1000);

  return (
    <OneScreen maxWidth="430px" className="touch-manipulation px-4 select-none" style={{ backgroundColor: fever ? YELLOW : PAPER, backgroundImage: "radial-gradient(rgba(30,42,58,0.07) 1.6px, transparent 1.7px)", backgroundSize: "26px 26px", transition: "background-color .3s" }} onContextMenu={(e) => e.preventDefault()}>
        {screen === "title" && (
          <>
            <OneScreen.Fill className="flex min-h-0 items-center justify-center pt-3 pb-8">
            <div className="relative w-[min(80vw,300px,34dvh)]">
              <div className="rounded-[24px] border-4 p-2" style={{ borderColor: INK, background: PAPER, boxShadow: `6px 6px 0 ${INK}` }}>
                <div className="mx-auto aspect-square w-full">
                  <Drawing item={titleItem} revealed={Math.min(titleRevealed, titleItem.strokes.length)} />
                </div>
              </div>
              <Bird mood="draw" className="anim-bob pointer-events-none absolute -right-2 -bottom-8 w-24" />
              <p className="pointer-events-none absolute top-4 left-4 -rotate-6 rounded-full border-[3px] px-3 py-1 text-sm font-black" style={{ borderColor: INK, background: YELLOW }}>
                なにを描いてる？
              </p>
            </div>
            </OneScreen.Fill>
            <div className="pb-3">
            <h1 className="lowh-title text-center text-[42px] leading-none font-black tracking-wide">
              おえかき<span style={{ color: BLUE }}>当て</span>
            </h1>
            <p className="lowh-subtitle mt-2 text-center text-lg font-black">鳥の絵は下手。早押しで当てろ。</p>
            <p className="mt-2 text-center">
              <span className="inline-block -rotate-1 rounded-full border-[3px] px-3 py-1 text-sm font-black" style={{ borderColor: INK, background: YELLOW }}>
                {new Date().getMonth() + 1}月{new Date().getDate()}日のお題・60秒
              </span>
            </p>
            <p className="mt-2 text-center text-sm font-bold">今日は同じ順番。覚えるほど速くなる。</p>

            <button
              type="button"
              onClick={startGame}
              className="lowh-big-btn mt-4 w-full rounded-full border-4 py-3.5 text-2xl font-black"
              style={{ borderColor: INK, background: RED, color: PAPER, boxShadow: `0 6px 0 ${INK}` }}
            >
              スタート
            </button>

            <div className="mt-3 flex items-center justify-between text-sm font-black">
              <span>{dailyBest > 0 ? `今日のベスト ${dailyBest}点` : best > 0 ? `ベスト ${best}点` : "まだ記録なし"}</span>
              <button type="button" aria-label={muted ? "音を出す" : "音を消す"} onClick={() => setMuted((m) => !m)} className="lowh-small-btn rounded-full border-[3px] px-3 py-1" style={{ borderColor: INK, background: PAPER }}>
                {muted ? "音なし" : "音あり"}
              </button>
            </div>
            <button type="button" onClick={runSelfTest} className="lowh-small-btn mx-auto mt-1 block text-xs font-bold underline underline-offset-4">
              どうさチェック
            </button>
            {selfTest && <p role="status" className="anim-pop mt-1 text-center text-xs font-black" style={{ color: GREEN }}>{selfTest}</p>}
            </div>
          </>
        )}

        {screen === "play" && (
          <>
            <div className="flex items-end justify-between gap-2 pt-2">
              <div>
                <p className="text-xs font-black">のこり</p>
                <p className="lowh-num text-4xl leading-none font-black" style={{ color: seconds <= 10 ? RED : INK }}>{seconds}<span className="text-lg">秒</span></p>
              </div>
              {fever ? (
                <p className="anim-fever rounded-full border-[3px] px-3 py-1 text-lg font-black" style={{ borderColor: INK, background: RED, color: PAPER }}>フィーバー ×2</p>
              ) : streak >= 2 ? (
                <p className="rounded-full border-[3px] px-3 py-1 text-base font-black" style={{ borderColor: INK, background: YELLOW }}>あと1つでフィーバー</p>
              ) : streak === 1 ? (
                <p className="text-base font-black">1れんぞく</p>
              ) : <span />}
              <div className="text-right">
                <p className="text-xs font-black">スコア</p>
                <p className="lowh-num text-4xl leading-none font-black">{score}</p>
              </div>
            </div>
            <div className="mt-2 flex items-center gap-2">
              <div className="h-4 flex-1 overflow-hidden rounded-full border-[3px]" style={{ borderColor: INK, background: PAPER }}>
                <div className="h-full" style={{ width: `${(timeLeft / GAME_MS) * 100}%`, background: seconds <= 10 ? RED : BLUE, transition: "width .05s linear" }} />
              </div>
              <span className="flex shrink-0 items-center gap-1" aria-label={`第${wave + 1}波`}>
                {[0, 1, 2].map((i) => (
                  <span key={i} className="h-3 w-3 rounded-full border-2" style={{ borderColor: INK, background: i <= wave ? (i === 2 ? RED : YELLOW) : PAPER }} />
                ))}
              </span>
              <button
                type="button"
                aria-label="一時停止"
                onClick={pauseGame}
                className="lowh-small-btn shrink-0 rounded-full border-[3px] px-3 py-0.5 text-sm font-black"
                style={{ borderColor: INK, background: PAPER, boxShadow: `0 3px 0 ${INK}` }}
              >
                ❚❚ 止める
              </button>
            </div>

            <OneScreen.Fill className="flex min-h-0 items-center justify-center pt-3 pb-9">
            <div className="relative w-[min(90vw,350px,42dvh)]">
              <div className={`rounded-[24px] border-4 p-1.5 ${phase === "timeout" ? "anim-shake" : wave === 2 ? "anim-wobble" : ""}`} style={{ borderColor: INK, background: PAPER, boxShadow: `6px 6px 0 ${INK}` }}>
                <div className="mx-auto aspect-square w-full">
                  <Drawing item={item} revealed={revealed} full={phase !== "answer"} order={strokeOrder} />
                </div>
              </div>
              {banner && (
                <p key={banner.key} className="anim-banner pointer-events-none absolute top-1/2 left-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-full border-4 px-5 py-2 text-2xl font-black whitespace-nowrap" style={{ borderColor: INK, background: wave === 2 ? RED : YELLOW, color: wave === 2 ? PAPER : INK, boxShadow: `5px 5px 0 ${INK}` }}>
                  {banner.text}
                </p>
              )}
              <Bird
                mood={phase === "correct" ? "happy" : phase === "timeout" ? "sad" : fever ? "fever" : "draw"}
                className="anim-bob pointer-events-none absolute -right-1 -bottom-7 w-24"
              />
              {phase === "correct" && (
                <p className="anim-pop pointer-events-none absolute top-3 left-3 -rotate-6 rounded-full border-[3px] px-3 py-1 text-xl font-black" style={{ borderColor: INK, background: GREEN, color: PAPER }}>○ せいかい！</p>
              )}
              {popup && (
                <p key={popup.key} className="score-popup pointer-events-none absolute top-10 right-4 text-3xl font-black" style={{ color: popup.color }}>{popup.text}</p>
              )}
              {burstKey > 0 && phase === "correct" && (
                <div key={burstKey} className="pointer-events-none absolute top-1/2 left-1/2">
                  {[BLUE, YELLOW, RED, GREEN, BLUE, YELLOW, RED, GREEN].map((c, i) => {
                    const angle = (i / 8) * Math.PI * 2;
                    return (
                      <span key={i} className="burst-dot absolute h-3.5 w-3.5 rounded-full border-2" style={{
                        background: c, borderColor: INK,
                        ["--dx" as string]: `${Math.cos(angle) * 110}px`,
                        ["--dy" as string]: `${Math.sin(angle) * 110}px`,
                      }} />
                    );
                  })}
                </div>
              )}
            </div>
            </OneScreen.Fill>
            <div className="pb-3">
            <div className="mb-2 flex h-[38px] items-center justify-center gap-1" aria-label="答えた絵">
              {history.length === 0 ? (
                <p className="text-sm font-black">なにを描いてる？</p>
              ) : (
                <>
                  {history.length > 8 && <span className="text-xs font-black">+{history.length - 8}</span>}
                  {history.slice(-8).map((h, i) => (
                    <Stamp key={`${history.length - Math.min(8, history.length) + i}-${h.item.name}`} item={h.item} ok={h.ok} miss={h.miss} />
                  ))}
                </>
              )}
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              {choices.map((choice) => {
                const isWrong = disabled.includes(choice);
                const isRight = phase !== "answer" && choice === item.name;
                return (
                  <button
                    key={choice}
                    type="button"
                    aria-label={`答え ${choice}`}
                    disabled={isWrong || phase !== "answer" || paused}
                    onPointerDown={(e) => choicePointerDown(e, choice)}
                    onClick={(e) => { if (e.detail === 0) answer(choice); }}
                    className={`flex min-h-[64px] items-center justify-center whitespace-nowrap rounded-[18px] border-4 px-1 py-2 leading-tight font-black ${isWrong ? "anim-shake" : ""}`}
                    style={{
                      fontSize: choice.length >= 6 ? 14 : choice.length >= 5 ? 15 : 19,
                      borderColor: INK,
                      background: isRight ? GREEN : isWrong ? RED : PAPER,
                      color: isRight || isWrong ? PAPER : INK,
                      boxShadow: `0 5px 0 ${INK}`,
                      opacity: phase === "timeout" && !isRight ? 0.45 : 1,
                    }}
                  >
                    {isWrong ? "✕ " : isRight ? "○ " : ""}{choice}
                  </button>
                );
              })}
            </div>
            </div>
            {paused && (
              <div className="fixed inset-0 z-20 flex items-center justify-center px-6" style={{ background: "rgba(30,42,58,0.55)" }} role="dialog" aria-modal="true" aria-label="一時停止中">
                <div className="w-full max-w-[320px] rounded-[24px] border-4 p-5 text-center" style={{ borderColor: INK, background: PAPER, boxShadow: `6px 6px 0 ${INK}` }}>
                  <p className="text-2xl font-black">一時停止中</p>
                  <button
                    type="button"
                    autoFocus
                    onClick={resumeGame}
                    className="mt-4 w-full rounded-full border-4 py-3 text-xl font-black"
                    style={{ borderColor: INK, background: GREEN, color: PAPER, boxShadow: `0 5px 0 ${INK}` }}
                  >
                    再開
                  </button>
                  <button
                    type="button"
                    onClick={quitToTitle}
                    className="mt-3 w-full rounded-full border-4 py-2.5 text-base font-black"
                    style={{ borderColor: INK, background: PAPER, boxShadow: `0 4px 0 ${INK}` }}
                  >
                    タイトルへ
                  </button>
                  <p className="mt-3 text-xs font-bold">タイトルへ戻ると、このプレイの記録は保存されません</p>
                </div>
              </div>
            )}
          </>
        )}

        {screen === "result" && (
          <>
            <OneScreen.Fill className="flex min-h-0 flex-col items-center justify-center">
            <div className="relative">
              <Bird mood={score >= 1400 ? "happy" : "draw"} className="anim-bob lowh-result-bird pointer-events-none w-24" />
              <span className="anim-star pointer-events-none absolute -top-2 -right-8 flex h-16 w-16 items-center justify-center rounded-full border-4 text-4xl font-black" style={{ borderColor: INK, background: rank.color, color: PAPER, boxShadow: `4px 4px 0 ${INK}` }}>
                {rank.rank}
              </span>
            </div>
            <p className="mt-2 text-lg font-black">{rank.word}</p>
            {isNewBest && (
              <p className="anim-pop mt-2 -rotate-2 rounded-full border-[3px] px-4 py-1 text-lg font-black" style={{ borderColor: INK, background: YELLOW }}>ベスト更新！</p>
            )}
            <p className="mt-4 text-sm font-black">スコア</p>
            <p className="lowh-score text-[54px] leading-none font-black">{shownScore}<span className="text-2xl">点</span></p>
            {history.length > 0 && (
              <div className="mt-3 w-full max-w-[340px] rounded-[18px] border-4 px-2.5 py-2" style={{ borderColor: INK, background: PAPER, boxShadow: `4px 4px 0 ${INK}` }} aria-label="今日のおえかき帳">
                <p className="mb-1.5 text-center text-xs font-black">{new Date().getMonth() + 1}月{new Date().getDate()}日のおえかき帳</p>
                <div className="flex flex-wrap justify-center gap-1">
                  {history.map((h, i) => (
                    <Stamp key={`${i}-${h.item.name}`} item={h.item} ok={h.ok} miss={h.miss} size={40} />
                  ))}
                </div>
              </div>
            )}
            </OneScreen.Fill>
            <div className="pb-3">
            {saveFailed && (
              <div role="alert" className="mb-3 flex items-center justify-between gap-3 rounded-[18px] border-4 px-3 py-2" style={{ borderColor: INK, background: YELLOW, boxShadow: `0 4px 0 ${INK}` }}>
                <p className="text-sm font-black">スコアを保存できませんでした</p>
                <button
                  type="button"
                  aria-label="保存を再試行"
                  onClick={retrySave}
                  disabled={saveScore.isPending}
                  className="lowh-small-btn shrink-0 rounded-full border-[3px] px-4 py-1 text-sm font-black"
                  style={{ borderColor: INK, background: PAPER, boxShadow: `0 3px 0 ${INK}` }}
                >
                  {saveScore.isPending ? "保存中…" : "再試行"}
                </button>
              </div>
            )}
            <div className="lowh-stats grid w-full grid-cols-3 gap-2.5 text-center">
              {[
                { label: "せいかい", value: `${correctCount}/${totalCount}` },
                { label: "最大れんぞく", value: `${maxStreak}` },
                { label: "今日のベスト", value: `${Math.max(dailyBest, score)}` },
              ].map((s) => (
                <div key={s.label} className="rounded-[18px] border-4 px-1 py-3" style={{ borderColor: INK, background: PAPER, boxShadow: `0 4px 0 ${INK}` }}>
                  <p className="text-[11px] font-black">{s.label}</p>
                  <p className="text-2xl font-black">{s.value}</p>
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={startGame}
              className="lowh-big-btn mt-4 w-full rounded-full border-4 py-3.5 text-2xl font-black"
              style={{ borderColor: INK, background: RED, color: PAPER, boxShadow: `0 6px 0 ${INK}` }}
            >
              もう一回
            </button>
            <button
              type="button"
              onClick={() => setScreen("title")}
              className="lowh-big-btn mt-3 w-full rounded-full border-4 py-3 text-lg font-black"
              style={{ borderColor: INK, background: PAPER, boxShadow: `0 5px 0 ${INK}` }}
            >
              タイトルへ
            </button>
            </div>
          </>
        )}
    </OneScreen>
  );
}
