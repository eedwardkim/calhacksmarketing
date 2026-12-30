import { describe, expect, it } from 'vitest';
import { clickSummary } from './click-label';

describe('clickSummary', () => {
  it.each([
    { mode: 'edge', edge: 1200, origin: 0, label: '1,200 edge clicks' },
    { mode: 'origin', edge: 0, origin: 40, label: '40 origin arrivals' },
    { mode: 'none', edge: 0, origin: 0, label: 'No click tracking' },
    { mode: 'mixed', edge: 100, origin: 40, label: '100 edge · 40 origin' },
  ] as const)('says "$label" for $mode', ({ mode, edge, origin, label }) => {
    expect(clickSummary({ edge_clicks: edge, origin_arrivals: origin, click_origin_mode: mode })).toBe(label);
  });
});
