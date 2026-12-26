import { count } from '../lib/format';
import type { Funnel } from '../lib/types';

const ROWS: { key: keyof Funnel; label: string; color: string; note: string }[] = [
  { key: 'offered', label: 'Offered', color: 'bg-blue-600', note: 'phones given this release' },
  {
    key: 'downloads',
    label: 'Downloads',
    color: 'bg-blue-400',
    note: 'file downloads, not phones',
  },
  { key: 'running', label: 'Running', color: 'bg-green-600', note: 'phones that started it' },
  {
    key: 'failed',
    label: 'Failed',
    color: 'bg-red-600',
    note: 'phones that fell back on their own',
  },
];

/** Offered → downloads → running → failed, bars relative to offered (spec §5, §8.2). */
export function FunnelView({ funnel }: { funnel: Funnel }) {
  const base = Math.max(funnel.offered, 1);
  const pct = (n: number) => `${Math.min(100, Math.round((n / base) * 100))}%`;
  const notRunning = Math.max(0, funnel.offered - funnel.running);
  return (
    <section
      aria-labelledby="funnel-h"
      className="flex flex-col gap-4 rounded-xl border border-zinc-200 bg-white p-5"
    >
      <h2 id="funnel-h" className="text-[17px] font-semibold">
        Update funnel
      </h2>
      <div className="flex flex-col gap-3">
        {ROWS.map((r) => (
          <div key={r.key} className="grid grid-cols-[110px_1fr_80px] items-center gap-3">
            <span className="font-medium">{r.label}</span>
            <div
              role="meter"
              aria-label={r.label}
              aria-valuemin={0}
              aria-valuemax={base}
              aria-valuenow={funnel[r.key]}
              aria-valuetext={count(funnel[r.key])}
              title={r.note}
              className="h-3 overflow-hidden rounded-full bg-zinc-100"
            >
              <div className={`h-full ${r.color}`} style={{ width: pct(funnel[r.key]) }} />
            </div>
            <span className="text-right tabular-nums">{count(funnel[r.key])}</span>
          </div>
        ))}
      </div>
      <p className="text-[13px] text-zinc-600">
        {count(notRunning)} phones were offered it but don’t run it yet. Downloads count file
        downloads, not phones. Counts update as phones check in.
      </p>
      {funnel.running > 0 && funnel.failed / funnel.running >= 0.1 && (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-3 text-[13px] text-red-800"
        >
          Many phones fell back from this release. Consider rolling it back.
        </p>
      )}
    </section>
  );
}
