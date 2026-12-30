import {
  type EdgeBindingKvValue, EdgeBindingKvValueSchema, type EdgeHostKvValue, EdgeHostKvValueSchema, kvBindingKey, kvHostKey, kvProgramStateKey,
  type ProgramStateKvValue, ProgramStateKvValueSchema,
} from '@waggle/contracts/kv';
import { isValidRef7 } from '@waggle/contracts/ref-codec';
import type { z } from 'zod';

/**
 * The shortest time KV allows. A colo may keep serving an old entry for this long after a write has
 * arrived, and the default of 60 s would use up KILL_SWITCH_SLA_S on its own.
 */
const CACHE_TTL_S = 30;

export async function loadActiveHost(kv: KVNamespace, hostname: string): Promise<EdgeHostKvValue | null> {
  const key = keyOrNull(() => kvHostKey(hostname));
  const host = key === null ? null : await read(kv, key, EdgeHostKvValueSchema);
  return host?.status === 'active' ? host : null;
}

export async function loadBinding(kv: KVNamespace, host: EdgeHostKvValue, code: string): Promise<EdgeBindingKvValue | null> {
  const key = keyOrNull(() => kvBindingKey(host.host_id, code));
  const binding = key === null ? null : await read(kv, key, EdgeBindingKvValueSchema);
  if (binding === null) return null;
  const sameCode = isValidRef7(code) ? code === binding.ref_code : isValidRef7(binding.ref_code);
  const sameOrg = host.org_id === null || host.org_id.toLowerCase() === binding.org_id.toLowerCase();
  if (sameCode && sameOrg) return binding;
  console.error('[edge] a KV binding contradicts its key or its host; ignored');
  return null;
}

export function loadProgramState(kv: KVNamespace, programId: string): Promise<ProgramStateKvValue | null> {
  return read(kv, kvProgramStateKey(programId), ProgramStateKvValueSchema);
}

/** The key helpers throw a RangeError for input that cannot name an entry, such as a path of three segments. */
function keyOrNull(build: () => string): string | null {
  try {
    return build();
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

async function read<T>(kv: KVNamespace, key: string, schema: z.ZodType<T>): Promise<T | null> {
  const text = await kv.get(key, { type: 'text', cacheTtl: CACHE_TTL_S });
  if (text === null) return null;
  const parsed = schema.safeParse(parseJson(text));
  if (parsed.success) return parsed.data;
  console.error(`[edge] a KV entry under ${key.slice(0, key.indexOf(':'))}: does not match its contract; ignored`);
  return null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
