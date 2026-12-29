import { EdgeBatchItemSchema, EdgeBindingKvValueSchema, EdgeHostKvValueSchema, kvBindingKey, kvHostKey, kvProgramStateKey, normalizeBindingCode, ProgramStateKvValueSchema } from '@waggle/contracts/dtos';
import { encodeSignedRef, generateClickId } from '@waggle/contracts/ref-codec';
import { v7 as uuidv7 } from 'uuid';

interface Env {
  REF_KEY_HEX: string;
  REF_KID: string;
  LINKS: { get(key: string, type: 'json'): Promise<unknown> };
  EVENTS: { send(message: unknown): Promise<void> };
  SINK: { fetch(url: string, init: { method: string; body: string }): Promise<Response> };
}

const HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const notFound = () => new Response('This link is not available', { status: 404, headers: HEADERS });

/**
 * Reference for the wrapped flow of V3 §3.2, steps 1 to 3, until L2 ships apps/edge: KV lookups, mint a
 * 0x11 ref, queue one event, and answer 302 straight to the landing URL. Never via /r/.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const host = EdgeHostKvValueSchema.safeParse(await env.LINKS.get(kvHostKey(url.hostname), 'json'));
    if (!host.success || host.data.status !== 'active') return notFound();

    const code = normalizeBindingCode(url.pathname.slice(1));
    const binding = EdgeBindingKvValueSchema.safeParse(await env.LINKS.get(kvBindingKey(host.data.host_id, code), 'json'));
    const now = Date.now();
    const common = {
      event_id: uuidv7(), host_id: host.data.host_id, click_origin: 'edge_redirect', traffic_class: 'human', device_class: 'desktop',
      via_ref: null, carry: false, occurred_at: new Date(now).toISOString(),
    };
    if (!binding.success) {
      // Unknown code on a known host: count it without a tenant and never mint.
      await env.EVENTS.send(EdgeBatchItemSchema.parse({ ...common, org_id: null, program_id: null, placement_ref_id: null, ref_code: code, click_id: null, is_nurture: false, ref_integrity: null, registry_status: 'unverified' }));
      return notFound();
    }
    const { org_id, program_id, placement_ref_id, ref_code, is_nurture, schedule } = binding.data;
    const { state } = ProgramStateKvValueSchema.parse(await env.LINKS.get(kvProgramStateKey(program_id), 'json'));
    const clickId = generateClickId();
    const key = Uint8Array.from(env.REF_KEY_HEX.match(/../g) ?? [], (byte) => parseInt(byte, 16));
    const ref = encodeSignedRef({ orgId: org_id, ref7: ref_code, mintSource: 'edge', kid: Number(env.REF_KID), key, tsUnix: Math.floor(now / 1000), isNurture: is_nurture, clickId });
    await env.EVENTS.send(EdgeBatchItemSchema.parse({ ...common, org_id, program_id, placement_ref_id, ref_code, click_id: clickId, is_nurture, ref_integrity: 'signed_click', registry_status: 'verified' }));
    const location = new URL(schedule[state].destination_url);
    location.searchParams.set('ref', ref);
    return new Response(null, { status: 302, headers: { ...HEADERS, Location: location.toString() } });
  },

  async queue(batch: { messages: { body: unknown }[] }, env: Env): Promise<void> {
    for (const { body } of batch.messages) await env.SINK.fetch('http://sink.invalid/', { method: 'POST', body: JSON.stringify(body) });
  },
};
