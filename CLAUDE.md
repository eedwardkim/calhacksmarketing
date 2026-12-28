# Project instructions for Claude lanes

This repository is a tenant-agnostic marketing attribution, analytics, and leads-management platform. Cal Hacks/Hive are future presets/connectors, never core assumptions.

## Non-negotiables

- Keep the core tenant-agnostic: no tenant-specific names, domains, admissions logic, or hardcoded hackathon assumptions in core schemas, workflows, navigation, or tests.
- Read and follow `docs/canonical-spec.md` when present. Do not invent entity hierarchy, ref formats, stage models, connector capabilities, or deployment topology outside it.
- Use the lane-implementation-protocol, canonical-spec-guard, and running-app-verification skills when relevant.
- Use project subagents for contract, security/privacy, and verification review before declaring work complete.
- No secrets or real personal data in the repository. Use placeholders, synthetic fixtures, and redacted examples only.
- Do not commit, push, or create PRs unless explicitly instructed; Devin orchestrates git.
- Verify behavior, not just compilation: focused tests, typecheck/lint/build, and the walking skeleton or running app where applicable.

## Canonical architecture reminders

- Hierarchy: organization → program → optional campaign → source_bucket → placement_ref → optional short_binding.
- Unattributed is a computed residual, never a linkable source bucket.
- One generic conversion-sdk; tenant systems are adapters.
- One tenant-configurable program_stage model.
- Wrapped links must not double-hop or double-count.
- Cost/honesty semantics are explicit; uncosted is unavailable (`—`), never fake zero.
