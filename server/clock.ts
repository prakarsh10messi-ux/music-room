import { performance } from 'node:perf_hooks';

/**
 * The shared clock every phone follows. Epoch-like milliseconds, but monotonic:
 * an NTP adjustment on the host machine can't make it jump mid-song.
 */
export const serverNow = () => performance.timeOrigin + performance.now();
