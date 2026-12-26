/** Small shared pieces of the dashboard look (approved mockup: white cards, grey lines, blue accent). */
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { errorText } from '../lib/api';

type Variant = 'primary' | 'secondary' | 'danger' | 'link' | 'dangerLink';

const VARIANTS: Record<Variant, string> = {
  primary:
    'bg-blue-600 text-white hover:bg-blue-700 disabled:bg-blue-300 px-4 min-h-10 rounded-lg font-semibold',
  secondary:
    'bg-white text-zinc-900 border border-zinc-300 hover:bg-zinc-50 px-4 min-h-10 rounded-lg font-medium',
  danger:
    'bg-white text-red-700 border border-red-300 hover:bg-red-50 px-4 min-h-10 rounded-lg font-medium',
  link: 'text-blue-700 hover:underline font-medium py-1',
  dangerLink: 'text-red-700 hover:underline font-medium py-1',
};

export function Button({
  variant = 'secondary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      {...props}
      className={`${VARIANTS[variant]} cursor-pointer disabled:cursor-not-allowed ${className}`}
    />
  );
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-xl border border-zinc-200 bg-white p-5 ${className}`}>{children}</div>
  );
}

export function PageTitle({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <div>
      <h1 className="text-[26px] font-bold tracking-tight">{children}</h1>
      {sub && <p className="mt-1 text-zinc-600">{sub}</p>}
    </div>
  );
}

export function ErrorText({ error }: { error?: unknown }) {
  if (!error) return null;
  const text = typeof error === 'string' ? error : errorText(error);
  return (
    <p role="alert" className="text-sm text-red-700">
      {text}
    </p>
  );
}

export function NotFound() {
  return (
    <div className="py-16 text-center">
      <h1 className="text-xl font-semibold">Not found or no access</h1>
      <p className="mt-2 text-zinc-600">It doesn’t exist, or you aren’t a member of it.</p>
    </div>
  );
}

export function Loading() {
  return <p className="text-zinc-600">Loading…</p>;
}

export const inputClass =
  'rounded-lg border border-zinc-300 bg-white px-3 py-2 text-[14px] disabled:bg-zinc-100';

/** A table in the mockup's style: header row, lines between rows, scrolls when narrow. */
export function Table({ children, minWidth = 640 }: { children: ReactNode; minWidth?: number }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white">
      <table
        className="w-full border-separate border-spacing-0 [&_td]:border-b [&_td]:border-zinc-200 [&_td]:px-4 [&_td]:py-3 [&_tbody_th]:border-b [&_tbody_th]:border-zinc-200 [&_tbody_th]:px-4 [&_tbody_th]:py-3 [&_tbody_th]:text-left [&_tbody_tr:last-child_td]:border-0 [&_tbody_tr:last-child_th]:border-0 [&_thead_th]:border-b [&_thead_th]:border-zinc-200 [&_thead_th]:bg-zinc-50 [&_thead_th]:px-4 [&_thead_th]:py-3 [&_thead_th]:text-left [&_thead_th]:text-xs [&_thead_th]:font-semibold [&_thead_th]:uppercase [&_thead_th]:tracking-wide [&_thead_th]:text-zinc-600"
        style={{ minWidth }}
      >
        {children}
      </table>
    </div>
  );
}

/** A short id for display (first 8 characters). */
export const shortId = (id: string) => id.slice(0, 8);
