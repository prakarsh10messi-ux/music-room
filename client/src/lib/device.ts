/** Bluetooth speakers run late by anything up to about half a second. */
export const BT_RANGE: [number, number] = [-100, 600];

export interface Prefs {
  /** Timing correction for the phone's own speaker, and separately for Bluetooth (null until first used). */
  speaker: 'phone' | 'bluetooth'; bluetoothMs: number | null;
  name: string; trimMs: number; keepAwake: boolean; preload: boolean; autoReconnect: boolean }

const DEFAULTS: Prefs = { speaker: 'phone', bluetoothMs: null, name: '', trimMs: 0, keepAwake: true, preload: true, autoReconnect: true };

export const read = <T>(key: string): T | null => {
  try { return JSON.parse(localStorage.getItem(`musicroom.${key}`) ?? 'null'); } catch { return null; }
};
export const write = (key: string, value: unknown) => {
  try { value === null ? localStorage.removeItem(`musicroom.${key}`) : localStorage.setItem(`musicroom.${key}`, JSON.stringify(value)); } catch { /* private mode */ }
};
export const trimOf = (p: Prefs) => (p.speaker === 'bluetooth' ? p.bluetoothMs ?? 0 : p.trimMs) / 1000;
export const loadPrefs = (): Prefs => ({ ...DEFAULTS, ...read<Partial<Prefs>>('prefs') });

export const platform = (() => {
  const ua = navigator.userAgent;
  if (/iPhone|iPod/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  return 'Browser';
})();

/** Keeps the screen on, because phones pause web audio when they lock. */
class ScreenLock {
  private wanted = false;
  private lock: any = null;
  readonly supported = 'wakeLock' in navigator;
  constructor() {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.sync(); });
  }
  set(on: boolean) { if (on !== this.wanted) { this.wanted = on; this.sync(); } }
  private async sync() {
    if (!this.supported) return;
    if (!this.wanted) { this.lock?.release().catch(() => {}); this.lock = null; return; }
    if (this.lock && !this.lock.released) return;
    try { this.lock = await (navigator as any).wakeLock.request('screen'); } catch { /* low battery mode refuses */ }
  }
}
export const screenLock = new ScreenLock();
