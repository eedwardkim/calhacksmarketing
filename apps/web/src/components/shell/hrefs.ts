export const SECTIONS = ['links', 'incomplete', 'overview', 'learnings'] as const;
export type Section = (typeof SECTIONS)[number];

type Query = Record<string, string | null | undefined>;

/** `orgParam` is null for people whose only organization the server finds by itself. */
export function appHref(path: string, orgParam: string | null, query: Query = {}): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries({ org_id: orgParam, ...query })) if (value) params.set(name, value);
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}

export const programHref = (programId: string, section: Section, orgParam: string | null, query?: Query): string =>
  appHref(`/programs/${programId}/${section}`, orgParam, query);
