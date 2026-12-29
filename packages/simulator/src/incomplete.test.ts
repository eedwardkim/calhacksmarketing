import {
  COOLDOWN_MIN_H, type IncompleteResponseDto, IncompleteResponseDtoSchema, REMINDER_MAX_PER_PROGRAM, type ReminderResponseDto,
  ReminderResponseDtoSchema,
} from '@waggle/contracts';
import { deriveExternalSubjectId, INCOMPLETE_ASSERTION_HEADER } from '@waggle/conversion-sdk';
import { v4 as uuidv4 } from 'uuid';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type IncompleteAssertionInput, mintIncompleteAssertion } from './incomplete-assertion';
import { generateSimulatorKeys } from './keys';
import { type OriginSimulator, startOriginSimulator } from './origin';
import { SIMULATED_TENANTS } from './tenant';
import { createBrowser } from './testing/browser';

const HOUR_MS = 3_600_000;
const PEOPLE = 25; // number 10 and number 20 have opted out
let nowMs = 0;
let simulator: OriginSimulator;

const start = (incompletePeople: number) =>
  startOriginSimulator({ tenant: SIMULATED_TENANTS.progressOrigin, incompletePeople, now: () => new Date(nowMs) });

beforeEach(async () => {
  nowMs = Date.parse('2026-10-01T12:34:56.000Z');
  simulator = await start(PEOPLE);
});
afterEach(() => simulator.close());

function authorization(change: Partial<IncompleteAssertionInput> = {}): Record<string, string> {
  const { keys, config } = simulator;
  const assertion = mintIncompleteAssertion({
    key: keys.assertion, orgId: config.orgId, programKey: config.programKey, userId: uuidv4(), now: new Date(nowMs), ...change,
  });
  return { Authorization: `Bearer ${keys.incompleteServiceToken}`, [INCOMPLETE_ASSERTION_HEADER]: assertion };
}

async function post(path: string, body: object, headers = authorization()) {
  const response = await fetch(`${simulator.url}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const json = await response.json();
  return { status: response.status, headers: response.headers, json, code: json.error?.code as string | undefined };
}

async function list(query: object = {}): Promise<IncompleteResponseDto> {
  const { status, json } = await post('/incomplete', query);
  expect(status).toBe(200);
  return IncompleteResponseDtoSchema.parse(json);
}

const formStage = () => simulator.tenant.stages.find(({ sections }) => sections.length > 0);
const subjectOf = (originUserId: string) =>
  deriveExternalSubjectId(simulator.keys.subject, simulator.config.identityNamespace, originUserId).externalSubjectId;

describe('POST /incomplete', () => {
  it('lists synthetic people under the pseudonym that their events carry', async () => {
    const { headers, json } = await post('/incomplete', { limit: 3 });
    expect(headers.get('Cache-Control')).toBe('no-store');
    const { sections = [], key } = formStage() ?? {};
    expect(IncompleteResponseDtoSchema.parse(json).items[1]).toEqual({
      identity_namespace: simulator.config.identityNamespace,
      external_subject_id: subjectOf('person-2'),
      email: 'person-2@example.invalid',
      first_name: 'Person 2',
      stage_key: key,
      completed_section_keys: sections.slice(0, 2).map((section) => section.key),
      total_sections: sections.length,
      furthest_section_label: sections[1]?.label,
      last_active_at_hour: '2026-10-01T10:00:00Z',
      idle_hours: 2,
    });
  });

  it('pages through everybody once', async () => {
    const pages: IncompleteResponseDto[] = [await list({ limit: 10 })];
    for (let cursor = pages[0]?.next_cursor; cursor; cursor = pages.at(-1)?.next_cursor) pages.push(await list({ limit: 10, cursor }));
    expect(pages.map(({ items }) => items.length)).toEqual([10, 10, 5]);
    expect(pages.every(({ total_incomplete_estimate }) => total_incomplete_estimate === PEOPLE)).toBe(true);
    const people = pages.flatMap(({ items }) => items);
    expect(new Set(people.map(({ external_subject_id }) => external_subject_id)).size).toBe(PEOPLE);
    expect(people.every(({ email }) => email.endsWith('@example.invalid'))).toBe(true);
  });

  it('filters by stage and by idle time', async () => {
    expect((await list({ min_idle_hours: 20 })).items.map(({ idle_hours }) => idle_hours)).toEqual([20, 21, 22, 23, 24, 25]);
    expect((await list({ stage_key: formStage()?.key })).items).toHaveLength(PEOPLE);
    expect((await list({ stage_key: 'another_stage' })).items).toEqual([]);
  });

  it('follows what people do on the site, even between two pages', async () => {
    const first = await list({ limit: 1 });
    const browser = createBrowser(simulator.url);
    await browser.signIn(simulator.tenant.landing.defaultPath, 'person-1');
    const goal = simulator.tenant.stages.find(({ isPrimaryGoal }) => isPrimaryGoal)?.key;
    expect(await browser.post(`/stages/${goal}`)).toMatchObject({ status: 201 });

    const newcomer = createBrowser(simulator.url);
    await newcomer.signIn(simulator.tenant.landing.defaultPath, 'user-42');
    expect((await list({ limit: 100 })).items.map(({ external_subject_id }) => external_subject_id)).not.toContain(subjectOf('user-42'));
    await newcomer.post(`/stages/${formStage()?.key}`);

    const subjects = (await list({ limit: 100 })).items.map(({ external_subject_id }) => external_subject_id);
    expect(subjects).not.toContain(subjectOf('person-1'));
    expect(subjects.at(-1)).toBe(subjectOf('user-42'));
    expect((await list({ limit: 1, cursor: first.next_cursor })).items[0]?.external_subject_id).toBe(subjectOf('person-2'));
  });

  it('needs the service token and a fresh assertion for this very program', async () => {
    const { Authorization = '', ...assertionOnly } = authorization();
    const refused = [
      {},
      { Authorization },
      assertionOnly,
      { ...assertionOnly, Authorization: `${Authorization}x` },
      authorization({ now: new Date(nowMs - HOUR_MS) }),
      authorization({ programKey: 'another-program' }),
      authorization({ orgId: uuidv4() }),
      authorization({ key: generateSimulatorKeys().assertion }),
    ];
    for (const headers of refused) {
      for (const path of ['/incomplete', '/incomplete/reminders']) expect(await post(path, {}, headers)).toMatchObject({ status: 401, code: 'unauthorized' });
    }
  });

  it('refuses everybody while a review window is active', async () => {
    simulator.setReviewWindowActive(true);
    for (const path of ['/incomplete', '/incomplete/reminders']) expect(await post(path, {})).toMatchObject({ status: 403, code: 'review_window_active' });
    simulator.setReviewWindowActive(false);
    expect(await post('/incomplete', {})).toMatchObject({ status: 200 });
  });

  it.each(['subject_id', 'subject_ids', 'source_bucket', 'placement_ref', 'campaign', 'utm_source'])('refuses the filter %s', async (name) => {
    expect(await post('/incomplete', { [name]: 'x' })).toMatchObject({ status: 400, code: 'forbidden_filter' });
  });
});

describe('POST /incomplete/reminders', () => {
  const request = (change: object = {}) => ({
    idempotency_key: uuidv4(), dry_run: false, template_key: 'nudge', holdout_percent: 0, is_final_deadline: false,
    campaign_key: 'last-week', max_recipients: 2000, ...change,
  });
  async function remind(change: object = {}): Promise<ReminderResponseDto> {
    const { status, json } = await post('/incomplete/reminders', request(change));
    expect(status).toBe(200);
    return ReminderResponseDtoSchema.parse(json);
  }
  const assignments = () => simulator.outbox.events.flatMap((event) => (event.event_type === 'reminder.assigned' ? [event.payload] : []));

  it('previews without a trace', async () => {
    expect(await remind({ dry_run: true })).toMatchObject({
      status: 'preview', counts: { eligible: 23, skipped_opted_out: 2, skipped_terminal: 0, skipped_cooldown: 0, skipped_cap: 0, holdout_assigned: 0, queued_for_send: 23 },
    });
    expect(simulator.outbox.events).toEqual([]);
    expect((await remind()).counts.queued_for_send).toBe(23);
  });

  it('assigns each recipient to one arm, keeps it there, and never mentions an address', async () => {
    await simulator.close();
    simulator = await start(300); // enough that a fifth of them is never nobody
    const subjectsIn = (run_id: string, arm: string) =>
      assignments().filter((payload) => payload.run_id === run_id && payload.arm === arm).map(({ external_subject_id }) => external_subject_id);

    const first = await remind({ holdout_percent: 20 });
    expect(first.counts.holdout_assigned).toBeGreaterThan(0);
    expect(first.counts.holdout_assigned + first.counts.queued_for_send).toBe(first.counts.eligible);
    expect(subjectsIn(first.run_id, 'holdout')).toHaveLength(first.counts.holdout_assigned);
    expect(subjectsIn(first.run_id, 'sent')).toHaveLength(first.counts.queued_for_send);

    nowMs += COOLDOWN_MIN_H * HOUR_MS;
    const second = await remind({ holdout_percent: 20 });
    expect(subjectsIn(second.run_id, 'holdout')).toEqual(subjectsIn(first.run_id, 'holdout'));
    expect(JSON.stringify(simulator.outbox.events)).not.toMatch(/@|person-/);
  });

  it('answers a retry with the first run', async () => {
    const body = request({ max_recipients: 5 });
    const [first, second] = await Promise.all([post('/incomplete/reminders', body), post('/incomplete/reminders', body)]);
    expect(first.json.counts.queued_for_send).toBe(5);
    expect(second.json).toEqual(first.json);
    expect(assignments()).toHaveLength(5);
  });

  it('respects the cooldown, the cap and whoever has finished', async () => {
    const browser = createBrowser(simulator.url);
    await browser.signIn(simulator.tenant.landing.defaultPath, 'person-1');
    await browser.post(`/stages/${simulator.tenant.stages.find(({ isPrimaryGoal }) => isPrimaryGoal)?.key}`);

    expect((await remind()).counts).toMatchObject({ eligible: 22, skipped_terminal: 1 });
    nowMs += COOLDOWN_MIN_H * HOUR_MS - 1;
    expect((await remind()).counts).toMatchObject({ eligible: 0, skipped_cooldown: 22 });
    nowMs += 1;
    for (let run = 2; run <= REMINDER_MAX_PER_PROGRAM; run++) {
      expect((await remind()).counts.queued_for_send).toBe(22);
      nowMs += COOLDOWN_MIN_H * HOUR_MS;
    }
    expect((await remind()).counts).toMatchObject({ eligible: 0, skipped_cap: 22, skipped_terminal: 1, skipped_opted_out: 2 });
  });
});
