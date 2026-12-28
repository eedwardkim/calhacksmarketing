---
name: running-app-verification
description: Verify changes against the running application and walking skeleton rather than tests alone. Use after meaningful implementation changes.
---

Verify behavior end to end:

1. Install dependencies and run focused tests.
2. Run typecheck, lint, and build.
3. Start required local services such as Postgres when needed.
4. Exercise the walking skeleton or affected running app flow.
5. Inspect actual outputs/state, not only exit codes.
6. Report exactly what was verified, what was not, and any reproducible failure.
