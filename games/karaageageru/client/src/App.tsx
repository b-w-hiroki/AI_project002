import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen } from "@hatch/space-sdk/client";
import { api } from "./api";

/* ============================================================
からあげあげる — あおまる商店街のからあげ屋
注文どおりに上手く揚げて、客の星評価と店ランクで競う60秒。
工程：①衣選び ②油温を見て投入→色で引き上げ（二度揚げは賭け）
③盛り付け → 提供して星1〜3・チップ
============================================================ */

const GAME_MS = 60_000;
const FRY_MS = 4_200; // 生→真っ黒
const PERFECT_MIN = 0.52;
const PERFECT_MAX = 0.8;
const PERFECT_CENTER = 0.66;
const OIL_CHANGE_MS = 2_200;
const EVAL_MS = 2_600;

type Pref = "kari" | "juicy" | "spicy";
type Garnish = "lemon" | "mayo" | "none";
type Kind = "normal" | "regular" | "gourmet" | "golden" | "big";
type Stage = "coat" | "temp" | "fry" | "lifted" | "second" | "garnish" | "eval";
type Rank = "S" | "A" | "B" | "C" | "D";
type Phase = "title" | "play" | "result";
type Mood = "normal" | "happy" | "fever" | "sad" | "frustrated";

const PREF_LABEL: Record<Pref, string> = { kari: "カリカリ", juicy: "ジューシー", spicy: "辛口"};
const COATING: Array<{ id: Pref; name: string; desc: string}> = [
{ id: "kari", name: "片栗粉", desc: "カリカリ"},
{ id: "juicy", name: "小麦粉", desc: "ジューシー"},
{ id: "spicy", name: "辛口スパイス", desc: "辛口"},
];
const GARNISH_LABEL: Record<Garnish, string> = { lemon: "レモン", mayo: "マヨ", none: "付け合わせなし"};

function rankFor(sales: number): Rank {
if (sales >= 9000) return "S";
if (sales >= 6500) return "A";
if (sales >= 4500) return "B";
if (sales >= 2500) return "C";
return "D";
}
function shopRank(sales: number): string {
if (sales >= 9000) return "伝説の行列店";
if (sales >= 6500) return "行列店";
if (sales >= 3500) return "人気店";
return "屋台";
}
function nextShopGap(sales: number): { rank: string; gap: number} | null {
const table: Array<[number, string]> = [[3500, "人気店"], [6500, "行列店"], [9000, "伝説の行列店"]];
for (const [need, rank] of table) if (sales < need) return { rank, gap: need - sales};
return null;
}
/** 適温ゾーンの半分の幅。油が劣化するほど狭まる（制限性）。 */
function tempHalfWidth(oil: number): number {
return 7 + oil * 0.11; // oil100→18, oil20→9.2
}
const TEMP_CENTER = 65;
function tempScoreAt(needle: number, oil: number): number {
const d = Math.abs(needle - TEMP_CENTER);
const half = tempHalfWidth(oil);
if (d <= half) return Math.round(20 * (1 - (d / half) * 0.4));
return Math.max(0, Math.round(12 - (d - half) * 0.6));
}
function needleAt(e: number): number {
const t = (e % 1600) / 1600;
return t < 0.5? t * 200: 200 - t * 200;
}
function fryZone(p: number): "raw" | "perfect" | "burnt" {
if (p < PERFECT_MIN) return "raw";
if (p <= PERFECT_MAX) return "perfect";
return "burnt";
}
function fryScoreAt(p: number): number {
if (p >= PERFECT_MIN && p <= PERFECT_MAX) {
const closeness = 1 - Math.abs(p - PERFECT_CENTER) / (PERFECT_MAX - PERFECT_CENTER);
return Math.round(22 + 8 * Math.max(0, closeness));
}
if (p < PERFECT_MIN) return Math.max(0, Math.round(20 * (p / PERFECT_MIN)));
return Math.max(0, Math.round(20 - (p - PERFECT_MAX) * 90));
}
/* 常連の好みの揚げ色帯。結果がメモとして盤面（次回注文票）に残り、引き上げ判断を変える。 */
type Shade = "light" | "mid" | "dark";
const SHADE_LABEL: Record<Shade, string> = { light: "浅め", mid: "ちょうど", dark: "濃いめ"};
const SHADE_BAND: Record<Shade, [number, number]> = { light: [0.52, 0.62], mid: [0.62, 0.72], dark: [0.72, 0.84]};
function shadeOf(p: number): Shade { return p < 0.62? "light": p < 0.72? "mid": "dark";}
function shadeHit(shade: Shade, p: number): boolean { const [lo, hi] = SHADE_BAND[shade]; return p >= lo && p <= hi;}
/** 油が劣化するほど鍋の中では実際より濃く見える。真の判定は不変、泡の勢いが手がかり。 */
function oilDarkening(oil: number): number { return oil >= 60? 0: (60 - oil) / 60 * 0.12;}
function displayFryP(p: number, oil: number): number { return Math.min(1.05, p + oilDarkening(oil));}
/** 泡は真の揚げ具合を映す：ちょうどいい頃に大きく速く、焦げるとしぼむ。 */
function bubbleScale(p: number): number { return p < 0.52? 0.7 + p * 0.6: p <= 0.8? 1.25: Math.max(0.55, 1.25 - (p - 0.8) * 2.2);}
interface EvalInput {
pref: Pref; coating: Pref; garnishWant: Garnish; garnish: Garnish;
tempScore: number; fryP: number; doubleFried: boolean;
patienceRatio: number; count: number; kind: Kind;
shadeWant?: Shade | null; closing?: boolean;
}
interface EvalResult { points: number; stars: number; yen: number; tip: number; comment: string; face: "great" | "ok" | "bad"; reasons: string[]}
function evaluatePlate(inp: EvalInput): EvalResult {
const coatOk = inp.coating === inp.pref;
const garnishOk = inp.garnish === inp.garnishWant;
const zone = fryZone(inp.fryP);
let points = (coatOk? 30: 6) + inp.tempScore + fryScoreAt(inp.fryP) + (garnishOk? 20: 4);
if (inp.doubleFried) {
if (inp.pref === "kari" && inp.fryP >= 0.72 && inp.fryP <= 0.92) points += 10;
else if (inp.fryP > 0.92) points -= 28;
else points += 3;
}
if (inp.fryP > 0.95 || inp.fryP < 0.35) points = Math.min(points, 45);
points = Math.max(0, Math.min(110, points));
const stars = points >= 85? 3: points >= 55? 2: 1;
const base = 400 + inp.count * 120;
const kindMul = inp.kind === "golden"? 3: inp.kind === "gourmet"? 1.8: inp.closing? 1.6: inp.kind === "big"? 1.2: 1;
const starMul = stars === 3? 1.4: stars === 2? 1: 0.55;
const tipBase = stars === 3? 150 + Math.round(250 * inp.patienceRatio): stars === 2? Math.round(80 * inp.patienceRatio): 0;
const shadeOk = inp.shadeWant? shadeHit(inp.shadeWant, inp.fryP): false;
const tip = (inp.kind === "regular" && stars === 3? tipBase * 2: tipBase)
+ (shadeOk && stars >= 2? 200: 0) + (inp.closing && stars >= 2? 300: 0);
const yen = Math.round((base * starMul * kindMul) / 10) * 10 + tip;
let comment: string;
let face: EvalResult["face"];
if (zone === "raw") { comment = "な、生…？ まだ赤いよ！"; face = "bad";}
else if (zone === "burnt" || inp.fryP > 0.95) { comment = "真っ黒！炭の味がする…"; face = "bad";}
else if (!coatOk) { comment = `あれ？ ${PREF_LABEL[inp.pref]}がよかったのに…`; face = stars >= 2? "ok": "bad";}
else if (!garnishOk) { comment = `${GARNISH_LABEL[inp.garnishWant]}って言ったのに…`; face = "ok";}
else if (shadeOk && inp.kind === "regular" && stars >= 2) { comment = `覚えててくれた！${SHADE_LABEL[inp.shadeWant as Shade]}が好きなんだ`; face = "great";}
else if (stars === 3) { comment = inp.kind === "regular"? "常連の味だ！また来るよ！": inp.kind === "gourmet"? "これは…一流の揚げ方だ": "うまい！ちょうどいい色！"; face = "great";}
else if (stars === 2) { comment = "おいしい。あと少しで満点"; face = "ok";}
else { comment = "うーん、今日はハズレかな"; face = "bad";}
const reasons: string[] = [
zone === "raw"? "✕ 生焼け": zone === "burnt"? "✕ 焦げ": "○ ちょうどいい色",
coatOk? "○ 衣": `✕ 注文違い：衣（${PREF_LABEL[inp.pref]}）`,
garnishOk? "○ 付け合わせ": `✕ 注文違い：付け合わせ（${GARNISH_LABEL[inp.garnishWant]}）`,
...(inp.shadeWant? [shadeOk? `○ 好みの色（${SHADE_LABEL[inp.shadeWant]}）`: `✕ 好みの色（${SHADE_LABEL[inp.shadeWant]}）`]: []),
];
return { points, stars, yen, tip, comment, face, reasons};
}
function freezeAdjust(dt: number): number { return dt > 1200? dt - 40: 0;}
function waveAt(e: number): 1 | 2 | 3 { return e < 20_000? 1: e < 40_000? 2: 3;}

interface StatsLike { served: number; stars: number; burnt: number; raw: number; regularGreat: number; goldenGreat: number; doubleGreat: number}
const RECIPES = [
{ id: "basic", name: "基本のしょうゆ", hint: "1回営業する"},
{ id: "shio", name: "塩レモン", hint: "星合計12"},
{ id: "piri", name: "ピリ辛チリ", hint: "二度揚げで星3"},
{ id: "gold", name: "金のからあげ", hint: "金の客に星3"},
{ id: "regular", name: "常連さんの裏メニュー", hint: "常連に星3"},
{ id: "row", name: "行列店の味", hint: "売上6500円"},
] as const;
function recipeIdsFor(st: StatsLike, sales: number): string[] {
const ids = ["basic"];
if (st.stars >= 12) ids.push("shio");
if (st.doubleGreat >= 1) ids.push("piri");
if (st.goldenGreat >= 1) ids.push("gold");
if (st.regularGreat >= 1) ids.push("regular");
if (sales >= 6500) ids.push("row");
return ids;
}
function failureTitle(st: StatsLike, sales: number): string {
if (st.burnt >= 3) return "焦がし名人";
if (st.raw >= 3) return "生焼け職人";
if (sales >= 9000) return "揚げの名人";
if (st.regularGreat >= 1) return "常連の味方";
if (st.goldenGreat >= 1) return "金色ハンター";
return "揚げたて見習い";
}

const COLOR_STOPS: Array<[number, [number, number, number]]> = [
[0, [246, 223, 174]], [0.35, [239, 194, 122]], [0.55, [222, 154, 60]],
[0.7, [201, 122, 36]], [0.85, [122, 74, 34]], [1, [58, 36, 21]],
];
function karaageColor(p: number): string {
const x = Math.max(0, Math.min(1, p));
for (let i = 1; i < COLOR_STOPS.length; i++) {
const prev = COLOR_STOPS[i - 1]; const next = COLOR_STOPS[i];
if (!prev ||!next) continue;
if (x <= next[0]) {
const t = (x - prev[0]) / (next[0] - prev[0] || 1);
const c = prev[1].map((v, k) => Math.round(v + ((next[1][k]?? v) - v) * t));
return `rgb(${c[0]},${c[1]},${c[2]})`;
}
}
return "rgb(58,36,21)";
}

function runSelfTest(): { pass: number; total: number; failures: string[]} {
const perfect = evaluatePlate({ pref: "kari", coating: "kari", garnishWant: "lemon", garnish: "lemon", tempScore: 20, fryP: 0.66, doubleFried: false, patienceRatio: 0.8, count: 4, kind: "normal"});
const wrong = evaluatePlate({ pref: "kari", coating: "spicy", garnishWant: "lemon", garnish: "mayo", tempScore: 0, fryP: 0.3, doubleFried: false, patienceRatio: 0.2, count: 4, kind: "normal"});
const burntDouble = evaluatePlate({ pref: "kari", coating: "kari", garnishWant: "none", garnish: "none", tempScore: 20, fryP: 1.0, doubleFried: true, patienceRatio: 0.8, count: 4, kind: "normal"});
const goodDouble = evaluatePlate({ pref: "kari", coating: "kari", garnishWant: "none", garnish: "none", tempScore: 20, fryP: 0.85, doubleFried: true, patienceRatio: 0.8, count: 4, kind: "normal"});
const checks: Array<[string, boolean]> = [
["注文どおりで星3", perfect.stars === 3 && perfect.face === "great"],
["衣・付け合わせ違いと生で星1", wrong.stars === 1 && wrong.comment.includes("生")],
["二度揚げ成功は加点", goodDouble.points > perfect.points - 10 && goodDouble.stars === 3],
["二度揚げで焦げると減点", burntDouble.stars === 1 && burntDouble.comment.includes("真っ黒")],
["チップは速いほど多い", perfect.tip > 0],
["油劣化で適温が狭まる", tempHalfWidth(100) > tempHalfWidth(20)],
["適温中心が高得点", tempScoreAt(TEMP_CENTER, 100) > tempScoreAt(10, 100)],
["油温の針が動く", needleAt(0)!== needleAt(400)],
["揚げ色の判定", fryZone(0.3) === "raw" && fryZone(0.66) === "perfect" && fryZone(0.9) === "burnt"],
["店ランク", shopRank(0) === "屋台" && shopRank(3500) === "人気店" && shopRank(6500) === "行列店"],
["あと何円で次ランク", nextShopGap(6400)?.gap === 100 && nextShopGap(9000) === null],
["起伏3波", waveAt(0) === 1 && waveAt(25_000) === 2 && waveAt(50_000) === 3],
["60秒営業", GAME_MS === 60_000],
["長い停止で時間が進まない", freezeAdjust(5000) === 4960 && freezeAdjust(40) === 0],
["常連の星3はチップ2倍", evaluatePlate({ pref: "kari", coating: "kari", garnishWant: "lemon", garnish: "lemon", tempScore: 20, fryP: 0.66, doubleFried: false, patienceRatio: 0.8, count: 4, kind: "regular"}).tip === perfect.tip * 2],
["金の客は売上3倍級", evaluatePlate({ pref: "juicy", coating: "juicy", garnishWant: "none", garnish: "none", tempScore: 20, fryP: 0.66, doubleFried: false, patienceRatio: 0.8, count: 4, kind: "golden"}).yen > perfect.yen * 2],
["失敗理由が出る", wrong.reasons.some((r) => r.includes("生焼け")) && wrong.reasons.some((r) => r.includes("注文違い")) && burntDouble.reasons.some((r) => r.includes("焦げ"))],
["常連の好みの色でチップ上乗せ", evaluatePlate({ pref: "kari", coating: "kari", garnishWant: "lemon", garnish: "lemon", tempScore: 20, fryP: 0.78, doubleFried: false, patienceRatio: 0.8, count: 5, kind: "regular", shadeWant: "dark"}).tip > evaluatePlate({ pref: "kari", coating: "kari", garnishWant: "lemon", garnish: "lemon", tempScore: 20, fryP: 0.78, doubleFried: false, patienceRatio: 0.8, count: 5, kind: "regular"}).tip],
["好みの色帯の判定", shadeHit("dark", 0.78) && !shadeHit("dark", 0.6) && shadeOf(0.55) === "light"],
["劣化した油では濃く見える", displayFryP(0.6, 0) > 0.6 && displayFryP(0.6, 100) === 0.6 && oilDarkening(60) === 0],
["泡はちょうどいい頃に一番大きい", bubbleScale(0.66) > bubbleScale(0.2) && bubbleScale(0.66) > bubbleScale(1.0)],
["閉店前大口は売上・チップ増", evaluatePlate({ pref: "kari", coating: "kari", garnishWant: "none", garnish: "none", tempScore: 20, fryP: 0.66, doubleFried: false, patienceRatio: 0.8, count: 10, kind: "big", closing: true}).yen > evaluatePlate({ pref: "kari", coating: "kari", garnishWant: "none", garnish: "none", tempScore: 20, fryP: 0.66, doubleFried: false, patienceRatio: 0.8, count: 10, kind: "big"}).yen],
["レシピ解放", recipeIdsFor({ served: 8, stars: 20, burnt: 0, raw: 0, regularGreat: 1, goldenGreat: 1, doubleGreat: 1}, 7000).length === 6],
];
const failures = checks.filter(([, ok]) =>!ok).map(([n]) => n);
return { pass: checks.length - failures.length, total: checks.length, failures};
}
declare global { interface Window { __karaageSelfTest?: typeof runSelfTest}}

/* ---------- scene pieces ---------- */
function Karaage({ color, seed = 0, className = ""}: { color: string; seed?: number; className?: string}) {
const speckles: Array<[number, number, number]> = [[34, 34, 4], [58, 28, 3], [70, 48, 4], [44, 56, 3], [62, 68, 4], [30, 66, 3], [52, 44, 2.5], [76, 68, 2.5]];
return (
<svg viewBox="0 0 100 100" className={className} aria-hidden="true" style={{ transform: seed % 2? "scaleX(-1)": undefined}}>
<path d="M50 7 C62 3 74 11 78 21 C90 25 97 37 92 49 C99 61 93 76 81 80 C77 92 63 98 50 93 C37 98 23 92 19 80 C7 76 1 61 8 49 C3 37 10 25 22 21 C26 11 38 3 50 7 Z"
fill={color} stroke="#2b2118" strokeWidth="4" strokeLinejoin="round" />
{speckles.map(([cx, cy, r], i) => <circle key={i} cx={cx} cy={cy} r={r} fill="#2b2118" opacity="0.22" />)}
<path d="M30 46 q6-7 13-2 M58 60 q7-6 13 0 M42 76 q6-5 12-1" fill="none" stroke="#2b2118" strokeWidth="3" strokeLinecap="round" opacity="0.2" />
<circle cx="66" cy="34" r="3" fill="#fffaf0" opacity="0.55" /><circle cx="28" cy="58" r="2.5" fill="#fffaf0" opacity="0.45" />
<path d="M18 74 Q50 96 82 74 Q74 92 50 93 Q26 92 18 74 Z" fill="#2b2118" opacity="0.14" />
<path d="M24 34 Q30 20 46 15" fill="none" stroke="#fffaf0" strokeWidth="5" strokeLinecap="round" opacity="0.4" />
<ellipse cx="38" cy="30" rx="11" ry="6" fill="#fffaf0" opacity="0.35" transform="rotate(-24 38 30)" />
</svg>
);
}
/* あおまる基準v2（ゲーム色#3f9fd8）透過PNG base64埋め込み。外部リクエストなし */
const AOMARU_NORMAL = "data:image/png;base64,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";
const AOMARU_SMILE = "data:image/png;base64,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";
const AOMARU_SMUG = "data:image/png;base64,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";
const AOMARU_WORRIED = "data:image/png;base64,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";
function Bird({ mood = "normal", className = ""}: { mood?: Mood; className?: string}) {
const ink = "#2b2118";
const src = mood === "happy" ? AOMARU_SMILE : mood === "fever" ? AOMARU_SMUG : mood === "sad" || mood === "frustrated" ? AOMARU_WORRIED : AOMARU_NORMAL;
return (
<svg viewBox="0 0 120 124" className={className} style={{ display: "block" }} aria-hidden="true">
<image href={src} x="10" y="6" width="100" height="108" />
{/* 衣装1点: はちまき（顔の位置に寄せた。エプロンは外した） */}
<path d="M22 32 Q60 16 98 32 L96 45 Q60 31 24 45 Z" fill="#f6b73c" stroke={ink} strokeWidth="4" strokeLinejoin="round" />
<circle cx="99" cy="30" r="7" fill="#f6b73c" stroke={ink} strokeWidth="4" />
</svg>
);
}
function Face({ face, kind, className = ""}: { face: "great" | "ok" | "bad" | "wait"; kind: Kind; className?: string}) {
const ink = "#2b2118";
const skin = "#fffaf0";
return (
<svg viewBox="0 0 80 80" className={className} aria-hidden="true">
<circle cx="40" cy="42" r="30" fill={skin} stroke={ink} strokeWidth="4" />
{kind === "golden" && <text x="40" y="26" textAnchor="middle" fontSize="20" fontWeight="900" fill="#f6b73c" stroke={ink} strokeWidth="0.8">★</text>}
{kind === "gourmet" && <path d="M22 22 Q40 4 58 22 L56 30 Q40 20 24 30 Z" fill="#fffaf0" stroke={ink} strokeWidth="4" strokeLinejoin="round" />}
{kind === "regular" && <path d="M14 30 Q40 12 66 30" fill="none" stroke="#3f9fd8" strokeWidth="7" strokeLinecap="round" />}
{kind === "big" && <path d="M18 24 Q40 10 62 24 L60 32 Q40 22 20 32 Z" fill="#256d9b" stroke={ink} strokeWidth="4" strokeLinejoin="round" />}
{face === "great"? (<>
<path d="M24 40 Q30 33 36 40 M44 40 Q50 33 56 40" fill="none" stroke={ink} strokeWidth="4" strokeLinecap="round" />
<path d="M28 52 Q40 64 52 52" fill="none" stroke={ink} strokeWidth="4" strokeLinecap="round" />
</>): face === "bad"? (<>
<path d="M25 36 L35 44 M35 36 L25 44 M45 36 L55 44 M55 36 L45 44" stroke={ink} strokeWidth="4" strokeLinecap="round" />
<path d="M30 60 Q40 52 50 60" fill="none" stroke={ink} strokeWidth="4" strokeLinecap="round" />
</>): (<>
<circle cx="30" cy="40" r="3.5" fill={ink} /><circle cx="50" cy="40" r="3.5" fill={ink} />
<path d={face === "ok"? "M30 54 Q40 60 50 54": "M32 56 h16"} fill="none" stroke={ink} strokeWidth="4" strokeLinecap="round" />
</>)}
</svg>
);
}
function Stars({ n, className = "text-[32px]"}: { n: number; className?: string}) {
return (
<span aria-label={`星${n}つ`} className={`font-black leading-none ${className}`}>
{[1, 2, 3].map((i) => (
<span key={i} className={`inline-block ${i <= n? "animate-[star-pop_0.55s_ease-out_both] text-[var(--yellow)]": "text-[#c4b49c]"}`}
style={{ animationDelay: `${(i - 1) * 0.16}s`, textShadow: i <= n? "2px 2px 0 #3a4149": undefined }}>★</span>
))}
</span>
);
}


/* 遠景=商店街の屋根と提灯 / 中景=のれんと日よけ / 近景=木のカウンター。
   色は型紙の6色だけ（紙・墨・青・濃青・黄・からあげの茶）。 */
function Noren({ className = ""}: { className?: string}) {
return (
<div aria-hidden="true" className={`pointer-events-none flex gap-1 ${className}`}>
{[0, 1, 2, 3, 4].map((i) => (
<span key={i} className="relative flex-1 rounded-b-[8px] border-2 border-t-0 border-[#b9cdd8] bg-[#e6eef2] opacity-70"
style={{ height: 22 + (i % 2) * 4 }}>
<span className="absolute left-1/2 top-1 h-2.5 w-2.5 -translate-x-1/2 rounded-full border-2 border-[#9db8c6]" />
</span>
))}
</div>
);
}
function StreetScene({ className = "", counter = true}: { className?: string; counter?: boolean}) {
return (
<svg viewBox="0 0 390 190" preserveAspectRatio="xMidYMax slice" aria-hidden="true"
className={`pointer-events-none absolute inset-x-0 top-0 w-full opacity-40 ${className}`}>
{/* 遠景：商店街の屋根並み（青を薄く） */}
<g fill="#e6eef2" stroke="#b9cdd8" strokeWidth="2" strokeLinejoin="round">
<path d="M0 190 V92 L34 70 L68 92 V190 Z" />
<path d="M60 190 V78 L104 54 L148 78 V190 Z" />
<path d="M238 190 V72 L284 48 L330 72 V190 Z" />
<path d="M322 190 V96 L356 76 L390 96 V190 Z" />
</g>
<g fill="#f6ecd2" stroke="#cbbfa5" strokeWidth="1.5">
<rect x="24" y="108" width="16" height="20" rx="3" /><rect x="88" y="96" width="18" height="22" rx="3" />
<rect x="268" y="92" width="18" height="22" rx="3" /><rect x="344" y="112" width="16" height="20" rx="3" />
</g>
{/* 提灯の灯り */}
{[52, 150, 240, 338].map((x, i) => (
<g key={x}>
<line x1={x} y1="0" x2={x} y2={26 + (i % 2) * 10} stroke="#b9cdd8" strokeWidth="2" opacity="0.6" />
<circle cx={x} cy={40 + (i % 2) * 10} r="13" fill="#f6ecd2" opacity="0.5" style={{ transformOrigin: `${x}px ${40 + (i % 2) * 10}px`, animationDelay: `${i * 0.5}s`}} />
<ellipse cx={x} cy={40 + (i % 2) * 10} rx="7" ry="9" fill="#f2d492" stroke="#cbbfa5" strokeWidth="2" />
<path d={`M${x - 7} ${40 + (i % 2) * 10} h14`} stroke="#cbbfa5" strokeWidth="1.5" opacity="0.6" />
</g>
))}
{/* 中景：日よけの縞 */}
<g>
<path d="M108 190 V124 h174 v66 Z" fill="#fffaf0" opacity="0.75" />
{[0, 1, 2, 3, 4, 5, 6].map((i) => (
<path key={i} d={`M${104 + i * 26} 100 h26 v16 q-13 12 -26 0 Z`} fill={i % 2? "#fffaf0": "#e6eef2"} stroke="#b9cdd8" strokeWidth="2" strokeLinejoin="round" />
))}
<rect x="112" y="124" width="8" height="66" fill="#c9b69c" />
<rect x="268" y="124" width="8" height="66" fill="#c9b69c" />
</g>
{/* 近景：木のカウンター（板目） */}
{counter && (<g>
<rect x="0" y="158" width="390" height="32" fill="#d8c6ab" />
<rect x="0" y="158" width="390" height="5" fill="#e3d3b8" />
{[166, 176, 185].map((y) => <line key={y} x1="0" y1={y} x2="390" y2={y} stroke="#bfa987" strokeWidth="1.5" />)}
{[70, 150, 235, 315].map((x) => <line key={x} x1={x} y1="158" x2={x - 8} y2="190" stroke="#bfa987" strokeWidth="1.5" />)}
</g>)}
</svg>
);
}
function Steam({ className = ""}: { className?: string}) {
return (
<span aria-hidden="true" className={`pointer-events-none absolute z-10 flex gap-5 ${className}`}>
{[0, 1, 2].map((i) => (
<svg key={i} viewBox="0 0 20 44" className="w-4 animate-[steam-rise_1.9s_ease-out_infinite] opacity-0" style={{ animationDelay: `${i * 0.55}s`}}>
<path d="M10 42 Q3 32 10 23 Q17 14 10 3" fill="none" stroke="#256d9b" strokeWidth="4" strokeLinecap="round" opacity="0.55" />
</svg>
))}
</span>
);
}
function Sparkles({ n = 8}: { n?: number}) {
return (
<span aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
{Array.from({ length: n}, (_, i) => (
<span key={i} className="absolute animate-[sparkle-fall_1.5s_ease-in_infinite] text-[22px] font-black leading-none text-[var(--yellow)]"
style={{ left: `${8 + ((i * 37) % 84)}%`, top: "-8%", animationDelay: `${i * 0.17}s`, textShadow: "2px 2px 0 #3a4149" }}>★</span>
))}
</span>
);
}

/* 揚げ色の色見本：色だけでなく文字ラベルと現在位置で伝える */
function FryColorScale({ p, shadeWant }: { p: number; shadeWant?: Shade | null }) {
const zone = fryZone(p);
const label = zone === "raw"? "生": zone === "perfect"? "ちょうどいい": "焦げ"; // aria用
const segs: Array<{ name: string; from: number; to: number; colorP: number }> = [
{ name: "生", from: 0, to: PERFECT_MIN, colorP: 0.2 },
{ name: "ちょうどいい", from: PERFECT_MIN, to: PERFECT_MAX, colorP: 0.66 },
{ name: "焦げ", from: PERFECT_MAX, to: 1, colorP: 0.95 },
];
return (
<div className="mb-2" aria-label={`揚げ色：今は${label}`}>
<div className="relative flex h-8 overflow-hidden rounded-[12px] border-[3px] border-[var(--ink)]">
{segs.map((seg) => (
<span key={seg.name} className="flex items-center justify-center text-[14px] font-black leading-snug"
style={{ width: `${(seg.to - seg.from) * 100}%`, background: karaageColor(seg.colorP), color: seg.name === "焦げ"? "#fffaf0": "#2b2118" }}>
{seg.name}
</span>
))}
{shadeWant && <span aria-hidden="true" className="absolute -top-0.5 -translate-x-1/2 text-[12px] font-black leading-none text-[var(--blue-dark)]"
style={{ left: `${((SHADE_BAND[shadeWant][0] + SHADE_BAND[shadeWant][1]) / 2) * 100}%` }}>▼好み</span>}
<span aria-hidden="true" className="absolute top-0 h-full w-[5px] -translate-x-1/2 bg-[var(--blue-dark)] shadow-[0_0_0_2px_#fffaf0]"
style={{ left: `${Math.max(2, Math.min(98, p * 100))}%` }} />
</div>
</div>
);
}

/* ---------- game state ---------- */
interface Customer {
id: number; name: string; kind: Kind; count: number; pref: Pref; garnish: Garnish;
patienceMs: number; leftMs: number; shadeWant?: Shade | null; closing?: boolean; returning?: boolean;
}
interface Plate {
custId: number; coating: Pref | null; tempScore: number;
fryStartE: number; fryP: number; doubleFried: boolean; secondStartE: number; garnish: Garnish | null;
}
interface Game {
startAt: number; lastNow: number; pausedAt: number | null; pausedTotal: number; lastStepE: number;
customers: Customer[]; selectedId: number; stage: Stage; plate: Plate | null;
nextId: number; spawnAt: number;
sales: number; stars: number; served: number; leftCount: number;
burnt: number; raw: number; perfectPlates: number; maxStreak: number; streak: number;
regularGreat: number; goldenGreat: number; doubleGreat: number;
oil: number; oilChangeUntil: number; oilChanges: number;
regularSpawned: boolean; bigSpawned: boolean; goldenSpawned: boolean; gourmetSpawned: boolean; rushAnnounced: boolean;
regularMemo: Shade | null; regularReturnAt: number; closingSpawned: boolean;
evalResult: (EvalResult & { custName: string; kind: Kind}) | null; evalUntil: number;
speech: string; speechUntil: number; mood: Mood;
}
const NAMES = ["おばちゃん", "学生さん", "会社員", "子ども", "おじさん", "OLさん", "部活帰り", "おばあちゃん"];
const pick = <T,>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)]?? arr[0] as T;

function makeCustomer(g: Game, e: number, force?: Kind): Customer {
const wave = waveAt(e);
const kind: Kind = force?? "normal";
const base: Customer = {
id: g.nextId++, name: pick(NAMES), kind,
count: wave === 1? 3 + Math.floor(Math.random() * 2): 3 + Math.floor(Math.random() * 3),
pref: pick(["kari", "juicy", "spicy"] as Pref[]),
garnish: pick(["lemon", "mayo", "none"] as Garnish[]),
patienceMs: wave === 1? 34_000: wave === 2? 28_000: 20_000,
leftMs: 0,
};
if (kind === "regular") { base.name = "常連のじいちゃん"; base.pref = "kari"; base.garnish = "lemon"; base.count = 5; base.patienceMs = 30_000; base.shadeWant = g.regularMemo;}
if (kind === "big") { base.name = "大口の工事現場"; base.count = 8; base.patienceMs = 30_000;}
if (kind === "golden") { base.name = "金のからあげ注文"; base.pref = "juicy"; base.garnish = "none"; base.count = 4; base.patienceMs = 24_000;}
if (kind === "gourmet") { base.name = "美食家"; base.count = 4; base.patienceMs = 22_000;}
base.leftMs = base.patienceMs;
return base;
}

export function App() {
const queryClient = useQueryClient();
const [phase, setPhase] = useState<Phase>("title");
const [paused, setPaused] = useState(false);
const [, setTick] = useState(0);
const [checkText, setCheckText] = useState("");
const [soundOn, setSoundOn] = useState(() => { try { return localStorage.getItem("karaage-sound")!== "off";} catch { return true;}});
const [localBest, setLocalBest] = useState(() => { try { return Number(localStorage.getItem("karaage-best2")?? 0) || 0;} catch { return 0;}});
const [savedInfo, setSavedInfo] = useState<{ isNewBest: boolean; bestScore: number} | null>(null);
const [saveError, setSaveError] = useState("");
const [displaySales, setDisplaySales] = useState(0);
const [recipes, setRecipes] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem("karaage-recipes2")?? "[]") as string[];} catch { return [];}});
const [newRecipes, setNewRecipes] = useState<string[]>([]);

const gameRef = useRef<Game | null>(null);
const savedRef = useRef(false);
const tapGuardUntilRef = useRef(0);
const gameGenRef = useRef(0);
const pendingSaveRef = useRef<{ args: { score: number; served: number; maxCombo: number; orders: number}; gen: number} | null>(null);
const soundRef = useRef(soundOn); soundRef.current = soundOn;
const audioRef = useRef<AudioContext | null>(null);

const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({})});
const bestScore = Math.max(localBest, bestQuery.data?.best?.score?? 0);
const saveMutation = useMutation({
mutationFn: (args: { score: number; served: number; maxCombo: number; orders: number}) => api.saveScore(args),
onSuccess: (data) => {
if (pendingSaveRef.current?.gen === gameGenRef.current) { setSavedInfo({ isNewBest: data.isNewBest, bestScore: data.bestScore}); setSaveError("");}
queryClient.invalidateQueries({ queryKey: ["best"]});
},
onError: () => { if (pendingSaveRef.current?.gen === gameGenRef.current) setSaveError("記録を保存できなかったよ");},
});
useEffect(() => { window.__karaageSelfTest = runSelfTest;}, []);

function tone(from: number, to: number, dur: number, type: OscillatorType, vol = 0.16, delay = 0) {
if (!soundRef.current) return;
try {
audioRef.current??= new AudioContext();
const ctx = audioRef.current;
if (ctx.state === "suspended") void ctx.resume();
const osc = ctx.createOscillator(); const gain = ctx.createGain();
const t0 = ctx.currentTime + delay;
osc.type = type;
osc.frequency.setValueAtTime(from, t0);
osc.frequency.exponentialRampToValueAtTime(Math.max(40, to), t0 + dur);
gain.gain.setValueAtTime(vol, t0);
gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
osc.connect(gain).connect(ctx.destination); osc.start(t0); osc.stop(t0 + dur);
} catch { /* decoration */}
}
const sfx = {
good: () => { tone(660, 990, 0.14, "sine", 0.2); tone(990, 1320, 0.16, "sine", 0.14, 0.07);},
bad: () => tone(220, 130, 0.28, "sawtooth", 0.1),
order: () => [523, 659, 784].forEach((f, i) => tone(f, f, 0.16, "sine", 0.18, i * 0.09)),
start: () => tone(523, 784, 0.16, "triangle", 0.2),
end: () => [784, 659, 523, 659, 784].forEach((f, i) => tone(f, f, 0.2, "sine", 0.18, i * 0.13)),
sizzle: () => {
if (!soundRef.current) return;
try {
audioRef.current??= new AudioContext();
const ctx = audioRef.current;
if (ctx.state === "suspended") void ctx.resume();
const len = Math.floor(ctx.sampleRate * 0.35);
const buf = ctx.createBuffer(1, len, ctx.sampleRate);
const data = buf.getChannelData(0);
for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
const src = ctx.createBufferSource(); src.buffer = buf;
const filter = ctx.createBiquadFilter(); filter.type = "highpass"; filter.frequency.value = 2400;
const gain = ctx.createGain(); gain.gain.value = 0.22;
src.connect(filter).connect(gain).connect(ctx.destination); src.start();
} catch { /* decoration */}
},
};

function elapsed(g: Game): number {
const now = g.pausedAt?? performance.now();
return now - g.startAt - g.pausedTotal;
}
function syncClock(g: Game) {
const now = performance.now();
const dt = now - g.lastNow;
g.lastNow = now;
if (g.pausedAt!== null) return;
g.pausedTotal += freezeAdjust(dt);
}
function say(g: Game, text: string, mood: Mood, e: number, ms = 2200) {
g.speech = text; g.mood = mood; g.speechUntil = e + ms;
}
function selected(g: Game): Customer | undefined {
return g.customers.find((c) => c.id === g.selectedId)?? g.customers[0];
}
function resetPlate(g: Game) {
g.stage = "coat"; g.plate = null; g.evalResult = null;
const first = g.customers[0];
if (first) g.selectedId = first.id;
}

function startGame() {
gameGenRef.current += 1;
tapGuardUntilRef.current = performance.now() + 350;
const g: Game = {
startAt: performance.now(), lastNow: performance.now(), pausedAt: null, pausedTotal: 0, lastStepE: 0,
customers: [], selectedId: 0, stage: "coat", plate: null, nextId: 1, spawnAt: 0,
sales: 0, stars: 0, served: 0, leftCount: 0, burnt: 0, raw: 0, perfectPlates: 0, maxStreak: 0, streak: 0,
regularGreat: 0, goldenGreat: 0, doubleGreat: 0,
oil: 100, oilChangeUntil: 0, oilChanges: 0,
regularSpawned: false, bigSpawned: false, goldenSpawned: false, gourmetSpawned: false, rushAnnounced: false,
regularMemo: (() => { try { const v = localStorage.getItem("karaage-regular-shade"); return v === "light" || v === "mid" || v === "dark"? v: null;} catch { return null;}})(),
regularReturnAt: 0, closingSpawned: false,
evalResult: null, evalUntil: 0, speech: "", speechUntil: 0, mood: "normal",
};
g.customers.push(makeCustomer(g, 0), makeCustomer(g, 0));
g.selectedId = g.customers[0]?.id?? 0;
say(g, "いらっしゃい！", "happy", 0, 2000);
gameRef.current = g;
savedRef.current = false;
setSavedInfo(null); setNewRecipes([]); setSaveError(""); setDisplaySales(0); setPaused(false);
setPhase("play");
sfx.start();
}

function finishGame(g: Game) {
const earned = recipeIdsFor(g, g.sales);
setRecipes((prev) => {
const merged = Array.from(new Set([...prev,...earned]));
setNewRecipes(earned.filter((id) =>!prev.includes(id)));
try { localStorage.setItem("karaage-recipes2", JSON.stringify(merged));} catch { /* ignore */}
return merged;
});
setPhase("result");
sfx.end();
try {
const prev = Number(localStorage.getItem("karaage-best2")?? 0) || 0;
if (g.sales > prev) { localStorage.setItem("karaage-best2", String(g.sales)); setLocalBest(g.sales);}
} catch { /* server save still runs */}
if (!savedRef.current) {
savedRef.current = true;
const args = { score: g.sales, served: g.served, maxCombo: g.maxStreak, orders: g.served};
pendingSaveRef.current = { args, gen: gameGenRef.current};
saveMutation.mutate(args);
}
}
function retrySave() {
const pending = pendingSaveRef.current;
if (!pending || saveMutation.isPending) return;
setSaveError("");
saveMutation.mutate(pending.args);
}

function stepGame() {
const g = gameRef.current;
if (!g) return;
syncClock(g);
if (g.pausedAt!== null) return;
const e = elapsed(g);
if (e >= GAME_MS) { finishGame(g); return;}
const dt = Math.max(0, e - g.lastStepE);
g.lastStepE = e;

// waves: special customers
const trySpawn = (kind: Kind, label: string) => {
if (g.customers.length < 4) {
const c = makeCustomer(g, e, kind);
g.customers.push(c);
say(g, label, "fever", e, 3000); sfx.order();
return true;
}
return false;
};
if (!g.regularSpawned && e >= 18_000) g.regularSpawned = trySpawn("regular", "常連さん！");
if (!g.bigSpawned && e >= 28_000) g.bigSpawned = trySpawn("big", "大口8個！");
if (!g.goldenSpawned && e >= 36_000) g.goldenSpawned = trySpawn("golden", "金の注文！売上3倍");
if (!g.gourmetSpawned && e >= 46_000) g.gourmetSpawned = trySpawn("gourmet", "美食家！");
if (!g.rushAnnounced && e >= 40_000) { g.rushAnnounced = true; say(g, "ラッシュ！", "fever", e, 2000);}
// 星2以上で帰した常連は、好みメモを持って再来店する（結果が次の判断を変える）
if (g.regularReturnAt > 0 && e >= g.regularReturnAt && g.customers.length < 4) {
const c = makeCustomer(g, e, "regular"); c.returning = true; c.patienceMs = 18_000; c.leftMs = 18_000;
g.customers.push(c); g.regularReturnAt = 0;
say(g, "常連さん、また来た！", "fever", e, 3000); sfx.order();
}
// 終盤の山場：閉店前の大口（間に合えば大チップ、油と残り時間の読み合い）
if (!g.closingSpawned && e >= 47_000 && e <= 50_000 && g.customers.length < 4) {
const c = makeCustomer(g, e, "big");
c.name = "閉店前の大口"; c.count = 10; c.closing = true; c.patienceMs = 13_000; c.leftMs = 13_000;
g.customers.push(c); g.closingSpawned = true;
say(g, "閉店前の大口10個！", "fever", e, 3000); sfx.order();
}

// keep queue filled (2 early, 3 later)
const want = waveAt(e) === 1? 2: 3;
if (g.customers.length < want && e >= g.spawnAt) {
g.customers.push(makeCustomer(g, e));
g.spawnAt = e + 1200;
}
// patience
for (const c of g.customers) c.leftMs -= dt;
const leaving = g.customers.filter((c) => c.leftMs <= 0);
if (leaving.length > 0) {
g.customers = g.customers.filter((c) => c.leftMs > 0);
g.leftCount += leaving.length;
const leftSelected = leaving.some((c) => c.id === g.selectedId);
say(g, "帰っちゃった…", "frustrated", e, 2000);
sfx.bad();
if (leftSelected && g.stage!== "eval") resetPlate(g);
else if (!g.customers.some((c) => c.id === g.selectedId)) {
const first = g.customers[0]; if (first) g.selectedId = first.id;
}
}
// frying progress / auto-burn
if (g.stage === "fry" && g.plate) {
g.plate.fryP = (e - g.plate.fryStartE) / FRY_MS;
if (g.plate.fryP >= 1.08) liftPlate(g, e, true);
}
if (g.stage === "second" && g.plate) {
g.plate.fryP = Math.min(1.15, g.plate.fryP + dt / 1700);
if (g.plate.fryP >= 1.08) liftPlate(g, e, true);
}
if (g.stage === "eval" && e >= g.evalUntil) resetPlate(g);
setTick((t) => t + 1);
}
useEffect(() => {
if (phase!== "play") return;
const id = setInterval(stepGame, 40);
return () => clearInterval(id);
// eslint-disable-next-line react-hooks/exhaustive-deps
}, [phase]);
useEffect(() => {
const pauseNow = () => {
const g = gameRef.current;
if (g && g.pausedAt === null && phase === "play") { g.pausedAt = performance.now(); setPaused(true);}
};
const onVis = () => { if (document.hidden) pauseNow();};
document.addEventListener("visibilitychange", onVis);
window.addEventListener("blur", pauseNow);
window.addEventListener("pagehide", pauseNow);
return () => {
document.removeEventListener("visibilitychange", onVis);
window.removeEventListener("blur", pauseNow);
window.removeEventListener("pagehide", pauseNow);
};
}, [phase]);
useEffect(() => {
if (phase!== "result" ||!gameRef.current) return;
const target = gameRef.current.sales;
const t0 = performance.now();
const id = setInterval(() => {
const t = Math.min(1, (performance.now() - t0) / 800);
setDisplaySales(Math.max(0, Math.round(target * (1 - (1 - t) * (1 - t)))));
if (t >= 1) clearInterval(id);
}, 40);
const deadline = setTimeout(() => setDisplaySales(target), 900);
return () => { clearInterval(id); clearTimeout(deadline);};
}, [phase]);

/* ----- actions ----- */
function guard(): { g: Game; e: number} | null {
const g = gameRef.current;
if (!g || phase!== "play" || g.pausedAt!== null) return null;
if (performance.now() < tapGuardUntilRef.current) return null;
syncClock(g);
const e = elapsed(g);
if (e >= GAME_MS || e < g.oilChangeUntil) return null;
return { g, e};
}
function selectCustomer(id: number) {
const ctx = guard(); if (!ctx) return;
if (ctx.g.stage!== "coat") return;
ctx.g.selectedId = id;
setTick((t) => t + 1);
}
function chooseCoating(coating: Pref) {
const ctx = guard(); if (!ctx) return;
const { g, e} = ctx;
if (g.stage!== "coat") return;
const cust = selected(g); if (!cust) return;
g.selectedId = cust.id;
g.plate = { custId: cust.id, coating, tempScore: 0, fryStartE: 0, fryP: 0, doubleFried: false, secondStartE: 0, garnish: null};
g.stage = "temp";
say(g, coating === cust.pref? "いい衣！": "その衣でいく？", "happy", e, 1200);
setTick((t) => t + 1);
}
function dropInOil() {
const ctx = guard(); if (!ctx) return;
const { g, e} = ctx;
if (g.stage!== "temp" ||!g.plate) return;
g.plate.tempScore = tempScoreAt(needleAt(e), g.oil);
g.plate.fryStartE = e;
g.plate.fryP = 0;
g.stage = "fry";
say(g, g.plate.tempScore >= 16? "ジュワー！": "油温ずれた…", g.plate.tempScore >= 16? "fever": "frustrated", e, 1200);
sfx.sizzle();
setTick((t) => t + 1);
}
function liftPlate(g: Game, e: number, auto = false) {
if (!g.plate) return;
if (g.stage === "fry") {
g.stage = "lifted";
const zone = fryZone(g.plate.fryP);
say(g, auto? "焦げた！": zone === "perfect"? "いい色！": zone === "raw"? "まだ生…": "焦げ気味…", zone === "perfect"? "happy": "frustrated", e, 1600);
} else if (g.stage === "second") {
g.stage = "garnish";
say(g, auto? "揚げすぎた！": "カリッと！", auto? "frustrated": "fever", e, 1400);
}
sfx.sizzle();
}
function tapLift() {
const ctx = guard(); if (!ctx) return;
const { g, e} = ctx;
if (!g.plate) return;
if (g.stage === "fry") g.plate.fryP = (e - g.plate.fryStartE) / FRY_MS;
if (g.stage === "fry" || g.stage === "second") { liftPlate(g, e); setTick((t) => t + 1);}
}
function chooseSecond() {
const ctx = guard(); if (!ctx) return;
const { g, e} = ctx;
if (g.stage!== "lifted" ||!g.plate) return;
g.plate.doubleFried = true;
g.plate.secondStartE = e;
g.stage = "second";
say(g, "二度揚げ！", "fever", e, 1200);
sfx.sizzle();
setTick((t) => t + 1);
}
function choosePlating() {
const ctx = guard(); if (!ctx) return;
if (ctx.g.stage!== "lifted") return;
ctx.g.stage = "garnish";
say(ctx.g, "付け合わせは？", "happy", ctx.e, 1200);
setTick((t) => t + 1);
}
function serve(garnish: Garnish) {
const ctx = guard(); if (!ctx) return;
const { g, e} = ctx;
if (g.stage!== "garnish" ||!g.plate ||!g.plate.coating) return;
const cust = g.customers.find((c) => c.id === g.plate?.custId);
if (!cust) { resetPlate(g); setTick((t) => t + 1); return;}
g.plate.garnish = garnish;
const result = evaluatePlate({
pref: cust.pref, coating: g.plate.coating, garnishWant: cust.garnish, garnish,
tempScore: g.plate.tempScore, fryP: g.plate.fryP, doubleFried: g.plate.doubleFried,
patienceRatio: Math.max(0, cust.leftMs / cust.patienceMs), count: cust.count, kind: cust.kind,
shadeWant: cust.shadeWant?? null, closing: cust.closing?? false,
});
g.sales += result.yen;
g.stars += result.stars;
g.served += 1;
if (fryZone(g.plate.fryP) === "burnt" || g.plate.fryP > 0.95) g.burnt += 1;
if (fryZone(g.plate.fryP) === "raw") g.raw += 1;
if (result.stars === 3) {
g.perfectPlates += 1; g.streak += 1; g.maxStreak = Math.max(g.maxStreak, g.streak);
if (cust.kind === "regular") g.regularGreat += 1;
if (cust.kind === "golden") g.goldenGreat += 1;
if (g.plate.doubleFried) g.doubleGreat += 1;
sfx.order();
} else { g.streak = 0; if (result.stars === 1) sfx.bad(); else sfx.good();}
if (cust.kind === "regular") {
// 今回の揚げ色を好みとして覚える。次回注文票にメモが残る
g.regularMemo = shadeOf(g.plate.fryP);
try { localStorage.setItem("karaage-regular-shade", g.regularMemo);} catch { /* ignore */}
if (result.stars >= 2 && !cust.returning && e < 40_000) g.regularReturnAt = Math.max(e + 12_000, 42_000);
}
g.oil = Math.max(0, g.oil - 11);
g.customers = g.customers.filter((c) => c.id!== cust.id);
g.evalResult = {...result, custName: cust.name, kind: cust.kind};
g.evalUntil = e + EVAL_MS;
g.stage = "eval";
say(g, result.stars === 3? "星3！": result.stars === 2? "星2": "星1…", result.stars === 3? "fever": result.stars === 2? "happy": "frustrated", e, EVAL_MS);
try { navigator.vibrate?.(result.stars === 3? 25: 12);} catch { /* no haptics */}
setTick((t) => t + 1);
}
function nextCustomer() {
const ctx = guard(); if (!ctx) return;
if (ctx.g.stage === "eval") { resetPlate(ctx.g); setTick((t) => t + 1);}
}
function changeOil() {
const g = gameRef.current;
if (!g || phase!== "play" || g.pausedAt!== null) return;
syncClock(g);
const e = elapsed(g);
if (g.stage!== "coat" || e < g.oilChangeUntil || g.oil > 80) return;
g.oil = 100; g.oilChanges += 1; g.oilChangeUntil = e + OIL_CHANGE_MS;
say(g, "油かえ中…", "happy", e, OIL_CHANGE_MS);
sfx.sizzle();
setTick((t) => t + 1);
}
function togglePause() {
const g = gameRef.current; if (!g) return;
if (g.pausedAt === null) { g.pausedAt = performance.now(); setPaused(true);}
else {
g.pausedTotal += performance.now() - g.pausedAt;
g.pausedAt = null; tapGuardUntilRef.current = performance.now() + 350; g.lastNow = performance.now();
setPaused(false);
}
setTick((t) => t + 1);
}
function toggleSound() {
setSoundOn((on) => { try { localStorage.setItem("karaage-sound", on? "off": "on");} catch { /* ignore */} return!on;});
}
function runCheck() {
const r = runSelfTest();
setCheckText(r.failures.length === 0? `うごきチェック ${r.pass}/${r.total} 問題なし`: `チェックで問題：${r.failures.join("、")}`);
}

const g = gameRef.current;
if (g && phase === "play") syncClock(g);
const e = g? Math.min(GAME_MS, elapsed(g)): 0;

return (
<OneScreen maxWidth="430px" className="bg-[var(--paper)] text-[var(--ink)]">
{phase === "title" && (
<TitleScreen bestScore={bestScore} recipes={recipes} soundOn={soundOn} checkText={checkText}
onStart={startGame} onToggleSound={toggleSound} onCheck={runCheck} />
)}
{phase === "play" && g && (
<PlayScreen g={g} e={e} paused={paused} soundOn={soundOn}
onSelect={selectCustomer} onCoating={chooseCoating} onDrop={dropInOil} onLift={tapLift}
onSecond={chooseSecond} onPlating={choosePlating} onServe={serve} onNext={nextCustomer}
onChangeOil={changeOil} onPause={togglePause} onToggleSound={toggleSound}
onQuit={() => setPhase("title")} />
)}
{phase === "result" && g && (
<ResultScreen g={g} recipes={recipes} newRecipes={newRecipes} displaySales={displaySales}
bestScore={Math.max(bestScore, savedInfo?.bestScore?? 0, g.sales)}
isNewBest={savedInfo?.isNewBest?? false} saveError={saveError} saving={saveMutation.isPending}
onRetrySave={retrySave} onRetry={startGame} onTitle={() => setPhase("title")} />
)}
</OneScreen>
);
}

/* ---------- title ---------- */
function TitleScreen(props: {
bestScore: number; recipes: string[]; soundOn: boolean; checkText: string;
onStart: () => void; onToggleSound: () => void; onCheck: () => void;
}) {
return (
<>
<Noren className="px-3 pt-3" />
<OneScreen.Fill scroll className="flex flex-col items-center justify-start overflow-y-auto px-4 pt-4">
<p className="text-[14px] font-black text-[var(--blue-dark)]">あおまる商店街のからあげ屋</p>
<h1 className="mt-2 text-center text-[32px] font-black leading-snug">からあげ<span className="text-[var(--blue-dark)]">あげる</span></h1>
<p className="mt-2 text-center text-[22px] font-black leading-snug">注文どおりに揚げて<br /><span className="border-b-4 border-[var(--yellow)] px-1">客の評価をもらう</span></p>
<div className="relative mt-4 w-full max-w-[358px] shrink-0 overflow-hidden">
<StreetScene className="h-full" />
<div className="relative flex items-end justify-center gap-2 px-4 pb-6 pt-4">
<Bird mood="happy" className="h-[92px] w-[88px] animate-[hop_1.6s_ease-in-out_infinite]" />
<Karaage color={karaageColor(0.66)} className="w-24 [filter:drop-shadow(0_6px_0_rgba(58,65,73,0.2))]" />
</div>
</div>
<div className="mt-5 grid w-full max-w-[358px] shrink-0 grid-cols-[1fr_auto_1fr_auto_1fr] items-start gap-1" aria-label="あそびかた3手順">
<div className="text-center">
<div aria-hidden="true" className="relative mx-auto flex h-[76px] w-[76px] -rotate-2 flex-col items-center justify-center rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--paper)] shadow-[0_3px_0_#3a4149]">
<span className="absolute -top-2 left-1/2 h-4 w-4 -translate-x-1/2 rounded-full border-2 border-[var(--ink)] bg-[var(--yellow)]" />
<span className="text-[17px] font-black leading-snug">4個</span>
<span className="text-[12px] font-black leading-snug">カリカリ</span>
<span className="text-[12px] font-bold leading-snug">レモン</span>
</div>
<p className="mt-2 text-[14px] font-black leading-snug">1 注文</p>
</div>
<span aria-hidden="true" className="pt-7 text-[22px] font-black text-[var(--blue-dark)]">→</span>
<div className="text-center">
<div aria-hidden="true" className="relative mx-auto flex h-[76px] w-[76px] items-center justify-center">
<span className="absolute bottom-1 h-[46px] w-[76px] rounded-[50%] border-[3px] border-[var(--ink)] bg-[#f2dfae] shadow-[inset_0_-6px_0_#f6b73c,inset_0_5px_0_rgba(255,250,240,0.7)]" />
<Karaage color={karaageColor(0.35)} className="relative w-14 [filter:drop-shadow(0_4px_0_rgba(58,65,73,0.22))]" />
</div>
<p className="mt-2 text-[14px] font-black leading-snug">2 揚げる</p>
</div>
<span aria-hidden="true" className="pt-7 text-[22px] font-black text-[var(--blue-dark)]">→</span>
<div className="text-center">
<div aria-hidden="true" className="relative mx-auto flex h-[76px] w-[76px] items-end justify-center">
<span className="absolute bottom-1 h-[34px] w-[76px] rounded-[50%] border-[3px] border-[var(--blue-dark)] bg-[var(--paper)]" />
<Karaage color={karaageColor(0.66)} className="relative mb-3 w-14 [filter:drop-shadow(0_4px_0_rgba(58,65,73,0.22))]" />
</div>
<p className="mt-2 text-[14px] font-black leading-snug">3 いい色で出す</p>
</div>
</div>
<div className="mt-4 flex shrink-0 items-end gap-4" aria-label="揚げ色の見本">
{[{ p: 0.15, label: "生" }, { p: 0.66, label: "ちょうどいい" }, { p: 0.95, label: "焦げ" }].map((k, i) => (
<div key={k.label} className="text-center">
<Karaage seed={i} color={karaageColor(k.p)} className="mx-auto w-14 [filter:drop-shadow(0_5px_0_rgba(58,65,73,0.2))]" />
<p className="mt-1 text-[14px] font-black leading-snug">{k.label}</p>
</div>
))}
</div>
<p className="mt-3 text-center text-[12px] font-bold text-[var(--dim)]">60秒 ・ 星1〜3</p>
{props.bestScore > 0 && (
<p className="mt-3 text-[14px] font-black">ベスト売上 {props.bestScore.toLocaleString()}円</p>
)}
<p className="mt-3 text-[12px] font-bold text-[var(--dim)]">レシピ {props.recipes.length}/{RECIPES.length}</p>
</OneScreen.Fill>
<div className="px-4 pb-4">
<button type="button" onClick={props.onStart}
className="w-full rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--blue-dark)] py-3 text-[22px] font-black text-[var(--paper)] shadow-[0_4px_0_#3a4149] transition-transform active:translate-y-1 active:shadow-none">
開店する
</button>
<div className="mt-2 flex items-center justify-between">
<button type="button" onClick={props.onToggleSound} aria-label={props.soundOn? "音を消す": "音を出す"}
className="min-h-11 whitespace-nowrap px-2 text-[14px] font-bold">音 {props.soundOn? "あり": "なし"}</button>
<span className="text-[12px] font-bold" role="status">{props.checkText}</span>
<button type="button" onClick={props.onCheck} className="min-h-11 whitespace-nowrap px-2 text-[14px] font-bold">うごきチェック</button>
</div>
</div>
</>
);
}

/* ---------- play ---------- */
function PlayScreen(props: {
g: Game; e: number; paused: boolean; soundOn: boolean;
onSelect: (id: number) => void; onCoating: (c: Pref) => void; onDrop: () => void; onLift: () => void;
onSecond: () => void; onPlating: () => void; onServe: (g: Garnish) => void; onNext: () => void;
onChangeOil: () => void; onPause: () => void; onToggleSound: () => void; onQuit: () => void;
}) {
const { g, e} = props;
const timeLeft = Math.ceil((GAME_MS - e) / 1000);
const cust = g.customers.find((c) => c.id === g.selectedId)?? g.customers[0];
const speaking = e < g.speechUntil;
const needle = needleAt(e);
const half = tempHalfWidth(g.oil);
const fryP = g.plate?.fryP?? 0;
const inTempZone = Math.abs(needle - TEMP_CENTER) <= half;
// 鍋の中では劣化した油で濃く見える。案内も見た目基準にして、真実は泡で読む
const inOil = g.stage === "fry" || g.stage === "second";
const dispP = inOil? displayFryP(fryP, g.oil): fryP;
const zoneDisp = fryZone(dispP);
const oilMurky = g.oil < 45;
const compactTickets = g.customers.length >= 4;
const nextText: Record<Stage, string> = {
coat: "衣を選ぼう",
temp: inTempZone? "いま適温！": "適温まで待とう",
fry: zoneDisp === "raw"? (oilMurky? "泡を見て待とう": "色を見て待とう"): zoneDisp === "perfect"? "いま引き上げる！": "焦げ！引き上げる",
lifted: "盛る？二度揚げ？",
second: zoneDisp === "perfect"? "いま引き上げる！": zoneDisp === "burnt"? "焦げ！引き上げる": "焦げる前に",
garnish: "付け合わせは？",
eval: "次の客へ",
};

return (
<>
<div className="px-4 pt-3">
<div className="flex items-center gap-3">
<p className="leading-none"><span className={`text-[32px] font-black leading-none ${timeLeft <= 10? "text-[var(--blue-dark)]": ""}`}>{timeLeft}</span><span className="ml-0.5 text-[14px] font-black">秒</span></p>
<p className="flex-1 whitespace-nowrap leading-none"><span className="text-[32px] font-black leading-none">{g.sales.toLocaleString()}</span><span className="ml-0.5 text-[14px] font-black">円</span></p>
<p className="leading-none" aria-label={`星合計 ${g.stars}`}><span className="text-[14px] font-black leading-none"><span className="text-[var(--yellow)]">★</span>{g.stars}</span></p>
<button type="button" onClick={props.onToggleSound} aria-label={props.soundOn? "音を消す": "音を出す"}
className={`flex h-11 w-10 items-center justify-center text-[14px] font-black ${props.soundOn? "": "text-[var(--dim)] line-through"}`}>
音
</button>
<button type="button" onClick={props.onPause} aria-label="一時停止"
className="flex h-11 w-10 items-center justify-center">
<svg viewBox="0 0 24 24" className="w-5" aria-hidden="true">
<rect x="5" y="4" width="5" height="16" rx="2" fill="#2b2118" />
<rect x="14" y="4" width="5" height="16" rx="2" fill="#2b2118" />
</svg>
</button>
</div>
<div className="mt-2 h-2 overflow-hidden rounded-[12px] bg-[#e7ddce]" aria-hidden="true">
<div className={`h-full ${timeLeft <= 10? "bg-[var(--ink)]": "bg-[var(--blue)]"}`} style={{ width: `${Math.max(0, 100 - (e / GAME_MS) * 100)}%`}} />
</div>
</div>

{/* customer tickets */}
<div className="flex gap-2 px-4 pt-2" role="group" aria-label="注文票">
{g.customers.length === 0 && <p className="flex-1 py-3 text-center text-[14px] font-black">客が来るのを待ってる…</p>}
{g.customers.map((c, ci) => {
const ratio = Math.max(0, c.leftMs / c.patienceMs);
const active = cust?.id === c.id && g.stage!== "eval";
return (
<button key={c.id} type="button" onClick={() => props.onSelect(c.id)}
aria-label={`注文票 ${c.name} ${c.count}個 ${PREF_LABEL[c.pref]} ${GARNISH_LABEL[c.garnish]}`}
className={`relative min-h-[88px] min-w-0 flex-1 rounded-[12px] bg-[var(--paper)] px-2 py-2 text-left transition-transform ${ci % 2? "rotate-[0.8deg]": "-rotate-[0.8deg]"} ${active? "-translate-y-1 border-[3px] border-[var(--blue-dark)] shadow-[0_5px_0_#3a4149]": "border-[3px] border-[#b3a58f] bg-[#f4eee1] text-[var(--dim)] shadow-[0_2px_0_rgba(58,65,73,0.3)]"}`}>
{!active && <span aria-hidden="true" className="absolute -top-1.5 left-1/2 h-3.5 w-3.5 -translate-x-1/2 rounded-full border-2 border-[var(--ink)] bg-[var(--yellow)] shadow-[0_2px_0_rgba(58,65,73,0.35)]"><span className="absolute left-[3px] top-[2px] h-1 w-1 rounded-full bg-[var(--paper)]" /></span>}

<span className="flex items-center gap-1">
{!compactTickets && <Face face={ratio < 0.25? "bad": "wait"} kind={c.kind} className="w-6 shrink-0" />}
<span className="min-w-0 truncate text-[12px] font-black leading-snug">{c.name}</span>
</span>
<span className={`mt-1 flex whitespace-nowrap leading-snug ${compactTickets? "flex-col items-start": "flex-nowrap items-baseline gap-x-1"}`}>
<span className={`${compactTickets? "text-[17px]": "text-[22px]"} font-black leading-none`}>{c.count}個</span>
<span className={`${compactTickets? "text-[12px]": "text-[14px]"} font-black`}>{PREF_LABEL[c.pref]}</span>
</span>
<span className={`block whitespace-nowrap font-bold leading-snug ${compactTickets? "text-[12px]": "text-[14px]"}`}>{c.garnish === "none"? "なし": GARNISH_LABEL[c.garnish]}</span>
{c.shadeWant && <span className="mt-0.5 flex items-center gap-1 whitespace-nowrap text-[12px] font-black leading-snug">
<span aria-hidden="true" className="inline-block h-3 w-3 rounded-full border-2 border-[var(--ink)]" style={{ background: karaageColor((SHADE_BAND[c.shadeWant][0] + SHADE_BAND[c.shadeWant][1]) / 2) }} />
好み：{SHADE_LABEL[c.shadeWant]}{c.returning? "・また来た": ""}
</span>}
{c.closing && <span className="mt-0.5 block whitespace-nowrap text-[12px] font-black leading-snug">大チップ！</span>}
{ratio < 0.25 && <span className="mt-1 block whitespace-nowrap text-[12px] font-black leading-snug">帰りそう！</span>}
<span className="mt-0.5 block h-2.5 overflow-hidden rounded-[12px] bg-[#e7ddce]" aria-label={`待てる時間 ${Math.round(ratio * 100)}`}>
<span className={`block h-full ${ratio < 0.25? "bg-[var(--ink)]": "bg-[var(--blue)]"}`} style={{ width: `${ratio * 100}%`}} />
</span>
</button>
);
})}
</div>

{/* 今の工程・注文・つぎにやること（常時大きく） */}
<div className="px-4 pt-3">
<div className="flex items-center gap-1" aria-label="工程">
{[{ n: 1, label: "衣" }, { n: 2, label: "揚げる" }, { n: 3, label: "出す" }].map((st, i) => {
const cur = g.stage === "coat"? 1: g.stage === "garnish" || g.stage === "eval"? 3: 2;
return (
<span key={st.n} className="flex flex-1 items-center gap-1">
<span className={`flex-1 whitespace-nowrap rounded-[12px] border-[3px] px-1 py-1 text-center text-[14px] font-black leading-snug ${st.n === cur? "border-[var(--ink)] bg-[var(--blue-dark)] text-[var(--paper)] shadow-[0_3px_0_#3a4149]": "border-[#b3a58f] bg-[#f4eee1] text-[var(--dim)]"}`}>
{st.n} {st.label}
</span>
{i < 2 && <span aria-hidden="true" className="text-[14px] font-black text-[var(--blue-dark)]">→</span>}
</span>
);
})}
</div>
<div className="mt-2 flex items-center gap-2">
<p className="min-w-0 flex-1 text-[17px] font-black leading-snug" role="status">
{speaking? g.speech: nextText[g.stage]}
</p>
</div>
</div>

{/* pot / plate */}
<OneScreen.Fill className="px-4 py-2">
<div onContextMenu={(ev) => ev.preventDefault()}
className="relative flex h-full touch-none select-none flex-col items-center justify-center overflow-hidden rounded-[12px]">
<StreetScene className="h-[344px]" counter={false} />
<Noren className="absolute inset-x-4 top-0 z-[5]" />
<span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-[72px] bg-[#e8dcc4] opacity-70">
<span className="absolute inset-x-0 top-0 h-[8px] bg-[#efe4cd]" />

<span className="absolute inset-x-0 top-[36px] h-[2px] bg-[#d8c6ab]" />


</span>
{g.stage !== "eval" && (<>
<span aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 h-[150px] w-[320px] max-w-[92%] -translate-x-1/2 -translate-y-[38%] rounded-[50%] bg-[#c9c0ae]" />
<span aria-hidden="true" className={`pointer-events-none absolute left-1/2 top-1/2 h-[160px] w-[330px] max-w-[94%] -translate-x-1/2 -translate-y-[58%] overflow-hidden rounded-[50%] shadow-[inset_0_-12px_0_rgba(246,183,60,0.5),inset_0_8px_0_rgba(255,250,240,0.65)] ${(g.stage === "fry" || g.stage === "second" || g.stage === "temp")? "border-[3px] border-[var(--ink)] bg-[#f2dfae]": "border-[3px] border-[var(--blue-dark)] bg-[var(--paper)]"}`}>
<span className="absolute inset-[10px] rounded-[50%] border-[3px] border-[#e3c98f]" />
{(g.stage === "fry" || g.stage === "second" || g.stage === "temp") && [0, 1, 2, 3, 4, 5, 6, 7].map((b) => (
<span key={b} className="absolute rounded-full border-2 border-[var(--yellow)] bg-[var(--paper)] opacity-0"
style={{ width: (10 + (b % 4) * 4) * bubbleScale(fryP), height: (10 + (b % 4) * 4) * bubbleScale(fryP), left: `${12 + b * 10}%`, top: `${58 + (b % 3) * 9}%`, animation: `bubble-rise ${(g.oil < 35? 0.55: 1.1) / bubbleScale(fryP)}s ease-in ${b * 0.16}s infinite`}} />
))}
{g.oil < 35 && (g.stage === "fry" || g.stage === "second" || g.stage === "temp") && [0, 1, 2, 3, 4].map((b) => (
<span key={`d${b}`} className="absolute h-2 w-2 rounded-full bg-[#6a5747]" style={{ left: `${18 + b * 16}%`, top: `${30 + (b % 2) * 34}%`}} />
))}
</span>
</>)}
{(g.stage === "fry" || g.stage === "second" || g.stage === "lifted") && <Steam className="left-1/2 top-[6%] -translate-x-1/2" />}
{e < g.oilChangeUntil && (
<p className="absolute z-20 text-[22px] font-black">油かえ中…</p>
)}
{g.stage === "eval" && g.evalResult? (
<div className="relative z-10 flex flex-col items-center px-4 text-center" role="status">
{g.evalResult.stars === 3 && <Sparkles n={10} />}
{g.evalResult.stars >= 2 && <Steam className="left-1/2 top-[-14%] -translate-x-1/2" />}
<span className="relative">
<Face face={g.evalResult.face} kind={g.evalResult.kind} className={`w-[60px] ${g.evalResult.stars === 3? "animate-[hop_0.7s_ease-in-out_infinite]": ""}`} />
<span aria-hidden="true" className="absolute -bottom-1 left-1/2 h-2.5 w-14 -translate-x-1/2 rounded-[50%] bg-[#d9d2c4]" />
</span>
<Stars n={g.evalResult.stars} />
<p className="mt-2 text-[22px] font-black leading-snug">「{g.evalResult.comment}」</p>
<p className="mt-1 -rotate-2 text-[22px] font-black underline decoration-[var(--yellow)] decoration-4 underline-offset-4">
+{g.evalResult.yen.toLocaleString()}円{g.evalResult.tip > 0? ` +チップ${g.evalResult.tip}`: ""}
</p>
<ul className="mt-2 flex gap-3 text-left" aria-label="評価の理由">
{g.evalResult.reasons.map((r) => (
<li key={r} className={`text-[14px] leading-snug ${r.startsWith("✕")? "font-black": "font-bold"}`}>{r}</li>
))}
</ul>
</div>
): (
<>
<div className="relative z-10 flex max-w-[320px] flex-wrap items-center justify-center gap-1 px-3">
{Array.from({ length: cust?.count?? 4}, (_, i) => (
<span key={i} className={`block animate-[bob_1.3s_ease-in-out_infinite] ${(cust?.count?? 4) <= 4? "w-[96px] [@media(max-height:720px)]:w-[68px]": (cust?.count?? 4) <= 6? "w-[80px] [@media(max-height:720px)]:w-[60px]": "w-[72px] [@media(max-height:720px)]:w-[54px]"}`}
style={{ ["--tilt" as string]: `${(i * 7) % 13 - 6}deg`, animationDelay: `${i * 0.12}s`}}>
<Karaage seed={i} color={karaageColor(g.stage === "coat" || g.stage === "temp"? 0.08: dispP)} className="w-full [filter:drop-shadow(0_6px_0_rgba(58,65,73,0.24))]" />
</span>
))}
</div>
</>
)}
</div>
</OneScreen.Fill>

{/* stage controls */}
<div className="px-4 pb-3">
{(g.stage === "fry" || g.stage === "second" || g.stage === "lifted" || g.stage === "garnish") && <FryColorScale p={dispP} shadeWant={cust?.shadeWant?? null} />}
{inOil && oilMurky && <p className="mb-2 text-center text-[12px] font-black">油が濃い…色は濃く見える。泡で読もう</p>}
{g.stage === "coat" && (
<>
<div className="flex gap-2">
{COATING.map((c) => (
<button key={c.id} type="button" onClick={() => props.onCoating(c.id)} disabled={!cust}
aria-label={`衣 ${c.name} ${c.desc}`}
className="min-h-[62px] flex-1 rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--blue-dark)] px-1 py-2 font-black leading-snug text-[var(--paper)] shadow-[0_4px_0_#3a4149] active:translate-y-1 active:shadow-none disabled:border-[#b3a58f] disabled:bg-[#f4eee1] disabled:text-[var(--dim)] disabled:shadow-none">
<span className="block whitespace-nowrap text-[17px]">{c.name}</span>
<span className="block text-[14px] font-bold">{c.desc}</span>
</button>
))}
</div>
<div className="mt-2 flex items-center gap-2">
<span className="whitespace-nowrap text-[12px] font-black text-[var(--dim)]">油</span>
<div className="h-2 flex-1 overflow-hidden rounded-full bg-[#e7ddce]" aria-label={`油のきれいさ ${Math.round(g.oil)}`}>
<div className={`h-full ${g.oil < 35? "bg-[var(--ink)]": "bg-[var(--blue)]"}`} style={{ width: `${g.oil}%`}} />
</div>
{g.oil < 35? <span className="text-[12px] font-black">適温が狭い・色が濃く見える</span>: g.oil < 60 && <span className="text-[12px] font-black">色が濃く見える</span>}
<button type="button" onClick={props.onChangeOil} disabled={g.oil > 80 || e < g.oilChangeUntil}
className="min-h-11 rounded-[12px] border-2 border-[var(--ink)] bg-[var(--paper)] px-3 text-[14px] font-black disabled:border-[#b3a58f] disabled:bg-[#f4eee1] disabled:text-[var(--dim)] disabled:shadow-none">
油かえ
</button>
</div>
</>
)}
{g.stage === "temp" && (
<>
<div className="relative h-9 overflow-hidden rounded-[12px] border-2 border-[var(--ink)] bg-[var(--paper)]" aria-label="油温ゲージ">
<div className="absolute inset-y-0 border-x-[3px] border-[var(--blue-dark)] bg-[#bcd8e8]" style={{ left: `${TEMP_CENTER - half}%`, width: `${half * 2}%`}} />
<div className="absolute inset-y-0 w-2 -translate-x-1/2 bg-[var(--ink)]" style={{ left: `${needle}%`}} />
<span className="absolute inset-y-0 left-2 flex items-center text-[14px] font-black">低い</span>
<span className="absolute inset-y-0 flex -translate-x-1/2 items-center text-[14px] font-black text-[var(--ink)]" style={{ left: `${TEMP_CENTER}%` }}>適温</span>
<span className="absolute inset-y-0 right-2 flex items-center text-[14px] font-black">高い</span>
</div>
<button type="button" onClick={props.onDrop} aria-label="油に入れる"
className={`mt-2 w-full rounded-[12px] border-[3px] border-[var(--ink)] py-3 text-[22px] font-black leading-snug shadow-[0_4px_0_#3a4149] active:translate-y-1 active:shadow-none ${inTempZone? "animate-[now-pulse_0.7s_ease-in-out_infinite] bg-[var(--blue-dark)] text-[var(--paper)]": "bg-[var(--paper)] text-[var(--ink)]"}`}>
{inTempZone? "いま！入れる！": "油に入れる"}

</button>
</>
)}
{(g.stage === "fry" || g.stage === "second") && (
<button type="button" onClick={props.onLift} aria-label="引き上げる"
className={`w-full rounded-[12px] border-[3px] border-[var(--ink)] py-3 text-[22px] font-black leading-snug shadow-[0_4px_0_#3a4149] active:translate-y-1 active:shadow-none ${zoneDisp === "raw"? "bg-[var(--paper)] text-[var(--ink)]": "animate-[now-pulse_0.7s_ease-in-out_infinite] bg-[var(--blue-dark)] text-[var(--paper)]"}`}>
{zoneDisp === "perfect"? "いま！引き上げる！": zoneDisp === "burnt"? "すぐ引き上げる！": "引き上げる"}

</button>
)}
{g.stage === "lifted" && (
<div className="flex gap-2">
<button type="button" onClick={props.onPlating}
className="min-h-[62px] flex-[1.4] rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--blue-dark)] px-2 text-[17px] font-black leading-snug text-[var(--paper)] shadow-[0_4px_0_#3a4149] active:translate-y-1 active:shadow-none">
そのまま盛る
</button>
<button type="button" onClick={props.onSecond}
className="min-h-[62px] flex-1 rounded-[12px] border-2 border-[var(--ink)] bg-[var(--paper)] px-2 text-[17px] font-black leading-snug shadow-[0_3px_0_#3a4149] active:translate-y-1 active:shadow-none">
二度揚げ
</button>
</div>
)}
{g.stage === "garnish" && (
<div className="flex gap-2">
{(["lemon", "mayo", "none"] as Garnish[]).map((gn) => (
<button key={gn} type="button" onClick={() => props.onServe(gn)}
aria-label={`盛り付け ${GARNISH_LABEL[gn]}で提供`}
className="min-h-[62px] flex-1 rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--blue-dark)] px-1 py-2 font-black leading-snug text-[var(--paper)] shadow-[0_4px_0_#3a4149] active:translate-y-1 active:shadow-none text-[17px]">
{gn === "none"? "なし": GARNISH_LABEL[gn]}

</button>
))}
</div>
)}
{g.stage === "eval" && (
<button type="button" onClick={props.onNext}
className="w-full rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--blue-dark)] py-3 text-[22px] font-black text-[var(--paper)] shadow-[0_4px_0_#3a4149] active:translate-y-1 active:shadow-none">
次の客へ
</button>
)}
</div>

{props.paused && (
<div className="fixed inset-0 z-30 flex items-center justify-center bg-[#3a4149]/60 px-4">
<div className="w-full max-w-[320px] rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--paper)] p-4 text-center">
<Bird mood="normal" className="mx-auto h-[82px] w-20" />
<p className="mt-2 text-[22px] font-black">ひとやすみ</p>
<button type="button" onClick={props.onPause}
className="mt-4 w-full rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--blue-dark)] py-3 text-[22px] font-black text-[var(--paper)] shadow-[0_4px_0_#3a4149] active:translate-y-1 active:shadow-none">
つづける
</button>
<button type="button" onClick={props.onQuit}
className="mt-2 w-full rounded-[12px] border-2 border-[var(--ink)] bg-[var(--paper)] py-3 text-[17px] font-black">
やめてタイトルへ
</button>
</div>
</div>
)}
</>
);
}

/* ---------- result ---------- */
function ResultScreen(props: {
g: Game; recipes: string[]; newRecipes: string[]; displaySales: number; bestScore: number;
isNewBest: boolean; saveError: string; saving: boolean;
onRetrySave: () => void; onRetry: () => void; onTitle: () => void;
}) {
const { g} = props;
const rank = rankFor(g.sales);
const [copied, setCopied] = useState(false);
const title = failureTitle(g, g.sales);
const gap = nextShopGap(g.sales);
const stats: Array<[string, string]> = [
["星合計", `★${g.stars}`], ["提供した皿", `${g.served}皿`], ["星3の皿", `${g.perfectPlates}皿`],
["焦げ", `${g.burnt}皿`], ["生", `${g.raw}皿`], ["帰った客", `${g.leftCount}人`],
];
const challenge = `あおまる商店街で売上${g.sales.toLocaleString()}円・星合計★${g.stars}・${shopRank(g.sales)}（${rank}ランク「${title}」）。注文どおりに揚げて超えられる？`;
async function copyChallenge() {
try { await navigator.clipboard.writeText(challenge); setCopied(true);}
catch {
const ta = document.createElement("textarea");
ta.value = challenge; document.body.appendChild(ta); ta.select();
try { document.execCommand("copy"); setCopied(true);} catch { setCopied(false);}
ta.remove();
}
}
return (
<>
<Noren className="px-3 pt-3" />
<OneScreen.Fill scroll className="flex flex-col items-center justify-start overflow-y-auto px-4 pt-3">
<h2 className="text-[22px] font-black">閉店！おつかれさま</h2>
<div className="relative mt-2 w-full max-w-[358px] overflow-hidden">
<StreetScene className="h-full" />
{(rank === "S" || rank === "A") && <Sparkles n={8} />}
<div className="relative flex justify-center pb-8 pt-4">
<span className="relative">

<Bird mood={g.burnt >= 3? "frustrated": rank === "S" || rank === "A"? "fever": rank === "D"? "sad": "happy"}
className={`h-[82px] w-20 ${rank === "S" || rank === "A"? "animate-[hop_1.2s_ease-in-out_infinite]": ""}`} />
<div aria-label={`ランク ${rank}`}
className="absolute -right-16 top-0 flex h-16 w-16 animate-[stamp-in_0.45s_ease-out] items-center justify-center rounded-full border-[3px] border-[var(--blue-dark)] bg-[var(--paper)]">
<span className="text-[32px] font-black leading-none text-[var(--blue-dark)]">{rank}</span>
</div>
<span aria-hidden="true" className="absolute -bottom-1 left-1/2 h-3 w-16 -translate-x-1/2 rounded-[50%] bg-[#d9d2c4]" />
</span>
</div>
</div>
<p className="mt-2 text-center text-[14px] font-black">{shopRank(g.sales)} ・ {title}</p>
<p className="mt-3 text-[32px] font-black leading-none">
{props.displaySales.toLocaleString()}<span className="ml-1 text-[17px]">円</span>
</p>
{props.isNewBest && g.sales > 0? (
<p className="mt-2 border-b-4 border-[var(--yellow)] px-1 text-[14px] font-black">ベスト更新！</p>
): (
<p className="mt-2 text-[14px] font-bold">ベスト売上 {props.bestScore.toLocaleString()}円</p>
)}
<p className="mt-1 text-center text-[14px] font-black">
{gap? `あと${gap.gap.toLocaleString()}円で${gap.rank}`: "最高ランク！"}
</p>
{props.newRecipes.length > 0 && (
<p role="status" className="mt-2 text-[14px] font-black text-[var(--blue-dark)]">
新レシピ！{props.newRecipes.map((id) => RECIPES.find((r) => r.id === id)?.name?? id).join("・")}
</p>
)}
{props.saving &&!props.saveError && <p role="status" className="mt-1 text-[12px] font-bold">きろくを保存中…</p>}
{props.saveError && (
<div role="status" className="mt-1 flex items-center gap-2">
<p className="text-[12px] font-bold">{props.saveError}</p>
<button type="button" onClick={props.onRetrySave} disabled={props.saving}
className="min-h-11 rounded-[12px] border-2 border-[var(--ink)] bg-[var(--paper)] px-3 text-[14px] font-black disabled:border-[#b3a58f] disabled:bg-[#f4eee1] disabled:text-[var(--dim)]">
{props.saving? "保存中…": "もういちど保存する"}
</button>
</div>
)}
<dl className="mt-4 grid w-full grid-cols-3 gap-x-2 gap-y-3 border-t-2 border-[var(--ink)] pt-3">
{stats.map(([label, value]) => (
<div key={label} className="text-center">
<dt className="text-[12px] font-bold">{label}</dt>
<dd className="text-[22px] font-black leading-snug">{value}</dd>
</div>
))}
</dl>
<p className="mt-4 text-center text-[12px] font-bold text-[var(--dim)]">レシピ {props.recipes.length}/{RECIPES.length}</p>
</OneScreen.Fill>
<div className="px-4 pb-4">
<div className="flex gap-2">
<button type="button" onClick={props.onRetry}
className="flex-1 rounded-[12px] border-[3px] border-[var(--ink)] bg-[var(--blue-dark)] py-3 text-[17px] font-black text-[var(--paper)] shadow-[0_4px_0_#3a4149] active:translate-y-1 active:shadow-none">
もう一回
</button>
<button type="button" onClick={props.onTitle}
className="flex-1 rounded-[12px] border-2 border-[var(--ink)] bg-[var(--paper)] py-3 text-[17px] font-black shadow-[0_3px_0_#3a4149] active:translate-y-1 active:shadow-none">
タイトルへ
</button>
</div>
<button type="button" onClick={() => void copyChallenge()}
className="mt-1 min-h-11 w-full text-[14px] font-bold text-[var(--blue-dark)]">
{copied? "挑戦状をコピーした！": "挑戦状をコピー"}
</button>
</div>
</>
);
}
