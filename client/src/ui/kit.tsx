import { AnimatePresence, motion } from 'motion/react';
import { X } from 'lucide-react';
import { useEffect, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cx('wide inline-flex items-center gap-2.5', className)}>
      <svg viewBox="0 0 34 32" className="h-[1.25em]" aria-hidden="true">
        <defs><linearGradient id="lg" x2="1" y2="1"><stop stopColor="#8b5cf6" /><stop offset="1" stopColor="#2da8ff" /></linearGradient></defs>
        {[10, 20, 32, 20, 10].map((h, i) => <rect key={i} x={i * 7.2} y={16 - h / 2} width="4.4" height={h} rx="2.2" fill="url(#lg)" />)}
      </svg>
      Music Room
    </span>
  );
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'main' | 'plain' | 'danger'; busy?: boolean };
export function Button({ kind = 'plain', busy, className, children, disabled, ...p }: BtnProps) {
  return (
    <button
      {...p}
      disabled={disabled || busy}
      className={cx(
        'flex min-h-13 items-center justify-center gap-2.5 rounded-2xl px-5 text-base font-semibold transition-[transform,background-color,opacity] active:scale-[0.98] disabled:opacity-45 disabled:active:scale-100',
        kind === 'main' && 'bg-violet text-white hover:bg-[#7c4bef]',
        kind === 'plain' && 'bg-raised text-text hover:bg-line',
        kind === 'danger' && 'bg-stop/15 text-stop hover:bg-stop/25',
        className,
      )}
    >
      {busy ? 'One moment…' : children}
    </button>
  );
}

export function IconButton({ label, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" aria-label={label} title={label} {...p} className={cx('grid size-11 shrink-0 place-items-center rounded-full text-soft transition-colors hover:bg-raised hover:text-text disabled:opacity-35 disabled:hover:bg-transparent', className)} />;
}

export function Field({ label, hint, error, ...p }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string | null }) {
  return (
    <label className="block">
      <span className="mb-2 block font-medium">{label}</span>
      <input {...p} className={cx('h-13 w-full rounded-xl border bg-panel px-4 text-base outline-none transition-colors placeholder:text-soft/60 focus:border-violet', error ? 'border-stop' : 'border-line')} />
      {(error || hint) && <span className={cx('mt-2 block text-sm', error ? 'text-stop' : 'text-soft')} role={error ? 'alert' : undefined}>{error || hint}</span>}
    </label>
  );
}

export function Toggle({ label, detail, on, disabled, onChange }: { label: string; detail?: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)} className="flex min-h-14 w-full items-center gap-4 py-2 text-left disabled:opacity-50">
      <span className="flex-1"><span className="block font-medium">{label}</span>{detail && <span className="block text-sm text-soft">{detail}</span>}</span>
      <span className={cx('flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 transition-colors', on ? 'bg-violet' : 'bg-line')}>
        <span className={cx('size-6 rounded-full bg-white transition-transform', on && 'translate-x-5')} />
      </span>
    </button>
  );
}

/** Bottom sheet. Stops below the YouTube player, which must never be covered. */
export function Sheet({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
      if (e.key !== 'Tab' || !ref.current) return;
      const f = ref.current.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),a[href]');
      if (!f.length) return;
      if (e.shiftKey && (document.activeElement === f[0] || document.activeElement === ref.current)) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    };
    document.addEventListener('keydown', key);
    document.documentElement.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', key); document.documentElement.style.overflow = ''; before?.focus(); };
  }, [open]);
  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-x-0 bottom-0 z-40 flex items-end justify-center sm:items-center" style={{ top: 'var(--deck-bottom, 0px)' }}>
          <motion.div className="absolute inset-0 bg-black/70" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.div
            ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
            className="relative flex max-h-[92%] w-full max-w-md flex-col rounded-t-3xl bg-panel outline-none sm:rounded-3xl"
            initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }} transition={{ type: 'spring', damping: 34, stiffness: 380 }}
          >
            <div className="flex items-center justify-between py-3 pr-3 pl-6">
              <h2 className="wide text-xl">{title}</h2>
              <IconButton label="Close" onClick={onClose}><X size={22} /></IconButton>
            </div>
            <div className="overflow-y-auto px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

export function Toast({ toast }: { toast: { text: string; key: number } | null }) {
  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-50 flex justify-center" role="status" aria-live="polite">
      <AnimatePresence>
        {toast && (
          <motion.p key={toast.key} className="max-w-md rounded-2xl bg-text px-5 py-3 font-medium text-ink" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            {toast.text}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}

export const time = (s: number) => {
  const t = Math.max(0, Math.floor(s)), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60;
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(t % 60).padStart(2, '0')}`;
};
