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

function Bird({ mood, className = "" }: { mood: "draw" | "happy" | "sad" | "fever"; className?: string }) {
  return (
    <svg viewBox="0 0 180 180" className={className} role="img" aria-label="青い鳥">
      <path d="M38 118 L8 146 L34 150 L16 168 L52 158" fill={BLUE} stroke={INK} strokeWidth="5" strokeLinejoin="round" />
      <ellipse cx="88" cy="96" rx="54" ry="60" fill={BLUE} stroke={INK} strokeWidth="5" />
      <ellipse cx="92" cy="118" rx="32" ry="36" fill={PAPER} />
      <path d="M74 40 C66 22 52 14 40 14 M88 36 C86 18 78 8 66 4 M102 40 C108 24 120 16 132 16" fill="none" stroke={BLUE} strokeWidth="9" strokeLinecap="round" />
      <path d="M74 40 C66 22 52 14 40 14 M88 36 C86 18 78 8 66 4 M102 40 C108 24 120 16 132 16" fill="none" stroke={INK} strokeWidth="2.5" strokeLinecap="round" opacity="0.35" />
      {mood === "happy" || mood === "fever" ? (
        <path d="M96 78 C102 68 114 68 120 78" fill="none" stroke={INK} strokeWidth="6" strokeLinecap="round" />
      ) : (
        <>
          <circle cx="108" cy="76" r="13" fill={PAPER} stroke={INK} strokeWidth="4" />
          <circle cx={mood === "sad" ? 106 : 112} cy={mood === "sad" ? 80 : 76} r="6" fill={INK} />
          <circle cx="114" cy="73" r="2.2" fill={PAPER} />
        </>
      )}
      <path d={mood === "sad" ? "M126 92 L148 98 L128 106 Z" : "M124 88 L154 96 L126 108 Z"} fill={YELLOW} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      <circle cx="92" cy="98" r="10" fill={RED} opacity="0.55" />
      <g className={mood === "draw" || mood === "fever" ? "anim-scribble" : ""} style={{ transformOrigin: "118px 116px" }}>
        <path d="M112 108 L158 148 L146 162 L104 126 Z" fill={YELLOW} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
        <path d="M146 162 L158 148 L166 168 Z" fill={PAPER} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
        <path d="M160 160 L166 168 L156 166 Z" fill={INK} />
        <path d="M112 108 L122 98 L134 110 L122 120 Z" fill={RED} stroke={INK} strokeWidth="4" strokeLinejoin="round" />
      </g>
      <path d={mood === "happy" || mood === "fever" ? "M52 104 C30 88 24 62 34 48 C52 60 62 82 60 104 Z" : "M54 102 C38 122 40 146 56 156 C68 138 66 116 54 102 Z"} fill={BLUE} stroke={INK} strokeWidth="5" strokeLinejoin="round" />
      <path d="M72 156 L72 170 M66 170 L80 170 M106 156 L106 170 M100 170 L114 170" stroke={YELLOW} strokeWidth="6" strokeLinecap="round" />
    </svg>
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
