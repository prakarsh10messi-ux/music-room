/**
 * Checks the YouTube sync logic against a stand-in player that reacts late and unevenly, like the
 * real one. YouTube itself isn't contacted, so this proves the logic, not real-world accuracy.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';

const dir = await mkdtemp(path.join(os.tmpdir(), 'music-room-yt-')), stub = path.join(dir, 'stub.mjs'), PORT = 9400;
await writeFile(stub, `const real = fetch; globalThis.fetch = (u, o) => String(u).includes('youtube.com/oembed')
  ? Promise.resolve(String(u).includes('blockedvid0') ? new Response('', { status: 401 }) : Response.json({ title: 'Test video', author_name: 'Test channel' })) : real(u, o);`);
const server = spawn('node', ['--import', stub, 'dist/server.js'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir }, stdio: 'inherit' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
await sleep(1500);

const fakeApi = (react: number) => `
window.YT = { Player: class {
  constructor(el, o) { this.o = o; this.st = -1; this.t = 0; this.since = 0; const d = document.createElement('div'); d.textContent = 'YouTube player'; d.style.cssText = 'height:100%;display:grid;place-items:center;background:#222'; el.replaceWith(d); this.d = d; setTimeout(() => o.events.onReady({ target: this }), 200); }
  set(s) { this.st = s; this.o.events.onStateChange({ data: s }); }
  now() { return this.st === 1 ? this.t + (performance.now() - this.since) / 1000 : this.t; }
  late(fn) { clearTimeout(this.k); this.k = setTimeout(fn, ${react} + Math.random() * 60); }
  cueVideoById(o) { this.t = o.startSeconds || 0; setTimeout(() => this.set(5), 300); }
  playVideo() { this.st = 3; this.late(() => { this.since = performance.now(); this.set(1); }); }
  pauseVideo() { clearTimeout(this.k); this.t = this.now(); this.set(2); }
  seekTo(s) { const p = this.st === 1 || this.st === 3; this.t = s; if (p) this.playVideo(); }
  getCurrentTime() { return this.now(); } getDuration() { return 200; } getPlayerState() { return this.st; }
  setVolume(v) { this.v = v; } mute() { this.m = 1; } unMute() { this.m = 0; } stopVideo() {} destroy() { this.d.remove(); }
} };
window.onYouTubeIframeAPIReady();`;

const browser = await chromium.launch({ channel: 'chrome', args: ['--no-sandbox', '--no-proxy-server'] });
let failed = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) failed++; };
const pages: Page[] = [];
for (const [i, react] of [120, 480, 900].entries()) {
  const p = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })).newPage();
  p.on('pageerror', (e) => check(false, e.message));
  await p.route('https://www.youtube.com/iframe_api', (r) => r.fulfill({ contentType: 'text/javascript', body: fakeApi(react) }));
  await p.route('https://i.ytimg.com/**', (r) => r.abort());
  await p.goto(`http://127.0.0.1:${PORT}/${i ? 'join/' + (await pages[0].evaluate(() => (window as any).__musicroom.state.room.pin)) : 'create'}`);
  await p.getByRole('button', { name: i ? 'Join and turn on sound' : 'Create room' }).click();
  if (!i) await p.getByRole('button', { name: 'Open the room' }).click();
  await p.waitForURL('**/room');
  pages.push(p);
}
const [host] = pages;
await host.getByRole('button', { name: 'Add songs' }).first().click();
await host.getByRole('tab', { name: 'YouTube' }).click();
const box = host.getByLabel('YouTube link or search');
await box.fill('https://youtu.be/blockedvid0'); await host.getByRole('button', { name: 'Find' }).click();
check(await host.getByText('doesn’t allow that video').isVisible({ timeout: 100 }).catch(() => false) || (await host.getByText('doesn’t allow that video').waitFor({ timeout: 4000 }).then(() => true, () => false)), 'a blocked video is explained');
await box.fill('https://www.youtube.com/watch?v=abcdefghijk'); await host.getByRole('button', { name: 'Find' }).click();
await host.getByRole('button', { name: 'Add Test video' }).click(); await sleep(500);
if (process.env.SHOTS) await host.screenshot({ path: `${process.env.SHOTS}/12-youtube-add.png` });
const deck = (await host.getByText('YouTube player').boundingBox())!, sheet = (await host.getByRole('dialog').boundingBox())!;
check(sheet.y >= deck.y + deck.height - 1 && deck.height >= 200, 'menus never cover the player, and it stays at least 200 px tall');
await host.getByRole('button', { name: 'Close', exact: true }).click(); await sleep(400);
await host.getByRole('button', { name: 'Play everywhere' }).click();
await sleep(20000);
const at = async () => { const r = await Promise.all(pages.map((p) => p.evaluate(() => { const a = (window as any).__musicroom; return [a.deck.player.getCurrentTime() - (performance.timeOrigin + performance.now()) / 1000, a.deck.corrections]; }))); return { gap: (Math.max(...r.map((x) => x[0])) - Math.min(...r.map((x) => x[0]))) * 1000, moves: r.map((x) => x[1]) }; };
const g = await at();
check(g.gap < 300, `three players that react 120, 480 and 900 ms late end up ${g.gap.toFixed(0)} ms apart (corrections: ${g.moves.join(', ')})`);
if (process.env.SHOTS) await host.screenshot({ path: `${process.env.SHOTS}/13-youtube.png` });
check((await host.evaluate(() => (window as any).__musicroom.state.room.tracks['yt-abcdefghijk'].durationSec)) === 200, 'video length reaches the room');
await host.getByRole('button', { name: 'Queue', exact: true }).click();
check(await host.getByText('YouTube player').isVisible(), 'the player stays visible on other tabs');
await host.getByRole('button', { name: 'Player', exact: true }).click();
await host.getByRole('button', { name: 'Pause everywhere' }).click(); await sleep(1500);
check((await Promise.all(pages.map((p) => p.evaluate(() => (window as any).__musicroom.deck.player.getPlayerState())))).every((s) => s === 2), 'pause stops every player');
await host.getByRole('button', { name: 'Queue', exact: true }).click();
await host.evaluate(() => (window as any).__musicroom.call('queue:add', { trackId: 'lib-rooftop' })); await sleep(300);
await host.getByRole('button', { name: 'Play Rooftop, 2 AM' }).click(); await sleep(5000);
check(await host.evaluate(() => { const a = (window as any).__musicroom; return !a.deck.player && a.engine.voice !== null; }), 'switching to a normal song hands over cleanly');
await browser.close(); server.kill();
process.exit(failed ? 1 : 0);
