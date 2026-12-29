import type { OrgHmacKeyrings } from '@waggle/contracts/env';
import {
  type EdgeBindingKvValue, EdgeBindingKvValueSchema, type EdgeHostKvValue, EdgeHostKvValueSchema, kvBindingKey, kvHostKey, kvProgramStateKey,
  type ProgramStateKvValue, ProgramStateKvValueSchema,
} from '@waggle/contracts/kv';
import golden from '../../../infra/fixtures/golden/ref-vectors.json';

export { golden };

export const HOSTNAME = 'go.example.invalid';
export const ORG_ID = golden.org_id;
export const OTHER_ORG_ID = '01940000-0000-7000-8000-000000000002';
export const PROGRAM_ID = '01940000-0000-7000-8000-000000000010';
export const HOST_ID = '01940000-0000-7000-8000-000000000020';
export const PLACEMENT_ID = '01940000-0000-7000-8000-000000000030';
export const REF7 = golden.ref7;
export const LANDING = 'https://www.example.invalid/apply';

const vector = (name: string) => {
  const found = golden.vectors.find((entry) => entry.name === name);
  if (!found) throw new Error(`no golden vector ${name}`);
  return found.signed_ref;
};
export const V1_EDGE = vector('V1_EDGE');
export const V2_NURTURE = vector('V2_NURTURE');
export const V3_ORIGIN = vector('V3_ORIGIN');
export const BAD_PAD = golden.rejections.find((entry) => entry.name === 'BAD_PAD')?.signed_ref ?? '';

/** One hour after the golden vectors were minted. */
export const GOLDEN_NOW_MS = (golden.ts_unix + 3600) * 1000;

type KeyEntry = OrgHmacKeyrings[string]['keys'][string];
const keyB64 = (hex: string) => Buffer.from(hex, 'hex').toString('base64');

export function edgeKeyrings(entry: Partial<KeyEntry> = {}, orgId = ORG_ID): string {
  const key: KeyEntry = { key_b64: keyB64(golden.test_edge_key_hex), valid_from: '2026-01-01T00:00:00Z', verify_until: null, ...entry };
  return JSON.stringify({ [orgId]: { active_kid: golden.kid, keys: { [String(golden.kid)]: key } } });
}

export const hostValue = (over: Partial<EdgeHostKvValue> = {}): EdgeHostKvValue =>
  EdgeHostKvValueSchema.parse({ v: 1, host_id: HOST_ID, org_id: null, status: 'active', ...over });

export const scheduleTo = (url: string): EdgeBindingKvValue['schedule'] => ({
  pre_open: { destination_url: url }, open: { destination_url: url }, closed: { destination_url: url }, event_live: { destination_url: url }, post_event: { destination_url: url },
});

export const bindingValue = (over: Partial<EdgeBindingKvValue> = {}): EdgeBindingKvValue =>
  EdgeBindingKvValueSchema.parse({
    v: 1, org_id: ORG_ID, program_id: PROGRAM_ID, placement_ref_id: PLACEMENT_ID, ref_code: REF7, is_nurture: false, status: 'active', retired_at: null, fallback_url: null,
    schedule: scheduleTo(LANDING), ...over,
  });

export const retiredValue = (over: Partial<EdgeBindingKvValue> = {}) => bindingValue({ status: 'retired', retired_at: '2026-10-01T00:00:00Z', ...over });

export const stateValue = (over: Partial<ProgramStateKvValue> = {}): ProgramStateKvValue =>
  ProgramStateKvValueSchema.parse({ v: 1, state: 'open', fallback_url: null, updated_at: '2026-10-01T00:00:00Z', ...over });

export const HOST_KEY = kvHostKey(HOSTNAME);
export const BINDING_KEY = kvBindingKey(HOST_ID, REF7);
export const STATE_KEY = kvProgramStateKey(PROGRAM_ID);

export const linkEntries = (binding = bindingValue(), state = stateValue(), host = hostValue()): Map<string, string> => new Map([
  [HOST_KEY, JSON.stringify(host)], [BINDING_KEY, JSON.stringify(binding)], [STATE_KEY, JSON.stringify(state)],
]);
