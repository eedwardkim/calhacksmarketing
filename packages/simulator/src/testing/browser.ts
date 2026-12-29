// A minimal browser for tests: it keeps cookies and shows each redirect instead of following it.

export const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

export interface Answer {
  status: number;
  /** Path and query on the same origin, or the full URL elsewhere. */
  location: string | null;
  body: string;
  headers: Headers;
}

export interface BrowserOptions {
  headers?: Record<string, string>;
  /** Cookies that this browser refuses to store. */
  blocks?: RegExp;
}

export function createBrowser(origin: string, { headers = {}, blocks }: BrowserOptions = {}) {
  const jar = new Map<string, string>();

  function store(setCookie: string): void {
    const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(setCookie) ?? [];
    if (/; Max-Age=0(?:;|$)/.test(setCookie)) jar.delete(name);
    else if (!blocks?.test(name)) jar.set(name, value);
  }

  async function send(path: string, init: RequestInit = {}): Promise<Answer> {
    const sent = new Headers({ 'User-Agent': DESKTOP, ...headers });
    if (jar.size > 0) sent.set('Cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '));
    const response = await fetch(new URL(path, origin), { ...init, headers: sent, redirect: 'manual' });
    for (const setCookie of response.headers.getSetCookie()) store(setCookie);
    const location = response.headers.get('Location')?.replace(`${origin}/`, '/') ?? null;
    return { status: response.status, location, body: await response.text(), headers: response.headers };
  }

  function linkIn({ body }: Answer): string {
    const href = /href="([^"]+)"/.exec(body)?.[1];
    if (href === undefined) throw new Error('the page has no link');
    return href;
  }

  /** Asks for the mailed link from a landing page, and returns it unopened. */
  async function requestLogin(landing: Answer, user: string): Promise<string> {
    return linkIn(await send(linkIn(landing), { method: 'POST', body: new URLSearchParams({ user }) }));
  }

  return {
    jar,
    requestLogin,
    get: (path: string) => send(path),
    post: (path: string, body: object = {}) => send(path, { method: 'POST', body: JSON.stringify(body) }),
    /** From the landing page to the answer of the mailed link, which leads back to that page. */
    signIn: async (path: string, user: string) => send(await requestLogin(await send(path), user)),
  };
}

export type Browser = ReturnType<typeof createBrowser>;
