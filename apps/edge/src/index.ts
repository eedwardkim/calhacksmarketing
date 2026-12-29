const NOT_FOUND_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Link not available - Waggle</title>
<style>
body { margin: 0; min-height: 100vh; display: grid; place-content: center; padding: 24px; box-sizing: border-box; background: #0e0e0e; color: #f0f0f0; font: 16px/1.5 Inter, sans-serif; }
h1 { margin: 0 0 8px; font-size: 20px; }
p { margin: 0; color: #a8a8a8; }
</style>
</head>
<body>
<main>
<h1>This link is not available</h1>
<p>Check the address, or ask the person who shared it for a new link.</p>
</main>
</body>
</html>
`;

const NOT_FOUND_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
};

/**
 * Until the redirect worker lands (L2), every host counts as unmapped: the branded 404, with no ref
 * minted, no cookie set and no event emitted (V3 §3.2 step 1).
 */
export default {
  fetch(request): Response {
    const body = request.method === 'HEAD' ? null : NOT_FOUND_PAGE;
    return new Response(body, { status: 404, headers: NOT_FOUND_HEADERS });
  },
} satisfies ExportedHandler;
