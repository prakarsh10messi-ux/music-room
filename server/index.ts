import { randomInt, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import multer from 'multer';
import { Server, type Socket } from 'socket.io';
import { WebSocket } from 'ws';
import type { Ack, ClientEvents, JoinResult, ServerEvents, Session, Telemetry } from '../shared/types.ts';
import { youTubeId } from '../shared/types.ts';
import { serverNow } from './clock.ts';
import { config } from './config.ts';
import { LibraryProvider, UploadProvider, type MusicProvider } from './providers.ts';
import { YouTubeProvider } from './youtube.ts';
import { cleanName, Room, RoomError, type RoomHooks } from './room.ts';
import { DiskStore, SupabaseStore, type DriftSample, type Store } from './storage.ts';

const bootId = randomUUID();

const store: Store = config.supabaseUrl && config.supabaseServiceKey
  ? new SupabaseStore(createClient(config.supabaseUrl, config.supabaseServiceKey, {
      auth: { persistSession: false }, realtime: { transport: WebSocket as any },
    }), config.supabaseBucket)
  : new DiskStore(config.dataDir);

const library = new LibraryProvider(config.libraryDir);
const uploads = new UploadProvider(store);
const youtube = new YouTubeProvider(config.youtubeApiKey);
/** Add another licensed source here. */
const providers: Record<string, MusicProvider> = { library, upload: uploads, youtube };

const app = express();
app.set('trust proxy', config.trustProxy);
const server = http.createServer(app);
const cors = config.corsOrigins.length ? { origin: config.corsOrigins } : undefined;
const io = new Server<ClientEvents, ServerEvents>(server, {
  cors, maxHttpBufferSize: 200_000, pingInterval: 5000, pingTimeout: 7000,
});
type S = Socket<ClientEvents, ServerEvents>;

// ------------------------------------------------------------------ rooms

const rooms = new Map<string, Room>();
const byPin = new Map<string, Room>();
const sockets = new Map<string, S>(); // participantId -> live socket
const dirty = new Set<Room>();
const pendingBroadcast = new Set<Room>();

const hooks: RoomHooks = {
  onPlayback(room) { io.to(room.id).emit('room:playback', room.playback); dirty.add(room); },
  onState(room) {
    dirty.add(room);
    // Several changes in one tick become one message.
    if (pendingBroadcast.has(room)) return;
    pendingBroadcast.add(room);
    setImmediate(() => { pendingBroadcast.delete(room); io.to(room.id).emit('room:state', room.state()); });
  },
};

function register(room: Room) { rooms.set(room.id, room); byPin.set(room.pin, room); }

function newPin() {
  for (;;) {
    const pin = String(randomInt(100000, 1000000));
    if (!byPin.has(pin)) return pin;
  }
}

async function closeRoom(room: Room) {
  io.to(room.id).emit('room:ended', { reason: 'closed' });
  io.in(room.id).socketsLeave(room.id);
  for (const id of room.members.keys()) sockets.delete(id);
  room.dispose();
  rooms.delete(room.id);
  byPin.delete(room.pin);
  dirty.delete(room);
  await saving;
  await store.closeRoom(room.id);
  await uploads.cleanUp(room.id, [...room.tracks.values()].filter((t) => t.provider === 'upload').map((t) => t.id));
}

const logError = (what: string) => (e: unknown) => console.error(`${what}:`, e instanceof Error ? e.message : e);

let saving: Promise<unknown> = Promise.resolve();
const flush = () => {
  const batch = [...dirty];
  dirty.clear();
  saving = saving.then(() => Promise.all(batch.filter((r) => rooms.has(r.id)).map((r) =>
    store.saveRoom(r.serialize()).catch((e) => { dirty.add(r); logError('Saving a room failed, will retry')(e); }))));
  return saving;
};
setInterval(flush, 2000).unref();
setInterval(() => {
  for (const room of rooms.values()) {
    if (room.sweep(config.roomIdleMinutes * 60_000)) closeRoom(room).catch(logError('Closing an idle room failed'));
  }
}, 60_000).unref();
setInterval(() => { for (const r of rooms.values()) io.to(r.id).emit('room:telemetry', r.telemetry()); }, 1000).unref();
setInterval(() => {
  const samples: DriftSample[] = [];
  for (const r of rooms.values()) {
    if (r.playback.status !== 'playing') continue;
    for (const m of r.members.values()) {
      if (m.telemetry.driftMs === null) continue;
      samples.push({
        room_id: r.id, participant_id: m.id, platform: m.platform, drift_ms: m.telemetry.driftMs,
        rtt_ms: m.telemetry.rttMs, output_latency_ms: m.telemetry.outputLatencyMs,
      });
    }
  }
  store.logDrift(samples).catch(logError('Logging drift failed'));
}, 15_000).unref();

// ------------------------------------------------------------------ http

app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      'img-src': ["'self'", 'data:', 'blob:', 'https://i.ytimg.com'],
      'script-src': ["'self'", 'https://www.youtube.com', 'https://s.ytimg.com'],
      'frame-src': ['https://www.youtube.com', 'https://www.youtube-nocookie.com'],
      'media-src': ["'self'", 'blob:'],
      'connect-src': ["'self'", 'ws:', 'wss:'], 'upgrade-insecure-requests': null,
    },
  },
  // YouTube requires embedded players to say which site they're on.
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  strictTransportSecurity: false, // set by the HTTPS proxy, so plain-http testing on a LAN keeps working
  crossOriginOpenerPolicy: false,
  originAgentCluster: false,
}));
if (config.corsOrigins.length) {
  app.use('/api', (req, res, next) => {
    const o = req.headers.origin;
    if (o && config.corsOrigins.includes(o)) {
      res.set({ 'Access-Control-Allow-Origin': o, Vary: 'Origin', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Cross-Origin-Resource-Policy': 'cross-origin' });
    }
    req.method === 'OPTIONS' ? res.sendStatus(204) : next();
  });
}

app.get('/api/health', (_req, res) => { res.json({ ok: true, rooms: rooms.size, storage: store.label }); });
app.get('/api/library', async (_req, res) => { res.json(await library.catalogue()); });

app.get('/api/youtube', rateLimit({ windowMs: 60_000, limit: 40, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many searches. Wait a minute.' } }), async (req, res) => {
  const q = String(req.query.q ?? '').trim().slice(0, 200);
  res.json(q ? await youtube.find(q) : []);
});

/** "Authorization: Bearer participantId.token". Removed phones stop passing this straight away. */
function memberOf(req: express.Request) {
  const room = rooms.get(String(req.params.roomId));
  const [, id = '', token = ''] = /^Bearer ([\w-]+)\.([\w-]+)$/.exec(req.headers.authorization ?? '') ?? [];
  const member = room?.authenticate(id, token);
  return room && member ? { room, member } : null;
}

app.get('/api/rooms/:roomId/audio/:trackId', async (req, res) => {
  const auth = memberOf(req);
  if (!auth) return void res.status(401).json({ error: 'You’re not in this room.' });
  const track = auth.room.tracks.get(req.params.trackId);
  const key = track?.provider === 'upload' ? `${auth.room.id}/${track.id}` : track?.id;
  const file = track && key ? await providers[track.provider]?.audio(key) : null;
  if (!file) return void res.status(404).json({ error: 'That song is no longer available.' });
  res.set({ 'Content-Type': file.contentType, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' }).end(file.body);
});

app.get('/api/rooms/:roomId/art/:trackId', async (req, res) => {
  const { roomId, trackId } = req.params;
  const art = rooms.get(roomId)?.tracks.has(trackId) ? await uploads.art(`${roomId}/${trackId}`) : null;
  if (!art) return void res.sendStatus(404);
  res.set({ 'Content-Type': art.contentType, 'Cache-Control': 'private, max-age=86400' }).end(art.body);
});

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1, fields: 4 } });
app.post(
  '/api/rooms/:roomId/tracks',
  rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many uploads. Wait a minute and try again.' } }),
  (req, res, next) => {
    const auth = memberOf(req);
    if (!auth) return void res.status(401).json({ error: 'You’re not in this room.' });
    if (!auth.member.isHost && !auth.room.collaborative) return void res.status(403).json({ error: 'Only the host can add songs right now.' });
    const room = auth.room;
    if (room.uploadedBytes + Number(req.headers['content-length'] ?? 0) > config.maxRoomUploadMb * 1024 * 1024) {
      return void res.status(413).json({ error: `This room has used its ${config.maxRoomUploadMb} MB of uploads.` });
    }
    res.locals.auth = auth;
    next();
  },
  upload.single('file'),
  async (req, res) => {
    const { room, member } = res.locals.auth as NonNullable<ReturnType<typeof memberOf>>;
    if (!req.file) throw new RoomError('Choose an audio file to add.');
    if (req.body.rights !== 'yes') throw new RoomError('Confirm that you’re allowed to share this recording.');
    const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    const track = await uploads.ingest(room.id, req.file.buffer, name);
    if (!rooms.has(room.id)) { await uploads.cleanUp(room.id, [track.id]); throw new RoomError('This room has closed.'); }
    room.uploadedBytes += req.file.size;
    room.addToQueue(track, member);
    res.status(201).json(track);
  },
);

app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found' }); });

const publicDir = path.resolve(import.meta.dirname, import.meta.filename.endsWith('.ts') ? '../dist/public' : 'public');
if (existsSync(publicDir)) {
  app.use(express.static(publicDir, { setHeaders: (res, f) => {
    res.set('Cache-Control', f.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
  } }));
  app.use((_req, res) => { res.set('Cache-Control', 'no-cache').sendFile(path.join(publicDir, 'index.html')); });
}

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err instanceof RoomError) return void res.status(400).json({ error: err.message });
  if (err?.code === 'LIMIT_FILE_SIZE') return void res.status(413).json({ error: `Songs can be up to ${config.maxUploadMb} MB.` });
  if (err instanceof multer.MulterError) return void res.status(400).json({ error: 'That upload didn’t come through. Try again.' });
  logError('Request failed')(err);
  res.status(500).json({ error: 'The server couldn’t do that. Try again.' });
});

// ------------------------------------------------------------------ sockets

/** Slows down anyone guessing PINs. */
const attempts = new Map<string, { n: number; reset: number }>();
setInterval(() => { const t = Date.now(); for (const [k, v] of attempts) if (v.reset < t) attempts.delete(k); }, 60_000).unref();
function throttle(key: string, limit: number) {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || a.reset < now) return void attempts.set(key, { n: 1, reset: now + 60_000 });
  if (++a.n > limit) throw new RoomError('Too many tries. Wait a minute, then try again.', 'throttled');
}

function clientIp(s: S) {
  const chain = String(s.handshake.headers['x-forwarded-for'] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return (config.trustProxy > 0 && chain[chain.length - config.trustProxy]) || s.handshake.address;
}

const num = (v: unknown, max = 1e5) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(-max, Math.min(max, v)) : null);

io.on('connection', (socket: S) => {
  let me: { room: Room; id: string } | null = null;

  const attach = (room: Room, session: Session): JoinResult => {
    if (me && me.id !== session.participantId) detach();
    const old = sockets.get(session.participantId);
    if (old && old !== socket) { old.emit('room:ended', { reason: 'replaced' }); old.leave(room.id); }
    sockets.set(session.participantId, socket);
    me = { room, id: session.participantId };
    socket.join(room.id);
    room.setOnline(session.participantId, true);
    return { session, room: room.state(), bootId };
  };
  const detach = () => {
    if (!me || sockets.get(me.id) !== socket) return;
    sockets.delete(me.id);
    socket.leave(me.room.id);
    if (rooms.has(me.room.id)) me.room.setOnline(me.id, false);
    me = null;
  };

  /** Runs a handler and turns whatever happens into an ack the app can show. */
  const handle = <T>(cb: unknown, fn: () => T | Promise<T>) => {
    const reply = typeof cb === 'function' ? (cb as (a: Ack<T>) => void) : () => {};
    Promise.resolve().then(fn).then(
      (data) => reply({ ok: true, data }),
      (e) => {
        if (e instanceof RoomError) return reply({ ok: false, error: e.message, code: e.code });
        logError('Socket handler failed')(e);
        reply({ ok: false, error: 'The server couldn’t do that. Try again.' });
      },
    );
  };
  const member = () => {
    const m = me && sockets.get(me.id) === socket && me.room.members.get(me.id);
    if (!me || !m || !rooms.has(me.room.id)) throw new RoomError('You’re not in a room.', 'no-room');
    return { room: me.room, m };
  };
  const host = () => {
    const x = member();
    if (!x.m.isHost) throw new RoomError('Only the host can do that.', 'host-only');
    return x;
  };
  const curator = () => {
    const x = member();
    if (!x.m.isHost && !x.room.collaborative) throw new RoomError('Only the host can change the queue right now.', 'host-only');
    return x;
  };

  socket.on('time:ping', (cb) => { if (typeof cb === 'function') cb(serverNow()); });

  socket.on('room:create', (p, cb) => handle(cb, () => {
    throttle(`create:${clientIp(socket)}`, 10);
    if (rooms.size >= config.maxRooms) throw new RoomError('The server is full right now. Try again in a few minutes.');
    const name = cleanName(p?.name);
    const room = new Room(newPin(), cleanName(p?.roomName, `${name}’s room`), hooks);
    register(room);
    return attach(room, room.addMember(name, cleanName(p?.platform, 'Browser'), true));
  }));

  socket.on('room:join', (p, cb) => handle(cb, () => {
    throttle(`join:${clientIp(socket)}`, 30);
    const room = byPin.get(String(p?.pin ?? '').replace(/\D/g, ''));
    if (!room) throw new RoomError('No room has that PIN. Check it with the host.', 'no-room');
    if (room.members.size >= config.maxDevices) throw new RoomError(`This room is full (${config.maxDevices} phones).`);
    return attach(room, room.addMember(cleanName(p?.name), cleanName(p?.platform, 'Browser'), false));
  }));

  socket.on('room:resume', (p, cb) => handle(cb, () => {
    const room = rooms.get(String(p?.roomId));
    if (!room) throw new RoomError('That room has closed.', 'no-room');
    if (!room.authenticate(String(p.participantId), String(p.token))) throw new RoomError('You’re no longer in that room.', 'no-room');
    return attach(room, { roomId: room.id, participantId: p.participantId, token: p.token });
  }));

  socket.on('room:leave', (cb) => handle(cb, async () => {
    const { room, m } = member();
    if (m.isHost) return void (await closeRoom(room));
    sockets.delete(m.id);
    socket.leave(room.id);
    room.removeMember(m.id);
    me = null;
  }));
  socket.on('room:close', (cb) => handle(cb, async () => { await closeRoom(host().room); }));
  socket.on('room:remove', (p, cb) => handle(cb, () => {
    const { room, m } = host();
    if (p?.participantId === m.id) throw new RoomError('Close the room instead of removing yourself.');
    const s = sockets.get(p.participantId);
    s?.emit('room:ended', { reason: 'removed' });
    s?.leave(room.id);
    sockets.delete(p.participantId);
    room.removeMember(p.participantId);
  }));
  socket.on('room:collaborative', (p, cb) => handle(cb, () => {
    const { room } = host();
    room.collaborative = !!p?.on;
    room.changed();
  }));

  socket.on('playback:command', (p, cb) => handle(cb, () => host().room.command(p)));

  socket.on('queue:add', (p, cb) => handle(cb, async () => {
    const { room, m } = curator();
    const track = room.tracks.get(p?.trackId) ?? (await library.catalogue()).find((t) => t.id === p?.trackId)
      ?? await youtube.lookup(String(p?.trackId));
    if (!track) throw new RoomError('That song is no longer available.');
    room.addToQueue(track, m, !!p.next);
  }));
  socket.on('queue:remove', (p, cb) => handle(cb, () => {
    const { room, m } = curator();
    const item = room.queue.find((q) => q.id === p?.itemId);
    if (!m.isHost && item?.addedById !== m.id) throw new RoomError('You can only remove songs you added.', 'host-only');
    room.removeFromQueue(p.itemId);
  }));
  socket.on('queue:reorder', (p, cb) => handle(cb, () => {
    if (!Array.isArray(p?.itemIds)) throw new RoomError('Bad queue order.');
    host().room.reorder(p.itemIds.map(String));
  }));

  socket.on('device:update', (p, cb) => handle(cb, () => {
    const { room, m } = member();
    if (p?.participantId !== m.id && !m.isHost) throw new RoomError('Only the host can adjust other phones.', 'host-only');
    room.updateDevice(p.participantId, { volume: p.volume, muted: p.muted, name: p.participantId === m.id ? p.name : undefined });
  }));
  socket.on('device:ready', (p) => { if (me && Array.isArray(p?.trackIds)) me.room.setReady(me.id, p.trackIds.map(String)); });
  socket.on('device:telemetry', (p) => {
    if (!me || !p || typeof p !== 'object') return;
    const t: Telemetry = {
      driftMs: num(p.driftMs), rttMs: num(p.rttMs), clockErrorMs: num(p.clockErrorMs), outputLatencyMs: num(p.outputLatencyMs),
      corrections: num(p.corrections, 1e9) ?? 0, audio: ['locked', 'running', 'interrupted'].includes(p.audio) ? p.audio : 'locked',
    };
    me.room.setTelemetry(me.id, t);
  });
  socket.on('track:duration', (p) => { if (me && youTubeId(p?.trackId)) me.room.setDuration(p.trackId, Number(p.durationSec)); });
  socket.on('track:analysis', (p, cb) => handle(cb, () => member().room.submitAnalysis(String(p?.trackId), p?.analysis)));

  socket.on('disconnect', detach);
});

/** A function rather than top-level await, because some hosts load the app with require(). */
async function start() {
  await store.init();
  await library.load();
  for (const saved of await store.loadRooms()) {
    try { register(new Room(saved.pin, saved.name, hooks, saved)); } catch (e) { logError('Could not restore a room')(e); }
  }
  server.listen(config.port, () => {
    console.log(`Music Room is running on http://localhost:${config.port} (storage: ${store.label}, ${rooms.size} rooms restored)`);
  });
}
start().catch((e) => { logError('Music Room could not start')(e); process.exit(1); });

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    // Save the live rooms so everyone's phone reconnects to the same song after a deploy.
    for (const r of rooms.values()) dirty.add(r);
    await flush().catch(logError('Final save failed'));
    process.exit(0);
  });
}
