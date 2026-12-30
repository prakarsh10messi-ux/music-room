import { ArrowLeft, QrCode, Settings as Cog } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { app, useApp } from '../lib/app.ts';
import { platform } from '../lib/device.ts';
import { go } from '../lib/router.ts';
import { Hero } from '../ui/Hero.tsx';
import { Button, Field, IconButton, Logo, Sheet } from '../ui/kit.tsx';
import { Scanner } from '../ui/Scanner.tsx';
import { ShareRoom } from '../ui/Share.tsx';

export function Page({ title, back, children }: { title: string; back: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-6 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <IconButton label="Back" className="-ml-3" onClick={() => go(back)}><ArrowLeft size={24} /></IconButton>
      <h1 className="wide mt-4 mb-7 text-3xl">{title}</h1>
      {children}
    </main>
  );
}

export function Landing() {
  const { room } = useApp();
  return (
    <main className="mx-auto flex min-h-dvh max-w-6xl flex-col px-6 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <header className="flex items-center justify-between">
        <Logo className="text-xl" />
        <IconButton label="Settings" className="-mr-2" onClick={() => go('/settings')}><Cog size={23} /></IconButton>
      </header>
      <div className="flex flex-1 flex-col lg:grid lg:grid-cols-2 lg:items-center lg:gap-16">
        <div className="relative -mx-6 my-6 min-h-52 flex-1 lg:order-2 lg:mx-0 lg:h-[60vh] lg:flex-none"><div className="absolute inset-0"><Hero /></div></div>
        <div>
          <h1 className="wide max-w-lg text-[clamp(2.35rem,10.5vw,4.25rem)]">Every phone in the room, one speaker.</h1>
          <p className="mt-4 max-w-md text-lg text-soft">Start a room, share the code, press play. Everyone’s phone plays the same song in time.</p>
          <div className="mt-8 flex max-w-md flex-col gap-3 sm:flex-row">
            {room
              ? <Button kind="main" className="flex-1" onClick={() => go('/room')}>Back to {room.name}</Button>
              : <>
                  <Button kind="main" className="flex-1" onClick={() => go('/create')}>Create room</Button>
                  <Button className="flex-1" onClick={() => go('/join')}>Join room</Button>
                </>}
          </div>
        </div>
      </div>
    </main>
  );
}

const suggested = () => app.state.prefs.name || (platform === 'Browser' ? 'My phone' : `My ${platform}`);

export function Create() {
  const { room, me } = { room: useApp().room, me: app.me };
  const [name, setName] = useState(suggested);
  const [roomName, setRoomName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    app.engine.unlock(); // this tap is what lets the browser play sound later
    setBusy(true); setError(null);
    try { await app.create(name, roomName); app.setPrefs({ name: name.trim() }); }
    catch (x: any) { setError(x.message); }
    setBusy(false);
  };

  if (room && me?.isHost) {
    const n = room.participants.filter((p) => p.online).length;
    return (
      <Page title={room.name} back="/">
        <ShareRoom room={room} />
        <div className="mt-auto pt-8">
          <p className="mb-4 text-center text-soft" aria-live="polite">{n === 1 ? 'Only this phone so far. Others appear here as they join.' : `${n} phones connected`}</p>
          <Button kind="main" className="w-full" onClick={() => go('/room', true)}>Open the room</Button>
        </div>
      </Page>
    );
  }
  return (
    <Page title="Create a room" back="/">
      <form onSubmit={submit} className="flex flex-1 flex-col gap-6">
        <Field label="Your name" value={name} maxLength={24} required onChange={(e) => setName(e.target.value)} hint="Shown to everyone in the room" />
        <Field label="Room name" value={roomName} maxLength={24} placeholder="Rooftop party" onChange={(e) => setRoomName(e.target.value)} hint="Optional" />
        {error && <p role="alert" className="text-stop">{error}</p>}
        <Button kind="main" className="mt-auto w-full" busy={busy}>Create room</Button>
      </form>
    </Page>
  );
}

export function Join({ pin: fromLink }: { pin?: string }) {
  const { room } = useApp();
  const [pin, setPin] = useState(fromLink ?? '');
  const [name, setName] = useState(suggested);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  useEffect(() => { if (fromLink) setPin(fromLink); }, [fromLink]);
  useEffect(() => { if (room && (!fromLink || room.pin === fromLink)) go('/room', true); }, [room, fromLink]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pin.length !== 6) return setError('The PIN has 6 digits.');
    app.engine.unlock();
    setBusy(true); setError(null);
    try { await app.join(pin, name); app.setPrefs({ name: name.trim() }); go('/room', true); }
    catch (x: any) { setError(x.message); }
    setBusy(false);
  };

  return (
    <Page title="Join a room" back="/">
      <form onSubmit={submit} className="flex flex-1 flex-col gap-6">
        <label className="block">
          <span className="mb-2 block font-medium">Room PIN</span>
          <input
            value={pin} inputMode="numeric" autoComplete="off" pattern="[0-9]*" autoFocus={!fromLink} placeholder="000000" aria-invalid={!!error}
            onChange={(e) => { setPin(e.target.value.replace(/\D/g, '').slice(0, 6)); setError(null); }}
            className="wide nums h-20 w-full rounded-2xl border border-line bg-panel px-2 text-center text-[2.6rem] tracking-[0.12em] outline-none placeholder:text-line focus:border-violet"
          />
          {error && <span role="alert" className="mt-2 block text-sm text-stop">{error}</span>}
        </label>
        {!fromLink && <Button type="button" onClick={() => setScanning(true)}><QrCode size={20} />Scan QR code</Button>}
        <Field label="Your name" value={name} maxLength={24} required onChange={(e) => setName(e.target.value)} hint="Shown to everyone in the room" />
        <Button kind="main" className="mt-auto w-full" busy={busy}>Join and turn on sound</Button>
      </form>
      <Sheet open={scanning} title="Scan QR code" onClose={() => setScanning(false)}>
        {scanning && <Scanner onPin={(p) => { setPin(p); setError(null); setScanning(false); }} />}
      </Sheet>
    </Page>
  );
}
