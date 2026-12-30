import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';

export interface HttpServer {
  /** `http://localhost:<port>` */
  url: string;
  close(): Promise<void>;
}

/**
 * Serves a Web-standard handler on a free port. The host name is `localhost` and not 127.0.0.1, because the
 * plain-HTTP cookie fallback exists for that name only (V3 §3.3).
 */
export async function serve(handler: (request: Request) => Promise<Response>): Promise<HttpServer> {
  let url = '';

  async function answer(incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
    const response = await handler(toRequest(incoming, url));
    outgoing.statusCode = response.status;
    response.headers.forEach((value, name) => void outgoing.appendHeader(name, value)); // Set-Cookie can repeat
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  }

  const server = createServer((incoming, outgoing) => {
    answer(incoming, outgoing).catch((error: unknown) => {
      // The message can quote a request, and with it a ref or a person.
      console.error('origin simulator: request failed', error instanceof Error ? error.name : 'unknown error');
      if (!outgoing.headersSent) outgoing.writeHead(500);
      outgoing.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, 'localhost', resolve);
  });
  url = `http://localhost:${(server.address() as AddressInfo).port}`;

  return {
    url,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections(); // clients keep idle connections open, and close() waits for them
      }),
  };
}

function toRequest(incoming: IncomingMessage, origin: string): Request {
  const headers = new Headers();
  for (const [name, values] of Object.entries(incoming.headersDistinct)) {
    for (const value of values ?? []) headers.append(name, value);
  }
  const method = incoming.method ?? 'GET';
  const hasBody = method !== 'GET' && method !== 'HEAD';
  // Joined as text: as a relative URL, a path with two leading slashes would name another host.
  return new Request(`${origin}${incoming.url ?? '/'}`, {
    method,
    headers,
    ...(hasBody ? { body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>, duplex: 'half' } : {}),
  });
}
