import { Copy, Share2 } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import type { RoomState } from '../../../shared/types.ts';
import { app } from '../lib/app.ts';
import { Button } from './kit.tsx';

export const joinLink = (pin: string) => `${location.origin}/join/${pin}`;

export function ShareRoom({ room }: { room: RoomState }) {
  const [qr, setQr] = useState('');
  const link = joinLink(room.pin);
  useEffect(() => { QRCode.toDataURL(link, { margin: 2, width: 640, color: { dark: '#090909', light: '#ffffff' } }).then(setQr); }, [link]);

  const copy = async () => {
    try { await navigator.clipboard.writeText(link); app.toast('Link copied'); }
    catch { app.toast(`Copying is blocked here. The link is ${link}`); }
  };
  const share = () => navigator.share({ title: 'Join my music room', text: `PIN ${room.pin}`, url: link }).catch(() => {});

  return (
    <div className="flex flex-col items-center">
      <div className="aspect-square w-full max-w-60 overflow-hidden rounded-2xl bg-white">{qr && <img src={qr} alt={`QR code to join room ${room.pin}`} className="size-full" />}</div>
      <p className="mt-5 text-soft">Scan with the camera, or enter this PIN</p>
      <p className="wide nums mt-1 text-5xl tracking-[0.04em]" aria-label={`PIN ${room.pin.split('').join(' ')}`}>{room.pin.slice(0, 3)} {room.pin.slice(3)}</p>
      <div className="mt-5 flex w-full gap-3">
        <Button className="flex-1" onClick={copy}><Copy size={19} />Copy link</Button>
        {'share' in navigator && <Button className="flex-1" onClick={share}><Share2 size={19} />Share</Button>}
      </div>
    </div>
  );
}
