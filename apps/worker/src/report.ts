const CLASS = /^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * A short class for logs and status columns. Messages are never used: those of the database and of the
 * storage SDKs quote values and keys.
 */
export function errorClassOf(error: unknown): string {
  if (typeof error !== 'object' || error === null) return 'unknown';
  const { code, name } = error as { code?: unknown; name?: unknown };
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return `pg_${code}`;
  if (typeof code === 'string' && CLASS.test(code)) return code;
  return typeof name === 'string' && CLASS.test(name) ? name : 'unknown';
}

/** What graphile-worker stores as last_error and prints. It carries the class of the original and nothing else. */
export class JobError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'JobError';
    this.stack = `JobError: ${code}`;
  }
}

/** For a person to look at. The monitoring rule matches on the prefix. */
export function alert(event: string, details: Record<string, string | number | boolean | null> = {}): void {
  console.error(`[worker] ALERT ${event} ${JSON.stringify(details)}`);
}

export function warn(event: string, details: Record<string, string | number | boolean | null> = {}): void {
  console.warn(`[worker] ${event} ${JSON.stringify(details)}`);
}
