import { readFileSync } from 'node:fs';
import {
  ConnectorCapabilityManifestSchema, CookieModeSchema, PrivacyModeSchema, Ref7Schema, UuidSchema,
} from '@waggle/contracts';
import type { LandingRules, OriginProgramConfig } from '@waggle/conversion-sdk';
import { z } from 'zod';

/** Baseline synthetic tenants shared by the simulators and the golden fixtures (V3 §11). */
export const SIMULATED_TENANTS = {
  /** Exercises all 16 manifest capabilities. */
  progressOrigin: 'org_hive_demo',
  /** Repeatable conversions reported inline: no /r/, no section progress, no decision blindness. */
  repeatConversions: 'org_non_hive',
  /** Publishes the same codes on a shared host. */
  hostCollision: 'org_collision_b',
} as const;

export type SimulatedTenantKey = (typeof SIMULATED_TENANTS)[keyof typeof SIMULATED_TENANTS];

export interface SimulatedStage {
  key: string;
  label: string;
  isPrimaryGoal: boolean;
  isReversible: boolean;
  isFunnelEligible: boolean;
  isRepeatable: boolean;
  /** In order. Empty for a stage without section progress. */
  sections: { key: string; label: string }[];
}

export interface SimulatedPlacement {
  id: string;
  refCode: string;
  isNurture: boolean;
}

export interface SimulatedTenant {
  orgId: string;
  /** The program that the connection of the tenant reports to. */
  program: { id: string; key: string } & OriginPolicy;
  manifest: OriginProgramConfig['manifest'];
  /** In funnel order. */
  stages: SimulatedStage[];
  placements: SimulatedPlacement[];
  landing: LandingRules;
}

/** Settings that a real origin keeps for itself (V3 §3.5). */
export type OriginPolicy = Pick<OriginProgramConfig, 'privacyMode' | 'cookieMode' | 'allowBareFallback'>;

// Rows leave out what the database fills in, so the defaults here are those of the `program` table.
const ProgramRow = z.object({
  id: UuidSchema,
  slug: z.string().min(1),
  privacy_mode: PrivacyModeSchema.default('M0'),
  cookie_mode: CookieModeSchema.default('off'),
  allow_bare_fallback: z.boolean().default(true),
});
const StageRow = z.object({
  id: UuidSchema,
  program_id: UuidSchema,
  key: z.string().min(1),
  label: z.string().min(1),
  position: z.int(),
  is_primary_goal: z.boolean(),
  is_reversible: z.boolean(),
  is_funnel_eligible: z.boolean(),
  is_repeatable: z.boolean(),
});
const SectionRow = z.object({ stage_id: UuidSchema, section_key: z.string().min(1), label: z.string().min(1), position: z.int() });
const ConnectionRow = z.object({ program_id: UuidSchema, capability_manifest_json: ConnectorCapabilityManifestSchema });
const PlacementRow = z.object({ id: UuidSchema, program_id: UuidSchema, ref_code: Ref7Schema, is_nurture: z.boolean() });
const DestinationRow = z.object({ landing_url_pattern: z.url(), allowed_path_prefixes: z.array(z.string().startsWith('/')).min(1) });

const FixtureSchema = z.object({
  org_id: UuidSchema,
  tables: z.array(z.object({ table: z.string(), rows: z.array(z.unknown()) })),
});

const GOLDEN_FIXTURES = new URL('../../../infra/fixtures/golden/', import.meta.url);

/** Reads the names of a tenant from its golden fixture, so that none of them is repeated in code. */
export function loadTenant(key: SimulatedTenantKey): SimulatedTenant {
  const fixture = FixtureSchema.parse(JSON.parse(readFileSync(new URL(`${key}.json`, GOLDEN_FIXTURES), 'utf8')));

  function rows<Row>(table: string, schema: z.ZodType<Row>): Row[] {
    return fixture.tables.filter((entry) => entry.table === table).flatMap((entry) => entry.rows.map((row) => schema.parse(row)));
  }
  function first<Row>(table: string, candidates: Row[]): Row {
    const [row] = candidates;
    if (row === undefined) throw new Error(`fixture ${key} has no matching row in ${table}`);
    return row;
  }

  const connection = first('connection', rows('connection', ConnectionRow));
  const program = first('program', rows('program', ProgramRow).filter(({ id }) => id === connection.program_id));
  const destination = first('destination', rows('destination', DestinationRow));
  const sections = rows('program_stage_section', SectionRow).sort(byPosition);
  const ofProgram = (row: { program_id: string }) => row.program_id === program.id;

  return {
    orgId: fixture.org_id,
    program: {
      id: program.id,
      key: program.slug,
      privacyMode: program.privacy_mode,
      cookieMode: program.cookie_mode,
      allowBareFallback: program.allow_bare_fallback,
    },
    manifest: connection.capability_manifest_json,
    stages: rows('program_stage', StageRow).filter(ofProgram).sort(byPosition).map((stage) => ({
      key: stage.key,
      label: stage.label,
      isPrimaryGoal: stage.is_primary_goal,
      isReversible: stage.is_reversible,
      isFunnelEligible: stage.is_funnel_eligible,
      isRepeatable: stage.is_repeatable,
      sections: sections.filter(({ stage_id }) => stage_id === stage.id).map((section) => ({ key: section.section_key, label: section.label })),
    })),
    placements: rows('placement_ref', PlacementRow).filter(ofProgram).map((placement) => ({
      id: placement.id,
      refCode: placement.ref_code,
      isNurture: placement.is_nurture,
    })),
    landing: {
      defaultPath: new URL(destination.landing_url_pattern).pathname,
      allowedPathPrefixes: destination.allowed_path_prefixes,
    },
  };
}

function byPosition(a: { position: number }, b: { position: number }): number {
  return a.position - b.position;
}

/** The namespace that the golden events use as well. */
const IDENTITY_NAMESPACE = 'origin';

export function originConfig(tenant: SimulatedTenant, policy: Partial<OriginPolicy> = {}): OriginProgramConfig {
  const { id, key, ...stored } = tenant.program;
  return {
    orgId: tenant.orgId,
    programId: id,
    programKey: key,
    identityNamespace: IDENTITY_NAMESPACE,
    manifest: tenant.manifest,
    ...stored,
    ...policy,
  };
}
