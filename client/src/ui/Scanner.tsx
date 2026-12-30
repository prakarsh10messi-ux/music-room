import jsQR from 'jsqr';
import { useEffect, useRef, useState } from 'react';

/** Reads a room's QR code with the camera. Works on iPhone, where browsers have no built-in reader. */
export function Scanner({ onPin }: { onPin: (pin: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const done = useRef(onPin);
  done.current = onPin;

  useEffect(() => {
    let stream: MediaStream | null = null, timer = 0, dead = false;
    const canvas = document.createElement('canvas'), g = canvas.getContext('2d', { willReadFrequently: true })!;
    const look = () => {
      const v = video.current;
      if (dead || !v) return;
      if (v.videoWidth) {
        const s = Math.min(1, 480 / v.videoWidth);
        canvas.width = v.videoWidth * s; canvas.height = v.videoHeight * s;
        g.drawImage(v, 0, 0, canvas.width, canvas.height);
        const hit = jsQR(g.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' });
        const pin = hit && /\/join\/(\d{6})\b/.exec(hit.data)?.[1];
        if (pin) return done.current(pin);
        setError(hit ? 'That isn’t a room code.' : null);
      }
      timer = window.setTimeout(look, 160);
    };
    if (!navigator.mediaDevices?.getUserMedia) { setError('The camera needs a secure (https) address. Enter the PIN instead.'); return; }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then((s) => {
      if (dead) return s.getTracks().forEach((t) => t.stop());
      stream = s;
      const v = video.current!;
      v.srcObject = s;
      v.play().catch(() => {});
      look();
    }, () => setError('Camera access is off. Allow it in your browser settings, or enter the PIN.'));
    return () => { dead = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);

  return (
    <div>
      <div className="relative aspect-square overflow-hidden rounded-3xl bg-ink">
        <video ref={video} playsInline muted className="size-full object-cover" />
        <div className="absolute inset-[16%] rounded-3xl border-4 border-white/85" />
      </div>
      <p className="mt-4 min-h-6 text-center text-soft" role="status">{error ?? 'Point the camera at the host’s QR code'}</p>
    </div>
  );
}
