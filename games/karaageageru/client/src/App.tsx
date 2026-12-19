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
function Bird({ mood = "normal", className = ""}: { mood?: Mood; className?: string}) {
const ink = "#2b2118";
return (
<svg viewBox="0 0 120 124" className={className} style={{ display: "block" }} aria-hidden="true">
<path d="M46 112 v7 M38 119 h16 M74 112 v7 M66 119 h16" stroke="#f6b73c" strokeWidth="5" strokeLinecap="round" fill="none" />
<path d="M26 78 L6 92 L24 94 L10 106 L32 100 Z" fill="#256d9b" stroke={ink} strokeWidth="4" strokeLinejoin="round" />
<ellipse cx="60" cy="66" rx="39" ry="46" fill="#3f9fd8" stroke={ink} strokeWidth="4" />
<ellipse cx="60" cy="84" rx="23" ry="25" fill="#fffaf0" />
<path d="M40 82 Q60 74 80 82 L76 104 Q60 111 44 104 Z" fill="#fffaf0" stroke={ink} strokeWidth="4" strokeLinejoin="round" />
<path d="M50 94 h20 v9 h-20 Z" fill="none" stroke="#256d9b" strokeWidth="3.5" />
<ellipse cx="27" cy="72" rx="11" ry="20" fill="#256d9b" stroke={ink} strokeWidth="4" transform="rotate(18 27 72)" />
<path d="M24 40 Q60 18 96 40 L93 27 Q60 8 27 27 Z" fill="#f6b73c" stroke={ink} strokeWidth="4" strokeLinejoin="round" />
<circle cx="97" cy="30" r="7" fill="#f6b73c" stroke={ink} strokeWidth="4" />
<path d="M100 36 L110 52 L98 50 Z" fill="#f6b73c" stroke={ink} strokeWidth="4" strokeLinejoin="round" />
{mood === "happy" || mood === "fever"? (<>
<path d="M40 52 Q47 44 54 52" fill="none" stroke={ink} strokeWidth="4.5" strokeLinecap="round" />
<path d="M66 52 Q73 44 80 52" fill="none" stroke={ink} strokeWidth="4.5" strokeLinecap="round" />
</>): mood === "frustrated"? (
<path d="M40 46 L54 56 L40 62 M80 46 L66 56 L80 62" fill="none" stroke={ink} strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
): mood === "sad"? (<>
<path d="M40 46 L54 50 M80 46 L66 50" stroke={ink} strokeWidth="4" strokeLinecap="round" />
<circle cx="47" cy="56" r="3.5" fill={ink} /><circle cx="73" cy="56" r="3.5" fill={ink} />
</>): (<>
<circle cx="47" cy="52" r="4.5" fill={ink} /><circle cx="73" cy="52" r="4.5" fill={ink} />
<circle cx="48.5" cy="50.5" r="1.5" fill="#fffaf0" /><circle cx="74.5" cy="50.5" r="1.5" fill="#fffaf0" />
</>)}
{mood === "frustrated"? (
<path d="M50 66 Q55 61 60 66 Q65 71 70 66" fill="none" stroke={ink} strokeWidth="4" strokeLinecap="round" />
): mood === "fever"? (
<ellipse cx="60" cy="64" rx="8" ry="7" fill="#256d9b" stroke={ink} strokeWidth="4" />
): (
<path d="M51 59 L69 59 L60 71 Z" fill="#f6b73c" stroke={ink} strokeWidth="4" strokeLinejoin="round" />
)}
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
