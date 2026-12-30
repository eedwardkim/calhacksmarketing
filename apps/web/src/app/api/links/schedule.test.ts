import { PROGRAM_STATES } from '@waggle/contracts/enums';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../lib/errors';
import { completeSchedule, type DestinationRow, isAllowedPath, isArrivalPath, resolveUrl, ScheduleInputSchema } from './schedule';

const OWN = '01940000-0000-7000-8000-0000000000a1';
const OTHER = '01940000-0000-7000-8000-0000000000a2';
const ABSENT = '01940000-0000-7000-8000-0000000000a3';

const own: DestinationRow = {
  id: OWN,
  base_url: 'https://origin.example.invalid',
  allowed_path_prefixes: ['/apply', '/events/'],
  landing_url_pattern: 'https://origin.example.invalid/apply',
};
const other: DestinationRow = {
  id: OTHER,
  base_url: 'https://second.example.invalid',
  allowed_path_prefixes: ['/tickets'],
  landing_url_pattern: 'https://second.example.invalid/tickets',
};
const approved = new Map([own, other].map((row) => [row.id, row]));

function refusal(run: () => unknown): ApiError {
  try {
    run();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('completeSchedule', () => {
  it.each(PROGRAM_STATES)('keeps the target of %s and sends every other state to the default destination', (state) => {
    const schedule = completeSchedule({ [state]: { destination_id: OTHER, path_override: '/tickets/launch' } }, OWN, approved);
    expect(Object.keys(schedule).sort()).toEqual([...PROGRAM_STATES].sort());
    expect(schedule[state]).toEqual({ destination_id: OTHER, path_override: '/tickets/launch' });
    for (const filled of PROGRAM_STATES.filter((name) => name !== state)) {
      expect(schedule[filled].destination_id).toBe(OWN);
      expect(resolveUrl(own, schedule[filled].path_override)).toBe('https://origin.example.invalid/apply');
    }
  });

  it.each([undefined, null])('sends a target whose path is %s to the landing page of its own destination', (path_override) => {
    const { open } = completeSchedule({ open: { destination_id: OTHER, path_override } }, OWN, approved);
    expect(open.destination_id).toBe(OTHER);
    expect(resolveUrl(other, open.path_override)).toBe('https://second.example.invalid/tickets');
  });

  it('refuses a schedule without any state', () => {
    expect(refusal(() => completeSchedule({}, OWN, approved)).status).toBe(422);
  });

  it.each([
    ['as a target', { open: { destination_id: ABSENT } }, OWN],
    ['as one target of several', { open: { destination_id: OWN }, closed: { destination_id: ABSENT } }, OWN],
    ['as the default for the missing states', { open: { destination_id: OWN } }, ABSENT],
  ])('refuses a destination that is not among the approved ones %s, without naming it', (_, input, fallback) => {
    const error = refusal(() => completeSchedule(input, fallback, approved));
    expect(error.status).toBe(422);
    expect(error.message).not.toContain(ABSENT);
  });

  it('checks a path against its own destination, not against the default one', () => {
    expect(refusal(() => completeSchedule({ open: { destination_id: OTHER, path_override: '/apply' } }, OWN, approved)).status).toBe(422);
  });
});

describe('allowed_path_prefixes', () => {
  it.each(['/apply', '/apply/', '/apply/partners', '/apply?wave=1', '/events/launch'])('accepts %j', (path) => {
    expect(isAllowedPath(own, path)).toBe(true);
    const { open } = completeSchedule({ open: { destination_id: OWN, path_override: path } }, OWN, approved);
    expect(open.path_override).toBe(path);
    expect(resolveUrl(own, path)).toBe(`https://origin.example.invalid${path}`);
  });

  const REFUSED = {
    'another path': ['/', '', '/admin', '/applyx', '/apply-now', '/APPLY', '/other/apply', '/admin?next=/apply', 'apply', '?x=/apply'],
    'dotted segments': ['/apply/../admin', '/apply/..', '/apply/partners/../../admin', '/apply/./../admin', '/./admin'],
    'encoded dots': ['/apply/%2e%2e/admin', '/apply/%2E%2E/admin', '/apply/.%2e/admin', '/apply/%2e./admin'],
    'an encoded prefix': ['/%61dmin', '/%2fadmin', '/apply%2f..%2fadmin', '/apply%2e'],
    'another host': [
      '//evil.example.invalid/apply', '///evil.example.invalid/apply', 'https://evil.example.invalid/apply', 'https:/apply',
      'https:evil.example.invalid/apply', 'javascript:alert(1)', '//origin@example.invalid/apply',
    ],
    backslashes: ['/\\evil.example.invalid/apply', '\\\\evil.example.invalid/apply', '\\/evil.example.invalid', '/apply\\..\\admin', '/apply/..\\admin'],
    'characters that URL parsers drop': [
      '/\t/evil.example.invalid/apply', '/\n/evil.example.invalid/apply', '/apply/.\t./admin', ' /apply', ' //evil.example.invalid', '/apply\r\nx: y',
    ],
  };
  it.each(Object.entries(REFUSED).flatMap(([kind, paths]) => paths.map((path) => [kind, path] as const)))('refuses %s: %j', (_, path) => {
    expect(isAllowedPath(own, path)).toBe(false);
    expect(refusal(() => completeSchedule({ open: { destination_id: OWN, path_override: path } }, OWN, approved)).status).toBe(422);
  });

  // The URL parser leaves "%2f" and "%5c" alone, but an origin that decodes the path first (proxies often do) serves /admin.
  it.each(['/apply/..%2fadmin', '/apply/%2e%2e%2fadmin', '/apply/%2E%2E%2Fadmin', '/apply/x%2f..%2f..%2fadmin', '/apply/..%5cadmin'])(
    'refuses a path that leaves the prefix once its separator is decoded: %j',
    (path) => {
      expect(isAllowedPath(own, path)).toBe(false);
      expect(refusal(() => completeSchedule({ open: { destination_id: OWN, path_override: path } }, OWN, approved)).status).toBe(422);
    },
  );

  it('still accepts an encoded separator in the query, which no path check reads', () => {
    expect(isAllowedPath(own, '/apply?tab=%2Fpartners')).toBe(true);
  });

  it.each([
    '/apply/partners?next=/other', '/apply?next=%2Fpartners', '/apply?NEXT=https://evil.example.invalid', '/apply?%6eext=/other', '/apply?next', '/apply?a=1&next=',
  ])('refuses a page that would forward to another one: %s', (path) => {
    expect(isAllowedPath(own, path)).toBe(false);
    expect(refusal(() => completeSchedule({ open: { destination_id: OWN, path_override: path } }, OWN, approved))).toMatchObject({ status: 422, code: 'path_not_allowed' });
    // A row that was stored before this check.
    expect(refusal(() => resolveUrl(own, path))).toMatchObject({ status: 422, code: 'path_not_allowed' });
  });

  describe.each([['with', ['/apply']], ['without', []]])('a landing page that forwards, %s allowed prefixes', (_, allowed_path_prefixes) => {
    const forwarding = 'https://origin.example.invalid/apply?next=https://evil.example.invalid';
    const landing = { ...own, allowed_path_prefixes, landing_url_pattern: forwarding };

    it('is refused for a schedule and for a direct link, instead of falling back to the base URL', () => {
      const notAllowed = { status: 422, code: 'path_not_allowed' };
      const rows = new Map([[OWN, landing], [OTHER, other]]);
      expect(refusal(() => completeSchedule({ open: { destination_id: OWN, path_override: null } }, OWN, rows))).toMatchObject(notAllowed);
      // Also as the target of a state that nobody named.
      expect(refusal(() => completeSchedule({ open: { destination_id: OTHER, path_override: '/tickets' } }, OWN, rows))).toMatchObject(notAllowed);
      expect(refusal(() => resolveUrl(landing, null))).toMatchObject(notAllowed);
    });

    it('is refused as the base URL too, but not behind a placeholder that nobody lands on', () => {
      const base_url = 'https://origin.example.invalid/?next=/other';
      expect(refusal(() => resolveUrl({ ...landing, base_url, landing_url_pattern: null }, null))).toMatchObject({ status: 422, code: 'path_not_allowed' });
      expect(resolveUrl({ ...landing, landing_url_pattern: `${forwarding}{ref}` }, null)).toBe(own.base_url);
    });
  });

  it('allows no path at all for a destination without prefixes', () => {
    const closed = { ...own, allowed_path_prefixes: [] };
    const rows = new Map([[OWN, closed]]);
    expect(isAllowedPath(closed, '/apply')).toBe(false);
    expect(refusal(() => completeSchedule({ open: { destination_id: OWN, path_override: '/' } }, OWN, rows)).status).toBe(422);
  });
});

// V3 §3.2: a wrapped link goes straight to the page, never through the route that records arrivals.
describe('the arrival route of a destination', () => {
  const NOT_ALLOWED = { status: 422, code: 'path_not_allowed' };
  const PREFIXES = ['/apply', '/resources', '/r', '/in', '/'];
  const arriving = (arrival_url_pattern: string | null, extra: Partial<DestinationRow> = {}): DestinationRow =>
    ({ ...own, allowed_path_prefixes: PREFIXES, arrival_url_pattern, ...extra });
  const save = (destination: DestinationRow, path_override: string | null) =>
    completeSchedule({ open: { destination_id: OWN, path_override } }, OWN, new Map([[OWN, destination]]));

  it.each([
    ['/r/{ref}', '/r'], ['/r/{ref}', '/r/'], ['/r/{ref}', '/r/7K3QXMT'], ['/r/{ref}', '/%72/7K3QXMT'], ['/r/{ref}', '/r/7K3QXMT?wave=1'],
    ['/in/{ref}', '/in/7K3QXMT'], ['/in/{ref}', '/in'], ['/r/', '/r/7K3QXMT'],
  ])('%s rules out %s, for a new link and for one that is stored already', (pattern, path) => {
    const destination = arriving(`https://origin.example.invalid${pattern}`);
    expect(isAllowedPath(destination, path)).toBe(false);
    expect(refusal(() => save(destination, path))).toMatchObject(NOT_ALLOWED);
    expect(refusal(() => resolveUrl(destination, path))).toMatchObject(NOT_ALLOWED);
    // The path itself is fine. Without the pattern it is one like any other.
    expect(isAllowedPath(arriving(null), path)).toBe(true);
  });

  it.each(['/resources', '/apply', '/apply/r/7K3QXMT', '/in/7K3QXMT', '/r2'])('leaves %s alone', (path) => {
    const destination = arriving('https://origin.example.invalid/r/{ref}');
    expect(isAllowedPath(destination, path)).toBe(true);
    expect(save(destination, path).open.path_override).toBe(path);
  });

  it.each([
    ['is right under the root', 'https://origin.example.invalid/{ref}'], ['belongs to another origin', 'https://second.example.invalid/r/{ref}'],
    ['is not a URL', '/r/{ref}'], ['is empty', ''],
  ])('says nothing about other pages when the pattern %s', (_, pattern) => {
    expect(isAllowedPath(arriving(pattern), '/r/7K3QXMT')).toBe(true);
  });

  it('refuses what cannot be decoded, because nobody can say where it leads', () => {
    expect(isArrivalPath(arriving('https://origin.example.invalid/r/{ref}'), new URL('https://origin.example.invalid/apply/%ff'))).toBe(true);
  });

  it.each([PREFIXES, []])('is no landing page either, whatever prefixes are allowed: %j', (...allowed_path_prefixes) => {
    const arrival = 'https://origin.example.invalid/r/{ref}';
    const landing = arriving(arrival, { allowed_path_prefixes, landing_url_pattern: 'https://origin.example.invalid/r/foo' });
    expect(refusal(() => save(landing, null))).toMatchObject(NOT_ALLOWED);
    expect(refusal(() => resolveUrl(landing, null))).toMatchObject(NOT_ALLOWED);
    const base = arriving(arrival, { allowed_path_prefixes, base_url: 'https://origin.example.invalid/r', landing_url_pattern: null });
    expect(refusal(() => resolveUrl(base, null))).toMatchObject(NOT_ALLOWED);
  });
});

describe('ScheduleInputSchema', () => {
  it.each([
    ['an unknown state', { someday: { destination_id: OWN } }],
    ['a raw URL instead of a destination', { open: { destination_url: 'https://evil.example.invalid/' } }],
    ['a raw URL next to a destination', { open: { destination_id: OWN, destination_url: 'https://evil.example.invalid/' } }],
    ['an id that is not a UUID', { open: { destination_id: 'origin' } }],
  ])('refuses %s', (_, input) => {
    expect(ScheduleInputSchema.safeParse(input).success).toBe(false);
  });
});
