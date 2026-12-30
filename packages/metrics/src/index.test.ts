import { describe, expect, it } from 'vitest';
import {
  applySuppression,
  computeCostBreakdown,
  computeReconciliation,
  computeWarmth,
  createMetricsEnginePort,
} from './index';

describe('createMetricsEnginePort', () => {
  it('exposes the four port functions', () => {
    expect(createMetricsEnginePort()).toEqual({ computeCostBreakdown, computeWarmth, computeReconciliation, applySuppression });
  });
});
