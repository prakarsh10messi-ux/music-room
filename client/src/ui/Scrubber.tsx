import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Track } from '../../../shared/types.ts';
import { app } from '../lib/app.ts';
import { cx, time } from './kit.tsx';

const FLAT = Array.from({ length: 72 }, () => 0.12);

/** The song's waveform doubles as the progress bar. */
export function Scrubber({ track, canSeek }: { track: Track | null; canSeek: boolean }) {
  const [pos, setPos] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const len = track?.durationSec || 0;

  useEffect(() => {
    let raf = 0, last = -1;
    const loop = () => {
      const p = Math.min(app.position(), len || Infinity);
      if (Math.abs(p - last) > 0.08) { last = p; setPos(p); }
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [len]);

  const at = (e: PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * len;
  };
  const enabled = canSeek && len > 0;
  const shown = drag ?? pos;
  const f = len ? shown / len : 0;
  const peaks = track?.peaks ?? FLAT;

  const key = (e: KeyboardEvent) => {
    const to = { ArrowRight: pos + 5, ArrowLeft: pos - 5, Home: 0, End: len - 1 }[e.key];
    if (to === undefined || !enabled) return;
    e.preventDefault();
    app.command({ type: 'seek', positionSec: Math.max(0, Math.min(len, to)) });
  };

  return (
    <div>
      <div
        ref={box} role="slider" aria-label="Song position" tabIndex={enabled ? 0 : -1} aria-disabled={!enabled}
        aria-valuemin={0} aria-valuemax={Math.round(len)} aria-valuenow={Math.round(shown)} aria-valuetext={`${time(shown)} of ${time(len)}`}
        onKeyDown={key}
        onPointerDown={(e) => { if (enabled) { e.currentTarget.setPointerCapture(e.pointerId); setDrag(at(e)); } }}
        onPointerMove={(e) => { if (drag !== null) setDrag(at(e)); }}
        onPointerUp={(e) => { if (drag !== null) { app.command({ type: 'seek', positionSec: at(e) }); setDrag(null); } }}
        onPointerCancel={() => setDrag(null)}
        className={cx('flex h-16 touch-none items-center gap-[2px] rounded-lg', enabled && 'cursor-pointer')}
      >
        {peaks.map((p, i) => {
          const x = i / (peaks.length - 1);
          const on = x <= f && f > 0;
          return <span key={i} className="flex-1 rounded-full" style={{
            height: `${Math.max(7, p * 100)}%`,
            background: on ? `color-mix(in oklab, var(--color-neon) ${x * 100}%, var(--color-violet))` : 'var(--color-line)',
          }} />;
        })}
      </div>
      <div className="nums mt-1 flex justify-between text-sm text-soft"><span>{time(shown)}</span><span>{len ? time(len) : '–:––'}</span></div>
    </div>
  );
}
