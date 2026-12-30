import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  Fingerprint, Participant, Playback, PlaybackCommand, QueueItem, Repeat, RoomState, Session,
  Telemetry, Track, TrackAnalysis,
} from '../shared/types.ts';
import { youTubeId } from '../shared/types.ts';
import { serverNow } from './clock.ts';

/** Raised for anything the person can fix; the message is shown in the app as is. */
export class RoomError extends Error {
  constructor(message: string, public code = 'invalid') { super(message); }
}

interface Member extends Participant {
  tokenHash: string;
  lastSeen: number;
  ready: Set<string>;
}

export interface SavedRoom {
  id: string; pin: string; name: string; hostId: string; collaborative: boolean;
  shuffle: boolean; repeat: Repeat; queue: QueueItem[]; unshuffled: string[] | null;
  playback: Playback; tracks: Record<string, Track>; fingerprints: Record<string, Fingerprint>;
  uploadedBytes: number; createdAt: number;
  members: (Omit<Member, 'ready' | 'telemetry' | 'online'>)[];
}

export interface RoomHooks {
  onState(room: Room): void;
  onPlayback(room: Room): void;
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const blankTelemetry = (): Telemetry => ({
  driftMs: null, rttMs: null, clockErrorMs: null, outputLatencyMs: null, audio: 'locked', corrections: 0,
});

/** How long to wait for slow phones before starting without them. They join mid-song when ready. */
const READY_TIMEOUT_MS = 7000;
const READY_GIVE_UP_MS = 25000;
/** How early to line up the next song so it starts the moment this one ends. */
const ADVANCE_EARLY_MS = 1200;
const MAX_QUEUE = 200;

export class Room {
  readonly id: string;
  readonly pin: string;
  readonly createdAt: number;
  name: string;
  hostId = '';
  collaborative = false;
  shuffle = false;
  repeat: Repeat = 'off';
  queue: QueueItem[] = [];
  tracks = new Map<string, Track>();
  fingerprints = new Map<string, Fingerprint>();
  members = new Map<string, Member>();
  uploadedBytes = 0;
  playback: Playback = { rev: 0, status: 'idle', itemId: null, trackId: null, positionSec: 0, at: 0 };

  private unshuffled: string[] | null = null;
  private endTimer?: NodeJS.Timeout;
  private prepareTimer?: NodeJS.Timeout;
  private prepare: { notBefore: number; since: number } | null = null;

  constructor(pin: string, name: string, private hooks: RoomHooks, saved?: SavedRoom) {
    this.pin = pin;
    this.name = name;
    this.id = saved?.id ?? randomUUID();
    this.createdAt = saved?.createdAt ?? Date.now();
    if (saved) this.restore(saved);
  }

  // ---------------------------------------------------------------- people

  addMember(name: string, platform: string, isHost: boolean): Session {
    const id = randomUUID();
    const token = randomBytes(24).toString('base64url');
    this.members.set(id, {
      id, name: this.uniqueName(name), isHost, online: true, platform, volume: 0.8, muted: false,
      joinedAt: Date.now(), lastSeen: Date.now(), telemetry: blankTelemetry(), tokenHash: hash(token),
      ready: new Set(),
    });
    if (isHost) this.hostId = id;
    this.changed();
    return { roomId: this.id, participantId: id, token };
  }

  authenticate(participantId: string, token: string): Member | null {
    const m = this.members.get(participantId);
    if (!m) return null;
    const a = Buffer.from(m.tokenHash), b = Buffer.from(hash(String(token)));
    return a.length === b.length && timingSafeEqual(a, b) ? m : null;
  }

  setOnline(id: string, online: boolean) {
    const m = this.members.get(id);
    if (!m) return;
    m.online = online;
    m.lastSeen = Date.now();
    if (!online) { m.telemetry = blankTelemetry(); m.ready.clear(); }
    this.changed();
    this.maybeCommit();
  }

  removeMember(id: string) {
    this.members.delete(id);
    this.changed();
    this.maybeCommit();
  }

  updateDevice(id: string, p: { volume?: number; muted?: boolean; name?: string }) {
    const m = this.members.get(id);
    if (!m) throw new RoomError('That phone has left the room.');
    if (typeof p.volume === 'number' && Number.isFinite(p.volume)) m.volume = Math.min(1, Math.max(0, p.volume));
    if (typeof p.muted === 'boolean') m.muted = p.muted;
    if (typeof p.name === 'string' && p.name.trim()) m.name = this.uniqueName(cleanName(p.name), id);
    this.changed();
  }

  setReady(id: string, trackIds: string[]) {
    const m = this.members.get(id);
    if (!m) return;
    m.ready = new Set(trackIds.slice(0, 12));
    this.maybeCommit();
  }

  setTelemetry(id: string, t: Telemetry) {
    const m = this.members.get(id);
    if (!m) return;
    const audioChanged = m.telemetry.audio !== t.audio;
    m.telemetry = t;
    if (audioChanged) this.maybeCommit();
  }

  /** Drops guests who have been gone a while. Returns true when nobody is left to keep the room for. */
  sweep(idleMs: number): boolean {
    const now = Date.now();
    let dropped = false;
    for (const m of this.members.values()) {
      if (!m.online && !m.isHost && now - m.lastSeen > 15 * 60_000) { this.members.delete(m.id); dropped = true; }
    }
    if (dropped) this.changed();
    const all = [...this.members.values()];
    return all.every((m) => !m.online && now - m.lastSeen > idleMs);
  }

  private uniqueName(name: string, exceptId?: string) {
    const taken = new Set([...this.members.values()].filter((m) => m.id !== exceptId).map((m) => m.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; ; i++) if (!taken.has(`${name} ${i}`.toLowerCase())) return `${name} ${i}`;
  }

  // ---------------------------------------------------------------- queue

  addToQueue(track: Track, by: Participant, next = false) {
    if (this.queue.length >= MAX_QUEUE) throw new RoomError(`The queue is full (${MAX_QUEUE} songs).`);
    this.tracks.set(track.id, this.tracks.get(track.id) ?? track);
    const item: QueueItem = { id: randomUUID(), trackId: track.id, addedById: by.id, addedByName: by.name };
    const here = this.currentIndex();
    if (next && here >= 0) this.queue.splice(here + 1, 0, item);
    else this.queue.push(item);
    this.unshuffled?.push(item.id);
    // First song in an empty room: line it up so PLAY is instant.
    if (!this.playback.itemId) this.setPlayback({ status: 'paused', itemId: item.id, trackId: track.id, positionSec: 0, at: serverNow() });
    this.changed();
  }

  removeFromQueue(itemId: string) {
    const i = this.queue.findIndex((q) => q.id === itemId);
    if (i < 0) return;
    const wasCurrent = this.playback.itemId === itemId;
    const wasPlaying = this.playback.status === 'playing' || this.playback.status === 'preparing';
    this.queue.splice(i, 1);
    if (this.unshuffled) this.unshuffled = this.unshuffled.filter((id) => id !== itemId);
    if (wasCurrent) {
      const next = this.queue[i] ?? null;
      if (!next) this.stop(this.queue[0] ?? null);
      else if (wasPlaying) this.begin(next, 0);
      else this.stop(next);
    }
    this.changed();
  }

  reorder(itemIds: string[]) {
    const byId = new Map(this.queue.map((q) => [q.id, q]));
    const next = itemIds.map((id) => byId.get(id)).filter((q): q is QueueItem => !!q);
    const seen = new Set(next.map((q) => q.id));
    if (seen.size !== next.length) throw new RoomError('That order has a duplicate song.');
    // A song added by someone else mid-drag isn't in the list; keep it at the end.
    this.queue = [...next, ...this.queue.filter((q) => !seen.has(q.id))];
    this.changed();
  }

  // ---------------------------------------------------------------- playback

  command(c: PlaybackCommand) {
    switch (c.type) {
      case 'play': return this.play();
      case 'pause': return this.pause();
      case 'seek': return this.seek(c.positionSec);
      case 'next': return this.next();
      case 'previous': return this.previous();
      case 'jump': {
        const item = this.queue.find((q) => q.id === c.itemId);
        if (!item) throw new RoomError('That song is no longer in the queue.');
        return this.begin(item, 0);
      }
      case 'shuffle': return this.setShuffle(!!c.on);
      case 'repeat':
        if (!['off', 'all', 'one'].includes(c.mode)) throw new RoomError('Unknown repeat mode.');
        this.repeat = c.mode;
        this.armEndTimer();
        return this.changed();
      default: throw new RoomError('Unknown playback command.');
    }
  }

  /** Where the song is right now, by the shared clock. */
  positionNow(at = serverNow()) {
    const p = this.playback;
    if (p.status !== 'playing') return p.positionSec;
    return Math.max(p.positionSec, p.positionSec + (at - p.at) / 1000);
  }

  private play() {
    if (this.playback.status === 'playing' || this.playback.status === 'preparing') return;
    const item = this.queue.find((q) => q.id === this.playback.itemId) ?? this.queue[0];
    if (!item) throw new RoomError('Add a song to the queue first.');
    this.begin(item, item.id === this.playback.itemId ? this.playback.positionSec : 0);
  }

  private pause() {
    const p = this.playback;
    if (p.status === 'preparing') {
      this.setPlayback({ ...p, status: 'paused', at: serverNow() });
    } else if (p.status === 'playing') {
      // Everyone stops at the same future instant, not whenever the message lands.
      const at = Math.max(serverNow() + this.leadMs(), p.at);
      this.setPlayback({ ...p, status: 'paused', positionSec: Math.min(this.positionNow(at), this.duration(p.trackId) || Infinity), at });
    }
  }

  private seek(positionSec: number) {
    if (!Number.isFinite(positionSec) || !this.playback.itemId) return;
    const p = this.playback;
    const pos = Math.min(Math.max(0, positionSec), Math.max(0, (this.duration(p.trackId) || 86_400) - 0.5));
    if (p.status === 'playing') this.setPlayback({ ...p, positionSec: pos, at: serverNow() + this.leadMs() });
    else this.setPlayback({ ...p, positionSec: pos, at: serverNow() });
  }

  private next() {
    const item = this.following(true);
    if (!item) return this.stop(this.queue[0] ?? null);
    this.playback.status === 'paused' ? this.stop(item) : this.begin(item, 0);
  }

  private previous() {
    const i = this.currentIndex();
    if (this.positionNow() > 3 || i <= 0) return this.seek(0);
    this.playback.status === 'paused' ? this.stop(this.queue[i - 1]) : this.begin(this.queue[i - 1], 0);
  }

  private setShuffle(on: boolean) {
    if (on === this.shuffle) return;
    this.shuffle = on;
    const here = this.currentIndex();
    if (on) {
      this.unshuffled = this.queue.map((q) => q.id);
      const rest = this.queue.slice(here + 1);
      for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [rest[i], rest[j]] = [rest[j], rest[i]];
      }
      this.queue = [...this.queue.slice(0, here + 1), ...rest];
    } else {
      const order = new Map((this.unshuffled ?? []).map((id, i) => [id, i]));
      this.queue.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
      this.unshuffled = null;
    }
    this.changed();
  }

  /** The song after this one. `skipping` ignores repeat-one, because the host pressed Next. */
  private following(skipping: boolean): QueueItem | null {
    const i = this.currentIndex();
    if (i >= 0 && this.repeat === 'one' && !skipping) return this.queue[i];
    if (i + 1 < this.queue.length) return this.queue[i + 1];
    return this.repeat !== 'off' ? this.queue[0] ?? null : null;
  }

  private begin(item: QueueItem, positionSec: number, notBefore = 0) {
    this.prepare = { notBefore, since: serverNow() };
    const draft = { itemId: item.id, trackId: item.trackId, positionSec };
    if (this.everyoneReady(item.trackId)) {
      this.setPlayback({ ...draft, status: 'playing', at: Math.max(serverNow() + this.leadMs(), notBefore) });
    } else {
      this.setPlayback({ ...draft, status: 'preparing', at: Math.max(serverNow() + this.leadMs(), notBefore) });
      this.prepareTimer = setInterval(() => this.maybeCommit(), 250);
    }
    this.changed();
  }

  /** Starts the song once every phone that can play has it loaded, or the wait has gone on too long. */
  private maybeCommit() {
    const p = this.playback;
    if (p.status !== 'preparing' || !p.trackId || !this.prepare) return;
    const waited = serverNow() - this.prepare.since;
    const anyone = this.listeners().some((m) => m.ready.has(p.trackId!));
    const go = this.everyoneReady(p.trackId) || (waited > READY_TIMEOUT_MS && anyone) || waited > READY_GIVE_UP_MS;
    if (go) this.setPlayback({ ...p, status: 'playing', at: Math.max(serverNow() + this.leadMs(), this.prepare.notBefore) });
  }

  private listeners() {
    return [...this.members.values()].filter((m) => m.online && m.telemetry.audio === 'running');
  }

  private everyoneReady(trackId: string) {
    const l = this.listeners();
    return l.length > 0 && l.every((m) => m.ready.has(trackId));
  }

  /** Time for the instruction to reach the slowest phone and for it to schedule the audio. */
  private leadMs() {
    const worst = Math.max(60, ...this.listeners().map((m) =>
      (m.telemetry.rttMs ?? 200) * 1.5 + (m.telemetry.outputLatencyMs ?? 50)));
    return Math.min(1800, 250 + worst);
  }

  private stop(item: QueueItem | null) {
    this.setPlayback({
      status: item ? 'paused' : 'idle', itemId: item?.id ?? null, trackId: item?.trackId ?? null, positionSec: 0, at: serverNow(),
    });
    this.changed();
  }

  private setPlayback(p: Omit<Playback, 'rev'>) {
    clearInterval(this.prepareTimer);
    this.playback = { ...p, rev: this.playback.rev + 1 };
    if (p.status !== 'preparing') this.prepare = null;
    this.armEndTimer();
    this.hooks.onPlayback(this);
  }

  private armEndTimer() {
    clearTimeout(this.endTimer);
    const p = this.playback;
    if (p.status !== 'playing' || !this.duration(p.trackId)) return;
    // YouTube videos can't be lined up in advance, so those change over exactly at the end.
    const early = youTubeId(p.trackId) || youTubeId(this.following(false)?.trackId) ? 0 : ADVANCE_EARLY_MS;
    const endAt = p.at + (this.duration(p.trackId) - p.positionSec) * 1000;
    const rev = p.rev;
    this.endTimer = setTimeout(() => {
      if (this.playback.rev !== rev) return;
      const next = this.following(false);
      if (next) return this.begin(next, 0, endAt);
      this.endTimer = setTimeout(() => {
        if (this.playback.rev === rev) this.stop(this.queue[0] ?? null);
      }, Math.max(0, endAt - serverNow()));
    }, Math.max(0, endAt - early - serverNow()));
  }

  private duration(trackId: string | null) { return (trackId && this.tracks.get(trackId)?.durationSec) || 0; }
  private currentIndex() { return this.queue.findIndex((q) => q.id === this.playback.itemId); }

  setDuration(trackId: string, durationSec: number) {
    const track = this.tracks.get(trackId);
    if (!track || track.durationSec || !(durationSec > 1 && durationSec < 12 * 3600)) return;
    this.tracks.set(trackId, { ...track, durationSec });
    this.armEndTimer();
    this.changed();
  }

  /** The first phone to decode a track sets the reference the others line up against. */
  submitAnalysis(trackId: string, a: TrackAnalysis): Fingerprint {
    const track = this.tracks.get(trackId);
    if (!track) throw new RoomError('That song is no longer in the room.');
    const existing = this.fingerprints.get(trackId);
    if (existing) return existing;
    const valid = Array.isArray(a?.peaks) && a.peaks.length <= 200 && a.peaks.every((n) => Number.isFinite(n))
      && typeof a.fingerprint?.samples === 'string' && a.fingerprint.samples.length <= 16_000
      && Number.isFinite(a.fingerprint.atSec) && a.fingerprint.atSec >= 0;
    if (!valid) throw new RoomError('Bad track analysis.');
    this.fingerprints.set(trackId, { atSec: a.fingerprint.atSec, samples: a.fingerprint.samples });
    this.tracks.set(trackId, { ...track, peaks: a.peaks.map((n) => Math.min(1, Math.max(0, n))) });
    this.changed();
    return this.fingerprints.get(trackId)!;
  }

  // ---------------------------------------------------------------- state

  state(): RoomState {
    return {
      id: this.id, pin: this.pin, name: this.name, hostId: this.hostId, collaborative: this.collaborative,
      shuffle: this.shuffle, repeat: this.repeat, tracks: Object.fromEntries(this.tracks), queue: this.queue,
      upNextTrackId: this.following(false)?.trackId ?? null, playback: this.playback,
      participants: [...this.members.values()].map(({ tokenHash, lastSeen, ready, ...p }) => p),
    };
  }

  telemetry() {
    return Object.fromEntries([...this.members.values()].map((m) => [m.id, m.telemetry]));
  }

  changed() { this.hooks.onState(this); }

  dispose() {
    clearTimeout(this.endTimer);
    clearInterval(this.prepareTimer);
  }

  serialize(): SavedRoom {
    return {
      id: this.id, pin: this.pin, name: this.name, hostId: this.hostId, collaborative: this.collaborative,
      shuffle: this.shuffle, repeat: this.repeat, queue: this.queue, unshuffled: this.unshuffled,
      playback: this.playback, tracks: Object.fromEntries(this.tracks),
      fingerprints: Object.fromEntries(this.fingerprints), uploadedBytes: this.uploadedBytes, createdAt: this.createdAt,
      members: [...this.members.values()].map(({ ready, telemetry, online, ...m }) => m),
    };
  }

  private restore(s: SavedRoom) {
    Object.assign(this, {
      hostId: s.hostId, collaborative: s.collaborative, shuffle: s.shuffle, repeat: s.repeat, queue: s.queue,
      unshuffled: s.unshuffled, uploadedBytes: s.uploadedBytes,
    });
    this.tracks = new Map(Object.entries(s.tracks));
    this.fingerprints = new Map(Object.entries(s.fingerprints));
    for (const m of s.members) this.members.set(m.id, { ...m, lastSeen: Date.now(), online: false, telemetry: blankTelemetry(), ready: new Set() });
    this.playback = s.playback;
    if (s.playback.status === 'preparing') this.playback = { ...s.playback, status: 'paused' };
    if (s.playback.status === 'playing') {
      const pos = this.positionNow();
      // Restarted mid-song: carry on. Song ended while the server was down: wait at the start of it.
      if (pos < this.duration(s.playback.trackId) - 2) this.armEndTimer();
      else this.playback = { ...s.playback, rev: s.playback.rev + 1, status: 'paused', positionSec: 0, at: serverNow() };
    }
  }
}

export const cleanName = (s: unknown, fallback = 'Phone') =>
  String(s ?? '').replace(/[\p{C}<>]/gu, '').trim().slice(0, 24) || fallback;
