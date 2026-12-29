import type { ConnectorCapabilityManifest } from './manifest';

/** The Incomplete view exists only for programs with a connector that reports stage progress (§7.2). */
export function isIncompleteViewEnabled(
  manifests: Iterable<Pick<ConnectorCapabilityManifest, 'supports_stage_progress'>>,
): boolean {
  for (const manifest of manifests) {
    if (manifest.supports_stage_progress) return true;
  }
  return false;
}
