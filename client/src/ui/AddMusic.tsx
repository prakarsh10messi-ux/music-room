import { Check, Plus, Upload } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Track } from '../../../shared/types.ts';
import { app } from '../lib/app.ts';
import { Art } from './Art.tsx';
import { Button, cx, IconButton, Sheet, time } from './kit.tsx';

type Source = 'phone' | 'library' | 'youtube';

function Results({ tracks }: { tracks: Track[] }) {
  const [added, setAdded] = useState<string[]>([]);
  const add = async (t: Track) => { if (await app.do('queue:add', { trackId: t.id })) setAdded((a) => [...a, t.id]); };
  return (
    <ul>
      {tracks.map((t) => (
        <li key={t.id} className="flex items-center gap-3 py-2">
          <Art track={t} className="size-12 rounded-lg" />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{t.title}</p>
            <p className="truncate text-sm text-soft">{t.artist}{t.durationSec ? `, ${time(t.durationSec)}` : ''}</p>
          </div>
          <IconButton label={`Add ${t.title} to the queue`} className="bg-raised text-text" onClick={() => add(t)}>
            {added.includes(t.id) ? <Check size={20} className="text-neon" /> : <Plus size={20} />}
          </IconButton>
        </li>
      ))}
    </ul>
  );
}

function FromPhone({ onDone }: { onDone: () => void }) {
  const [files, setFiles] = useState<File[]>([]);
  const [rights, setRights] = useState(false);
  const [progress, setProgress] = useState<{ i: number; f: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const send = async () => {
    setError(null);
    for (let i = 0; i < files.length; i++) {
      setProgress({ i, f: 0 });
      try { await app.upload(files[i], (f) => setProgress({ i, f })); }
      catch (e: any) { setError(`${files[i].name}: ${e.message}`); setFiles(files.slice(i)); setProgress(null); return; }
    }
    app.toast(files.length === 1 ? 'Song added' : `${files.length} songs added`);
    onDone();
  };

  return (
    <div className="space-y-4">
      <input ref={input} type="file" multiple hidden accept="audio/*,.mp3,.m4a,.aac,.wav,.flac" onChange={(e) => { setFiles([...(e.target.files ?? [])]); setError(null); e.target.value = ''; }} />
      <button type="button" disabled={!!progress} onClick={() => input.current?.click()} className="flex w-full flex-col items-center gap-2 rounded-2xl border border-dashed border-soft/40 px-4 py-8 transition-colors hover:border-violet">
        <Upload size={26} className="text-violet-lift" />
        <span className="max-w-full truncate font-semibold">{files.length ? (files.length === 1 ? files[0].name : `${files.length} songs chosen`) : 'Choose songs'}</span>
        <span className="text-sm text-soft">MP3, M4A, AAC, WAV or FLAC</span>
      </button>
      <label className="flex items-start gap-3">
        <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-violet" />
        <span className="text-sm text-soft">I made this recording, or I have permission to share it with this room. It’s deleted when the room closes.</span>
      </label>
      {error && <p role="alert" className="text-sm text-stop">{error}</p>}
      {progress ? (
        <div role="progressbar" aria-valuenow={Math.round(progress.f * 100)} aria-label="Upload progress">
          <div className="h-2 overflow-hidden rounded-full bg-line"><div className="beam h-full rounded-full transition-[width]" style={{ width: `${Math.max(3, progress.f * 100)}%` }} /></div>
          <p className="mt-2 text-sm text-soft">{progress.f < 1 ? `Uploading ${progress.i + 1} of ${files.length}` : 'Checking the file'}</p>
        </div>
      ) : <Button kind="main" className="w-full" disabled={!files.length || !rights} onClick={send}>Add to queue</Button>}
    </div>
  );
}

function FromLibrary() {
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { app.library().then(setTracks, (e) => setError(e.message)); }, []);
  if (error) return <p className="py-6 text-stop">{error}</p>;
  return <><p className="pb-2 text-sm text-soft">Royalty-free. Use Sync check to line phones up by ear.</p>{tracks && <Results tracks={tracks} />}</>;
}

function FromYouTube() {
  const [q, setQ] = useState('');
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const find = async (e: FormEvent) => {
    e.preventDefault();
    if (!q.trim()) return;
    setBusy(true); setError(null);
    try { setTracks(await app.youtube(q)); } catch (x: any) { setTracks(null); setError(x.message); }
    setBusy(false);
  };
  return (
    <div>
      <form onSubmit={find} className="flex gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} aria-label="YouTube link or search" placeholder="Paste a YouTube link" autoComplete="off" className="h-13 min-w-0 flex-1 rounded-xl border border-line bg-ink px-4 outline-none focus:border-violet" />
        <Button kind="main" busy={busy} disabled={!q.trim()}>Find</Button>
      </form>
      {error && <p role="alert" className="mt-3 text-sm text-stop">{error}</p>}
      <div className="mt-2">{tracks && (tracks.length ? <Results tracks={tracks} /> : <p className="py-4 text-soft">Nothing found. Try another search.</p>)}</div>
      <p className="mt-4 text-sm text-soft">
        Each phone plays the video in YouTube’s own player, so timing is looser than uploaded songs and an ad can hold one phone back.
        By playing it you agree to the <a className="text-violet-lift underline" href="https://www.youtube.com/t/terms" target="_blank" rel="noopener">YouTube Terms of Service</a>.
      </p>
    </div>
  );
}

export function AddMusic({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [source, setSource] = useState<Source>('phone');
  const tabs: [Source, string][] = [['phone', 'This phone'], ['library', 'Library'], ['youtube', 'YouTube']];
  return (
    <Sheet open={open} title="Add songs" onClose={onClose}>
      <div role="tablist" className="mb-5 flex rounded-xl bg-ink p-1">
        {tabs.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={source === id} onClick={() => setSource(id)} className={cx('min-h-11 flex-1 rounded-lg font-medium transition-colors', source === id ? 'bg-raised text-text' : 'text-soft')}>{label}</button>
        ))}
      </div>
      <div className="min-h-72">
        {source === 'phone' && <FromPhone onDone={onClose} />}
        {source === 'library' && <FromLibrary />}
        {source === 'youtube' && <FromYouTube />}
      </div>
    </Sheet>
  );
}
