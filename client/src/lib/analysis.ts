import { FINGERPRINT_RATE as RATE, PEAK_COUNT, type Fingerprint, type TrackAnalysis } from '../../../shared/types.ts';

/** Anything shaped like an AudioBuffer, so this can be tested outside a browser. */
export interface Pcm { sampleRate: number; duration: number; length: number; numberOfChannels: number; getChannelData(c: number): Float32Array }

const WINDOW_SEC = 0.5;
const SEARCH_SEC = 0.12;

/** Mono, box-filtered to RATE, between two times. */
function resample(pcm: Pcm, fromSec: number, seconds: number) {
  const chans = Array.from({ length: Math.min(2, pcm.numberOfChannels) }, (_, c) => pcm.getChannelData(c));
  const out = new Float32Array(Math.round(seconds * RATE));
  const step = pcm.sampleRate / RATE;
  for (let i = 0; i < out.length; i++) {
    const a = Math.round(fromSec * pcm.sampleRate + i * step), b = Math.round(fromSec * pcm.sampleRate + (i + 1) * step);
    let sum = 0;
    for (const ch of chans) for (let j = Math.max(0, a); j < Math.min(ch.length, b); j++) sum += ch[j];
    out[i] = sum / ((b - a) * chans.length);
  }
  return out;
}

export function analyse(pcm: Pcm): TrackAnalysis {
  const ch = pcm.getChannelData(0);
  const per = Math.floor(ch.length / PEAK_COUNT);
  const peaks: number[] = [];
  for (let i = 0; i < PEAK_COUNT; i++) {
    let sum = 0, n = 0;
    for (let j = i * per; j < (i + 1) * per; j += 16) { sum += ch[j] * ch[j]; n++; }
    peaks.push(Math.sqrt(sum / Math.max(1, n)));
  }
  const top = Math.max(...peaks, 1e-6);

  // Loudest half second in the first 30 s, away from the very start where decoders differ.
  let atSec = Math.min(0.3, Math.max(0, pcm.duration - WINDOW_SEC)), best = -1;
  for (let t = atSec; t < Math.min(30, pcm.duration - WINDOW_SEC - SEARCH_SEC); t += 0.25) {
    let e = 0;
    const start = Math.floor(t * pcm.sampleRate), end = start + Math.floor(WINDOW_SEC * pcm.sampleRate);
    for (let j = start; j < end; j += 8) e += ch[j] * ch[j];
    if (e > best * 1.05) { best = e; atSec = t; }
  }
  const w = resample(pcm, atSec, WINDOW_SEC);
  const bytes = new Uint8Array(w.length * 2);
  const view = new DataView(bytes.buffer);
  w.forEach((v, i) => view.setInt16(i * 2, Math.max(-1, Math.min(1, v)) * 32767, true));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return {
    durationSec: pcm.duration,
    peaks: peaks.map((p) => Math.round((p / top) * 100) / 100),
    fingerprint: { atSec, samples: btoa(bin) },
  };
}

/**
 * iPhones and Android phones can decode the same MP3 or AAC with a different amount of silence
 * in front, up to ~50 ms. This finds how much later (in seconds) the reference moment sits in this
 * phone's copy, by sliding the reference snippet over it.
 */
export function decoderOffset(pcm: Pcm, ref: Fingerprint): number {
  const bin = atob(ref.samples);
  const n = Math.floor(bin.length / 2);
  const view = new DataView(Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer);
  const r = Float32Array.from({ length: n }, (_, i) => view.getInt16(i * 2, true) / 32767);
  const reach = Math.round(SEARCH_SEC * RATE);
  const mine = resample(pcm, ref.atSec - SEARCH_SEC, n / RATE + 2 * SEARCH_SEC);

  let rr = 0;
  for (const v of r) rr += v * v;
  if (rr < 1e-6) return 0; // silence tells us nothing
  let bestLag = 0, bestScore = 0;
  for (let lag = 0; lag <= 2 * reach && lag + n <= mine.length; lag++) {
    let dot = 0, mm = 0;
    for (let i = 0; i < n; i++) { const m = mine[lag + i]; dot += r[i] * m; mm += m * m; }
    const score = dot / Math.sqrt(rr * mm + 1e-12);
    if (score > bestScore) { bestScore = score; bestLag = lag; }
  }
  return bestScore > 0.7 ? (bestLag - reach) / RATE : 0;
}
