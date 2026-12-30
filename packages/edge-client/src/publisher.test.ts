import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { PROGRAM_STATES } from '@waggle/contracts/enums';
import type { EdgeBindingKvValue, EdgeHostKvValue, ProgramStateKvValue } from '@waggle/contracts/kv';
import { describe, expect, it, vi } from 'vitest';
import { createEdgePublisherPort } from './index';

const HOST_ID = randomUUID();
const PROGRAM_ID = randomUUID();
const ORIGIN = 'https://origin.example.invalid';
const REF = '7K3QXMT';

const env = {
  CLOUDFLARE_ACCOUNT_ID: `acc/${randomUUID()}`,
  CLOUDFLARE_API_TOKEN: `token-${randomUUID()}`,
  CLOUDFLARE_KV_NAMESPACE_ID: `ns?${randomUUID()}`,
};
const ACCOUNT_URL = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}`;
const NAMESPACE_URL = `${ACCOUNT_URL}/storage/kv/namespaces/${encodeURIComponent(env.CLOUDFLARE_KV_NAMESPACE_ID)}/values/`;

type Answer = () => Response | Promise<Response>;
const status = (code: number): Answer => () => new Response(JSON.stringify({ success: false, errors: [{ message: 'synthetic refusal' }] }), { status: code });
const networkFailure: Answer = () => Promise.reject(new TypeError(`fetch failed for ${NAMESPACE_URL} with ${env.CLOUDFLARE_API_TOKEN}`));

/** A KV namespace behind the REST API. The first requests get the answers of `script`, if there are any. */
function setup(stored: Record<string, unknown> = {}, script: Answer[] = []) {
  const kv = new Map(Object.entries(stored).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]));
  const requests: { url: string; init: RequestInit }[] = [];
  const sleeps: number[] = [];
  const port = createEdgePublisherPort({
    env,
    fetch: async (url, init = {}) => {
      requests.push({ url: String(url), init });
      const scripted = script.shift();
      if (scripted) return scripted();
      const key = decodeURIComponent(String(url).slice(NAMESPACE_URL.length));
      if (init.method === 'PUT') {
        kv.set(key, String(init.body));
        return Response.json({ success: true, errors: [], messages: [], result: {} });
      }
      const value = kv.get(key);
      return value === undefined ? status(404)() : new Response(value);
    },
    sleep: async (ms) => sleeps.push(ms),
  });
  const read = (key: string): unknown => JSON.parse(kv.get(key) ?? 'null');
  return { port, kv, read, requests, sleeps, methods: () => requests.map(({ init }) => init.method) };
}

const schedule = (url = `${ORIGIN}/apply`) =>
  Object.fromEntries(PROGRAM_STATES.map((state) => [state, { destination_url: url }])) as EdgeBindingKvValue['schedule'];
const binding = (overrides: Partial<EdgeBindingKvValue> = {}): EdgeBindingKvValue => ({
  v: 3, org_id: randomUUID(), program_id: PROGRAM_ID, placement_ref_id: randomUUID(), ref_code: REF, is_nurture: false, status: 'active', retired_at: null,
  fallback_url: null, schedule: schedule(), ...overrides,
});
const hostValue = (overrides: Partial<EdgeHostKvValue> = {}): EdgeHostKvValue => ({ v: 1000, host_id: HOST_ID, org_id: null, status: 'active', ...overrides });
const stateValue = (overrides: Partial<ProgramStateKvValue> = {}): ProgramStateKvValue => ({
  v: 1000, state: 'open', fallback_url: null, updated_at: '2027-01-01T00:00:00.000Z', ...overrides,
});

const BINDING_KEY = `b:${HOST_ID}:${REF}`;
const HOST_KEY = 'h:go.example.invalid';
const STATE_KEY = `ps:${PROGRAM_ID}`;

describe('the request', () => {
  it('reads the entry first and then stores the JSON, with the token only in its header', async () => {
    const { port, requests, read } = setup();
    const value = binding();
    expect(await port.publishBinding(value, HOST_ID, REF)).toEqual({ written: true });

    const url = `${NAMESPACE_URL}b%3A${HOST_ID}%3A${REF}`;
    const common = { redirect: 'error', cache: 'no-store', signal: expect.any(AbortSignal) };
    const Authorization = `Bearer ${env.CLOUDFLARE_API_TOKEN}`;
    expect(requests).toEqual([
      { url, init: { ...common, method: 'GET', headers: { Authorization }, body: null } },
      { url, init: { ...common, method: 'PUT', headers: { Authorization, 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify(value) } },
    ]);
    expect(read(BINDING_KEY)).toEqual(value);
  });

  it('encodes the account, the namespace and the key', async () => {
    const { port, requests, read } = setup();
    await port.publishBinding(binding(), HOST_ID.toUpperCase(), 'summit-co/launch');
    expect(new URL(requests[0]?.url ?? '').search).toBe('');
    expect(requests[0]?.url).toBe(`${NAMESPACE_URL}b%3A${HOST_ID}%3Asummit-co%2Flaunch`);
    expect(read(`b:${HOST_ID}:summit-co/launch`)).toMatchObject({ v: 3 });
  });

  it('gives up on an answer after ten seconds', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await setup().port.publishHostMapping('go.example.invalid', hostValue());
    expect(timeout.mock.calls).toEqual([[10_000], [10_000]]);
    timeout.mockRestore();
  });

  it('stores hosts and program states under their own keys', async () => {
    const { port, read } = setup();
    expect(await port.publishHostMapping('GO.example.invalid.', hostValue())).toEqual({ written: true });
    expect(await port.publishProgramState(PROGRAM_ID.toUpperCase(), stateValue())).toEqual({ written: true });
    expect(read(HOST_KEY)).toEqual(hostValue());
    expect(read(STATE_KEY)).toEqual(stateValue());
  });
});

/** The same three writes for every rule that they share; `v` is the only thing that differs between two calls. */
const WRITES = [
  ['a binding', BINDING_KEY, (port: Port, v: number) => port.publishBinding({ ...BINDING, v }, HOST_ID, REF), (v: number) => ({ ...BINDING, v, is_nurture: true })],
  ['a host', HOST_KEY, (port: Port, v: number) => port.publishHostMapping('go.example.invalid', hostValue({ v })), (v: number) => hostValue({ v, status: 'pending' })],
  ['a program state', STATE_KEY, (port: Port, v: number) => port.publishProgramState(PROGRAM_ID, stateValue({ v })), (v: number) => stateValue({ v, state: 'closed' })],
] as const;
type Port = ReturnType<typeof createEdgePublisherPort>;
const BINDING = binding();

describe.each(WRITES)('%s', (_, key, publish, different) => {
  it.each([[6, false], [5, false], [4, true]])('that is stored with version %i is replaced by version 5: %s', async (stored, written) => {
    const { port, read, methods } = setup({ [key]: different(stored) });
    expect(await publish(port, 5)).toEqual({ written });
    expect(methods()).toEqual(written ? ['GET', 'PUT'] : ['GET']);
    expect(read(key)).toMatchObject({ v: written ? 5 : stored });
  });

  it.each(['', 'not json', '{"v":', 'null', '[]', '"7"', '{}', '{"v":"9"}', '{"v":-1}', '{"v":9.5}', '{"v":null}'])('replaces a broken entry: %s', async (stored) => {
    const { port, read } = setup({ [key]: stored });
    expect(await publish(port, 5)).toEqual({ written: true });
    expect(read(key)).toMatchObject({ v: 5 });
  });

  it('respects the version of an entry that is otherwise broken', async () => {
    const { port, methods } = setup({ [key]: '{"v":9}' });
    expect(await publish(port, 5)).toEqual({ written: false });
    expect(methods()).toEqual(['GET']);
  });

  it('is refused when it does not match its contract, without a request', async () => {
    const { port, requests } = setup();
    await expect(publish(port, -1)).rejects.toMatchObject({ code: 'invalid_value' });
    expect(requests).toEqual([]);
  });
});

describe('an entry that only differs in its version', () => {
  it('is not written again for a host or a program state, whose version is just the time', async () => {
    const { port, methods, read } = setup({ [HOST_KEY]: hostValue(), [STATE_KEY]: stateValue() });
    expect(await port.publishHostMapping('go.example.invalid', hostValue({ v: 2000 }))).toEqual({ written: false });
    expect(await port.publishProgramState(PROGRAM_ID, stateValue({ v: 2000, updated_at: '2027-01-01T00:00:01.000Z' }))).toEqual({ written: false });
    expect(methods()).toEqual(['GET', 'GET']);
    expect(read(STATE_KEY)).toEqual(stateValue());
  });

  it('is written for a binding, whose version comes from the database', async () => {
    const { port, read } = setup({ [BINDING_KEY]: BINDING });
    expect(await port.publishBinding({ ...BINDING, v: 4 }, HOST_ID, REF)).toEqual({ written: true });
    expect(read(BINDING_KEY)).toEqual({ ...BINDING, v: 4 });
  });

  it('is written when the stored host or state has a field that the contract does not know', async () => {
    const { port, read } = setup({ [HOST_KEY]: { ...hostValue(), extra: 1 }, [STATE_KEY]: { ...stateValue(), extra: 1 } });
    expect(await port.publishHostMapping('go.example.invalid', hostValue({ v: 2000 }))).toEqual({ written: true });
    expect(await port.publishProgramState(PROGRAM_ID, stateValue({ v: 2000 }))).toEqual({ written: true });
    expect(read(HOST_KEY)).toEqual(hostValue({ v: 2000 }));
  });
});

describe('a value that must not reach the edge', () => {
  const UNSAFE = [
    'http://origin.example.invalid/apply', 'https://user@example.invalid/', 'https://origin.example.invalid:8443/', `${ORIGIN}/apply?next=/r/x`,
    `${ORIGIN}/apply?%6eext=/r/x`, `${ORIGIN}/apply?next`, `${ORIGIN}/apply#top`, 'https://10.0.0.1/', 'https://[::1]/', 'https://localhost/', 'not a url', '',
  ];

  it.each(UNSAFE)('is refused with zero requests: %s', async (url) => {
    const { port, requests } = setup();
    for (const state of PROGRAM_STATES) {
      const value = binding({ schedule: { ...schedule(), [state]: { destination_url: url } } });
      await expect(port.publishBinding(value, HOST_ID, REF)).rejects.toMatchObject({ name: 'EdgePublishError', code: 'unsafe_url' });
    }
    await expect(port.publishBinding(binding({ fallback_url: url }), HOST_ID, REF)).rejects.toMatchObject({ code: 'unsafe_url' });
    await expect(port.publishProgramState(PROGRAM_ID, stateValue({ fallback_url: url }))).rejects.toMatchObject({ code: 'unsafe_url' });
    expect(requests).toEqual([]);
  });

  it('applies to a retired binding as well', async () => {
    const { port, requests } = setup();
    const value = binding({ status: 'retired', retired_at: '2027-01-01T00:00:00Z', fallback_url: `${ORIGIN}/?next=x` });
    await expect(port.publishBinding(value, HOST_ID, REF)).rejects.toMatchObject({ code: 'unsafe_url' });
    expect(requests).toEqual([]);
  });

  it('accepts a safe fallback', async () => {
    const { port, read } = setup();
    await port.publishBinding(binding({ fallback_url: `${ORIGIN}/closed` }), HOST_ID, REF);
    await port.publishProgramState(PROGRAM_ID, stateValue({ fallback_url: `${ORIGIN}/closed` }));
    expect(read(BINDING_KEY)).toMatchObject({ fallback_url: `${ORIGIN}/closed` });
    expect(read(STATE_KEY)).toMatchObject({ fallback_url: `${ORIGIN}/closed` });
  });

  it.each([
    ['an incomplete schedule', { schedule: { open: { destination_url: ORIGIN } } }],
    ['an unknown field', { extra: true }],
    ['a wrong type next to an unsafe URL', { is_nurture: 'no', fallback_url: 'http://origin.example.invalid/' }],
  ])('is refused as invalid_value for %s', async (_, overrides) => {
    const { port, requests } = setup();
    await expect(port.publishBinding({ ...binding(), ...overrides } as EdgeBindingKvValue, HOST_ID, REF)).rejects.toMatchObject({ code: 'invalid_value' });
    expect(requests).toEqual([]);
  });

  it.each([
    ['another valid ref7', REF, '4M9TZCY'],
    ['a ref7 in lower case', REF, REF.toLowerCase()],
    ['an alias that reads like a ref7', REF, 'tickets'],
    ['an alias that folds into a ref7', REF, 'million'],
    ['a reserved segment', REF, 'admin/launch'],
    ['an alias in upper case', REF, 'Launch'],
    ['three segments', REF, 'a/b/c'],
    ['a ref_code with a wrong check character', '7K3QXMV', 'launch'],
    ['a ref_code with a wrong check character as its own code', '7K3QXMV', '7K3QXMV'],
  ])('is refused as invalid_code for %s', async (_, ref_code, code) => {
    const { port, requests } = setup();
    await expect(port.publishBinding(binding({ ref_code }), HOST_ID, code)).rejects.toMatchObject({ code: 'invalid_code' });
    expect(requests).toEqual([]);
  });

  it.each(['go.example.invalid/path', 'go.example.invalid:443', 'a..b', ''])('is refused for the hostname %j', async (hostname) => {
    const { port, requests } = setup();
    await expect(port.publishHostMapping(hostname, hostValue())).rejects.toMatchObject({ code: 'invalid_value' });
    expect(requests).toEqual([]);
  });
});

describe('a failing API', () => {
  const UNAVAILABLE = { name: 'EdgePublishError', code: 'edge_unavailable' };
  const publish = (port: Port) => port.publishBinding(BINDING, HOST_ID, REF);
  const ok: Answer = () => Response.json({ success: true });

  it.each<[string, Answer]>([['429', status(429)], ['500', status(500)], ['503', status(503)], ['a network error', networkFailure]])(
    'gets two more chances after %s, for the read and for the write', async (_, failure) => {
      const read = setup({}, [failure, failure]);
      expect(await publish(read.port)).toEqual({ written: true });
      expect([read.methods(), read.sleeps]).toEqual([['GET', 'GET', 'GET', 'PUT'], [300, 1200]]);

      const write = setup({}, [status(404), failure, failure]);
      expect(await publish(write.port)).toEqual({ written: true });
      expect([write.methods(), write.sleeps]).toEqual([['GET', 'PUT', 'PUT', 'PUT'], [300, 1200]]);

      const hopeless = setup({}, [failure, failure, failure, ok]);
      await expect(publish(hopeless.port)).rejects.toMatchObject(UNAVAILABLE);
      expect([hopeless.methods(), hopeless.sleeps]).toEqual([['GET', 'GET', 'GET'], [300, 1200]]);
    },
  );

  it('retries an answer whose body breaks off', async () => {
    const broken: Answer = () => new Response(new ReadableStream({ pull: (controller) => controller.error(new Error('synthetic reset')) }));
    const { port, methods } = setup({}, [status(404), broken]);
    expect(await publish(port)).toEqual({ written: true });
    expect(methods()).toEqual(['GET', 'PUT', 'PUT']);
  });

  it.each([400, 401, 403])('is not asked again after %i', async (code) => {
    const { port, methods, sleeps } = setup({}, [status(code)]);
    await expect(publish(port)).rejects.toMatchObject(UNAVAILABLE);
    expect([methods(), sleeps]).toEqual([['GET'], []]);
  });

  it('is not asked again after a 404 to a write, which means that the namespace is missing', async () => {
    const { port, methods } = setup({}, [status(404), status(404)]);
    await expect(publish(port)).rejects.toMatchObject(UNAVAILABLE);
    expect(methods()).toEqual(['GET', 'PUT']);
  });

  it.each(['{"success":false}', '{"success":"true"}', '{}', '', 'ok'])('that answers 200 without success has not stored anything: %s', async (body) => {
    const { port } = setup({}, [status(404), () => new Response(body)]);
    await expect(publish(port)).rejects.toMatchObject(UNAVAILABLE);
  });

  it('is reported and logged without the token, the ids, the URL or the value', async () => {
    const log = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
    const failures = [networkFailure, status(401), status(500)].map((answer) => setup({}, [answer, answer, answer]).port);
    const errors = await Promise.all([
      ...failures.map((port) => publish(port).catch((error: unknown) => error)),
      setup().port.publishBinding(binding({ fallback_url: `${ORIGIN}/?next=${env.CLOUDFLARE_API_TOKEN}` }), HOST_ID, REF).catch((error: unknown) => error),
    ]);
    const secrets = [...Object.values(env), ...Object.values(env).map(encodeURIComponent), 'api.cloudflare.com', BINDING.org_id, HOST_ID, ORIGIN, REF];
    for (const error of errors) {
      expect(error).toMatchObject({ name: 'EdgePublishError' });
      expect(error).not.toHaveProperty('cause');
      const text = `${inspect(error, { depth: null, showHidden: true })}${(error as Error).stack}${JSON.stringify(error)}`;
      for (const secret of secrets) expect(text).not.toContain(secret);
    }
    for (const spy of log) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });
});
