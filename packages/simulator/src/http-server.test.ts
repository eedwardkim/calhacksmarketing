import { afterEach, describe, expect, it, vi } from 'vitest';
import { type HttpServer, serve } from './http-server';

let server: HttpServer | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await server?.close();
});

describe('serve', () => {
  it('hands over method, URL, headers and body, and returns every cookie', async () => {
    server = await serve(async (request) => {
      const headers = new Headers({ 'X-Seen': `${request.method} ${request.url} ${request.headers.get('X-Test')}` });
      headers.append('Set-Cookie', 'a=1; Path=/');
      headers.append('Set-Cookie', 'b=2; Path=/');
      return new Response(await request.text(), { status: 207, headers });
    });
    const response = await fetch(`${server.url}//a/b?c=%2f`, { method: 'POST', headers: { 'X-Test': 'yes' }, body: 'caf\u00e9' });
    expect(response.status).toBe(207);
    expect(response.headers.get('X-Seen')).toBe(`POST ${server.url}//a/b?c=%2f yes`);
    expect(response.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/']);
    expect(await response.text()).toBe('caf\u00e9');
  });

  it('answers 500 without logging what the error says', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    server = await serve(async () => {
      throw new RangeError('quotes person@example.invalid');
    });
    const response = await fetch(server.url);
    expect([response.status, await response.text()]).toEqual([500, '']);
    expect(log.mock.calls).toEqual([['origin simulator: request failed', 'RangeError']]);
  });
});
