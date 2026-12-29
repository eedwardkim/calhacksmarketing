import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { config, middleware } from './middleware';

const BASE = 'https://app.example.invalid';
const run = (path: string, init?: { method?: string; headers?: Record<string, string> }) => middleware(new NextRequest(`${BASE}${path}`, init));

describe('next= in the raw query', () => {
  it.each([
    ['/x?next=%2Fprograms%2F1', null],
    ['/x?next=%2Fx%E0%A4%A&tab=1', '/x?tab=1'],
    ['/x?next=%252F%252Fevil.example.invalid', '/x'], // decoded once it does not start with "/"
    ['/x?next=%2F%2Fevil.example.invalid', '/x'],
    ['/x?next', '/x'],
    ['/x?tab=%zz', null],
  ])('%s redirects to %s', (path, location) => {
    const response = run(path);
    expect(response.headers.get('location')).toBe(location === null ? null : `${BASE}${location}`);
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('never redirects a POST, which would lose its body', () => {
    expect(run('/x?next=%2F%2Fevil.example.invalid', { method: 'POST' }).status).toBe(200);
  });
});

describe('prefetch marker', () => {
  // NextResponse.next({ request }) reports the headers it forwards under this prefix.
  const forwarded = (init: { method?: string; headers?: Record<string, string> }) => run('/x', init).headers.get('x-middleware-request-x-waggle-prefetch');

  it.each([
    [{ method: 'HEAD' }], [{ headers: { 'Sec-Purpose': 'prefetch;prerender' } }], [{ headers: { Purpose: 'prefetch' } }],
    [{ headers: { 'X-Purpose': 'preview' } }], [{ headers: { 'X-Moz': 'prefetch' } }], [{ headers: { 'Next-Router-Prefetch': '1' } }],
  ])('is set for %j', (init) => {
    expect(forwarded(init)).toBe('1');
  });

  it('is not set for a normal navigation and cannot be forged', () => {
    expect(forwarded({})).toBeNull();
    expect(forwarded({ headers: { 'X-Waggle-Prefetch': '1' } })).toBeNull();
  });
});

describe('caching and matcher', () => {
  it('forbids storing pages that carry a ref or need a session', () => {
    expect(run('/x?ref=7K3QXMT').headers.get('cache-control')).toBe('no-store');
    expect(run('/programs/1/links').headers.get('cache-control')).toBe('no-store');
    expect(run('/privacy').headers.get('cache-control')).toBeNull();
  });

  it('skips the wire API, route handlers, and static files', () => {
    const matches = (path: string) => new RegExp(`^${config.matcher[0]}$`).test(path);
    for (const path of ['/v1/ingest/events', '/api/health', '/_next/static/a.js', '/favicon.ico', '/logo.svg']) expect(matches(path), path).toBe(false);
    for (const path of ['/', '/programs/1/links', '/settings', '/v1x']) expect(matches(path), path).toBe(true);
  });
});
