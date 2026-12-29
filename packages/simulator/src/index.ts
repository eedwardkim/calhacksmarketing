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
