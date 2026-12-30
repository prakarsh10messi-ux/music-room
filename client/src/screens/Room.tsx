import {
  Bluetooth, GripVertical, ListMusic, LogOut, Pause, Play, Plus, Repeat, Repeat1, Settings as Cog, Shuffle, SkipBack, SkipForward,
  Smartphone, UserPlus, Volume2, VolumeX, X, Disc3,
} from 'lucide-react';
import { Reorder, useDragControls } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { youTubeId, type Participant, type QueueItem, type RoomState } from '../../../shared/types.ts';
import { app, useApp } from '../lib/app.ts';
import { go } from '../lib/router.ts';
import { AddMusic } from '../ui/AddMusic.tsx';
import { Art } from '../ui/Art.tsx';
import { SpeakerSetup } from '../ui/Bluetooth.tsx';
import { Button, cx, IconButton, Sheet, time, Toggle } from '../ui/kit.tsx';
import { Scrubber } from '../ui/Scrubber.tsx';
import { ShareRoom } from '../ui/Share.tsx';
import { driftLabel, statusOf, SyncField, toneText, worstGap } from '../ui/SyncField.tsx';
import { SettingsPanel } from './Settings.tsx';

type Tab = 'player' | 'queue' | 'phones' | 'settings';
const TABS: [Tab, string, typeof Disc3][] = [['player', 'Player', Disc3], ['queue', 'Queue', ListMusic], ['phones', 'Phones', Smartphone], ['settings', 'Settings', Cog]];

/** Slider that feels instant locally and tells the server at most 8 times a second. */
function Volume({ p, disabled }: { p: Participant; disabled?: boolean }) {
  const [v, setV] = useState(p.volume);
  const held = useRef(false), timer = useRef(0), latest = useRef(v);
  useEffect(() => { if (!held.current) setV(p.volume); }, [p.volume]);
  const isMe = app.me?.id === p.id;
  const change = (x: number) => {
    setV(x); latest.current = x; held.current = true;
    if (isMe) { app.engine.setVolume(x, false); app.deck.setVolume(x, false); }
    timer.current ||= window.setTimeout(() => {
      timer.current = 0; held.current = false;
      app.do('device:update', { participantId: p.id, volume: latest.current, muted: false });
    }, 120);
  };
  return (
    <div className="flex items-center gap-1">
      <IconButton label={p.muted ? `Unmute ${p.name}` : `Mute ${p.name}`} className="-ml-2" disabled={disabled} aria-pressed={p.muted} onClick={() => app.do('device:update', { participantId: p.id, muted: !p.muted })}>
        {p.muted || v === 0 ? <VolumeX size={21} className="text-stop" /> : <Volume2 size={21} />}
      </IconButton>
      <input type="range" min={0} max={1} step={0.01} value={v} disabled={disabled} aria-label={`Volume for ${p.name}`}
        style={{ '--v': `${v * 100}%`, '--fill': p.muted ? 'var(--color-soft)' : undefined } as any} onChange={(e) => change(Number(e.target.value))} />
    </div>
  );
}

function VideoDeck({ needsTap }: { needsTap: boolean }) {
  const box = useRef<HTMLDivElement>(null), slot = useRef<HTMLDivElement>(null);
  useEffect(() => { app.deck.mount(slot.current!); return () => app.deck.unmount(); }, []);
  // Sheets read this so they never open on top of the player.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const measure = () => root.style.setProperty('--deck-bottom', `${Math.max(0, box.current!.getBoundingClientRect().bottom)}px`);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box.current!);
    window.addEventListener('scroll', measure, { passive: true });
    return () => { ro.disconnect(); window.removeEventListener('scroll', measure); root.style.removeProperty('--deck-bottom'); };
  }, []);
  return (
    <div className="sticky top-0 z-20 -mx-6 bg-ink lg:mx-0">
      <div ref={box}><div ref={slot} className="aspect-video min-h-[200px] w-full overflow-hidden bg-black lg:rounded-2xl [&>iframe]:size-full" /></div>
      {needsTap && <p className="px-6 py-3 font-medium text-warn lg:px-0" role="alert">Tap the video to start it on this phone.</p>}
    </div>
  );
}

function Player({ room, host, add, showSync, speaker }: { room: RoomState; host: boolean; add: () => void; showSync: () => void; speaker: () => void }) {
  const { loadedCurrent, loadError, audio, prefs } = useApp();
  const { playback: pb } = room;
  const track = pb.trackId ? room.tracks[pb.trackId] : null;
  const playing = pb.status === 'playing' || pb.status === 'preparing';
  const me = app.me!;
  const gap = worstGap(room.participants);
  const online = room.participants.filter((p) => p.online);
  const canAdd = host || room.collaborative;

  if (!track) {
    return (
      <div className="flex flex-1 flex-col items-start justify-center py-16">
        <h2 className="wide text-3xl">{canAdd ? 'Add the first song' : 'Waiting for the first song'}</h2>
        <p className="mt-3 mb-7 text-lg text-soft">{canAdd ? 'Upload one from this phone, pick from the library, or paste a YouTube link.' : 'It starts here as soon as the host picks one.'}</p>
        {canAdd && <Button kind="main" onClick={add}><Plus size={21} />Add songs</Button>}
      </div>
    );
  }

  const waiting = online.filter((p) => p.telemetry.audio === 'running').length;
  const line = loadError ?? (pb.status === 'preparing' ? `Loading on ${waiting} ${waiting === 1 ? 'phone' : 'phones'}`
    : !loadedCurrent && audio === 'running' ? 'Loading the song on this phone' : null);
  const video = youTubeId(track.id);

  return (
    <div className="flex flex-1 flex-col">
      {!video && <Art track={track} className="mx-auto mt-2 w-full max-w-[min(100%,25dvh)] rounded-3xl lg:max-w-sm" />}
      <div className="mt-6">
        <h2 className="wide line-clamp-2 text-2xl">{track.title}</h2>
        <p className="mt-1 truncate text-soft">{track.artist}</p>
      </div>
      <div className="mt-3"><Scrubber track={track} canSeek={host} /></div>
      {host ? (
        <div className="mt-2 flex items-center justify-between">
          <IconButton label={room.shuffle ? 'Turn shuffle off' : 'Shuffle what’s next'} aria-pressed={room.shuffle} className={cx('size-12', room.shuffle && 'text-neon')} onClick={() => app.command({ type: 'shuffle', on: !room.shuffle })}><Shuffle size={21} /></IconButton>
          <IconButton label="Previous song" className="size-14 text-text" onClick={() => app.command({ type: 'previous' })}><SkipBack size={28} fill="currentColor" /></IconButton>
          <button type="button" aria-label={playing ? 'Pause everywhere' : 'Play everywhere'} onClick={() => app.command({ type: playing ? 'pause' : 'play' })}
            className="beam grid size-20 place-items-center rounded-full text-white transition-transform active:scale-95">
            {playing ? <Pause size={34} fill="currentColor" strokeWidth={0} /> : <Play size={34} fill="currentColor" strokeWidth={0} className="ml-1" />}
          </button>
          <IconButton label="Next song" className="size-14 text-text" onClick={() => app.command({ type: 'next' })}><SkipForward size={28} fill="currentColor" /></IconButton>
          <IconButton label={`Repeat: ${room.repeat}`} aria-pressed={room.repeat !== 'off'} className={cx('size-12', room.repeat !== 'off' && 'text-neon')}
            onClick={() => app.command({ type: 'repeat', mode: ({ off: 'all', all: 'one', one: 'off' } as const)[room.repeat] })}>
            {room.repeat === 'one' ? <Repeat1 size={21} /> : <Repeat size={21} />}
          </IconButton>
        </div>
      ) : <p className="mt-2 text-soft">{playing ? 'The host is controlling playback.' : 'Paused by the host.'}</p>}
      <p className={cx('min-h-6 pt-2 text-center text-sm', loadError ? 'text-warn' : 'text-soft')} role="status">{line}</p>
      <Volume p={me} />
      <button type="button" onClick={speaker} className="flex min-h-11 items-center gap-2 self-start text-sm font-medium text-violet-lift">
        <Bluetooth size={17} />{prefs.speaker === 'bluetooth' ? 'Playing through Bluetooth. Adjust timing' : 'Using a Bluetooth speaker?'}
      </button>
      <button type="button" onClick={showSync} className="mt-2 rounded-2xl bg-panel px-4 pt-3 pb-3 text-left transition-colors hover:bg-raised">
        <span className="flex items-baseline justify-between gap-3">
          <span className="font-medium">{online.length === 1 ? 'Only this phone' : `${online.length} phones`}</span>
          <span className="nums text-sm text-soft">{!playing ? 'Ready to play' : online.length === 1 ? `${driftLabel(me.telemetry.driftMs)} from the clock` : gap === null ? 'Measuring' : `at most ${Math.ceil(gap)} ms apart`}</span>
        </span>
        <SyncField people={room.participants} meId={me.id} playing={pb.status === 'playing'} />
      </button>
    </div>
  );
}

function QueueRow({ item, room, host, current, onDrop }: { item: QueueItem; room: RoomState; host: boolean; current: boolean; onDrop: () => void }) {
  const drag = useDragControls();
  const t = room.tracks[item.trackId];
  const mine = item.addedById === app.me?.id;
  return (
    <Reorder.Item value={item} dragListener={false} dragControls={drag} onDragEnd={onDrop} className={cx('flex items-center gap-3 rounded-xl py-2 pr-1 pl-2', current ? 'bg-raised' : 'bg-ink')}>
      <button type="button" disabled={!host || current} onClick={() => app.command({ type: 'jump', itemId: item.id })} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-label={current ? `${t.title}, now playing` : `Play ${t.title}`}>
        <Art track={t} className="size-12 rounded-lg" />
        <span className="min-w-0 flex-1">
          <span className={cx('block truncate font-medium', current && 'text-violet-lift')}>{t.title}</span>
          <span className="block truncate text-sm text-soft">Added by {mine ? 'you' : item.addedByName}{t.durationSec ? `, ${time(t.durationSec)}` : ''}</span>
        </span>
      </button>
      {(host || (room.collaborative && mine)) && <IconButton label={`Remove ${t.title}`} onClick={() => app.do('queue:remove', { itemId: item.id })}><X size={19} /></IconButton>}
      {host && <span className="grid h-11 w-8 cursor-grab touch-none place-items-center text-soft" onPointerDown={(e) => drag.start(e)} aria-hidden="true"><GripVertical size={20} /></span>}
    </Reorder.Item>
  );
}

function Queue({ room, host, add }: { room: RoomState; host: boolean; add: () => void }) {
  const [items, setItems] = useState(room.queue);
  const latest = useRef(items);
  latest.current = items;
  useEffect(() => setItems(room.queue), [room.queue]);
  const save = () => app.do('queue:reorder', { itemIds: latest.current.map((i) => i.id) }).then((ok) => { if (!ok) setItems(app.state.room?.queue ?? []); });
  const canAdd = host || room.collaborative;
  return (
    <div>
      <div className="flex items-center justify-between gap-4 pb-3">
        <h2 className="wide text-2xl">Queue</h2>
        {canAdd && <Button kind="main" className="min-h-11 px-4" onClick={add}><Plus size={19} />Add songs</Button>}
      </div>
      {host && <Toggle label="Let everyone add songs" detail="Guests can add songs and remove their own" on={room.collaborative} onChange={(on) => app.do('room:collaborative', { on })} />}
      {items.length ? (
        <Reorder.Group axis="y" values={items} onReorder={setItems} className="mt-3 space-y-1">
          {items.map((i) => <QueueRow key={i.id} item={i} room={room} host={host} current={i.id === room.playback.itemId} onDrop={save} />)}
        </Reorder.Group>
      ) : <p className="py-10 text-soft">{canAdd ? 'Nothing queued yet. Add a song and it lines up here.' : 'Nothing queued yet. The host picks the songs in this room.'}</p>}
    </div>
  );
}

function Phones({ room, host, share }: { room: RoomState; host: boolean; share: () => void }) {
  const [removing, setRemoving] = useState<Participant | null>(null);
  const { connection } = useApp();
  const playing = room.playback.status === 'playing';
  const meId = app.me?.id;
  const people = [...room.participants].sort((a, b) => Number(b.id === meId) - Number(a.id === meId) || Number(b.online) - Number(a.online));
  return (
    <div>
      <div className="flex items-center justify-between gap-4 pb-4">
        <h2 className="wide text-2xl">Phones</h2>
        <Button className="min-h-11 px-4" onClick={share}><UserPlus size={19} />Invite</Button>
      </div>
      <SyncField people={room.participants} meId={meId} playing={playing} className="rounded-2xl bg-panel px-4 pt-2 pb-3" />
      <ul className="mt-4 divide-y divide-line">
        {people.map((p) => {
          const s = p.id === meId && connection !== 'online' ? { label: 'Reconnecting', tone: 'bad' as const } : statusOf(p, playing);
          const t = p.telemetry;
          return (
            <li key={p.id} className={cx('py-4', !p.online && 'opacity-60')}>
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{p.name}{p.id === meId && <span className="font-normal text-soft"> (this phone)</span>}</p>
                  <p className="text-sm text-soft">{p.isHost ? `Host on ${p.platform}` : p.platform}</p>
                </div>
                <div className="text-right">
                  <p className={cx('wide nums text-xl', toneText[s.tone])}>{playing && p.online ? driftLabel(t.driftMs) : '–'}</p>
                  <p className={cx('text-sm', toneText[s.tone])}>{s.label}</p>
                </div>
              </div>
              <Volume p={p} disabled={!p.online || (!host && p.id !== meId)} />
              <div className="flex items-center justify-between gap-3">
                <p className="nums text-sm text-soft">
                  {p.online && t.rttMs !== null ? `Clock ±${Math.ceil(t.clockErrorMs ?? 0)} ms, speaker delay ${t.outputLatencyMs === null ? 'unknown' : `${Math.round(t.outputLatencyMs)} ms`}` : p.online ? 'Measuring the connection' : 'Rejoins by itself when it’s back online'}
                </p>
                {host && p.id !== meId && <button type="button" onClick={() => setRemoving(p)} className="min-h-11 shrink-0 px-2 text-sm font-medium text-stop">Remove</button>}
                {p.id === meId && <button type="button" onClick={() => app.reconnect()} className="min-h-11 shrink-0 px-2 text-sm font-medium text-violet-lift">Reconnect</button>}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-sm text-soft">The number is how far each phone is from the shared clock, as that phone measures it. Plus is ahead, minus is behind. Clock ± is how wrong that reading could be on this network. Delay that a Bluetooth speaker doesn’t report isn’t included.</p>
      <Sheet open={!!removing} title={`Remove ${removing?.name}?`} onClose={() => setRemoving(null)}>
        <p className="mb-6 text-soft">The music stops on that phone. Anyone with the PIN can still join again.</p>
        <Button kind="danger" className="w-full" onClick={() => { app.do('room:remove', { participantId: removing!.id }); setRemoving(null); }}>Remove</Button>
      </Sheet>
    </div>
  );
}

export function Room() {
  const { room, restoring, audio, connection, videoNeedsTap } = useApp();
  const [tab, setTab] = useState<Tab>('player');
  const [speaker, setSpeaker] = useState(false), [adding, setAdding] = useState(false), [sharing, setSharing] = useState(false), [leaving, setLeaving] = useState(false);
  useEffect(() => { if (!room && !restoring) go('/', true); }, [room, restoring]);
  const me = app.me;
  if (!room || !me) return <main className="grid min-h-dvh place-items-center text-soft">{connection === 'offline' ? 'Waiting for the connection' : 'Rejoining the room'}</main>;

  const host = me.isHost, video = !!youTubeId(room.playback.trackId);
  const show = (t: Tab) => { setTab(t); window.scrollTo(0, 0); };
  const add = () => setAdding(true);

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col px-6 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[calc(6rem+env(safe-area-inset-bottom))] lg:max-w-6xl">
      <header className="flex items-center gap-1 pb-2">
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-semibold">{room.name}</h1>
          <p className="nums text-sm text-soft">PIN {room.pin.slice(0, 3)} {room.pin.slice(3)}</p>
        </div>
        <IconButton label="Invite phones" onClick={() => setSharing(true)}><UserPlus size={22} /></IconButton>
        <IconButton label={host ? 'Close the room' : 'Leave the room'} className="-mr-2" onClick={() => setLeaving(true)}><LogOut size={21} /></IconButton>
      </header>

      {connection !== 'online' && <p role="alert" className="mb-3 rounded-xl bg-warn/15 px-4 py-3 text-sm font-medium text-warn">Connection lost. This phone keeps playing in time while it reconnects.</p>}
      {audio !== 'running' && (
        <button type="button" onClick={() => app.engine.unlock()} className="beam mb-3 flex min-h-16 w-full items-center gap-4 rounded-2xl px-5 text-left font-semibold text-white">
          <Volume2 size={26} className="shrink-0" /><span>Tap to turn on sound<span className="block text-sm font-normal text-white/85">This phone is silent until you do</span></span>
        </button>
      )}

      <div className="flex flex-1 flex-col lg:grid lg:grid-cols-[26rem_1fr] lg:gap-16">
        <div className={cx('flex flex-col', tab === 'player' && 'flex-1')}>
          {video && <VideoDeck needsTap={videoNeedsTap} />}
          <div className={cx('flex-1 flex-col lg:flex', tab === 'player' ? 'flex' : 'hidden')}><Player room={room} host={host} add={add} showSync={() => show('phones')} speaker={() => setSpeaker(true)} /></div>
        </div>
        <main className={cx('pt-3', tab === 'player' && 'max-lg:hidden')}>
          {(tab === 'queue' || tab === 'player') && <Queue room={room} host={host} add={add} />}
          {tab === 'phones' && <Phones room={room} host={host} share={() => setSharing(true)} />}
          {tab === 'settings' && <><h2 className="wide mb-6 text-2xl">Settings</h2><SettingsPanel /></>}
        </main>
      </div>

      <nav aria-label="Room" className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-ink/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
        <div className="mx-auto flex max-w-md">
          {TABS.map(([id, label, Icon]) => {
            const on = tab === id;
            return (
              <button key={id} type="button" aria-current={on ? 'page' : undefined} onClick={() => show(id)} className={cx('flex min-h-16 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium transition-colors', id === 'player' && 'lg:hidden', on ? 'text-violet-lift' : 'text-soft')}>
                <Icon size={23} />{label}
              </button>
            );
          })}
        </div>
      </nav>

      <AddMusic open={adding} onClose={() => setAdding(false)} />
      <Sheet open={speaker} title="Speaker and timing" onClose={() => setSpeaker(false)}><SpeakerSetup /></Sheet>
      <Sheet open={sharing} title="Invite phones" onClose={() => setSharing(false)}><ShareRoom room={room} /></Sheet>
      <Sheet open={leaving} title={host ? 'Close the room?' : 'Leave the room?'} onClose={() => setLeaving(false)}>
        <p className="mb-6 text-soft">{host ? 'The music stops on every phone, and uploaded songs are deleted.' : 'The music stops on this phone. You can join again with the PIN.'}</p>
        <Button kind="danger" className="w-full" onClick={() => { setLeaving(false); app.leave(); }}>{host ? 'Close room' : 'Leave room'}</Button>
      </Sheet>
    </div>
  );
}
