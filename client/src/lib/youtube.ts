import { youTubeId, type Playback } from '../../../shared/types.ts';
import type { ServerClock } from './clock.ts';

/** Seeking is audible, so small errors are left alone. */
const TOLERANCE_SEC = 0.15;
const SETTLE_MS = 2500;

interface YTPlayer {
  cueVideoById(o: { videoId: string; startSeconds?: number }): void;
  playVideo(): void; pauseVideo(): void; stopVideo(): void; seekTo(s: number, allow: boolean): void;
  getCurrentTime(): number; getDuration(): number; getPlayerState(): number;
  setVolume(v: number): void; mute(): void; unMute(): void; destroy(): void;
}

let api: Promise<any> | null = null;
function loadApi() {
  return (api ??= new Promise((resolve, reject) => {
    const w = window as any;
    if (w.YT?.Player) return resolve(w.YT);
    w.onYouTubeIframeAPIReady = () => resolve(w.YT);
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { api = null; s.remove(); reject(new Error('YouTube didn’t load.')); };
    document.head.append(s);
  }));
}

/**
 * Keeps YouTube's own embedded player in step with the room.
 *
 * The player can't be scheduled or sped up slightly, only told to play and seek, and each takes an
 * unpredictable moment. So this learns how late this phone reacts and asks that much ahead. Expect
 * it to be looser than uploaded songs.
 */
export class YouTubeDeck {
  private player: YTPlayer | null = null;
  private playback: Playback | null = null;
  private cued: string | null = null;
  private volume = 0.8;
  private muted = false;
  private readings: number[] = [];
  private lastMove = 0;
  private askedToPlay = 0;
  private seeks = 0;
  /** How late playback resumes after a seek on this phone, learned as we go. */
  private lag = 0.25;

  trimSec = 0;
  driftMs: number | null = null;
  corrections = 0;
  readyTrackId: string | null = null;
  /** The phone's browser wants a tap on the video itself before it will play. */
  needsTap = false;
  error: string | null = null;

  constructor(private clock: ServerClock, private host: {
    onReady(): void; onChange(): void; onDuration(trackId: string, sec: number): void;
  }) { setInterval(() => this.tick(), 200); }

  /** Creates the player inside an element that must stay visible, as YouTube's terms require. */
  async mount(el: HTMLElement) {
    try {
      const YT = await loadApi();
      if (!el.isConnected) return;
      const slot = document.createElement('div');
      el.replaceChildren(slot);
      const player: YTPlayer = new YT.Player(slot, {
        width: '100%', height: '100%',
        playerVars: { playsinline: 1, rel: 0, controls: 1, disablekb: 1, origin: location.origin },
        events: {
          onReady: () => {
            if (!el.isConnected) return;
            this.player = player;
            this.applyVolume();
            this.cue();
          },
          onStateChange: (e: { data: number }) => this.onState(e.data),
          onError: (e: { data: number }) => {
            this.error = e.data === 101 || e.data === 150
              ? 'The owner doesn’t allow this video to play here. Skip to the next one.' : 'YouTube can’t play this video. Skip to the next one.';
            this.markReady(); // don't hold the other phones up
            this.host.onChange();
          },
        },
      });
    } catch (e: any) { this.error = `${e.message} Check that youtube.com opens on this phone.`; this.host.onChange(); }
  }
  unmount() {
    try { this.player?.destroy(); } catch { /* already gone with its element */ }
    this.player = null; this.cued = null; this.readyTrackId = null; this.driftMs = null; this.needsTap = false; this.error = null;
  }

  setVolume(volume: number, muted: boolean) { this.volume = volume; this.muted = muted; this.applyVolume(); }
  private applyVolume() {
    if (!this.player) return;
    this.player.setVolume(Math.round(this.volume * 100));
    this.muted ? this.player.mute() : this.player.unMute();
  }

  apply(p: Playback) {
    if (this.playback && p.rev < this.playback.rev) return;
    if (p.rev !== this.playback?.rev) { this.readings = []; this.seeks = 0; this.askedToPlay = 0; this.lastMove = 0; }
    this.playback = p;
    this.cue();
  }
  reset() { this.playback = null; }

  private cue() {
    const p = this.playback, id = youTubeId(p?.trackId);
    if (!this.player || !p || !id || this.cued === id) return;
    this.cued = id;
    this.error = null; this.needsTap = false; this.readyTrackId = null;
    this.player.cueVideoById({ videoId: id, startSeconds: p.positionSec });
  }

  private markReady() {
    if (!this.cued || this.readyTrackId === `yt-${this.cued}`) return;
    this.readyTrackId = `yt-${this.cued}`;
    this.host.onReady();
    this.host.onChange();
  }

  private onState(state: number) {
    if (state === 5 || state === 1 || state === 2) this.markReady();
    if (state === 1) {
      if (this.needsTap) { this.needsTap = false; this.host.onChange(); }
      const d = this.player?.getDuration() ?? 0;
      if (d > 1 && this.cued) this.host.onDuration(`yt-${this.cued}`, d);
    }
  }

  private tick() {
    const p = this.playback, player = this.player;
    this.driftMs = null;
    if (!player || !p || !this.clock.ready || youTubeId(p.trackId) !== this.cued || this.error) return;
    const state = player.getPlayerState(), now = performance.now();
    const target = p.positionSec + (this.clock.now() - p.at) / 1000 + this.trimSec;
    // Never play from a page nobody is looking at.
    const shouldPlay = p.status === 'playing' && document.visibilityState === 'visible';

    if (!shouldPlay) {
      if (state === 1 && (p.status === 'playing' || this.clock.now() >= p.at)) player.pauseVideo();
      return;
    }
    const until = p.positionSec - target; // seconds to go before the agreed start
    if (until > this.lag) {
      if (state === 1) player.pauseVideo();
      return;
    }
    const len = player.getDuration();
    if (len && target > len - 0.3) return;

    if (state !== 1) {
      if (state === 3 && this.askedToPlay) return; // buffering
      if (!this.askedToPlay || now - this.lastMove > SETTLE_MS) {
        player.seekTo(Math.max(p.positionSec, target + this.lag), true);
        player.playVideo();
        this.askedToPlay ||= now;
        this.lastMove = now;
        this.readings = [];
      }
      if (now - this.askedToPlay > 3500 && !this.needsTap) { this.needsTap = true; this.host.onChange(); }
      return;
    }

    this.readings.push(player.getCurrentTime() - target);
    if (this.readings.length > 5) this.readings.shift();
    const drift = [...this.readings].sort((a, b) => a - b)[this.readings.length >> 1];
    this.driftMs = drift * 1000;
    // After a few tries, accept a little more rather than stutter through the song.
    const tolerance = this.seeks < 4 ? TOLERANCE_SEC : 0.35;
    if (this.readings.length < 4 || now - this.lastMove < SETTLE_MS || Math.abs(drift) < tolerance) return;
    if (Math.abs(drift) < 1.5) this.lag = Math.min(1.5, Math.max(0, this.lag - drift * 0.7));
    player.seekTo(this.clock.now() / 1000 - p.at / 1000 + p.positionSec + this.trimSec + this.lag, true);
    this.lastMove = now;
    this.readings = [];
    this.seeks++;
    this.corrections++;
  }
}
