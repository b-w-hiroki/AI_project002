// WebAudio chiptune engine. The AudioContext clock is the single source of
// truth for song position, so judging never drifts with rendering.
import type { MusicEvent } from "./game";

const midiHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

export class AudioEngine {
  ctx: AudioContext | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private timer: number | null = null;
  private events: MusicEvent[] = [];
  private nextIdx = 0;
  private startAt = 0; // ctx time when song position = 0
  private noiseBuf: AudioBuffer | null = null;
  musicOn = true;
  sfxOn = true;
  // A preview is an explicit request to hear the song, so it stays audible
  // even when the music setting is off; otherwise the preview button looks
  // broken (playing indicator, no sound).
  private previewOverride = false;

  ensure(): AudioContext {
    if (!this.ctx) {
      const AC =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new AC();
      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = this.musicOn ? 0.9 : 0;
      this.musicGain.connect(this.ctx.destination);
      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = this.sfxOn ? 0.9 : 0;
      this.sfxGain.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 0.5;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    // "interrupted" (iOS, after a call / screen lock) also needs a resume;
    // checking only "suspended" leaves the game frozen with no way back.
    if (this.ctx.state !== "running")
      void this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  private applyMusicGain() {
    if (this.ctx && this.musicGain)
      this.musicGain.gain.setTargetAtTime(
        this.musicOn || this.previewOverride ? 0.9 : 0,
        this.ctx.currentTime,
        0.02,
      );
  }

  setMusicOn(on: boolean) {
    this.musicOn = on;
    this.applyMusicGain();
  }
  setPreviewOverride(on: boolean) {
    this.previewOverride = on;
    this.applyMusicGain();
  }
  setSfxOn(on: boolean) {
    this.sfxOn = on;
    if (this.ctx && this.sfxGain)
      this.sfxGain.gain.setTargetAtTime(on ? 0.9 : 0, this.ctx.currentTime, 0.02);
  }

  /** Start scheduling `events`; song position 0 begins after `leadInSec`. */
  startSong(events: MusicEvent[], leadInSec: number) {
    const ctx = this.ensure();
    this.stopScheduler();
    this.events = events;
    this.nextIdx = 0;
    this.startAt = ctx.currentTime + leadInSec;
    this.timer = window.setInterval(() => this.schedule(), 25);
    this.schedule();
  }

  stopScheduler() {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Seconds since song start (negative during count-in). */
  position(): number {
    if (!this.ctx) return 0;
    return this.ctx.currentTime - this.startAt;
  }

  async pause() {
    if (this.ctx && this.ctx.state === "running") await this.ctx.suspend();
  }
  async resume() {
    if (this.ctx && this.ctx.state !== "running") await this.ctx.resume();
  }

  private schedule() {
    if (!this.ctx) return;
    const horizon = this.ctx.currentTime + 0.15;
    while (this.nextIdx < this.events.length) {
      const ev = this.events[this.nextIdx];
      if (!ev) break;
      const at = this.startAt + ev.time;
      if (at > horizon) break;
      if (at >= this.ctx.currentTime - 0.05) this.playEvent(ev, Math.max(at, this.ctx.currentTime));
      this.nextIdx++;
    }
  }

  private tone(
    type: OscillatorType,
    freq: number,
    at: number,
    dur: number,
    gain: number,
    dest: GainNode | null,
    slideTo?: number,
  ) {
    if (!this.ctx || !dest) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, at);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, at + dur);
    g.gain.setValueAtTime(gain, at);
    g.gain.exponentialRampToValueAtTime(0.001, at + dur);
    osc.connect(g).connect(dest);
    osc.start(at);
    osc.stop(at + dur + 0.02);
  }

  private noise(at: number, dur: number, gain: number, highpass: number) {
    if (!this.ctx || !this.musicGain || !this.noiseBuf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = highpass;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, at);
    g.gain.exponentialRampToValueAtTime(0.001, at + dur);
    src.connect(filter).connect(g).connect(this.musicGain);
    src.start(at);
    src.stop(at + dur + 0.02);
  }

  private playEvent(ev: MusicEvent, at: number) {
    switch (ev.type) {
      case "melody":
        this.tone("square", midiHz(ev.midi), at, ev.dur, ev.gain * 0.5, this.musicGain);
        break;
      case "bass":
        this.tone("triangle", midiHz(ev.midi), at, ev.dur, ev.gain * 0.55, this.musicGain);
        break;
      case "arp":
        this.tone("square", midiHz(ev.midi), at, ev.dur, ev.gain * 0.5, this.musicGain);
        break;
      case "kick":
        this.tone("sine", 150, at, 0.12, ev.gain * 0.7, this.musicGain, 45);
        break;
      case "snare":
        this.noise(at, ev.dur, ev.gain * 0.5, 1200);
        break;
      case "hat":
        this.noise(at, ev.dur, ev.gain * 0.6, 7000);
        break;
    }
  }

  // ---------------------------------------------------------- sound effects

  /** Tap blip whose pitch climbs with the combo. */
  tap(combo: number, perfect: boolean) {
    if (!this.ctx || !this.sfxOn) return;
    const step = Math.min(combo, 40);
    const base = 660 * Math.pow(2, step / 24);
    const t = this.ctx.currentTime;
    this.tone("sine", perfect ? base * 1.5 : base, t, 0.09, 0.22, this.sfxGain);
    if (perfect) this.tone("sine", base * 2, t + 0.03, 0.12, 0.14, this.sfxGain);
  }

  emptyTap() {
    if (!this.ctx || !this.sfxOn) return;
    this.tone("sine", 220, this.ctx.currentTime, 0.05, 0.05, this.sfxGain);
  }

  miss() {
    if (!this.ctx || !this.sfxOn) return;
    const t = this.ctx.currentTime;
    this.tone("sawtooth", 160, t, 0.16, 0.1, this.sfxGain, 90);
  }

  countClick(last: boolean) {
    if (!this.ctx || !this.sfxOn) return;
    this.tone("square", last ? 1320 : 880, this.ctx.currentTime, 0.07, 0.12, this.sfxGain);
  }

  feverStart() {
    if (!this.ctx || !this.sfxOn) return;
    const t = this.ctx.currentTime;
    [880, 1108, 1318, 1760].forEach((f, i) =>
      this.tone("square", f, t + i * 0.06, 0.14, 0.14, this.sfxGain),
    );
  }

  fanfare() {
    if (!this.ctx || !this.sfxOn) return;
    const t = this.ctx.currentTime;
    [523, 659, 784, 1046].forEach((f, i) =>
      this.tone("square", f, t + i * 0.11, 0.22, 0.16, this.sfxGain),
    );
  }
}
