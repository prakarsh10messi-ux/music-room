/** Runs the real server against a stand-in for Supabase's REST and Storage APIs. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import test from 'node:test';
import { io } from 'socket.io-client';

test('rooms and uploads are kept in Supabase and survive a restart', async () => {
  const rows = new Map<string, any>(), files = new Map<string, Buffer>(), keys = new Set<string>();
  const fake = http.createServer(async (req, res) => {
    const parts: Buffer[] = []; for await (const c of req) parts.push(c); const body = Buffer.concat(parts);
    keys.add(String(req.headers.apikey));
    const url = new URL(req.url!, 'http://x'), send = (o: unknown, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (url.pathname === '/rest/v1/rooms') {
      if (req.method === 'GET') return send([...rows.values()].filter((r) => !r.closed_at));
      const data = JSON.parse(String(body));
      if (req.method === 'POST') { rows.set(data.id, { ...rows.get(data.id), ...data }); return send(null, 201); }
      const id = url.searchParams.get('id')!.slice(3); rows.set(id, { ...rows.get(id), ...data }); return send(null);
    }
    if (url.pathname === '/rest/v1/sync_samples') return send(null, 201);
    if (url.pathname.startsWith('/storage/v1/object')) {
      const key = decodeURIComponent(url.pathname.replace(/^\/storage\/v1\/object\/(authenticated\/)?music-room-audio\/?/, ''));
      if (req.method === 'POST' || req.method === 'PUT') { files.set(key, body); return send({ Key: key, Id: '1' }); }
      if (req.method === 'DELETE') { for (const k of JSON.parse(String(body)).prefixes) files.delete(k); return send([]); }
      const f = files.get(key); return f ? res.end(f) : send({ message: 'missing' }, 404);
    }
    send({}, 404);
  }).listen(9301);
  const start = async () => {
    const p = spawn('npx', ['tsx', 'server/index.ts'], { detached: true, stdio: 'ignore', env: { ...process.env, PORT: '9300', SUPABASE_URL: 'http://127.0.0.1:9301', SUPABASE_SERVICE_ROLE_KEY: 'service-key', NO_PROXY: '127.0.0.1' } });
    for (let i = 0; i < 100; i++) { try { const h: any = await (await fetch('http://127.0.0.1:9300/api/health')).json(); assert.equal(h.storage, 'Supabase'); return p; } catch (e) { if ((e as any).code === 'ERR_ASSERTION') throw e; await new Promise((r) => setTimeout(r, 100)); } }
    throw new Error('no start');
  };
  const call = (s: any, ...a: any[]) => new Promise<any>((ok, no) => s.timeout(4000).emit(...a, (e: any, k: any) => (e ? no(e) : k.ok ? ok(k.data) : no(new Error(k.error)))));
  let server = await start();
  try {
    let s = io('http://127.0.0.1:9300', { transports: ['websocket'] });
    const { session } = await call(s, 'room:create', { name: 'Host', roomName: '', platform: 'x' });
    const form = new FormData();
    form.append('rights', 'yes');
    form.append('file', new Blob([await readFile('library/sync-check.flac')]), 'ticks.flac');
    const auth = { Authorization: `Bearer ${session.participantId}.${session.token}` };
    const up = await fetch(`http://127.0.0.1:9300/api/rooms/${session.roomId}/tracks`, { method: 'POST', body: form, headers: auth });
    assert.equal(up.status, 201);
    const track: any = await up.json();
    const junk = new FormData(); junk.append('rights', 'yes'); junk.append('file', new Blob(['<script>alert(1)</script>']), 'x.mp3');
    assert.equal((await fetch(`http://127.0.0.1:9300/api/rooms/${session.roomId}/tracks`, { method: 'POST', body: junk, headers: auth })).status, 400);
    await new Promise((r) => setTimeout(r, 2500));
    s.close();
    process.kill(-server.pid!, 'SIGTERM'); await new Promise((r) => setTimeout(r, 700));
    server = await start();
    s = io('http://127.0.0.1:9300', { transports: ['websocket'] });
    const back = await call(s, 'room:resume', session);
    assert.equal(back.room.queue[0].trackId, track.id);
    const audio = await fetch(`http://127.0.0.1:9300/api/rooms/${session.roomId}/audio/${track.id}`, { headers: auth });
    assert.equal(audio.headers.get('content-type'), 'audio/flac');
    assert.equal((await audio.arrayBuffer()).byteLength, (await readFile('library/sync-check.flac')).length);
    await call(s, 'room:close');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(files.size, 0, 'uploads are deleted when the room closes');
    assert.ok([...rows.values()][0].closed_at);
    assert.deepEqual([...rows.values()][0].state, {}, 'names and queue are erased');
    assert.deepEqual([...keys], ['service-key']);
    s.close();
  } finally { try { process.kill(-server.pid!, 'SIGKILL'); } catch {} fake.close(); fake.closeAllConnections(); }
});
