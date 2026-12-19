// WebAudio-generated sound effects; no audio assets.

class SoundEngine {
  enabled = true;
  private ctx: AudioContext | null = null;

  private ensure(): AudioContext | null {
    if (!this.enabled) return null;
    try {
      if (this.ctx?.state === "closed") this.ctx = null;
      if (!this.ctx) {
        const AC =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (!AC) return null;
        this.ctx = new AC();
      }
      if (this.ctx.state !== "running") {
        // Suspended (autoplay policy) or interrupted (iOS call / Siri):
        // ask to resume, but skip this sound rather than scheduling it on a
        // frozen clock, where queued tones would burst out all at once.
        void this.ctx.resume().catch(() => {});
        return null;
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  private tone(
    freq: number,
    duration: number,
    opts: {
      type?: OscillatorType;
      delay?: number;
      volume?: number;
      slideTo?: number;
    } = {},
  ) {
    const ctx = this.ensure();
    if (!ctx) return;
    const start = ctx.currentTime + (opts.delay ?? 0);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = opts.type ?? "sine";
    osc.frequency.setValueAtTime(freq, start);
    if (opts.slideTo) {
      osc.frequency.exponentialRampToValueAtTime(opts.slideTo, start + duration);
    }
    const volume = opts.volume ?? 0.16;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(volume, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + duration + 0.05);
  }

  click() {
    this.tone(660, 0.08, { type: "triangle", volume: 0.1 });
  }

  flip() {
    this.tone(520, 0.12, { type: "triangle", slideTo: 880, volume: 0.1 });
  }

  match(combo: number) {
    const step = Math.min(combo - 1, 8);
    const base = 659 * Math.pow(2, step / 12);
    this.tone(base, 0.14, { type: "triangle", volume: 0.16 });
    this.tone(base * 1.5, 0.2, { type: "triangle", delay: 0.07, volume: 0.16 });
  }

  feverStart() {
    [523, 659, 784, 1047].forEach((f, i) =>
      this.tone(f, 0.18, { type: "square", delay: i * 0.06, volume: 0.07 }),
    );
  }

  miss() {
    this.tone(220, 0.22, { type: "sine", slideTo: 160, volume: 0.12 });
  }

  boardClear() {
    [523, 659, 784, 1047, 1319].forEach((f, i) =>
      this.tone(f, 0.24, { type: "triangle", delay: i * 0.08, volume: 0.15 }),
    );
  }

  gold() {
    [1047, 1319, 1568, 2093].forEach((f, i) =>
      this.tone(f, 0.22, { type: "triangle", delay: i * 0.055, volume: 0.13 }),
    );
  }

  hint() {
    this.tone(1568, 0.16, { type: "sine", slideTo: 2093, volume: 0.1 });
  }

  tick() {
    this.tone(980, 0.07, { type: "square", volume: 0.05 });
  }

  finish() {
    [784, 659, 523].forEach((f, i) =>
      this.tone(f, 0.26, { type: "triangle", delay: i * 0.14, volume: 0.15 }),
    );
  }

  newRecord() {
    [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) =>
      this.tone(f, 0.3, { type: "triangle", delay: i * 0.1, volume: 0.16 }),
    );
  }
}

export const sound = new SoundEngine();
