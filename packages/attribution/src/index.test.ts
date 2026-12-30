import type { AttributionConversion, AttributionTouch } from '@waggle/contracts/domain';
import { ATTRIBUTION_VIEWS } from '@waggle/contracts/enums';
import { describe, expect, it } from 'vitest';
import gf22 from '../../../infra/fixtures/golden/gf-22.json';
import tenant from '../../../infra/fixtures/golden/org_non_hive.json';
import { ATTRIBUTION_MODEL_VERSION, createAttributionEnginePort, toAttributionTouch } from './index';
import { conversion, id, input, touch, UTM_ONLY } from './testing/fixtures';

const engine = createAttributionEnginePort();

it('names the model version stored on a run', () => {
  expect(ATTRIBUTION_MODEL_VERSION).toBe('waggle-attribution-v1');
});

describe('GF-22', () => {
  const rowsOf = (table: string): Record<string, unknown>[] => tenant.tables.find((entry) => entry.table === table)?.rows ?? [];
  const text = (rows: Record<string, unknown>[], match: Record<string, unknown>, column: string) =>
    String(rows.find((row) => Object.entries(match).every(([key, value]) => row[key] === value))?.[column]);
  const placements = rowsOf('placement_ref');
  const bucketId = text(rowsOf('source_bucket'), { key: 'partner_links' }, 'id');

  function clickedPlacement(refCode: string) {
    const match = { ref_code: refCode };
    return {
      placement_ref_id: text(placements, match, 'id'),
      source_bucket_id: text(placements, match, 'source_bucket_id'),
      campaign_id: null,
    };
  }

  /** The events as ingest stores them: subject, conversion and touch n come from event n. */
  function storedRows() {
    const conversions: AttributionConversion[] = [];
    const touches: AttributionTouch[] = [];
    gf22.events.forEach(({ occurred_at, payload }, i) => {
      const n = i + 1;
      const subject_id = id('subject', n);
      conversions.push(conversion({ id: id('conversion', n), subject_id, entered_at: occurred_at }));
      const inline = payload.inline_ref;
      if (!inline) return;
      const arrivedAt = inline.arrived_at ?? occurred_at;
      if (inline.ref === null) {
        touches.push(touch(n, arrivedAt, { ...UTM_ONLY, subject_id }));
        return;
      }
      const clicked = clickedPlacement(inline.ref);
      const { credit_target: _target, ...stored } = touch(n, arrivedAt, {
        subject_id, placement_ref_id: clicked.placement_ref_id, ref_integrity: 'registry_bare',
      });
      touches.push(toAttributionTouch({ ...stored, clicked, parent: null }));
    });
    return { conversions, touches };
  }

  it('separates an unregistered link, an unattributed conversion and a bare partner click', () => {
    const credits = engine.computeRunCredits(input({ ...storedRows(), views: ['first_touch'] }));
    expect(gf22.expected.first_touch).toHaveLength(3);
    expect(credits).toHaveLength(3);
    const [utm, unattributed, partner] = credits;
    expect(utm).toMatchObject({
      credit_kind: gf22.expected.first_touch[0]?.credit_kind, touch_id: id('touch', 1), ref_integrity: 'utm_only', credit_micros: 1_000_000,
    });
    expect(unattributed).toMatchObject({
      credit_kind: gf22.expected.first_touch[1]?.credit_kind, touch_id: null, credit_micros: gf22.expected.first_touch[1]?.credit_micros,
    });
    expect(gf22.expected.first_touch[2]?.source_bucket_key).toBe('partner_links');
    expect(partner).toMatchObject({
      credit_kind: gf22.expected.first_touch[2]?.credit_kind, touch_id: id('touch', 3), source_bucket_id: bucketId,
      ref_integrity: gf22.expected.first_touch[2]?.ref_integrity, credit_micros: 1_000_000,
    });
  });

  it('marks a signed first touch and a later bare last touch as mixed', () => {
    const { first_touch, last_touch, expected } = gf22.expected.mixed_integrity;
    expect([first_touch, last_touch, expected]).toEqual(['signed_click', 'registry_bare', true]);
    const rows = engine.computeRunCredits(input({
      touches: [
        touch(1, '2026-10-01T10:00:00Z', { ref_integrity: 'signed_click' }),
        touch(2, '2026-10-01T11:00:00Z', { ref_integrity: 'registry_bare' }),
      ],
    }));
    expect(new Set(rows.map((row) => row.view))).toEqual(new Set(ATTRIBUTION_VIEWS));
    expect(rows.every((row) => row.mixed_integrity === expected)).toBe(true);
  });
});
