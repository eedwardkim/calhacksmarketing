import { validateNextParam } from '@waggle/contracts';

export interface QueryParameter {
  /** Exactly as it stands in the URL, without the separators around it. */
  raw: string;
  name: string;
  rawValue: string;
}

/** Splits by hand because URLSearchParams decodes values, and validateNextParam must decode exactly once. */
export function queryParameters(search: string): QueryParameter[] {
  return search
    .replace(/^\?/, '')
    .split('&')
    .filter(Boolean)
    .map((raw) => {
      const separator = raw.indexOf('=');
      const rawName = separator === -1 ? raw : raw.slice(0, separator);
      return { raw, name: decodeName(rawName), rawValue: separator === -1 ? '' : raw.slice(separator + 1) };
    });
}

function decodeName(rawName: string): string {
  try {
    return decodeURIComponent(rawName);
  } catch {
    return rawName; // still holds a "%", so it cannot equal a name we look for
  }
}

/** The decoded next= path, or null unless there is exactly one and it is a safe root-relative path (V3 §3.2). */
export function safeNext(search: string): string | null {
  const [next, ...others] = queryParameters(search).filter(({ name }) => name === 'next');
  if (!next || others.length > 0) return null;
  const result = validateNextParam(next.rawValue);
  return result.ok ? result.value : null;
}

/** The URL without the named parameters and with `added` at the end. The others keep their exact bytes. */
export function replaceParameters(url: URL, names: readonly string[], added: readonly string[] = []): string {
  const kept = queryParameters(url.search)
    .filter(({ name }) => !names.includes(name))
    .map(({ raw }) => raw);
  const query = [...kept, ...added].join('&');
  // A framework may shorten a same-origin Location to its path, where a leading "//" names another host.
  const path = url.pathname.replace(/^\/{2,}/, '/');
  return `${url.origin}${path}${query && `?${query}`}${url.hash}`;
}
