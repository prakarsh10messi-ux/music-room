import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { analyse, decoderOffset, type Pcm } from '../client/src/lib/analysis.ts';
import { ServerClock } from '../client/src/lib/clock.ts';
import { Room, RoomError } from '../server/room.ts';
import { videoId } from '../server/youtube.ts';
import type { Track } from '../shared/types.ts';

const track = (id: string, durationSec = 100): Track => ({ id, provider: 'library', title: id, artist: '', durationSec, artUrl: null, license: '', peaks: null });
const makeRoom = () => {
  const room = new Room('123456', 'Test', { onState() {}, onPlayback() {} });
  const host = room.addMember('Host', 'iPhone', true);
  for (const t of ['a', 'b', 'c', 'd', 'e']) room.addToQueue(track(t), room.members.get(host.participantId)!);
  room.setTelemetry(host.participantId, { driftMs: 0, rttMs: 20, clockErrorMs: 10, outputLatencyMs: 10, audio: 'running', corrections: 0 });
  return { room, host };
};
const order = (r: Room) => r.queue.map((q) => q.trackId).join('');

test('clock settles within 5 ms on a jittery connection and survives the phone sleeping', () => {
  const c = new ServerClock();
  let seed = 1; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const run = (truth: number, from: number, n: number) => {
    for (let i = 0; i < n; i++) { const up = 20 + rnd() ** 3 * 200, down = 20 + rnd() ** 3 * 200, t = from + i * 1000; c.add(t, t + up + down, t + up + truth); }
  };
  run(5000, 0, 30);
  assert.ok(Math.abs(c.offset - 5000) < 5, `off by ${c.offset - 5000}`);
  run(65000, 31000, 12);
  assert.ok(Math.abs(c.offset - 65000) < 8, `after sleep off by ${c.offset - 65000}`);
});

test('finds the extra silence a different decoder adds, across sample rates', () => {
  const make = (rate: number, padSec: number): Pcm => {
    const d = new Float32Array(rate * 6);
    for (let i = 0; i < d.length; i++) {
      const t = i / rate - padSec, b = ((t % 0.47) + 0.47) % 0.47;
      d[i] = t < 0 ? 0 : (Math.sin(2 * Math.PI * (220 + 90 * Math.floor(t / 0.47)) * t) + 0.4 * Math.sin(t * 5000)) * Math.exp(-b * 9) * 0.5;
    }
    return { sampleRate: rate, duration: 6, length: d.length, numberOfChannels: 1, getChannelData: () => d };
  };
  const ref = analyse(make(48000, 0)).fingerprint;
  for (const [rate, pad] of [[48000, 0], [44100, 0.0261], [48000, 0.048], [44100, -0.0]] as const) {
    assert.ok(Math.abs(decoderOffset(make(rate, pad), ref) - pad) < 0.0005, `${rate} ${pad} -> ${decoderOffset(make(rate, pad), ref)}`);
  }
});

test('play schedules a future start; pause and seek keep the position', () => {
  const { room, host } = makeRoom();
  room.setReady(host.participantId, ['a', 'b']);
  room.command({ type: 'play' });
  assert.equal(room.playback.status, 'playing');
  assert.ok(room.playback.at > performance.timeOrigin + performance.now() + 100);
  room.command({ type: 'seek', positionSec: 40 });
  room.command({ type: 'pause' });
  assert.equal(room.playback.status, 'paused');
  assert.ok(Math.abs(room.playback.positionSec - 40) < 0.6);
  room.command({ type: 'next' });
  assert.equal(room.playback.trackId, 'b');
  assert.equal(room.playback.status, 'paused', 'skipping while paused stays paused');
  room.dispose();
});

test('waits for every phone to load, then starts', () => {
  const { room, host } = makeRoom();
  const guest = room.addMember('Guest', 'Android', false);
  room.setTelemetry(guest.participantId, { driftMs: null, rttMs: 90, clockErrorMs: 45, outputLatencyMs: 30, audio: 'running', corrections: 0 });
  room.setReady(host.participantId, ['a']);
  room.command({ type: 'play' });
  assert.equal(room.playback.status, 'preparing');
  room.setReady(guest.participantId, ['a']);
  assert.equal(room.playback.status, 'playing');
  room.dispose();
});

test('shuffle keeps the current song and turning it off restores the order', () => {
  const { room } = makeRoom();
  room.command({ type: 'shuffle', on: true });
  assert.equal(order(room)[0], 'a');
  assert.equal([...order(room)].sort().join(''), 'abcde');
  room.command({ type: 'shuffle', on: false });
  assert.equal(order(room), 'abcde');
  room.dispose();
});

test('moves to the next song when one ends, and stops at the end of the queue', async () => {
  const { room, host } = makeRoom();
  room.tracks.set('a', track('a', 2)); room.tracks.set('b', track('b', 2));
  room.queue = room.queue.slice(0, 2);
  room.setReady(host.participantId, ['a', 'b']);
  room.command({ type: 'play' });
  const end = room.playback.at + 2000;
  await new Promise((r) => setTimeout(r, 1800));
  assert.equal(room.playback.trackId, 'b');
  assert.ok(Math.abs(room.playback.at - end) < 1, 'next song starts exactly as the last one ends');
  await new Promise((r) => setTimeout(r, 2900));
  assert.equal(room.playback.status, 'paused');
  assert.equal(room.playback.trackId, 'a');
  room.dispose();
});

test('a saved room comes back with the same song, position and members', () => {
  const { room, host } = makeRoom();
  room.setReady(host.participantId, ['a']);
  room.command({ type: 'play' });
  const saved = JSON.parse(JSON.stringify(room.serialize()));
  assert.ok(!JSON.stringify(saved).includes(host.token), 'raw tokens are never stored');
  const again = new Room(saved.pin, saved.name, { onState() {}, onPlayback() {} }, saved);
  assert.equal(again.playback.trackId, 'a');
  assert.ok(again.authenticate(host.participantId, host.token));
  assert.equal(again.authenticate(host.participantId, 'nope'), null);
  room.dispose(); again.dispose();
});

test('a YouTube song waits for its length before setting the end', () => {
  const { room, host } = makeRoom();
  room.addToQueue(track('yt-abcdefghijk', 0), room.members.get(host.participantId)!);
  room.setReady(host.participantId, ['yt-abcdefghijk']);
  room.command({ type: 'jump', itemId: room.queue.at(-1)!.id });
  assert.equal(room.playback.status, 'playing');
  room.command({ type: 'seek', positionSec: 90 });
  assert.equal(room.playback.positionSec, 90);
  room.setDuration('yt-abcdefghijk', 213);
  assert.equal(room.tracks.get('yt-abcdefghijk')!.durationSec, 213);
  room.dispose();
});

test('reads every kind of YouTube link and nothing else', () => {
  for (const u of ['https://www.youtube.com/watch?v=abcdefghijk&t=10', 'https://youtu.be/abcdefghijk?si=x', 'youtube.com/shorts/abcdefghijk', 'https://music.youtube.com/watch?v=abcdefghijk']) assert.equal(videoId(u), 'abcdefghijk', u);
  for (const u of ['https://evil.com/watch?v=abcdefghijk', 'hello', 'https://youtube.com/@someone', 'https://notyoutube.com/watch?v=abcdefghijk']) assert.equal(videoId(u), null, u);
  assert.throws(() => makeRoom().room.command({ type: 'nope' } as any), RoomError);
});

test('schema.sql runs on Postgres, twice, and blocks duplicate open PINs', async () => {
  const db = new PGlite();
  await db.exec('create schema storage; create table storage.buckets (id text primary key, name text, public boolean);');
  const sql = await readFile('supabase/schema.sql', 'utf8');
  await db.exec(sql); await db.exec(sql);
  const add = (id: string) => db.query(`insert into rooms (id, pin, name) values ($1, '123456', 'x')`, [id]);
  await add('00000000-0000-0000-0000-000000000001');
  await assert.rejects(add('00000000-0000-0000-0000-000000000002'));
  await db.query('update rooms set closed_at = now()');
  await add('00000000-0000-0000-0000-000000000002');
  await db.query(`insert into sync_samples (room_id, participant_id, platform, drift_ms) values ('00000000-0000-0000-0000-000000000002', gen_random_uuid(), 'iPhone', -3.2)`);
  assert.equal((await db.query<any>('select * from sync_report')).rows[0].platform, 'iPhone');
});
