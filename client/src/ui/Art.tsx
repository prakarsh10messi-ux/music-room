import { useState } from 'react';
import type { Track } from '../../../shared/types.ts';
import { app } from '../lib/app.ts';
import { cx } from './kit.tsx';

/** Cover art, or an interference pattern grown from the track id when a song has none. */
export function Art({ track, className }: { track: Track | null; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const url = track && app.artUrl(track);
  if (track && url && failed !== url) {
    return <img src={url} alt="" onError={() => setFailed(url)} className={cx('aspect-square object-cover', className)} />;
  }
  let h = 2166136261;
  for (const c of track?.id ?? 'empty') h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  const r = (n: number) => ((h >>> n) & 255) / 255;
  const a = { x: 20 + r(0) * 25, y: 25 + r(6) * 50 }, b = { x: 55 + r(12) * 28, y: 25 + r(18) * 50 };
  const step = 5 + r(3) * 3.5;
  const rings = Array.from({ length: Math.ceil(100 / step) }, (_, i) => (i + 0.6) * step);
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice" aria-hidden="true" className={cx('aspect-square bg-[#110d1e]', className)}>
      <g fill="none" strokeWidth={step * 0.42}>
        {rings.map((q) => <circle key={`a${q}`} cx={a.x} cy={a.y} r={q} stroke="#8b5cf6" opacity={Math.max(0.08, 0.95 - q / 85)} />)}
        <g style={{ mixBlendMode: 'screen' }}>
          {rings.map((q) => <circle key={`b${q}`} cx={b.x} cy={b.y} r={q} stroke="#2da8ff" opacity={Math.max(0.08, 0.95 - q / 85)} />)}
        </g>
      </g>
    </svg>
  );
}
