import { z } from 'zod';
import {
  CountSchema,
  Iso8601Schema,
  Key32B64Schema,
  KidSchema,
  Ref7Schema,
  Signature64B64Schema,
  UuidSchema,
} from './primitives';

// V3 §3.5. privacy_mode, cookie_mode and allow_bare_fallback are absent on purpose: the origin reads
// them from its own configuration, and the strict schemas keep them from being added remotely.

export const RegistryActiveRefSchema = z.strictObject({
  ref_code: Ref7Schema,
  placement_ref_id: UuidSchema,
  is_nurture: z.boolean(),
  version: CountSchema,
});
export type RegistryActiveRef = z.infer<typeof RegistryActiveRefSchema>;

export const RegistryRetiredRefSchema = z.strictObject({
  ref_code: Ref7Schema,
  placement_ref_id: UuidSchema,
  retired_at: Iso8601Schema,
});
export type RegistryRetiredRef = z.infer<typeof RegistryRetiredRefSchema>;

export const RegistryEdgeVerifyKeySchema = z.strictObject({
  kid: KidSchema,
  key_b64: Key32B64Schema,
  valid_from: Iso8601Schema,
  verify_until: Iso8601Schema.nullable(),
});
export type RegistryEdgeVerifyKey = z.infer<typeof RegistryEdgeVerifyKeySchema>;

/** The bytes covered by the signature: RFC 8785 JCS of this object. */
export const RegistrySnapshotBodySchema = z.strictObject({
  snapshot_version: CountSchema,
  program_key: z.string().min(1),
  org_id: UuidSchema,
  issued_at: Iso8601Schema,
  signing_kid: KidSchema,
  active: z.array(RegistryActiveRefSchema),
  retired: z.array(RegistryRetiredRefSchema),
  edge_verify_keys: z.array(RegistryEdgeVerifyKeySchema),
});
export type RegistrySnapshotBody = z.infer<typeof RegistrySnapshotBodySchema>;

export const SignedRegistrySnapshotSchema = RegistrySnapshotBodySchema.extend({
  signature: Signature64B64Schema,
});
export type SignedRegistrySnapshot = z.infer<typeof SignedRegistrySnapshotSchema>;
