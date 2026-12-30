import { useSyncExternalStore } from 'react';
import { io, type Socket } from 'socket.io-client';
import { youTubeId } from '../../../shared/types.ts';
import type {
  Ack, ClientEvents, JoinResult, Playback, PlaybackCommand, RoomState, ServerEvents, Session, Telemetry, Track,
} from '../../../shared/types.ts';
import { ServerClock } from './clock.ts';
import { loadPrefs, platform, read, screenLock, trimOf, write, type Prefs } from './device.ts';
import { SyncEngine } from './engine.ts';
import { go } from './router.ts';
import { YouTubeDeck } from './youtube.ts';

const API = import.meta.env.VITE_SERVER_URL ?? '';

export interface AppState {
  connection: 'connecting' | 'online' | 'offline';
  session: Session | null;
  room: RoomState | null;
  /** True while we find out whether the room we were last in still exists. */
  restoring: boolean;
  prefs: Prefs;
  audio: Telemetry['audio'];
  loadError: string | null;
  loadedCurrent: boolean;
  videoNeedsTap: boolean;
  toast: { text: string; key: number } | null;
}

class App {
  readonly clock = new ServerClock();
  readonly engine: SyncEngine;
  readonly deck: YouTubeDeck;
  readonly socket: Socket<ServerEvents, ClientEvents>;
  private listeners = new Set<() => void>();
  private bootId = '';
  private toastTimer = 0;
  state: AppState;

  constructor() {
    const session = read<Session>('session');
    this.state = {
      connection: 'connecting', session, room: null, restoring: !!session, prefs: loadPrefs(),
      audio: 'locked', loadError: null, loadedCurrent: false, videoNeedsTap: false, toast: null,
    };
    this.engine = new SyncEngine(this.clock, {
      fetchTrack: (id) => this.fetchTrack(id),
      shareAnalysis: (trackId, analysis) => this.call('track:analysis', { trackId, analysis }),
      onReady: () => this.sendReady(),
      onChange: () => this.syncAudioState(),
    });
    this.deck = new YouTubeDeck(this.clock, {
      onReady: () => this.sendReady(),
      onChange: () => this.syncAudioState(),
      onDuration: (trackId, durationSec) => { if (!this.state.room?.tracks[trackId]?.durationSec) this.socket.emit('track:duration', { trackId, durationSec }); },
    });
    this.engine.trimSec = this.deck.trimSec = trimOf(this.state.prefs);

    this.socket = io(API || undefined, {
      transports: ['websocket', 'polling'], tryAllTransports: true, // some hosts block WebSockets
      reconnectionDelay: 400, reconnectionDelayMax: 3000,
      reconnection: this.state.prefs.autoReconnect,
    });
    this.socket.on('connect', () => this.onConnect());
    this.socket.on('disconnect', () => this.set({ connection: 'offline' }));
    this.socket.on('connect_error', () => this.set({ connection: 'offline' }));
    this.socket.on('room:state', (room) => this.onRoom(room));
    this.socket.on('room:playback', (p) => this.onPlayback(p));
    this.socket.on('room:telemetry', (t) => {
      const room = this.state.room;
      if (room) this.set({ room: { ...room, participants: room.participants.map((p) => (t[p.id] ? { ...p, telemetry: t[p.id] } : p)) } });
    });
    this.socket.on('room:ended', ({ reason }) => {
      this.forget();
      go('/');
      this.toast({ closed: 'The host closed the room.', removed: 'The host removed this phone.', replaced: 'You opened this room in another tab.' }[reason]);
    });

    setInterval(() => this.ping(), 2000);
    setInterval(() => this.report(), 1000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      this.engine.wake();
      if (this.socket.connected) this.burst();
      else if (this.state.prefs.autoReconnect && !this.socket.active) this.socket.connect();
    });
    window.addEventListener('online', () => { if (this.state.prefs.autoReconnect) this.reconnect(); });
  }

  // ---------------------------------------------------------------- store

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  get = () => this.state;
  private set(patch: Partial<AppState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((fn) => fn());
  }
  toast(text: string) {
    clearTimeout(this.toastTimer);
    this.set({ toast: { text, key: Date.now() } });
    this.toastTimer = window.setTimeout(() => this.set({ toast: null }), 4000);
  }

  get me() { return this.state.room?.participants.find((p) => p.id === this.state.session?.participantId) ?? null; }

  // ---------------------------------------------------------------- connection

  private async onConnect() {
    this.set({ connection: 'online' });
    this.burst();
    const { session } = this.state;
    if (!session) return this.set({ restoring: false });
    try { this.entered(await this.call('room:resume', session)); }
    catch (e: any) {
      if (e.code !== 'no-room') return this.set({ restoring: false });
      const wasInside = !!this.state.room || location.pathname.startsWith('/room');
      this.forget();
      if (wasInside) { go('/'); this.toast(e.message); }
    }
  }

  reconnect() { this.socket.disconnect(); this.socket.connect(); }

  private burst() { for (let i = 0; i < 12; i++) setTimeout(() => this.ping(), i * 70); }
  private ping() {
    if (!this.socket.connected) return;
    const sent = performance.now();
    this.socket.volatile.emit('time:ping', (serverMs) => {
      const wasReady = this.clock.ready;
      this.clock.add(sent, performance.now(), serverMs);
      if (!wasReady && this.clock.ready && this.state.room) this.follow(this.state.room.playback);
    });
  }

  /** Emits an event and resolves with the server's answer, or throws a message worth showing. */
  call<K extends keyof ClientEvents>(event: K, ...args: any[]): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.socket.connected) return reject(new Error('You’re offline. Reconnecting now.'));
      (this.socket as any).timeout(8000).emit(event, ...args, (err: unknown, ack: Ack<any>) => {
        if (err) reject(new Error('The server didn’t answer. Try again.'));
        else if (!ack.ok) reject(Object.assign(new Error(ack.error), { code: ack.code }));
        else resolve(ack.data);
      });
    });
  }
  /** Same, but failures become a toast. For buttons. */
  do<K extends keyof ClientEvents>(event: K, ...args: any[]) {
    return this.call(event, ...args).then(() => true, (e: Error) => { this.toast(e.message); return false; });
  }
  command(c: PlaybackCommand) { return this.do('playback:command', c); }

  // ---------------------------------------------------------------- room

  /** On a slow link people can tap before the first connection is up. Wait for it rather than fail. */
  private connected() {
    if (this.socket.connected) return Promise.resolve();
    if (!this.socket.active) this.socket.connect(); // connecting twice at once opens a second, dead session
    return new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => { this.socket.off('connect', ok); reject(new Error('Can’t reach the server. Check your connection and try again.')); }, 10_000);
      const ok = () => { clearTimeout(t); resolve(); };
      this.socket.once('connect', ok);
    });
  }
  async create(name: string, roomName: string) { await this.connected(); this.entered(await this.call('room:create', { name, roomName, platform })); }
  async join(pin: string, name: string) { await this.connected(); this.entered(await this.call('room:join', { pin, name, platform })); }

  private entered({ session, room, bootId }: JoinResult) {
    if (this.bootId && this.bootId !== bootId) { this.clock.reset(); this.burst(); }
    this.bootId = bootId;
    if (this.state.session?.participantId !== session.participantId) this.engine.reset();
    write('session', session);
    this.set({ session, restoring: false });
    this.onRoom(room);
    this.report();
    this.sendReady();
  }

  async leave() {
    if (await this.do('room:leave')) { this.forget(); go('/'); }
  }

  private forget() {
    write('session', null);
    this.engine.reset();
    this.deck.reset();
    screenLock.set(false);
    this.set({ session: null, room: null, restoring: false });
  }

  private onRoom(room: RoomState) {
    if (room.id !== this.state.session?.roomId) return;
    this.set({ room });
    const me = this.me;
    if (me) { this.engine.setVolume(me.volume, me.muted); this.deck.setVolume(me.volume, me.muted); }
    this.loadTracks(room);
    this.onPlayback(room.playback);
  }

  private loadTracks(room: RoomState) {
    const want = [room.playback.trackId, this.state.prefs.preload ? room.upNextTrackId : null];
    this.engine.want([...new Set(want.filter((x): x is string => !!x && !youTubeId(x)))]);
  }

  private onPlayback(playback: Playback) {
    const room = this.state.room;
    if (!room || playback.rev < room.playback.rev) return;
    if (playback !== room.playback) this.set({ room: { ...room, playback } });
    if (playback.trackId && !this.isLoaded(playback.trackId)) this.loadTracks(this.state.room!);
    this.follow(playback);
    screenLock.set(this.state.prefs.keepAwake && (playback.status === 'playing' || playback.status === 'preparing'));
    this.syncAudioState();
  }

  /** Hands the room's instructions to whichever player owns this track, and quiets the other. */
  private follow(p: Playback) {
    this.engine.apply(youTubeId(p.trackId) ? { ...p, status: 'paused' } : p);
    this.deck.apply(p);
  }
  private isLoaded(id: string) { return this.engine.isLoaded(id) || this.deck.readyTrackId === id; }
  private sendReady() {
    if (this.state.room) this.socket.emit('device:ready', { trackIds: [...this.engine.loadedIds, this.deck.readyTrackId].filter((x): x is string => !!x) });
  }

  /** Song position by the shared clock, for the progress bar. */
  position() {
    const p = this.state.room?.playback;
    if (!p) return 0;
    if (p.status === 'playing') return Math.max(p.positionSec, p.positionSec + (this.clock.now() - p.at) / 1000);
    return p.positionSec;
  }

  private syncAudioState() {
    const id = this.state.room?.playback.trackId, video = !!youTubeId(id);
    const audio = this.engine.audioState, loadError = video ? this.deck.error : this.engine.loadError;
    const loadedCurrent = !!id && this.isLoaded(id), videoNeedsTap = video && this.deck.needsTap;
    if (audio !== this.state.audio || loadError !== this.state.loadError || loadedCurrent !== this.state.loadedCurrent || videoNeedsTap !== this.state.videoNeedsTap) {
      const changed = audio !== this.state.audio;
      this.set({ audio, loadError, loadedCurrent, videoNeedsTap });
      if (changed) this.report();
    }
  }

  private report() {
    if (!this.state.room || !this.socket.connected) return;
    const round = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);
    this.socket.volatile.emit('device:telemetry', {
      driftMs: round(this.engine.driftMs ?? this.deck.driftMs), rttMs: round(this.clock.rtt),
      clockErrorMs: round(this.clock.rtt === null ? null : this.clock.rtt / 2),
      outputLatencyMs: round(this.engine.outputLatencyMs === null ? null : this.engine.outputLatencyMs + Math.max(0, this.engine.trimSec * 1000)), audio: this.engine.audioState, corrections: this.engine.corrections + this.deck.corrections,
    });
  }

  // ---------------------------------------------------------------- files

  private auth() {
    const s = this.state.session;
    return s ? { Authorization: `Bearer ${s.participantId}.${s.token}` } : undefined;
  }
  private async fetchTrack(id: string) {
    const r = await fetch(`${API}/api/rooms/${this.state.session?.roomId}/audio/${id}`, { headers: this.auth() });
    if (!r.ok) throw new Error(String(r.status));
    return r.arrayBuffer();
  }
  async library(): Promise<Track[]> {
    const r = await fetch(`${API}/api/library`);
    if (!r.ok) throw new Error('The library didn’t load. Try again.');
    return r.json();
  }
  async youtube(query: string): Promise<Track[]> {
    const r = await fetch(`${API}/api/youtube?q=${encodeURIComponent(query)}`);
    const body = await r.json().catch(() => null);
    if (!r.ok) throw new Error(body?.error ?? 'YouTube search isn’t answering. Try again.');
    return body;
  }
  artUrl(t: Track) { return t.artUrl && (t.artUrl.startsWith('/') ? API + t.artUrl : t.artUrl); }

  upload(file: File, onProgress: (fraction: number) => void) {
    return new Promise<Track>((resolve, reject) => {
      const x = new XMLHttpRequest(), body = new FormData();
      body.append('rights', 'yes');
      body.append('file', file);
      x.open('POST', `${API}/api/rooms/${this.state.session?.roomId}/tracks`);
      x.setRequestHeader('Authorization', this.auth()!.Authorization);
      x.responseType = 'json';
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      x.onload = () => (x.status === 201 ? resolve(x.response) : reject(new Error(x.response?.error ?? 'The upload failed. Try again.')));
      x.onerror = () => reject(new Error('The upload was interrupted. Check your connection and try again.'));
      x.send(body);
    });
  }

  // ---------------------------------------------------------------- preferences

  useSpeaker(speaker: Prefs['speaker']) {
    // Some browsers already include Bluetooth in the delay they report. If not, start from a typical one.
    const known = (this.engine.outputLatencyMs ?? 0) > 100;
    const first = speaker === 'bluetooth' && this.state.prefs.bluetoothMs === null;
    this.setPrefs({ speaker, ...(first ? { bluetoothMs: known ? 0 : 150 } : {}) });
  }

  setPrefs(patch: Partial<Prefs>) {
    const prefs = { ...this.state.prefs, ...patch };
    write('prefs', prefs);
    this.set({ prefs });
    this.deck.trimSec = trimOf(prefs);
    this.engine.setTrim(trimOf(prefs));
    this.socket.io.reconnection(prefs.autoReconnect);
    const p = this.state.room?.playback;
    if (p) { screenLock.set(prefs.keepAwake && p.status === 'playing'); this.loadTracks(this.state.room!); }
  }
}

export const app = new App();
(window as any).__musicroom = app; // read by the automated sync test

export function useApp() { return useSyncExternalStore(app.subscribe, app.get); }
