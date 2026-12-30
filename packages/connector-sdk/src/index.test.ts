import { describe, expect, it } from 'vitest';
import collisionTenant from '../../../infra/fixtures/golden/org_collision_b.json';
import webhookTenant from '../../../infra/fixtures/golden/org_non_hive.json';
import {
  createConnectorRegistry, defineConnector, isConversionManifest, requiresProgramBinding, webhookGenericConnector, type ConnectorDefinition,
} from './index';

const manifest: ConnectorDefinition['manifest'] = {
  supports_arrival_logging: false,
  supports_edge_wrap: true,
  supports_first_party_cookie: false,
  supports_login_state_carry: false,
  supports_multi_touch: false,
  supports_stage_progress: false,
  supports_incomplete_pii_lookup: false,
  supports_origin_reminders: false,
  supports_self_report: false,
  supports_decision_blindness: false,
  supports_opt_out: false,
  supports_erasure_webhook: false,
  supports_repeat_conversions: true,
  audience_age_policy: 'adult_18_plus',
  data_provenance_class: 'client_supplied',
  required_retention_rules: [{ object_class: 'subject_linkage', anchor: 'program_end_plus_24m' }],
};

describe('defineConnector', () => {
  it('freezes a copy of the manifest, including nested retention rules', () => {
    const connector = defineConnector({ connectorType: 'webhook-generic', manifest });
    expect(connector.manifest).toEqual(manifest);
    expect(connector.manifest).not.toBe(manifest);
    expect(Object.isFrozen(connector)).toBe(true);
    expect(Object.isFrozen(connector.manifest)).toBe(true);
    expect(Object.isFrozen(connector.manifest.required_retention_rules)).toBe(true);
    expect(Object.isFrozen(connector.manifest.required_retention_rules[0])).toBe(true);
  });

  it('rejects a manifest with a missing or an unknown field', () => {
    const { supports_opt_out: _omitted, ...missing } = manifest;
    const define = (candidate: object) => () =>
      defineConnector({ connectorType: 'webhook-generic', manifest: candidate as typeof manifest });
    expect(define(missing)).toThrow();
    expect(define({ ...manifest, supports_everything: true })).toThrow();
  });

  it.each(['', 'Webhook', '1st', 'has space', 'a'.repeat(65)])('rejects connector type %j', (connectorType) => {
    expect(() => defineConnector({ connectorType, manifest })).toThrow(RangeError);
  });
});

describe('webhookGenericConnector', () => {
  it.each([webhookTenant, collisionTenant])('declares exactly what the connection of $fixture stores', ({ tables }) => {
    const connections = tables.flatMap(({ table, rows }) => (table === 'connection' ? (rows as object[]) : []));
    expect(connections).toEqual([
      expect.objectContaining({ connector_type: webhookGenericConnector.connectorType, capability_manifest_json: webhookGenericConnector.manifest }),
    ]);
  });

  it('is a frozen conversion source for wrapped links that a registry accepts', () => {
    const { connectorType, manifest: declared } = webhookGenericConnector;
    expect(Object.isFrozen(declared)).toBe(true);
    expect([isConversionManifest(declared), requiresProgramBinding(declared)]).toEqual([true, true]);
    expect(createConnectorRegistry([webhookGenericConnector]).lookup(connectorType)).toEqual(declared);
  });
});

describe('createConnectorRegistry', () => {
  it('returns the manifest by connector type', () => {
    const registry = createConnectorRegistry([{ connectorType: 'webhook-generic', manifest }]);
    expect(registry.lookup('webhook-generic')).toEqual(manifest);
    expect(registry.connectorTypes()).toEqual(['webhook-generic']);
  });

  it('knows nothing about unregistered or inherited names', () => {
    const registry = createConnectorRegistry([]);
    expect(registry.lookup('webhook-generic')).toBeUndefined();
    expect(registry.lookup('constructor')).toBeUndefined();
  });

  it('refuses duplicates and unvalidated definitions', () => {
    const definition = { connectorType: 'webhook-generic', manifest };
    expect(() => createConnectorRegistry([definition, definition])).toThrow('registered twice');
    const invalid = { ...manifest, audience_age_policy: 'anyone' } as unknown as typeof manifest;
    expect(() => createConnectorRegistry([{ connectorType: 'webhook-generic', manifest: invalid }])).toThrow();
  });
});
