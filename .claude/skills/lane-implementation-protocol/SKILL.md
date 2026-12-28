---
name: lane-implementation-protocol
description: Protocol for autonomous implementation lanes in the tenant-agnostic attribution platform. Use whenever writing application code for this project.
---

Follow this protocol for implementation lanes:

1. Read the canonical spec and relevant contracts before editing. Do not invent entity names, ref formats, stage models, or connector capabilities outside the spec.
2. Keep the core tenant-agnostic. Tenant-specific behavior belongs in configuration, presets, or connector adapters.
3. Write production-oriented code, not demo code. Preserve security, privacy, idempotency, provenance, and audit invariants.
4. Stay inside the lane ownership boundary. If another package needs a change, define the smallest contract and document the dependency rather than silently redesigning it.
5. Use shared fixtures and add tests for every invariant you touch.
6. Do not commit, push, or create PRs unless explicitly instructed; the orchestrator manages git.
7. Run verification before finishing: focused tests first, then typecheck/lint/build, then the running-app or walking-skeleton verification when applicable.
8. End with a concise lane report: implemented, verification commands/results, deviations, integration risks, and exact next actions.
