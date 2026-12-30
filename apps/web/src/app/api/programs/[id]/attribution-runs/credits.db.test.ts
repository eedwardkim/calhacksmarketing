import { ATTRIBUTION_VIEWS, type AttributionView } from '@waggle/contracts/enums';
import type { AttributionInput } from '@waggle/contracts/domain';
import { createAttributionEnginePort } from '@waggle/attribution';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EACH_TENANT, otherTenant } from '../../../links/testing';
import { createHarness, type Harness, idOf } from '../../_shared/testing';
import { arrange, creditsOf, daysBefore, defaultLink, ENTERED, microAfter, microBefore, run } from './testing';

// Real touch and conversion rows through the real engine (V3 §3.4, §6).

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
afterAll(() => harness?.close());

const NOWHERE = { source_bucket_id: null, placement_ref_id: null, campaign_id: null };
const FULL = 1_000_000;
const UNATTRIBUTED = { ...NOWHERE, credit_kind: 'unattributed', touch_id: null, credit_micros: FULL };
const NON_NURTURE_VIEWS = ATTRIBUTION_VIEWS.filter((view) => view !== 'first_touch');

const inEvery = <T>(credit: T, views: readonly AttributionView[] = ATTRIBUTION_VIEWS) => Object.fromEntries(views.map((view) => [view, [credit]]));

describe.each(EACH_TENANT)('$tenant', ({ tenant }) => {
  const link = defaultLink(tenant);
  const [then, now] = [3, 2].map((sort_order) => idOf(tenant, 'source_bucket', { sort_order })) as [string, string];
  const rows = () => arrange(harness, tenant);
  const attributed = (touchId: string, target: Partial<typeof link> & { campaign?: string } = {}) => ({
    credit_kind: 'attributed', touch_id: touchId, source_bucket_id: target.bucket ?? link.bucket, placement_ref_id: target.placement ?? link.placement,
    campaign_id: target.campaign ?? null, credit_micros: FULL,
  });

  /** Runs the attribution and returns the credits of one conversion. */
  async function creditsAfterRun(conversionId: string, body: Record<string, unknown> = {}) {
    expect((await run(harness, tenant, { body })).status).toBe(201);
    return creditsOf(harness, tenant, conversionId);
  }

  it('a touch counts up to the moment of the conversion and not a microsecond longer', async () => {
    const { subject, touch, conversion } = rows();
    const [punctual, late] = [await subject(), await subject()];
    const counted = await touch(punctual, ENTERED);
    await touch(punctual, microAfter(ENTERED));
    await touch(late, microAfter(ENTERED));
    const [credited, uncredited] = [await conversion(punctual), await conversion(late)];
    expect(await creditsAfterRun(credited)).toEqual(inEvery(attributed(counted)));
    expect(await creditsOf(harness, tenant, uncredited)).toEqual(inEvery(UNATTRIBUTED));
  });

  it.each([
    { body: { window_days: 7 }, days: 7 }, { body: { window_days: 30 }, days: 30 }, { body: { window_days: 60 }, days: 60 }, { body: {}, days: 30 },
  ])('$body: a touch exactly $days days earlier counts, one a microsecond older does not', async ({ body, days }) => {
    const { subject, touch, conversion } = rows();
    const [inside, outside] = [await subject(), await subject()];
    const counted = await touch(inside, daysBefore(days));
    await touch(outside, microBefore(daysBefore(days)));
    const [credited, uncredited] = [await conversion(inside), await conversion(outside)];
    expect(await creditsAfterRun(credited, body)).toEqual(inEvery(attributed(counted)));
    expect(await creditsOf(harness, tenant, uncredited)).toEqual(inEvery(UNATTRIBUTED));
  });

  it('nurture alone earns the first touch but no last touch, even next to a UTM visit', async () => {
    const { subject, touch, utmTouch, conversion } = rows();
    const person = await subject();
    const nurture = await touch(person, daysBefore(3), { is_nurture: true });
    await utmTouch(person, daysBefore(1));
    expect(await creditsAfterRun(await conversion(person))).toEqual({
      first_touch: [attributed(nurture)], ...inEvery(UNATTRIBUTED, NON_NURTURE_VIEWS),
    });
  });

  it('a UTM visit counts only without a tracked touch, and then the latest one', async () => {
    const { subject, touch, utmTouch, conversion } = rows();
    const [tracked, untracked] = [await subject(), await subject()];
    const click = await touch(tracked, daysBefore(5));
    await utmTouch(tracked, daysBefore(6));
    await utmTouch(tracked, daysBefore(1));
    await utmTouch(untracked, daysBefore(2));
    const latest = await utmTouch(untracked, daysBefore(1));
    await utmTouch(untracked, microAfter(ENTERED));
    const [credited, fallback] = [await conversion(tracked), await conversion(untracked)];
    expect(await creditsAfterRun(credited)).toEqual(inEvery(attributed(click)));
    expect(await creditsOf(harness, tenant, fallback)).toEqual(inEvery({ ...NOWHERE, credit_kind: 'unregistered_utm', touch_id: latest, credit_micros: FULL }));
  });

  it('a click credits the bucket and campaign that its link had at the time', async () => {
    const { subject, touch, conversion, movedLink } = rows();
    const moved = await movedLink(then, now);
    const person = await subject();
    const click = await touch(person, daysBefore(1), { placement_ref_id: moved.placement, link_version_id: moved.version });
    expect(await creditsAfterRun(await conversion(person))).toEqual(inEvery(attributed(click, { bucket: then, ...moved })));
  });

  it('a relay credits its parent as it was at the click, never the button', async () => {
    const { subject, touch, conversion, movedLink } = rows();
    const parent = await movedLink(then, now);
    const person = await subject();
    const relay = await touch(person, daysBefore(1), {
      touch_type: 'relay', parent_placement_ref_id: parent.placement, parent_link_version_id: parent.version,
    });
    expect(await creditsAfterRun(await conversion(person))).toEqual(inEvery(attributed(relay, { bucket: then, ...parent })));
  });

  it('a relay without a valid parent has an unknown origin instead of crediting the button', async () => {
    const { subject, touch, conversion } = rows();
    const person = await subject();
    const relay = await touch(person, daysBefore(1), { touch_type: 'relay' });
    expect(await creditsAfterRun(await conversion(person))).toEqual(
      inEvery({ ...NOWHERE, credit_kind: 'relay_origin_unknown', touch_id: relay, credit_micros: FULL }),
    );
  });

  it.each(['retired', 'expired', 'invalid_sig'])('a touch whose ref is %s earns nothing', async (registry_status) => {
    const { subject, touch, conversion } = rows();
    const person = await subject();
    await touch(person, daysBefore(1), { registry_status });
    expect(await creditsAfterRun(await conversion(person))).toEqual(inEvery(UNATTRIBUTED));
  });

  it('a touch whose ref is not in the registry yet still counts', async () => {
    const { subject, touch, conversion } = rows();
    const person = await subject();
    const click = await touch(person, daysBefore(1), { registry_status: 'unverified' });
    expect(await creditsAfterRun(await conversion(person))).toEqual(inEvery(attributed(click)));
  });

  it.each(['reversed', 'withdrawn', 'declined', 'deferred'])('a %s conversion is not credited', async (current_state) => {
    const { subject, touch, conversion } = rows();
    const person = await subject();
    await touch(person, daysBefore(1));
    expect(await creditsAfterRun(await conversion(person, { current_state }))).toEqual({});
  });

  it('a stage outside the funnel is not credited', async () => {
    const { subject, touch, conversion } = rows();
    const person = await subject();
    await touch(person, daysBefore(1));
    const stage_id = idOf(tenant, 'program_stage', { is_funnel_eligible: false });
    expect(await creditsAfterRun(await conversion(person, { stage_id }))).toEqual({});
  });

  it('several touches share the credit, and every view adds up', async () => {
    const { subject, touch, conversion } = rows();
    const person = await subject();
    const touches = [await touch(person, daysBefore(21)), await touch(person, daysBefore(14)), await touch(person, daysBefore(7))];
    const credits = await creditsAfterRun(await conversion(person));
    const shares = (view: AttributionView) => credits[view].map(({ touch_id, credit_micros }) => [touches.indexOf(touch_id as string), credit_micros]);
    expect(shares('first_touch')).toEqual([[0, FULL]]);
    expect(shares('last_touch')).toEqual([[2, FULL]]);
    expect(shares('linear')).toEqual([[0, 333_334], [1, 333_333], [2, 333_333]]);
    expect(shares('position_40_20_40')).toEqual([[0, 400_000], [1, 200_000], [2, 400_000]]);
    expect(shares('time_decay_7d')).toEqual([[0, 142_857], [1, 285_714], [2, 571_429]]); // 1/8 : 1/4 : 1/2
  });

  it('touches of another tenant or program are never read, even for the same subject id', async () => {
    const [mine, theirs] = [rows(), arrange(harness, otherTenant(tenant))];
    const person = await mine.subject();
    await theirs.subject(person);
    const foreign = await theirs.touch(person, daysBefore(1));
    const conversion = await mine.conversion(person);
    const engine = createAttributionEnginePort();
    const inputs: AttributionInput[] = [];
    const { status } = await run(harness, tenant, {}, { computeRunCredits: (input) => (inputs.push(input), engine.computeRunCredits(input)) });
    expect(status).toBe(201);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]?.conversions.map(({ id }) => id)).toContain(conversion);
    expect(JSON.stringify(inputs)).not.toContain(foreign);
    expect(await creditsOf(harness, tenant, conversion)).toEqual(inEvery(UNATTRIBUTED));
  });
});

it('a touch in another program of the same organization earns nothing', async () => {
  const { subject, touch, conversion } = arrange(harness, 'hive');
  const person = await subject();
  await touch(person, daysBefore(1), { program_id: idOf('hive', 'program', { series_key: undefined }), placement_ref_id: null });
  const id = await conversion(person);
  expect((await run(harness, 'hive')).status).toBe(201);
  expect(await creditsOf(harness, 'hive', id)).toEqual(inEvery(UNATTRIBUTED));
});
