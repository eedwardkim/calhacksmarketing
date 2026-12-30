// Codes only. Refs, subjects and payload values never reach a log line (V3 §8).
export type WarningCode =
  | 'inline_ref_dropped'
  | 'nurture_mismatch'
  | 'relay_origin_unknown'
  | 'unknown_ref'
  | 'unknown_ref_overflow'
  | 'self_report_redacted'
  | 'job_key_locked'
  | 'data_exception'
  | 'event_failed';

/** Counts warnings over one batch, so a noisy batch produces one line per kind instead of one per event. */
export class Warnings {
  private readonly counts = new Map<string, number>();

  add(code: WarningCode, detail?: string): void {
    const key = detail === undefined ? code : `${code}:${detail}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
  }

  flush(source: 'events' | 'edge'): void {
    for (const [code, count] of this.counts) console.warn(`[ingest] ${source} ${code} count=${count}`);
    this.counts.clear();
  }
}
