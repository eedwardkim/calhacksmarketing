import { createConnectorRegistry } from '@waggle/connector-sdk';
import { describe, expect, it } from 'vitest';
import { hiveConnector } from './index';

describe('hiveConnector', () => {
  it('declares all 16 manifest fields', () => {
    expect(Object.keys(hiveConnector.manifest)).toHaveLength(16);
  });

  it('registers under its connector type', () => {
    const registry = createConnectorRegistry([hiveConnector]);
    expect(registry.lookup(hiveConnector.connectorType)?.supports_stage_progress).toBe(true);
  });
});
