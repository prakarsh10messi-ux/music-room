import type { Participant } from '../../../shared/types.ts';
import { cx } from './kit.tsx';

export type Status = { label: string; tone: 'good' | 'fair' | 'bad' | 'idle' };

export function statusOf(p: Participant, playing: boolean): Status {
  if (!p.online) return { label: 'Disconnected', tone: 'bad' };
  if (p.telemetry.audio !== 'running') return { label: 'Sound is off. Tap that phone', tone: 'bad' };
  if (!playing) return { label: 'Ready', tone: 'idle' };
  const d = p.telemetry.driftMs;
  if (d === null) return { label: 'Loading the song', tone: 'idle' };
  if (Math.abs(d) <= 25) return { label: 'In sync', tone: 'good' };
  if (Math.abs(d) <= 150) return { label: 'Close, adjusting', tone: 'fair' };
  return { label: 'Out of sync, catching up', tone: 'bad' };
}
export const toneText = { good: 'text-neon', fair: 'text-warn', bad: 'text-stop', idle: 'text-soft' };
const toneBar = { good: 'bg-neon', fair: 'bg-warn', bad: 'bg-stop', idle: 'bg-soft' };

export const driftLabel = (ms: number | null) => (ms === null ? '–' : `${ms > 0 ? '+' : ''}${Math.abs(ms) < 10 ? ms.toFixed(1) : Math.round(ms)} ms`);

/**
 * The furthest apart any two playing phones could be: their measured drift plus how wrong each
 * one's reading of the shared clock might be. The true gap is usually well under this.
 */
export function worstGap(people: Participant[]) {
  const d = people.filter((p) => p.online && p.telemetry.driftMs !== null);
  if (d.length < 2) return null;
  const late = d.map((p) => p.telemetry.driftMs! - (p.telemetry.clockErrorMs ?? 0));
  const early = d.map((p) => p.telemetry.driftMs! + (p.telemetry.clockErrorMs ?? 0));
  return Math.max(...early.flatMap((e, i) => late.map((l, j) => (i === j ? 0 : e - l))));
}
const reachFor = (people: Participant[]) => {
  const worst = Math.max(0, ...people.map((p) => Math.abs(p.telemetry.driftMs ?? 0)));
  return [50, 200, 1000, 4000].find((r) => worst < r * 0.9) ?? 10000;
};

/** Every phone as a mark on one timeline. Together in the middle means together in the room. */
export function SyncField({ people, meId, playing, className }: { people: Participant[]; meId?: string; playing: boolean; className?: string }) {
  const reach = reachFor(people);
  return (
    <div className={className} aria-hidden="true">
      <div className="relative h-12 overflow-hidden">
        <div className="absolute inset-x-0 top-1/2 h-px bg-line" />
        <div className="absolute inset-y-0 left-1/2 w-px bg-soft/50" />
        {people.filter((p) => p.online).map((p) => {
          const live = playing && p.telemetry.driftMs !== null;
          const x = 50 + Math.max(-48, Math.min(48, ((live ? p.telemetry.driftMs! : 0) / reach) * 50));
          return (
            <span key={p.id} className={cx('absolute top-1/2 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full transition-[left,height,opacity] duration-700 ease-out',
              toneBar[statusOf(p, playing).tone], p.id === meId ? 'h-10' : 'h-6 opacity-70', !live && 'opacity-25')} style={{ left: `${x}%` }} />
          );
        })}
      </div>
      <div className="nums flex justify-between text-xs text-soft"><span>{reach} ms behind</span><span>{reach} ms ahead</span></div>
    </div>
  );
}
