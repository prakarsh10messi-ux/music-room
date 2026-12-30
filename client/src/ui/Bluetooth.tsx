import { Minus, Plus } from 'lucide-react';
import { useState } from 'react';
import { app, useApp } from '../lib/app.ts';
import { BT_RANGE } from '../lib/device.ts';
import { Button, cx, IconButton } from './kit.tsx';

const TICKS = 'lib-sync-check';

/** Choose where this phone's sound comes out, then line it up with the other phones by ear. */
export function SpeakerSetup() {
  const { prefs, room } = useApp();
  const [busy, setBusy] = useState(false);
  const bt = prefs.speaker === 'bluetooth';
  const [min, max] = bt ? BT_RANGE : [-100, 100];
  const value = bt ? prefs.bluetoothMs ?? 0 : prefs.trimMs;
  const set = (ms: number) => {
    const v = Math.max(min, Math.min(max, ms));
    app.setPrefs(bt ? { bluetoothMs: v } : { trimMs: v });
  };
  const host = app.me?.isHost;
  const ticking = room?.playback.trackId === TICKS && room.playback.status !== 'paused';

  const playTicks = async () => {
    setBusy(true);
    let item = room!.queue.find((q) => q.trackId === TICKS);
    if (!item && await app.do('queue:add', { trackId: TICKS })) {
      for (let i = 0; i < 20 && !item; i++) {
        await new Promise((r) => setTimeout(r, 100));
        item = app.state.room?.queue.find((q) => q.trackId === TICKS);
      }
    }
    if (item) await app.command({ type: 'jump', itemId: item.id });
    setBusy(false);
  };

  return (
    <div className="space-y-5">
      <div role="radiogroup" aria-label="Where this phone plays" className="flex rounded-xl bg-ink p-1 ring-1 ring-line">
        {([['phone', 'Phone speaker'], ['bluetooth', 'Bluetooth']] as const).map(([id, label]) => (
          <button key={id} type="button" role="radio" aria-checked={prefs.speaker === id} onClick={() => app.useSpeaker(id)}
            className={cx('min-h-11 flex-1 rounded-lg font-medium transition-colors', prefs.speaker === id ? 'bg-violet text-white' : 'text-soft')}>{label}</button>
        ))}
      </div>
      {bt && (
        <ol className="list-decimal space-y-2 pl-5 text-soft marker:text-text">
          <li>Connect the speaker in your phone’s Bluetooth settings.</li>
          <li>{host ? 'Play the ticks below.' : 'Ask the host to play Sync check from the library.'}</li>
          <li>Hold another phone near the speaker. Tap + if the speaker ticks late, − if it ticks early, until you hear one tick.</li>
        </ol>
      )}
      {!bt && <p className="text-soft">Usually fine as it is. If this phone sounds late, tap +. If it sounds early, tap −.</p>}
      {host && <Button className="w-full" busy={busy} onClick={() => (ticking ? app.command({ type: 'pause' }) : playTicks())}>{ticking ? 'Stop the ticks' : 'Play ticks on every phone'}</Button>}
      <div className="flex items-center justify-between">
        <IconButton label="Play 10 ms later" className="size-14 bg-raised text-text" onClick={() => set(value - 10)}><Minus size={24} /></IconButton>
        <p className="text-center"><span className="wide nums text-3xl">{value > 0 ? '+' : ''}{value} ms</span><span className="block text-sm text-soft">{value > 0 ? 'Playing early to make up for delay' : value < 0 ? 'Playing late' : 'No correction'}</span></p>
        <IconButton label="Play 10 ms earlier" className="size-14 bg-raised text-text" onClick={() => set(value + 10)}><Plus size={24} /></IconButton>
      </div>
      <input type="range" min={min} max={max} step={5} value={value} aria-label="Timing correction in milliseconds" style={{ '--v': `${((value - min) / (max - min)) * 100}%` } as any} onChange={(e) => set(Number(e.target.value))} />
      {bt && <p className="text-sm text-soft">This is remembered for next time. A different speaker needs its own adjustment.</p>}
    </div>
  );
}
