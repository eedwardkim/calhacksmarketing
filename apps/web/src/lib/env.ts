import { parseWebEnv, type WebEnv } from '@waggle/contracts/env';

let cached: WebEnv | undefined;

/**
 * Validated on first use rather than at import, so `next build` needs no secrets. Refuses to start when
 * a worker-only secret is present in this process (V3 §8 #1).
 */
export function getWebEnv(): WebEnv {
  cached ??= parseWebEnv(process.env);
  return cached;
}
