# LANE_PACKETS.md — Execution Plan for the Next Claude 5-Hour Window

**Status:** Execution blueprint only (zero application code written here).
**Target repo:** `/home/ubuntu/repos/calhacksmarketing` (branch `devin/core-bootstrap`, base commit `778bcd3`).
**Orchestration tooling:** `/home/ubuntu/calhacks-planning/lane_runner.py` + `git worktree` + local Claude agents/skills (`~/.claude/agents/`, `~/.claude/skills/`).
**Primary goal:** Finish and gate **`B0`**, then fan out **7 conflict-free parallel Claude lanes (`L1`–`L7`)** with minimal re-reading, strict ownership boundaries, continuous verification, and a full 5-tool red-team loop inside a single 5-hour window.

---

## 0. Source-of-Truth Precedence & Do-Not-Read List

**DO NOT READ** these contradictory historical files from any coding lane:
- `CALHACKS_MEGAPLAN.md`
- `CALHACKS_MEGAPLAN_FALLBACK.md`
- `working_merge.md`
- `final_candidate_before_user_feedback.md`
- `architecture.md`, `attribution.md`, `product.md`, `critic.md`, `market.md`

### Active Rulings Locked Into This Plan (Superseding Older Audit Text)

| Topic | Locked Ruling |
|---|---|
| **Authority & Autonomy** | Autonomous implementation of the **tenant-agnostic core** is approved (`final_requirements_checklist.md` #14). No prompts for routine engineering choices; escalate only external blockers or irreversible risks. Devin writes **zero application code**; Claude writes all code. |
| **Repo Visibility** | **Public pushing to `calhacksmarketing` is allowed** (`user_feedback.md`). Do **not** block implementation or backups on privatizing the repo. Enforce strict **no-secrets / no-real-PII / no-sensitive-fixture** hygiene instead (CI secret scan + synthetic fixtures only). |
| **Usage & Model Posture** | **95% of 5-hour Claude window** (not 50%). **`claude-opus-5-6` does NOT support fast mode** (runs standard speed even if `fastMode: true` is set)—**never downgrade implementation lanes** for fast mode. Default coding lanes: `claude-opus-5-6` + `--effort ultracode` + parallel worktrees. Synthesis/deep review: `Fable 5.2` + `--effort ultracode` (use `--fast` only on supported models for mechanical/latency-sensitive tasks). Independent red team: **Gemini Helium XHigh** (`gemini-helium-xhigh`). |
| **Affiliate & Wire Model** | Simple external affiliate placement refs (`go./<slug>` or `<origin>/r/<ref>`). Internal wire format by default: **compact signed click refs**. Bare registry refs are **degraded fallback** only (`ref_integrity='registry_bare'`). |
| **Hop Topology** | **Zero `go.` → `/r/` double-hop or double-logging.** Wrapped links (`go.` or shared tenant host) 302 directly to origin landing route (`?ref=<signed_click>`), enqueue asynchronously at edge; origin **global middleware** verifies edge signature, sets `__Host-` cookie, skips arrival log. `/r/<ref>` serves **direct** origin links only. High-stakes QR, bio, and email links stay on edge `go.` for outage isolation. |
| **Hive Privacy Policy** | Pre-M2 **compliance gate only**, not an architecture constraint. Build the full affiliate/cookie system. (`Stalled Apps` transient PII notice must be added before M2 production launch.) |
| **Hierarchy & Core** | Tenant-agnostic first: `organization → program → optional campaign → source_bucket → placement_ref → optional short_binding`. `Unattributed` is a computed residual, never a linkable bucket or "Direct". Generic `packages/conversion-sdk/`; **zero `packages/hive-sdk/`**. Hive is one adapter built only after Phase 0 repo read + device matrix. |
| **Navigation & UI** | Cal Hacks preset top-level nav: **`Links`, `Stalled Apps`, `Overview`, `Learnings`, `Settings`** (internally route `/incomplete`, capability-gated so non-Hive tenants hide/disable it cleanly). Locked dark hairline Linear/Vercel grammar (`#0e0e0e` / `#141414` / `#1c1c1c`, `1px solid rgba(255,255,255,0.08)` hairlines, no shadows, no pill farms, tabular-nums, mono slugs, uncosted `—` never `$0.00`, WCAG 2.2 AA, forced white QR quiet zone ≥4 modules). |
| **Field Ops Demoted** | Mandatory 40-building flyer QRs, bulk WASM PDF sheets (S8), and volunteer phone mode (S33) are **out of core** (optional Phase 3+ plugins). Single-bucket SVG/PNG QR download stays in Phase 1. |
| **Deployment Model** | Local-first Docker Compose (`$0`) → CF Workers Paid edge (`$5/mo` cash) + Azure ACA `web` + ACA Job `worker` (5-min cron) + PG Flex `B1ms` (32 GB, HA off, no PgBouncer) + external Blob/R2 `erasure_ledger` + `ghcr.io` + Log Analytics (100 MB/day cap). Everything else deferred. |

---

## 1. Five-Hour Claude Window Execution Map

```mermaid
flowchart LR
  B0["H1: T+0:00-1:00\nB0 Bootstrap\n(1 Opus 5.6 ultracode lane)"] --> GATE{"B0 Gate\n4 checks + tag b0-green"}
  GATE -->|Green| W2A["H2-H3: T+1:05-2:55\nWave 2A Core Fan-Out\nL1, L2, L3, L4, L5"]
  GATE -->|Green + slots ok| W2B["H2-H3: Wave 2B\nL6, L7 (start w/ W2A\nor as slots free)"]
  W2A --> MT["H4: T+2:55-3:55\nMerge Train Batches 1-4\n+ Live UI Wire + Verify"]
  W2B --> MT
  MT --> RT["H5: T+3:55-5:00\n5-Tool Red-Team Loop\n+ Patch Pass + Checkpoint"]
```

| Window Block | Time | Goal | Active Lanes | Exit Milestone |
|---|---|---|---|---|
| **Hour 1** | `T+0:00 – T+1:00` | Execute & gate `B0` | 1 (`b0`) + quick reviewers | `b0-green` tag pushed; zero P0/P1 blockers |
| **Hours 2–3** | `T+1:05 – T+2:55` | Parallel implementation | Tier 1: `L1, L2, L3, L4, L5`; Tier 2: `L6, L7` (all 7 in parallel if quota/concurrency holds, else queue `L6, L7` into first freed slots) | All lane reports ready + unit/focused tests green in own worktrees |
| **Hour 4** | `T+2:55 – T+3:55` | Conflict-free merge train | Orchestrator + `verification-runner` (+ quick L5 wire-up pass if needed) | Batches 1→4 merged on `integration`, walking skeleton + non-Hive tenant green against running app |
| **Hour 5** | `T+3:55 – T+5:00` | Red-team loop + fixes | `contract-guardian`, `security-privacy-auditor`, `verification-runner`, `claude ultrareview`, `gemini-helium-xhigh` → ≤1 patch lane | All P0/P1 closed, clean merge to `devin/core-bootstrap`, handoff summary written |

**Hard rule:** If `B0` runs past `T+1:15`, **do not** prematurely fan out `L1`–`L7`. Trim B0 scope? **No**—keep contracts/tenancy/fixtures intact and push L6/L7 to the next window rather than spawning parallel lanes on broken contracts.

---

## 2. Standard Preamble (Paste Verbatim Into Every Claude Lane)

```markdown
## STANDARD LANE PREAMBLE (BINDING)
- Role: Autonomous coding lane in `/home/ubuntu/repos/calhacksmarketing` (or your assigned git worktree). Devin orchestrates and merges; you write production-oriented code and tests.
- Model/effort posture: You are running Opus 5.6 + ultracode (standard speed; do NOT assume fast mode accelerates Opus 5.6). Focus effort on correctness, invariants, and minimal diffs.
- DO NOT read `CALHACKS_MEGAPLAN*.md`, `working_merge.md`, `final_candidate_before_user_feedback.md`, or historical audit transcripts. Read ONLY the exact input files listed in your packet (plus `CANONICAL_SPEC.md` if present).
- Follow skills: `lane-implementation-protocol`, `canonical-spec-guard`, and `running-app-verification` (in `.claude/skills/` or `~/.claude/skills/`).
- Canonical invariants (non-negotiable):
  1. Hierarchy: `organization -> program -> optional campaign -> source_bucket -> placement_ref -> optional short_binding`. `Unattributed` is a computed residual, NEVER a linkable bucket or "Direct".
  2. Tenant-agnostic core first. Zero `hive-sdk`, zero Cal Hacks/hackathon hardcoding in core schemas, engines, nav logic, or core tests. A non-Hive fixture tenant must keep passing.
  3. One `program_stage` spec (order, terminal, reversible, funnel_eligible, decision_blind, section_progress). One generic `packages/conversion-sdk/` with capability flags.
  4. Wire refs: simple external placement refs; compact signed click refs internally by default; bare refs degraded fallback (`ref_integrity='registry_bare'`). ZERO `go.` -> `/r/` double-hop or double-logging.
  5. Separate `click_origin` (`edge`/`origin`/`none`/`mixed`) and `measurement_basis` (`measured`/`reported`/`estimated`/`unavailable`). Uncosted renders as `—`, NEVER `$0.00`.
  6. Security/privacy: explicit `SET LOCAL` tenant transaction wrapper on every tenant query; `graphile_worker` outside tenant RLS; no persistent applicant emails in core DB; no essays/resumes; no per-person email open tracking; `linkedin_api` excluded at runtime query layer from `rollup_sealed`, AI/MCP, and long-retention exports; external `erasure_ledger` outside PG backup domain.
  7. Public repo hygiene: NEVER commit real secrets, API keys, PATs, `.env` values, real emails, student PII, or private org credentials. Synthetic fixtures only (`@example.invalid`).
- Ownership & git rules:
  - Edit ONLY paths listed under **Owned Paths**. Treat **Read-Only Shared** and root `package.json` / `pnpm-lock.yaml` / `tsconfig.base.json` / `packages/contracts/**` / `packages/db/src/schema/**` as **frozen**.
  - If you need a shared-file or contract change, DO NOT edit it—write the minimal patch proposal into `CONTRACT_CHANGE_REQUEST.md` inside your owned directory and continue using the existing contract.
  - DO NOT run `git commit`, `git push`, `git rebase`, or create PRs. Leave clean working-tree edits for the orchestrator.
- Finish criteria: Run your packet's focused tests, typecheck, lint, build, and running-app/skeleton check where applicable. End with a concise report containing EXACTLY:
  1. `IMPLEMENTED` (files changed + summary)
  2. `VERIFIED` (exact commands + exit codes + key observed outputs)
  3. `NOT_VERIFIED` (anything skipped + why)
  4. `CONTRACT_CHANGE_REQUESTS` (`none` or exact minimal delta)
  5. `INTEGRATION_RISKS` (concrete edge cases/assumptions)
  6. `NEXT_ACTIONS` (≤3 bullets)
```

---

## 3. B0: Canonical Bootstrap Slice — Completion Checklist & Gate

**Owner:** Single lane (`b0`) on `/home/ubuntu/repos/calhacksmarketing`, branch `devin/core-bootstrap`.
**Model:** `claude-opus-5-6`, `--effort ultracode` (no `--fast`).
**Target duration:** `50–65 minutes` (Hard stop before any `L1`–`L7` worktree launches).
**Inputs:** `LANE_PACKETS.md` (§0, §2, §3), `CANONICAL_SPEC.md` (if generated by T+0:00; otherwise derive directly from §3.1 below without opening `working_merge.md`), `~/.claude/agents/*.md`, `~/.claude/skills/*/SKILL.md`.

### 3.1 Frozen Decisions B0 Must Encode in Code & Contracts

1. **Workspace & pre-installed deps** (eliminates post-B0 `pnpm-lock.yaml` churn):
   - TypeScript monorepo (`pnpm` workspaces) with exact directories:
     `packages/contracts/`, `packages/db/`, `packages/conversion-sdk/`, `packages/connector-sdk/`, `packages/auth/`, `packages/vault/`, `packages/attribution/`, `packages/metrics/`, `packages/warmth/`, `packages/costs/`, `packages/ingest/`, `packages/simulator/`, `packages/governance/`, `packages/qr/`, `packages/connectors/hive/`, `packages/connectors/sendgrid/`, `apps/web/`, `apps/edge/`, `apps/worker/`, `infra/`, `fixtures/`, `scripts/verify/`, `.claude/agents/`, `.claude/skills/`.
   - Pre-install core runtime & test deps (Zod, PG driver + Drizzle or Kysely/raw typed SQL—pick **one** cleanly, Graphile Worker, Vitest, Playwright/check tooling, QR SVG/PNG lib, Hono/Wrangler/Miniflare for edge, Next.js App Router + Tailwind CSS v4 or CSS vars, Recharts/lightweight SVG chart primitive, Lucide icons or minimal SVGs). Commit `pnpm-lock.yaml` **once** in `b0-green`.
   - Mirror `~/.claude/agents/{contract-guardian,security-privacy-auditor,verification-runner}.md` and `~/.claude/skills/{lane-implementation-protocol,canonical-spec-guard,running-app-verification}/SKILL.md` into repo `.claude/`.
2. **Canonical entity model (`packages/contracts/src/entities.ts` + `packages/db/migrations/0001_b0_core.sql`):**
   - `organization` → `program` (with `series_key`, `timezone`, `state`: `draft|open|closed|archived`, `hourly_rate` moved into optional preset config rather than mandatory column) → optional `campaign` (cross-bucket push) → `source_bucket` → `placement_ref` (`kind`: `universal|child`, optional `angle`, `format`) → optional `short_binding` (`host_id`, `code` **globally unique per `host_id`**, NEVER `(org_id, host)`! Resolve `org_id` from lookup).
   - Separate `origin_endpoint` pattern from `short_binding` so one logical `placement_ref` can carry both an optional direct origin URL and an optional wrapped short URL.
   - `Unattributed` is **computed** (conversions with 0 bound touches), never a `source_bucket` row.
   - `subject` unique on `(org_id, identity_namespace, external_subject_id)` with `subject_hmac_key_version` + `referrer_subject_id` / `origin_program_id`.
   - `program_stage` table/spec (single unified definition: `key`, `label`, `order_index`, `is_terminal`, `is_reversible`, `funnel_eligible`, `decision_blind`, `is_section_progress`). Zero duplicate `pipeline_stage` for applicants/subjects.
   - `conversion` allows `allows_repeat_conversions` flag on `program`/`connector`: either unique `(org_id, subject_id, program_id, stage_key)` when `false` (admissions) or unique `(org_id, subject_id, program_id, stage_key, conversion_instance_id)` when `true` (RSVPs/purchases).
   - `event` partitioned monthly + **bounded monthly-partitioned `event_dedupe`** matching replay/retention window.
   - `touch` includes `click_id` (`cid`), `touch_status` (`click|shared|carry`), `ref_integrity`, `click_origin`, `is_nurture`, `carried_by`.
   - `cost_entry` with explicit `supersession_scope` (`drop|bucket_period|child_ref`) and `cost_status` (`actual|preset`).
   - `attribution_run` (`run_id`, `program_id`, `status`, `created_at`) + `program.current_attribution_run_id` pointer + `attribution_credit` keyed by `run_id` (enables atomic pointer swap).
   - `rollup_daily` uses generic `origin_arrival_count` + `edge_click_count` (never `hive_arrivals`).
   - `rollup_sealed` has explicit constraint/comment + query-layer filter forbidding `provenance='linkedin_api'`.
   - `provenance` + `delete_by` mixins on connector-ingested tables; `audit_log` table (append-only for `app_web`/`app_worker`).
   - **External `erasure_ledger` contract** (`packages/contracts/src/erasure.ts`): keyed-hash entries only, interface targeting off-DB Blob/R2 storage (never inside primary PG backup domain).
3. **Tenancy & DB roles (`packages/db/src/tx.ts` + `0001_b0_core.sql`):**
   - Roles: `migrator` (owns schema), `app_web` (`NOBYPASSRLS`, pool max 5–8), `app_worker` (`NOBYPASSRLS`, pool max 3–5).
   - `withTenantTx(pool, orgId, fn)` enforcing `BEGIN`, `SET LOCAL app.org_id = $1`, `SET LOCAL ROLE`, `COMMIT`/`ROLLBACK`. Zero raw global pool exports for tenant tables.
   - Separate `graphile_worker` schema with no tenant RLS policies.
   - RLS enabled + `FORCE ROW LEVEL SECURITY` on every tenant table; negative cross-tenant isolation test passes.
4. **Connector capability manifest & `conversion-sdk` contract (`packages/contracts/src/connector.ts`):**
   - Flags: `supports_arrival_logging`, `supports_cookie_binding`, `supports_stage_progress`, `supports_incomplete_pii_lookup`, `supports_origin_reminders`, `supports_decision_blindness_firewall`, `supports_opt_out`, `supports_erasure_webhook`, `allows_repeat_conversions`.
   - Generic ingest event envelope (`touch.bound`, `origin.arrival`, `edge.click`, `stage.progressed`, `conversion.recorded`, `conversion.reversed`, `subject.deleted`, `email.batch_summary`). **No `application.*`/`attendance.*` hardcoded in core enums**—those are stage keys configured by the Cal Hacks preset!
   - Cal Hacks preset (`fixtures/presets/calhacks.ts`) defines `Cal Hacks 14.0` stages (`Profile`, `Short Essays`, `Resume`, `Submitted`, `Checked In`), default big source buckets (Campus Flyers QR, Instagram Bio & Stories, Email Blasts, Club Partners, Discord & Community, LinkedIn — **no `Unattributed` bucket**!), display label `"Stalled Apps"` for `/incomplete`, and `series_key='calhacks'`.
   - Non-Hive preset (`fixtures/presets/non_hive_events.ts`) defines a repeat-conversion / no-`/r/` / no-draft-autosave / no-admissions-firewall tenant (e.g., community RSVP/workshop org using CSV/webhook conversions) so generalizability is proven on day 1.
5. **Signed click ref wire spec + shared test vectors (`packages/contracts/src/signed-ref.ts` + `fixtures/ref-vectors.json`):**
   - Alphabet: URL-safe base64url (no padding). Format: `<ver>.<kid>.<payload>.<sig>` (compact, QR-friendly, ≤~64 chars typical).
   - Fields in payload: `binding_ref` (canonical placement ref), `cid` (random compact click ID, 64–80 bits), `iat` (epoch seconds), `exp` (configurable TTL; default 7d–60d documented explicitly per link class with `is_nurture` flag), `origin_mode` (`e`=edge, `o`=origin), `flags` (e.g., fallback/preview).
   - **Key-custody honesty rule:**
     - Default for trusted first-party origins (e.g., Hive): truncated HMAC-SHA256 (128-bit = 22 chars) with separate `edge_mint_kid` vs. `origin_mint_kid`; **explicitly documented** that symmetric HMAC protects against client URL tampering across hops, NOT forgery by a compromised origin holding the shared secret.
     - Optional untrusted-origin mode reserved in `ver='2'` (`Ed25519` asymmetric verify-only; documented as longer URL).
   - **Precedence & dedupe rules:**
     - `click` vs. `shared`: first distinct `subject_id` binding a `cid` earns `click`; later distinct `subject_id`s binding the same `cid` earn `shared` (never double-counted as separate clicks).
     - `retired` vs. `unknown_new`: explicit revocation list rejects `retired`; absent from stale snapshot + valid signature accepts as `unverified` (`ref_integrity='signed_click'`, flagged pending registry reconcile).
     - Bare fallback (`ref_integrity='registry_bare'`): accepted only when signed ref absent/unusable; **cannot overwrite** an intact signed `last_acquisition` touch without explicit degradation flag; UI shows mixed badge text when first=signed and last=bare.
     - Nurture guard: `is_nurture=true` never overwrites a non-nurture `last_acquisition` slot.
     - Shared test vectors in `fixtures/ref-vectors.json`: valid edge signed click, valid origin signed click, tampered sig, expired TTL, unknown key ID, `retired`, `unknown_new`, bare fallback, `via` relay parent, duplicate `cid` (`click` vs. `shared`), malformed/truncated.
6. **Locked semantic & honesty enums (`packages/contracts/src/enums.ts`):**
   - `measurement_basis`: `measured | reported | estimated | unavailable`
   - `click_origin`: `edge | origin | none | mixed`
   - `ref_integrity`: `signed_click | origin_signed | registry_bare | utm_only`
   - `cost_status`: `actual | preset | uncosted` (`uncosted` formats strictly as `—`, never `$0.00`)
   - `attribution_view`: `first | last` (neither labeled canonical)
   - `warmth_population`: `contact | applicant` (separate deterministic ladders)
   - `provenance`: `first_party | client_supplied | sendgrid_aggregate | instagram_api | x_api | linkedin_api | manual`
   - Shared UI design tokens (`packages/contracts/src/tokens.ts`): `#0e0e0e`, `#141414`, `#1c1c1c`, `rgba(255,255,255,0.08)`, `rgba(255,255,255,0.06)`.
7. **Golden multi-tenant fixtures (`fixtures/golden/`):**
   - Both **Hive-like** and **non-Hive** tenants, synthetic `@example.invalid` only, covering: edge-wrapped signed click, direct `/r/` signed click, bare fallback, `via` relay, carry hit, `unknown_new`, `retired`, expired sig, mixed-origin bucket (`edge` + `origin` + `unmeasurable`), uncosted bucket, superseded cost preset, `linkedin_api` canary row (with `delete_by`), `client_supplied` row, reversible withdrawal/resubmission, cross-cycle returning vs. new vs. referred (`referrer_subject_id`), `subject.deleted`, copied URL `click` vs. `shared`, nurture email click after acquisition touch.
8. **End-to-end walking skeleton (`scripts/verify/walking-skeleton.ts` + minimal `apps/web`, `apps/edge`, `packages/db`, `packages/attribution`):**
   - Single automated flow in CI against local Postgres:
     1. Seed org + program + bucket + universal placement ref + short binding (shared host).
     2. Publish `(host, ref)` + `program_state:<program_id>` to in-memory/local KV mock.
     3. Edge mock resolves wrapped link → 302 directly to origin landing route w/ signed click ref (**assert single hop, NOT `/r/`**).
     4. Origin mock global middleware verifies signature, sets `__Host-` cookie (unit/HTTP header assert), skips arrival log, binds subject, emits `touch.bound` + `conversion.recorded`.
     5. Core ingests, dedupes, writes one versioned `attribution_run` and swaps pointer, emits 1 First/Last credit row.
     6. `apps/web` renders **1 dark-hairline row** (`#0e0e0e`, right-aligned `tabular-nums`, `—` uncosted, provenance text) serving both HTTP 200 and smoke check.
     7. Second pass loads **non-Hive fixture tenant**: asserts zero `Stalled Apps` tab rendered (capability off), zero Cal Hacks copy leaking, and valid repeat-conversion credit row.

### 3.2 Exact B0 Verification Gate (ALL Must Pass Before Tagging `b0-green`)

Run from `/home/ubuntu/repos/calhacksmarketing`:
- [ ] `pnpm install --frozen-lockfile` succeeds (after committing lockfile once).
- [ ] `pnpm typecheck && pnpm lint && pnpm build` exit 0.
- [ ] Local Postgres boots cleanly; `0001_b0_core.sql` migrates up cleanly; `withTenantTx` negative RLS test proves Org A cannot read/write Org B rows (including via `app_web` and `app_worker` roles); `graphile_worker` schema works outside tenant RLS.
- [ ] Shared-host global ref collision test passes (Org A & Org B cannot hold identical `code` on same `host_id`).
- [ ] `fixtures/ref-vectors.json` passes 100% of signed-ref parse/verify/tamper/expiry/`retired`/`unknown_new`/`click`-vs-`shared`/bare-fallback tests.
- [ ] `pnpm verify:skeleton` passes **both** Hive-like tenant pass (single-hop assert, 1 dark-hairline row, `—` uncosted) **and** non-Hive tenant pass (zero `"Stalled Apps"` / Hive strings, repeat conversion succeeds).
- [ ] Static check confirms zero `hive-sdk`, zero real secrets/tokens, zero non-`.invalid` emails in `fixtures/`, zero `working_merge.md` copies inside repo.
- [ ] **Reviewer Gate:**
  - `contract-guardian` → 0 P0/P1 findings
  - `security-privacy-auditor` → 0 P0/P1 findings
  - `verification-runner` → confirms commands above against actual running PG + web server
  - Quick `gemini-helium-xhigh` delta audit on `packages/contracts/` + `0001_b0_core.sql` → 0 P0/P1 blockers
- [ ] Orchestrator commits cleanly and creates git tag: `git tag b0-green`.

### 3.3 Phase 0 External Dependencies (What Blocks vs. Does NOT Block Post-B0 Lanes)

- **Does NOT block `L1`–`L7`:** Hive repo access, Hive device login matrix, DNS `go.hackberkeley.org`, Azure subscription approval, X/LinkedIn/Meta/SendGrid app tokens, privacy-policy update. All post-B0 core lanes build and verify against local Postgres, Miniflare/Wrangler, mocks, and `fixtures/golden/`.
- **STRICTLY blocks live integration / M2:**
  - Real `packages/connectors/hive/` auth/middleware/endpoint adapter (stays a typed contract stub in `L4` until Hive repo read + real-device matrix incl. `form_post` OAuth & `Set-Cookie` on 200 vs. 302).
  - Real Azure/CF provisioning (see §8 credits governance gate).
  - Pre-M2 privacy policy update (incl. `Stalled Apps` transient PII notice) + IG/LinkedIn 90-day history export.

---

## 4. Post-B0 Parallel Lane Packets (`L1`–`L7`)

**Common launch rule:** Every lane runs in its **own git worktree** branched from `b0-green`, receives **§2 Standard Preamble + its packet below**, runs `claude-opus-5-6` + `--effort ultracode` (NO `--fast`), and reads **zero** historical mega-plan files.

> **Concurrency sizing:** Start **Tier 1 (`L1, L2, L3, L4, L5`)** simultaneously right after `b0-green`. Start **Tier 2 (`L6, L7`)** in the same wave if your Claude session handles 7 parallel streams cleanly under 95% window burn; otherwise launch `L6` and `L7` the instant the first Tier 1 lanes complete (~`T+2:10`).

---

### Packet L1 — Auth, RBAC, Secrets Vault & Connector Framework

- **Model / Wave:** `claude-opus-5-6` + `--effort ultracode` · Wave 2A (Tier 1) · **Merge Batch 1**
- **Read inputs (minimal):** `LANE_PACKETS.md` (§2 + L1), `packages/contracts/src/{entities,connector,enums}.ts`, `packages/db/src/tx.ts`, `packages/db/migrations/0001_b0_core.sql`.
- **Owned paths (write):** `packages/auth/**`, `packages/vault/**`, `packages/connector-sdk/**`, `apps/web/src/app/api/auth/**`, `apps/web/src/app/api/connectors/**`, `apps/web/src/app/api/settings/**`, `packages/db/migrations/0010_*.sql`–`0019_*.sql`.
- **Read-only shared:** `packages/contracts/**`, `packages/db/src/**`, `fixtures/golden/**`.
- **Forbidden paths:** `apps/edge/**`, `packages/attribution/**`, `packages/conversion-sdk/**`, `apps/web/src/app/(app)/**`, `apps/worker/**`, `infra/**`, root `package.json`/`pnpm-lock.yaml`.
- **Deliverables:**
  1. Org-scoped session/auth layer (zero anonymous sessions for unauthenticated/bot hits; `HttpOnly; Secure; SameSite=Lax` cookies; CSRF protection on mutations).
  2. RBAC + **review-window mutual exclusion mutex** (generic `decision_blind` role vs. `incomplete_outreach` role; enforces mutual exclusion during configured active review window; logs every denial & role change to `audit_log`; honest code comment that role+window mutex cannot stop off-system second accounts or pre-review downloaded CSVs).
  3. **Web-encrypt / worker-decrypt vault** (`packages/vault/`): envelope encryption with separate `web` encrypt-only key handle vs. `worker` decrypt key handle; admin **step-up auth check** + `audit_log` entry on every live credential replacement/rotation (explicitly noting exfiltration boundary vs. overwrite risk).
  4. Generic `connector-sdk` registry & lifecycle (`packages/connector-sdk/`): capability-flag validation, OAuth/API-key state machine, health status, connector CRUD BFF routes (`/api/connectors`, `/api/settings`), scoped per `org_id` via `withTenantTx`.
  5. Audit log writer + rate-limited cursor-paginated read API (admin only, zero secret values returned).
- **Tests & verification:**
  - Unit + PG integration: cross-tenant auth/connector isolation; review-window mutex blocks dual role & flips cleanly when window closes; bot GET creates 0 DB sessions; `web` key handle **cannot** decrypt ciphertext; credential overwrite rejects without step-up flag & emits `audit_log`; non-Hive connector with minimal capabilities registers cleanly.
  - Running check: hit `/api/connectors` and `/api/settings` on local `apps/web` + PG; confirm 401/403/200 and zero secrets in response/logs.
- **Merge hook:** Exposes `requireSession()`, `assertRole()`, `assertOutreachAllowed()`, `encryptSecret()`, `decryptSecretWorkerOnly()`, `connectorRegistry` for `L4`, `L5`, `L6`.

---

### Packet L2 — Edge Redirect, Signed Click Ref Runtime, Queue/R2 Fallback & QR

- **Model / Wave:** `claude-opus-5-6` + `--effort ultracode` · Wave 2A (Tier 1) · **Merge Batch 2**
- **Read inputs (minimal):** `LANE_PACKETS.md` (§2 + L2), `packages/contracts/src/{signed-ref,entities,enums}.ts`, `fixtures/ref-vectors.json`.
- **Owned paths (write):** `apps/edge/**`, `packages/qr/**`, `apps/web/src/app/api/ingest/edge/**`, `packages/db/migrations/0020_*.sql`–`0029_*.sql`.
- **Read-only shared:** `packages/contracts/**`, `packages/db/src/tx.ts`, `fixtures/**`.
- **Forbidden paths:** `packages/auth/**`, `packages/attribution/**`, `packages/conversion-sdk/**`, `apps/web/src/app/(app)/**`, `apps/worker/**`, `infra/**`, root `package.json`/`pnpm-lock.yaml`.
- **Deliverables:**
  1. **Cloudflare Worker edge redirector (`apps/edge/`):**
     - Reads `(host, code)` KV key + **separate `program_state:<program_id>` KV key** (atomic season flip—never rewrite hundreds of link keys!).
     - Mints compact signed click ref (`ver=1`, `kid`, `binding_ref`, `cid`, `iat`, `exp`, `origin_mode='e'`, `is_nurture` flag) matching `fixtures/ref-vectors.json` byte-for-byte.
     - **302 directly to tenant origin landing route (`?ref=<signed_click>`)** — **ZERO hop to `/r/`**! Strictly URL-encode existing query params; never corrupt `next=`.
     - Asynchronously `ctx.waitUntil` enqueues click event to Cloudflare Queue (zero dependency on core `web`/PG uptime!).
     - Handles `closed`/`archived` program states cleanly via `program_state` fallback target without throwing 500s.
     - Edge KV publisher helper (`syncBinding`, `setProgramState`, `retireRef` for 60s kill switch) + global-per-host uniqueness guard.
  2. **Queue push consumer & R2 fallback (`apps/edge/src/consumer.ts` + `/api/ingest/edge`):**
     - Configured for `max_batch_size: 100`, `max_batch_timeout: 30s`, `max_concurrency: 1–2`, bounded retries + jittered backoff.
     - HMAC-authenticated ingest handler `/api/ingest/edge` (strict byte cap, idempotent batch dedupe on `message_id` / `cid`, `withTenantTx` resolved from `binding_ref`—never trusted from client header).
     - DLQ writes **minute-sharded NDJSON** micro-batches to R2 (never 1 object per click!) + replay CLI/module with explicit **watermark** and **`quarantine/` prefix** for poison-pill malformed records.
     - `no-store`, `no-referrer`, `noindex` headers on redirects where appropriate; zero bot session allocation.
  3. **Single-bucket QR generator (`packages/qr/`):**
     - SVG + PNG export per `placement_ref` (wrapped `go.` URL preferred for high-stakes QR outage isolation).
     - **Mandatory white background container + ≥4-module quiet zone** baked into both SVG and PNG so dark-mode drawers never break scanning.
     - Explicit exclusion: **no** 40-code WASM bulk PDF print sheet (S8 demoted).
- **Tests & verification:**
  - `fixtures/ref-vectors.json` parity in Workers runtime (Miniflare/Wrangler local) + Node.
  - Double-hop negative test (302 `Location` never contains `/r/<ref>`).
  - Atomic season flip test (updating 1 `program_state` key alters redirect behavior for N bindings).
  - Outage test: stop `/api/ingest/edge` → edge still 302s cleanly, Queue retries spill into minute-sharded NDJSON R2 mock; inject 1 corrupt NDJSON line → watermark advances, corrupt line moves to `quarantine/`, valid lines replay idempotently.
  - QR visual/geometry test: verifies white `#ffffff` background, ≥4-module quiet zone, and decodable target URL.
- **Merge hook:** Exposes edge publisher API + `packages/qr` helper + `/api/ingest/edge` for `L5` and `L7`.

---

### Packet L3 — Attribution, Metrics, Warmth & Cost-Supersession Engines

- **Model / Wave:** `claude-opus-5-6` + `--effort ultracode` · Wave 2A (Tier 1) · **Merge Batch 2**
- **Read inputs (minimal):** `LANE_PACKETS.md` (§2 + L3), `packages/contracts/src/{entities,enums,signed-ref}.ts`, `packages/db/src/tx.ts`, `fixtures/golden/**`.
- **Owned paths (write):** `packages/attribution/**`, `packages/metrics/**`, `packages/warmth/**`, `packages/costs/**`, `packages/db/migrations/0030_*.sql`–`0039_*.sql`.
- **Read-only shared:** `packages/contracts/**`, `packages/db/src/**`, `fixtures/**`.
- **Forbidden paths:** `apps/edge/**`, `packages/auth/**`, `packages/conversion-sdk/**`, `apps/web/**`, `apps/worker/**`, `infra/**`, root `package.json`/`pnpm-lock.yaml`.
- **Deliverables:**
  1. **Versioned attribution engine (`packages/attribution/`):**
     - Acquires per-`(org_id, program_id)` **Postgres advisory lock**; inserts rows under a fresh `attribution_run_id`; verifies sum-of-credits invariant; **atomically swaps** `program.current_attribution_run_id` inside one transaction (zero in-place deletes/updates!).
     - Equal-status **First Touch** vs. **Last Touch** views (neither marked canonical).
     - Enforces `click` vs. `shared` (copied URL second distinct subject is `shared`, not a second `click`), `is_nurture` guard (nurture never overwrites non-nurture `last_acquisition`), bare-ref precedence (`registry_bare` cannot silently clobber signed `last_acquisition`; marks mixed-integrity conversions), reversible stage withdrawal/resubmission (non-double-count when `allows_repeat_conversions=false`; instance-keyed when `true`).
     - `Unattributed` computed strictly as residual (`0` bound touches).
  2. **Metrics & honesty engine (`packages/metrics/`):**
     - Marketing acronyms (CTR, CVR, CPC, CPA, CAC/Loaded Cost, Return Rate, Referral Factor) paired with `measurement_basis`, `click_origin`, `ref_integrity`, `cost_status`.
     - **Mixed-origin guard:** never sums `edge_redirect` + `origin_arrival` + `unmeasurable` into one unsegmented bucket CPC; emits segmented sub-rows (`edge`, `origin`, `unmeasurable`).
     - **Uncosted guard:** returns `null` + `cost_status='uncosted'` (display `'—'`), NEVER `0` / `$0.00`.
     - **Secondary `<10` suppression helper** for fixed canonical recap/sponsor tables (deterministic complementary suppression + explicit difference-attack disclosure note).
     - Cross-cycle retention & referral quality query (`series_key`, `is_returning`, `referrer_subject_id`, `origin_program_id`), distinguishing **new acquisition** vs. **reactivation** vs. **referred**; survives HMAC key versioning continuity table.
  3. **Deterministic warmth engine (`packages/warmth/`):**
     - **Zero 0–100 opaque scores.** Separate deterministic ladders for **`contact`** (Cold/Warm by opt-in + clicks/repeat visits) vs. **`applicant`** (reads tenant `program_stage` config `is_section_progress` threshold—zero hardcoded `"2+ sections"` hackathon rule in core! Cal Hacks preset supplies its rule via config).
  4. **Cost presets & supersession (`packages/costs/`):**
     - Editable defaults per `source_bucket` / named drop / period (`actual` overrides `preset` strictly within `supersession_scope`; prevents double-counting or dividing parent bucket cost over wrong child sub-links; creative tags `angle`/`format` rolled up from single-creative child sub-links only, never fabricated on universal links).
- **Tests & verification:**
  - Golden fixture suite covering **both** Hive-like and non-Hive tenants (repeat conversions!).
  - Concurrent rerun test: 2 parallel runs for same `(org_id, program_id)` serialize on advisory lock; killed mid-run leaves prior `current_attribution_run_id` intact and summing to 1.
  - Mixed-origin CPC test, uncosted `null`/`'—'` test, nurture guard test, `click` vs. `shared` test, bare vs. signed precedence test, cost supersession double-count test, `<10` suppression test, cross-cycle Cycle N → N+1 returning/referred test, split warmth populations test.
- **Merge hook:** Exposes pure/tx-wrapped engines consumed by `L5` API routes and `L6` worker jobs.

---

### Packet L4 — Conversion SDK, Origin Simulator, Ingest Pipeline & Hive Adapter Stub

- **Model / Wave:** `claude-opus-5-6` + `--effort ultracode` · Wave 2A (Tier 1) · **Merge Batch 3**
- **Read inputs (minimal):** `LANE_PACKETS.md` (§2 + L4), `packages/contracts/src/{connector,signed-ref,entities,enums}.ts`, `packages/db/src/tx.ts`, `fixtures/ref-vectors.json`, `fixtures/golden/**`.
- **Owned paths (write):** `packages/conversion-sdk/**`, `packages/simulator/**`, `packages/ingest/**`, `packages/connectors/hive/**`, `packages/connectors/sendgrid/**`, `packages/db/migrations/0040_*.sql`–`0049_*.sql`.
- **Read-only shared:** `packages/contracts/**`, `packages/db/src/**`, `fixtures/**`.
- **Forbidden paths:** `apps/edge/**`, `packages/auth/**`, `packages/attribution/**`, `apps/web/**`, `apps/worker/**`, `infra/**`, root `package.json`/`pnpm-lock.yaml`.
- **Deliverables:**
  1. **Generic `packages/conversion-sdk/`** (zero Hive naming!):
     - **Global landing middleware helper** (for edge-wrapped `go.` arrivals): reads `?ref=<signed_click>`, verifies edge signature, sets `__Host-` `Secure; HttpOnly; SameSite=Lax` cookie (`Cache-Control: no-store`, `Vary` safe, works in Next.js Middleware/Route Handler—never Server Component render), **skips arrival logging** (already counted at edge!), strips ref after bind/logout/delete, ignores obvious prefetch without blindly dropping mobile webviews lacking `Sec-Fetch-*`.
     - **Direct `/r/<ref>` handler helper** (for direct origin links only): `no-store`, `no-referrer`, `noindex`, records `origin.arrival`, mints origin-signed click ref, sets `__Host-` cookie, redirects onward preserving encoded `?ref=` across login/OAuth/`next=` challenges.
     - **Strict `next=` URL encoder/decoder** + round-trip safety (handles `?ref=X&via=Y` inside `next=` without corrupting params; handles `form_post` OAuth callback warning/test hook).
     - **Two transport modes** (no mandatory relational DB assumption!): transactional outbox adapter (for SQL origins) **AND** stateless HTTPS webhook/emitter adapter (for serverless/SaaS/Clerk/Auth0 origins).
     - Capability-gated `/incomplete` client interface (no DB persistence of emails; passes server-side `incomplete_only` expectation; rejects source filters being sent to decision origin!).
     - Pending-ref persistence & bind on signup / login / returning / authenticated arrival; never allocates anonymous server sessions for bots.
  2. **Core event ingest pipeline (`packages/ingest/`):**
     - Partitioned `event_dedupe` enforcement matching replay window.
     - `retired` vs. `unknown_new` resolver (rejects explicitly revoked refs; accepts valid-signature `unknown_new` as `unverified` pending registry reconcile).
     - Generic reconciliation helper (flags stale `unverified`, orphan touches, clock skew).
     - `subject.deleted` handler emitting keyed-hash record to `erasure_ledger` interface (implemented in `L6`).
  3. **SendGrid webhook verifier (`packages/connectors/sendgrid/`):**
     - Hard **raw-body byte limit** BEFORE buffering; ECDSA signature verification over exact raw bytes BEFORE `JSON.parse`; fail-closed 401 with zero body storage; **drops per-person open-tracking events at ingest** (stores aggregate batch counts only!).
  4. **Multi-tenant simulator (`packages/simulator/`) + thin Hive adapter stub (`packages/connectors/hive/`):**
     - Simulator drives both Hive-like origin (with mock `/incomplete` endpoint) and non-Hive origin (no `/r/`, no draft autosave, repeat conversions).
     - `packages/connectors/hive/`: **contract-only skeleton** + Phase 0 blocker doc (`PHASE0_BLOCKED.md`) explaining exact repo-read & device-matrix checks required before writing real Hive middleware/auth bindings. Zero invented Hive internals!
- **Tests & verification:**
  - `next=` encoding round-trip + OAuth callback simulation.
  - Double-hop negative test (edge-wrapped arrival sets cookie and emits **0** `origin.arrival`).
  - Prefetch + mobile-webview (missing `Sec-Fetch-*`) + bot session-free tests.
  - `retired` rejects vs. `unknown_new` accepts-as-`unverified`.
  - SendGrid oversized payload rejection, bad ECDSA 401 zero-storage, per-person `open` event dropped at ingest.
  - End-to-end simulator run writing real rows into local PG for both Hive-like and non-Hive tenants.
- **Merge hook:** Plugs into `apps/web` ingest routes and `L6` worker/erasure hooks.

---

### Packet L5 — Dark-Hairline UI Shell, Links-First Console & Capability-Gated Stalled Apps

- **Model / Wave:** `claude-opus-5-6` + `--effort ultracode` · Wave 2A (Tier 1) · **Merge Batch 4 (wired last)**
- **Read inputs (minimal):** `LANE_PACKETS.md` (§2 + L5), `packages/contracts/src/{entities,enums,connector,tokens}.ts`, `fixtures/golden/**`, optional visual layout refs `/home/ubuntu/calhacks-planning/mock_links.png` and `/home/ubuntu/calhacks-planning/mock_stalled_apps.png` (layout/density ONLY—do NOT copy mockup arithmetic or `Unattributed` bucket errors!).
- **Owned paths (write):** `apps/web/src/app/(app)/**`, `apps/web/src/components/**`, `apps/web/src/styles/**`, `apps/web/src/lib/api-client/**`, `apps/web/src/app/api/incomplete/**`, `apps/web/src/app/api/views/**`.
- **Read-only shared:** `packages/contracts/**`, `packages/qr/**` (import type/stub until Batch 2 merge), `fixtures/**`.
- **Forbidden paths:** `apps/edge/**`, `packages/auth/**`, `packages/attribution/**`, `packages/conversion-sdk/**`, `packages/db/migrations/**`, `apps/worker/**`, `infra/**`, root `package.json`/`pnpm-lock.yaml`.
- **Deliverables:**
  1. **Locked Dark Hairline Design System (`apps/web/src/styles/`, `components/ui/`):**
     - Exact palette `#0e0e0e` canvas, `#141414` rail/surface, `#1c1c1c` hover/active, `1px solid rgba(255,255,255,0.08)` hairlines, chart gridlines `rgba(255,255,255,0.06)`.
     - Zero drop shadows, zero rounded card containers wrapping tables, zero filled status pill farms (plain muted semantic text or single subtle dot only).
     - Sans labels, right-aligned `tabular-nums` for metrics/rates/currency, muted mono for slugs/short URLs/timestamps, uncosted renders **`—`** (never `$0.00`).
     - Flat `1.5px–2px` line charts with clean hover crosshair (no gradients/decorative animations).
     - **Single-row control bar**, max 6–8 columns, flat right-hand inspector drawer.
     - **Two layout/density refinements** (e.g., `compact` vs. `comfortable` toggle within the exact dark hairline grammar—not competing themes!).
     - Automated **WCAG 2.2 AA luminance contrast audit** script across all text/hairline tokens (flags muted-text failures and adjusts opacity without breaking dark hairline feel).
  2. **Navigation & capability gating:**
     - Primary Cal Hacks preset nav: **`Links`, `Stalled Apps`, `Overview`, `Learnings`, `Settings`**.
     - `/incomplete` route labeled from tenant preset (`"Stalled Apps"` for Cal Hacks); **hidden/gracefully omitted** for non-Hive fixture tenant when `supports_incomplete_pii_lookup` & `supports_stage_progress` are both `false` (no dead screen!).
  3. **`Links` screen (primary):**
     - Program tabs (`Cal Hacks 14.0`, etc.); optional cross-bucket `campaign` filter inside control bar so push rollups aren't lost.
     - Big source buckets with universal default link + downloadable **SVG/PNG QR inside forced bright white `#ffffff` container with ≥4-module quiet zone**.
     - **Segmented click-origin sub-rows** (`edge`, `origin`, `unmeasurable`)—never blends incompatible denominators into one CPC.
     - `Unattributed` rendered cleanly as a read-only **computed residual footer row** (no link, no QR, not labeled "Direct").
     - Optional typed child sub-link modal carrying `angle` + `format` creative tags (creative tags blocked/warned on universal bucket links!).
     - Inspector drawer: QR preview (white quiet zone), funnel, First vs. Last Touch cost math, provenance/integrity (`signed_click` vs `registry_bare` vs mixed), cost preset/actual status.
  4. **`Stalled Apps` / `/incomplete` screen + BFF route (`/api/incomplete`):**
     - Step-by-step section drop-off bar + per-subject progress (`furthest_section`, `completed_sections`, `last_active_at`), zero essays/resumes.
     - On-demand tenant-endpoint proxy (`Cache-Control: no-store`, zero DB email storage, role-gated via outreach-vs-reviewer mutex check, rate-limited, `audit_log` recorded).
     - **Formula-safe CSV export** (escapes `=`, `+`, `-`, `@`, `\t`, `\r`) with export-watermark header comment & reminder trigger stub. Zero per-person open tracking.
  5. **`Overview`, `Learnings`, `Settings` views:**
     - `Overview`: pace chart, First vs. Last Touch side-by-side (neither canonical), Data Health (`retired`, `unverified`, bare fallbacks, stale syncs), Cost Presets editor.
     - `Learnings`: cross-cycle retention/referral table (`series_key`, new vs. reactivation vs. referred), deterministic warmth breakdown (split contact vs. applicant tabs!), `linkedin_api` provenance tags + `delete_by` notice.
     - `Settings`: connector capability status, program stages editor (read/configured), org presets, review-window mutex status, retention/erasure summary.
  6. **Typed API client (`lib/api-client/`):** Ships with switchable fixture-mock adapter (used during parallel build) and real BFF adapter (flipped during Batch 4 integration!).
- **Tests & verification:**
  - Contrast check script passes WCAG 2.2 AA (`≥4.5:1` body text, `≥3:1` large/UI).
  - QR drawer test verifies `#ffffff` container + quiet zone present.
  - CSV formula-injection unit test (`=CMD|' /C calc'!A0` neutralized).
  - `/api/incomplete` asserts `Cache-Control: no-store` and 0 DB email writes.
  - Render smoke test on **both** tenants: Cal Hacks preset shows all 5 nav items incl. `Stalled Apps`; non-Hive preset hides `Stalled Apps` and shows zero Cal Hacks strings; `uncosted` displays `—`; zero filled pill classes; 0 console/hydration errors.
- **Merge hook:** Wired to real `L1`/`L2`/`L3`/`L4`/`L6` BFF endpoints during Batch 4.

---

### Packet L6 — Data Governance, Worker Runtime, External Erasure Ledger & Runtime Firewalls

- **Model / Wave:** `claude-opus-5-6` + `--effort ultracode` · Wave 2B (Tier 2 — launch w/ W2A if slots permit, else first free slot) · **Merge Batch 3**
- **Read inputs (minimal):** `LANE_PACKETS.md` (§2 + L6), `packages/contracts/src/{entities,erasure,enums}.ts`, `packages/db/src/tx.ts`, `packages/db/migrations/0001_b0_core.sql`.
- **Owned paths (write):** `packages/governance/**`, `apps/worker/**`, `packages/db/migrations/0060_*.sql`–`0069_*.sql`.
- **Read-only shared:** `packages/contracts/**`, `packages/db/src/**`, `fixtures/golden/**`.
- **Forbidden paths:** `apps/edge/**`, `packages/auth/**`, `packages/attribution/**`, `packages/conversion-sdk/**`, `apps/web/**`, `infra/**`, root `package.json`/`pnpm-lock.yaml`.
- **Deliverables:**
  1. **Graphile Worker `runOnce` drain runtime (`apps/worker/`):**
     - Runs cleanly as a short-lived **ACA Job** (drain-and-exit, ≥5-min cron friendly) using `graphile_worker` schema outside tenant RLS (`NOBYPASSRLS`).
     - Strict DB pool cap **`max: 3–5`** connections (protects `B1ms` 35 user-connection ceiling!).
     - Cleanly iterates orgs via `withTenantTx` with zero session-state bleed between jobs; registers job stubs/handlers for `attribution.rerun`, `edge.r2_replay`, `retention.sweep`, `erasure.apply`, `connectors.sync`, `rollup.seal`.
  2. **External `erasure_ledger` (`packages/governance/src/erasure-ledger.ts`):**
     - Storage interface + **Azure Blob adapter** + **S3/R2-compatible adapter** + local filesystem/memory test mock—strictly **outside** primary Postgres backup domain.
     - Append-only entries storing **keyed hashes only** (HMAC with separate ledger key—zero plaintext emails/IDs!).
     - `replayErasureLedger()` executed as mandatory step after PG backup restore; deletes/tombstones matching rows across `subject`, `touch`, `conversion`, `event`, and `event_dedupe`.
  3. **Clock-advance retention & HMAC continuity (`packages/governance/src/retention.ts`):**
     - Sweeps rows past `delete_by` (including `linkedin_api` 8-week org / 6-month post windows and derived copies!).
     - Drops expired monthly `event` + `event_dedupe` partitions cleanly.
     - Program-end + 24-month purge interacts safely with **HMAC key versioning + pre-computed `series_cohort_membership` / cycle-pair rollups** so Cycle N→N+2 retention isn't destroyed blindly (explicit policy check flag).
  4. **Runtime `linkedin_api` query-layer firewall (`packages/governance/src/provenance-firewall.ts`):**
     - Enforces `provenance != 'linkedin_api'` **at runtime inside the SQL/query builder** feeding: (a) `rollup_sealed`, (b) AI/MCP context assembly, and (c) long-retention exports. (Not just build-time import lint!)
     - `rollup.seal` refuses/excludes `linkedin_api` rows and asserts zero `linkedin_api` rows enter `rollup_sealed`.
- **Tests & verification:**
  - **Restore drill test:** seed subject → erase (writes keyed hash to external ledger mock) → simulate PG rollback to pre-erasure snapshot → run `replayErasureLedger()` → assert subject & derived dedupe keys are gone again!
  - **Canary leak test:** inject canary `linkedin_api` rows → run `rollup.seal`, AI/MCP query helper, and long-retention export → assert 0 canary rows or derived counts leak (even via dynamic joins!).
  - **Clock-advance test:** advance virtual clock past 8 weeks, 6 months, and 24 months → verify exact selective purges & partition drop safety.
  - **Worker pool & RLS bleed test:** run Org A & Org B jobs sequentially via `runOnce` with `max: 3` pool → assert 0 cross-tenant leaks, clean process exit code 0.
- **Merge hook:** Worker entrypoint invoked by `L7` Docker/ACA Job; firewall helpers exported for future AI/MCP & `L5` `Learnings` sealing.

---

### Packet L7 — Cost-Efficient Deployment, Local Compose, CI/Secret-Scan & Ops Runbooks

- **Model / Wave:** `claude-opus-5-6` + `--effort ultracode` · Wave 2B (Tier 2 — fast to complete; merge Batch 1!)
- **Read inputs (minimal):** `LANE_PACKETS.md` (§2 + L7 + §8), `DEPLOYMENT_MODEL.md`, `antigravity_infrastructure_audit.md` (§3–§7).
- **Owned paths (write):** `Dockerfile`, `docker-compose.yml`, `.dockerignore`, `infra/**`, `.github/workflows/**`, `docs/deploy/**`, `scripts/verify/check-secrets.sh`, `scripts/verify/check-no-pii.sh`, `apps/edge/wrangler.toml.example`.
- **Read-only shared:** `packages/contracts/**`, `apps/web/**`, `apps/worker/**`, `apps/edge/**` (read entrypoint paths only).
- **Forbidden paths:** Any application source inside `packages/**` or `apps/**` (except `apps/edge/wrangler.toml.example`), root `package.json`/`pnpm-lock.yaml`, `packages/db/migrations/**`.
- **Deliverables:**
  1. **Single portable multi-stage `Dockerfile`** supporting both `web` entrypoint (`0.5 vCPU / 1 GiB`) and `worker` ACA Job entrypoint (`runOnce`, drain-and-exit) — zero Azure-only runtime lock-in (runs identically on VPS/Fly).
  2. **Local Docker Compose (`$0` dev):** Postgres 16 (configured w/ `app_web`/`app_worker`/`migrator` bootstrap), local blob/R2 ledger mock (MinIO or lightweight volume), `web`, `worker` (`--profile worker`), synthetic seed runner.
  3. **Simple Azure Bicep (`infra/azure/`) + Cloudflare config (`apps/edge/wrangler.toml.example`):**
     - ACA `web` (`minReplicas: 0` default param, `1` for peak; `maxReplicas: 2`; `DB_POOL_MAX=6` env cap).
     - ACA Job `worker` (**`0 */5 * * *` 5-min cron**—comment explains 8× active vCPU paradox; `DB_POOL_MAX=4`).
     - Azure PG Flex `B1ms` (32 GB, HA **disabled**, automated backup enabled, firewall rules, comment notes no PgBouncer + 35 user conn cap).
     - Dedicated Blob Storage account/container for external `erasure_ledger` (Hot LRS, versioning, append-friendly, outside PG backup domain).
     - Log Analytics capped at **100 MB/day** (`dailyQuotaGb: 0.1`).
     - Image pull from `ghcr.io` (zero ACR!).
     - Azure Cost Management budget alerts at **50% / 80% / 100%** of `$35/mo` cap.
     - Zero NAT Gateway, Private Endpoints, VNet, Service Bus, ACR, GP `D2s_v3`, HA DB, or HSM Key Vault.
     - Wrangler template for Workers Paid (`$5/mo`) + KV + Queues (push batch 100 / 30s / concurrency 1–2) + R2 + free WAF rate-limit rule documentation + Cloudflare Bypass Cache rule for `/r/`, `/incomplete`, landing cookie routes.
  4. **Operator docs (deliberately minimal — 3 crisp files in `docs/deploy/`):**
     - `RUNBOOK.md`: one single deployment + rollback + PG restore + `erasure_ledger` replay runbook + zero-credit VPS/Fly exit path (`~$10–$15/mo`).
     - `CREDITS_AND_OWNERSHIP.md`: one credits owner/setup checklist (org-owned preferred; friend-startup governance template: owner, expiry date, auto-PAYG cliff, ToS/data-handling sign-off, month-11 promo review, `ghcr.io` PAT rotation calendar).
     - `COST_GUARDRAILS.md`: Stage 0 / 1A / 1B / Exit numbers + evidence-driven upgrade trigger table.
  5. **CI workflows (`.github/workflows/`):**
     - `ci.yml`: typecheck, lint, unit/integration w/ PG service, walking skeleton (Hive + non-Hive), `check-secrets.sh` + `check-no-pii.sh` (**critical for public repo pushing!**), Docker build smoke check (no push until creds configured).
- **Tests & verification:**
  - `docker compose config` validates; `docker build` passes (or documented if Docker daemon unavailable in sandbox, with dry-run script checks).
  - `bicep build` validates if CLI present; YAML syntax check on `.github/workflows/ci.yml`.
  - `check-secrets.sh` and `check-no-pii.sh` tested against synthetic planted canary (must exit non-zero) and clean repo (must exit 0).
  - Assert `DB_POOL_MAX` math yields `6*2 + 4*2 + 1 = 21 < 35` user connections.
- **Merge hook:** Enables automated checks for Batches 1–4 and final red-team loop.

---

## 5. Review & Red-Team Loop (All 5 Layers)

Use **targeted diffs** (not whole-repo re-reads) to preserve the 5-hour quota. **P0 = security/data-loss/cross-tenant/broken-contract**, **P1 = wrong math/spec contradiction/missing required invariant**, **P2 = maintainability/minor UX (log as follow-up, do NOT burn Hour 5)**, **P3 = nit (ignore)**.

| Layer | Tool / Invocation | When It Runs | Focus Scope | Blocking? |
|---|---|---|---|---|
| **1. Contract Conformance** | Subagent `contract-guardian` (`.claude/agents/contract-guardian.md`) | End of B0; post-Batch 2 & Batch 4 merge | Entity hierarchy, single `program_stage`, zero `hive-sdk`, single-hop redirects, signed/bare precedence, `—` uncosted, mixed-origin CPC, non-Hive fixture | **P0/P1 block** |
| **2. Security & Privacy** | Subagent `security-privacy-auditor` (`.claude/agents/security-privacy-auditor.md`) | End of B0; after L1/L4/L6 merge; final pass | RLS/`SET LOCAL`, `graphile_worker`, vault web-vs-worker split, `/incomplete` `no-store`/no-DB-email/mutex, SendGrid raw-body ECDSA, `erasure_ledger` externalization, `linkedin_api` runtime firewall, public-repo secret/PII hygiene | **P0/P1 block** |
| **3. Live Verification** | Subagent `verification-runner` (`.claude/agents/verification-runner.md`) + `/run` `/verify` | End of B0; after each merge batch; final pass | Real commands: `typecheck`, `lint`, `build`, PG migrations, walking skeleton (Hive + non-Hive), running `apps/web` + `apps/worker` `runOnce` + Miniflare edge check; inspect **actual outputs/HTTP headers/DOM**, not just exit codes | **Any red check blocks** |
| **4. Cloud Multi-Agent Review** | `claude ultrareview` (against `b0-green..HEAD` branch diff) | Once after Batch 4 integration (`T+3:55`) | Cross-lane logic bugs, race conditions (advisory locks, queue retries, cookie races), subtle TypeScript/SQL issues missed by local lanes | **P0/P1 block** |
| **5. Independent Cross-Model Red Team** | **Gemini Helium XHigh** via `lane_runner.py agy redteam_<stage> <prompt_file> <output>` | Short delta check at B0 gate; full diff red team at `T+3:55` in parallel with `claude ultrareview` | Adversarial audit of `git diff b0-green..HEAD`: hidden Hive assumptions, crypto/key-custody overclaims, edge/cookie/OAuth traps, Azure `B1ms`/CF Paid cost traps | **P0/P1 block** |

### Anti-Loop Guardrails (Saves Hour 5 Quota)
- **Max 2 fix iterations** per blocking finding. Fix findings from Layers 1–5 in **one batched patch lane** (`claude-opus-5-6` `--effort ultracode`) after both `claude ultrareview` and `gemini-helium-xhigh` finish—never ping-pong one tiny fix per review!
- Re-run only the **failing layer + `verification-runner`** after the patch pass, not all 5 layers from scratch unless P0 touched schema/auth/crypto.
- If a P0/P1 remains unresolved after 2 fix iterations, revert only the offending lane/commit, document it in `OPEN_BLOCKERS.md`, and keep the rest of the green integration intact.

---

## 6. Worktree Merge & Integration Protocol (Conflict-Free)

### 6.1 Worktree Layout
```text
/home/ubuntu/repos/calhacksmarketing          # main orchestrator checkout (devin/core-bootstrap -> integration)
/home/ubuntu/repos/calhacksmarketing-wt/
  ├── L1/   (branch lane/L1-auth-connectors, from tag b0-green)
  ├── L2/   (branch lane/L2-edge-qr, from tag b0-green)
  ├── L3/   (branch lane/L3-engines, from tag b0-green)
  ├── L4/   (branch lane/L4-sdk-ingest, from tag b0-green)
  ├── L5/   (branch lane/L5-ui, from tag b0-green)
  ├── L6/   (branch lane/L6-governance-worker, from tag b0-green)
  └── L7/   (branch lane/L7-deploy-ci, from tag b0-green)
```

### 6.2 Frozen Shared-File Locklist & Migration Slots
- **Frozen post-`b0-green`:** `package.json` (root), `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `packages/contracts/**`, `packages/db/src/tx.ts`, `packages/db/migrations/0001_b0_core.sql`, `.claude/**`.
- **Change protocol:** Lanes write `CONTRACT_CHANGE_REQUEST.md` inside their own directory; **only the orchestrator** applies approved shared-file deltas on `integration` between batches, then notifies downstream lanes before rebase.
- **Reserved migration number slots (zero filename collisions):**

| Lane | Reserved Range | Notes |
|---|---|---|
| `B0` | `0001`–`0009` | Core schema, roles, RLS, partitions, `graphile_worker` |
| `L1` | `0010`–`0019` | Sessions, RBAC review-window mutex, vault metadata, `audit_log` tweaks |
| `L2` | `0020`–`0029` | Edge sync state, `program_state` version, R2 replay watermark |
| `L3` | `0030`–`0039` | Attribution run indexes, cost supersession constraints, cohort rollups |
| `L4` | `0040`–`0049` | Connector outbox/ingest state, `retired` revocation table, SendGrid batch stats |
| `L5` | **none** | UI reads/proxies only; zero schema migrations |
| `L6` | `0060`–`0069` | Retention sweep state, HMAC continuity map, `rollup_sealed` firewall guard |
| `L7` | **none** | Infra/CI only |

### 6.3 Merge Order (DAG Batches)

Create `git checkout -B integration b0-green` in the orchestrator repo. Merge strictly in batch order—**orchestrator** commits each verified lane diff, runs focused checks after each commit, and runs batch verification before advancing:

1. **Batch 1:** `L7` (CI + secret/PII scan + Docker) → `L1` (auth, RBAC, vault, connector-sdk)
   - *Verify:* `check-secrets.sh`, `check-no-pii.sh`, `pnpm typecheck && pnpm test:l1`
2. **Batch 2:** `L3` (attribution, metrics, warmth, costs) → `L2` (edge, queue consumer, R2, QR)
   - *Verify:* golden fixture suite (Hive + non-Hive), Miniflare double-hop + outage test, QR quiet-zone check
3. **Batch 3:** `L4` (conversion-sdk, `/r/`, simulator, ingest, SendGrid, Hive stub) → `L6` (worker `runOnce`, `erasure_ledger`, retention, `linkedin_api` firewall)
   - *Verify:* simulator end-to-end, restore + external ledger replay drill, `linkedin_api` canary leak test, `worker` pool cap ≤5
4. **Batch 4:** `L5` (UI shell, Links, Stalled Apps, Overview, Learnings, Settings) + **1 tiny orchestrator-directed wire-up pass** flipping `lib/api-client` from fixture mock → live `L1`–`L4`/`L6` BFF routes
   - *Verify:* walking skeleton + live app smoke (`/run` + `/verify`), WCAG contrast check, non-Hive tenant nav omission, zero console errors

### 6.4 Conflict & Failure Rules
- **Rebase before merge:** `git -C <wt> rebase integration` only after verifying zero edits outside **Owned Paths** (`git diff --name-only b0-green`).
- **Out-of-bounds edit detected:** Strip/reject out-of-bounds hunks; convert to `CONTRACT_CHANGE_REQUEST.md` rather than silently overwriting another lane's code.
- **No blind conflict resolution:** If a merge conflict occurs despite boundaries, stop batch, inspect both intents, apply smallest fix, re-run **both** lanes' tests.
- **Red batch rollback:** If a merged lane breaks CI and cannot be fixed in **1 focused attempt (≤10 min)**, `git revert` that merge commit, keep remaining green lanes moving, and isolate the broken lane for a targeted retry.
- **Clean up worktrees** only after `integration` is verified green and fast-forwarded/merged into `devin/core-bootstrap` (plus pushed cleanly with `check-secrets.sh` green).

---

## 7. Hourly Checkpoint Criteria & Usage Preservation (95% Posture)

Run at **`T+0:55`, `T+1:55`, `T+2:55`, `T+3:55`, `T+4:50`** (and any time a lane appears quiet >15 min):
1. `python3 /home/ubuntu/calhacks-planning/lane_runner.py checkpoint`
2. Inspect real progress per worktree (never trust PID-alive alone!):
   `git -C <wt> status -s && git -C <wt> diff --stat b0-green | tail -n 10`
   plus tail of `lane_<name>.stderr` / `lane_<name>.stdout`.

### 7.1 Checkpoint Scorecard

| Hour | Productive (Continue) | At-Risk (Nudge / Trim Scope) | Unproductive (**Kill & Restart/Repurpose**) |
|---|---|---|---|
| **H1 (`T+0:55`)** | `B0` contracts + `0001_b0_core.sql` + fixtures written; walking skeleton running or fixing final test | Skeleton passing partially; >10 min left on reviewer gate (delay W2 launch by 15 min) | `B0` still planning/reading mega-plans, 0 schema/contract files, or debating Hive specifics |
| **H2 (`T+1:55`)** | Each active lane has real edits inside **Owned Paths** + first unit tests passing/written | Lane spent >25 min scaffolding with 0 tests yet; remind of exact deliverables | 0 file diffs in 20 min, repeated tool errors, editing frozen files, or running `git commit`/`push` |
| **H3 (`T+2:55`)** | Most Wave 2 lanes finished w/ structured lane reports + focused green tests; Tier 2 running/complete | 1–2 lanes stuck on 1 flaky test; take partial green deliverables or scope-cap to P0 path | Lane looping >3 attempts on same error, ballooned diff rewriting core contracts, or rate-limit thrashing |
| **H4 (`T+3:55`)** | Batches 1–3 merged green; Batch 4 wiring live; walking skeleton + non-Hive pass green | 1 non-critical lane (`L7` docs or polish) reverted/deferred so Batch 4 + review start on time | Integration stalled >20 min chasing low-value test flake; defer non-P0 flake, protect Hour 5 review |
| **H5 (`T+4:50`)** | 5-tool review complete, P0/P1 patch pass merged, clean commit + checkpoint report | 1 P1 patch finishing; stop adding features immediately, stabilize green state | Zero budget left or speculative refactors starting in final 20 min (**hard freeze!**) |

### 7.2 Kill / Restart Rules
Kill immediately (`kill <pid>`, log reason in `lane_checkpoints.log`) if ANY occurs:
- **Zero productive diffs** for ≥20 consecutive minutes after startup.
- **Boundary violation:** edits frozen root files, another lane's paths, or reads `working_merge.md` / `CALHACKS_MEGAPLAN*.md`.
- **Error loop:** same failing test/command repeated >3 times without new hypothesis.
- **Hallucinated contract:** introduces `hive-sdk`, `Unattributed` bucket, double-hop `go.`→`/r/`, DB-persisted emails, `$0.00` uncosted, or 1-min ACA Job cron.
- **Restart discipline:** Re-launch in a fresh context with a **smaller, pointed prompt** listing exact remaining checklist items + any existing good files to keep (never re-run from blank scratch if 60% is valid!).

### 7.3 Usage Preservation Budget (95% of 5-Hour Window)
- **Hour 1 (`B0` + B0 gate):** ~18–22% of window. Keep B0 lean—walking skeleton, not full UI!
- **Hours 2–3 (`L1`–`L7` parallel):** ~45–50% of window. Prevent waste: **zero** redundant full-repo reading, **zero** duplicate subagent audits inside coding lanes, run focused tests first.
- **Hour 4 (Merge train + live wire):** ~10–12% of window.
- **Hour 5 (5-tool review + ≤1 batched patch pass):** ~12–15% of window (**protected reserve!**).
- **Safety margin:** ~5% reserve before hitting hard 100% throttle.
- **Escalate to Edward ONLY on:** external blocker (e.g., missing Hive access when M2 requested, Azure credit custody decision), irreversible risk, or unresolvable P0 after 2 patch iterations. Do not spam progress updates for routine green lanes.

---

## 8. Cost & Simple Deployment Lane Notes (`L7` + Pre-Prod Checklist)

**Governing principle:** *"Credit-funded, not credit-addicted"* — one straightforward path, portable Docker + vanilla Postgres, zero vendor maze.

### 8.1 Tiered Cost Summary (Verified Dec 2026 US List Pricing)

| Stage | Monthly Cash | Gross Azure Credit Burn | Total List Value | Runtime Shape |
|---|---|---|---|---|
| **Stage 0: Local Dev / CI** | **$0.00** | **$0.00** | **$0.00** | Docker Compose, PG 16, Miniflare/Wrangler, local ledger mock |
| **Stage 1A: Pilot / Off-Season** | **$5.00** (CF Paid) | **$16–$22** *($0 if 12-mo PG promo)* | **$21–$27/mo** | CF Workers Paid + ACA `web` (`minReplicas: 0`) + ACA Job `worker` (5-min) + PG `B1ms` 32 GB + `ghcr.io` + Blob ledger + Log Analytics capped 100 MB/day |
| **Stage 1B: Peak Launch / Review** | **$5.00** (CF Paid) | **$27–$34** *($10–$15 if PG promo)* | **$32–$39/mo** | Same, with ACA `web` raised to `minReplicas: 1` (eliminates cold starts during launch/review weeks) |
| **Exit Fallback: Zero Credits** | **~$10–$15** | **$0.00** | **~$10–$15/mo** | CF Workers Paid ($5) + single small VPS (Docker Compose + Caddy) or Fly.io (≥1 GB RAM) + PG |

### 8.2 Hard Technical Guardrails Encoded in `L7`
1. **`B1ms` connection budget (NO built-in PgBouncer on Burstable; ~35 user conn cap):**
   - `web`: `DB_POOL_MAX=6` × `maxReplicas: 2` = `12` (range 5–8 → max `16`)
   - `worker` ACA Job: `DB_POOL_MAX=4` × max concurrency `2` = `8` (range 3–5 → max `10`)
   - `migrator`: `1`
   - **Peak total: `21–27 < 35` user connections** (leaves 8–14 headroom for ops). Upgrade to sidecar PgBouncer or `D2s_v3` ONLY if sustained >70% measured.
2. **ACA Job cadence paradox:** Active vCPU (`$0.000024/s`) is **8×** idle (`$0.000003/s`). Keep cron at **≥5 min** (`0 */5 * * *`, ~$0 inside free grant or ~$1.30–$2.59/mo raw). **Never** use a 1-min cron (~$9.72/mo raw).
3. **Cloudflare edge safety:** Workers Paid (`$5/mo`) eliminates free-tier midnight-UTC shutoffs and extends Queue retention to **4–14 days**. Free WAF rate-limit rules + billing alerts prevent bot overages. Auto-reap stale `pending` SaaS custom hostnames (count toward 100-free limit). Use push consumer (`batch 100 / 30s / concurrency 1–2`) to eliminate empty-poll ops. Confirm R2 storage overage shifts `$0.015 → $0.0185/GB-mo` Jan 1, 2027 (well inside 10 GB free initially).
4. **Caching hygiene:** Explicit `Cache-Control: no-store` + Cloudflare Bypass Cache rules for `/r/`, landing cookie middleware, and `/incomplete`.
5. **Log & image caps:** Log Analytics `dailyQuotaGb: 0.1` (`100 MB/day`, inside 5 GB/mo free). `ghcr.io` private packages (`$0`) with calendar-tracked annual PAT expiry reminder.

### 8.3 Explicitly DO NOT Provision / Add in v1
- NAT Gateway (`~$32.85/mo+`), Private Endpoints (`~$7.30/mo` each), VNet, AKS, Front Door
- Azure Service Bus (`$10–$677/mo`), ACR Basic/Std/Prem (`$5–$50/mo`), Key Vault HSM (`$1/key/mo`) / auto-cert (`$3`)
- General Purpose `D2s_v3` Postgres (`~$137–$152/mo`) or Zone-Redundant HA (~2× cost)
- Always-on `worker` container (`minReplicas: 1`), dedicated staging `B1ms` (use CI PG or **Neon Free with NO polling worker**!)
- Render Free Postgres (30-day delete!), Render Free Web (50s sleep!), Supabase Free (7-day pause!), CF Workers Free for live QR/bio/email, CF D1 for core DB, paid monitoring SaaS (Datadog/Sentry)
- Bulk 40-code WASM PDF sheets (S8) or volunteer field-map plugins (S33)

### 8.4 Credits Governance & Pre-Deploy Gates (Non-Code)
- **Preferred:** Org-owned Azure subscription/credits.
- **If friend's startup sponsorship credits are used:** Document (1) named owner, (2) hard expiry date (auto-converts to PAYG—no manual extensions!), (3) ToS + data-controller approval, (4) Azure budget alerts (50% / 80% / 100%), and (5) exit runbook to VPS/Fly. **Keep real applicant PII (`Stalled Apps`) off unapproved third-party startup subscriptions.**
- **Month-11 reminder:** Azure 12-month Free `B1ms` + Blob promo expires at month 13 (~`+$16–$20/mo`).
- **Pre-M2 checklist (non-blocking to coding window):** DNS audit for `go.hackberkeley.org` (NS delegation vs. CF zone), KV kill-switch propagation timing, Hive repo read + real-device login matrix (`form_post` OAuth, `Set-Cookie` on 200 vs. 302), privacy policy update (incl. `Stalled Apps` transient PII), IG/LinkedIn 90-day history export, 1 live backup restore + external `erasure_ledger` replay drill.

---

## 9. Orchestrator Quick-Launch Reference

```bash
# 0. Launch B0 (single owner, Opus 5.6 ultracode, NO --fast)
python3 /home/ubuntu/calhacks-planning/lane_runner.py claude b0 \
  /home/ubuntu/calhacks-planning/prompt_b0.txt \
  /home/ubuntu/repos/calhacksmarketing \
  --model claude-opus-5-6 --effort ultracode

# 1. After B0 gate passes, commit & tag b0-green, then create worktrees (run per lane L1..L7)
git -C /home/ubuntu/repos/calhacksmarketing tag b0-green
mkdir -p /home/ubuntu/repos/calhacksmarketing-wt
for L in L1 L2 L3 L4 L5 L6 L7; do
  git -C /home/ubuntu/repos/calhacksmarketing worktree add \
    /home/ubuntu/repos/calhacksmarketing-wt/$L -b lane/$L b0-green
done

# 2. Launch parallel lanes (never pass --fast with claude-opus-5-6)
for L in L1 L2 L3 L4 L5 L6 L7; do
  python3 /home/ubuntu/calhacks-planning/lane_runner.py claude $L \
    /home/ubuntu/calhacks-planning/prompt_${L}.txt \
    /home/ubuntu/repos/calhacksmarketing-wt/$L \
    --model claude-opus-5-6 --effort ultracode
done

# 3. Hourly checkpoint (pair with git diff --stat per worktree)
python3 /home/ubuntu/calhacks-planning/lane_runner.py checkpoint
python3 /home/ubuntu/calhacks-planning/lane_runner.py status

# 4. External Gemini Helium XHigh red-team pass (runs beside `claude ultrareview`)
python3 /home/ubuntu/calhacks-planning/lane_runner.py agy redteam_final \
  /home/ubuntu/calhacks-planning/prompt_redteam_final.txt \
  /home/ubuntu/calhacks-planning/REDTEAM_FINAL.md --timeout 20m
```

*(Note: verify `/home/ubuntu/calhacks-planning/prompt_b0.txt`, `prompt_L1.txt`–`prompt_L7.txt`, and `prompt_redteam_final.txt` contain §2 Standard Preamble + the exact corresponding section from this file before launching. Do NOT invoke `--fast` with `claude-opus-5-6`.)*
