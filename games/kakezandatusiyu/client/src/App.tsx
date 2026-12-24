import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

/* かけざんダッシュ: 桁を選べ。難しいほど点が高い。
   60秒、3択タップ一操作で青い鳥が走る。桁は開始時にロック。
   3波: 通常(0-20s) → 加速(20-40s、数が大きく) → ラスト(40-60s、点×2・ミス−4秒)。
   深さは段位: 正解とランクで貯まり、タイトルと結果に残る。
   型紙: 6色 / 角丸18px / 枠3px / 文字5段階(14・18・24・40・72) */

const GAME_MS = 60_000;
const FEVER_MS = 8_000;
const WRONG_PENALTY_MS = 2_000;
const LAST_WAVE_PENALTY_MS = 4_000;

/* 桁ティア: 選ぶのは開始前だけ。倍率がそのままリスクとリターン。 */
type Tier = 1 | 2 | 3;
const TIERS: { tier: Tier; label: string; example: string; mult: number }[] = [
  { tier: 1, label: "1桁", example: "7×8", mult: 1 },
  { tier: 2, label: "2桁", example: "24×6", mult: 3 },
  { tier: 3, label: "3桁", example: "356×7", mult: 6 },
];
function tierMult(tier: Tier): number {
  return TIERS.find((t) => t.tier === tier)?.mult ?? 1;
}

/* 波: 0=通常 1=加速 2=ラスト(点×2) */
function waveOf(elapsedMs: number): 0 | 1 | 2 {
  return elapsedMs < 20_000 ? 0 : elapsedMs < 40_000 ? 1 : 2;
}
const WAVE_LABEL = ["第1波", "第2波 加速！", "ラスト 点×2！"] as const;

/* 段位: 累計ポイントで 10級 → 名人。必要量はだんだん重くなる。 */
const DAN_TABLE: { name: string; min: number }[] = [
  { name: "10級", min: 0 }, { name: "9級", min: 30 }, { name: "8級", min: 70 },
  { name: "7級", min: 120 }, { name: "6級", min: 180 }, { name: "5級", min: 260 },
  { name: "4級", min: 360 }, { name: "3級", min: 480 }, { name: "2級", min: 630 },
  { name: "1級", min: 800 }, { name: "初段", min: 1000 }, { name: "二段", min: 1300 },
  { name: "三段", min: 1700 }, { name: "四段", min: 2200 }, { name: "五段", min: 2800 },
  { name: "六段", min: 3500 }, { name: "七段", min: 4400 }, { name: "八段", min: 5500 },
  { name: "九段", min: 6800 }, { name: "十段", min: 8400 }, { name: "名人", min: 10500 },
];
function danOf(points: number): { name: string; next: { name: string; min: number } | null; ratio: number } {
  let idx = 0;
  DAN_TABLE.forEach((d, i) => { if (points >= d.min) idx = i; });
  const cur = DAN_TABLE[idx] ?? { name: "10級", min: 0 };
  const next = DAN_TABLE[idx + 1] ?? null;
  const ratio = next ? Math.min(1, (points - cur.min) / (next.min - cur.min)) : 1;
  return { name: cur.name, next, ratio };
}
/* サーバーと同じ式（保存失敗時の表示用フォールバック） */
function danGainOf(correct: number, tier: Tier, rank: Rank): number {
  const weight = tier === 1 ? 1 : tier === 2 ? 2 : 4;
  const bonus = { S: 35, A: 20, B: 10, C: 5, D: 0 }[rank];
  return correct * weight + bonus;
}
/* 二度押し対策: 前の回答からこの間隔未満のタップは次の問題への回答にしない */
const ANSWER_MIN_INTERVAL_MS = 400;
/* 画面遷移直後のタップ（結果画面への着地など）を誤爆させない猶予 */
const TRANSITION_GRACE_MS = 450;

/* サンドボックス iframe では localStorage が例外を投げることがある。
   読めなくてもゲーム自体は必ず動くようにする。 */
function storageGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function storageSet(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* 保存できなくても続行 */ }
}

type Rank = "S" | "A" | "B" | "C" | "D";
/* ランク境界は桁ごと。倍率ぶん上がるが、解ける数は減るので少し低めに置く。 */
const RANK_TABLES: Record<Tier, { rank: Rank; min: number }[]> = {
  1: [
    { rank: "S", min: 6000 }, { rank: "A", min: 4500 }, { rank: "B", min: 3200 },
    { rank: "C", min: 1800 }, { rank: "D", min: 0 },
  ],
  2: [
    { rank: "S", min: 10000 }, { rank: "A", min: 7500 }, { rank: "B", min: 5000 },
    { rank: "C", min: 2800 }, { rank: "D", min: 0 },
  ],
  3: [
    { rank: "S", min: 14000 }, { rank: "A", min: 10500 }, { rank: "B", min: 7000 },
    { rank: "C", min: 4000 }, { rank: "D", min: 0 },
  ],
};
function rankOf(score: number, tier: Tier): Rank {
  return RANK_TABLES[tier].find((r) => score >= r.min)?.rank ?? "D";
}

type Question = { a: number; b: number; answer: number; choices: number[] };

function shuffle<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = out[i] as T;
    out[i] = out[j] as T;
    out[j] = tmp;
  }
  return out;
}

function makeChoices(a: number, b: number): number[] {
  const answer = a * b;
  /* はずれは「1グループぶん」「十の位の繰り上がり忘れ」など、ありそうな間違い。
     大きい桁では ±1 のような見分けがつかない差は使わない。 */
  const pool = [
    a * (b + 1), a * (b - 1), (a + 1) * b, (a - 1) * b,
    answer + 10 * b, answer - 10 * b, answer + 100, answer - 100,
    answer + 10, answer - 10,
  ].filter((v, i, all) => v > 0 && v !== answer && all.indexOf(v) === i);
  const wrongs = shuffle(pool).slice(0, 2);
  return shuffle([answer, ...wrongs]);
}

function randInt(lo: number, hi: number): number {
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

function makeQuestion(tier: Tier, elapsedMs: number, prev: Question | null): Question {
  const wave = waveOf(elapsedMs);
  let a = 2, b = 2;
  for (let tries = 0; tries < 12; tries++) {
    if (tier === 1) {
      const [lo, hi] = wave === 0 ? [2, 6] : wave === 1 ? [3, 8] : [4, 9];
      a = randInt(lo, hi); b = randInt(lo, hi);
    } else if (tier === 2) {
      const [alo, ahi, blo, bhi] =
        wave === 0 ? [11, 19, 3, 6] : wave === 1 ? [12, 39, 3, 8] : [21, 49, 6, 9];
      a = randInt(alo, ahi); b = randInt(blo, bhi);
    } else {
      const [alo, ahi, blo, bhi] =
        wave === 0 ? [101, 299, 3, 6] : wave === 1 ? [201, 599, 4, 8] : [301, 899, 6, 9];
      a = randInt(alo, ahi); b = randInt(blo, bhi);
    }
    if (!prev || a !== prev.a || b !== prev.b) break;
  }
  return { a, b, answer: a * b, choices: makeChoices(a, b) };
}

function pointsFor(dtMs: number, fever: boolean, tier: Tier, wave: 0 | 1 | 2): number {
  const speedBonus = Math.max(0, Math.round(90 - (dtMs / 1000) * 30));
  return (100 + speedBonus) * tierMult(tier) * (fever ? 2 : 1) * (wave === 2 ? 2 : 1);
}
function distanceFor(dtMs: number, fever: boolean): number {
  const base = dtMs < 900 ? 14 : dtMs < 1600 ? 11 : dtMs < 2600 ? 8 : 6;
  return base + (fever ? 4 : 0);
}

/* ---- 自己テスト: 全81通りで3択が壊れていないか等をその場で検証 ---- */
function runSelfTest(): { label: string; ok: boolean }[] {
  const results: { label: string; ok: boolean }[] = [];
  let choicesOk = true;
  for (let a = 1; a <= 9; a++) {
    for (let b = 1; b <= 9; b++) {
      for (let t = 0; t < 20; t++) {
        const c = makeChoices(a, b);
        if (c.length !== 3 || new Set(c).size !== 3 || !c.includes(a * b) || c.some((v) => v <= 0)) {
          choicesOk = false;
        }
      }
    }
  }
  results.push({ label: "九九81通り×20回、3択に正解が1つだけ入る", ok: choicesOk });
  let tierChoicesOk = true;
  for (const tier of [2, 3] as Tier[]) {
    for (let t = 0; t < 500; t++) {
      const q = makeQuestion(tier, t * 120, null);
      const digits = String(q.a).length;
      if (digits !== tier || q.choices.length !== 3 || new Set(q.choices).size !== 3 ||
          !q.choices.includes(q.answer) || q.choices.some((v) => v <= 0)) tierChoicesOk = false;
    }
  }
  results.push({ label: "2桁・3桁でも桁数と3択が壊れない", ok: tierChoicesOk });
  results.push({
    label: "ランク境界は桁ごと（1桁S6000 / 2桁S10000 / 3桁S14000）",
    ok:
      rankOf(6000, 1) === "S" && rankOf(5999, 1) === "A" && rankOf(0, 1) === "D" &&
      rankOf(10000, 2) === "S" && rankOf(9999, 2) === "A" &&
      rankOf(14000, 3) === "S" && rankOf(3999, 3) === "D",
  });
  results.push({
    label: "難しい桁ほど高得点（×1/×3/×6）、ラスト波でさらに2倍",
    ok:
      pointsFor(500, false, 2, 0) === pointsFor(500, false, 1, 0) * 3 &&
      pointsFor(500, false, 3, 0) === pointsFor(500, false, 1, 0) * 6 &&
      pointsFor(500, false, 1, 2) === pointsFor(500, false, 1, 0) * 2 &&
      pointsFor(500, true, 1, 0) === pointsFor(500, false, 1, 0) * 2 &&
      pointsFor(500, false, 1, 0) > pointsFor(3000, false, 1, 0),
  });
  results.push({
    label: "3波の境目 20秒・40秒",
    ok: waveOf(0) === 0 && waveOf(19_999) === 0 && waveOf(20_000) === 1 &&
      waveOf(39_999) === 1 && waveOf(40_000) === 2 && waveOf(59_999) === 2,
  });
  results.push({
    label: "段位 10級→1級→初段→名人、難しい桁ほど早く貯まる",
    ok:
      danOf(0).name === "10級" && danOf(800).name === "1級" && danOf(1000).name === "初段" &&
      danOf(10500).name === "名人" && danOf(10500).next === null &&
      danGainOf(10, 3, "B") > danGainOf(10, 1, "B"),
  });
  results.push({
    label: "はやいほど鳥が遠くへ走る",
    ok: distanceFor(500, false) > distanceFor(4000, false),
  });
  return results;
}

/* ---- 青い鳥 (太い輪郭・フラット) ---- */
/* あおまる基準v2（ゲーム色 #3f9fd8）透過PNGをbase64埋め込み。外部リクエストなし。 */
const AOMARU = {
  side: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAeAAAAIICAYAAAC2Kz3nAAAQAElEQVR4nOzdCXxV9Z338d+97BBI2DeBsAgoSlFcK0qwWpfajnW0daptUWeEaWuntn2mTjeg8zwdpzrVaetUbK1g62jrWuvWuhDEBRUUURBQIAFRQJCENWw5z/0fciCEe2/u+Z/tf875vH3llZh7w5Jczvf8fv8tKwAAIHRZAQAAoSOAAQCIAAEMAEAECGAAACJAAAMAEAECGACACBDAAABEgAAGACACBDAAABEggAEAiAABDABABAhgAAAiQAADABABAhgAgAgQwAAARIAABgAgAgQwAAARIIABAIgAAQwAQAQIYAAAIkAAAwAQgbYCIByVU6vs9zW3VwuA1MsIAH81BW22sXGilcnYH+f+oVW1fJolUm0/ZlnVzuca19wxQwCkAgEM+CUXvLkwnZYvbF2xrOkEMZB8BDDgUXbwtdMkk5kufssFsXpHGAPJRAADmgIL3jwaM5lJjB0DydJGALiWGTJlTiaTmSwhyd0pT86UjxerfuFcAZAIBDDgRm6cN1s+fnUuECslbJlMFSEMJActaKBEYbaci1Gzp63amZMEQKwRwEAJTAlfByEMxB8taKAVYY/3lkK1wGlHA/FGBQwUYYev13W9AWJ2NBBf7AUNFKDaziaHr6I2/hAAsUQFDORh2phvMYwHA/FEBQy0EFT4llceZb/5zfQqHUB+VMBAM36GrxO4FZWDCgZvbfXL9vs11fPFC8aCgfghgIEmfobv4KrTZEjV6a6+RoWxbhDThgbih2VIQJNMxUnV4pGqdEddfJ70HTdG3FKVslJf8764pZYlWd1Pnit1C2oEQCwQwIAcrH6rxAMVvmMnXyYdK7qJLi8hLGp7zPqFswVALLQVIOX8aD3rtJwLUb+OCmDNEAYQE8yCRrpVTq0yKXwdOr8es6GBeCGAkWpeN7IIInwV7eVK6oYCQCwQwEgtrztdBRW+jiDWDAMwBwGM9PLQeg46fBWdAM42Nk4UALFAACOV7IlXmlQwBh2+ijMj2g3L40xuAOFhFjRSx+usZ7XUCAC8ogJG6nipElXrGQD8QAWMVGlqPVeJhjDGfQGkBwGMdPHQeg47fJkFDSQbAYzU8DLxitYzAL8RwEgPzeo3qtYzW1ECyUYAIxW8VL+M+wIIArOggSKibD3X1awVtzKWVS0AYoEKGMmn9ke2rOmigeoXQFCogJF4utszRj3xijFgINmogJF8mpOvoq5+dQK4MZudKwBigQBGoulOvortsqOa26sFQCwQwEi2mFa/tdUvC4BkYwwYyaV5OH1sq1/NiWYAokEAI7HifDbumur5AiDZCGAklu6pR3FdesQELCBeGANGYmU0Tj0yof2sPf7LBCwgVghgJJLu7GcTql+t9b+M/wKxQwADTUw5/o8NOIB0IICRTBrLj0wIYN32c+OaO2YIgFghgJE8B/Z+FrcqKgdJ1HRnPzstd3siFmPBQCwQwEgce/lRJiNuRV0Be9p8o6niz6objyFT7DFhqmLAbCxDAsSM2c++jv3mAjk7ZIplV8aaG5IACBYBjMTRXf8bJVX9BjL5SgWxZc0hhAHzEMBIHJ31v1EvPwp65ys7hAEYhQAGIhbWwQuZIVMIYcAgBDCSRaPVGvXkq7D2fbY7A7SiAWMQwEgUnQMYogzgsDfdyFiW1g5hAPxHAAMRqqtZK2HSGR8HEAwCGIkSxxnQoaMNDRiBAEbqRbkDlgm7bwGIBjthIfVMOYQBQLpQASNR4jbGqcKfGwAgnQhgIGJjJ1/mOoQ9hTaHNQBGoAUNGEDtxNXadpQqdNXznPCdN/0WccsSqRYARiCAAQOoUFWVsLMrlhPE6vNqolbLild396yMZVW7P6gRQBAIYMAgpexJrcI5rN2zAASHAAZiZvGs+0WHaj9bnBEMGINJWEgUnTHOsLeD9MLLwQ2q/SwAjEEFDMSECl8vredGql/AKFTASBSdKi/s/Zh1eB73tazpAsAoBDASpTGbnSsuxaEF7fXMYKpfwDy0oAHDqUlXnm4SqH4BI1EBI1k0dnkyuQJubXOOVuXCl+oXMBMBjMRJykxor5OuFMIXMBcBDIj3MVa/+RG+tJ4BsxHAgByogE2pgv0KX6pfwGwEMBLHymS0gseEKtiP8FUteMIXMB+zoJEclVOrMpY1LfdWJTHkebZzE6t25iQBYDwCGPGWC91sY+PEXNVb5TV4nTa0p7N2NX9f3f2dW2rMZAhfICYIYMRT82o3k5GMxJMv471NVOtZ3YzI4Gsn2huSaCzJAhCeuF63kFLZwddOywXudAnI4KrTSjoS0A9+Vr5FNZsNzdgwYA4CGPGgWs2WNUcCFmYAz5t+i0RFVcvOvtmEMhANWtAwW8gTqyoqB0ka5O68Veu+Sn2cHTJlunpPKAPhogKGmZzgVUEREjX5auzkyyQMfo79BskJZcaUAf9RAcMsES4lCit848SplHPtf5EhUw6OJ1MhA95RAcMMEVS8DlX5qnHfMJcfhTYBK0BUx4A3BDAiF/TM5mLCnHTVUpSTsAJBdQy4QgAjMlEFbxQVbz5xGQfWQXUMtI4ARvgimmDlVLpRB29zSQ7hw3A4BHAEAhihCrvqNaXaLSY1IazQpgYOIoARjhCr3jiEbj7OaUwmHY0YKFUV06JGihHACF5Iu1jFNXiLcYK4rmbtEZ9LSkgfHC+mKkbKEMAIVBgt5yhnMpsgX0jHtqVNixopQgAjGCG0nNMevKVQ4ewEc+xCmYlbSDgCGL4LuupNYqs5TM1DORbjzQQxEooAhn8CrnoJ3uDEIpQJYiQMAQx/BDjRiuCNhjMr27jWNUGMhCCA4VlQLWeC1xxOhWxUdUwQI+YIYHiSGTJljt8tZ4LXfEZVx8ycRkwRwNAT0HhvmGfywh/GVMcEMWKGAIZ7AY33sqwoGSLfWpMgRkwQwHAliPFeWs7J5FTGkYUxY8QwHAGMkgURvlS96RDpmDFBDEMRwCiJ3+FL1ZtekbWoCWIYpo0ArQgifNVEq44V3QTpU1E56LCzmUObuJXJVGXKx4tVv3CuAAagAkZRfocvLWfkE3pVTDUMAxDAKMjP8KXljFKoIA51ORNBjAjRgkZefoavqnpHXXweLWe0SrWn+44bY38cSnuatjQiRAWMI/gdvrScoSvU2dNUwwgZFTAO42f4qolWTjUD6FAVsXpTAq+IqYYRMipgHORX+DLei6CEURFbItVWJjNDam6vFiBABDAO8Gl7SfZyRhhCaU3TkkbAaEGD8EXsOK1p9daholswrWla0ggYAQzJXWTuyrVCKsUDwhdRUDPrnTHioEJYKk6qku4n10rdghoBfEQAp5wf5/kSvoha8921/A5idXOae5tMNQy/EcAppiZdZTKZyeKBs8YXMEGgbWla0vAZAZxSfsx4Zo0vTBRoW9ppSdcvnC2AR8yCTiHCF2kS2D7TzJKGR1TAKeNH+KoxX9rOiAunLd1Qt1V25958Q0saHhHAaVI5tSrX8pglHp3yrWsEiBPVlnZ2ZfO1LU0IwwMCOEWy5eNXi0ec44s4C2RsmBCGJsaAU8KP1rMKX7aXRFL4PTZsb2FZO3OSACWiAk4BvyZdcbACksTvatjezIYZ0nCBAE46H8Z9mfGMpCKEESVa0AnndacrwhdpsXjW/b6ODTdmMpM4UQnFUAEnmNedrghfpInfs6TV9pVW95Pnsoc0CiGAk8pj65m1vkijAFrShDAKIoATyusJR6z1RVo5BzuoEPZj4w4OckAhBHACeW09s9YX8LklzVph5EEAJ4zXJUcsNwIO8bUlTQijBQI4YTIVJ1WLJiZdAUfyO4QZE4YjK0gMu/r1gPAF8lP/NtQNqh+yljVHTZIUpB4BnBB+tJ4BFOZ7CCP1aEEnBK1nIHjO0YYbFi0Vz9gxK/WogBOA1jMQHrVGXq0U8ErtUKd2qhOkFhVwzPnRenYmmQAojVqm50clrNbqMzM6vQjgmKP1DETDCeGGuq3eNuxgeVJqEcAx1lT9VokmP9poQJqpEFbr5j3vmkUIpxIBHGNeql92uwL841cIs0Y4XZiEFVNeJl6p1rOaSALAP350lFgjnC4EcFxpTrxSwcu4LxAMX2ZHW5anVQ2IDwI4hrxUv4QvEBw/liixPCk9GAOOGw/n/HLQAhA8Z26Fl72jWZ6UDlTAMZNtbJwomqh+gXD4sm2lGmZiPDjRqIBjxMumG2y4AYTLp1OUKtmuMrkI4BjxuuwIQLhUCHtZnkQrOtloQceE12VHAKKhbn49LfujFZ1YBHBceGg9M/YLRMvrv0GOL0wmAjgGvJ52BCBavixPYmlS4jAGHAO6Y79Uv4A5vJ6gxHhw8lABG45NN4DkUJUw48FwEMCm8zD2C8A8XidlsVVlchDABqP6BZLJy79PtVUl80KSgTFgg3kZ+2XTDcBcnrer5OjCRKACNhTVL5Bs6t8preh0owI2FNUvkHwdK8qZFZ1iBLCBmvZ8rhINbDkJxAet6HSjBW0gSzN8mfkMxA+t6PQigE1z4LzfKtHA2C8QT146V/b1grXBsUQAG0b3vF+qXyDePIUwVXAsZQRGyQ6ZYomGM6dfLwBK17h3nzRs3Sa767bJnu07ZN/OnbKvYY807tsn1v79anxVsm3bSLZ9O2nXsaO0K+ss7buWScfuFdK+SycJQm31y7Kmer5osazpjWvumCGIjbYCY+guPaL6BYqz9jdKXc37sm3tB7Ltg/WyY/0m2Z0LX12ZbFa69O0lZf37Stej+kq3wQOlc68e4pUaRtIO4AO75hHAMUIFbBCqX8A/DfVb5eNlq+Tjd1fLlpW1qkKUIHXsXi7dhw+RnqOGS/ejK0WXmhG9eNb9oiP3N6y2amdOEsQCAWyIpqVH08UlTjwCmsmF7IY335GNi9+RulVrJCrtunSW3sePkj7HHyNdB/YVt1QA6y5NasxkJknN7dUC49GCBhB7qtr98NXFsv71xbJv126J2t4dO+WD+W/Yb2qJUf+Tjpfex40u+evVTbVuFawmZKlKWGA8NuIwhO7OV2y8gTRr2FIvNc+9JMsffFK25sZ3G/ftF9Psrtsqm5a+J5vfeU+y7dpJWb/erX6N2qBDVcDqa91SO2SxOUc8EMAG0N35im0nkVZqpnJtLnjfuf9x2f7BBvFDh/ZtpXePMunTq6v06dlVelaUSZfOHSSbzUjD7r3ilaqKNy9bKVtWrJb2ZV2kU6/uRZ/fd9wY/QlZuRCW+oWzBUZjDNgATL4CSrdx0dJc1fui7N66XXQM7FchJ3+iUsYdO0iOPbq/DK/sLYMH9JAeFV0Kfs2+fY2ybsMWWb12s6xYuUHeWr5OXn97jbzyxurcsLPe5K7ex42SynMmHNyOMh8vy5IYCzYfARy1yqlVWcuaIy4x+QppowJ31V/nyqYlK8StCyYdJxdUHSdnnzFKjhnRX/yye88+qZ6/Qp5+fqk8/uxiWbF6o6uvz7ZrK8POm5gbIx5b8Dm6E7KYEW0+AjhizH4Gs5J9LgAAEABJREFUWrfp7RXy3hPPyt6dDSV/zSdPGi5Xfv5Uuewz44tWt356+fVVct+jr8kfHnpF6rbuLPnrVDV89OfOlTbt2x3xmJdlSVTBZiOAI6bTflazKpl8hbSoeeZFWfvCqyU//4pc6E698iz55PjhEpV9+/bLb+59QX79+7myZMUHJX1Npx4VMvKS86XbUUdW6FTByUQAR4n2M1CQ2ipy2UNP2rOHS/GVvz9dvjvlXBkzcoCYZNb9L8lNt/9Nlq1cX9LzR11ygfQZe/iSJU9VcO1MrvOGYhZ0hLLdTvyqzuxnql8kXUP9Nlnyh4elbvXaVp876ZOjZPbPr5JvXnW2PXvZNOPGDJKvf7VKOnVoJ/NefU/2NzYWfb664WjTrr10G3zoRsLLsiSWJJmLAI6Qztpflh4h6XZs3CxL73nIfl9Mx1yg3TLtC/LLn/yDDB7ofR/moJ1x8ohce/wUeX/9FnnnveLVcN2qWrEaLakYeujfeseKctmwaKloYEmSoQjgqBw493eyuKTGfwlgJJUK3SX3PCwNrVR65555rDx659fl/KoxEifdyzvLFy46Sfr26iZPznm76HO31q4TKzeWXDFssP3/ulUwG3OYi/OAI6J77i9jv0iqhi1b5Z37HpXd9cVPKfreP58nT/3+m3L00D4SV2qS2CuP/pu9FrmYtS+8Zq8Fduj+++e8YDMxOB8RndnPTL5CUu3fs0cW33W/bP+w+Dra3938VfnqpeH+G1hV+4HUrl0vGz76WOrqd0hDw25784127dtJedcu0qtnuRw1oI8MrxwgnTt1dPVr72rYI1+5fpY89OTrRZ83/PwqGXDaCfbHujOiWZJkHg5jiEKu/Rz00WhAnCx74Imi4du1S0f50+3Xyqdzrecgbdu+U56bt1DmzV8sr77+jixe8p7s3lP6NpSjRgyW8Z8YJZ885TiZNOFEGTak+IzsTh3by/2/vla+/sP/ldv/8HzB5618qlo6lHeVnseMsIehdAKYQxrMQwUcAd3NN9h6Ekm06qm5sm5+4QqwV48yeeS3X5PTTxwmQbn3oWfkwb9Uy+NPvyx+OnHsSLnkoonyxYvPtqvkYv71pw/Kf93xdMHHM9msnDD1SunSp6fMm36L6GBJklmYhBUBZj8DB6h9nVc/80LBx8u7dpLHZl0XSPh+uGGz3HzbfXLlP/9E7nv4WXl3ld75u639Hs/Ne11++ZsH5d2V70vf3t1lUIHzgdXEsm3bG2T+66vy/2K5rtm29z+0t61kSVIyEMBhY/YzYNu1uU6W3PuIWEXWxT76u6/LWaceLX6q37pD/v2/Zsnl/zRdXnz1rdw4bDjnBy9Zvlru/uNT8tbSVXZrekC/Xkc859NnHSvr1tfJG2+vyftr7Nm+Q/bu2CUDThnHkqQEIIBDxuYbwAHLH35Kdn30ccHH777lKrn4vHHipzvveUwuu+bH8tzzCyUqy99bI7/738elrn67VE04Qdq0Ofwy/Nlzxsqri1bLezUf5f16dfxij5HD7OMNWZIUbyxDCpvmwQtAknz42puy5d3VBR//8bcusvd09sv6jR/bwfuN790imz+uFxPcdudDMm7iVfLygiPXA6udvYYN7lXwa1f/7XkZdNYpooMlSeYggMOkZj8DKacqt2LjvqoCnJYLYL889dwrMv5T18hjf31RTLN6zYdy9sX/Ir+688HDPq8mns288csFv05tVLLlvRp7aMqtXBVcxbXIDLSgQ0T7GThQvW1dm/+EIHVs4F9+9w3pVuZuPW0hv77rEbn6m/8R2jivrqerX5OPcmPiF3zqULdr6KBe0rZNVua8vDzv12xb+6EMnniqfLx8lbiVq4JrrPqFcwWRogIOE+1npJxa6/vhgsUFH7/5h5fKwH4V4od//6/Z8u0f/VLi4o7Zj8qXrp0hW7cdOkf4B9ddKBNOGVHwa7a8Vys6LI1CAP4jgAGE5v0XFxR87O8+Pc63Xa5+fOOd8tNb7nb1NWPHjJALzzlNzj/7VBl99GCJwsNPPC9XXfdTe0MQx3987/MFn79pyQrp0q+3uEUb2gzshBUSe/MNDWw9iaRQ1e9Hby8v+PiMb39W/HDjf/9BbvrV/5b0XLUU6Pp//qJ8+bJPS3m3ssMee/+Dj2TWfU/ITb+8V/bsLX03LK+eeOZlmfqdm+WemT+2//+T44fbxxneNrs67/PbdGgviCcqYIPRfkaSfPDamwUfU2f5Hj96oHg1+49Pyoyb7irpuZd+rkremne3fOOaS44IX+WoAb3lh9/+qiyae5dMOHWshOmhx+fK9T881D5XrWh1/GI+6tSksgF9xS1mQ0ePSVgh0dn9is03kBR7duyU5Q8+mfexbDYjD8ycau/37MUrC5fKpVf9qKTnfvHiT8ndt/1Q2rVrvQnYvbyrXHHpp2XOi2/kquKNEpYFi5ZJz+7lcvIJo6WscwfZvWefzHv13bzP7ZoL4F2bt4gbrAmOHhWwwQhfJMXGN5YUfOy6yWdL/z7l4sW+/ftlynduKum5lYP6yW9u/Vdxo02brNx+83clbGoS2WtvvGN//C9Xf0raF7hh+FhzMhaiRQCHQHf8V2eNH2CijYuXFXxs6pfPEq++86Nf2TtMleK73/gHadfW/fSXkcMHybe/9kUJ2z9d/zNpbLRy1XAXufaKM/M+x8rdgHTq2V3cog0dLQLYUIz/Iim2rvtQdmzclPcxtdXkyKHuxy+bU2to77j70ZKe26F9O5l8+YWi68pLz5OwqRuLH934G/vjay6fUPB5OpOx7NnQiAwBHALW3CHNPn5nZcHHvnyJ9xvN//vz0pcbnTr+WLudrOuYkUOkf9+eEraf/88f5e1lq2Xs6IEy8bSReZ+j9ojWwnKkyBDAIdC5y2T8F0nx8Yr8ez6r7Ra9Hrbw+z/9VV59vfRTgQodBehGa+f6BuXmX91rv//CReMLPqdTL9rQcUIAB4zxX6RZw5b6gu1ntfGGV7+4435Jiz8+8qwseuvd3E3LCQWfs2+X+y03aUNHhwA2EOGLpKivLXzI/YWTjhMvHn78ebst68badZpt2mbCXIrUkhrr7te7W8HtKa3G/aKFNnQkCOCA6Yz/EsBIivo1HxR87JwJx4gXs+970u2X2GuF9+9vFF3vrKiVDzdslqjcde8TsqVum3zqk6PzPq4q4K4D+4lbtKGjQQAHjPFfpNn2AhXn6ScOk7IuHUSXOsbvr3NeFbd279lrby+p6w8P/FWi9sdHnpMzTz264OP7d+8Rt2hDR4MADhDjv0izxsZG2bHho7yPnTJuqHjx5yfmiS41mWnP3n3i1oqVa+3ZyFF75Inn7RuYQjr30ZylTRs6dASwYQhfJMXuLfUFHzthjLcuz5PPzhddNWvXy7XX/8zV16i29dTv3iwmmPvSItm+fYccPyr/3tk6FbCSbWycKAgVARwgxn+RZrvrthZ87NiR/UWXOqrv+ZffFC/UjOIvf+3fZcfOhlafq9rd53/hO/Lya2+LKapfXFTwe7jr4zqt6wj7FYSPAA4Q479Is4YiATxymP563PkLl4gfHni0Wsae9VX51Z0PSf3W7Uc8ro4j/L8/ny3jJl4lL7yyWEzy0mtvydEFdhBT3/chGjvpMQ4cPs4DDooaT7EscYsKGEmxe9v2vJ9Xexp7Ofno9TdXiF8+WL9J/s+02+y3sWNGyFH9e9n7Ltes/VCWvVva3tJRWJj7HnzlSwXWA+euO5169hAt6rpVc3u1IBQEcEDs8ZRMxtXXEL5Ikr07d+X9fL/e3k4+WrLc3drfUi1e8p79Fgdvv7Oy6AlSe3butK8n9TXvC8xFCzogjP8i7fY35J8M1L2is3jx3up1knY7d+2WvfsK73q1r8H9jlgK64HDRQAHhPFfpN3+vXvzfr6ss377WVm7LrqdqEyyY/uOgo9Ze/blxoFPF5iNADYIFTCSRJ1Rm0+7tt4uO5s21wnUbPAiAay52xcTscJFAAeBBe2A2JfzvJ92Nzeiua3bdgoO2F5gjP0AS/+GnutXaAjgAOgsaKf6RdJk2rbJ+/ndu/eKrr179b82aRoaCm+44Xzvda4rbMgRHgLYEAQwkqZNu/yLLLbtaH3zi0KyWS5Zjt17Cm+nmW3Xzn7Phhxm49UcAF7AgEjbjvknW22p028jd+qkf4BD0uzdW3ict22nA997nYmdjAOHhwAOADOgAZF2XTrl/fyHG+tFV8cO7e035CrgvYU3+nG+94wDm40ANgQtaCRNh25leT9fv22XbN6yQ3T176t52k/CbNuRvwWdybXp23c5tNaaa4u5CGC/cecI2DpWdCv42IrVG0RX5WD9gxyS5KMt+cfSO3bvJl6xIUc4CGCfMQMaOKBDeeGtEt9epr+b1agRDNcMGthHlq/Mf9Zyp16H7wPNhhzmIoANQAAjiVQllimw5vf1t/UPOlCHJqTdsaOGFewidOntvUXPRKxwEMA+YwY0cEjZgPxH5r26qEZ0nXzCMZJ2vXv3LvhYWb8+h/0/E7HMRQD7jBnQwCFdB+YP4EVL18qGTVtFx3Gjh6Z+ItaefYVngpfl+Z7TZTMTAWwA/nEgqboNHlDwsWfmvSO6Pj3pFEmrPr27y9KV+ffD7ti93H5riR2xzEQA+4mWDXCY8qGDCz72+HNvi67PnJveiUUTPzm+4Bh6+VC6aXFCAPuIGdDA4dR61K6D8i8b+vPfFhXdTrGYz553hvTuVSFp1KWscPu9x7AheT+vM8zFfJbgEcARI4CRdD1HDsv7+Ybde+WPf1kguq687DxJGzX+vWDJpvwPZjLSfeRQQXwQwD7ijhE4Us/Rwws+dveDL4uuq7/0GUmbs844tWD7udcxw6VN+3Z5H9O50WcpUvAIYB8xAxo4UufePQtOxprz0nJ59c0a0TFi6ED5yhfPl7RQM783bWtb8PHex44SxAsBHDFa0EiDPmMLr9399d1zRde3pnxB0uIrl18kf3jolbyPqbH2XseNLPr1WtcaJpYGigAGELi+444t2B5Vbei3l38gOo4ZOUS+ee2lknTHHztcNm1tV/DxvieMEcQPAewXjTtFql+kRbZtW+l/0tiCj//s9r+Krmn/52p7b+Qku+bLF8uvf1+4U9CvyPfWwVpg8xDAAELR/5RxBR+75+FXZM7Ly0VH504d5MYfTZWkmvLVv5O5rxbuEPQ98biiJ0/BXASwT1gDDBSnQqJYCP/4vx4VXZdcNFG+fvUlkjSq9Vx11llFl2sNPG28lIK1wOYhgAGEZtAZJxV87KUFK+UmD63om3/ydTnr9E9IUrRpk5Xb/vPb8oOfPVLwOaqt36VPD0E8EcAAQtOhvKsMnnhqwcdvuPFhWfhWrej63S/+TSoH9ZMkuOsX35ffP7JIlq1cn/fxTDYrg84qfU9s1gKbhwD2iU6rhjXASCN1QHynHoW3kbzuR/eJroH9e8u9d0yX7hVdJc5+/u/XyT7pIrfNri74nMqzPykdusX774jADXQAABAASURBVJl2BDCAcGUyUvmpMwo+/Mqi1TL1+/eIrnHHHy0Pz/6p9Ogez4lJP5v+NZlw+sly7Q1/KPicrgP7yVETTha3WAtsFgI4QkzCQlr1GjNS+o4rvHb1N/87z9N48Knjj5XH771Jhg0ZIHHyq/+8XiZf/hmZ/O1ZsnPXnoLPG/rpswTxRwD7hLESwJ0Rn5mU9+xahxoPvvsB/b2ixx03Qp556FaZNOFEMZ1qmT846//JNVdcJJd/4zeyaOnags9VLfzyIQNFB2uBzUIAA4hEtl07GXXphUWfc9V3Z8uDT7wuutT+yU/cd5PRu2WdfeaJ8sLj/yMXnnOa/MM3fitPVS8p+NweI4fJ4KrTBMlAAPuBXbAALd1yY5lHf/acos/5wtfukPsfWyhe/OeP/1n+dOdPZHilXuUYlBnfu+Zgq/xL190pf3qs8HpfNYO8te8V4oUABhCpfuOPb3VCkWrL3nnfi+LFZ887Q96cO0v+9bovSdQuvvAsWfDsb+0/y66GPfK5a26TP/7ltaJfM/KS86V91y6C5Ggj8K7ipMrcGPBkN1+iNqdnGRJwQPdhg6Vhy1bZseGjgs/5yzOL1VwLmXjaSNGVzWbsMeErLv207Nu3Xxa+qbf9pa5zJ54s//3Tf7GDt0+v7rJ81Qa5+B9/LdUvryj6daP//gLpmWs/e5XJ/bdh0VJxqdqqX6h/ZBUKogL2AZMUAO9Gfu5c6TF6eNHnzLj1Mbnim3fKjp17xIuhg/vLrf/vm7JywR/lh9/+qv3/QWnfrq1MvvwCmfPIL+TRe26UcyYe2A3s4afekDM+/5/yWivnIY+4cJL0Pn60IHmogH2QKR9fJS434lBjwFTAwCGZXHXaY8QQ2bFxszRsriv4PHV0oZqYNXJYXxk+pLd40bWss7195devuUQmnDpWKsrLZOu2HbL543rxomePcrvl/d2vXy6/vfUGu+V81IBDJzZ97z8ekm/N+JM07N5b9NcZdv5EGXDqCeKX3XVbXVfAVibXd6hfOFvgu7YCAIZo27GjHPP3F8ryP/9NNi99t+DzVqzeIBd85Rdy/T+eIzfecIm0beu9mVd1xgn2m7J23UZZsGiZLF66Upa/t0Zq398g6zdslrr6bfaYrWVZdmXbrVuZ9OlZYR+HOGLYUTJm9FA5cexI+cSYEXl/j2dfXCb/duNDsvCtNa3+eYZfMCkXvuMEyZUReJYZMmWO23XAYydfxkxooBBL5N2/PC3rX3+71acOHdRLpn3rIvny35u7POeDDfXyk/9+zN5gpBSjLj5P+ow7VvxWX/O+LJ51v6uvsdQYcO3MSQLfUQEDPlAXtkLqag5tquAMO3Dz1YrcHe3RuTFhtfSmdk7xzThWr90kk78zS35z3wvy3WvPlc+da86JSB/X7ZBbfvuM3HT732Tvvv2tPr99riWuZjt3HzZEkHwEsA90dsHiAhwPTrCqEHU+Lha2rVkj8/N+3nk9NH9dqLBO++tk8MTTpFPP7rLsgSdafe6Lr71nv5124jCZ8qUz5SuXni5RUScYqWr39j883+o4r6Ni2GD7pkOdmxyU5jeDiB4taB9kh0yxxKUzp18vMEO+kG3+eROoIHbCWG1FmDY7N30sKx56SrZ9sKHkr+nbq5t86eJT5LKLxsup44ZK0Hbs3G1PDrvvLwvkr3OXuPraQRNOlspzJkjQ5k2/RdyiBR0cAtgHBHC8qGB1wtakkHXL2ZIwTYG8+pl58v4LC1x/3dFD+8h5E8fIp84YLRNOHiE9KvzZ0OKtZetk7vwV8rd5S+WJ594Sy+WVoEufnjL0vInSfXjwLefa6pdlTfV80dFYO5OsCADfVB+4DWBVyahJWAhHUgK3mDSFcf2adVLz7EuytVb/Zzlm5AAZe8xAOfboATKisrcMGtBD+vXuJt3LO0tZ5472rGo101m1j7dub5BNH2+XdevrpCY33rxi9UZ5a/k6eePtNbJ5yw7RNeisU6Ty7DMkLF4COPfNmN645o4ZAl8RwD4ggM2ShsAtJi1hvP71t2Tt869KQ91WcSubyciwHh1kUEVH6de1nXTv1FbK2reR9k3Bu2e/Jdt275fNO/fK+m17ZU3dbqnd0iB+6H3cqFz4nmpXv2HyFMAOgthXBLAPCOBoqZBVFxfnYxyiwjjpQbxu/uuy7uXXZXf9toLPGVTeXs4aViGnDe4qJw4skzF9O4tb+3KhvHj9Dlm4bru8VLNVns+9bd5R2gQrpecxI2Tg6SdK+eBoDoTwJYAdBLEvCGCvKqdWZS1rjpsvIYC9c4JWXVQI3daloSpWFfH6hW/LtnXr7f+v6NRGvnxCH/ncmF5y8lFlEoTqlXXyyNKP5YHFm2T7njzLjHJX2H4nHCf9ThorXQf0lSj5GsAOgtgTAtgrAjg0hK4/kl4V91+/Wj6zf5383VHhrbLcs79R7nptg8x8Zb2s+rhBug0ekGs1j5Y+x4+Wtp06iAkCCWBHLojVO8LYHdYBw3hOizmOodulX6+DH+9Yv0lM4FyEk7bOuK/slkvkA7mwv1qqFO6lrX2brEw5rb/9ds/OnvLnTsNkV5q22s9kpqt32cHX2v9LEJeGAIaRTAtdJ0jV+7J+vQs+7oYTyNvXf3TE54MOaxXCalOQpFTDn5X18o+ZWsmK6xWBvrui82a5ULbKb6whMk/cvy5ijSB2hRa0V7SgfRN16DYP0eZBqxOuflFB7AT0xkXLJChxDeKMZck/ZWvtADbRXdZgeUgGiAkCbUEXwzhxQQSwVxoBnIaZqW7pbBLvlQpWJ2ijDFm3Nix6x34fRCDH6bXZUfbLtMxyOU7cL0MK09xcFXyzNUKiVkoAf/+ijQc//uljfcRXBPERaEEjcmGFb1wDt6W+4445+N7vMHYu0KaHsKoc4hC+ykTZJI2ZjPzcGi5x8P2LDh8S8S2Ic+3p7JAp0wniQwhgj7KNjRMlQyNBV5Dhm5TALaZlGPsxfqxCWP1cTB4m+aasjEX4OibJR/JhpoPca8Vn0htBHLwUTdMLRqZ8fFXuBVXl5mvUGLBzLF2a+R2+KmTVcW6DJoyXo3Jv3UcMscNXfS4N1N/V+Tu3y/2dvQTx7rqtdhCr12mQp/PoUBXllZn4zYg/PnfD8IZU5P707SUKpewMd+bIHbm3nS0+t9N+cwJ53gp/9tFW181MxUnTc9dQseoXzpUUIoA9IoD1+Bm+KnhV6KoqUAVQWgK3EPX3VyHsVMdegnjDoqX2e5Nerzdk3pVusk/iqHtmrz0mHAXdAD78cYLYTwSwRwSwe36ErxO6TqWb9tAtxI8gdi7aJrxmPymb5TOZ0o8kNM1AaZDqXABvj2D0z48APvQ8gtgPWQFCphu+KnSHnX+mHD/58/b7pI7rBkGFsPq+9Rk3WnSodrSz33aUTsvUSdx9QuolKVQIb799yWGzpz07MEZsZQdfO00SjgBGqNyGL6HrLxXEcQ7h0VZ8Jl4VMiqzXZKGINZDACM0bjfZcMKX0PWXl2pYhXDY67Wb65PZI3HX29otSRV0ECctjAngCKRx/NftLjxO+CI4Koh1vsfNj38MWxsDtpr0qk0KVi0GFcR2GCcoiAlghILwNZP6Xqtq2G2XwVkrHLY6aSdxV5+Av0Opgg5itROhxBgB7JHlcgZ0GrmplgjfaKjvuduWdBRV8ErxacZthFZZ6ZuxH1hr2rLmxLkaJoARKLetZ8I3Om4naEXRil5oVUjcLZJySavmQexbGKuKOKaVMFtRIlCEb7w4a4ZL3Vva2S0rrHOF1Rraq6U2d+GK51jwWukkK6RM0i6wbS5jhgoYgXFTHanKi9nOZnA7OSvMKnhbLnofkIESVw9aZhxNaAoVxKVs/NGajGXFsg1NAHuU+8FXC47gpvWswtepvGAGdTNUaju6lB2W/HSPdZS8F8Ox4JekhzwrvQUHqB20Lvh5pf3mVVyvwwQwIkf4mkn9XErtSoQ9Fvwra5g0xOjy9X6u9XybNVTSzgndsqlj7Pd+bWPZmM3GcutKAhiBcFP9wlyl3hyFvSRJzYb+vjVG9sdgKHijdJBpMlq2pmj5UUvNq13f9o5uYqmpATW3V0sMEcARqKtZK0lWajWkqiuqX7M5ZyqXIuwq+N1cCP9AjpWPcgFnquVSJj+wjpGNlrl/xqAEVe0exrKmW7UzJ0lMMQsaviu1+iV840H9nFY9Na/V50WxMccS6SbfluPli7km70WyXkzyZ6uf/FYqJW1U0P70sd7BBK4cqHjVmK/ddq6dWS0xRgDDV6VWQcx6jg+nCm7tOENnMlZYS5IcdVZbmZkLutWZznKlrJXuslei9KbVTR6TfjJfekhaBB26igpeK5OZodrN8d+Q9AACGL6i+k2mUqtgdQM2dvJlEoW/WX3kOauXnJ/ZKJdn1kl5yEG8TjrKw1Z/+av0lbQItdqN6ThvMQSwR+qFkbWScj/mjZvqF/FSahUctX2ZrF19Pmb1lXMzm6QqN0I8VoI9wvCVXKX7WC50F1np2OGKatc/BDCAkpRSBUfVhj5SRp62esvT0lv6yG45KVMnn7DqZExmu+fK+CNpL2/n2sxv5n6l1zLdZauVjsso1a7/COAIRDFZJQy0n2EitQzoiVxF/IRqDeeu8j1lT65GbpABuTcVzj1y/99N9kmnTGPugthoP2dPrpLeZbWRrZl2sjkXuGoW8we5X2d9rs182IlMCW9+Ue0GiwCGL0q9qaD9HF+ltqGjHAcuhQpU9aZmUB/GyvNxSkeXqHbDQQDDF6Wubab6BcylDkUI8mCENFe7+RDACA3LjuIvXuPAMAHVbmEEMHxRSguaAAbSg2q3dQQwfJHUiWU4XFyWIyEaVLvuEMBeqRfZkCmSZqWGb1k/jmJLCzUngBa0WYK8Saba1UMARyBp1WKpE7BoQacHHZHko9r1jgBGKAjf5KAFHU9+3RRR7fqHAPaBfScoUuXma5I0S5QJWOmihhI2yrKiz6ECThaq3WAQwACQcLo3RFS7wSKA4Vkp/7iZgAXEix2+MT7sPg7MDODKqVW5dsc09eHB1q5lTVfvGtfcMUMMo1ozkslUufkaZokCCEupEyWbU9c1qt5gGRfA2cHXTnPC9jCZjP25zJApVfZYhEFBrHMkIWNkAJBuWTGIHb5NQVuIXRHnnmM/FwCAmDIqgFsL35bPzQ6ZYhHEAFCcTsfNnvGMQBkTwNpBakIQa0zLpwUNICxcb8xkVgXsBW1pAPAP630DZ0wAWy5nEecVYTWspuyLS9yVAghabfXL4pbO9QzuJacCbo7xYQDQZi+tROCMCeBAfuC0pUNRynrm7es/EiQDP0vAH8YEcGAz7ppXw5VTqyQgOjcQOovj44rN+9OFTWbMsaZ6vrjFDOhwJLMFnY8KYsuao4KYqthfXGzTpZSbKV4TMccErFCYsxNWWAfbN601zoWw/b9+7aiV5t2wKioHyRopfpdNBQyEj4meZjOqAg515p0KYiZrAa5xMxUd6VCiAAAQAElEQVQfOsNczIAOT3pa0MX4EcRsxtEqLtzpoboiphvXt73gSMyADo9RhzGocydzP/wqicqBIJ6uDoPQaU3bh1Y7pzeVSIVw3MfLGO9Lj1Jvokx/Tdx6To/DAnjRhj3228H/33j4/8cVLWizcR5wPs2CWP1vkCcvJeVYQvV3aO0f+4ZF78iw888UxFfclyBNPr5MJo8tO+LzKowLVcSzFm+338cxlLX2gDbwyNekMiuAw5qIVSpnwpZTFaup+UVazTrnAqfpDlVVT+qtS79egniK6wxoFa4qfHXazi0D2wnkWW9tF5NR/ZrPuApYp40bigPLmMS+QSgQxjozoZNiSNXpsnjW/YJki2MAF6p6tX+9pl9LvXda1yaGMROwzEcLWkdTGFtDplSrqtdLyyYpd6mlXnRpQ8dXqeO/pkzA8lL1uvk97N8nF8ZxqYyLUdezdJYQ0TBuFrSaiCUaomhr2pV60wzqzJApc7KNjRNFQ5pCmJnQ8VXq+K8JFbAK3pYTrQL/PcceqLSrr+hn//5RowVtPvOWIXnYgaXPuNH2WxScMJYUU23oUhDC8RSX9rPfLWetP4MBQaw1AYstKENl5DpgnXEIdXHoO+4Y+y3KINahc1yYidy0oRE/cQhgVfVGHb7NRRXE2tUvW1CGyswA1mxDOxcIJ4jVWGOcgjgJSm1DUwXHS6k3TVGN/6pWc9gtZzdUEIf552MCVjyYuRNW7i5M58XQ8iKhxoVVEB8/+fNGB3GSxmpKbUNTBSdTFBVwFOO9OpybhDCqYZ1rCjtghS9RW1EWq6xMD+K0zYamCo6XjYuWtfqcwVWnSdhMGO91K4y2NBOw4sHYANZtQ7c2UzMOFXHcMRacLKb+nOIYvs3Zs6YDCGHdOSXsgBU+cytgzTa0ulMvpbIyLYiTMhFLYTZ0spRS/Sql/tz9EPfwdQQVwm4x/hsNo1vQumMSbu7YmwcxVbE/VAVMFZwMpf58wmw/JyV8HX6H8Jrq+W6/hPHfiBgdwLpr0nTGF52Z01GFsRqzSeNkrFKrK5gtrNnPSQtfh18hrHsNYf1vNNqIyeoW1EjFSVUZkUpxac/2ndJ9xBDRUdavt/2mAllRs6nDaJf2HTdGOlZ0kyRQfw91Mdhdt7XV56rvre7PCsFa/dQLrT5HVb/qtRu0pIavw5nFrU5d0rVh0RKtELZqZ14lCJ3xs6C9rAn2IzRbVsZBbnmZpHFgxc1YMOPB5jFpeCDp4evwWglrVcBNx64ifOYvQ9KcjKX4fQFxNvcIavJW0pYOuBkLXvXUPIE51L8dUyZfpSV8HervqrummeVH8WJ2C9rR/eTaXBt6sri0N9eGVq3k9mWdxW9Oi1q9b9f066vfzys1lpaUNrTSsaI8dzFfWtJzaUWbQ4VvKa9n1X4OcvxXBdENp5dL2pw/rJPdil6/Y3/JX6M6aFr7P6+5Y5IgEvEI4IjGgkuhwl2FsPo9mo8ZKzqB3CEXvqYc5+YHN2PBQd4woXSq+q17b01Jzx07+TIJ0n0X95a06teljTy1alfJz9eZyGl3F+sXzhZEIjY7YXkZCw6zvdl8H2qd8eIktpDctChpRUev1NZz0EuP1LaNaeacZ1wqlh/FT3y2ovQwFqxCOIoJJU5F7EYSA1iNA7u5WBPC0XHz7yTIsV8VPKbv7RwGL+PBpWD5UbRitRe0bhWslLpDlp90Z0wntQp2s080G3REw4TqN22TrlpTShWsvYKC4wcjFa/DGDxUwUoUlZVOCCdtOZLDTcWkgoAQDpebfx9BVb+E75FUBRxIFczyo8jF7jQkL1WwEnYIB7luOG7ctqKj6FqklbrZKfV7HWj1S/jm1VoVrDP+i+jFYxZ0c3ULajLl40UymSrR4MxMVrNtw5DJ/belxBmlDjVjOGnLkRzq71XqrGhFfe+YGR0sN2t+1U3UqIvPkyAw7ltYv7I2BZclsfwovmJ5HrA6NstLKzrM9iYV8JHcti9V14JKOBjq++pmP+5Sx/HdovXcukJVMNVvfMUygBWvrWjTQzip48CK21a0QggHw82QjPqZBTb2S/i2Kt9YsPaETcZ/jRDbALZn73l8EYUVwrrLkZK8rZy6kBPC0XL72g9y4hVK0/J7VVezVhBf8RsDbsaqXzjXy3iw4lzQgxwTVuPObseBlYbcOGkYp8xExdnxy82NhvN9DGsMP6ncjPsqaserIOYk0Hp2p+VY8FuzHhAdjP+aIb4VcBOv48FK0JWwakGzK1Z+btYHO1ii5I3b8FWdisDGfglf15wqWHuYivazMWIfwIrX8WAljBDWkYYQVtUVIRwO1cZ3G760ns2ke21QRYvACIkIYDUe3JjJeG6pBHlR122ZJnkyVnM6F3n182LbytK5HUNXN0VsuGEeNRFr6K6NnP2bAMkIYMWHSVlKUCHspQ2dhipYXex1TtZxDtugGi5OZwJbkCcdEb7eMPkqGWI9CaslNSlL99jC5py1kX5vANG+rIvWZKykHVFYSMemv2ep5wc71CS3MCbTxZH6vrz/wkLX4RvkOb9suOFd/y5tZfZDC8UtJl+ZJTkVcBOrduYkr5OyHH5XVowDt05VwmdOv15r0o+6aXpr1sNUw03U90Gn8g1y3Feh+vVu4qnDxDXaz8ZJVAV8kDpg2odKWPG7slK/nrMdZqmSvDVlIc7yK52bj7RXw07VW6fRbQk8fKl+fTP31VVSu25Lyc+n+jVPMgNY8TmEnZmjXi/qum3opK8JzkdnnbDDz59ZnKiq9/0XXnd9k6eEEb5Uv/65+nv3l/7kXPVrD9HBKIlrQTfnZzta8WOCFmuC3dHZMau5tLSlnclobpYYNacmXAUZvvDXjF88LYi/5FbAjlwl7HW3rOb8qKx0q+C0taEd6u+tMzmruSRXxF6qXkVnHbZbVL/++tSVd7h6Pu1nMyU/gMWfLStb8nJBVzOrdSqVNLahHerGQ1Vobo4yzCdJQayCd/VTL3jaHzuM8FUCO1Q+hVT1q8Z/S0b72VipCGAliBBWdC/oTMbS42VyVnPNf27q47iEsTPBSlW8XoLXOdc3jPCl+vXX3FdWuQpgql9zpSaAlaBCWHEbxEzG0ue0pNX6aD+COA5h7ASv+nPqtpodzqYnYd3IUf36y1X7merXaKkKYCXIEFZKDWLVhqYK1tex2eYkfk1Qax7G6v2e3M8mk/vPz81Y3PxZDpyiVWv/efwIXiXsyVZUv/5y3X4WqSaAzZWRtKqcWpW1rDkSsD7jRhc8D9jtqTQO3W0bk0ztmb2mer4EpeXsdXVzpbuxSnNOG3n7+o8OfhzEmcdRvWYIYH+1Ofp7rp7fWDszvdf4GGgraaUOcMjdgGQHXzstVw1Pl4A41YsKYqV5GKuL+EZxH8DO/tBhjN/FhVPVBRXCTnXsaPlzK7S8rFiYBhG0+YQ10Sofwtc/rpcesfOV8bg7ygk6hFtqXhXrbBWoUAUXFnQ1HBdRv0aofv1F9Zs8qRsDzkeNkVjdT1bjJJV+7JzVmubjxGpcT2dsj7HgwtT3pfk4p5dlS3HkzHCOemONW8/tIfAHS4+SiQB21C2o8XvTjtboTMJqjhnRxakgdr4/KpSSvptY8+CN+saMPZ/9xdKjZCKAWwi7GvaCKrg0zrIlpyJMWhCbFLwOql//qPC9+gb2fU4iAjifCKphXVTB7iSpPW1i8CpUv/6a/dACqt+ESu8s6BLkXsgzcu9mhD1Jyw1mROtpHsJq0pbzfTSd+jmrPzs/73RQ1e9PfvlM6V/AzOdYYZacC6YGMTOi/aNCuK5mrTGB7AStc8MQh+CtvqKfwB9q8pWbAGbmc7zww9JgYhAHfZZrWjmB7Hzc/L2fnGBV750dvuJY5bL0yD9uw1dVv01dO8QEAeyBaUEc5YYLaeQEsRPQzT+ntPaziHPQFkL165+zr5xpt6BLRfUbP/zAfGBKENOKRpSofv1D9ZsOzIL2gb10qX7hjKhnTTszep3KCggTpx75x9WJR8LM57jKCnyj7kBVG6gxk5kU1WxEtQVj0jecgJmofv3Bns/pQQs6YHZ7WgmxRU0rGmFTle+t57D5hh/Y8zk9qIADZlfFTZVxWHeqqgJWa1uBsIzrQ+vZD1S/6cIYcIgOGysWqQ5yvFiFMNtUIiyM//rD1dgvE69ij9ZF1CqnVmUbGydauTDO/TCqxEe0ohEWlh95x6Yb6cNWlFGrub26UVXDuX9/lvg7Zsw2lUA8sOVkOnEHZTg/AvnM6dcLEBTW/3rnatMNWs+JwRiw4ZrGjedKxUlVuscjqiqYE5MQFMZ/vVGt57sfWljy81nzmxzMgo6J3Bix9h0vs6IRJMJXH63ndKMCjou6BTVedtpyNudglyz47YbTywV6rr7hT1K7bktpT6b1nDhUwDGi/vFZByZsaWGXLMAcqvXs6rAFwjdxCOCY8dKKVhbPup8Qhm9oP+uh9QyFAI6bmturvf5jZDwYiNaMX7rY8YrWc2IRwDHktRWtKmBVCQMIH61nOAjgmPLaimZmNPzAHtDu6JzzK0gsZkHHlcdZ0Qozo+EVa4DdYa9nNEcFHGP2P06Pd8jMjAbC4fakI8I3+QjgmPM6HqwwMxq6qH5LQ+sZ+RDACWDVzpxECANm0llyRPWbDgRwQnidlKUQwnBr0YY9gsJU+KqDFkpG+KYKAZwU6ljDTMbzJu2EMOAf1vuiGGZBJ4kPM6OVDYuW2jOjO1Z0E6CojMj5wzoJjuTmlCM1hGStueMqQaoQwAmjji70K4QVliihmH5lbQjgPNxOurJqZw4VpA4t6ATyY2a0opYosVkH4I7b8PVj6AjxRAAnlB8zoxVCGMUwCetwWsuN1P7uSCUCOMH8mBmtEMJA61huBLcYA06yugU1VveT52ZEJotHbFuJQtRmHGosOO2GT7qx9CcTvhAq4OTzaXmSQiWMfGa9tV3SjLW+0JURpEPl1KqsZc0Rn4ydfJmUVx4lgKqAbz2nh6SR2/C1lxvVzmTSFWz0jdLCx3a0wjIlONbv2J/KNjThC69oQaeJj+1ohZY00orwhR9oQadUZsiUObkffpX4hJZ0uqWpDe16kw3CFwVQAaeUX+uEHWoPaarh9ErLemCddb6ELwphDDjN6hfOloqTqnKVcKX4gKVKSPL5wDrhy2xnFEMLGr63oxVa0ulUfUU/SSLCF0GgAobvlbDCLOn0SloVTPgiKAQwDsiFsB+nKB32S+Za0mqmtEIQp8OijXsSsyRJzXS++oY/lXykoI3whQsEMA7y6yjDlhgbThe1LjjuRxSqqvfqG+6X2nVbSv4atcTPqp05W4ASEcA4jAphPzfscFANp0fcN+Zw3XKWpiMFOdUILhHAOJLaNat+4YygqmGCOPniWAXrtJztNb6ZzFWEL3QwCxpFZQdfOy0XwtMlIIOrTpMhVacLkidOm3PoVL1ssAGvqIBRVFAtaYczPqzeUxEni6qCFdNnRastJV1NtFLUBhtr7rhKAA8IayvYXQAABp1JREFUYLQuwJa0osKXIE4mNStaMTGEnZazel8qp+XMZCv4gRY0XAm6Je2gNZ0sk48vk8ljy8QEKnBn/PJpV8FrY4kRfEYAwz2fzxYuhiBODhNCWGesV2GWM4JAAENbWNWwooJYIYzjLaoQ1g1eJlohSIwBQ1tQG3fk44wTq7eGuq2ME8dU2GPCWrtZOZhohYBRAcMXYVbDDtrT8aaWKAUVxNrjvHJwotUMWs4IGgEM/6ix4cbGiWEHsaLCWFXFnMAUL363pL0Er42JVggRAQzfRVENN0cYx4sfIew1eKl6EQUCGIGJOogVJm+ZT43r11a/LP/y2dEy7ZvnuvpazxWvQtWLiBDACJwJQawQxuZwQtf5uLkfX3dO0SD2JXSFqhfRI4ARGlOCWFHtaadFTSAHr1jgFtIyiAleJA0BjFDZIawYEsTNORUy48fe6QRuIRNPHeY5dBWCF6YhgBEZkyrifJpXyYRycSpk62rWHravtykIXpiKAEbkTA/i5lqGsvO5NGgerE512/LzJiF4YToCGMYwuT1dCieImwdy3Crn5mHqVLQtP286ghdxQQDDOHEP4kLyBXRzhbbX1AnwQoGpQrXQ8+IUsvkQvIgbAhhGi1N7OmxOMMc9OL0gdBFnBDBiQQVx7kJblXvBVglSj+BFEhDAiB0VxmeO2jl93oougvQgdJE0BDBiaeeTEyz1/qeP9ZYD7/sIkkeFrv2e4EUCEcCInV1PTpiWuzBPb/l5wjg5zhy5Q/5p4pbqK3/4+CQBEqqtADFjFRgH/v5FHx18TxjHjwpd9bNT74E0oAJGrBSqfotxwliNGTNubA4ncJ2P89kvMqnrBS9UC5BAVMBIPOciL3Lg/YEg7mx/TIUcHhWyB952llzlthFRa8KrBUggKmDEijP5yi+dL3jB/jfgbP7BUif/6ARuPlTBSCoqYMRGU/vZN5lmrexmB7LPsH+PyqlV2cbGiepDQrl1VrMq9Qef+aj6+5/dOF18QhWMpKICRixse3JCVe5CPEd85FS/JWsWyooKZvU+TeHsBG3Gsqobs9m59ifzLA/KdSrUz6pKfEIVjCSiAkYs5F6oE4OqfkuWC5rGwysxu2o++OfKBbR617xybvq9qiRGSglZX8cBSkAVjCSiAobxdGY+tyaSiqpFQBfiBHdLpQS5VSCkVJi2/NzBcHX4uNFFEB0LqmAkDQEM4/k98SqnOtd+ZoOHgPndhlYIYSRJVgCDqepXfJahlRmK/U0tej81taKBRKAChrGCaD0rridfQVsQVbAav+90wQu+hzsQNipgGEmNIQYRvpkAfk0UFkS3Qb0uguiMAGGjEoBxgpjA46D6DV8AY/g2xoMRd1TAME5Q4Uv1G42gvu/qdaJu1gSIKaoBGCWIMUMH1W90gvy5MiaMuKIChjGCvkgLIhPEjGgHY8KIKyoCRC7IMV+FCskMQd5gKfycETcEMCIV1FKj5mg9myHoGy0HQYy44MKESDRdjFXbsEqCVy0hc5bf7BOZy0zdQ8K44WqmWgzCawItEcAIXViVkEmoyg4JuhUdF7wmQAAjVCFXQKZhD+omhPABhHC6EcAITcrD9yA2kEhnF6QYXhPpxDIkhILwPYQDBURU2LA07BBeE+lEAAPhq2IHJxHVeiWED+I1kUIEMEJB9Xs4Kp4DmsY/qwW8JlKIAEbg2KUoLyqeJk0T06oFVYJUIYAROIsLC1pBCCONCGAELsOFFSUghJE2BDAAY6gQZmIW0oIABiLCus/8mB2NtCCAETi1963gMARMcWkMYV4T6UMAI3BNlV61AC6oEFY7RElKXjtsSZk+BDBCEeSB7HHD/r+lUzdvaRgXpvpNJwIYoWDrwYOqacm7p25Y1LnOCX0NVXNDlk4cxoBQcRoSpyH5ISmvI7oh6UYAIxJpC2IutP6L+2uI1wQIYERKbcfYVmSi+jhpO2Y5494sNwqes92p6a8hXhNojgAGACACTMICACACBDAAABEggAEAiAABDABABAhgAAAiQAADABABAhgAgAgQwAAARIAABgAgAgQwAAARIIABAIgAAQwAQAQIYAAAIkAAAwAQAQIYAIAIEMAAAESAAAYAIAIEMAAAESCAAQCIAAEMAEAECGAAACJAAAMAEAECGACACBDAAABEgAAGACACBDAAABEggAEAiAABDABABAhgAAAiQAADABABAhgAgAgQwAAARIAABgAgAgQwAAARIIABAIgAAQwAQAQIYAAAIkAAAwAQAQIYAIAI/H8AAAD//3tFmEUAAAAGSURBVAMAnm1YgDQo8fYAAAAASUVORK5CYII=",
} as const;

function Bird({ size, running, fever }: { size: number; running: boolean; fever: boolean }) {
  return (
    <div role="img" aria-label="青い鳥" style={{ width: size, height: size * 0.82, position: "relative" }}>
      <img
        src={AOMARU.side}
        alt=""
        draggable={false}
        style={{ position: "absolute", right: 0, bottom: 0, height: "100%", width: "auto", display: "block" }}
      />
      <svg viewBox="0 0 200 164" aria-hidden="true" style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}>
        {/* マフラー（衣装1点。横向きPNGの首元に合わせて重ねる） */}
        <path className={running ? "scarf" : undefined} d="M148 96 L78 80 L84 98 L142 110 Z" fill="var(--coral)" stroke="var(--ink)" strokeWidth="5" strokeLinejoin="round" />
        {fever && (
          <g fill="var(--yellow)" stroke="var(--ink)" strokeWidth="3" strokeLinejoin="round">
            <path className="star-spin" d="M36 18 l4 10 10 1 -8 7 2 10 -8-6 -9 6 3-10 -8-7 10-1 Z" />
            <path className="star-spin" d="M168 8 l3 8 8 1 -6 5 2 8 -7-5 -7 5 2-8 -6-5 8-1 Z" />
          </g>
        )}
      </svg>
    </div>
  );
}

function Scene({
  running, fever, dashKey, stumbleKey, birdSize,
}: {
  running: boolean; fever: boolean; dashKey: number; stumbleKey: number; birdSize: number;
}) {
  return (
    <div className="pointer-events-none relative h-full w-full overflow-hidden" aria-hidden="true">
      {/* 太陽 */}
      <div className="absolute rounded-full" style={{
        width: 54, height: 54, right: 22, top: 2,
        background: "var(--yellow)", border: "3px solid var(--ink)",
      }} />
      {/* 雲 */}
      <svg className="cloud absolute" style={{ top: 10, left: 0 }} width="110" height="38" viewBox="0 0 110 38">
        <path d="M18 34 a14 14 0 0 1 2-28 a18 18 0 0 1 34-4 a15 15 0 0 1 26 8 a12 12 0 0 1 12 24 Z"
          fill="var(--paper)" stroke="var(--ink)" strokeWidth="3.5" strokeLinejoin="round" />
      </svg>
      <svg className="cloud cloud-slow absolute" style={{ top: 46, left: 0 }} width="76" height="28" viewBox="0 0 110 38">
        <path d="M18 34 a14 14 0 0 1 2-28 a18 18 0 0 1 34-4 a15 15 0 0 1 26 8 a12 12 0 0 1 12 24 Z"
          fill="var(--paper)" stroke="var(--ink)" strokeWidth="3.5" strokeLinejoin="round" />
      </svg>
      {/* 丘 */}
      <svg className="absolute bottom-0 left-0 w-full" height="64" viewBox="0 0 390 64" preserveAspectRatio="none">
        <path d="M0 64 L0 38 Q90 4 190 30 Q300 58 390 22 L390 64 Z" fill="var(--green)" stroke="var(--ink)" strokeWidth="3.5" />
      </svg>
      {/* 鳥 */}
      <div key={`d${dashKey}`} className={dashKey > 0 ? "dash-burst absolute" : "absolute"}
        style={{ left: "16%", bottom: 16 }}>
        <div key={`s${stumbleKey}`} className={stumbleKey > 0 ? "stumble" : undefined}>
          <div className={running ? "bird-bob" : "bird-idle"}>
            <Bird size={birdSize} running={running} fever={fever} />
          </div>
        </div>
      </div>
      {/* 地面の縞 */}
      <div className="absolute bottom-0 left-0 w-full overflow-hidden" style={{ height: 10 }}>
        <div className={running ? (fever ? "ground-track ground-fast" : "ground-track ground-running") : "ground-track"}
          style={{ display: "flex", gap: 28, width: "max-content" }}>
          {Array.from({ length: 24 }, (_, i) => (
            <div key={i} style={{ width: 28, height: 8, background: "var(--ink)", borderRadius: 4, flexShrink: 0 }} />
          ))}
        </div>
      </div>
    </div>
  );
}

function RankChips({ highlight, tier }: { highlight: Rank; tier: Tier }) {
  const table = RANK_TABLES[tier];
  const dMin = table[3]?.min ?? 0;
  return (
    <div className="pointer-events-none grid w-full grid-cols-5 gap-1.5" aria-label="ランク表">
      {table.map((r) => (
        <span key={r.rank} className="text-center" style={{
          border: "3px solid var(--ink)", borderRadius: 18, boxShadow: "0 3px 0 var(--ink)",
          background: r.rank === highlight ? "var(--yellow)" : "var(--paper)",
          padding: "5px 0", fontWeight: 800,
        }}>
          <span className="block" style={{ fontSize: 18, lineHeight: 1.1 }}>{r.rank}</span>
          <span className="block" style={{ fontSize: 14, lineHeight: 1.1 }}>
            {r.min > 0 ? `${r.min.toLocaleString()}〜` : `〜${(dMin - 1).toLocaleString()}`}
          </span>
        </span>
      ))}
    </div>
  );
}

/* 段位バー: いまの称号と、次の称号までの進み。盤面に残る深さ。 */
function DanBar({ points, gain }: { points: number; gain?: number }) {
  const dan = danOf(points);
  return (
    <div aria-label={`段位 ${dan.name}${dan.next ? `、次は${dan.next.name}まであと${dan.next.min - points}` : ""}`}>
      <div className="flex items-end justify-between">
        <span style={{ fontSize: 24, fontWeight: 900 }}>
          {dan.name}
          {gain !== undefined && gain > 0 && (
            <span style={{ fontSize: 18, color: "var(--green)", marginLeft: 8 }}>+{gain}</span>
          )}
        </span>
        <span style={{ fontSize: 14, fontWeight: 800 }}>
          {dan.next ? `次 ${dan.next.name} まで ${dan.next.min - points}` : "最高位"}
        </span>
      </div>
      <div className="mt-1 w-full overflow-hidden"
        style={{ height: 14, border: "3px solid var(--ink)", borderRadius: 18, background: "var(--paper)" }}>
        <div style={{
          height: "100%", width: `${dan.ratio * 100}%`,
          background: "var(--yellow)", transition: "width 0.6s ease-out",
        }} />
      </div>
    </div>
  );
}

type Phase = "title" | "count" | "play" | "result";

export function App() {
  const queryClient = useQueryClient();
  const bestQuery = useQuery({ queryKey: ["best"], queryFn: () => api.getBest({}) });
  const submit = useMutation({
    mutationFn: (r: {
      score: number; correct: number; total: number; maxCombo: number;
      distance: number; rank: Rank; tier: Tier;
    }) => api.submitResult(r),
    onSuccess: (data) => {
      setDanResult({ gain: data.danGain, points: data.progress.danPoints, isTierBest: data.isTierBest });
      queryClient.invalidateQueries({ queryKey: ["best"] });
    },
    onError: () => {},
  });

  const [phase, setPhase] = useState<Phase>("title");
  const [count, setCount] = useState(3);
  /* 桁の選択。開始した瞬間にロックされ、プレイ中は変えられない。 */
  const [tier, setTier] = useState<Tier>(() => {
    const v = Number(storageGet("kakezan-tier") ?? 1);
    return v === 2 || v === 3 ? v : 1;
  });
  const tierRef = useRef<Tier>(tier);
  const [wave, setWave] = useState<0 | 1 | 2>(0);
  const waveRef = useRef<0 | 1 | 2>(0);
  const [waveBanner, setWaveBanner] = useState<{ key: number; text: string } | null>(null);
  const [danResult, setDanResult] = useState<{ gain: number; points: number; isTierBest: boolean } | null>(null);
  const [question, setQuestion] = useState<Question>(() => makeQuestion(1, 0, null));
  const [remainMs, setRemainMs] = useState(GAME_MS);
  const [score, setScore] = useState(0);
  const [correct, setCorrect] = useState(0);
  const [total, setTotal] = useState(0);
  const [combo, setCombo] = useState(0);
  const [maxCombo, setMaxCombo] = useState(0);
  const [distance, setDistance] = useState(0);
  const [feverLeftMs, setFeverLeftMs] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [popup, setPopup] = useState<{ key: number; text: string; good: boolean } | null>(null);
  const [dashKey, setDashKey] = useState(0);
  const [stumbleKey, setStumbleKey] = useState(0);
  const [isNewBest, setIsNewBest] = useState(false);
  const [soundOn, setSoundOn] = useState(() => storageGet("kakezan-sound") !== "off");
  const [testResult, setTestResult] = useState<{ label: string; ok: boolean }[] | null>(null);
  const [shownScore, setShownScore] = useState(0);
  const [history, setHistory] = useState<{ a: number; b: number; ok: boolean }[]>([]);
  const [paused, setPaused] = useState(false);
  const [savePayload, setSavePayload] = useState<{
    score: number; correct: number; total: number; maxCombo: number;
    distance: number; rank: Rank; tier: Tier;
  } | null>(null);

  const elapsedRef = useRef(0); // プレイ経過ms（tick積算）
  const penaltyRef = useRef(0);
  const feverLeftRef = useRef(0);
  const lastTickRef = useRef(0);
  const questionAtRef = useRef(0);
  const lockedRef = useRef(false);
  const submittedRef = useRef(false);
  const stateRef = useRef({ score: 0, correct: 0, total: 0, maxCombo: 0, distance: 0 });
  const audioRef = useRef<AudioContext | null>(null);
  const comboRef = useRef(0);
  const answerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pausedRef = useRef(false);
  const pauseStartRef = useRef(0);
  const lastAnswerAtRef = useRef(-10_000);
  const transitionAtRef = useRef(-10_000);
  const runIdRef = useRef(0);
  const [viewportH, setViewportH] = useState(() =>
    typeof window === "undefined" ? 800 : window.innerHeight);
  useEffect(() => {
    const onResize = () => setViewportH(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // 短い画面でも選択肢・スタートボタンが画面内に収まるよう鳥を縮める
  const titleBird = viewportH < 700
    ? Math.max(80, viewportH * 0.14)
    : Math.max(110, Math.min(190, viewportH * 0.23));
  const playBird = viewportH < 700
    ? Math.max(74, viewportH * 0.13)
    : Math.max(100, Math.min(165, viewportH * 0.19));

  const fever = feverLeftMs > 0;
  const bestByTier = bestQuery.data?.progress.bestByTier ?? [0, 0, 0];
  const danPoints = danResult?.points ?? bestQuery.data?.progress.danPoints ?? 0;
  const tierBest = bestByTier[tier - 1] ?? 0;

  const beep = useCallback((freqs: number[], dur = 0.09) => {
    if (!soundOn) return;
    try {
      audioRef.current ??= new AudioContext();
      const ctx = audioRef.current;
      if (ctx.state === "suspended") void ctx.resume();
      freqs.forEach((f, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.value = f;
        gain.gain.setValueAtTime(0.16, ctx.currentTime + i * dur);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (i + 1) * dur);
        osc.connect(gain).connect(ctx.destination);
        osc.start(ctx.currentTime + i * dur);
        osc.stop(ctx.currentTime + (i + 1) * dur);
      });
    } catch { /* 音が出なくてもゲームは続く */ }
  }, [soundOn]);

  const finish = useCallback(() => {
    runIdRef.current += 1;
    if (answerTimerRef.current) clearTimeout(answerTimerRef.current);
    const s = stateRef.current;
    transitionAtRef.current = performance.now();
    pausedRef.current = false;
    setPaused(false);
    setPhase("result");
    beep([660, 880, 1100, 1320], 0.13);
    if (!submittedRef.current) {
      submittedRef.current = true;
      const runTier = tierRef.current;
      const runRank = rankOf(s.score, runTier);
      const prevTierBest = bestQuery.data?.progress.bestByTier[runTier - 1] ?? 0;
      setIsNewBest(s.score > prevTierBest && s.score > 0);
      /* 保存が返るまでの仮表示。返ってきたらサーバーの値に置き換わる。 */
      const gain = danGainOf(s.correct, runTier, runRank);
      setDanResult({
        gain,
        points: (bestQuery.data?.progress.danPoints ?? 0) + gain,
        isTierBest: s.score > prevTierBest && s.score > 0,
      });
      const payload = {
        score: s.score, correct: s.correct, total: s.total,
        maxCombo: s.maxCombo, distance: s.distance, rank: runRank, tier: runTier,
      };
      setSavePayload(payload);
      submit.mutate(payload);
    }
  }, [beep, bestQuery.data, submit]);

  const start = useCallback(() => {
    if (performance.now() - transitionAtRef.current < TRANSITION_GRACE_MS) return;
    transitionAtRef.current = performance.now();
    pausedRef.current = false;
    setPaused(false);
    lastAnswerAtRef.current = 0;
    runIdRef.current += 1;
    if (answerTimerRef.current) clearTimeout(answerTimerRef.current);
    comboRef.current = 0;
    stateRef.current = { score: 0, correct: 0, total: 0, maxCombo: 0, distance: 0 };
    setScore(0); setCorrect(0); setTotal(0); setCombo(0); setMaxCombo(0);
    setDistance(0); setPicked(null); setPopup(null); setIsNewBest(false); setHistory([]);
    setFeverLeftMs(0); feverLeftRef.current = 0; elapsedRef.current = 0; penaltyRef.current = 0;
    lockedRef.current = false; submittedRef.current = false;
    /* ここで桁をロックする。プレイ中に変える操作は置かない。 */
    tierRef.current = tier;
    waveRef.current = 0; setWave(0); setWaveBanner(null); setDanResult(null);
    setRemainMs(GAME_MS);
    setQuestion(makeQuestion(tier, 0, null));
    setCount(3);
    setPhase("count");
    beep([520], 0.1);
  }, [beep, tier]);

  const pause = useCallback(() => {
    if (pausedRef.current) return;
    pausedRef.current = true;
    pauseStartRef.current = performance.now();
    setPaused(true);
  }, []);

  const resume = useCallback(() => {
    if (!pausedRef.current) return;
    // 止まっていた分だけ問題の開始時刻をずらし、回答時間に含めない
    questionAtRef.current = Math.min(performance.now(), questionAtRef.current + performance.now() - pauseStartRef.current);
    lastTickRef.current = performance.now();
    pausedRef.current = false;
    setPaused(false);
  }, []);

  const goTitle = useCallback((force = false) => {
    if (!force && performance.now() - transitionAtRef.current < TRANSITION_GRACE_MS) return;
    transitionAtRef.current = performance.now();
    runIdRef.current += 1;
    if (answerTimerRef.current) clearTimeout(answerTimerRef.current);
    pausedRef.current = false;
    setPaused(false);
    setPhase("title");
  }, []);

  // タブ非表示・アプリ切替では自動で一時停止し、タイマーを進めない
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden && (phase === "play" || phase === "count")) pause();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [phase, pause]);

  // カウントダウン
  useEffect(() => {
    if (phase !== "count" || paused) return;
    if (count === 0) {
      elapsedRef.current = 0; penaltyRef.current = 0; feverLeftRef.current = 0;
      lastTickRef.current = performance.now();
      questionAtRef.current = performance.now();
      setPhase("play");
      beep([1040], 0.16);
      return;
    }
    const t = setTimeout(() => { setCount(count - 1); beep([520], 0.1); }, 550);
    return () => clearTimeout(t);
  }, [phase, count, beep, paused]);

  // タイマー: tickごとに実測差分を積算する。1tickの加算は120msまでなので、
  // 時計が大きく跳んでも残り時間は一気に減らない。
  useEffect(() => {
    if (phase !== "play" || paused) return;
    lastTickRef.current = performance.now();
    const iv = setInterval(() => {
      const now = performance.now();
      const delta = Math.min(120, Math.max(0, now - lastTickRef.current));
      lastTickRef.current = now;
      elapsedRef.current += delta;
      feverLeftRef.current = Math.max(0, feverLeftRef.current - delta);
      const remain = GAME_MS - elapsedRef.current - penaltyRef.current;
      setRemainMs(Math.max(0, remain));
      setFeverLeftMs(feverLeftRef.current);
      const nextWave = waveOf(elapsedRef.current);
      if (nextWave !== waveRef.current) {
        waveRef.current = nextWave;
        setWave(nextWave);
        setWaveBanner({ key: now, text: WAVE_LABEL[nextWave] });
        beep(nextWave === 2 ? [880, 1174, 1568] : [660, 990], 0.09);
        setTimeout(() => setWaveBanner((b) => (b?.key === now ? null : b)), 1100);
      }
      if (remain <= 0) {
        clearInterval(iv);
        finish();
      }
    }, 50);
    return () => clearInterval(iv);
  }, [phase, finish, paused, beep]);

  // 結果のスコアを数え上げる
  useEffect(() => {
    if (phase !== "result") return;
    setShownScore(0);
    const t0 = performance.now();
    const iv = setInterval(() => {
      const p = Math.min(1, (performance.now() - t0) / 800);
      setShownScore(Math.round(score * p));
      if (p >= 1) clearInterval(iv);
    }, 30);
    return () => clearInterval(iv);
  }, [phase, score]);

  const answer = useCallback((value: number) => {
    if (phase !== "play" || lockedRef.current || pausedRef.current) return;
    const now = performance.now();
    if (now - lastAnswerAtRef.current < ANSWER_MIN_INTERVAL_MS) return;
    lastAnswerAtRef.current = now;
    if (GAME_MS - elapsedRef.current - penaltyRef.current <= 0) return;
    lockedRef.current = true;
    setPicked(value);
    const s = stateRef.current;
    s.total += 1;
    setTotal(s.total);
    const isFever = feverLeftRef.current > 0;
    setHistory((h) => [{ a: question.a, b: question.b, ok: value === question.answer }, ...h].slice(0, 4));

    if (value === question.answer) {
      const dt = now - questionAtRef.current;
      const pts = pointsFor(dt, isFever, tierRef.current, waveRef.current);
      const dist = distanceFor(dt, isFever);
      s.score += pts; s.correct += 1; s.distance += dist;
      setScore(s.score); setCorrect(s.correct); setDistance(s.distance);
      const nextCombo = comboRef.current + 1;
      comboRef.current = nextCombo;
      setCombo(nextCombo);
      if (nextCombo > s.maxCombo) { s.maxCombo = nextCombo; setMaxCombo(nextCombo); }
      if (nextCombo % 5 === 0) {
        feverLeftRef.current = FEVER_MS;
        setFeverLeftMs(FEVER_MS);
        beep([880, 1100, 1320, 1760], 0.08);
        setPopup({ key: now, text: "フィーバー！", good: true });
      } else {
        beep([880, 1320], 0.07);
        setPopup({ key: now, text: `+${pts}`, good: true });
      }
      setDashKey((k) => k + 1);
      const runId = runIdRef.current;
      answerTimerRef.current = setTimeout(() => {
        if (runId !== runIdRef.current) return; // 終了・再開済みなら何もしない
        setPicked(null);
        lockedRef.current = false;
        questionAtRef.current = performance.now();
        setQuestion((prev) => makeQuestion(tierRef.current, elapsedRef.current, prev));
      }, 190);
    } else {
      comboRef.current = 0;
      setCombo(0);
      feverLeftRef.current = 0;
      setFeverLeftMs(0);
      const penalty = waveRef.current === 2 ? LAST_WAVE_PENALTY_MS : WRONG_PENALTY_MS;
      penaltyRef.current += penalty;
      setRemainMs(Math.max(0, GAME_MS - elapsedRef.current - penaltyRef.current));
      setStumbleKey((k) => k + 1);
      beep([220, 165], 0.12);
      setPopup({ key: now, text: `−${penalty / 1000}びょう`, good: false });
      const runId = runIdRef.current;
      answerTimerRef.current = setTimeout(() => {
        if (runId !== runIdRef.current) return;
        setPicked(null);
        lockedRef.current = false;
        questionAtRef.current = performance.now();
        setQuestion((prev) => makeQuestion(tierRef.current, elapsedRef.current, prev));
      }, 700);
    }
  }, [phase, question, beep]);

  // キーボード 1/2/3
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const idx = ["1", "2", "3"].indexOf(e.key);
      if (idx >= 0) {
        const v = question.choices[idx];
        if (v !== undefined) answer(v);
      }
      const onButton = e.target instanceof HTMLElement && e.target.closest("button") !== null;
      if (e.key === "Enter" && !onButton && (phase === "title" || phase === "result")) start();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [answer, question, phase, start]);

  const remainSec = Math.ceil(remainMs / 1000);
  const timeRatio = remainMs / GAME_MS;
  const rank = rankOf(score, tier);
  const accuracy = total > 0 ? Math.round((correct / total) * 100) : 0;

  const danGain = danResult?.gain ?? 0;
  const danBeforeName = danOf(Math.max(0, danPoints - danGain)).name;
  const danNowName = danOf(danPoints).name;
  const promoted = phase === "result" && danGain > 0 && danBeforeName !== danNowName;

  const frameBtn = {
    border: "3px solid var(--ink)",
    borderRadius: 18,
    boxShadow: "0 5px 0 var(--ink)",
    fontWeight: 800,
  } as const;

  return (
    <div className="relative mx-auto flex w-full max-w-[430px] flex-col overflow-hidden select-none"
      onContextMenu={(e) => e.preventDefault()}
      style={{
        touchAction: "manipulation",
        WebkitTouchCallout: "none",
        height: "100dvh",
        background: phase === "play" && (fever || wave === 2) ? "var(--yellow)" : "var(--paper)",
        color: "var(--ink)",
        borderLeft: "3px solid var(--ink)",
        borderRight: "3px solid var(--ink)",
        transition: "background 0.25s",
      }}>

      {phase === "title" && (
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden px-5 pb-safe pt-safe">
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="flex items-start justify-between pt-3">
            <div style={{ fontSize: 14, fontWeight: 800 }}>
              {tierBest > 0 ? `${TIERS[tier - 1]?.label}ベスト ${tierBest.toLocaleString()}てん` : "まだ記録なし"}
            </div>
            <button type="button" aria-label={soundOn ? "音を消す" : "音を出す"}
              onClick={() => {
                const next = !soundOn;
                setSoundOn(next);
                storageSet("kakezan-sound", next ? "on" : "off");
              }}
              style={{ ...frameBtn, background: "var(--paper)", fontSize: 14, padding: "6px 14px", boxShadow: "0 3px 0 var(--ink)" }}>
              音 {soundOn ? "あり" : "なし"}
            </button>
          </div>

          <h1 className="text-center" style={{ fontSize: "clamp(34px, 10.5vw, 44px)", lineHeight: 1.05, fontWeight: 900, letterSpacing: "-0.02em", whiteSpace: "nowrap" }}>
            かけざん<span style={{ color: "var(--blue)" }}>ダッシュ</span>
          </h1>

          <div className="w-full shrink-0" style={{ height: titleBird * 1.0 }}>
            <Scene running={false} fever={false} dashKey={0} stumbleKey={0} birdSize={titleBird} />
          </div>

          <p className="text-center" style={{ fontSize: 22, fontWeight: 900, whiteSpace: "nowrap" }}>
            桁を選べ。<span style={{ color: "var(--coral)" }}>難しいほど点が高い</span>
          </p>

          {/* 桁カード: 例・倍率・その桁のベスト。選んだ桁で60秒走り切る。 */}
          <div className="mt-3 grid grid-cols-3 gap-2.5" role="group" aria-label="桁を選ぶ">
            {TIERS.map((t) => {
              const selected = tier === t.tier;
              const best = bestByTier[t.tier - 1] ?? 0;
              return (
                <button key={t.tier} type="button" aria-pressed={selected}
                  aria-label={`${t.label}、例 ${t.example}、点数${t.mult}倍${best > 0 ? `、ベスト${best.toLocaleString()}点` : ""}`}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.preventDefault();
                    setTier(t.tier);
                    storageSet("kakezan-tier", String(t.tier));
                    beep([440 + t.tier * 180], 0.08);
                  }}
                  onClick={(e) => {
                    if (e.detail !== 0) return;
                    setTier(t.tier);
                    storageSet("kakezan-tier", String(t.tier));
                  }}
                  style={{
                    ...frameBtn,
                    background: selected ? "var(--yellow)" : "var(--paper)",
                    boxShadow: selected ? "0 5px 0 var(--ink)" : "0 3px 0 var(--ink)",
                    padding: "10px 2px 8px",
                    transform: selected ? "translateY(-3px)" : undefined,
                  }}>
                  <span className="block" style={{ fontSize: 24, lineHeight: 1.1, fontWeight: 900 }}>{t.label}</span>
                  <span className="block" style={{ fontSize: 14, lineHeight: 1.3 }}>{t.example}</span>
                  <span className="block" style={{ fontSize: 18, lineHeight: 1.2, fontWeight: 900, color: "var(--coral)" }}>
                    点 ×{t.mult}
                  </span>
                  <span className="block" style={{ fontSize: 14, lineHeight: 1.3 }}>
                    {best > 0 ? best.toLocaleString() : "―"}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-center" style={{ fontSize: 14, fontWeight: 700 }}>
            60びょう・3択。ラストは点×2、ミス −4びょう
          </p>
          <div className="mt-3"><DanBar points={danPoints} /></div>
          <div className="mt-3 pb-2"><RankChips highlight="S" tier={tier} /></div>
          </div>

          <div className="shrink-0 pb-4">
            <button type="button"
              onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); start(); } }}
              onClick={(e) => { if (e.detail === 0) start(); }}
              style={{ ...frameBtn, background: "var(--coral)", color: "var(--paper)", fontSize: "clamp(32px, 6dvh, 40px)", width: "100%", padding: "clamp(10px, 2dvh, 14px) 0" }}>
              スタート
            </button>
            <button type="button"
              onClick={() => setTestResult(runSelfTest())}
              style={{ fontSize: 14, fontWeight: 800, width: "100%", padding: "10px 0 2px", textDecoration: "underline", textUnderlineOffset: 4 }}>
              自己テストを走らせる
            </button>
            {testResult && (
              <ul className="pop-in mt-1 max-h-[22dvh] overflow-y-auto" style={{ border: "3px solid var(--ink)", borderRadius: 18, background: "var(--paper)", padding: "10px 14px" }}
                aria-label="自己テスト結果">
                {testResult.map((r) => (
                  <li key={r.label} style={{ fontSize: 14, fontWeight: 700, color: r.ok ? "var(--green)" : "var(--coral)" }}>
                    {r.ok ? "○" : "×"} {r.label}
                  </li>
                ))}
                <li style={{ fontSize: 14, fontWeight: 900 }}>
                  {testResult.every((r) => r.ok) ? "ぜんぶ合格！" : "不合格あり"}
                </li>
              </ul>
            )}
          </div>
        </main>
      )}

      {(phase === "count" || phase === "play") && (
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden px-5 pb-safe pt-safe">
          {/* HUD */}
          <div className="flex items-end justify-between pt-3">
            <div>
              <div style={{ fontSize: 14, fontWeight: 800 }}>てんすう <span style={{ color: "var(--coral)" }}>{TIERS[tier - 1]?.label} ×{tierMult(tier)}{wave === 2 && phase === "play" ? "×2" : ""}</span></div>
              <div style={{ fontSize: "clamp(32px, 6dvh, 40px)", lineHeight: 1, fontWeight: 900 }}>{score.toLocaleString()}</div>
            </div>
            <div className="text-center">
              <div style={{ fontSize: 14, fontWeight: 800 }}>のこり</div>
              <div style={{
                fontSize: "clamp(32px, 6dvh, 40px)", lineHeight: 1, fontWeight: 900,
                color: remainSec <= 10 && phase === "play" ? "var(--coral)" : "var(--ink)",
              }}>
                {phase === "count" ? 60 : remainSec}
                <span style={{ fontSize: 18 }}>びょう</span>
              </div>
            </div>
            <div className="text-right">
              <div style={{ fontSize: 14, fontWeight: 800 }}>きょり</div>
              <div style={{ fontSize: "clamp(32px, 6dvh, 40px)", lineHeight: 1, fontWeight: 900 }}>
                {distance}<span style={{ fontSize: 18 }}>m</span>
              </div>
            </div>
          </div>

          {/* 時間バーは3波セグメント。進むほど波が満ちる。 */}
          <div className="mt-2 flex w-full gap-1.5"
            role="progressbar" aria-label={`のこり時間 ${remainSec}びょう、${WAVE_LABEL[wave]}`}
            aria-valuenow={remainSec} aria-valuemin={0} aria-valuemax={60}>
            {[0, 1, 2].map((i) => {
              const elapsedRatio = phase === "count" ? 0 : 1 - timeRatio;
              const fill = Math.max(0, Math.min(1, elapsedRatio * 3 - i));
              return (
                <div key={i} className="flex-1">
                  <div className="w-full overflow-hidden"
                    style={{ height: 14, border: "3px solid var(--ink)", borderRadius: 18, background: "var(--paper)" }}>
                    <div style={{
                      height: "100%", width: `${fill * 100}%`,
                      background: i === 2 ? "var(--coral)" : "var(--blue)",
                      transition: "width 0.06s linear",
                    }} />
                  </div>
                  <div className="text-center" style={{
                    fontSize: 14, lineHeight: 1.25,
                    fontWeight: wave === i && phase === "play" ? 900 : 700,
                    color: wave === i && phase === "play" ? "var(--coral)" : "var(--ink)",
                  }}>
                    {i === 0 ? "第1波" : i === 1 ? "第2波" : "ラスト×2"}
                  </div>
                </div>
              );
            })}
          </div>

          {/* コンボ / フィーバー */}
          <div className="mt-2 flex h-9 items-center justify-between">
            <div className="flex items-center gap-1.5" aria-label={`コンボ ${combo}`}>
              {Array.from({ length: 5 }, (_, i) => (
                <span key={i} className="rounded-full" style={{
                  width: 16, height: 16, border: "3px solid var(--ink)",
                  background: fever || combo % 5 > i || (combo > 0 && combo % 5 === 0) ? "var(--yellow)" : "var(--paper)",
                }} />
              ))}
              <span style={{ fontSize: 18, fontWeight: 900, marginLeft: 4 }}>
                {combo >= 2 ? `${combo}れんぞく` : ""}
              </span>
            </div>
            <span className="flex items-center gap-2">
              {fever && (
                <span className="fever-pulse pointer-events-none" style={{
                  ...frameBtn, background: "var(--coral)", color: "var(--paper)",
                  fontSize: 18, padding: "3px 14px", boxShadow: "0 3px 0 var(--ink)",
                }}>
                  フィーバー {Math.ceil(feverLeftMs / 1000)}
                </span>
              )}
              <button type="button" aria-label="一時停止"
                onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); pause(); } }}
                onClick={(e) => { if (e.detail === 0) pause(); }}
                style={{ ...frameBtn, background: "var(--paper)", fontSize: 14, padding: "5px 12px", boxShadow: "0 3px 0 var(--ink)" }}>
                一時停止
              </button>
            </span>
          </div>

          <div className="relative min-h-0 w-full flex-1" style={{ maxHeight: playBird * 1.75 }}>
            <Scene running={phase === "play"} fever={fever} dashKey={dashKey} stumbleKey={stumbleKey} birdSize={playBird} />
            {waveBanner && (
              <div key={waveBanner.key} className="pop-in pointer-events-none absolute inset-x-0 text-center"
                aria-live="assertive"
                style={{ top: "18%", fontSize: 40, fontWeight: 900, color: "var(--coral)", WebkitTextStroke: "2px var(--ink)" }}>
                {waveBanner.text}
              </div>
            )}
            {popup && (
              <div key={popup.key} className="float-up pointer-events-none absolute" aria-hidden="true"
                style={{
                  left: "54%", bottom: 96, fontSize: 40, fontWeight: 900,
                  color: popup.good ? "var(--green)" : "var(--coral)",
                  WebkitTextStroke: "2px var(--ink)",
                }}>
                {popup.text}
              </div>
            )}
          </div>

          {phase === "count" ? (
            <>
              <div className="flex flex-1 items-center justify-center">
                <div key={count} className="count-zoom" style={{ fontSize: 72, fontWeight: 900 }} aria-live="assertive">
                  {count > 0 ? count : "ゴー！"}
                </div>
              </div>
              <div className="mt-auto grid grid-cols-3 gap-3 pb-4" aria-hidden="true">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="text-center" style={{ ...frameBtn, background: "var(--paper)", fontSize: "clamp(32px, 6dvh, 40px)", padding: "clamp(10px, 2.2dvh, 18px) 0" }}>
                    ？
                    <span className="block" style={{ fontSize: 14, fontWeight: 800 }}>{i}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="text-center" aria-live="polite" aria-label={`問題 ${question.a} かける ${question.b}`}>
                <span style={{ fontSize: tier === 1 ? "clamp(48px, 9dvh, 72px)" : tier === 2 ? "clamp(44px, 8dvh, 64px)" : "clamp(36px, 7dvh, 54px)", fontWeight: 900, lineHeight: 1.05, whiteSpace: "nowrap" }}>
                  {question.a}×{question.b}＝
                  <span style={{ color: picked === question.answer ? "var(--green)" : "var(--coral)" }}>
                    {picked !== null ? question.answer : "？"}
                  </span>
                </span>
              </div>
              <div className="pointer-events-none mt-2 flex min-h-[40px] flex-wrap items-start justify-center gap-2" aria-label="直近の回答">
                {history.map((h, i) => (
                  <span key={`${h.a}-${h.b}-${i}`} style={{
                    border: "3px solid var(--ink)", borderRadius: 18, padding: "4px 12px",
                    fontSize: tier === 3 ? 14 : 18, fontWeight: 800,
                    background: h.ok ? "var(--green)" : "var(--coral)", color: "var(--paper)",
                    opacity: 1 - i * 0.14,
                  }}>
                    {h.a}×{h.b}＝{h.a * h.b} {h.ok ? "○" : "×"}
                  </span>
                ))}
              </div>
              <div className="mt-auto grid grid-cols-3 gap-3 pb-4">
                {question.choices.map((v, i) => {
                  const isAnswer = v === question.answer;
                  const isPicked = v === picked;
                  const bg = picked === null
                    ? "var(--paper)"
                    : isAnswer ? "var(--green)" : isPicked ? "var(--coral)" : "var(--paper)";
                  return (
                    <button key={`${question.a}-${question.b}-${v}`} type="button"
                      aria-label={`答え ${v}`}
                      onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); answer(v); } }}
                      onClick={(e) => { if (e.detail === 0) answer(v); }}
                      style={{
                        ...frameBtn, background: bg,
                        color: picked !== null && (isAnswer || isPicked) ? "var(--paper)" : "var(--ink)",
                        fontSize: tier === 3 ? "clamp(26px, 5dvh, 36px)" : "clamp(32px, 6dvh, 40px)", padding: "clamp(10px, 2.2dvh, 18px) 0",
                      }}>
                      {v}
                      <span className="block" style={{ fontSize: 14, fontWeight: 800 }}>{i + 1}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </main>
      )}

      {phase === "result" && (
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden px-5 pb-safe pt-safe">
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="relative pt-4 text-center">
            <div style={{ fontSize: 24, fontWeight: 900 }}>{TIERS[tier - 1]?.label} おわり！</div>
            {isNewBest && (
              <span className="pop-in inline-block" style={{
                ...frameBtn, background: "var(--yellow)", fontSize: 18,
                padding: "4px 16px", boxShadow: "0 3px 0 var(--ink)", marginTop: 6,
              }}>
                ベスト更新！
              </span>
            )}
            {/* ランク印 */}
            <div className="stamp-in pointer-events-none absolute" aria-label={`ランク ${rank}`}
              style={{
                right: 2, top: 8, width: 104, height: 104, borderRadius: "50%", zIndex: 2,
                border: "5px solid var(--coral)", color: "var(--coral)",
                display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
                background: "var(--paper)",
              }}>
              <span style={{ fontSize: 14, fontWeight: 900, lineHeight: 1 }}>ランク</span>
              <span style={{ fontSize: 72, fontWeight: 900, lineHeight: 0.95 }}>{rank}</span>
            </div>
          </div>

          <div className="w-full shrink-0" style={{ height: playBird * 1.42 }}>
            <Scene running={false} fever={rank === "S"} dashKey={0} stumbleKey={0} birdSize={playBird} />
          </div>

          <div className="text-center">
            <span style={{ fontSize: "clamp(48px, 9dvh, 72px)", fontWeight: 900, lineHeight: 1 }}>{shownScore.toLocaleString()}</span>
            <span style={{ fontSize: 24, fontWeight: 900 }}>てん</span>
          </div>
          <p className="text-center" style={{ fontSize: 14, fontWeight: 800 }}>
            {TIERS[tier - 1]?.label}ベスト {Math.max(tierBest, score).toLocaleString()}てん
            {bestQuery.data?.best ? `　・　${bestQuery.data.best.plays}かい目` : ""}
          </p>
          {promoted && (
            <div className="pop-in mt-2 text-center">
              <span style={{
                ...frameBtn, background: "var(--coral)", color: "var(--paper)",
                fontSize: 24, padding: "6px 22px", display: "inline-block",
              }}>
                昇級！ {danNowName}
              </span>
            </div>
          )}
          <div className="mt-3"><DanBar points={danPoints} gain={danGain} /></div>
          {history.length > 0 && (
            <div className="pointer-events-none mt-3 flex flex-wrap justify-center gap-2" aria-label="直近の回答">
              {history.map((h, i) => (
                <span key={`${h.a}-${h.b}-${i}`} style={{
                  border: "3px solid var(--ink)", borderRadius: 18, padding: "4px 12px",
                  fontSize: tier === 3 ? 14 : 18, fontWeight: 800,
                  background: h.ok ? "var(--green)" : "var(--coral)", color: "var(--paper)",
                }}>
                  {h.a}×{h.b}＝{h.a * h.b} {h.ok ? "○" : "×"}
                </span>
              ))}
            </div>
          )}
          {submit.isPending && (
            <p className="text-center" style={{ fontSize: 14, fontWeight: 800 }}>記録を保存中…</p>
          )}
          {submit.isError && savePayload && (
            <div className="mt-2 flex items-center justify-center gap-3" role="alert"
              style={{ border: "3px solid var(--ink)", borderRadius: 18, background: "var(--yellow)", padding: "8px 12px" }}>
              <span style={{ fontSize: 14, fontWeight: 900 }}>記録の保存に失敗しました</span>
              <button type="button" aria-label="記録の保存を再試行"
                onClick={() => submit.mutate(savePayload)}
                style={{ ...frameBtn, background: "var(--paper)", fontSize: 14, padding: "5px 14px", boxShadow: "0 3px 0 var(--ink)" }}>
                再試行
              </button>
            </div>
          )}

          <div className="mt-3 grid grid-cols-2 gap-3">
            {[
              { label: "せいかい", value: `${correct} / ${total}` },
              { label: "せいかいりつ", value: `${accuracy}%` },
              { label: "さいだいコンボ", value: `${maxCombo}れんぞく` },
              { label: "走ったきょり", value: `${distance}m` },
            ].map((s) => (
              <div key={s.label} className="text-center"
                style={{ border: "3px solid var(--ink)", borderRadius: 18, background: "var(--paper)", padding: "12px 4px" }}>
                <div style={{ fontSize: 14, fontWeight: 800 }}>{s.label}</div>
                <div style={{ fontSize: 24, fontWeight: 900 }}>{s.value}</div>
              </div>
            ))}
          </div>

          {/* ランク表 */}
          <div className="mt-3 pb-2"><RankChips highlight={rank} tier={tier} /></div>
          </div>

          <div className="shrink-0 pb-4">
            <button type="button"
              onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); start(); } }}
              onClick={(e) => { if (e.detail === 0) start(); }}
              style={{ ...frameBtn, background: "var(--coral)", color: "var(--paper)", fontSize: "clamp(32px, 6dvh, 40px)", width: "100%", padding: "clamp(10px, 2dvh, 12px) 0" }}>
              もういっかい
            </button>
            <button type="button"
              onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); goTitle(); } }}
              onClick={(e) => { if (e.detail === 0) goTitle(); }}
              style={{ ...frameBtn, background: "var(--paper)", fontSize: 18, width: "100%", padding: "10px 0", marginTop: 12 }}>
              タイトルへ
            </button>
          </div>
        </main>
      )}
      {paused && (phase === "play" || phase === "count") && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center px-5 pb-safe pt-safe"
          style={{ background: "var(--paper)" }} role="dialog" aria-label="一時停止中">
          <div style={{ fontSize: 40, fontWeight: 900 }}>一時停止中</div>
          <p className="mt-2 text-center" style={{ fontSize: 14, fontWeight: 800 }}>
            タイマーは止まっています
          </p>
          <button type="button" aria-label="再開する"
            onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); resume(); } }}
            onClick={(e) => { if (e.detail === 0) resume(); }}
            style={{ ...frameBtn, background: "var(--coral)", color: "var(--paper)", fontSize: 40, width: "100%", maxWidth: 350, padding: "12px 0", marginTop: 24 }}>
            再開する
          </button>
          <button type="button" aria-label="やめてタイトルへ"
            onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); goTitle(true); } }}
            onClick={(e) => { if (e.detail === 0) goTitle(true); }}
            style={{ ...frameBtn, background: "var(--paper)", fontSize: 18, width: "100%", maxWidth: 350, padding: "10px 0", marginTop: 12 }}>
            やめてタイトルへ
          </button>
        </div>
      )}
    </div>
  );
}
