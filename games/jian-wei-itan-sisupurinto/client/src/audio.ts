// Chiptune-style WebAudio bleeps. No external sound files.

let ctx: AudioContext | null = null;

function ensureContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  }
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

function note(
  freq: number,
  startAt: number,
  duration: number,
  type: OscillatorType = "square",
  volume = 0.08,
) {
  const audio = ensureContext();
  if (!audio) return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  const t = audio.currentTime + startAt;
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + duration + 0.02);
}

export const sfx = {
  /** Rising two-note chirp; pitch climbs with the combo. */
  correct(combo: number) {
    const step = Math.min(combo, 12);
    const base = 523 * Math.pow(2, step / 12);
    note(base, 0, 0.09);
    note(base * 1.5, 0.06, 0.14);
  },
  /** Descending buzz. */
  wrong() {
    note(220, 0, 0.16, "sawtooth", 0.07);
    note(147, 0.1, 0.22, "sawtooth", 0.07);
  },
  levelUp() {
    [523, 659, 784, 1047].forEach((f, i) => note(f, i * 0.07, 0.16));
    note(1319, 0.3, 0.22, "square", 0.06);
  },
  /** Fever fanfare: a fast rising run into a bright chord. */
  fever() {
    [523, 659, 784, 1047, 1319].forEach((f, i) =>
      note(f, i * 0.055, 0.14),
    );
    [1047, 1319, 1568].forEach((f) => note(f, 0.3, 0.34, "square", 0.055));
  },
  /** Fever ending: a gentle two-note settle, distinct from a miss. */
  feverEnd() {
    note(880, 0, 0.12, "triangle", 0.07);
    note(659, 0.11, 0.2, "triangle", 0.07);
  },
  /** +3 seconds: a clear two-note ding. */
  timeBonus() {
    note(988, 0, 0.1, "triangle", 0.09);
    note(1319, 0.09, 0.2, "triangle", 0.09);
  },
  /**
   * Last-10-seconds count: pitch climbs as time runs out, and the final
   * three seconds switch to a sharper, louder tick.
   */
  countdown(secondsLeft: number) {
    const urgency = Math.max(0, Math.min(9, 10 - secondsLeft));
    const freq = 660 * Math.pow(2, urgency / 12);
    if (secondsLeft <= 3) {
      note(freq * 1.5, 0, 0.09, "square", 0.075);
    } else {
      note(freq, 0, 0.07, "triangle", 0.055);
    }
  },
  start() {
    [392, 523, 659].forEach((f, i) => note(f, i * 0.06, 0.12));
  },
  finish() {
    [784, 659, 523, 659, 784, 1047].forEach((f, i) => note(f, i * 0.09, 0.18));
  },
  tick() {
    note(988, 0, 0.06, "square", 0.05);
  },
  tap() {
    note(660, 0, 0.05, "square", 0.04);
  },
  /** Buying a hint: a little coin register. */
  hint() {
    note(1568, 0, 0.08, "square", 0.05);
    note(2093, 0.07, 0.16, "square", 0.05);
  },
  /** Gold odd tile found: a bright coin arpeggio over the correct chirp. */
  gold() {
    [1319, 1568, 2093, 2637].forEach((f, i) =>
      note(f, i * 0.06, 0.18, "triangle", 0.09),
    );
    note(3136, 0.26, 0.3, "triangle", 0.07);
  },
  /** A marker ring breaks: a short dry crack under the wrong buzz. */
  markerBreak() {
    note(1175, 0, 0.07, "square", 0.06);
    note(740, 0.06, 0.12, "square", 0.055);
    note(466, 0.14, 0.16, "triangle", 0.06);
  },
  /** Anomaly incoming: a wobbly two-note warning. */
  anomaly() {
    note(392, 0, 0.14, "sawtooth", 0.05);
    note(466, 0.13, 0.14, "sawtooth", 0.05);
    note(392, 0.26, 0.2, "sawtooth", 0.05);
  },
};
