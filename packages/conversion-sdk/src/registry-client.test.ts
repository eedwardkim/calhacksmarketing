import type { RegistrySnapshotBody, SignedRegistrySnapshot } from '@waggle/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createRegistryClient, RegistrySnapshotError, type RegistrySnapshotErrorCode, type RegistryWarning, verifyRegistrySnapshot,
} from './registry-client';
import {
  createSnapshotSigner, keyEntry, ORG_ID, OTHER_ORG_ID, PLACEMENT_ID, programConfig, snapshotBody,
} from './testing/fixtures';

const ISSUED = '2026-10-01T12:00:00Z';
const NOW = new Date(Date.parse(ISSUED) + 1000);
const API_KEY = 'registry-key-for-tests';
const active = { ref_code: '7K3QXMT', placement_ref_id: PLACEMENT_ID, is_nurture: false, version: 2 };
const signer = await createSnapshotSigner();
const signed = await signer.sign(snapshotBody({ active: [active], edge_verify_keys: [{ kid: 1, ...keyEntry() }] }));

function errorCode(input: unknown, publicKeys = signer.publicKeys, now = NOW): RegistrySnapshotErrorCode | undefined {
  try {
    verifyRegistrySnapshot(input, { orgId: ORG_ID, programKey: 'spring-launch', publicKeys, now });
  } catch (error) {
    expect(error).toBeInstanceOf(RegistrySnapshotError);
    return (error as RegistrySnapshotError).code;
  }
  return undefined;
}

describe('verifyRegistrySnapshot', () => {
  it('accepts a signature made by another implementation over the sorted JSON', () => {
    expect(verifyRegistrySnapshot(signed, { orgId: ORG_ID.toUpperCase(), programKey: 'spring-launch', publicKeys: signer.publicKeys, now: NOW })).toEqual(signed);
  });

  it('does not depend on the member order or the base64 spelling on the wire', () => {
    const reordered = Object.fromEntries(Object.entries(signed).reverse());
    expect(errorCode(JSON.parse(JSON.stringify(reordered)))).toBeUndefined();
    const standard = `${signed.signature.replace(/-/g, '+').replace(/_/g, '/')}==`;
    expect(errorCode({ ...signed, signature: standard })).toBeUndefined();
  });

  it.each<[string, Partial<SignedRegistrySnapshot>]>([
    ['the version', { snapshot_version: 8 }],
    ['the issue time', { issued_at: '2026-10-01T12:00:01Z' }],
    ['an active entry', { active: [{ ...active, is_nurture: true }] }],
    ['a removed active entry', { active: [] }],
    ['an added retirement', { retired: [{ ref_code: '7K3QXMT', placement_ref_id: PLACEMENT_ID, retired_at: ISSUED }] }],
    ['an edge key', { edge_verify_keys: [{ kid: 1, ...keyEntry() }] }],
    ['the signature', { signature: `${signed.signature.startsWith('A') ? 'B' : 'A'}${signed.signature.slice(1)}` }],
  ])('rejects a change to %s', (_name, change) => {
    expect(errorCode({ ...signed, ...change })).toBe('bad_signature');
  });

  it('rejects a genuine snapshot of another tenant or program', async () => {
    expect(errorCode(await signer.sign(snapshotBody({ org_id: OTHER_ORG_ID })))).toBe('wrong_org');
    expect(errorCode(await signer.sign(snapshotBody({ program_key: 'autumn-launch' })))).toBe('wrong_program');
  });

  it('rejects a signing key that is unknown, expired or not ours', async () => {
    expect(errorCode(await signer.sign(snapshotBody({ signing_kid: 2 })))).toBe('unknown_signing_key');
    const expired = { ...signer.publicKeys.keys['1']!, verify_until: NOW.toISOString() };
    expect(errorCode(signed, { active_kid: 1, keys: { '1': expired } })).toBe('unknown_signing_key');
    expect(errorCode(signed, (await createSnapshotSigner()).publicKeys)).toBe('bad_signature');
  });

  it('rejects anything outside the schema, such as remote cookie settings', () => {
    for (const input of [null, 'text', {}, { ...signed, signature: 'short' }, { ...signed, cookie_mode: 'on' }]) {
      expect(errorCode(input)).toBe('invalid_schema');
    }
  });
});

describe('createRegistryClient', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Answers one request per queued reply and records what was asked. */
  function harness() {
    let now = NOW;
    const replies: (() => Response | Promise<Response>)[] = [];
    const requests: { url: string; init: RequestInit }[] = [];
    const warnings: RegistryWarning[] = [];
    const client = createRegistryClient({
      baseUrl: 'https://core.example/',
      apiKey: API_KEY,
      config: programConfig(),
      publicKeys: signer.publicKeys,
      now: () => now,
      onWarning: (warning) => warnings.push(warning),
      fetch: async (url, init) => {
        requests.push({ url: String(url), init: init ?? {} });
        return replies.shift()!();
      },
    });
    return {
      client, requests, warnings,
      setAge(seconds: number) { now = new Date(Date.parse(ISSUED) + seconds * 1000); },
      refreshWith(response: Response | Error) {
        replies.push(() => (response instanceof Error ? Promise.reject(response) : response));
        return client.refresh();
      },
    };
  }

  const ok = (snapshot: unknown, etag = '"v7"') => new Response(JSON.stringify(snapshot), { status: 200, headers: { ETag: etag } });
  const notModified = () => new Response(null, { status: 304 });
  const signedBody = (overrides: Partial<RegistrySnapshotBody>) => signer.sign(snapshotBody(overrides));

  it('has no snapshot before the first refresh', () => {
    const { client, requests } = harness();
    expect(client.current()).toBeNull();
    expect(requests).toEqual([]);
  });

  it('asks for its program with the bearer key and never follows a redirect', async () => {
    const { client, requests, refreshWith, warnings } = harness();
    expect(await refreshWith(ok(signed))).toBe('updated');
    expect(requests[0]?.url).toBe('https://core.example/v1/registry/spring-launch');
    expect(requests[0]?.init).toMatchObject({ redirect: 'error', cache: 'no-store', signal: expect.any(AbortSignal) });
    const headers = new Headers(requests[0]?.init.headers);
    expect(headers.get('Authorization')).toBe(`Bearer ${API_KEY}`);
    expect(headers.has('If-None-Match')).toBe(false);
    expect(client.current()?.snapshot).toEqual(signed);
    expect(client.current()?.active.get('7K3QXMT')).toEqual(active);
    expect(warnings).toEqual([]);
  });

  it('keeps the snapshot on 304 and counts it as confirmed again', async () => {
    const { client, requests, refreshWith, setAge, warnings } = harness();
    await refreshWith(ok(signed));
    setAge(1000);
    expect(client.current()?.ageSeconds(new Date(Date.parse(ISSUED) + 1000 * 1000))).toBe(1000);
    expect(await refreshWith(notModified())).toBe('not_modified');
    expect(new Headers(requests[1]?.init.headers).get('If-None-Match')).toBe('"v7"');
    expect(client.current()?.snapshot).toEqual(signed);
    expect(client.current()?.active.has('7K3QXMT')).toBe(true);
    expect(client.current()?.ageSeconds(new Date(Date.parse(ISSUED) + 1005 * 1000))).toBe(5);
    expect(warnings).toEqual([]);
  });

  it('measures age from the issue time, but never from the future', async () => {
    const { client, refreshWith, setAge } = harness();
    setAge(500);
    await refreshWith(ok(signed));
    expect(client.current()?.ageSeconds(new Date(Date.parse(ISSUED) + 500 * 1000))).toBe(500);
    await refreshWith(ok(await signedBody({ issued_at: '2027-10-01T12:00:00Z' })));
    expect(client.current()?.ageSeconds(new Date(Date.parse(ISSUED) + 600 * 1000))).toBe(100);
  });

  it('keeps the last good snapshot through every kind of failure', async () => {
    const { client, refreshWith, warnings } = harness();
    await refreshWith(ok(signed));
    const good = client.current();
    const failures: (Response | Error)[] = [
      new TypeError('network'),
      new Response('nope', { status: 401 }),
      new Response('{', { status: 200 }),
      ok({ ...signed, snapshot_version: 9 }),
      ok(await signedBody({ snapshot_version: 9, org_id: OTHER_ORG_ID })),
      ok(await signedBody({ snapshot_version: 9, program_key: 'autumn-launch' })),
      ok(await (await createSnapshotSigner()).sign(snapshotBody({ snapshot_version: 9 }))),
    ];
    for (const failure of failures) {
      expect(await refreshWith(failure)).toBe('failed');
      expect(client.current()).toBe(good);
    }
    expect(warnings).toEqual(failures.map(() => 'refresh_failed'));
  });

  it('refuses to go back to an older version but takes the same or a newer one', async () => {
    const { client, refreshWith } = harness();
    await refreshWith(ok(signed));
    expect(await refreshWith(ok(await signedBody({ snapshot_version: 6 }), '"v6"'))).toBe('failed');
    expect(client.current()?.snapshot.snapshot_version).toBe(7);
    expect(await refreshWith(ok(await signedBody({ snapshot_version: 7, issued_at: '2026-10-01T12:00:01Z' })))).toBe('updated');
    expect(await refreshWith(ok(await signedBody({ snapshot_version: 8 })))).toBe('updated');
    expect(client.current()?.snapshot.snapshot_version).toBe(8);
  });

  it('keeps the old ETag when it refuses a response', async () => {
    const { requests, refreshWith } = harness();
    await refreshWith(ok(signed));
    await refreshWith(ok(await signedBody({ snapshot_version: 6 }), '"v6"'));
    await refreshWith(notModified());
    expect(new Headers(requests[2]?.init.headers).get('If-None-Match')).toBe('"v7"');
  });

  it('fails on a 304 when it holds nothing', async () => {
    const { client, refreshWith } = harness();
    expect(await refreshWith(notModified())).toBe('failed');
    expect(client.current()).toBeNull();
  });

  it.each<[number, RegistryWarning[]]>([
    [900, []],
    [901, ['stale_snapshot']],
    [3600, ['stale_snapshot']],
    [3601, ['bare_cutoff']],
    [86_400, ['bare_cutoff']],
    [86_401, ['signed_cutoff']],
  ])('at an age of %i s warns %j', async (age, expected) => {
    const { refreshWith, setAge, warnings } = harness();
    await refreshWith(ok(signed));
    setAge(age);
    await refreshWith(new TypeError('network'));
    expect(warnings).toEqual(['refresh_failed', ...expected]);
  });

  it('treats a missing snapshot as past every cutoff', async () => {
    const { refreshWith, warnings } = harness();
    await refreshWith(new TypeError('network'));
    expect(warnings).toEqual(['refresh_failed', 'signed_cutoff']);
  });

  it('gives up when the timeout fires', async () => {
    const timeout = new AbortController();
    const spy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
    const client = createRegistryClient({
      baseUrl: 'https://core.example', apiKey: API_KEY, config: programConfig(), publicKeys: signer.publicKeys, now: () => NOW,
      fetch: (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    });
    const refresh = client.refresh();
    timeout.abort();
    expect(await refresh).toBe('failed');
    expect(spy).toHaveBeenCalledWith(10_000);
  });

  it('shares one request between overlapping refreshes', async () => {
    const { client, requests, refreshWith } = harness();
    const results = await Promise.all([refreshWith(ok(signed)), client.refresh()]);
    expect(results).toEqual(['updated', 'updated']);
    expect(requests).toHaveLength(1);
    expect(await refreshWith(notModified())).toBe('not_modified');
  });
});
