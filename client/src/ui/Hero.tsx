import { useEffect, useRef } from 'react';

/**
 * The product in one picture: five phones playing the same song out of step, then locking together.
 * Tap to knock them apart again.
 */
export function Hero() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!, g = c.getContext('2d')!;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const start = [-92, 58, -34, 104, -66];
    const off = still ? start.map(() => 0) : [...start];
    let raf = 0, lockedAt = 0, hold = performance.now() + 700;
    const resize = () => {
      const d = Math.min(2, devicePixelRatio);
      c.width = c.clientWidth * d; c.height = c.clientHeight * d;
      g.setTransform(d, 0, 0, d, 0, 0);
      if (still) draw(0);
    };
    // One bar of "music": the same shape on every phone, so alignment is visible at a glance.
    const shape = (x: number) => {
      const p = ((x % 176) + 176) % 176 / 176;
      const hit = (at: number, w: number) => Math.exp(-(((p - at) / w) ** 2));
      return 0.1 + hit(0.12, 0.05) + 0.55 * hit(0.36, 0.035) + 0.8 * hit(0.61, 0.05) + 0.35 * hit(0.84, 0.03);
    };
    const draw = (t: number) => {
      const w = c.clientWidth, h = c.clientHeight, lane = h / 5;
      g.clearRect(0, 0, w, h);
      const together = off.every((o) => Math.abs(o) < 0.6);
      if (together && !lockedAt) lockedAt = t;
      if (!together) lockedAt = 0;
      const flash = together && !still ? Math.max(0, 1 - (t - lockedAt) / 900) : 0;
      for (let i = 0; i < 5; i++) {
        const y = lane * (i + 0.5), near = Math.max(0, 1 - Math.abs(off[i]) / 100);
        for (let x = 0; x < w; x += 6) {
          const a = shape(x + t * 0.045 + off[i]) * lane * 0.42;
          const mix = x / w;
          const [r, gr, b] = [139 - 94 * mix, 92 + 76 * mix, 246 + 9 * mix];
          const edge = Math.min(1, x / 40, (w - x) / 40);
          g.fillStyle = `rgba(${r + flash * 60},${gr + flash * 60},${b},${edge * (0.28 + 0.72 * near ** 3)})`;
          g.beginPath(); g.roundRect(x, y - a, 3.4, a * 2, 1.7); g.fill();
        }
      }
    };
    const loop = (t: number) => {
      if (t > hold) for (let i = 0; i < 5; i++) off[i] *= 1 - 0.016 - i * 0.003;
      draw(t);
      raf = requestAnimationFrame(loop);
    };
    const knock = () => {
      if (still) return;
      for (let i = 0; i < 5; i++) off[i] = (Math.random() < 0.5 ? -1 : 1) * (40 + Math.random() * 75);
      hold = performance.now() + 350;
    };
    const ro = new ResizeObserver(resize);
    ro.observe(c);
    c.addEventListener('pointerdown', knock);
    if (!still) raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); c.removeEventListener('pointerdown', knock); };
  }, []);
  return <canvas ref={ref} role="img" aria-label="Five phones’ sound waves sliding into line with each other" className="block h-full w-full" />;
}
