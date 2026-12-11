import { describe, expect, it } from "vitest";
import { COLORS, generateRound, openingRound } from "../src/logic/round";

/** テストを決定的にするための疑似乱数（呼び出しごとに巡回する） */
function sequentialRng(values: number[]): () => number {
  let i = 0;
  return () => {
    const v = values[i % values.length]!;
    i += 1;
    return v;
  };
}

describe("openingRound", () => {
  it("文字の意味とインク色が必ず一致し、正解はその色になる", () => {
    const base = generateRound(sequentialRng([0.1, 0.9, 0.1]));
    for (const v of [0, 0.2, 0.4, 0.6, 0.8, 0.99]) {
      const round = openingRound(base, sequentialRng([v]));
      expect(round.promptWord).toBe(round.promptInk);
      expect(round.correctColorId).toBe(round.promptWord);
    }
  });

  it("judgeMode は base を引き継ぐ（意味・色どちらの判定でも正解が同じ）", () => {
    const contentBase = { ...generateRound(sequentialRng([0.1, 0.9, 0.1])), judgeMode: "content" as const };
    const colorBase = { ...contentBase, judgeMode: "color" as const };
    expect(openingRound(contentBase, sequentialRng([0.5])).judgeMode).toBe("content");
    expect(openingRound(colorBase, sequentialRng([0.5])).judgeMode).toBe("color");
  });

  it("選ばれる色は COLORS の範囲内", () => {
    const base = generateRound(sequentialRng([0.1, 0.9, 0.1]));
    const ids = new Set(COLORS.map((c) => c.id));
    for (const v of [0, 0.17, 0.34, 0.51, 0.68, 0.85]) {
      expect(ids.has(openingRound(base, sequentialRng([v])).promptWord)).toBe(true);
    }
  });
});
