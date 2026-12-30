import { randomUUID } from 'node:crypto';
import { PROGRAM_STATES } from '@waggle/contracts/enums';
import { describe, expect, it } from 'vitest';
import { assertFallbackAllowed, type EdgeDestination, resolveSchedule } from './edge-urls';

const ORIGIN = 'https://origin.example.invalid';
const ARRIVAL = `${ORIGIN}/r/{ref}`;

const destination = (overrides: Partial<EdgeDestination> = {}): EdgeDestination => ({
  id: randomUUID(), base_url: ORIGIN, allowed_path_prefixes: ['/'], landing_url_pattern: null, arrival_url_pattern: null, ...overrides,
});
const scheduleFor = ({ id }: EdgeDestination, path: string | null) =>
  Object.fromEntries(PROGRAM_STATES.map((state) => [state, { destination_id: id, path_override: path }]));

/** The URL that a link to `path` gets at the edge, or the code of the refusal. */
function resolve(path: string | null, own: EdgeDestination, others: EdgeDestination[] = []): string {
  try {
    return resolveSchedule(scheduleFor(own, path), [...others, own]).open.destination_url;
  } catch (error) {
    return (error as { code: string }).code;
  }
}
function fallback(url: string, destinations: EdgeDestination[]): string {
  try {
    assertFallbackAllowed(url, destinations);
    return 'allowed';
  } catch (error) {
    return (error as { code: string }).code;
  }
}

describe('a stored schedule', () => {
  const own = destination({ allowed_path_prefixes: ['/apply'] });
  const complete = scheduleFor(own, '/apply');

  it('is resolved for all five states', () => {
    const second = destination({ base_url: 'https://second.example.invalid/', landing_url_pattern: 'https://second.example.invalid/live' });
    const schedule = {
      ...complete, open: { destination_id: own.id, path_override: '/apply/now?source=qr' }, event_live: { destination_id: second.id, path_override: null },
    };
    expect(resolveSchedule(schedule, [second, own])).toEqual({
      pre_open: { destination_url: `${ORIGIN}/apply` },
      open: { destination_url: `${ORIGIN}/apply/now?source=qr` },
      closed: { destination_url: `${ORIGIN}/apply` },
      event_live: { destination_url: 'https://second.example.invalid/live' },
      post_event: { destination_url: `${ORIGIN}/apply` },
    });
  });

  it('may name a destination in upper case', () => {
    const schedule = { ...complete, open: { destination_id: own.id.toUpperCase(), path_override: '/apply' } };
    expect(resolveSchedule(schedule, [own]).open.destination_url).toBe(`${ORIGIN}/apply`);
  });

  const INCOMPLETE: [string, unknown][] = [
    ['null', null], ['a list', []], ['nothing', {}], ['a text', 'open'],
    ...PROGRAM_STATES.map((state): [string, unknown] => [`no ${state}`, Object.fromEntries(Object.entries(complete).filter(([name]) => name !== state))]),
    ['an unknown state', { ...complete, someday: complete.open }],
    ['a URL instead of a target', { ...complete, open: { destination_url: `${ORIGIN}/apply` } }],
    ['no path', { ...complete, open: { destination_id: own.id } }],
    ['a numeric path', { ...complete, open: { destination_id: own.id, path_override: 1 } }],
    ['an id that is none', { ...complete, open: { destination_id: 'own', path_override: null } }],
  ];
  it.each(INCOMPLETE)('is refused with %s', (_, stored) => {
    expect(() => resolveSchedule(stored, [own])).toThrow(expect.objectContaining({ status: 422, code: 'schedule_incomplete' }));
  });

  it.each(PROGRAM_STATES)('is checked in the state %s', (state) => {
    const unknown = { ...complete, [state]: { destination_id: randomUUID(), path_override: '/apply' } };
    expect(() => resolveSchedule(unknown, [own])).toThrow(expect.objectContaining({ status: 422, code: 'destination_unavailable' }));
    const unsafe = { ...complete, [state]: { destination_id: own.id, path_override: '/apply?next=x' } };
    expect(() => resolveSchedule(unsafe, [own])).toThrow(expect.objectContaining({ status: 422, code: 'unsafe_destination_url' }));
  });
});

describe('a path', () => {
  const own = destination({ allowed_path_prefixes: ['/apply'] });

  it.each([
    '/apply?next=/r/x', '/apply?%6eext=/r/x', '/apply?next', '/apply?a=1&NEXT=', '/apply/%2e', '/apply/a%2Eb',
  ])('is refused when the strict check refuses it: %s', (path) => {
    expect(resolve(path, own)).toMatch(/^(unsafe_destination_url|path_not_allowed)$/);
  });

  it.each([
    '/applyx', '/admin', '/', '', 'apply', '//evil.example.invalid/apply', '/apply/../admin', '/apply/%2e%2e/admin', '/apply/..%2fadmin', '/apply\\admin',
    '/apply#top', '/apply x', '.evil.example.invalid/apply',
  ])('is refused outside the allowed prefixes: %j', (path) => {
    expect(resolve(path, own)).toBe('path_not_allowed');
  });

  it('never exists without allowed prefixes', () => {
    expect(resolve('/apply', destination({ allowed_path_prefixes: [] }))).toBe('path_not_allowed');
  });
});

describe('a landing page', () => {
  const landing = (landing_url_pattern: string | null, allowed_path_prefixes: string[] = []) =>
    resolve(null, destination({ landing_url_pattern, allowed_path_prefixes }));

  it('is the pattern, or the base URL when there is none that people could open', () => {
    expect(landing(`${ORIGIN}/welcome`)).toBe(`${ORIGIN}/welcome`);
    expect(landing(null)).toBe(ORIGIN);
    expect(landing(`${ORIGIN}/{ref}`)).toBe(ORIGIN);
  });

  it('must lie inside the allowed prefixes, if there are any', () => {
    expect(landing(`${ORIGIN}/apply`, ['/apply'])).toBe(`${ORIGIN}/apply`);
    expect(landing(`${ORIGIN}/welcome`, ['/apply'])).toBe('path_not_allowed');
    expect(landing(null, ['/apply'])).toBe('path_not_allowed');
    expect(landing(null, ['/'])).toBe(ORIGIN);
  });

  it.each([
    'http://origin.example.invalid/', `${ORIGIN}:8443/`, `${ORIGIN}/?next=/r/x`, `${ORIGIN}/#top`, 'https://10.0.0.1/', '/welcome', '',
  ])('is refused when it is unsafe: %j', (pattern) => {
    expect(landing(pattern)).toBe('unsafe_destination_url');
    expect(landing(pattern, ['/'])).toBe('unsafe_destination_url');
  });

  it('is refused on another origin', () => {
    expect(landing('https://second.example.invalid/')).toBe('path_not_allowed');
  });
});

it.each([
  'https://10.0.0.1', 'https://localhost/', 'https://origin.example.invalid/?next=x', 'http://origin.example.invalid', 'none',
])('an unsafe base URL is refused with and without a path: %s', (base_url) => {
  expect(resolve(null, destination({ base_url, allowed_path_prefixes: [] }))).toBe('unsafe_destination_url');
  expect(resolve('/apply', destination({ base_url }))).toBe('unsafe_destination_url');
});

describe('the arrival folder', () => {
  const own = destination({ arrival_url_pattern: ARRIVAL });

  it.each(['/r', '/r/', '/r/7K3QXMT', '/r/7K3QXMT/more?a=1', '/%72/7K3QXMT', '/%72'])('refuses %s', (path) => {
    expect(resolve(path, own)).toBe('path_not_allowed');
    expect(resolve(null, { ...own, landing_url_pattern: `${ORIGIN}${path}` })).toBe('path_not_allowed');
    expect(resolve(null, { ...own, landing_url_pattern: `${ORIGIN}${path}`, allowed_path_prefixes: [] })).toBe('path_not_allowed');
    expect(fallback(`${ORIGIN}${path}`, [own])).toBe('path_not_allowed');
  });

  it.each(['/resources', '/', '/registration/r/7K3QXMT', '/apply?r=/r/7K3QXMT', '/r-and-d', '/%2572/7K3QXMT', '/caf%C3%A9'])('leaves %s alone', (path) => {
    expect(resolve(path, own)).toBe(`${ORIGIN}${path}`);
    expect(fallback(`${ORIGIN}${path}`, [own])).toBe('allowed');
  });

  it.each(['/%zz', '/%', '/apply/%ff'])('refuses what cannot be decoded: %s', (path) => {
    expect(resolve(path, own)).toBe('path_not_allowed');
    expect(resolve(path, destination())).toBe(`${ORIGIN}${path}`);
  });

  it.each([`${ORIGIN}/r`, `${ORIGIN}/r/`, `${ORIGIN}/r//{ref}`, `${ORIGIN}/r?ref={ref}`, `${ORIGIN}/r/{ref}/{sig}`])('is read from %s', (arrival_url_pattern) => {
    expect(resolve('/r/7K3QXMT', { ...own, arrival_url_pattern })).toBe('path_not_allowed');
    expect(resolve('/resources', { ...own, arrival_url_pattern })).toBe(`${ORIGIN}/resources`);
  });

  it.each([
    `${ORIGIN}/{ref}`, `${ORIGIN}/`, ORIGIN, `${ORIGIN}?ref={ref}`,
  ])('does not close the whole origin when the pattern sits at the root: %s', (arrival_url_pattern) => {
    expect(resolve('/r/7K3QXMT', { ...own, arrival_url_pattern })).toBe(`${ORIGIN}/r/7K3QXMT`);
  });

  it('counts for every destination on the same origin', () => {
    const plain = destination();
    expect(resolve('/r/7K3QXMT', plain, [own])).toBe('path_not_allowed');
    expect(resolve('/resources', plain, [own])).toBe(`${ORIGIN}/resources`);
    expect(fallback(`${ORIGIN}/r/7K3QXMT`, [plain, own])).toBe('path_not_allowed');
    expect(resolve('/r/7K3QXMT', destination({ base_url: 'https://second.example.invalid' }), [own])).toBe('https://second.example.invalid/r/7K3QXMT');
  });

  it.each(['https://second.example.invalid/r/{ref}', '{ref}', '/r/{ref}', ''])('must be on the origin of its destination: %j', (arrival_url_pattern) => {
    const broken = { ...own, arrival_url_pattern };
    expect(resolve('/resources', broken)).toBe('path_not_allowed');
    // Another destination's mistake does not block this link.
    expect(resolve('/resources', destination(), [broken])).toBe(`${ORIGIN}/resources`);
    expect(resolve('/resources', destination(), [{ ...own, base_url: 'none' }])).toBe(`${ORIGIN}/resources`);
  });
});

describe('a fallback', () => {
  const own = destination({ allowed_path_prefixes: ['/apply'], landing_url_pattern: `${ORIGIN}/welcome` });
  const closed = destination({ base_url: 'https://second.example.invalid', allowed_path_prefixes: [] });

  it.each([
    `${ORIGIN}/apply`, `${ORIGIN}/apply/waitlist?source=qr`, `${ORIGIN}/welcome`, 'https://second.example.invalid',
    'https://second.example.invalid/',
  ])('may be a page that a destination allows: %s', (url) => {
    expect(fallback(url, [closed, own])).toBe('allowed');
  });

  it.each([
    `${ORIGIN}/admin`, `${ORIGIN}/`, `${ORIGIN}/welcome/x`, `${ORIGIN}/welcome?x=1`, 'https://second.example.invalid/apply',
    'https://third.example.invalid/apply',
  ])('may not be another page: %s', (url) => {
    expect(fallback(url, [closed, own])).toBe('path_not_allowed');
  });

  it.each([
    '', '/apply', 'http://origin.example.invalid/apply', `${ORIGIN}/apply?next=x`, `${ORIGIN}/apply#top`, `${ORIGIN}:8443/apply`,
    'https://10.0.0.1/apply',
  ])('may not be unsafe: %j', (url) => {
    expect(fallback(url, [closed, own])).toBe('unsafe_destination_url');
  });

  it('is refused without any destination, and survives a broken one', () => {
    expect(fallback(`${ORIGIN}/apply`, [])).toBe('path_not_allowed');
    expect(fallback(`${ORIGIN}/apply`, [{ ...own, base_url: 'none' }, own])).toBe('allowed');
    const forwarding = destination({ allowed_path_prefixes: [], landing_url_pattern: `${ORIGIN}/welcome?next=/x` });
    expect(fallback(`${ORIGIN}/apply`, [forwarding, own])).toBe('allowed');
    expect(fallback(`${ORIGIN}/welcome`, [forwarding])).toBe('path_not_allowed');
  });
});
