// WebAudio-synthesized sound effects. No external audio files.

let ctx: AudioContext | null = null;
let enabled = true;

export function setSoundEnabled(on: boolean) {
  enabled = on;
}

function audio(): AudioContext | null {
  if (!enabled) return null;
  try {
    if (!ctx) {
      const AC = window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

/** Call from a user gesture so the context is allowed to start. */
export function unlockAudio() {
  audio();
}

function tone(
  freq: number,
  startOffset: number,
  duration: number,
  type: OscillatorType = "sine",
  volume = 0.18,
  slideTo?: number,
) {
  const ac = audio();
  if (!ac) return;
  const t0 = ac.currentTime + startOffset;
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + duration);
  gain.gain.setValueAtTime(0, t0);
  gain.gain.linearRampToValueAtTime(volume, t0 + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(gain).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.05);
}

export const sfx = {
  /** Round begins: soft low blip. */
  start() {
    tone(392, 0, 0.14, "sine", 0.12);
  },
  /** Feint: a teasing, slightly-off chirp — similar energy, wrong pitch. */
  feint() {
    tone(740, 0, 0.16, "triangle", 0.14, 620);
  },
  /** The real signal: bright high ping. */
  signal() {
    tone(1318, 0, 0.22, "sine", 0.22);
    tone(1975, 0, 0.16, "sine", 0.1);
  },
  /** Successful tap; faster reactions ring higher. */
  tap(ms: number) {
    const base = ms < 200 ? 1046 : ms < 280 ? 880 : 698;
    tone(base, 0, 0.16, "triangle", 0.2);
    tone(base * 1.5, 0.05, 0.18, "sine", 0.14);
  },
  /** Early tap: low buzz. */
  foul() {
    tone(160, 0, 0.3, "sawtooth", 0.14, 110);
  },
  /** Missed signal: drooping tone. */
  missed() {
    tone(520, 0, 0.32, "sine", 0.14, 260);
  },
  /** Result fanfare; S rank gets an extra sparkle. */
  result(rank: string) {
    const notes = [523, 659, 784, 1046];
    notes.forEach((n, i) => tone(n, i * 0.11, 0.24, "triangle", 0.16));
    if (rank === "S") tone(1568, 0.46, 0.34, "sine", 0.16);
  },
  /** New best: quick arpeggio up. */
  newBest() {
    [784, 988, 1175, 1568, 1975].forEach((n, i) =>
      tone(n, i * 0.08, 0.26, "sine", 0.16),
    );
  },
  /** Gold signal (final round, double points): signal ping + sparkle. */
  gold() {
    tone(1318, 0, 0.22, "sine", 0.22);
    tone(1975, 0.06, 0.2, "sine", 0.14);
    tone(2637, 0.12, 0.24, "sine", 0.1);
  },
  /** Reverse signal: two-tone alarm that is clearly not the real ping. */
  reverse() {
    tone(880, 0, 0.13, "square", 0.09);
    tone(659, 0.14, 0.16, "square", 0.09);
  },
  /** あおまる laughing at a foul: descending chirps. */
  laugh() {
    [1175, 988, 1175, 880].forEach((n, i) =>
      tone(n, i * 0.11, 0.12, "triangle", 0.13, n * 0.85),
    );
  },
  /** Bet placed: coin-ish clink, higher for bigger multipliers. */
  bet(mult: number) {
    const base = mult >= 3 ? 1318 : mult === 2 ? 1046 : 784;
    tone(base, 0, 0.1, "triangle", 0.14);
    tone(base * 1.335, 0.07, 0.16, "triangle", 0.14);
  },
  /** Points won: little cash-register arpeggio. */
  coins(big: boolean) {
    const notes = big ? [988, 1318, 1568, 2093] : [988, 1318];
    notes.forEach((n, i) => tone(n, i * 0.06, 0.14, "sine", 0.12));
  },
  /** Long-wait heartbeat: soft double thump. */
  heartbeat() {
    tone(72, 0, 0.12, "sine", 0.22);
    tone(64, 0.16, 0.1, "sine", 0.16);
  },
};
