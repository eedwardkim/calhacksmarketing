import { ApiErrorDtoSchema } from '@waggle/contracts/dtos';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { json, readBody, route, type RouteDeps } from './http';

const EchoSchema = z.strictObject({ label: z.string() });
// readBody is what is under test, and it touches neither dependency.
const APP_ORIGIN = 'https://waggle.example.invalid';
const DEPS = { appOrigin: APP_ORIGIN } as RouteDeps;
const handler = route<RouteDeps, unknown>(DEPS, async (request) => json(await readBody(request, EchoSchema)));

async function send(body: BodyInit | null, headers: Record<string, string> = { 'content-type': 'application/json' }) {
  const init = { method: 'POST', headers, body, duplex: 'half' };
  const response = await handler(new Request('https://waggle.example.invalid/api/test', init), { params: Promise.resolve({}) });
  return { status: response.status, body: (await response.json()) as unknown };
}

const VALID = JSON.stringify({ label: 'Poster' });
const MEBIBYTE = 1_048_576;

describe('where a request comes from', () => {
  const run = vi.fn(async () => json({}));
  const guarded = route<RouteDeps, unknown>(DEPS, run);
  const ask = async (method: string, headers: Record<string, string>) => {
    run.mockClear();
    const response = await guarded(new Request(`${APP_ORIGIN}/api/test`, { method, headers }), { params: Promise.resolve({}) });
    return [response.status, run.mock.calls.length];
  };

  it.each(['POST', 'PATCH', 'PUT', 'DELETE'])('%s is refused before the handler runs unless both headers name the app', async (method) => {
    for (const headers of [
      { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site', origin: APP_ORIGIN }, { origin: 'https://other.example.invalid' },
      { 'sec-fetch-site': 'same-origin', origin: 'https://other.example.invalid' }, { origin: 'null' },
    ]) expect(await ask(method, headers as Record<string, string>)).toEqual([403, 0]);
    for (const headers of [{}, { 'sec-fetch-site': 'same-origin', origin: APP_ORIGIN }]) expect(await ask(method, headers as Record<string, string>)).toEqual([200, 1]);
  });

  it.each(['GET', 'HEAD'])('%s changes nothing, so a link from another site still works', async (method) => {
    expect(await ask(method, { 'sec-fetch-site': 'cross-site' })).toEqual([200, 1]);
  });
});

describe('request bodies', () => {
  it.each(['application/json', 'application/json; charset=utf-8', 'Application/JSON'])('accepts %s', async (type) => {
    expect(await send(VALID, { 'content-type': type })).toEqual({ status: 200, body: { label: 'Poster' } });
  });

  // The first three are the types that a cross-site form can send without a CORS preflight.
  it.each(['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonp', 'text/plain; a=application/json'])(
    'answers 415 to %s', async (type) => {
      expect((await send(VALID, { 'content-type': type })).status).toBe(415);
    },
  );

  it('answers 415 when no content type is given', async () => {
    expect((await send(new TextEncoder().encode(VALID), {})).status).toBe(415);
  });

  it('answers 413 to an oversized body', async () => {
    expect((await send(JSON.stringify({ label: 'x'.repeat(MEBIBYTE) }))).status).toBe(413);
  });

  it('counts bytes itself: an endless stream with a small Content-Length is cut off', async () => {
    let sent = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 16_384;
        controller.enqueue(new Uint8Array(16_384).fill(0x20));
      },
      cancel() {
        cancelled = true;
      },
    });
    expect((await send(endless, { 'content-type': 'application/json', 'content-length': '20' })).status).toBe(413);
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(MEBIBYTE);
  });

  it('decodes a character that is split across two chunks', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ label: 'é' }));
    const middle = bytes.indexOf(0xc3) + 1;
    const chunks = [bytes.slice(0, middle), bytes.slice(middle)];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        chunks.forEach((chunk) => controller.enqueue(chunk));
        controller.close();
      },
    });
    expect(await send(stream)).toEqual({ status: 200, body: { label: 'é' } });
  });

  it.each([
    ['no body', null],
    ['an empty body', ''],
    ['truncated JSON', '{"label":'],
    ['null', 'null'],
    ['an array', '[]'],
    ['a string', '"Poster"'],
    ['a missing field', '{}'],
    ['a wrong type', '{"label":1}'],
    ['an unknown field', '{"label":"Poster","leaky_field":"leaky-value"}'],
  ])('answers 400 to %s and never repeats the input', async (_name, text) => {
    const { status, body } = await send(text);
    expect(status).toBe(400);
    expect(ApiErrorDtoSchema.parse(body).error.message).not.toMatch(/leaky|Poster/);
  });
});
