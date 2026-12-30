import { mkdir, readFile, rename, rm, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { SavedRoom } from './room.ts';

export interface DriftSample {
  room_id: string; participant_id: string; platform: string;
  drift_ms: number; rtt_ms: number | null; output_latency_ms: number | null;
}

/** Where uploads and room state live. Swap in another backend by implementing this. */
export interface Store {
  readonly label: string;
  init(): Promise<void>;
  putFile(key: string, body: Buffer, contentType: string): Promise<void>;
  getFile(key: string): Promise<Buffer | null>;
  deleteFiles(keys: string[]): Promise<void>;
  saveRoom(room: SavedRoom): Promise<void>;
  loadRooms(): Promise<SavedRoom[]>;
  closeRoom(roomId: string): Promise<void>;
  logDrift(samples: DriftSample[]): Promise<void>;
}

/** Default: plain files under DATA_DIR. Good for local use and a single server with a disk. */
export class DiskStore implements Store {
  readonly label = 'local disk';
  constructor(private dir: string) {}
  private file(key: string) {
    if (!/^[\w-]+(\/[\w.-]+)*$/.test(key) || key.includes('..')) throw new Error('Bad storage key');
    return path.join(this.dir, 'files', key);
  }
  async init() {
    await mkdir(path.join(this.dir, 'rooms'), { recursive: true });
    await mkdir(path.join(this.dir, 'files'), { recursive: true });
  }
  async putFile(key: string, body: Buffer) {
    const f = this.file(key);
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, body);
  }
  async getFile(key: string) { return readFile(this.file(key)).catch(() => null); }
  async deleteFiles(keys: string[]) { await Promise.all(keys.map((k) => rm(this.file(k), { force: true }))); }
  async saveRoom(room: SavedRoom) {
    const f = path.join(this.dir, 'rooms', `${room.id}.json`);
    await writeFile(`${f}.tmp`, JSON.stringify(room));
    await rename(`${f}.tmp`, f);
  }
  async loadRooms() {
    const dir = path.join(this.dir, 'rooms');
    const out: SavedRoom[] = [];
    for (const f of await readdir(dir)) {
      if (!f.endsWith('.json')) continue;
      try { out.push(JSON.parse(await readFile(path.join(dir, f), 'utf8'))); } catch { /* half-written file from a crash */ }
    }
    return out;
  }
  async closeRoom(id: string) { await rm(path.join(this.dir, 'rooms', `${id}.json`), { force: true }); }
  async logDrift() {}
}

/** Supabase Postgres for rooms, private Supabase Storage bucket for audio. Schema: supabase/schema.sql */
export class SupabaseStore implements Store {
  readonly label = 'Supabase';
  constructor(private db: SupabaseClient, private bucket: string) {}
  async init() {
    const { error } = await this.db.from('rooms').select('id').limit(1);
    if (error) throw new Error(`Supabase is not ready: ${error.message}. Run supabase/schema.sql in the SQL editor first.`);
  }
  async putFile(key: string, body: Buffer, contentType: string) {
    const { error } = await this.db.storage.from(this.bucket).upload(key, body, { contentType, upsert: true });
    if (error) throw error;
  }
  async getFile(key: string) {
    const { data, error } = await this.db.storage.from(this.bucket).download(key);
    return error || !data ? null : Buffer.from(await data.arrayBuffer());
  }
  async deleteFiles(keys: string[]) {
    if (!keys.length) return;
    const { error } = await this.db.storage.from(this.bucket).remove(keys);
    if (error) throw error;
  }
  async saveRoom(room: SavedRoom) {
    const { error } = await this.db.from('rooms').upsert({
      id: room.id, pin: room.pin, name: room.name, state: room, updated_at: new Date().toISOString(),
    });
    if (error) throw error;
  }
  async loadRooms() {
    const { data, error } = await this.db.from('rooms').select('state').is('closed_at', null);
    if (error) throw error;
    return (data ?? []).map((r) => r.state as SavedRoom);
  }
  async closeRoom(id: string) {
    // Names, tokens and queue go with the room. Only the fact that it existed stays.
    const { error } = await this.db.from('rooms').update({ closed_at: new Date().toISOString(), state: {} }).eq('id', id);
    if (error) throw error;
  }
  async logDrift(samples: DriftSample[]) {
    if (!samples.length) return;
    const { error } = await this.db.from('sync_samples').insert(samples);
    if (error) throw error;
  }
}
