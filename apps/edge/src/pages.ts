const page = (title: string, advice: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} - Waggle</title>
<style>
body { margin: 0; min-height: 100vh; display: grid; place-content: center; padding: 24px; box-sizing: border-box; background: #0e0e0e; color: #f0f0f0; font: 16px/1.5 Inter, sans-serif; }
h1 { margin: 0 0 8px; font-size: 20px; }
p { margin: 0; color: #a8a8a8; }
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p>${advice}</p>
</main>
</body>
</html>
`;

const NOT_FOUND_PAGE = page('This link is not available', 'Check the address, or ask the person who shared it for a new link.');
const UNAVAILABLE_PAGE = page('This link is not reachable right now', 'Try again in a moment.');

const COMMON_HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
};

const PAGE_HEADERS = {
  ...COMMON_HEADERS,
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
};

/** One answer for every dead end, so a visitor cannot tell an unknown host from an unknown or retired code. */
export function notFound(request: Request): Response {
  return new Response(request.method === 'HEAD' ? null : NOT_FOUND_PAGE, { status: 404, headers: PAGE_HEADERS });
}

export function unavailable(request: Request): Response {
  return new Response(request.method === 'HEAD' ? null : UNAVAILABLE_PAGE, { status: 503, headers: { ...PAGE_HEADERS, 'Retry-After': '5' } });
}

export function redirectTo(url: URL): Response {
  return new Response(null, { status: 302, headers: { ...COMMON_HEADERS, Location: url.href } });
}

const ALLOW = { ...COMMON_HEADERS, Allow: 'GET, HEAD, OPTIONS' };
export const allowedMethods = (): Response => new Response(null, { status: 204, headers: ALLOW });
export const methodNotAllowed = (): Response => new Response(null, { status: 405, headers: ALLOW });
