---
name: canonical-spec-guard
description: Check project work against the canonical tenant-agnostic spec before implementation or merge. Use when ambiguity or cross-package drift is possible.
---

Before implementing or merging, verify these invariants:

- organization → program → optional campaign → source_bucket → placement_ref → optional short_binding is the only hierarchy.
- Unattributed is a computed residual, never a linkable bucket.
- One generic conversion-sdk exists; tenant systems are adapters, not core foundations.
- One tenant-configurable program_stage model drives funnel/progress/conversion semantics.
- Wrapped links do not double-hop or double-count.
- Signed click refs and bare fallback have explicit precedence/provenance.
- Click origins and measurement honesty remain separated; uncosted renders as unavailable, never fake zero.
- No tenant-specific names or admissions assumptions leak into core schemas, navigation, workflows, or tests.
- A non-Hive fixture tenant must continue passing from day one.
