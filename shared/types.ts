/** Types shared by the server and every phone. */

export type Repeat = 'off' | 'all' | 'one';

export interface Track {
  id: string;
  /** Which MusicProvider the track came from ("library", "upload", ...). */
  provider: string;
  title: string;
  artist: string;
  /** 0 until known. YouTube only tells us once a player has loaded the video. */
  durationSec: number;
  artUrl: string | null;
  license: string;
  /** 0..1 loudness bars for the scrubber. Filled in by the first phone that decodes the track. */
  peaks: number[] | null;
}

export interface QueueItem {
  id: string;
  trackId: string;
  addedById: string | null;
  addedByName: string;
}

/**
 * The single source of truth for what everyone should be hearing.
 *
 * playing:   the track was (or will be) at `positionSec` when the server clock reads `at`.
 * paused:    playback stops (or stopped) at `positionSec` when the server clock reads `at`.
 * preparing: phones are loading `trackId`. Whatever was playing before stops at `at`.
 */
export interface Playback {
  rev: number;
  status: 'idle' | 'preparing' | 'playing' | 'paused';
  itemId: string | null;
  trackId: string | null;
  positionSec: number;
  at: number;
}

export type AudioState = 'locked' | 'running' | 'interrupted';

export interface Telemetry {
  /** How far this phone is from where the server clock says it should be. Positive = ahead. */
  driftMs: number | null;
  rttMs: number | null;
  /** Half the best round trip: the most the clock estimate can be wrong by. */
  clockErrorMs: number | null;
  /** Output delay the browser reports for this phone's speaker or headphones. */
  outputLatencyMs: number | null;
  audio: AudioState;
  corrections: number;
}

export interface Participant {
  id: string;
  name: string;
  isHost: boolean;
  online: boolean;
  platform: string;
  volume: number;
  muted: boolean;
  joinedAt: number;
  telemetry: Telemetry;
}

export interface RoomState {
  id: string;
  pin: string;
  name: string;
  hostId: string;
  collaborative: boolean;
  shuffle: boolean;
  repeat: Repeat;
  tracks: Record<string, Track>;
  queue: QueueItem[];
  upNextTrackId: string | null;
  playback: Playback;
  participants: Participant[];
}

export interface Session {
  roomId: string;
  participantId: string;
  /** Secret that proves who this phone is when it reconnects. */
  token: string;
}

export interface JoinResult {
  session: Session;
  room: RoomState;
  /** Changes when the server restarts, so phones know to re-measure the clock. */
  bootId: string;
}

/** A half-second snippet used to line up phones whose MP3/AAC decoders pad differently. */
export interface Fingerprint {
  atSec: number;
  /** base64 Int16, mono, FINGERPRINT_RATE Hz */
  samples: string;
}

export interface TrackAnalysis {
  durationSec: number;
  peaks: number[];
  fingerprint: Fingerprint;
}

export const YOUTUBE = 'youtube';
/** YouTube track ids are "yt-" plus the video id. */
export const youTubeId = (trackId: string | null | undefined) => (trackId?.startsWith('yt-') ? trackId.slice(3) : null);

export const FINGERPRINT_RATE = 8000;
export const PEAK_COUNT = 72;

export type Ack<T = undefined> = { ok: true; data: T } | { ok: false; error: string; code?: string };

export type PlaybackCommand =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'seek'; positionSec: number }
  | { type: 'next' }
  | { type: 'previous' }
  | { type: 'jump'; itemId: string }
  | { type: 'shuffle'; on: boolean }
  | { type: 'repeat'; mode: Repeat };

type Cb<T = undefined> = (ack: Ack<T>) => void;

export interface ClientEvents {
  'time:ping': (cb: (serverMs: number) => void) => void;
  'room:create': (p: { name: string; roomName: string; platform: string }, cb: Cb<JoinResult>) => void;
  'room:join': (p: { pin: string; name: string; platform: string }, cb: Cb<JoinResult>) => void;
  'room:resume': (p: Session, cb: Cb<JoinResult>) => void;
  'room:leave': (cb: Cb) => void;
  'room:close': (cb: Cb) => void;
  'room:remove': (p: { participantId: string }, cb: Cb) => void;
  'room:collaborative': (p: { on: boolean }, cb: Cb) => void;
  'playback:command': (p: PlaybackCommand, cb: Cb) => void;
  'queue:add': (p: { trackId: string; next?: boolean }, cb: Cb) => void;
  'queue:remove': (p: { itemId: string }, cb: Cb) => void;
  'queue:reorder': (p: { itemIds: string[] }, cb: Cb) => void;
  'device:update': (p: { participantId: string; volume?: number; muted?: boolean; name?: string }, cb: Cb) => void;
  /** Every track this phone has decoded and could start this instant. */
  'device:ready': (p: { trackIds: string[] }) => void;
  'device:telemetry': (p: Telemetry) => void;
  'track:duration': (p: { trackId: string; durationSec: number }) => void;
  'track:analysis': (p: { trackId: string; analysis: TrackAnalysis }, cb: Cb<Fingerprint>) => void;
}

export interface ServerEvents {
  'room:state': (room: RoomState) => void;
  'room:playback': (playback: Playback) => void;
  'room:telemetry': (t: Record<string, Telemetry>) => void;
  'room:ended': (p: { reason: 'closed' | 'removed' | 'replaced' }) => void;
}
