interface Sample { rtt: number; offset: number; at: number }

const WINDOW_MS = 45_000;

/**
 * Estimates the server clock from this phone, the way NTP does.
 *
 * Each ping gives one estimate that is wrong by at most half its round trip, so the fastest
 * recent pings are the trustworthy ones. Slow, jittery pings are simply outvoted.
 */
export class ServerClock {
  private samples: Sample[] = [];
  private disagreements = 0;
  offset = 0;
  /** Best recent round trip in ms, or null before the first sample. */
  rtt: number | null = null;

  get ready() { return this.samples.length >= 4; }

  add(sentAt: number, receivedAt: number, serverMs: number) {
    const rtt = receivedAt - sentAt;
    const s = { rtt, offset: serverMs - (sentAt + receivedAt) / 2, at: receivedAt };

    // If fresh samples can't be reconciled with the estimate, the phone slept or the server moved.
    if (this.rtt !== null && Math.abs(s.offset - this.offset) > (rtt + this.rtt) / 2 + 10) {
      if (++this.disagreements >= 3) { this.samples = this.samples.slice(-2); this.disagreements = 0; }
    } else this.disagreements = 0;

    this.samples = [...this.samples.filter((x) => receivedAt - x.at < WINDOW_MS), s];
    const best = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, 4);
    this.rtt = best[0].rtt;
    // Weight by closeness to the fastest ping, so one lucky sample isn't diluted by slow ones.
    let w = 0, sum = 0;
    for (const b of best) { const k = 1 / (1 + (b.rtt - this.rtt)) ** 2; w += k; sum += k * b.offset; }
    this.offset = sum / w;
  }

  reset() { this.samples = []; this.rtt = null; this.disagreements = 0; }
  now() { return performance.now() + this.offset; }
  toLocal(serverMs: number) { return serverMs - this.offset; }
  toServer(localMs: number) { return localMs + this.offset; }
}
