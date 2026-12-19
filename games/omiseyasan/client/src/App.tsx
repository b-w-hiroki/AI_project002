import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";

/*
 * 型紙（見た目の基準）
 * 色は6色まで：墨 #33241a / 紙 #fff6e5 / 深緑 #1c6b52 / 朱 #e4572e /
 *              山吹 #f4b41a / 空 #79b5d9。濃淡はこの6色の範囲で作る。
 * 角丸は14px一種（円形の部品＝目・スタンプ・ゲージ端は形そのもの）。
 * 枠は 0 か 2px 以上。階層は面の明度差で作る。
 * 鳥は基準の1枚（黄色い丸い体・短いくちばし・頭に羽1枚・太い輪郭線）から
 * 部品組み替え。表情5種：通常・集中・喜び・驚き・悔しさ。
 * ステージは遠景（窓の外）・中景（壁と小物）・近景（客と店員）・
 * 前景（提灯と葉）の4層。
 */

/* ============================== data ============================== */

type ItemId = "pan" | "juice" | "milk" | "onigiri" | "cake" | "pudding";
type Phase = "title" | "playing" | "result";
type Rank = "S" | "A" | "B" | "C";

const INK = "#33241a";

const ITEMS: { id: ItemId; name: string; price: number; bg: string }[] = [
  { id: "pan", name: "パン", price: 180, bg: "#fbe0d5" },
  { id: "juice", name: "ジュース", price: 150, bg: "#ffe3c2" },
  { id: "milk", name: "牛乳", price: 160, bg: "#dceef8" },
  { id: "onigiri", name: "おにぎり", price: 140, bg: "#dcefe2" },
  { id: "cake", name: "ケーキ", price: 320, bg: "#fbe0d5" },
  { id: "pudding", name: "プリン", price: 220, bg: "#fff0c9" },
];
const ITEM_MAP = new Map(ITEMS.map((i) => [i.id, i]));
const GAME_SECONDS = 90;
const TRAY_MAX = 4;

function rankFor(sales: number): Rank {
  if (sales >= 10000) return "S";
  if (sales >= 7000) return "A";
  if (sales >= 4500) return "B";
  return "C";
}
const RANK_WORD: Record<Rank, string> = {
  S: "行列のできる名店！",
  A: "常連さんが増えそう！",
  B: "なかなかの腕前！",
  C: "明日もがんばろう！",
};

/* ============================== sound ============================== */

type SoundKind = "tap" | "trash" | "serve" | "fever" | "wrong" | "leave" | "select" | "count" | "finish" | "record" | "start";

function useSound(enabled: boolean) {
  const ctxRef = useRef<AudioContext | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  return useCallback((kind: SoundKind) => {
    if (!enabledRef.current) return;
    try {
      if (!ctxRef.current) {
        const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AC) return;
        ctxRef.current = new AC();
      }
      const ctx = ctxRef.current;
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
      const tone = (freq: number, at: number, dur: number, type: OscillatorType, vol = 0.12) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.value = freq;
        const t = ctx.currentTime + at;
        gain.gain.setValueAtTime(vol, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + dur + 0.02);
      };
      switch (kind) {
        case "tap": tone(720, 0, 0.07, "sine", 0.08); break;
        case "select": tone(520, 0, 0.06, "sine", 0.06); break;
        case "trash": tone(300, 0, 0.12, "triangle", 0.09); tone(190, 0.07, 0.14, "triangle", 0.08); break;
        case "serve":
          tone(659, 0, 0.12, "sine"); tone(784, 0.09, 0.12, "sine"); tone(1047, 0.18, 0.22, "sine");
          break;
        case "fever":
          [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, i * 0.07, 0.16, "square", 0.05));
          break;
        case "wrong": tone(196, 0, 0.18, "square", 0.06); tone(165, 0.12, 0.22, "square", 0.06); break;
        case "leave": tone(392, 0, 0.16, "triangle", 0.09); tone(311, 0.14, 0.24, "triangle", 0.09); break;
        case "count": tone(880, 0, 0.08, "sine", 0.07); break;
        case "start": tone(523, 0, 0.12, "sine"); tone(784, 0.11, 0.2, "sine"); break;
        case "finish":
          [784, 659, 523, 659, 784].forEach((f, i) => tone(f, i * 0.13, 0.2, "sine"));
          break;
        case "record":
          [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => tone(f, i * 0.11, 0.24, "sine"));
          break;
      }
    } catch {
      /* sound is best-effort */
    }
  }, []);
}

/* ============================== item shapes ============================== */

/**
 * Shelf items share one drawing rule: thick ink outline, one shadow side,
 * one highlight. No faces on food — the birds carry the expressions.
 */
const ItemShape = memo(function ItemShape({ id, size = 36 }: { id: ItemId; size?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 48 48", "aria-hidden": true } as const;
  const line = { stroke: INK, strokeWidth: 2.6, strokeLinejoin: "round" as const, strokeLinecap: "round" as const };
  switch (id) {
    case "pan":
      return (
        <svg {...common}>
          <ellipse cx="24" cy="41" rx="15" ry="3" fill={INK} opacity="0.14" />
          <path d="M7 30 a17 13 0 0 1 34 0 q0 8 -8 9 H15 q-8 -1 -8 -9 Z" fill="#eda54c" {...line} />
          <path d="M7 30 a17 13 0 0 1 34 0 q-17 6 -34 0 Z" fill="#f7c06a" />
          <path d="M15 21 q3 4 0 8 M24 19 q3 4 0 8 M33 21 q3 4 0 8" stroke="#fff3d6" strokeWidth="3.2" fill="none" strokeLinecap="round" />
          <g fill="#8a5a33">
            <ellipse cx="17" cy="34" rx="1.8" ry="1.1" transform="rotate(-24 17 34)" />
            <ellipse cx="26" cy="36" rx="1.8" ry="1.1" transform="rotate(18 26 36)" />
            <ellipse cx="34" cy="33" rx="1.8" ry="1.1" transform="rotate(-14 34 33)" />
          </g>
        </svg>
      );
    case "juice":
      return (
        <svg {...common}>
          <ellipse cx="24" cy="44" rx="12" ry="2.6" fill={INK} opacity="0.14" />
          <path d="M31 4 L25 17" stroke="#e4572e" strokeWidth="4.4" strokeLinecap="round" />
          <path d="M31 4 L25 17" stroke={INK} strokeWidth="4.4" strokeLinecap="round" opacity="0" />
          <path d="M12 15 h24 l-2.6 26 a3.4 3.4 0 0 1 -3.4 3 H18 a3.4 3.4 0 0 1 -3.4 -3 Z" fill="#f6b73c" {...line} />
          <path d="M12 15 h24 l-.7 7 H12.7 Z" fill="#ffd94d" />
          <path d="M17 25 v13" stroke="#fff3d6" strokeWidth="3.4" strokeLinecap="round" opacity="0.85" />
          <circle cx="28" cy="33" r="5.4" fill="#eda51f" stroke="#fff3d6" strokeWidth="2.2" />
          <path d="M28 28 v10 M23.5 30.5 l9 5 M32.5 30.5 l-9 5" stroke="#fff3d6" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case "milk":
      return (
        <svg {...common}>
          <ellipse cx="24" cy="44" rx="11" ry="2.6" fill={INK} opacity="0.14" />
          <rect x="18.5" y="4" width="11" height="7" rx="2.4" fill="#4a90c2" {...line} />
          <path d="M19 11 h10 l3.4 7.4 V40 a3.4 3.4 0 0 1 -3.4 3.4 H19 A3.4 3.4 0 0 1 15.6 40 V18.4 Z" fill="#ffffff" {...line} />
          <path d="M28.6 13.4 l3.8 5 V40 a3.4 3.4 0 0 1 -3.4 3.4 h-2.4 Z" fill="#dceef8" />
          <rect x="15.6" y="26" width="16.8" height="11" fill="#79b5d9" />
          <path d="M24 28.2 q3.4 4 0 6.4 q-3.4 -2.4 0 -6.4" fill="#ffffff" />
          <path d="M19 16 v6" stroke="#dceef8" strokeWidth="3" strokeLinecap="round" />
        </svg>
      );
    case "onigiri":
      return (
        <svg {...common}>
          <ellipse cx="24" cy="43" rx="14" ry="2.8" fill={INK} opacity="0.14" />
          <path d="M24 6 q2.4 0 3.8 2.2 L41 36 a4.4 4.4 0 0 1 -4 6 H11 a4.4 4.4 0 0 1 -4 -6 L20.2 8.2 Q21.6 6 24 6 Z" fill="#ffffff" {...line} />
          <path d="M33 21 L41 36 a4.4 4.4 0 0 1 -4 6 h-6 Z" fill="#f3e8d2" />
          <rect x="17.5" y="29" width="13" height="13" rx="2.4" fill="#1c6b52" {...line} />
          <path d="M20.5 32.5 v6 M24 32.5 v6 M27.5 32.5 v6" stroke="#14503d" strokeWidth="2" strokeLinecap="round" />
          <g fill={INK} opacity="0.55">
            <ellipse cx="20" cy="18" rx="1.5" ry="0.9" transform="rotate(-20 20 18)" />
            <ellipse cx="27" cy="15" rx="1.5" ry="0.9" transform="rotate(16 27 15)" />
            <ellipse cx="24" cy="23" rx="1.5" ry="0.9" transform="rotate(-8 24 23)" />
          </g>
        </svg>
      );
    case "cake":
      return (
        <svg {...common}>
          <ellipse cx="24" cy="43" rx="15" ry="2.8" fill={INK} opacity="0.14" />
          <path d="M7 41 L41 20 V41 Z" fill="#fff6e5" {...line} />
          <path d="M11.5 36.5 L41 20" stroke="#f08a6b" strokeWidth="4.6" strokeLinecap="round" />
          <path d="M9.5 39.5 L41 22" stroke="#fbe0d5" strokeWidth="3" strokeLinecap="round" />
          <path d="M7 41 L41 20 l-3.4 -6.4 q-2 2.6 -4.6 .8 q-2.4 -1.8 -4.8 .4 q-2.6 2.4 -5.2 .2 q-2.4 -2 -5 .2 q-2.4 2 -4.8 0 q-2.2 -1.8 -4.4 .4 Z" fill="#e4572e" {...line} />
          <circle cx="36.5" cy="10.5" r="5.2" fill="#c22e3e" {...line} />
          <circle cx="34.6" cy="8.6" r="1.7" fill="#ffffff" opacity="0.85" />
          <path d="M36.5 5.8 q1.6 -3.6 5.4 -3.8" stroke="#1c6b52" strokeWidth="2.6" fill="none" strokeLinecap="round" />
        </svg>
      );
    case "pudding":
      return (
        <svg {...common}>
          <ellipse cx="24" cy="42" rx="16" ry="3.4" fill="#dceef8" {...line} />
          <path d="M13 17 h22 l-2.6 19 a3.4 3.4 0 0 1 -3.4 3 H19 a3.4 3.4 0 0 1 -3.4 -3 Z" fill="#ffd94d" {...line} />
          <path d="M13 17 h22 l-.8 6.4 q-3 2.6 -5.6 0 q-2.8 -2.8 -5.4 0 q-2.8 2.8 -5.4 0 q-2.6 -2.6 -4.4 -.6 Z" fill="#b96f24" />
          <ellipse cx="24" cy="16.4" rx="11.6" ry="3" fill="#8a4f16" {...line} />
          <path d="M17.5 27 v8" stroke="#fff3d6" strokeWidth="3.2" strokeLinecap="round" opacity="0.9" />
          <circle cx="24" cy="10.4" r="4.6" fill="#c22e3e" {...line} />
          <circle cx="22.4" cy="8.8" r="1.5" fill="#ffffff" opacity="0.85" />
          <path d="M24 6.4 q1.4 -3.2 4.8 -3.4" stroke="#1c6b52" strokeWidth="2.4" fill="none" strokeLinecap="round" />
        </svg>
      );
  }
});

/* ============================== bird character ============================== */

type Mood = "smile" | "flat" | "worried" | "happy" | "angry";
// 表情5種：smile=通常 / flat=集中 / happy=喜び / worried=驚き / angry=悔しさ

/**
 * The bird, from one baseline sheet: round yellow body, short beak, a single
 * head feather, thick ink outline. Customers and the clerk are the same bird
 * with swapped parts — belly tint, feather colour, scarf colour, accessory
 * (feather / bow / cap / headband). The clerk adds apron + headband.
 */
const BirdFigure = memo(function BirdFigure({ belly, crest, body, style, mood, clerk = false, serving = false, width = 76 }: {
  belly: string; crest: string; body: string; style: number; mood: Mood;
  clerk?: boolean; serving?: boolean; width?: number;
}) {
  const outline = { stroke: INK, strokeWidth: 3.2, strokeLinejoin: "round" as const, strokeLinecap: "round" as const };
  return (
    <svg width={width} height={width * 92 / 80} viewBox="0 0 80 92" aria-hidden="true">
      {/* ground shadow */}
      <ellipse cx="41" cy="87" rx="20" ry="3.6" fill={INK} opacity="0.16" />
      {/* tail feathers */}
      <path d="M17 64 q-12 0 -15 9 q9 3 16 -3 Z" fill="#2f7fb8" {...outline} />
      <path d="M19 56 q-11 -3 -16 4 q8 5 15 1 Z" fill="#f4b41a" {...outline} />
      {/* feet */}
      <path d="M30 82 q-4 4 -8 3 q3 -4 6 -5 M34 82 q0 5 -4 6 q-1 -4 1 -6" fill="#eda51f" {...outline} strokeWidth={2.6} />
      <path d="M48 82 q4 4 8 3 q-3 -4 -6 -5 M44 82 q0 5 4 6 q1 -4 -1 -6" fill="#eda51f" {...outline} strokeWidth={2.6} />
      {/* round yellow body (the baseline) */}
      <ellipse cx="41" cy="53" rx="27" ry="30" fill="#3f9fd8" {...outline} />
      {/* shadow side + top light */}
      <path d="M62 34 a27 30 0 0 1 -4 42 q10 -20 4 -42 Z" fill="#2f7fb8" opacity="0.55" />
      <ellipse cx="29" cy="34" rx="9" ry="6" fill="#bfe0f2" opacity="0.8" transform="rotate(-24 29 34)" />
      {/* belly */}
      <ellipse cx="44" cy="64" rx="15.5" ry="17" fill={belly} />
      <path d="M31 54 a15.5 17 0 0 1 26 0" fill="none" stroke="#2f7fb8" strokeWidth="2.4" strokeLinecap="round" opacity="0.7" />
      {clerk ? (
        <>
          {/* apron */}
          <path d="M27 50 h30 l3.4 28 q-18 6 -36.8 0 Z" fill="#ffffff" {...outline} strokeWidth={2.8} />
          <path d="M27 50 q15 8 30 0" fill="none" stroke="#1c6b52" strokeWidth="4" strokeLinecap="round" />
          <rect x="36" y="64" width="13" height="10" rx="2.4" fill="#dcefe2" stroke="#1c6b52" strokeWidth="2.2" />
          <path d="M39.5 69 h6" stroke="#1c6b52" strokeWidth="2.2" strokeLinecap="round" />
        </>
      ) : (
        <>
          {/* scarf in the customer's colour */}
          <path d="M23 51 q18 10 36 0 l-2.6 7.4 q-15.4 7.4 -30.8 0 Z" fill={body} {...outline} strokeWidth={2.8} />
          <path d="M53 57 l6.4 10.4 l-8.4 2.2 l-3.2 -9.4 Z" fill={body} {...outline} strokeWidth={2.6} />
        </>
      )}
      {/* wing — waves when the clerk serves */}
      <g className={`om-wing ${serving ? "om-wing-wave" : ""}`}>
        <path d="M19 50 q-8 16 4 27 q8 -4 8.6 -15 q.6 -11 -12.6 -12 Z" fill="#2f7fb8" {...outline} />
        <path d="M21 58 q4 6 3 12 M26 56 q3.4 5 2.6 10" fill="none" stroke="#b96f24" strokeWidth="2.2" strokeLinecap="round" />
      </g>
      {/* single head feather (always present) */}
      <path d="M40 24 q-3 -14 8 -20 q4 11 -3 19 q-3 3 -5 1 Z" fill={crest} {...outline} strokeWidth={2.8} />
      <path d="M42 22 q2 -8 5 -14" fill="none" stroke={INK} strokeWidth="2" strokeLinecap="round" opacity="0.45" />
      {/* accessory parts */}
      {style === 1 && !clerk && (
        <g {...outline} strokeWidth={2.6}>
          <path d="M52 16 l11 -6 q2 7 -3 11 Z" fill="#e4572e" />
          <path d="M52 16 l-4 -11 q8 -1 10 6 Z" fill="#e4572e" />
          <circle cx="52" cy="16" r="3.6" fill="#b23c14" />
        </g>
      )}
      {style === 2 && !clerk && (
        <g>
          <path d="M17 32 a26 22 0 0 1 48 -6 l1 5 q-24 -8 -48 5 Z" fill={body} {...outline} strokeWidth={2.8} />
          <path d="M60 27 q13 -2 16 4 q-9 4 -17 1 Z" fill={body} {...outline} strokeWidth={2.8} />
        </g>
      )}
      {style === 3 && !clerk && (
        <path d="M16 36 a27 26 0 0 1 50 -8 l1.4 6.4 a30 24 0 0 0 -50 8 Z" fill={body} {...outline} strokeWidth={2.8} />
      )}
      {clerk && (
        <g>
          <path d="M15 37 a27 26 0 0 1 52 -9 l1.4 6.6 a30 24 0 0 0 -52 9 Z" fill="#e4572e" {...outline} strokeWidth={2.8} />
          <circle cx="66" cy="27" r="4.4" fill="#e4572e" {...outline} strokeWidth={2.6} />
          <path d="M68 31 q7 3 6 11 q-6 -1 -8 -7 Z" fill="#b23c14" {...outline} strokeWidth={2.6} />
        </g>
      )}
      {/* cheeks */}
      <circle cx="24" cy="47" r="4.6" fill="#f2a0a0" opacity={mood === "happy" ? 0.95 : 0.65} />
      <circle cx="58" cy="47" r="4.6" fill="#f2a0a0" opacity={mood === "happy" ? 0.95 : 0.65} />
      {/* eyes + brows per expression */}
      {mood === "happy" ? (
        <path d="M27 40 q4.5 -5.5 9 0 M47 40 q4.5 -5.5 9 0" fill="none" stroke={INK} strokeWidth="3.4" strokeLinecap="round" />
      ) : mood === "worried" ? (
        <>
          <circle cx="32" cy="39" r="5.6" fill="#ffffff" {...outline} strokeWidth={2.6} />
          <circle cx="51" cy="39" r="5.6" fill="#ffffff" {...outline} strokeWidth={2.6} />
          <circle cx="32" cy="40" r="2.2" fill={INK} />
          <circle cx="51" cy="40" r="2.2" fill={INK} />
          <path d="M26 30 q6 -4 11 -1 M46 29 q5 -3 11 1" fill="none" stroke={INK} strokeWidth="2.8" strokeLinecap="round" />
        </>
      ) : mood === "flat" ? (
        <>
          <ellipse cx="32" cy="40" rx="3" ry="3.6" fill={INK} />
          <ellipse cx="51" cy="40" rx="3" ry="3.6" fill={INK} />
          <circle cx="33" cy="38.6" r="1" fill="#ffffff" />
          <circle cx="52" cy="38.6" r="1" fill="#ffffff" />
          <path d="M26 34.5 h11 M46 34.5 h11" stroke={INK} strokeWidth="3" strokeLinecap="round" />
          <path d="M26 36.4 q6 2.4 12 0 M45 36.4 q6 2.4 12 0" fill="none" stroke="#2f7fb8" strokeWidth="2.6" strokeLinecap="round" />
        </>
      ) : mood === "angry" ? (
        <>
          <path d="M26 35 l11 4.4 M57 35 l-11 4.4" stroke={INK} strokeWidth="3.4" strokeLinecap="round" />
          <path d="M28 43 q4 -3 8 0 M47 43 q4 -3 8 0" fill="none" stroke={INK} strokeWidth="3.2" strokeLinecap="round" />
          <path d="M62 30 v7 M58.5 33.5 h7" stroke="#e4572e" strokeWidth="3" strokeLinecap="round" />
        </>
      ) : (
        <>
          <ellipse cx="32" cy="39" rx="3.2" ry="4.4" fill={INK} />
          <ellipse cx="51" cy="39" rx="3.2" ry="4.4" fill={INK} />
          <circle cx="33.2" cy="37.4" r="1.2" fill="#ffffff" />
          <circle cx="52.2" cy="37.4" r="1.2" fill="#ffffff" />
        </>
      )}
      {/* short beak per expression */}
      {mood === "happy" ? (
        <g {...outline} strokeWidth={2.6}>
          <path d="M34 44 h15 l-7.5 7 Z" fill="#f6b73c" />
          <path d="M36 52.4 h11 l-5.5 5.4 Z" fill="#eda51f" />
          <ellipse cx="41.5" cy="52" rx="3.4" ry="1.8" fill="#c22e3e" stroke="none" />
        </g>
      ) : mood === "worried" ? (
        <ellipse cx="41.5" cy="49" rx="3.6" ry="4.4" fill="#8a4f16" {...outline} strokeWidth={2.6} />
      ) : mood === "angry" ? (
        <path d="M34 50 h15 l-7.5 -5.4 Z" fill="#f6b73c" {...outline} strokeWidth={2.6} />
      ) : mood === "flat" ? (
        <path d="M35 46 h13 l-6.5 5.4 Z" fill="#f6b73c" {...outline} strokeWidth={2.6} />
      ) : (
        <path d="M34 44.6 h15 l-7.5 7 Z" fill="#f6b73c" {...outline} strokeWidth={2.6} />
      )}
      {mood === "worried" && (
        <path d="M64 38 q5 7.4 0 11 q-5 -3.6 0 -11" fill="#79b5d9" {...outline} strokeWidth={2.4} />
      )}
    </svg>
  );
});

const CustomerFigure = memo(function CustomerFigure({ skin, hair, shirt, style, mood, width = 76 }: { skin: string; hair: string; shirt: string; style: number; mood: Mood; width?: number }) {
  return <BirdFigure belly={skin} crest={hair} body={shirt} style={style} mood={mood} width={width} />;
});

/* ============================== stage layers ============================== */

/**
 * Far + mid layers: the street drifting past the arched window (far), and the
 * shop wall with its small props — menu board, clock, jar shelf,
 * plant (mid). Pure decoration, behind the customers.
 */
const StageBackdrop = memo(function StageBackdrop() {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      <div className="absolute inset-0 bg-[#fffaf0]" />
      {/* あおまる商店街は薄く：遠くの看板だけ */}
      <div className="absolute inset-x-0 top-2 flex items-start justify-center gap-2 opacity-35">
        {["からあげ", "あおまる商店街", "おにぎり"].map((t, i) => (
          <span key={t} className={`rounded-[6px] px-2 py-0.5 text-[10px] font-black ${i === 1 ? "bg-[#bfe0f2] text-[#2f7fb8]" : "bg-[#f3e8d2] text-[#7a6753]"}`}>{t}</span>
        ))}
      </div>
      <div className="absolute inset-x-0 bottom-0 h-[18%] bg-[#f7ecd2]" />
    </div>
  );
});

/** Foreground FX: sparkle burst around a served customer. */
function SparkleBurst() {
  const sparks = [
    { dx: "-36px", dy: "-32px", c: "#f4b41a", d: "0ms", s: 17 },
    { dx: "32px", dy: "-38px", c: "#e4572e", d: "40ms", s: 14 },
    { dx: "-44px", dy: "0px", c: "#1c6b52", d: "80ms", s: 13 },
    { dx: "44px", dy: "-6px", c: "#f08a6b", d: "20ms", s: 15 },
    { dx: "-17px", dy: "-50px", c: "#79b5d9", d: "60ms", s: 12 },
    { dx: "15px", dy: "-54px", c: "#f4b41a", d: "100ms", s: 16 },
    { dx: "0px", dy: "-62px", c: "#e4572e", d: "130ms", s: 11 },
  ];
  return (
    <span className="pointer-events-none absolute left-1/2 top-14 z-20" aria-hidden="true">
      {sparks.map((sp, i) => (
        <svg key={i} width={sp.s} height={sp.s} viewBox="0 0 16 16" className="om-spark absolute"
          style={{ left: -sp.s / 2, top: -sp.s / 2, ["--dx" as string]: sp.dx, ["--dy" as string]: sp.dy, animationDelay: sp.d }}>
          <path d="M8 0 L9.8 6.2 L16 8 L9.8 9.8 L8 16 L6.2 9.8 L0 8 L6.2 6.2 Z" fill={sp.c} stroke={INK} strokeWidth="0.8" strokeLinejoin="round" />
        </svg>
      ))}
    </span>
  );
}

/* ============================== game state ============================== */

interface Customer {
  id: number;
  order: ItemId[];
  patience: number;
  maxPatience: number;
  skin: string;
  hair: string;
  shirt: string;
  style: number;
  kind: "normal" | "regular" | "big";
  state: "waiting" | "happy" | "angry" | "refused";
  stateT: number;
}
interface Slot { customer: Customer | null; spawnIn: number }
interface Floater { id: number; slot: number; text: string; fever: boolean }

interface Game {
  phase: Phase;
  timeLeft: number;
  sales: number;
  served: number;
  missed: number;
  refuseLeft: number;
  refused: number;
  regularServed: number;
  combo: number;
  maxCombo: number;
  tray: ItemId[];
  selected: number;
  slots: Slot[];
  message: string;
  messageKind: "info" | "good" | "bad";
  floaters: Floater[];
  shake: boolean;
  clerkPulse: number;
  announced: Set<number>;
  submitted: boolean;
  lastCount: number;
  lastServeAt: number;
}

// Part colours stay inside the six-colour palette (tints and shades of it).
const SKINS = ["#fff3d6", "#ffe3c2", "#fff6e5", "#fbe0d5"]; // belly tints
const HAIRS = ["#33241a", "#8a5a33", "#b23c14", "#14503d", "#4a90c2"]; // feather colours
const SHIRTS = ["#e4572e", "#4a90c2", "#1c6b52", "#b23c14", "#8a5a33", "#79b5d9"]; // scarf / cap colours

let uid = 1;
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)] ?? arr[0] as T;

/* 時間の波：導入→山場→ひとやすみ→大口の山→ラスト10秒は1品速攻 */
function orderSize(elapsed: number): number {
  const r = Math.random();
  if (elapsed < 18) return r < 0.5 ? 1 : 2;
  if (elapsed < 40) return r < 0.15 ? 1 : r < 0.8 ? 2 : 3;
  if (elapsed < 55) return r < 0.6 ? 1 : 2;
  if (elapsed < 80) return r < 0.45 ? 2 : 3;
  return 1;
}

function makeCustomer(elapsed: number): Customer {
  /* 驚き・リスクの波：中盤から常連さん（チップ）と大口さん（4品・売上2倍・我慢短い） */
  const roll = Math.random();
  const kind: Customer["kind"] =
    elapsed >= 50 && elapsed < 80 && roll < 0.22 ? "big" :
    elapsed >= 25 && roll < 0.4 ? "regular" : "normal";
  const size = kind === "big" ? 4 : orderSize(elapsed);
  const pool = [...ITEMS.map((i) => i.id)];
  const order: ItemId[] = [];
  for (let n = 0; n < size; n++) {
    const idx = Math.floor(Math.random() * pool.length);
    const [item] = pool.splice(idx, 1);
    if (item) order.push(item);
  }
  const maxPatience = kind === "big" ? 15 : kind === "regular" ? 30 : elapsed >= 80 ? 11 : Math.max(15, 25 - elapsed * 0.09) + size * 2;
  return {
    id: uid++,
    order,
    patience: maxPatience,
    maxPatience,
    skin: pick(SKINS),
    hair: pick(HAIRS),
    shirt: kind === "regular" ? "#f4b41a" : kind === "big" ? "#e4572e" : pick(SHIRTS),
    style: Math.floor(Math.random() * 4),
    kind,
    state: "waiting",
    stateT: 0,
  };
}

function freshGame(phase: Phase): Game {
  return {
    phase,
    timeLeft: GAME_SECONDS,
    sales: 0,
    served: 0,
    missed: 0,
    refuseLeft: 3,
    refused: 0,
    regularServed: 0,
    combo: 0,
    maxCombo: 0,
    tray: [],
    selected: 0,
    slots: [
      { customer: makeCustomer(0), spawnIn: 0 },
      { customer: makeCustomer(0), spawnIn: 0 },
      { customer: null, spawnIn: 0 },
    ],
    message: "無理な注文は、断っていい。",
    messageKind: "info",
    floaters: [],
    shake: false,
    clerkPulse: 0,
    announced: new Set(),
    submitted: false,
    lastCount: GAME_SECONDS,
    lastServeAt: 0,
  };
}

const sameOrder = (a: ItemId[], b: ItemId[]) =>
  a.length === b.length && [...a].sort().join(",") === [...b].sort().join(",");

/* ============================== app ============================== */

export function App() {
  const queryClient = useQueryClient();
  const [soundOn, setSoundOn] = useState<boolean>(() => {
    try { return localStorage.getItem("omiseyasan-sound") !== "off"; } catch { return true; }
  });
  const play = useSound(soundOn);
  const gameRef = useRef<Game>(freshGame("title"));
  const [, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const [isNewRecord, setIsNewRecord] = useState(false);
  const [displaySales, setDisplaySales] = useState(0);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const runRef = useRef(0);
  const submitRunRef = useRef(0);
  const lastItemTapRef = useRef<{ id: ItemId; at: number } | null>(null);
  const setPausedBoth = useCallback((value: boolean) => {
    pausedRef.current = value;
    setPaused(value);
  }, []);

  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const submit = useMutation({
    mutationFn: (args: { sales: number; served: number; maxCombo: number; rank: Rank }) => api.submitScore(args),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: ["best"] });
      // A save that lands after the player already started the next game
      // must not stamp 新記録 onto that game's result.
      if (submitRunRef.current !== runRef.current) return;
      setIsNewRecord(data.isNewRecord);
      if (data.isNewRecord) play("record");
    },
    onError: () => {},
  });
  const submitRef = useRef(submit.mutate);
  submitRef.current = submit.mutate;
  const submitResetRef = useRef(submit.reset);
  submitResetRef.current = submit.reset;

  const g = gameRef.current;
  const elapsed = GAME_SECONDS - g.timeLeft;
  const fever = g.combo >= 5;

  const setMessage = useCallback((text: string, kind: Game["messageKind"]) => {
    gameRef.current.message = text;
    gameRef.current.messageKind = kind;
  }, []);

  const startGame = useCallback(() => {
    submitResetRef.current();
    runRef.current += 1;
    setPausedBoth(false);
    gameRef.current = freshGame("playing");
    setIsNewRecord(false);
    setDisplaySales(0);
    play("start");
    bump();
  }, [bump, play, setPausedBoth]);

  const toTitle = useCallback(() => {
    setPausedBoth(false);
    gameRef.current = freshGame("title");
    bump();
  }, [bump, setPausedBoth]);

  /* Tab hidden / app backgrounded: freeze the clock instead of letting the
     throttled interval keep eating patience and remaining time. */
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden && gameRef.current.phase === "playing") setPausedBoth(true);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [setPausedBoth]);

  /* main loop */
  useEffect(() => {
    if (g.phase !== "playing") return;
    let last = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dt = Math.min(0.3, (now - last) / 1000);
      last = now;
      const game = gameRef.current;
      if (game.phase !== "playing") return;
      // Paused or backgrounded: the clock (and every patience gauge) holds.
      if (pausedRef.current || document.hidden) return;
      game.timeLeft = Math.max(0, game.timeLeft - dt);
      const el = GAME_SECONDS - game.timeLeft;
      const activeSlots = el < 18 ? 2 : el < 40 ? 3 : el < 55 ? 2 : 3;

      for (const mark of [18, 40, 55, 80]) {
        if (el >= mark && !game.announced.has(mark)) {
          game.announced.add(mark);
          if (mark === 18) setMessage("お客さんが増えてきた！", "info");
          else if (mark === 40) setMessage("ひとやすみ。立て直そう", "info");
          else if (mark === 55) setMessage("大口さんが来るかも。受ける？断る？", "info");
          else setMessage("ラスト10秒！1品を速攻で！", "info");
        }
      }

      game.slots.forEach((slot, idx) => {
        const c = slot.customer;
        if (!c) {
          if (idx < activeSlots) {
            slot.spawnIn -= dt;
            if (slot.spawnIn <= 0) slot.customer = makeCustomer(el);
          }
          return;
        }
        if (c.state !== "waiting") {
          c.stateT -= dt;
          if (c.stateT <= 0) {
            slot.customer = null;
            slot.spawnIn = Math.max(0.45, 1.7 - el * 0.014) * (0.7 + Math.random() * 0.6);
            if (game.selected === idx) {
              const next = game.slots.findIndex((s) => s.customer?.state === "waiting");
              if (next >= 0) game.selected = next;
            }
          }
          return;
        }
        c.patience -= dt;
        if (c.patience <= 0) {
          c.state = "angry";
          c.stateT = 0.85;
          game.missed += 1;
          game.combo = 0;
          if (game.selected === idx) {
            const next = game.slots.findIndex((s, i) => i !== idx && s.customer?.state === "waiting");
            if (next >= 0) game.selected = next;
          }
          setMessage(pick(["帰っちゃった…あと少しだったのに","ぷんぷん帰宅！","待ちくたびれて帰った…"] as const), "bad");
          play("leave");
        }
      });

      const ceil = Math.ceil(game.timeLeft);
      if (ceil <= 5 && ceil >= 1 && ceil !== game.lastCount) {
        game.lastCount = ceil;
        play("count");
      }

      if (game.timeLeft <= 0) {
        game.phase = "result";
        play("finish");
        if (!game.submitted) {
          game.submitted = true;
          submitRunRef.current = runRef.current;
          submitRef.current({
            sales: game.sales,
            served: game.served,
            maxCombo: game.maxCombo,
            rank: rankFor(game.sales),
          });
        }
      }
      bump();
    }, 100);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g.phase, bump, play, setMessage]);

  /* result count-up */
  useEffect(() => {
    if (g.phase !== "result") return;
    const target = gameRef.current.sales;
    const started = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - started) / 900);
      setDisplaySales(Math.max(0, Math.round(target * (1 - Math.pow(1 - t, 3)))));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g.phase]);

  const toggleSound = () => {
    setSoundOn((on) => {
      try { localStorage.setItem("omiseyasan-sound", on ? "off" : "on"); } catch { /* ignore */ }
      return !on;
    });
  };

  /* ---- actions ---- */
  const selectedCustomer = g.slots[g.selected]?.customer;
  const trayMatches = !!selectedCustomer && selectedCustomer.state === "waiting" && sameOrder(g.tray, selectedCustomer.order);

  const tapCustomer = (idx: number) => {
    const game = gameRef.current;
    if (game.phase !== "playing" || pausedRef.current) return;
    const c = game.slots[idx]?.customer;
    if (!c || c.state !== "waiting") return;
    game.selected = idx;
    play("select");
    bump();
  };

  const tapItem = (id: ItemId) => {
    const game = gameRef.current;
    if (game.phase !== "playing" || pausedRef.current) return;
    if (game.tray.includes(id)) {
      // The second half of a fast double-tap on the same shelf item is not
      // a mistake worth an error buzz; swallow it quietly.
      const lastTap = lastItemTapRef.current;
      if (lastTap && lastTap.id === id && performance.now() - lastTap.at < 350) return;
      // Orders never contain the same item twice, so a duplicate on the tray
      // can never be served — refuse it instead of trapping the player.
      setMessage(`${ITEM_MAP.get(id)?.name}はもう乗ってるよ`, "bad");
      play("wrong");
      bump();
      return;
    }
    if (game.tray.length >= TRAY_MAX) {
      setMessage("トレイがいっぱい！ゴミ箱で空にできるよ", "bad");
      play("wrong");
      bump();
      return;
    }
    game.tray = [...game.tray, id];
    lastItemTapRef.current = { id, at: performance.now() };
    play("tap");
    bump();
  };

  const tapTrayItem = (idx: number) => {
    const game = gameRef.current;
    if (game.phase !== "playing" || pausedRef.current) return;
    game.tray = game.tray.filter((_, i) => i !== idx);
    play("trash");
    bump();
  };

  const trashTray = () => {
    const game = gameRef.current;
    if (game.phase !== "playing" || pausedRef.current || game.tray.length === 0) return;
    game.tray = [];
    setMessage("トレイを空にしたよ", "info");
    play("trash");
    bump();
  };

  const serve = () => {
    // Read the live game object, not the render-time snapshot, so a tap that
    // lands between ticks always acts on the current tray / customer.
    const game = gameRef.current;
    if (game.phase !== "playing" || pausedRef.current) return;
    // Swallow the second half of a double-tap right after a successful
    // serve, so it cannot overwrite the success message with an error.
    // A tray already loaded for the next customer is a real serve, though.
    if (game.tray.length === 0 && performance.now() - game.lastServeAt < 350) return;
    const c = game.slots[game.selected]?.customer;
    if (!c || c.state !== "waiting") {
      setMessage("お客さんを選んでね", "info");
      bump();
      return;
    }
    if (game.tray.length === 0) {
      setMessage("棚から品物をトレイに乗せてね", "info");
      bump();
      requestAnimationFrame(() => play("wrong"));
      return;
    }
    if (!sameOrder(game.tray, c.order)) {
      const other = game.slots.findIndex((s, i) => i !== game.selected && s.customer?.state === "waiting" && sameOrder(game.tray, s.customer.order));
      game.combo = 0;
      game.shake = true;
      setMessage(other >= 0 ? "それは隣のお客さんの注文だよ！" : "注文とちがうよ。ゴミ箱でやり直せるよ", "bad");
      bump();
      requestAnimationFrame(() => play("wrong"));
      return;
    }
    const base = c.order.reduce((sum, id) => sum + (ITEM_MAP.get(id)?.price ?? 0), 0);
    const ratio = Math.max(0, c.patience / c.maxPatience);
    const speedBonus = Math.round((base * 0.5 * ratio) / 10) * 10;
    const comboBonus = Math.min(game.combo, 10) * 20;
    const wasFever = game.combo >= 5;
    const gain = (base + speedBonus + comboBonus + (c.kind === "regular" ? 200 : 0)) * (c.kind === "big" ? 2 : 1) * (wasFever ? 2 : 1);
    // Commit the sale first and repaint before any sound work: creating or
    // resuming an AudioContext can stall on some webviews, and that must
    // never delay (or swallow) the sales / served-count update.
    game.lastServeAt = performance.now();
    game.sales += gain;
    game.served += 1;
    if (c.kind === "regular") game.regularServed += 1;
    game.combo += 1;
    game.maxCombo = Math.max(game.maxCombo, game.combo);
    c.state = "happy";
    c.stateT = 0.75;
    game.tray = [];
    game.shake = false;
    game.clerkPulse += 1;
    const floater: Floater = { id: uid++, slot: game.selected, text: `+¥${gain.toLocaleString()}`, fever: wasFever };
    game.floaters = [...game.floaters, floater];
    const startedFever = game.combo === 5;
    if (startedFever) {
      setMessage("フィーバー！売上2倍だよ！", "good");
    } else if (wasFever) {
      setMessage("フィーバー継続中！", "good");
    } else if (c.kind === "big") {
      setMessage("大口さん、さばいた！売上2倍！", "good");
    } else if (c.kind === "regular") {
      setMessage("常連さん、チップありがとう！", "good");
    } else {
      setMessage(pick(["ありがとう！", "お待たせしました！", "はい、どうぞ！", "また来てね！"] as const), "good");
    }
    const next = game.slots.findIndex((s, i) => i !== game.selected && s.customer?.state === "waiting");
    if (next >= 0) game.selected = next;
    bump();
    window.setTimeout(() => {
      gameRef.current.floaters = gameRef.current.floaters.filter((f) => f.id !== floater.id);
      bump();
    }, 1100);
    requestAnimationFrame(() => play(startedFever ? "fever" : "serve"));
  };

  /* 断る勇気：お断り札は3枚だけ。コンボを守って次の客をすぐ呼べる */
  const refuse = () => {
    const game = gameRef.current;
    if (game.phase !== "playing" || pausedRef.current) return;
    const c = game.slots[game.selected]?.customer;
    if (!c || c.state !== "waiting") { setMessage("お客さんを選んでね", "info"); bump(); return; }
    if (game.refuseLeft <= 0) { setMessage("お断り札はもうない…！", "bad"); play("wrong"); bump(); return; }
    game.refuseLeft -= 1;
    game.refused += 1;
    c.state = "refused";
    c.stateT = 0.75;
    game.tray = [];
    game.shake = false;
    const floater: Floater = { id: uid++, slot: game.selected, text: "お断り！", fever: false };
    game.floaters = [...game.floaters, floater];
    setMessage(pick(["ごめんね、今日は無理…！", "勇気を出して断った！", "断るのも仕事のうち！"] as const), "info");
    const next = game.slots.findIndex((s, i) => i !== game.selected && s.customer?.state === "waiting");
    if (next >= 0) game.selected = next;
    bump();
    window.setTimeout(() => {
      gameRef.current.floaters = gameRef.current.floaters.filter((f) => f.id !== floater.id);
      bump();
    }, 1100);
    requestAnimationFrame(() => play("leave"));
  };

  /* keyboard: 1-6 shelf, arrows pick a customer, Enter serves, Backspace trashes */
  const actionsRef = useRef({ tapItem, tapCustomer, trashTray, serve, refuse, startGame });
  actionsRef.current = { tapItem, tapCustomer, trashTray, serve, refuse, startGame };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const game = gameRef.current;
      const target = e.target as HTMLElement | null;
      const onControl = !!target?.closest("button, input, select, textarea, a");
      const act = actionsRef.current;
      if (game.phase !== "playing") {
        if (e.key === "Enter" && !onControl) act.startGame();
        return;
      }
      if (e.key === "Escape" || e.key === "p" || e.key === "P") {
        setPausedBoth(!pausedRef.current);
        return;
      }
      if (pausedRef.current) return;
      if (e.key >= "1" && e.key <= "6") {
        const item = ITEMS[Number(e.key) - 1];
        if (item) act.tapItem(item.id);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const waiting = game.slots.map((s, i) => (s.customer?.state === "waiting" ? i : -1)).filter((i) => i >= 0);
        if (waiting.length === 0) return;
        const cur = waiting.indexOf(game.selected);
        const step = e.key === "ArrowRight" ? 1 : -1;
        const next = waiting[(cur + step + waiting.length) % waiting.length] ?? waiting[0];
        if (next !== undefined) act.tapCustomer(next);
      } else if (e.key === "Enter" && !onControl) {
        act.serve();
      } else if (e.key === "r" || e.key === "R" || e.key === "x" || e.key === "X") {
        act.refuse();
      } else if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        act.trashTray();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setPausedBoth]);

  const neededCount = (id: ItemId) => {
    if (!selectedCustomer || selectedCustomer.state !== "waiting") return 0;
    const want = selectedCustomer.order.filter((o) => o === id).length;
    const have = g.tray.filter((o) => o === id).length;
    return Math.max(0, want - have);
  };

  const best = bestQuery.data?.best ?? null;
  const rank = rankFor(g.sales);

  return (
    <OneScreen maxWidth="27rem" className="bg-[var(--bg)]">
      <OneScreen.Fill className="flex items-center justify-center px-2 py-2">
        <div
          className={`relative flex h-full max-h-[46rem] w-full max-w-[26.5rem] select-none flex-col overflow-hidden rounded-[14px] bg-[#fff6e5] text-[#33241a] shadow-[0_14px_40px_rgba(51,36,26,0.4)] ring-2 ring-[#d8c49a] ${fever && g.phase === "playing" ? "om-fever" : ""}`}
          onContextMenu={(e) => e.preventDefault()}
        >
          {/* noren — the shop's face, foreground at the very top */}
          <div className="pointer-events-none relative flex h-11 shrink-0 items-stretch justify-center gap-[3px] bg-[#2f7fb8] px-8 [@media(max-height:760px)]:h-8" aria-hidden="true">
            <div className="absolute inset-x-0 top-0 h-[5px] bg-[#2f7fb8]" />
            {["お", "み", "せ", "や", "さ", "ん"].map((ch, i) => (
              <div
                key={i}
                className="om-noren-sway flex w-11 origin-top items-center justify-center rounded-b-[14px] bg-[#3f9fd8] text-[16px] font-black text-[#fff6e5] shadow-[inset_0_-4px_0_rgba(0,0,0,0.22)] [@media(max-height:760px)]:text-[13px]"
                style={{ animationDelay: `${i * 0.32}s` }}
              >
                {ch}
              </div>
            ))}
          </div>

          {g.phase === "title" && (
            <TitleScreen best={best} bestError={bestQuery.isError} onRetryBest={() => void bestQuery.refetch()} soundOn={soundOn} onToggleSound={toggleSound} onStart={startGame} />
          )}

          {g.phase === "playing" && (
            <>
              {/* HUD */}
              <div className="flex shrink-0 items-center gap-2 px-3 pt-2.5 [@media(max-height:760px)]:pt-1.5">
                <div className={`flex min-w-[5.2rem] items-center justify-center gap-1 rounded-[14px] px-2.5 py-1.5 text-[15px] font-black shadow-[0_3px_0_rgba(51,36,26,0.3)] ${g.timeLeft <= 10 ? "om-blink bg-[#e4572e] text-white" : "bg-[#33241a] text-[#fff6e5]"}`}>
                  <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="12" cy="13" r="8" fill="none" stroke="currentColor" strokeWidth="2.6" />
                    <path d="M12 9 v4 l3 2 M9.5 2.5 h5" stroke="currentColor" strokeWidth="2.6" fill="none" strokeLinecap="round" />
                  </svg>
                  あと{Math.ceil(g.timeLeft)}秒
                </div>
                <div className="h-3.5 flex-1 overflow-hidden rounded-full bg-[#eadfc6] ring-2 ring-[#e3cfab]" role="progressbar" aria-label="残り時間" aria-valuenow={Math.ceil(g.timeLeft)} aria-valuemin={0} aria-valuemax={GAME_SECONDS}>
                  <div
                    className={`h-full w-full origin-left rounded-full transition-transform duration-150 ${g.timeLeft <= 10 ? "bg-[#e4572e]" : "bg-[#f4b41a]"}`}
                    style={{ transform: `scaleX(${g.timeLeft / GAME_SECONDS})` }}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setPausedBoth(true)}
                  aria-label="一時停止"
                  className="flex h-9 shrink-0 items-center gap-1 rounded-[14px] bg-[#f3e8d2] px-2.5 text-[13px] font-black text-[#7a6753] shadow-[0_2px_0_rgba(51,36,26,0.18)] ring-2 ring-[#e3cfab]"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="6" y="5" width="4" height="14" rx="1.4" fill="currentColor" />
                    <rect x="14" y="5" width="4" height="14" rx="1.4" fill="currentColor" />
                  </svg>
                  止める
                </button>
                <SoundButton on={soundOn} onToggle={toggleSound} />
              </div>
              <div className="flex shrink-0 items-end justify-between px-3 pt-1.5">
                <div className="flex items-baseline gap-1.5 text-[14px] font-black text-[#7a6753]">
                  売上
                  <span key={g.sales} className="om-sales-pop inline-block text-[26px] leading-7 text-[#b96f24] [@media(max-height:760px)]:text-[21px] [@media(max-height:760px)]:leading-6">¥{g.sales.toLocaleString()}</span>
                </div>
                <div aria-live="polite" className={`whitespace-nowrap rounded-[14px] px-2.5 py-1 text-[13px] font-black shadow-[0_2px_0_rgba(51,36,26,0.2)] ${fever ? "bg-[#e4572e] text-white" : g.combo >= 2 ? "bg-[#f4b41a] text-[#5c4300]" : "bg-[#eadfc6] text-[#7a6753]"}`}>
                  {fever ? `フィーバー×2・${g.combo}連続・${g.served}人` : g.combo >= 2 ? `${g.combo}コンボ・${g.served}人` : `${g.served}人 対応済み`}
                </div>
              </div>

              {/* message */}
              <div className="flex h-9 shrink-0 items-center justify-center px-3 [@media(max-height:760px)]:h-7" aria-live="polite">
                <span
                  key={g.message}
                  className={`om-pop rounded-[14px] px-3.5 py-1 text-[13.5px] font-black ${
                    g.messageKind === "good" ? "bg-[#dcefe2] text-[#14503d]" :
                    g.messageKind === "bad" ? "bg-[#fbe0d5] text-[#b23c14]" :
                    "bg-[#f3e8d2] text-[#7a6753]"
                  }`}
                >
                  {g.message}
                </span>
              </div>

              {/* stage: far window / mid wall props / near birds / foreground lanterns */}
              <div className="relative mx-2 min-h-[10.5rem] flex-1 overflow-hidden rounded-t-[14px] ring-2 ring-[#e3cfab] [@media(max-height:760px)]:min-h-[8.75rem] [@media(max-height:620px)]:min-h-[7.25rem]">
                <StageBackdrop />
                {fever && (
                  <div className="pointer-events-none absolute left-1/2 top-1/2 z-[5] h-[26rem] w-[26rem] -translate-x-1/2 -translate-y-1/2 opacity-25" aria-hidden="true">
                    <div className="om-fever-rays h-full w-full rounded-full" style={{ backgroundImage: "repeating-conic-gradient(from 0deg, #f4b41a 0deg 10deg, transparent 10deg 24deg)" }} />
                  </div>
                )}
                {/* clerk bird, near layer at the counter's left end */}
                <div className="om-clerk-figure om-clerk-idle pointer-events-none absolute -left-3.5 bottom-0 z-30" aria-hidden="true">
                  <div key={g.clerkPulse} className={g.clerkPulse > 0 ? "om-clerk-serve" : ""}>
                    <BirdFigure belly="#fff3d6" crest="#14503d" body="#1c6b52" style={0} mood={fever ? "happy" : "smile"} clerk serving={g.clerkPulse > 0} width={54} />
                  </div>
                </div>
                <div className="relative z-10 grid h-full grid-cols-3 items-end gap-1 px-1">
                  {g.slots.map((slot, idx) => {
                    const c = slot.customer;
                    const isSelected = g.selected === idx && c?.state === "waiting";
                    const ratio = c ? Math.max(0, c.patience / c.maxPatience) : 0;
                    const mood: Mood = !c ? "smile" :
                      c.state === "happy" ? "happy" :
                      c.state === "refused" ? "worried" :
                      c.state === "angry" ? "angry" :
                      ratio > 0.55 ? "smile" : ratio > 0.3 ? "flat" : "worried";
                    return (
                      <div key={idx} className="relative flex h-full flex-col items-center justify-end">
                        {g.floaters.filter((f) => f.slot === idx).map((f) => (
                          <div key={f.id} className="pointer-events-none absolute inset-x-0 top-0 z-20">
                            <SparkleBurst />
                            <div className={`om-float-up absolute left-1/2 top-5 -translate-x-1/2 whitespace-nowrap rounded-[14px] bg-white/90 px-2.5 py-0.5 text-[20px] font-black shadow-[0_3px_0_rgba(51,36,26,0.2)] ring-2 ${f.fever ? "text-[#e4572e] ring-[#e4572e]" : "text-[#14503d] ring-[#1c6b52]"}`}>
                              {f.text}
                            </div>
                          </div>
                        ))}
                        {c ? (
                          <button
                            type="button"
                            onClick={() => tapCustomer(idx)}
                            aria-label={`お客さん${idx + 1}${c.kind === "big" ? "（大口・売上2倍）" : c.kind === "regular" ? "（常連）" : ""}：${c.order.map((id) => ITEM_MAP.get(id)?.name).join("と")}の注文${isSelected ? "（対応中）" : ""}`}
                            aria-pressed={isSelected}
                            disabled={c.state !== "waiting"}
                            className={`flex w-full flex-col items-center rounded-[14px] px-0.5 pb-0.5 pt-1 transition-colors ${isSelected ? "bg-[#fff0c9]/90 shadow-[inset_0_0_0_3px_#f4b41a]" : ""}`}
                          >
                            <span className="mb-0.5 flex h-5 items-center gap-1" aria-hidden="true">
                              {c.kind === "big" && c.state === "waiting" && <span className="rounded-[6px] bg-[#e4572e] px-1.5 text-[11px] font-black leading-4 text-white">大口×2</span>}
                              {c.kind === "regular" && c.state === "waiting" && <span className="rounded-[6px] bg-[#f4b41a] px-1.5 text-[11px] font-black leading-4 text-[#5c4300]">常連</span>}
                              {c.state === "refused" && <span className="rounded-[6px] bg-[#33241a] px-1.5 text-[11px] font-black leading-4 text-white">ごめんね</span>}
                              {isSelected && <span className="om-marker-bob text-[13px] font-black leading-none text-[#b96f24]">▼</span>}
                            </span>
                            <div className={`om-order-bubble relative mb-1 flex min-h-[2.7rem] items-center justify-center gap-0.5 rounded-[14px] bg-white px-1 py-1 shadow-[0_3px_0_rgba(51,36,26,0.18)] ring-2 ring-[#e3cfab] ${c.state !== "waiting" ? "opacity-60" : ""}`}>
                              {c.order.map((id, i) => (
                                <span key={i} className="om-pop" style={{ animationDelay: `${i * 70}ms` }}>
                                  <ItemShape id={id} size={28} />
                                </span>
                              ))}
                              <span className="absolute -bottom-[7px] left-1/2 h-3.5 w-3.5 -translate-x-1/2 rotate-45 rounded-[3px] bg-white shadow-[2px_2px_0_rgba(51,36,26,0.12)]" aria-hidden="true" />
                            </div>
                            <div className="mb-1 h-3 w-[88%] overflow-hidden rounded-full bg-[#eadfc6] ring-2 ring-[#e3cfab]" role="progressbar" aria-label={`お客さん${idx + 1}の我慢ゲージ`} aria-valuenow={Math.round(ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
                              <div
                                className={`h-full w-full origin-left rounded-full transition-transform duration-150 ${ratio > 0.55 ? "bg-[#2e8b6a]" : ratio > 0.3 ? "bg-[#f4b41a]" : "bg-[#e4572e]"}`}
                                style={{ transform: `scaleX(${c.state === "waiting" ? ratio : c.state === "happy" ? 1 : 0})` }}
                              />
                            </div>
                            <div className={c.state === "happy" ? "om-exit-happy" : c.state === "waiting" ? "om-walk-in" : "om-exit-angry"}>
                              <div className={`om-customer-figure ${c.state === "waiting" ? (ratio <= 0.3 ? "om-impatience" : "om-idle-bob") : ""}`} style={{ animationDelay: `${idx * 0.7}s` }}>
                                <CustomerFigure skin={c.skin} hair={c.hair} shirt={c.shirt} style={c.style} mood={mood} width={82} />
                              </div>
                            </div>
                            <span className={`-mt-0.5 rounded-[14px] px-2.5 text-[12px] font-black leading-5 ${isSelected ? "bg-[#f4b41a] text-[#5c4300] shadow-[0_2px_0_rgba(51,36,26,0.25)]" : "text-transparent"}`}>
                              対応中
                            </span>
                          </button>
                        ) : (
                          <div className="flex h-full w-full flex-col items-center justify-end pb-4">
                            <span className="rounded-[14px] bg-[#8a5a33] px-2.5 py-1 text-[12px] font-black text-[#fff6e5] shadow-[0_3px_0_rgba(51,36,26,0.3)]">
                              {elapsed < 18 && idx === 2 ? "もうすぐ来るよ" : "…"}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* counter front (near layer) */}
              <div className="relative mx-2 h-5 shrink-0 overflow-hidden rounded-b-[14px] bg-[#8a5a33] shadow-[inset_0_4px_0_#c99a63,inset_0_-4px_0_#6f4525] [@media(max-height:760px)]:h-4" aria-hidden="true">
                <div className="absolute inset-0 opacity-50" style={{ backgroundImage: "repeating-linear-gradient(90deg, transparent 0 44px, #6f4525 44px 47px)" }} />
                <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-[14px] bg-[#6f4525] px-3 py-[1px] text-[10px] font-black tracking-[0.3em] text-[#f7e7c8]">
                  いらっしゃいませ
                </div>
              </div>

              {/* tray */}
              <div className="shrink-0 px-3 pt-2 [@media(max-height:760px)]:pt-1">
                <div className="flex h-6 items-center justify-between gap-2 [@media(max-height:760px)]:h-5">
                  <span className="min-w-0 truncate text-[13px] font-black text-[#7a6753]">
                    {selectedCustomer && selectedCustomer.state === "waiting"
                      ? `注文：${selectedCustomer.order.map((id) => ITEM_MAP.get(id)?.name).join("＋")}`
                      : "トレイ"}
                  </span>
                  {trayMatches && <span className="om-pop rounded-[14px] bg-[#1c6b52] px-2.5 py-0.5 text-[12px] font-black text-white shadow-[0_2px_0_rgba(51,36,26,0.3)]">注文どおり！</span>}
                </div>
                <div
                  className={`mt-0.5 flex items-stretch gap-2 ${g.shake ? "om-shake" : ""}`}
                  onAnimationEnd={() => {
                    if (gameRef.current.shake) {
                      gameRef.current.shake = false;
                      bump();
                    }
                  }}
                >
                  <div key={g.clerkPulse} className={`flex flex-1 gap-1.5 rounded-[14px] bg-[#eadfc6] p-1.5 shadow-[0_4px_0_#cbb98f] ring-2 ring-[#d8c49a] ${g.clerkPulse > 0 ? "om-tray-nudge" : ""}`}>
                    {Array.from({ length: TRAY_MAX }).map((_, i) => {
                      const id = g.tray[i];
                      return id ? (
                        <button
                          key={`${i}-${id}`}
                          type="button"
                          onClick={() => tapTrayItem(i)}
                          aria-label={`トレイの${ITEM_MAP.get(id)?.name}を戻す`}
                          className="om-tray-item om-pop flex h-[3.4rem] flex-1 flex-col items-center justify-center rounded-[14px] bg-white shadow-[0_3px_0_rgba(51,36,26,0.18)] ring-2 ring-[#e3cfab] [@media(max-height:760px)]:h-11"
                        >
                          <ItemShape id={id} size={30} />
                          <span className="text-[12px] font-black leading-4">{ITEM_MAP.get(id)?.name}</span>
                        </button>
                      ) : (
                        <div key={i} className="flex h-[3.4rem] flex-1 items-center justify-center rounded-[14px] border-[3px] border-dashed border-[#cbb98f] bg-[#f3e8d2]/60 [@media(max-height:760px)]:h-11" aria-hidden="true">
                          <span className="h-2 w-2 rounded-full bg-[#d8c49a]" />
                        </div>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={trashTray}
                    disabled={g.tray.length === 0}
                    aria-label="ゴミ箱：トレイを空にする"
                    className="flex w-14 shrink-0 flex-col items-center justify-center gap-0.5 rounded-[14px] bg-[#5b4a38] text-[#fff6e5] shadow-[0_4px_0_rgba(51,36,26,0.4)] disabled:opacity-35 disabled:shadow-none"
                  >
                    <svg width="25" height="25" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M4 7 h16 M9.5 7 V4 h5 v3 M6 7 l1 12.4 a2 2 0 0 0 2 1.6 h6 a2 2 0 0 0 2 -1.6 L18 7" stroke="currentColor" strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M10 11 v6 M14 11 v6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
                    </svg>
                    <span className="text-[12px] font-black leading-4">すてる</span>
                  </button>
                </div>
              </div>

              {/* shelf */}
              <div className="relative shrink-0 px-3 pt-2.5 [@media(max-height:760px)]:pt-1.5">
                <div className="pointer-events-none absolute inset-x-2 bottom-0.5 top-1 rounded-[14px] bg-[#a97a4b] shadow-[inset_0_0_0_3px_#8a5a33]" aria-hidden="true" />
                <div className="pointer-events-none absolute inset-x-2 top-[51%] h-2.5 bg-[#8a5a33] shadow-[0_3px_3px_rgba(51,36,26,0.45)]" aria-hidden="true" />
                <div className="pointer-events-none absolute inset-x-2 bottom-0.5 h-2.5 rounded-b-[14px] bg-[#8a5a33]" aria-hidden="true" />
                <div className="relative grid grid-cols-3 gap-2 px-1.5 pb-3 pt-1.5 [@media(max-height:760px)]:gap-1.5 [@media(max-height:760px)]:pb-2" role="group" aria-label="棚の品物">
                  {ITEMS.map((item) => {
                    const need = neededCount(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => tapItem(item.id)}
                        aria-label={`${item.name}をトレイに乗せる（${item.price}円）`}
                        className="om-shelf-item relative flex h-[4.35rem] flex-col items-center justify-center rounded-[14px] shadow-[0_3px_0_rgba(51,36,26,0.28)] ring-2 ring-[#33241a]/15 [@media(max-height:760px)]:h-[3.55rem] [@media(max-height:620px)]:h-[3.1rem]"
                        style={{ backgroundColor: item.bg }}
                      >
                        {need > 0 && (
                          <span className="om-pop absolute -right-1 -top-1 z-10 flex h-6 min-w-6 items-center justify-center rounded-full bg-[#e4572e] px-1 text-[13px] font-black text-white shadow-[0_2px_0_rgba(51,36,26,0.35)] ring-2 ring-white" aria-hidden="true">
                            {need}
                          </span>
                        )}
                        <ItemShape id={item.id} size={37} />
                        <span className="mt-0.5 flex items-baseline gap-1 text-[14px] font-black leading-5">
                          {item.name}
                          <span className="rounded-[6px] bg-white/80 px-1 text-[11.5px] font-black text-[#b96f24]">¥{item.price}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* serve */}
              <div className="flex shrink-0 gap-2 px-3 pb-3.5 pt-2.5 [@media(max-height:760px)]:pb-2.5 [@media(max-height:760px)]:pt-1.5">
                <button
                  type="button"
                  aria-label={`断る（お断り札あと${g.refuseLeft}枚）`}
                  onClick={refuse}
                  disabled={g.refuseLeft <= 0}
                  className="flex h-[3.7rem] w-[6.2rem] shrink-0 flex-col items-center justify-center rounded-[14px] bg-white text-[16px] font-black leading-5 text-[#33241a] shadow-[0_5px_0_rgba(51,36,26,0.3)] ring-[3px] ring-[#33241a] disabled:opacity-35 disabled:shadow-none [@media(max-height:760px)]:h-12 [@media(max-height:620px)]:h-11"
                >
                  断る
                  <span className="text-[11px] font-black text-[#7a6753]">札あと{g.refuseLeft}枚</span>
                </button>
                <button
                  type="button"
                  aria-label="提供する"
                  onClick={serve}
                  className={`flex h-[3.7rem] flex-1 items-center justify-center gap-2 rounded-[14px] text-[20px] font-black tracking-wide text-white transition-colors [@media(max-height:760px)]:h-12 [@media(max-height:760px)]:text-[18px] [@media(max-height:620px)]:h-11 ${
                    trayMatches
                      ? "om-serve-ready bg-[#1c6b52] shadow-[0_5px_0_#14503d]"
                      : "bg-[#e4572e] shadow-[0_5px_0_#b23c14]"
                  }`}
                >
                  <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M3 17 h18 M5 17 a7 7 0 0 1 14 0 M12 10 V8.4 M9.8 8.4 h4.4" stroke="currentColor" strokeWidth="2.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M2.4 20.4 h19.2" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
                  </svg>
                  提供する
                </button>
              </div>
            </>
          )}

          {g.phase === "result" && (
            <ResultScreen
              sales={g.sales}
              displaySales={displaySales}
              served={g.served}
              missed={g.missed}
              refused={g.refused}
              regularServed={g.regularServed}
              maxCombo={g.maxCombo}
              rank={rank}
              best={best}
              isNewRecord={isNewRecord}
              saveState={submit.isError ? "error" : submit.isPending ? "pending" : "done"}
              onRetrySave={() => { submitRunRef.current = runRef.current; submit.mutate({ sales: g.sales, served: g.served, maxCombo: g.maxCombo, rank }); }}
              soundOn={soundOn}
              onToggleSound={toggleSound}
              onRetry={startGame}
              onTitle={toTitle}
            />
          )}

          {paused && g.phase === "playing" && (
            <div className="absolute inset-0 z-50 flex items-center justify-center bg-[#33241a]/60 px-8" role="dialog" aria-label="一時停止中">
              <div className="om-rise w-full max-w-[17rem] rounded-[14px] bg-[#fff6e5] px-5 py-5 text-center shadow-[0_10px_30px_rgba(51,36,26,0.45)] ring-2 ring-[#d8c49a]">
                <p className="text-[22px] font-black text-[#14503d]">一時停止中</p>
                <p className="mt-1 text-[13.5px] font-bold text-[#7a6753]">時間は止まっているよ</p>
                <button
                  type="button"
                  onClick={() => setPausedBoth(false)}
                  className="mt-4 h-14 w-full rounded-[14px] bg-[#e4572e] text-[19px] font-black tracking-[0.06em] text-white shadow-[0_5px_0_#b23c14]"
                >
                  再開する
                </button>
                <button
                  type="button"
                  onClick={toTitle}
                  className="mt-2.5 h-11 w-full rounded-[14px] bg-white text-[15px] font-black text-[#14503d] shadow-[0_3px_0_rgba(51,36,26,0.18)] ring-[3px] ring-[#1c6b52]"
                >
                  タイトルへ戻る
                </button>
              </div>
            </div>
          )}
        </div>
      </OneScreen.Fill>
    </OneScreen>
  );
}

/* ============================== screens ============================== */

function SoundButton({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={on ? "音を消す" : "音を出す"}
      aria-pressed={on}
      className="flex h-9 shrink-0 items-center gap-1 rounded-[14px] bg-[#f3e8d2] px-2.5 text-[13px] font-black text-[#7a6753] shadow-[0_2px_0_rgba(51,36,26,0.18)] ring-2 ring-[#e3cfab]"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 10 v4 h3 l5 4 V6 l-5 4 Z" fill="currentColor" />
        {on ? (
          <path d="M15.5 9.5 a4 4 0 0 1 0 5 M18 7 a7.5 7.5 0 0 1 0 10" stroke="currentColor" strokeWidth="2.2" fill="none" strokeLinecap="round" />
        ) : (
          <path d="M16 10 l5 5 M21 10 l-5 5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        )}
      </svg>
      音{on ? "ON" : "OFF"}
    </button>
  );
}

interface Best { sales: number; served: number; maxCombo: number; rank: Rank; playedAt: string }

function TitleScreen({ best, bestError, onRetryBest, soundOn, onToggleSound, onStart }: {
  best: Best | null;
  bestError: boolean;
  onRetryBest: () => void;
  soundOn: boolean;
  onToggleSound: () => void;
  onStart: () => void;
}) {
  const steps: { icon: ItemId; text: ReactNode }[] = [
    { icon: "pan", text: <>吹き出しが注文。<b>お客さんを選ぶ</b></> },
    { icon: "juice", text: <>棚→トレイ→<b>提供する</b></> },
    { icon: "cake", text: <>無理な注文は<b>「断る」</b>。札3枚、コンボは守れる</> },
  ];
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4 pt-2.5">
      <div className="flex items-start justify-between">
        <span className="rounded-[14px] bg-[#33241a] px-2.5 py-1 text-[12px] font-black tracking-wide text-[#ffd94d] shadow-[0_2px_0_rgba(51,36,26,0.35)]">90秒・注文さばき</span>
        <SoundButton on={soundOn} onToggle={onToggleSound} />
      </div>

      <h1 className="om-rise mt-1 text-center text-[46px] font-black leading-[1.15] tracking-[0.04em] text-[#33241a] [text-shadow:0_3px_0_#bfe0f2] [@media(max-height:760px)]:text-[36px]">
        おみせやさん
      </h1>
      <p className="text-center text-[17px] font-black text-[#2f7fb8]">断る勇気が、売上を作る。</p>

      {/* hero stage: same four layers as in game, birds at full size */}
      <div className="relative mt-3 min-h-[12.5rem] flex-1 overflow-hidden rounded-[14px] ring-2 ring-[#e3cfab] [@media(max-height:760px)]:min-h-[8.5rem] [@media(max-height:620px)]:mt-2 [@media(max-height:620px)]:min-h-[6.25rem]" aria-hidden="true">
        <StageBackdrop />
        <div className="om-clerk-idle pointer-events-none absolute bottom-3 left-0.5 z-30">
          <BirdFigure belly="#fff3d6" crest="#14503d" body="#1c6b52" style={0} mood="happy" clerk width={66} />
        </div>
        <div className="relative z-10 flex h-full items-end justify-center gap-2 px-2 pb-3.5 pl-14">
          <div className="om-idle-bob flex flex-col items-center">
            <div className="relative mb-1 flex gap-0.5 rounded-[14px] bg-white px-2 py-1 shadow-[0_3px_0_rgba(51,36,26,0.18)] ring-2 ring-[#e3cfab]">
              <ItemShape id="pan" size={30} />
              <ItemShape id="juice" size={30} />
              <span className="absolute -bottom-[7px] left-1/2 h-3.5 w-3.5 -translate-x-1/2 rotate-45 rounded-[3px] bg-white" />
            </div>
            <CustomerFigure skin={SKINS[0] ?? "#fff3d6"} hair={HAIRS[2] ?? "#b23c14"} shirt={SHIRTS[0] ?? "#e4572e"} style={1} mood="smile" />
          </div>
          <div className="om-idle-bob flex flex-col items-center" style={{ animationDelay: "0.6s" }}>
            <div className="relative mb-1 flex gap-0.5 rounded-[14px] bg-white px-2 py-1 shadow-[0_3px_0_rgba(51,36,26,0.18)] ring-2 ring-[#e3cfab]">
              <ItemShape id="cake" size={30} />
              <span className="absolute -bottom-[7px] left-1/2 h-3.5 w-3.5 -translate-x-1/2 rotate-45 rounded-[3px] bg-white" />
            </div>
            <CustomerFigure skin={SKINS[2] ?? "#fff6e5"} hair={HAIRS[1] ?? "#8a5a33"} shirt={SHIRTS[1] ?? "#4a90c2"} style={2} mood="happy" />
          </div>
          <div className="om-idle-bob flex flex-col items-center" style={{ animationDelay: "1.2s" }}>
            <div className="relative mb-1 flex gap-0.5 rounded-[14px] bg-white px-2 py-1 shadow-[0_3px_0_rgba(51,36,26,0.18)] ring-2 ring-[#e3cfab]">
              <ItemShape id="onigiri" size={30} />
              <ItemShape id="milk" size={30} />
              <span className="absolute -bottom-[7px] left-1/2 h-3.5 w-3.5 -translate-x-1/2 rotate-45 rounded-[3px] bg-white" />
            </div>
            <CustomerFigure skin={SKINS[1] ?? "#ffe3c2"} hair={HAIRS[3] ?? "#14503d"} shirt={SHIRTS[2] ?? "#1c6b52"} style={3} mood="flat" />
          </div>
        </div>
        <div className="absolute inset-x-0 bottom-0 z-20 h-4 bg-[#8a5a33] shadow-[inset_0_4px_0_#c99a63,inset_0_-3px_0_#6f4525]" />
      </div>

      <ol className="mt-3 space-y-1.5 [@media(max-height:620px)]:mt-2 [@media(max-height:620px)]:space-y-1">
        {steps.map((s, i) => (
          <li key={i} className="flex items-center gap-2.5 rounded-[14px] bg-white/70 px-2.5 py-1.5 ring-2 ring-[#f3e8d2] [@media(max-height:620px)]:py-1">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#1c6b52] text-[14px] font-black text-white shadow-[0_2px_0_rgba(51,36,26,0.3)]">{i + 1}</span>
            <ItemShape id={s.icon} size={28} />
            <span className="text-[14px] font-bold leading-5">{s.text}</span>
          </li>
        ))}
      </ol>
      <p className="mt-2.5 rounded-[14px] border-[3px] border-dashed border-[#f4b41a] bg-[#fff0c9] px-3 py-2 text-center text-[14px] font-black leading-6 text-[#5c4300] [@media(max-height:620px)]:mt-2 [@media(max-height:620px)]:py-1 [@media(max-height:620px)]:text-[13px] [@media(max-height:620px)]:leading-5">
        大口さんは売上2倍。受ける？断る？
      </p>

      <p className="mt-2 hidden text-center text-[12.5px] font-bold text-[#7a6753] [@media(pointer:fine)]:block">
        キーボード：1〜6で棚、←→で選択、Enterで提供、Rで断る
      </p>

      <div className="sticky bottom-0 mt-auto bg-[#fff6e5] pb-1 pt-3.5">
        {bestError && (
          <p className="mb-2 text-center text-[13px] font-bold text-[#b23c14]">
            ベスト記録を読み込めませんでした。
            <button type="button" onClick={onRetryBest} className="ml-1 font-black text-[#14503d] underline underline-offset-2">
              読み直す
            </button>
          </p>
        )}
        {best && best.sales > 0 && (
          <p className="mb-2 text-center text-[14px] font-black text-[#7a6753]">
            ベスト売上 <span className="text-[19px] text-[#b96f24]">¥{best.sales.toLocaleString()}</span>
            <span className="ml-2 rounded-[14px] bg-[#f3e8d2] px-2 py-0.5 text-[12px] ring-2 ring-[#e3cfab]">ランク{best.rank}</span>
          </p>
        )}
        <button
          type="button"
          onClick={onStart}
          className="flex h-16 w-full items-center justify-center gap-2.5 rounded-[14px] bg-[#e4572e] text-[23px] font-black tracking-[0.08em] text-white shadow-[0_6px_0_#b23c14] [@media(max-height:620px)]:h-14"
        >
          <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 21 V8 M4 8 l7 -4.4 L18 8 M4 8 h14 M18 8 v13 M4 21 h14 M9.5 21 v-6 h5 v6" stroke="currentColor" strokeWidth="2.3" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          開店する
        </button>
      </div>
    </div>
  );
}

const CONFETTI_COLORS = ["#e4572e", "#f4b41a", "#1c6b52", "#79b5d9", "#f08a6b", "#2e8b6a"];

function ResultScreen({ sales, displaySales, served, missed, refused, regularServed, maxCombo, rank, best, isNewRecord, saveState, onRetrySave, soundOn, onToggleSound, onRetry, onTitle }: {
  sales: number;
  displaySales: number;
  served: number;
  missed: number;
  refused: number;
  regularServed: number;
  maxCombo: number;
  rank: Rank;
  best: Best | null;
  isNewRecord: boolean;
  saveState: "pending" | "error" | "done";
  onRetrySave: () => void;
  soundOn: boolean;
  onToggleSound: () => void;
  onRetry: () => void;
  onTitle: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const nextRank: { rank: Rank; at: number } | null =
    sales < 4500 ? { rank: "B", at: 4500 } : sales < 7000 ? { rank: "A", at: 7000 } : sales < 10000 ? { rank: "S", at: 10000 } : null;
  const copyChallenge = async () => {
    const text = `おみせやさんで売上¥${sales.toLocaleString()}（ランク${rank}）！断る勇気が、売上を作る。超えられる？`;
    try { await navigator.clipboard.writeText(text); setCopied(true); }
    catch {
      const ta = document.createElement("textarea");
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); setCopied(true); } catch { /* ignore */ }
      ta.remove();
    }
  };
  const rows: { label: string; value: string }[] = [
    { label: "さばいた人数", value: `${served}人` },
    { label: "断った回数", value: `${refused}回` },
    { label: "常連さん", value: `${regularServed}人` },
    { label: "最大コンボ", value: `${maxCombo}連続` },
    { label: "帰った人数", value: `${missed}人` },
  ];
  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden px-4 pb-4 pt-2.5">
      {isNewRecord &&
        Array.from({ length: 30 }).map((_, i) => (
          <span
            key={i}
            className="om-confetti-piece pointer-events-none absolute top-0 z-10 block h-3 w-2 rounded-[2px]"
            style={{
              left: `${(i * 37) % 100}%`,
              backgroundColor: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
              animationDelay: `${(i % 10) * 0.16}s`,
              transform: `rotate(${(i * 53) % 180}deg)`,
            }}
            aria-hidden="true"
          />
        ))}

      <div className="flex items-start justify-between">
        <span className="rounded-[14px] bg-[#33241a] px-2.5 py-1 text-[12px] font-black tracking-wide text-[#ffd94d] shadow-[0_2px_0_rgba(51,36,26,0.35)]">閉店・結果</span>
        <SoundButton on={soundOn} onToggle={onToggleSound} />
      </div>

      {/* receipt */}
      <div className="om-rise relative mt-3 rounded-t-[14px] bg-white px-5 pb-5 pt-4 [@media(max-height:620px)]:mt-2 [@media(max-height:620px)]:pb-4 [@media(max-height:620px)]:pt-3 shadow-[0_6px_0_rgba(51,36,26,0.14)] ring-2 ring-[#f3e8d2]">
        <h2 className="text-center text-[15px] font-black tracking-[0.24em] text-[#7a6753]">今日の売上</h2>
        {isNewRecord && (
          <p className="om-pop mx-auto mt-2 w-fit rounded-[14px] bg-[#e4572e] px-4 py-1 text-center text-[16px] font-black text-white shadow-[0_3px_0_#b23c14]">
            新記録！おめでとう！
          </p>
        )}
        <p className="mt-0.5 text-center text-[56px] font-black leading-[1.12] text-[#b96f24] [@media(max-height:620px)]:text-[42px]">
          ¥{displaySales.toLocaleString()}
        </p>

        <div className="relative mx-auto mt-1 flex items-center justify-center gap-4">
          <div className="om-stamp flex h-[5.6rem] w-[5.6rem] shrink-0 items-center justify-center rounded-full border-[5px] border-[#e4572e] text-[50px] [@media(max-height:620px)]:h-[4.25rem] [@media(max-height:620px)]:w-[4.25rem] [@media(max-height:620px)]:text-[38px] font-black leading-none text-[#e4572e] shadow-[inset_0_0_0_3px_#fff,inset_0_0_0_5px_#f08a6b]" aria-label={`ランク${rank}`}>
            {rank}
          </div>
          <div className="om-clerk-idle shrink-0" aria-hidden="true">
            <BirdFigure belly="#fff3d6" crest="#14503d" body="#1c6b52" style={0} mood={rank === "C" ? "smile" : "happy"} clerk width={64} />
          </div>
          <div>
            <p className="text-[18px] font-black leading-6">{RANK_WORD[rank]}</p>
            {nextRank ? (
              <p className="mt-1 text-[15px] font-black leading-6 text-[#e4572e]">
                あと¥{(nextRank.at - sales).toLocaleString()}で
                <br />
                ランク{nextRank.rank}！
              </p>
            ) : (
              <p className="mt-1 text-[15px] font-black leading-6 text-[#e4572e]">最高ランク到達！</p>
            )}
          </div>
        </div>

        <dl className="mt-4 space-y-2 border-t-[3px] border-dashed border-[#e3cfab] pt-3.5 [@media(max-height:620px)]:mt-3 [@media(max-height:620px)]:space-y-1 [@media(max-height:620px)]:pt-2.5">
          {rows.map((r) => (
            <div key={r.label} className="flex items-baseline gap-2">
              <dt className="text-[14.5px] font-black text-[#7a6753]">{r.label}</dt>
              <span className="flex-1 border-b-[3px] border-dotted border-[#e3cfab]" aria-hidden="true" />
              <dd className="text-[24px] font-black leading-7 [@media(max-height:620px)]:text-[20px] [@media(max-height:620px)]:leading-6">{r.value}</dd>
            </div>
          ))}
        </dl>

        {best && Math.max(best.sales, sales) > 0 && (
          <p className="mt-3.5 rounded-[14px] bg-[#f3e8d2] px-3 py-2 text-center text-[14px] font-black text-[#7a6753]">
            ベスト売上 <span className="text-[18px] text-[#b96f24]">¥{Math.max(best.sales, sales).toLocaleString()}</span>
            {!isNewRecord && best.sales > sales && <span>（あと ¥{(best.sales - sales).toLocaleString()}）</span>}
          </p>
        )}
        {/* torn receipt edge */}
        <div
          className="absolute inset-x-0 -bottom-[9px] h-[10px] bg-white"
          style={{ clipPath: "polygon(0 0, 100% 0, 100% 30%, 96% 100%, 92% 30%, 88% 100%, 84% 30%, 80% 100%, 76% 30%, 72% 100%, 68% 30%, 64% 100%, 60% 30%, 56% 100%, 52% 30%, 48% 100%, 44% 30%, 40% 100%, 36% 30%, 32% 100%, 28% 30%, 24% 100%, 20% 30%, 16% 100%, 12% 30%, 8% 100%, 4% 30%, 0 100%)" }}
          aria-hidden="true"
        />
      </div>

      {saveState !== "done" && (
        <p className="mt-5 text-center text-[13.5px] font-bold text-[#7a6753]" aria-live="polite">
          {saveState === "pending" ? (
            "記録を保存しています…"
          ) : (
            <>
              <span className="text-[#b23c14]">記録の保存に失敗しました。</span>
              <button type="button" onClick={onRetrySave} className="ml-1 font-black text-[#14503d] underline underline-offset-2">
                もう一度保存する
              </button>
            </>
          )}
        </p>
      )}

      <div className="sticky bottom-0 mt-auto bg-[#fff6e5] pb-1 pt-3">
        <p className="pb-2 text-center text-[12px] font-black text-[#7a6753]">
          隣の店：からあげ屋 ／ おにぎり屋（あおまる商店街）
        </p>
        <button
          type="button"
          onClick={() => void copyChallenge()}
          className="h-11 w-full rounded-[14px] bg-[#f3e8d2] text-[15px] font-black text-[#33241a] shadow-[0_3px_0_rgba(51,36,26,0.2)] ring-2 ring-[#d8c49a]"
        >
          {copied ? "挑戦状をコピーした！" : "挑戦状をコピー"}
        </button>
        <div className="mt-2.5 flex gap-2.5">
          <button
            type="button"
            onClick={onRetry}
            className="h-16 flex-1 rounded-[14px] bg-[#e4572e] text-[20px] font-black tracking-[0.04em] text-white shadow-[0_6px_0_#b23c14] [@media(max-height:620px)]:h-14"
          >
            もう一回
          </button>
          <button
            type="button"
            onClick={onTitle}
            className="h-16 w-[8.5rem] shrink-0 rounded-[14px] bg-white text-[16px] font-black text-[#2f7fb8] shadow-[0_3px_0_rgba(51,36,26,0.18)] ring-[3px] ring-[#3f9fd8] [@media(max-height:620px)]:h-14"
          >
            タイトルへ
          </button>
        </div>
      </div>
    </div>
  );
}
