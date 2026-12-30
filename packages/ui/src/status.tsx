import type { ReactNode } from 'react';
import { EM_DASH } from './format';

export type StatusTone = 'measured' | 'estimated' | 'stale' | 'steepest-drop' | 'unavailable' | 'model-sensitive' | 'error';

export function Status({ tone, children }: { tone: StatusTone; children: ReactNode }) {
  return <span className="wg-status" data-tone={tone}>{children}</span>;
}

/** An em dash, plus the reason for people who do not see it. */
export function Unavailable({ reason = 'Not available' }: { reason?: string }) {
  return (
    <span className="wg-muted">
      <span aria-hidden="true">{EM_DASH}</span>
      <span className="wg-sr">{reason}</span>
    </span>
  );
}

export function Banner({ tone = 'unavailable', live = false, children }: { tone?: StatusTone; live?: boolean; children: ReactNode }) {
  const role = live ? (tone === 'error' ? 'alert' : 'status') : undefined;
  return <div className="wg-banner" data-tone={tone} role={role}>{children}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="wg-empty">{children}</p>;
}

export function Section({ title, id, children }: { title: string; id?: string; children: ReactNode }) {
  return (
    <section className="wg-section" id={id} aria-label={title}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/** Label and value pairs. `large` is for the few headline numbers of a page. */
export function Facts({ items, large = false }: { items: readonly (readonly [label: string, value: ReactNode])[]; large?: boolean }) {
  return (
    <dl className="wg-facts" data-large={large || undefined}>
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value ?? <Unavailable />}</dd>
        </div>
      ))}
    </dl>
  );
}
