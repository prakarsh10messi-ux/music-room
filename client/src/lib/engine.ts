import type { AudioState, Fingerprint, Playback, TrackAnalysis } from '../../../shared/types.ts';
import { analyse, decoderOffset } from './analysis.ts';
import type { ServerClock } from './clock.ts';

export interface EngineHost {
  fetchTrack(trackId: string): Promise<ArrayBuffer>;
  /** Sends this phone's analysis; resolves to the room's reference fingerprint. */
  shareAnalysis(trackId: string, a: TrackAnalysis): Promise<Fingerprint>;
  onReady(): void;
  onChange(): void;
}

interface Loaded { buffer: AudioBuffer; decoderOffset: number }

interface Voice {
  trackId: string;
  source: AudioBufferSourceNode;
  gain: GainNode;
  /** The buffer is at `pos` seconds when the audio context reads `ctx`, moving at `rate`. */
  ctx: number; pos: number; rate: number;
  /** The shared timeline this voice follows. */
  positionSec: number; at: number;
}

/** Below this, leave it alone: nobody can hear it and nudging would only add noise. */
const DEAD_ZONE_SEC = 0.006;
/** Above this, a gentle nudge would take too long, so jump straight to the right place. */
const JUMP_SEC = 0.06;
/** Largest speed change while catching up: 0.4%, about 7 cents, too small to notice. */
const MAX_NUDGE = 0.004;
const FADE_SEC = 0.012;

/**
 * Plays the room's track on this phone, in time with the server clock.
 *
 * Songs are decoded up front and started with sample accuracy at a moment agreed in advance, then
 * checked several times a second against where the server clock says they should be.
 */
export class SyncEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private loaded = new Map<string, Loaded>();
  private loading = new Map<string, Promise<void>>();
  private wanted = new Set<string>();
  private voice: Voice | null = null;
  private playback: Playback | null = null;
  private volume = 0.8;
  private muted = false;
  private lastJump = 0;
  private keepAlive: HTMLAudioElement | null = null;

  /** Recent (audio time heard now) - (performance time) readings, in seconds. */
  private map: number[] = [];
  private heardMap = 0;

  /** Manual correction for delay the browser can't see, e.g. Bluetooth. Positive = play earlier. */
  trimSec = 0;
  driftMs: number | null = null;
  corrections = 0;
  loadError: string | null = null;

  constructor(private clock: ServerClock, private host: EngineHost) {
    setInterval(() => this.tick(), 100);
  }

  get audioState(): AudioState {
    if (!this.ctx || this.ctx.state === 'suspended') return 'locked';
    if (this.ctx.state !== 'running') return 'interrupted';
    return this.map.length >= 3 ? 'running' : 'locked';
  }
  get outputLatencyMs() {
    if (!this.ctx || !this.map.length) return null;
    return Math.max(0, (this.ctx.currentTime - (performance.now() / 1000 + this.heardMap)) * 1000);
  }
  get loadedIds() { return [...this.loaded.keys()]; }
  isLoaded(trackId: string) { return this.loaded.has(trackId); }

  // ---------------------------------------------------------------- audio permission

  /** Must be called from a tap. Browsers keep audio locked until the person interacts. */
  async unlock() {
    const session = (navigator as any).audioSession;
    if (session) session.type = 'playback'; // play even when the iPhone's silent switch is on
    else if (/iP(hone|ad|od)/.test(navigator.userAgent)) this.playSilence();
    const ctx = this.context();
    if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 1500))]);
    // Older iPhones only unlock once a sound has actually been started inside the tap.
    const s = ctx.createBufferSource();
    s.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    s.connect(ctx.destination);
    s.start();
    this.host.onChange();
  }

  private context() {
    if (this.ctx) return this.ctx;
    const Ctor: typeof AudioContext = window.AudioContext ?? (window as any).webkitAudioContext;
    const ctx = new Ctor({ latencyHint: 'balanced' });
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
    this.ctx = ctx;
    this.applyVolume();
    ctx.addEventListener('statechange', () => {
      this.map = [];
      this.host.onChange();
      // After a phone call or a trip to another app, pick the song up where it is now.
      if (ctx.state === 'running') setTimeout(() => this.restart(), 400);
    });
    return ctx;
  }

  private playSilence() {
    if (this.keepAlive) return void this.keepAlive.play().catch(() => {});
    const bytes = new Uint8Array(44 + 8000);
    const v = new DataView(bytes.buffer);
    [...'RIFF'].forEach((c, i) => v.setUint8(i, c.charCodeAt(0)));
    v.setUint32(4, 36 + 8000, true);
    [...'WAVEfmt '].forEach((c, i) => v.setUint8(8 + i, c.charCodeAt(0)));
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
    [...'data'].forEach((c, i) => v.setUint8(36 + i, c.charCodeAt(0)));
    v.setUint32(40, 8000, true);
    bytes.fill(128, 44);
    const el = new Audio(URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' })));
    el.loop = true;
    el.setAttribute('playsinline', '');
    el.play().catch(() => {});
    this.keepAlive = el;
  }

  /** Comes back from an interruption without a tap when the browser allows it. */
  wake() {
    if (this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }

  // ---------------------------------------------------------------- volume

  setVolume(volume: number, muted: boolean) { this.volume = volume; this.muted = muted; this.applyVolume(); }
  private applyVolume() {
    if (!this.master || !this.ctx) return;
    // Squared so the slider feels even to the ear.
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume ** 2, this.ctx.currentTime, 0.02);
  }

  async testSound() {
    await this.unlock();
    const ctx = this.context();
    [523.25, 659.25, 783.99].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + 0.05 + i * 0.12;
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.35, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      o.connect(g).connect(this.master!);
      o.start(t); o.stop(t + 0.4);
    });
  }

  // ---------------------------------------------------------------- loading

  /** Keep exactly these tracks decoded. Decoded audio is ~20 MB a minute, so the rest is let go. */
  want(trackIds: string[]) {
    this.wanted = new Set(trackIds);
    let changed = false;
    for (const id of this.loaded.keys()) {
      if (!this.wanted.has(id) && this.voice?.trackId !== id) { this.loaded.delete(id); changed = true; }
    }
    if (changed) this.host.onReady();
    // One at a time, current song first.
    trackIds.reduce((p, id) => p.then(() => this.load(id)), Promise.resolve());
  }

  private load(id: string): Promise<void> {
    if (this.loaded.has(id)) return Promise.resolve();
    const running = this.loading.get(id);
    if (running) return running;
    const job = this.fetchAndDecode(id).finally(() => this.loading.delete(id));
    this.loading.set(id, job);
    return job;
  }

  private async fetchAndDecode(id: string) {
    for (let attempt = 0; this.wanted.has(id); attempt++) {
      try {
        const bytes = await this.host.fetchTrack(id);
        const ctx = this.context();
        const buffer = await new Promise<AudioBuffer>((ok, no) => {
          // Older Safari only has the callback form.
          ctx.decodeAudioData(bytes, ok, (e) => no(e ?? new Error('decode')))?.catch?.(no);
        });
        if (!this.wanted.has(id)) return;
        const entry: Loaded = { buffer, decoderOffset: 0 };
        const analysis = analyse(buffer);
        try { entry.decoderOffset = decoderOffset(buffer, await this.host.shareAnalysis(id, analysis)); }
        catch { /* offline for a moment: worst case is the decoder's own few ms */ }
        this.loaded.set(id, entry);
        this.loadError = null;
        this.host.onReady();
        this.host.onChange();
        if (this.playback?.trackId === id) this.restart();
        return;
      } catch (e) {
        const undecodable = e instanceof DOMException && e.name === 'EncodingError';
        this.loadError = undecodable ? 'This phone can’t play that file type.' : 'Loading the song again. The connection is slow.';
        this.host.onChange();
        if (undecodable || attempt >= 8) return;
        await new Promise((r) => setTimeout(r, Math.min(8000, 600 * 2 ** attempt)));
      }
    }
  }

  // ---------------------------------------------------------------- following the room

  apply(p: Playback) {
    if (this.playback && p.rev < this.playback.rev) return; // an older message that arrived late
    this.playback = p;
    if (p.status === 'playing') {
      const v = this.voice;
      const sameTimeline = v && v.trackId === p.trackId && Math.abs((v.positionSec - p.positionSec) - (v.at - p.at) / 1000) < 0.002;
      if (!sameTimeline) this.start(p);
    } else if (this.voice) {
      this.stopVoice(p.status === 'idle' ? 0 : this.ctxTimeFor(p.at));
    }
  }

  /** Applies a timing correction straight away, so adjusting by ear gives an instant answer. */
  setTrim(sec: number) {
    if (sec === this.trimSec) return;
    this.trimSec = sec;
    clearTimeout(this.trimTimer);
    this.trimTimer = window.setTimeout(() => this.restart(), 120);
  }
  private trimTimer = 0;

  private restart() {
    if (this.playback?.status === 'playing') this.start(this.playback);
  }

  /** Leaves the room: silence, and forget everything. */
  reset() {
    this.stopVoice(0);
    this.playback = null;
    this.wanted.clear();
    this.loaded.clear();
    this.driftMs = null;
    this.corrections = 0;
    this.loadError = null;
  }

  /** The audio-context time to schedule at so sound leaves the speaker when the server clock reads `serverMs`. */
  private ctxTimeFor(serverMs: number) {
    return this.clock.toLocal(serverMs) / 1000 + this.heardMap - this.trimSec;
  }

  private start(p: Playback, crossfade = FADE_SEC) {
    const ctx = this.ctx, entry = p.trackId ? this.loaded.get(p.trackId) : null;
    if (!ctx || !this.master || !entry || this.audioState !== 'running' || !this.clock.ready) return;

    let when = this.ctxTimeFor(p.at);
    let pos = p.positionSec + entry.decoderOffset;
    const soonest = ctx.currentTime + 0.05;
    if (when < soonest) { pos += soonest - when; when = soonest; } // joining mid-song
    if (pos < 0) { when -= pos; pos = 0; }

    this.stopVoice(when, crossfade);
    if (pos >= entry.buffer.duration) return;

    const source = ctx.createBufferSource(), gain = ctx.createGain();
    source.buffer = entry.buffer;
    source.connect(gain).connect(this.master);
    if (pos > 0.05) { gain.gain.setValueAtTime(0, when); gain.gain.linearRampToValueAtTime(1, when + crossfade); }
    source.start(when, pos);
    const voice: Voice = { trackId: p.trackId!, source, gain, ctx: when, pos, rate: 1, positionSec: p.positionSec, at: p.at };
    source.onended = () => { gain.disconnect(); if (this.voice === voice) this.voice = null; };
    this.voice = voice;
  }

  private stopVoice(when: number, fade = FADE_SEC) {
    const v = this.voice, ctx = this.ctx;
    if (!v || !ctx) return;
    this.voice = null;
    this.driftMs = null;
    const t = Math.max(when, ctx.currentTime + 0.005);
    if (t <= v.ctx) { v.source.onended = null; v.source.stop(0); v.gain.disconnect(); return; }
    v.gain.gain.setValueAtTime(1, t);
    v.gain.gain.linearRampToValueAtTime(0, t + fade);
    v.source.stop(t + fade + 0.01);
  }

  // ---------------------------------------------------------------- staying in time

  /**
   * Works out which moment of audio is leaving the speaker right now. `currentTime` alone isn't
   * enough: it runs ahead by the output delay, which differs from phone to phone.
   */
  private readOutputClock() {
    const ctx = this.ctx!;
    const perf = performance.now() / 1000, ct = ctx.currentTime;
    const latency = (ctx as any).outputLatency || ctx.baseLatency || 0;
    let m = ct - latency - perf;
    const ts = ctx.getOutputTimestamp?.();
    if (ts && ts.contextTime! > 0 && ts.performanceTime! > 0) {
      const heard = ts.contextTime! + (perf - ts.performanceTime! / 1000);
      const lag = ct - heard;
      // Some browsers report a timestamp without the output delay in it. Only trust it if it's plausible.
      if (lag > latency * 0.5 - 0.005 && lag < 1) m = heard - perf;
    }
    const recent = this.map.slice(-3);
    if (this.map.length > 6 && recent.every((x) => Math.abs(x - this.heardMap) > 0.03) && Math.abs(m - this.heardMap) > 0.03) {
      this.map = recent; // headphones were plugged in, or the context paused: start over
    }
    this.map.push(m);
    if (this.map.length > 40) this.map.shift();
    const sorted = [...this.map].sort((a, b) => a - b);
    this.heardMap = sorted[sorted.length >> 1];
  }

  private lastState = '';
  private tick() {
    if (this.ctx?.state === 'running') this.readOutputClock();
    if (this.audioState !== this.lastState) {
      this.lastState = this.audioState;
      this.host.onChange();
      this.restart();
    }
    const v = this.voice, ctx = this.ctx, entry = v && this.loaded.get(v.trackId);
    if (!v || !ctx || !entry || this.audioState !== 'running') { this.driftMs = null; return; }

    const now = ctx.currentTime;
    if (now < v.ctx) return; // scheduled, not sounding yet
    const actual = v.pos + (now - v.ctx) * v.rate;
    const heardAt = this.clock.toServer((now - this.heardMap + this.trimSec) * 1000);
    const expected = v.positionSec + (heardAt - v.at) / 1000 + entry.decoderOffset;
    const drift = actual - expected;
    this.driftMs = drift * 1000;

    if (Math.abs(drift) > JUMP_SEC) {
      if (performance.now() - this.lastJump < 1500 || !this.playback) return;
      this.lastJump = performance.now();
      this.corrections++;
      this.start({ ...this.playback, positionSec: v.positionSec, at: v.at }, 0.03);
      return;
    }
    const settled = v.rate !== 1 ? DEAD_ZONE_SEC / 3 : DEAD_ZONE_SEC; // finish the job once started
    const rate = Math.abs(drift) < settled ? 1 : 1 - Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, drift / 2.5));
    if (Math.abs(rate - v.rate) > 0.0002 || (rate === 1 && v.rate !== 1)) {
      if (v.rate === 1) this.corrections++;
      v.pos = actual; v.ctx = now; v.rate = rate;
      v.source.playbackRate.setValueAtTime(rate, now);
    }
  }

  /** For the automated tests: the song position leaving this phone's speaker at `epochMs`. */
  probe(epochMs: number) {
    const v = this.voice, ctx = this.ctx, entry = v && this.loaded.get(v.trackId);
    if (!v || !ctx || !entry) return null;
    const heardCtx = (epochMs - performance.timeOrigin) / 1000 + this.heardMap - this.trimSec;
    if (heardCtx < v.ctx) return null;
    return v.pos + (heardCtx - v.ctx) * v.rate - entry.decoderOffset;
  }
}
