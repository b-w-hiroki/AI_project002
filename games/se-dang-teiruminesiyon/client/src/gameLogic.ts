// Pure game rules for 色当てイルミネーション.
// A sequence is a list of steps; each step is 1 bulb, or 2 bulbs lit at
// once (a "和音" chord step, tapped in any order).

export type Step = number[];

export const START_LENGTH = 3;
export const START_LIVES = 3;
export const REPLAYS_PER_ROUND = 1;
/** 「もう一度見る」の代償。賭けて進むか、点を使って確かめるか。 */
export const REPLAY_COST = 100;
/** ライフ回復の代償。回復は無料ではない。 */
export const RECOVER_COST = 500;
/** 金の電球を正しく押したときの驚きボーナス（1ラウンド1回）。 */
export const GOLD_BONUS = 200;
export const GOLD_BULB = 1;
/** 賭けた次のラウンドは順番がこれだけ長くなり、クリアボーナス2倍。 */
export const BET_EXTRA_LENGTH = 2;

/**
 * 時間の波（歌の長さ）：導入は短い歌（3→4音）、3〜4で点灯が進み、
 * 5で逆再生の山場、6は長さ据え置きの緩和（和音登場）、
 * 7〜9で伸び、10で逆再生、11は緩和、12以降は長い歌。
 */
const LENGTH_TABLE = [3, 4, 5, 6, 7, 7, 8, 9, 10, 11, 11, 13];

export function sequenceLength(round: number): number {
  if (round <= LENGTH_TABLE.length) return LENGTH_TABLE[round - 1] ?? START_LENGTH;
  return 13 + (round - LENGTH_TABLE.length) * 2;
}

/** 緩和ラウンド（長さが増えない息継ぎ）。 */
export function isReliefRound(round: number): boolean {
  return round === 6 || round === 11;
}

/** 山場ラウンド（逆再生・和音・長蛇）。あおまるが緊張する。 */
export function isClimaxRound(round: number): boolean {
  return isReverseRound(round) || chordsEnabled(round) || round >= 12;
}

/** あおまる商店街の建物。ラウンドをクリアするたび1棟点く。 */
export const BUILDINGS = [
  "パン屋",
  "本屋",
  "花屋",
  "喫茶店",
  "玩具屋",
  "薬局",
  "文房具屋",
  "ケーキ屋",
  "時計屋",
  "雑貨屋",
  "銭湯",
  "あおまる堂",
] as const;

export function buildingForRound(round: number): number {
  return Math.min(round - 1, BUILDINGS.length - 1);
}

/** 電球は全8音。建物には1棟ごとに「店の音」がある（12棟で一巡して戻る）。 */
export const BULB_COUNT = 8;

export function buildingBulb(buildingIndex: number): number {
  return ((buildingIndex % BULB_COUNT) + BULB_COUNT) % BULB_COUNT;
}

/**
 * 第2周「点いた店が次の歌を照らす」：点灯済み建物の音は、次の歌の再生時に
 * 長く明るく光る手がかりになる。賭け（アンコール）を選ぶと手がかりは消える
 * （建物の点灯自体は盤面に残る）。手がかりは光の強さだけで伝え、文字は増やさない。
 */
export function clueBulbs(
  litBuildings: Iterable<number>,
  bet: boolean,
): Set<number> {
  if (bet) return new Set();
  const clues = new Set<number>();
  for (const b of litBuildings) clues.add(buildingBulb(b));
  return clues;
}

/** 全12棟点灯＝フィナーレ。虹色点灯を山場にする合図。 */
export function isFinale(litBuildingCount: number): boolean {
  return litBuildingCount >= BUILDINGS.length;
}

/** Bulbs unlock in stages: 4 colors, then 6 (round 4), then 8 (round 8). */
export function activeColorCount(round: number): number {
  if (round >= 8) return 8;
  if (round >= 4) return 6;
  return 4;
}

export function isReverseRound(round: number): boolean {
  return round % 5 === 0;
}

export function chordsEnabled(round: number): boolean {
  return round >= 6 && !isReverseRound(round);
}

/** 再生テンポは一定。難しさは速さではなく歌の長さで上げる。 */
export const PLAYBACK_INTERVAL_MS = 560;
/** 覚える単位（チャンク）。この音数ごとに一拍の間を置く。 */
export const CHUNK_SIZE = 3;
export const CHUNK_GAP_MS = 380;

export function playbackInterval(_round: number): number {
  return PLAYBACK_INTERVAL_MS;
}

/** i番目の音が鳴る時刻（開始からのms）。チャンクの切れ目に間が入る。 */
export function playbackTimeMs(stepIndex: number): number {
  return stepIndex * PLAYBACK_INTERVAL_MS + Math.floor(stepIndex / CHUNK_SIZE) * CHUNK_GAP_MS;
}

/**
 * 光る歌を作る。電球は五音階（ド・レ・ミ・ソ・ラ…）に固定されているので、
 * どの順でも歌になる。さらに音程は小さな歩み（±1〜2音）を中心にし、
 * 最後は主音へ寄せて「歌として覚えられる輪郭」にする。
 */
export function createSequence(
  round: number,
  rng: () => number = Math.random,
  extraLength = 0,
  clues: Iterable<number> = [],
): Step[] {
  const colors = activeColorCount(round);
  const length = sequenceLength(round) + extraLength;
  const maxChords = chordsEnabled(round) ? Math.max(1, Math.floor(length / 3)) : 0;
  // 歌い出しは主音まわり（ド・ミ・ラ）から。
  const starts = [0, 2, 4].filter((n) => n < colors);
  let note = starts[Math.floor(rng() * starts.length)] ?? 0;
  const steps: Step[] = [];
  let chords = 0;
  let runOfSame = 0;
  for (let i = 0; i < length; i++) {
    if (i > 0) {
      if (i === length - 1 && length >= 4) {
        // 終わりは主音（ド=0、上のド=5）へ寄せて解決感を出す。
        const tonics = [0, 5].filter((n) => n < colors);
        const tonic = tonics.reduce((best, t) =>
          Math.abs(t - note) < Math.abs(best - note) ? t : best, 0);
        note = Math.abs(tonic - note) <= 2 ? tonic : note + Math.sign(tonic - note);
      } else {
        const deltas = [-2, -1, -1, 1, 1, 2, 3, -3];
        let delta = deltas[Math.floor(rng() * deltas.length)] ?? 1;
        if (runOfSame >= 2 && delta === 0) delta = 1;
        let next = note + delta;
        if (next < 0 || next >= colors) next = note - delta; // 端で折り返す
        note = Math.min(colors - 1, Math.max(0, next));
      }
      runOfSame = steps.length > 0 && steps[steps.length - 1]?.[0] === note ? runOfSame + 1 : 1;
      if (runOfSame >= 3) {
        note = note + 1 < colors ? note + 1 : note - 1;
        runOfSame = 1;
      }
    } else {
      runOfSame = 1;
    }
    const wantChord =
      chords < maxChords && i > 0 && i < length - 1 && rng() < 0.3;
    if (wantChord) {
      // 和音は五音階で2つ上の音（きれいに響く3度）。
      const second = note + 2 < colors ? note + 2 : note - 2;
      steps.push([note, second]);
      chords++;
    } else {
      steps.push([note]);
    }
  }
  // 点いた店は次の歌を必ず一度は照らす：手がかりの音が歌に無ければ、
  // 輪郭を壊さないよう一番近い中ほどの音をその店の音に寄せる。
  // 賭けた歌には手がかりを渡さないので、ここでは何も起きない。
  const clueList = [...clues].filter((c) => c >= 0 && c < colors);
  if (clueList.length > 0 && !steps.some((st) => st.some((b) => clueList.includes(b)))) {
    let bestStep = -1;
    let bestClue = clueList[0] ?? 0;
    let bestDist = Infinity;
    for (let i = 1; i < steps.length - 1; i++) {
      const step = steps[i];
      if (!step || step.length !== 1) continue;
      for (const clue of clueList) {
        const dist = Math.abs((step[0] ?? 0) - clue);
        if (dist < bestDist) {
          bestDist = dist;
          bestStep = i;
          bestClue = clue;
        }
      }
    }
    if (bestStep >= 0) steps[bestStep] = [bestClue];
  }
  return steps;
}

/** The order the player must tap: reversed on bonus rounds. */
export function expectedSteps(sequence: Step[], round: number): Step[] {
  return isReverseRound(round) ? [...sequence].reverse() : sequence;
}

export type TapResult = "wrong" | "correct" | "step-complete" | "round-complete";

export interface TapJudgement {
  result: TapResult;
  /** 1-indexed tap number within the round (for "何個目で間違えたか"). */
  position: number;
  /** Bulbs that would have been correct at this point. */
  expectedBulbs: number[];
}

export function judgeTap(
  expected: Step[],
  stepIndex: number,
  doneInStep: number[],
  tap: number,
): TapJudgement {
  const tapsBefore = expected
    .slice(0, stepIndex)
    .reduce((sum, s) => sum + s.length, 0);
  const position = tapsBefore + doneInStep.length + 1;
  const step = expected[stepIndex] ?? [];
  const remaining = step.filter((b) => !doneInStep.includes(b));
  if (!remaining.includes(tap)) {
    return { result: "wrong", position, expectedBulbs: remaining };
  }
  const completesStep = doneInStep.length + 1 === step.length;
  if (!completesStep) return { result: "correct", position, expectedBulbs: remaining };
  if (stepIndex === expected.length - 1) {
    return { result: "round-complete", position, expectedBulbs: remaining };
  }
  return { result: "step-complete", position, expectedBulbs: remaining };
}

export function totalTaps(expected: Step[]): number {
  return expected.reduce((sum, s) => sum + s.length, 0);
}

/** Points for one correct tap: base 100 + speed bonus by reaction time. */
export function tapPoints(elapsedMs: number): { base: number; speed: number } {
  const speed = elapsedMs < 700 ? 30 : elapsedMs < 1400 ? 15 : 0;
  return { base: 100, speed };
}

export const CHORD_BONUS = 50;

export function roundClearBonus(round: number): number {
  return 300 + round * 50 + (isReverseRound(round) ? 500 : 0);
}

export function canReplay(replaysUsed: number): boolean {
  return replaysUsed < REPLAYS_PER_ROUND;
}

export function rankFor(roundReached: number): { rank: string; title: string } {
  if (roundReached >= 12) return { rank: "S", title: "イルミネーションの支配者" };
  if (roundReached >= 9) return { rank: "A", title: "光の記憶マイスター" };
  if (roundReached >= 7) return { rank: "B", title: "冬の灯りハンター" };
  if (roundReached >= 5) return { rank: "C", title: "きらめき見習い" };
  return { rank: "D", title: "雪だるま級の記憶力" };
}
