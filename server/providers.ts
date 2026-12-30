import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseBuffer, selectCover } from 'music-metadata';
import type { Track } from '../shared/types.ts';
import { RoomError } from './room.ts';
import type { Store } from './storage.ts';

export interface AudioFile { body: Buffer; contentType: string }

/**
 * A place music can come from. The sync engine only ever asks a provider for the bytes of a
 * track, so a new licensed catalogue is one class plus one line in `index.ts`.
 *
 * Only add a source whose licence covers sending the same recording to every phone in a room.
 * Spotify, Apple Music and YouTube do not allow that, and their audio must never pass through here.
 */
export interface MusicProvider {
  readonly id: string;
  /** Tracks anyone can browse. Upload-style providers return []. */
  catalogue(): Promise<Track[]>;
  audio(trackId: string): Promise<AudioFile | null>;
}

/** Royalty-free tracks shipped with the app. See library/library.json. */
export class LibraryProvider implements MusicProvider {
  readonly id = 'library';
  private items: (Track & { file: string })[] = [];
  constructor(private dir: string) {}
  async load() {
    const raw = await readFile(path.join(this.dir, 'library.json'), 'utf8').catch(() => '[]');
    this.items = (JSON.parse(raw) as any[]).map((t) => ({
      id: `lib-${t.id}`, provider: this.id, title: t.title, artist: t.artist, durationSec: t.durationSec,
      artUrl: null, license: t.license, peaks: null, file: path.basename(t.file),
    }));
  }
  async catalogue() { return this.items.map(({ file, ...t }) => t); }
  async audio(id: string) {
    const t = this.items.find((x) => x.id === id);
    if (!t) return null;
    return { body: await readFile(path.join(this.dir, t.file)), contentType: typeFor(t.file) };
  }
}

const EXTENSIONS: Record<string, string> = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac',
};
const typeFor = (file: string) => EXTENSIONS[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream';

/** Songs people add from their own phone. Stored per room and deleted when the room closes. */
export class UploadProvider implements MusicProvider {
  readonly id = 'upload';
  constructor(private store: Store) {}
  async catalogue() { return []; }

  async ingest(roomId: string, body: Buffer, originalName: string): Promise<Track> {
    const meta = await parseBuffer(body, undefined, { duration: true }).catch(() => null);
    const kind = meta && detect(meta.format.container ?? '', meta.format.codec ?? '');
    const durationSec = meta?.format.duration ?? 0;
    if (!meta || !kind || !meta.format.sampleRate) {
      throw new RoomError('That file isn’t audio every phone can play. Use MP3, M4A, AAC, WAV or FLAC.');
    }
    if (!(durationSec > 1)) throw new RoomError('That file is too short, or it’s damaged.');
    if (durationSec > 20 * 60) throw new RoomError('Songs can be up to 20 minutes long.');

    const id = `up-${randomUUID()}`;
    await this.store.putFile(`${roomId}/${id}.audio`, body, EXTENSIONS[kind]);
    const cover = selectCover(meta.common.picture);
    const hasArt = !!cover && /^image\/(jpe?g|png|webp)$/.test(cover.format) && cover.data.length < 4_000_000;
    if (hasArt) await this.store.putFile(`${roomId}/${id}.cover`, Buffer.from(cover!.data), cover!.format);

    const fileTitle = path.parse(originalName).name.replace(/[_]+/g, ' ').trim();
    return {
      id, provider: this.id, durationSec, peaks: null, license: 'Uploaded by a room member',
      title: (meta.common.title || fileTitle || 'Untitled').slice(0, 120),
      artist: (meta.common.artist || 'Unknown artist').slice(0, 120),
      artUrl: hasArt ? `/api/rooms/${roomId}/art/${id}` : null,
    };
  }

  /** Upload ids are only unique within a room, so the caller passes "roomId/trackId". */
  async audio(key: string) {
    const body = await this.store.getFile(`${key}.audio`);
    return body && { body, contentType: sniff(body) };
  }
  async art(key: string) {
    const body = await this.store.getFile(`${key}.cover`);
    return body && { body, contentType: body[0] === 0x89 ? 'image/png' : body[0] === 0x52 ? 'image/webp' : 'image/jpeg' };
  }
  async cleanUp(roomId: string, trackIds: string[]) {
    await this.store.deleteFiles(trackIds.flatMap((t) => [`${roomId}/${t}.audio`, `${roomId}/${t}.cover`]));
  }
}

function detect(container: string, codec: string): string | null {
  const c = container.toLowerCase(), k = codec.toLowerCase();
  if (c.includes('flac')) return 'flac';
  if (c.includes('wave')) return 'wav';
  if (c.includes('adts')) return 'aac';
  if (c.includes('mpeg') && k.includes('layer 3')) return 'mp3';
  if (/m4a|mp4|isom|3gp|qt/.test(c)) return 'm4a';
  return null;
}

function sniff(b: Buffer) {
  const s = b.toString('latin1', 0, 12);
  if (s.startsWith('fLaC')) return 'audio/flac';
  if (s.startsWith('RIFF')) return 'audio/wav';
  if (s.slice(4, 8) === 'ftyp') return 'audio/mp4';
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'audio/aac';
  return 'audio/mpeg';
}
