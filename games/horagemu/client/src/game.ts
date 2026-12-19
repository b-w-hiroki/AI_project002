// よるのへや — pure game logic + WebAudio sounds + built-in self tests.
// Palette is exactly six colors, shared by every layer of the stage.
export const C = {
  night: "#10131f",
  wall: "#232a42",
  moon: "#f2e8c9",
  bird: "#4da3d8",
  orange: "#e8a33d",
  red: "#c94f4f",
} as const;

export const GAME_SEC = 60;
export const MAX_DISTANCE = 4;
/** First find at a spot leaves a permanent mark on the board. */
export const DISCOVERY_BONUS = 150;
export const COMPLETE_BONUS = 600;

/** Three waves of one night: quiet -> decoy sounds -> faint shadow. */
export function waveFor(elapsedSec: number): 1 | 2 | 3 {
  if (elapsedSec >= 40) return 3;
  if (elapsedSec >= 20) return 2;
  return 1;
}

export interface Spot {
  id: string;
  name: string;
  /** cell in the 390x460 stage */
  x: number;
  y: number;
  w: number;
  h: number;
  /** stereo pan -1..1 and base pitch for its sound */
  pan: number;
  freq: number;
  sound: "tap" | "tick" | "creak" | "rattle" | "squeak" | "thud";
}

export const SPOTS: Spot[] = [
  { id: "window", name: "まど", x: 14, y: 30, w: 112, h: 196, pan: -0.8, freq: 880, sound: "tap" },
  { id: "clock", name: "とけい", x: 139, y: 30, w: 112, h: 196, pan: 0, freq: 1560, sound: "tick" },
  { id: "door", name: "ドア", x: 264, y: 30, w: 112, h: 196, pan: 0.8, freq: 220, sound: "creak" },
  { id: "shelf", name: "ほんだな", x: 14, y: 240, w: 112, h: 196, pan: -0.8, freq: 520, sound: "rattle" },
  { id: "bed", name: "ベッド", x: 139, y: 240, w: 112, h: 196, pan: 0, freq: 340, sound: "squeak" },
  { id: "tansu", name: "たんす", x: 264, y: 240, w: 112, h: 196, pan: 0.8, freq: 130, sound: "thud" },
];

/**
 * Tap targets tile the whole 390x460 stage with no dead zones: a tap in
 * the gap between two pieces of furniture still counts for the nearest
 * spot instead of doing nothing.
 */
export const TAP_CELLS: { x: number; y: number; w: number; h: number }[] = [
  { x: 0, y: 0, w: 130, h: 230 },
  { x: 130, y: 0, w: 130, h: 230 },
  { x: 260, y: 0, w: 130, h: 230 },
  { x: 0, y: 230, w: 130, h: 230 },
  { x: 130, y: 230, w: 130, h: 230 },
  { x: 260, y: 230, w: 130, h: 230 },
];

export type Rank = "S" | "A" | "B" | "C" | "D";

export function rankFor(score: number, survived: boolean): Rank {
  if (survived && score >= 6500) return "S";
  if (score >= 4800) return "A";
  if (score >= 3200) return "B";
  if (score >= 1600) return "C";
  return "D";
}

/** Points for a correct tap: base + speed bonus + combo bonus (capped). */
export function scoreFor(remainingMs: number, windowMs: number, combo: number): number {
  const speed = Math.round((Math.max(0, Math.min(1, remainingMs / windowMs))) * 100);
  return 100 + speed + Math.min(combo, 10) * 10;
}

/** How long the player has to tap, shrinking as the night deepens. */
export function cueWindowMs(elapsedSec: number, gentle: boolean): number {
  const t = Math.max(0, Math.min(1, elapsedSec / GAME_SEC));
  const base = 2600 - t * 1100; // 2600 -> 1500
  return Math.round(gentle ? base + 700 : base);
}

/** Quiet gap between cues, shrinking as the night deepens. */
export function gapMs(elapsedSec: number, gentle: boolean): number {
  const t = Math.max(0, Math.min(1, elapsedSec / GAME_SEC));
  const base = 1150 - t * 450; // 1150 -> 700
  return Math.round(gentle ? base + 250 : base);
}

export function clampDistance(d: number): number {
  return Math.max(0, Math.min(MAX_DISTANCE, d));
}

/**
 * Pick the next hiding spot. Never the same spot three times in a row,
 * and (after the halfway point, normal mode) sometimes a decoy spot
 * rattles without a shadow — only the sound tells the truth.
 */
export function nextCue(
  history: number[],
  elapsedSec: number,
  gentle: boolean,
  rng: () => number = Math.random,
  found: boolean[] = [],
): { spot: number; decoy: number | null } {
  const last = history[history.length - 1];
  const prev = history[history.length - 2];
  // Discovery depth: the shadow tends to hide where no mark has been
  // left yet, so sweeping the room's six secrets is a real route —
  // but never guaranteed, so listening still decides every tap.
  const undiscovered = SPOTS.map((_, i) => i).filter((i) => !found[i]);
  const pick = () =>
    undiscovered.length > 0 && undiscovered.length < SPOTS.length && rng() < 0.68
      ? (undiscovered[Math.floor(rng() * undiscovered.length)] ?? 0)
      : Math.floor(rng() * SPOTS.length);
  let spot = pick();
  let guard = 0;
  while (spot === last && spot === prev && guard++ < 20) {
    spot = pick();
  }
  let decoy: number | null = null;
  const wave = waveFor(elapsedSec);
  if (!gentle && wave >= 2 && rng() < (wave === 3 ? 0.55 : 0.35)) {
    decoy = Math.floor(rng() * SPOTS.length);
    guard = 0;
    while (decoy === spot && guard++ < 20) decoy = Math.floor(rng() * SPOTS.length);
    if (decoy === spot) decoy = null;
  }
  return { spot, decoy };
}

/* ---------------- WebAudio ---------------- */

export class SoundBox {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  enabled = true;
  gentle = false;

  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.9;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  private out(pan: number): GainNode | null {
    if (!this.ctx || !this.master || !this.enabled) return null;
    const g = this.ctx.createGain();
    if (typeof this.ctx.createStereoPanner === "function") {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(p);
      p.connect(this.master);
    } else {
      g.connect(this.master);
    }
    return g;
  }

  private tone(
    freqFrom: number,
    freqTo: number,
    dur: number,
    type: OscillatorType,
    vol: number,
    pan: number,
    delay = 0,
  ) {
    const dest = this.out(pan);
    if (!dest || !this.ctx) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqFrom, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, freqTo), t0 + dur);
    const v = vol * (this.gentle ? 0.55 : 1);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(v, t0 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(dest);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  private noise(dur: number, vol: number, pan: number, delay = 0, lowpass = 900) {
    const dest = this.out(pan);
    if (!dest || !this.ctx) return;
    const t0 = this.ctx.currentTime + delay;
    const len = Math.max(1, Math.floor(this.ctx.sampleRate * dur));
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = lowpass;
    const g = this.ctx.createGain();
    g.gain.value = vol * (this.gentle ? 0.55 : 1);
    src.connect(filter);
    filter.connect(g);
    g.connect(dest);
    src.start(t0);
  }

  /** The cue sound for a spot — direction is carried by stereo pan. */
  cue(spot: Spot) {
    if (!this.enabled) return;
    this.unlock();
    switch (spot.sound) {
      case "tap": // window: two knocks on glass
        this.tone(spot.freq, spot.freq * 0.7, 0.12, "sine", 0.32, spot.pan);
        this.tone(spot.freq, spot.freq * 0.7, 0.12, "sine", 0.26, spot.pan, 0.18);
        break;
      case "tick": // clock: loud ticks
        for (let i = 0; i < 3; i++)
          this.noise(0.04, 0.3, spot.pan, i * 0.22, 4000);
        break;
      case "creak": // door: slow groan
        this.tone(spot.freq, spot.freq * 1.7, 0.55, "sawtooth", 0.1, spot.pan);
        this.noise(0.4, 0.05, spot.pan, 0, 600);
        break;
      case "rattle": // bookshelf: books shivering
        for (let i = 0; i < 5; i++)
          this.noise(0.05, 0.16, spot.pan, i * 0.09, 1800);
        this.tone(spot.freq, spot.freq * 0.8, 0.2, "triangle", 0.12, spot.pan, 0.1);
        break;
      case "squeak": // bed springs
        this.tone(spot.freq, spot.freq * 1.9, 0.22, "sine", 0.22, spot.pan);
        this.tone(spot.freq * 1.4, spot.freq * 0.9, 0.25, "sine", 0.18, spot.pan, 0.24);
        break;
      case "thud": // tansu: deep knock from inside
        this.tone(spot.freq, 55, 0.35, "sine", 0.5, spot.pan);
        this.noise(0.12, 0.14, spot.pan, 0, 400);
        this.tone(spot.freq, 55, 0.3, "sine", 0.4, spot.pan, 0.3);
        break;
    }
  }

  discover(complete: boolean) {
    const notes = complete ? [659, 784, 988, 1319] : [880, 1175];
    notes.forEach((f, i) => this.tone(f, f, 0.28, "triangle", 0.2, 0, i * 0.1));
  }

  wave(w: number) {
    // low swell as the night deepens; brighter lift before dawn
    if (w === 2) {
      this.tone(196, 147, 0.6, "triangle", 0.22, 0);
      this.noise(0.5, 0.05, 0, 0, 700);
    } else {
      this.tone(262, 392, 0.6, "triangle", 0.18, 0);
      this.tone(523, 523, 0.4, "sine", 0.12, 0, 0.25);
    }
  }

  correct(combo: number) {
    const base = 660 + Math.min(combo, 10) * 40;
    this.tone(base, base, 0.16, "sine", 0.22, 0);
    this.tone(base * 1.5, base * 1.5, 0.24, "sine", 0.2, 0, 0.09);
  }

  wrong() {
    this.tone(160, 60, 0.4, "sine", 0.45, 0);
    this.noise(0.25, 0.12, 0, 0, 500);
  }

  heartbeat() {
    this.tone(70, 45, 0.16, "sine", 0.5, 0);
    this.tone(65, 42, 0.14, "sine", 0.38, 0, 0.22);
  }

  tickSecond() {
    this.noise(0.03, 0.07, 0, 0, 3500);
  }

  caught() {
    if (this.gentle) {
      this.tone(392, 196, 0.7, "sine", 0.2, 0);
    } else {
      // modest: a low swell and one soft knock, never a scream
      this.tone(98, 49, 0.9, "triangle", 0.5, 0);
      this.noise(0.5, 0.1, 0, 0.05, 700);
      this.tone(220, 110, 0.5, "sine", 0.16, 0, 0.1);
    }
  }

  dawn() {
    [523, 659, 784, 1046].forEach((f, i) =>
      this.tone(f, f, 0.4, "sine", 0.18, 0, i * 0.16),
    );
  }

  uiTap() {
    this.tone(740, 740, 0.08, "sine", 0.14, 0);
  }
}

/* ---------------- built-in self tests ---------------- */

export interface SelfTestResult {
  name: string;
  ok: boolean;
}

export function runSelfTests(): SelfTestResult[] {
  const results: SelfTestResult[] = [];
  const check = (name: string, ok: boolean) => results.push({ name, ok });

  check("スポットは6か所", SPOTS.length === 6);
  check(
    "スポットがステージ内に収まる",
    SPOTS.every((s) => s.x >= 0 && s.y >= 0 && s.x + s.w <= 390 && s.y + s.h <= 460),
  );
  check(
    "スポット同士が重ならない",
    SPOTS.every((a, i) =>
      SPOTS.every(
        (b, j) =>
          i >= j ||
          a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y,
      ),
    ),
  );
  check(
    "タップ範囲がステージ全体を隙間なく覆う",
    TAP_CELLS.length === SPOTS.length &&
      TAP_CELLS.reduce((sum, c) => sum + c.w * c.h, 0) === 390 * 460 &&
      TAP_CELLS.every(
        (c) => c.x >= 0 && c.y >= 0 && c.x + c.w <= 390 && c.y + c.h <= 460,
      ) &&
      TAP_CELLS.every((a, i) =>
        TAP_CELLS.every(
          (b, j) =>
            i >= j ||
            a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y,
        ),
      ),
  );
  check(
    "家具の中心が自分のタップ範囲に入る",
    SPOTS.every((s, i) => {
      const c = TAP_CELLS[i];
      if (!c) return false;
      const cx = s.x + s.w / 2;
      const cy = s.y + s.h / 2;
      return cx >= c.x && cx < c.x + c.w && cy >= c.y && cy < c.y + c.h;
    }),
  );
  check("ランクSは朝まで＋6500点", rankFor(6500, true) === "S" && rankFor(9999, false) !== "S");
  check(
    "ランクの境目が単調",
    rankFor(0, false) === "D" &&
      rankFor(1600, false) === "C" &&
      rankFor(3200, false) === "B" &&
      rankFor(4800, false) === "A",
  );
  check("速いほど高得点", scoreFor(2000, 2000, 0) > scoreFor(200, 2000, 0));
  check("コンボ得点に上限がある", scoreFor(0, 2000, 99) === scoreFor(0, 2000, 10));
  check(
    "制限時間は夜が深まるほど短い",
    cueWindowMs(0, false) > cueWindowMs(30, false) &&
      cueWindowMs(30, false) > cueWindowMs(60, false),
  );
  check("ひかえめ設定は制限時間が長い", cueWindowMs(30, true) > cueWindowMs(30, false));
  check("きょりは0〜4に収まる", clampDistance(-3) === 0 && clampDistance(9) === MAX_DISTANCE);

  // deterministic rng so the test itself never flakes
  let seed = 42;
  const rng = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const history: number[] = [];
  let triple = false;
  let decoyClash = false;
  let gentleDecoy = false;
  for (let i = 0; i < 600; i++) {
    const { spot, decoy } = nextCue(history, 45, false, rng);
    if (decoy === spot) decoyClash = true;
    history.push(spot);
    const n = history.length;
    if (n >= 3 && history[n - 1] === history[n - 2] && history[n - 2] === history[n - 3])
      triple = true;
    if (nextCue(history, 45, true, rng).decoy !== null) gentleDecoy = true;
  }
  check("同じ場所が3回つづかない（600回検証）", !triple);
  check("にせの物音は本物と重ならない", !decoyClash);
  check("ひかえめ設定ではにせの物音が出ない", !gentleDecoy);
  check("夜は3つの波に分かれる", waveFor(0) === 1 && waveFor(20) === 2 && waveFor(40) === 3 && waveFor(59) === 3);
  check("発見ボーナスが盤面の深さになる", DISCOVERY_BONUS > 0 && COMPLETE_BONUS > DISCOVERY_BONUS * 2);
  {
    // with five marks found, the shadow should mostly visit the last one
    let seed2 = 7;
    const rng2 = () => {
      seed2 = (seed2 * 1103515245 + 12345) % 2147483648;
      return seed2 / 2147483648;
    };
    const found = [true, true, true, true, true, false];
    let hits = 0;
    for (let i = 0; i < 400; i++) if (nextCue([], 10, false, rng2, found).spot === 5) hits++;
    check("未発見の場所に影が寄る（400回検証）", hits > 160);
  }
  check(
    "音の方向が左右に分かれている",
    SPOTS.some((s) => s.pan < -0.5) && SPOTS.some((s) => s.pan > 0.5),
  );
  return results;
}
