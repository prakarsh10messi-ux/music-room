/**
 * Six simulated phones, each behind its own slow, jittery, uneven connection, driven through the
 * real interface. Alignment is measured from the audio itself: every phone's output is recorded
 * and the moment each tick leaves it is compared. The app's own drift readout is not trusted.
 *
 * What this can't cover: real speakers, Bluetooth, and iOS Safari. See README, "Test on real phones".
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, copyFile, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';

const PORT = 9100, shots = process.env.SHOTS;
const data = await mkdtemp(path.join(os.tmpdir(), 'music-room-'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let server!: ChildProcess;
async function startServer() {
  server = spawn('node', ['dist/server.js'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: data }, stdio: ['ignore', 'inherit', 'inherit'] });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) return; } catch {} await sleep(100); }
  throw new Error('server did not start');
}

/** One-way delays in ms, plus random jitter, in order like TCP. */
class BadNetwork {
  private live = new Set<net.Socket>();
  private srv: net.Server;
  down = false;
  constructor(public port: number, private up: number, private dn: number, private jitter: number) {
    this.srv = net.createServer((a) => {
      if (this.down) return void a.destroy();
      const b = net.connect(PORT, '127.0.0.1');
      this.pipe(a, b, this.up); this.pipe(b, a, this.dn);
      for (const [x, y] of [[a, b], [b, a]]) { this.live.add(x); x.setNoDelay(true); x.on('error', () => {}); x.on('close', () => { this.live.delete(x); if (this.down) y.destroy(); else setTimeout(() => y.destroy(), 1500); }); }
    }).listen(port);
  }
  private pipe(from: net.Socket, to: net.Socket, ms: number) {
    const q: { d: Buffer; due: number }[] = [];
    const pump = () => {
      while (q.length && q[0].due <= performance.now()) { const { d } = q.shift()!; if (!to.destroyed) to.write(d); }
      if (q.length) setTimeout(pump, Math.max(1, q[0].due - performance.now()));
    };
    from.on('data', (d: Buffer) => {
      q.push({ d, due: Math.max(q.at(-1)?.due ?? 0, performance.now() + ms + Math.random() ** 2 * this.jitter) });
      if (q.length === 1) setTimeout(pump, Math.max(1, q[0].due - performance.now()));
    });
  }
  cut() { this.down = true; this.live.forEach((s) => s.destroy()); }
  restore() { this.down = false; }
  close() { this.live.forEach((s) => s.destroy()); this.srv.close(); }
}

const nets = [
  { name: 'Host, home wifi', up: 2, dn: 2, jitter: 3 }, { name: 'Good wifi', up: 12, dn: 12, jitter: 8 },
  { name: 'Busy wifi', up: 25, dn: 25, jitter: 60 }, { name: '4G', up: 45, dn: 35, jitter: 40 },
  { name: 'Lopsided link', up: 50, dn: 15, jitter: 20 }, { name: 'Weak signal', up: 90, dn: 90, jitter: 120 },
];
const links = nets.map((n, i) => new BadNetwork(PORT + 1 + i, n.up, n.dn, n.jitter));

const RECORDER = `registerProcessor('ticks', class extends AudioWorkletProcessor {
  constructor() { super(); this.quiet = 1e9; }
  process([input]) {
    const c = input[0]; if (!c) return true;
    for (let i = 0; i < c.length; i++) {
      if (Math.abs(c[i]) > 0.03) { if (this.quiet > sampleRate * 0.2) this.port.postMessage((currentFrame + i) / sampleRate); this.quiet = 0; } else this.quiet++;
    }
    return true;
  }
})`;

const pages: Page[] = [];
const failures: string[] = [];
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) failures.push(what); };

async function record(page: Page) {
  await page.evaluate(async (code) => {
    const e = (window as any).__musicroom.engine;
    await e.ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    const n = new AudioWorkletNode(e.ctx, 'ticks');
    e.master.connect(n);
    (window as any).ticks = [];
    // Turn the audio-context time of each tick into wall-clock time at the output.
    n.port.onmessage = ({ data }) => (window as any).ticks.push(performance.timeOrigin + (data - e.heardMap) * 1000);
  }, RECORDER);
}

/** Matches ticks between phones and returns the gap between the first and last phone for each. */
async function measureTicks(group: Page[], ms: number) {
  await Promise.all(group.map((p) => p.evaluate(() => { (window as any).ticks.length = 0; })));
  await sleep(ms);
  const all = await Promise.all(group.map((p) => p.evaluate(() => (window as any).ticks as number[])));
  const gaps = all[0].slice(1, -1).map((t) => {
    const near = all.map((a) => a.reduce((b, x) => (Math.abs(x - t) < Math.abs(b - t) ? x : b), Infinity));
    return Math.max(...near) - Math.min(...near);
  }).sort((a, b) => a - b);
  return { n: gaps.length, median: gaps[gaps.length >> 1], worst: gaps.at(-1)! };
}
async function measurePositions(group: Page[], ms: number) {
  const gaps: number[] = [];
  for (let end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    const at = Date.now();
    const pos = await Promise.all(group.map((p) => p.evaluate((t) => (window as any).__musicroom.engine.probe(t) as number | null, at)));
    if (pos.every((x) => x !== null)) gaps.push((Math.max(...pos as number[]) - Math.min(...pos as number[])) * 1000);
  }
  gaps.sort((a, b) => a - b);
  return { n: gaps.length, median: gaps[gaps.length >> 1] ?? Infinity, worst: gaps.at(-1) ?? Infinity };
}
const show = (r: { n: number; median: number; worst: number }) => `median ${r.median.toFixed(1)} ms, worst ${r.worst.toFixed(1)} ms (${r.n} readings)`;
const state = (p: Page) => p.evaluate(() => (window as any).__musicroom.state);
const until = async (fn: () => Promise<boolean>, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await fn()) return true; return false; };
const snap = async (p: Page, name: string) => { if (shots) await p.screenshot({ path: `${shots}/${name}.png` }); };

await startServer();
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, channel: process.env.CHROME ? undefined : 'chrome', args: ['--no-sandbox', '--no-proxy-server'] });
const open = async (i: number, url: string) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, bypassCSP: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => check(false, `no page errors (phone ${i}: ${e.message})`));
  await page.goto(`http://127.0.0.1:${PORT + 1 + i}${url}`);
  return page;
};

try {
  // ---- create and join through the interface
  const host = await open(0, '/');
  await sleep(4200); await snap(host, '1-landing');
  await host.getByRole('button', { name: 'Create room' }).click();
  await host.getByLabel('Your name').fill('Alex');
  await host.getByLabel('Room name').fill('Rooftop party');
  await host.getByRole('button', { name: 'Create room' }).click();
  await host.getByText('Open the room').waitFor();
  const pin = (await state(host)).room.pin as string;
  check(/^\d{6}$/.test(pin), `room has a 6-digit PIN`);
  await snap(host, '2-create');
  pages.push(host);

  const names = ['', 'Sam', 'Priya', 'Leo', 'Maya', 'Noor'];
  const join = async (i: number) => {
    const p = await open(i, `/join/${pin}`);
    if (i === 1) await snap(p, '3-join');
    await p.getByLabel('Your name').fill(names[i]);
    await p.getByRole('button', { name: 'Join and turn on sound' }).click();
    await p.waitForURL('**/room').catch(async (e) => { console.log(await p.innerText('body')); throw e; });
    return p;
  };
  pages.push(...await Promise.all([1, 2, 3, 4].map(join)));
  await host.getByRole('button', { name: 'Open the room' }).click();
  check(await until(async () => (await state(host)).room.participants.filter((p: any) => p.online && p.telemetry.audio === 'running').length === 5), 'five phones connected with sound on');

  // ---- library track, measured from the recorded audio
  const addSongs = () => host.getByRole('button', { name: 'Add songs' }).first().click();
  await addSongs();
  await host.getByRole('tab', { name: 'Library' }).click();
  await host.getByRole('button', { name: 'Add Sync check' }).click();
  await sleep(500); await snap(host, '4-library');
  await host.getByRole('button', { name: 'Close', exact: true }).click();
  await Promise.all(pages.map(record));
  await host.getByRole('button', { name: 'Play everywhere' }).click();
  check(await until(async () => (await state(host)).room.playback.status === 'playing'), 'playback starts');
  await sleep(2500);
  let r = await measureTicks(pages, 12000);
  check(r.n >= 15 && r.worst < 60, `5 phones, recorded ticks: ${show(r)}`);

  // ---- someone walks in mid-song on the worst connection
  pages.push(await join(5));
  await record(pages[5]);
  await sleep(6000);
  r = await measureTicks(pages, 12000);
  check(r.n >= 15 && r.worst < 60, `6 phones after a late join: ${show(r)}`);

  // ---- upload
  const song = path.join(data, 'My Song.mp3');
  await copyFile('library/night-bus.mp3', song);
  await host.getByRole('button', { name: 'Queue', exact: true }).click();
  await addSongs();
  await host.getByRole('tab', { name: 'This phone' }).click();
  await host.locator('input[type=file]').setInputFiles(song);
  await host.getByRole('checkbox').check();
  await snap(host, '5-upload');
  await host.getByRole('button', { name: 'Add to queue' }).click();
  check(await until(async () => (await state(host)).room.queue.length === 2, 20000), 'upload lands in the shared queue');
  await addSongs(); await host.getByRole('tab', { name: 'Library' }).click();
  for (const t of ['Rooftop, 2 AM', 'All of Us at Once']) await host.getByRole('button', { name: `Add ${t}` }).click();
  await host.getByRole('button', { name: 'Close', exact: true }).click();
  await sleep(600);
  await host.getByRole('button', { name: 'Play Night Bus' }).click();
  check(await until(async () => { const s = await state(host); return s.room.playback.status === 'playing' && s.room.playback.trackId.startsWith('up-'); }, 25000), 'uploaded song plays');
  await sleep(4000);
  r = await measurePositions(pages, 8000);
  check(r.worst < 60, `uploaded MP3 on 6 phones: ${show(r)}`);
  await snap(host, '6-queue');
  await host.getByRole('button', { name: 'Phones', exact: true }).click(); await sleep(900); await snap(host, '7-phones');
  await host.getByRole('button', { name: 'Settings', exact: true }).click(); await sleep(300); await snap(host, '8-settings');
  await host.getByRole('button', { name: 'Player', exact: true }).click();
  await snap(pages[1], '9-guest');

  // ---- a Bluetooth speaker that plays 200 ms late, which the browser doesn't know about
  await pages[1].getByRole('button', { name: 'Using a Bluetooth speaker?' }).click();
  await pages[1].getByRole('radio', { name: 'Bluetooth' }).click();
  for (let i = 0; i < 5; i++) await pages[1].getByRole('button', { name: 'Play 10 ms earlier' }).click();
  await sleep(2500); await snap(pages[1], '14-bluetooth');
  // probe() reports what is heard after the correction, so compare what leaves the browser instead.
  const lead = (await Promise.all(pages.slice(0, 2).map((p) => p.evaluate((t) => { const e = (window as any).__musicroom.engine; return e.probe(t) + e.trimSec; }, Date.now())))) as number[];
  check(Math.abs((lead[1] - lead[0]) * 1000 - 200) < 60, `Bluetooth phone plays ${((lead[1] - lead[0]) * 1000).toFixed(0)} ms early to cancel a 200 ms speaker delay`);
  await pages[1].getByRole('radio', { name: 'Phone speaker' }).click();
  await pages[1].getByRole('button', { name: 'Close', exact: true }).click(); await sleep(1500);

  // ---- host controls
  await host.getByRole('button', { name: 'Pause everywhere' }).click(); await sleep(1800);
  check((await Promise.all(pages.map((p) => p.evaluate(() => (window as any).__musicroom.engine.voice === null)))).every(Boolean), 'pause silences every phone');
  await host.getByRole('button', { name: 'Play everywhere' }).click(); await sleep(2500);
  r = await measurePositions(pages, 4000); check(r.worst < 60, `after pause and resume: ${show(r)}`);
  const bar = (await host.getByRole('slider', { name: 'Song position' }).boundingBox())!;
  await host.mouse.click(bar.x + bar.width * 0.6, bar.y + bar.height / 2); await sleep(2500);
  const where = await host.evaluate(() => (window as any).__musicroom.position());
  check(where > 60 && where < 80, `seek lands where the host tapped (${where.toFixed(1)} s)`);
  r = await measurePositions(pages, 4000); check(r.worst < 60, `after seeking: ${show(r)}`);
  await snap(host, '10-player');
  await host.getByRole('button', { name: 'Next song' }).click();
  await until(async () => (await state(host)).room.playback.status === 'playing', 25000); await sleep(3500);
  r = await measurePositions(pages, 4000); check(r.worst < 60, `after skipping to the next song: ${show(r)}`);

  // ---- permissions
  const denied = await pages[1].evaluate(() => (window as any).__musicroom.call('playback:command', { type: 'pause' }).then(() => 'allowed', (e: Error) => e.message));
  check(denied === 'Only the host can do that.', 'guests cannot pause the room');
  const guestAdd = () => pages[1].evaluate(() => (window as any).__musicroom.call('queue:add', { trackId: 'lib-rooftop' }).then(() => 'allowed', (e: Error) => e.message));
  check((await guestAdd()) !== 'allowed', 'guests cannot add songs by default');
  await host.evaluate(() => (window as any).__musicroom.call('room:collaborative', { on: true }));
  check((await guestAdd()) === 'allowed', 'guests can add songs once the host allows it');
  await host.evaluate((id) => (window as any).__musicroom.call('device:update', { participantId: id, volume: 0.3 }), (await state(pages[2])).session.participantId);
  check(await until(async () => pages[2].evaluate(() => (window as any).__musicroom.engine.volume === 0.3)), 'host can turn down one phone');
  const s1 = (await state(pages[1])).session, tid = (await state(host)).room.playback.trackId;
  const audio = `http://127.0.0.1:${PORT}/api/rooms/${s1.roomId}/audio/${tid}`, auth = { Authorization: `Bearer ${s1.participantId}.${s1.token}` };
  check((await fetch(audio)).status === 401 && (await fetch(audio, { headers: auth })).status === 200, 'audio is only served to phones in the room');

  // ---- network trouble
  links[3].cut(); await sleep(5000);
  r = await measurePositions(pages, 3000); check(r.worst < 60, `phone keeps time with its network cut: ${show(r)}`);
  await snap(pages[3], '11-offline');
  check(await until(async () => (await state(host)).room.participants.find((p: any) => p.name === 'Leo').online === false), 'host sees the phone drop');
  links[3].restore();
  check(await until(async () => (await state(pages[3])).connection === 'online'), 'phone rejoins by itself');
  await sleep(2500); r = await measurePositions(pages, 4000); check(r.worst < 60, `after reconnecting: ${show(r)}`);

  // ---- server restart mid-song
  const before = (await state(host)).room.playback.trackId;
  server.kill('SIGTERM'); await new Promise((d) => server.once('exit', d)); await startServer();
  check(await until(async () => (await Promise.all(pages.map(state))).every((s) => s.connection === 'online'), 20000), 'everyone comes back after a server restart');
  await sleep(3000);
  check((await state(host)).room.playback.trackId === before, 'same song after the restart');
  r = await measurePositions(pages, 4000); check(r.worst < 60, `after a server restart: ${show(r)}`);

  // ---- reload, remove, close
  await pages[2].reload(); await pages[2].getByText('Tap to turn on sound').click().catch(() => {});
  check(await until(async () => pages[2].evaluate(() => (window as any).__musicroom.engine.voice !== null)), 'a reloaded phone rejoins the song');
  await host.evaluate((id) => (window as any).__musicroom.call('room:remove', { participantId: id }), s1.participantId);
  check(await until(async () => new URL(pages[1].url()).pathname === '/'), 'a removed phone leaves the room');
  check((await fetch(audio, { headers: auth })).status === 401, 'a removed phone loses access to the audio');
  await host.getByRole('button', { name: 'Close the room' }).click();
  await host.getByRole('button', { name: 'Close room' }).click();
  check(await until(async () => new URL(pages[4].url()).pathname === '/'), 'closing the room sends everyone home');
} finally {
  await browser.close();
  links.forEach((l) => l.close());
  server.kill();
  await rm(data, { recursive: true, force: true });
}
console.log(failures.length ? `\n${failures.length} failed` : '\nAll checks passed');
process.exit(failures.length ? 1 : 0);
