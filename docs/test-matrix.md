# TEST_MATRIX.md — Tenant-Agnostic Attribution Platform (B0 & Post-B0 Lanes)

> **Purpose:** Self-contained, copy-ready implementation test specification for **B0** and all **post-B0** Claude coding lanes. Zero application code lives here. Every lane should implement its assigned `TM-*` rows directly without rereading source planning docs.
>
> **Status:** Planning specification only. Do **not** commit live secrets or real applicant PII fixtures (`calhacksmarketing` permits public pushes under strict no-secrets / synthetic-only hygiene).
>
> **Execution posture (context for lane orchestration):** Default implementation lanes run **Opus 5.6 `ultracode` + parallelism** (fast mode is unavailable on Opus 5.6; reserve fast mode strictly for supported models on mechanical/latency-sensitive lanes; non-fast `ultracode`/max for ambiguous synthesis/review; Antigravity Helium XHigh red team). B0 merges **green** with external red-team signoff before any parallel lane fans out.

---

## 1. Frozen Contract Baseline (No Lane May Reopen These)

| Area | Locked Ruling (Supersedes All Older Snapshots) |
|---|---|
| **Architecture** | Tenant-agnostic core first. Cal Hacks is an initial preset; Hive is **one** connector adapter. **No** `packages/hive-sdk/` — use generic `packages/conversion-sdk/` + thin `packages/connectors/hive/`. |
| **Entity Hierarchy** | `organization` → `program` → optional `campaign` (cross-bucket push) → `source_bucket` → `placement_ref` (universal default or typed child sub-link) → optional `short_binding` (`host_id` + code/alias) + `origin_endpoint` pattern. |
| **Unattributed** | Computed residual of conversions with **0** eligible bound touches. **Never** a linkable bucket, **never** owns a link/QR, **never** labeled `Direct` (`Direct` = tracked origin link `/r/<ref>`). |
| **Stage Model** | Single unified `program_stage` spec (`order`, `is_terminal`, `is_reversible`, `is_funnel_eligible`, `is_decision_blind`, `supports_section_progress`, `allow_repeat`). Separate contact-lead pipeline from applicant/subject stages. |
| **Connector Capabilities** | Explicit manifest booleans: `supports_arrival_logging`, `supports_cookie_binding`, `supports_stage_progress`, `supports_incomplete_pii_lookup`, `supports_reminder_execution`, `supports_decision_blindness_firewall`, `supports_opt_out`, `supports_erasure_webhook`. |
| **Navigation (Exact 5)** | `Links`, `Stalled Apps` (internal route `/incomplete`, capability-gated; hidden/disabled when tenant lacks `supports_stage_progress` / `supports_incomplete_pii_lookup`), `Overview`, `Learnings`, `Settings`. No `Campaigns`/`Journeys`/`Now`/`People`/`Chat`/`Inbox` tabs. |
| **Wire Refs & Integrity** | Simple external placement refs (`go./<slug>` or `<origin>/r/<ref>`). Internally by default, redirects mint **compact signed click refs** (`signed_click` from edge, `origin_signed` from direct origin). Bare registry refs (`registry_bare`) are **degraded fallback only**; `utm_only` is lowest tier. |
| **No Double-Hop** | Wrapped `go.` links (QR, bio, **high-stakes email**, short/shareable, evergreen retargetable) resolve at CF edge, enqueue async click (`click_origin=edge`), and `302` **directly** to origin landing (`?ref=<signed_click>`), **never** to `/r/<ref>`. Origin global middleware verifies sig, sets `__Host-` cookie, skips arrival log. `/r/<ref>` handles **direct** links only (`click_origin=origin`). |
| **3-Layer Persistence** | (1) URL `ref` transport (`next=` strictly URL-encoded), (2) server-set `__Host-` `Secure; HttpOnly; SameSite=Lax` program-scoped cookie (flag-gated, cleared on bind/logout/delete), (3) server-side binding (`touch.bound`) on signup, login, returning, and authenticated arrivals. |
| **Shared-Host & Season Flip** | `short_binding.code` unique **globally per `host_id`** (never `(org_id, host_id)`). Resolve `org_id` from lookup. Season state lives in standalone KV key `program_state:<program_id>` (atomic 1-write flip). |
| **Key-Custody Honesty** | Do **not** claim self-signing protects against an untrusted origin operator under a shared symmetric HMAC. Asymmetric edge-mint/origin-verify protects cross-hop client tampering; trusted-origin symmetric signing is labeled `origin_signed` with documented trust boundary. |
| **Mode Naming** | Production launch target is **M2** (full affiliate/cookie system). `M1 switch` and `via=<atk>` are dead residue — ban in fixtures and tests. Hive privacy policy is a **pre-launch M2 compliance gate** only (does not weaken architecture). |
| **Honesty Enums** | `measurement_basis`: `measured \| reported \| estimated \| unavailable`. `click_origin`: `edge \| origin \| none \| mixed`. `ref_integrity`: `signed_click \| origin_signed \| registry_bare \| utm_only`. `registry_status`: `verified \| unverified \| retired \| expired \| invalid_sig`. `touch_role`: `click \| shared \| carry`. `cost_status`: `actual \| preset \| uncosted` (`—`, never `$0.00`). `attribution_view`: `first \| last` (neither canonical). `provenance`: `measured_edge \| measured_origin \| client_supplied \| linkedin_api \| imported_csv \| preset`. |
| **Cost & Creative Tags** | `angle` and `format` optional on **child sub-links only** (rejected/disabled on universal bucket defaults). Default cost presets attach to `(bucket, drop/period)` and are superseded by `actual` entries at matching scope. |
| **Warmth & Cross-Cycle** | Split deterministic ladders (no opaque 0–100 scores): **Applicant warmth** vs **Contact warmth** (never merged). Cross-cycle uses `series_key`, stable versioned `subject_id` HMAC, `is_returning`, `referrer_subject_id`, and distinguishes acquisition vs reactivation. |
| **PII & `linkedin_api`** | Zero essay/resume storage; zero persistent email storage in Waggle DB; `/incomplete` is on-demand, role-gated, mutually exclusive with admissions reviewers during active review windows, `Cache-Control: no-store`, audited, formula-escaped, rate-limited. Per-person email-open tracking **banned**. `linkedin_api` rows purged at `delete_by` (8 wk org-profile / 6 mo post) and excluded at **runtime query layer** from `rollup_sealed`, AI, and MCP. |
| **UI Dark Hairline** | `#0e0e0e` canvas, `#141414` rail/surface, `#1c1c1c` hover/active, `1px solid rgba(255,255,255,0.08)` hairlines, chart grid `rgba(255,255,255,0.06)`, `1.5–2px` lines, zero drop shadows, zero table-wrapping rounded cards, zero filled pill farms, right-aligned `tabular-nums`, mono slugs/links/timestamps, 6–8 cols max, single-row control bar, flat right drawer. QR preview **must** sit on `#ffffff` with **4-module quiet zone**. |
| **Target Infra Constraints** | CF Workers Paid ($5/mo, KV, Queues, R2, free WAF) + ACA `web` (0.5 vCPU/1 GiB, `minReplicas: 0` off-season / `1` peak) + ACA Job `worker` (5-min cron `runOnce`) + Azure PG Flex `B1ms` (32 GB, HA off, **no PgBouncer**, **35 user conn cap** → pool budget peak **≤27**) + `ghcr.io` + **external** `erasure_ledger` (outside PG backup domain) + Log Analytics 100 MB/day cap. |
| **B0-Frozen Constants** | Exact values below are frozen once in B0 `CANONICAL_SPEC.md` and imported by all test suites (tests MUST read constants from the contract package, never hardcode duplicates): `REF_ALPHABET`, `REF_SIG_BYTES`, `SIGNED_CLICK_ALG` (asym vs HMAC mode flag), `SIGNED_CLICK_TTL_S`, `COOKIE_PREFIX` (`__Host-`), `COOKIE_TTL_S` (default 60d), `KEY_ID_FORMAT`, `KILL_SWITCH_SLA_S` (60s), `SMALL_SAMPLE_MIN_N` (10), `LINKEDIN_ORG_PROFILE_TTL_DAYS` (56), `LINKEDIN_POST_TTL_DAYS` (180), `APPLICANT_LINKAGE_TTL_MONTHS` (24), `POOL_WEB_MAX` (5–8/rep, max 2 reps), `POOL_WORKER_MAX` (3–5, conc 1–2), `POOL_MIGRATOR_MAX` (1), `QUEUE_BATCH_MAX` (100), `QUEUE_BATCH_TIMEOUT_S` (30), `QUEUE_CONCURRENCY_MAX` (2), `SENDGRID_MAX_BODY_BYTES`. |

---

## 2. Test Pyramid, Determinism & Naming

| Tier | Code | Runner / Environment | Determinism Rule | Budget |
|---|---|---|---|---|
| Unit | `U` | In-memory test runner (zero DB/network) | Frozen clock (`2026-10-01T12:00:00Z`), fixed PRNG seed | `<15s` full suite |
| Property | `P` | Property-based runner (`fast-check` / equivalent, ≥200 cases PR, ≥2,000 nightly) | Seed printed on failure; shrinking enabled; replay seed env var | `<30s` PR / `<5m` nightly |
| Integration | `I` | Ephemeral local Postgres (Docker) matching PG version of `B1ms`, roles `app_web`/`app_worker`/`migrator`/`graphile_worker` | Fresh schema + `SET LOCAL` wrapper; zero superuser connections in tests | `<90s` |
| Contract / Adapter | `C` | Generic `conversion-sdk` conformance suite run identically against **both** Hive adapter mock and non-Hive mock | Identical assertions across every connector implementation | `<30s` |
| Edge | `E` | Local Wrangler / Miniflare (KV, Queues, R2, WAF rule sim) | Deterministic mock clock + fault-injection proxy | `<45s` |
| UI / A11y / QR | `UI` | Headless Chromium (Playwright) + axe-core + computed luminance checker + real QR decoder (`zxing` / `jsqr`) | Fixed viewport matrix (`1440×900`, `1280×720`, `390×844`), reduced-motion on/off | `<90s` |
| Walking Skeleton | `W` | Full local stack (PG + `web` + `worker` + Miniflare edge + mock origin + UI) | Runs **Pass 1** (`org_hive_demo`) + **Pass 2** (`org_non_hive`) | `<2m` |
| Drill / Pre-M2 | `D` | Automated nightly + manual pre-launch restore/outage/load drills | Real backup dump → fresh PG + external `erasure_ledger` replay | `<10m` |

**ID format:** `TM-<DOMAIN>-<NN>` (e.g., `TM-REF-01`). Every PR implementing a row tags the test title/name with its `TM-*` ID so CI verifies matrix coverage without manual tracking.

---

## 3. B0 Hard-Gate vs. Post-B0 Lane Ownership

> **Hard Gate:** Parallel post-B0 lanes **do not start** until every `B0` row passes in CI and Antigravity Helium XHigh red team clears P0/P1 findings.

| Phase / Lane | Scope (Packages / Slices) | Mandatory Test IDs |
|---|---|---|
| **B0 — Bootstrap** *(single owner, non-fast ultracode/max + red team)* | Reconciled contracts, entity/stage/capability schemas, signed-click-ref codec + vectors, RLS/`event_dedupe`/pool baseline, golden fixtures, walking skeleton (Pass 1 + Pass 2), repo hygiene | `TM-REF-01..06, 09..12`, `TM-HOP-01..02`, `TM-MT-01..05`, `TM-GEN-01..03`, `TM-ATT-01..02`, `TM-CST-01..02`, `TM-STG-01..02`, `TM-RET-01`, `TM-SEC-17`, `TM-WS-01..02`, `TM-PROP-01..04` |
| **Lane A — Auth, Vault & Connector SDK** (`S2`, `S12`) | Auth, RBAC, review-window mutex, web-encrypt/worker-decrypt vault, generic `connector-sdk`, admin step-up audit | `TM-MT-06..07`, `TM-GEN-04..05`, `TM-SEC-01..06, 12..13` |
| **Lane B — Edge, Queue, R2 & QR** (`S5`, `S6`) | CF Worker redirect, `program_state` KV, kill switch, push queue bounds, minute-sharded R2 DLQ/replay, WAF rules, SVG/PNG QR gen | `TM-REF-07..08, 12`, `TM-HOP-03..09`, `TM-EDG-01..10`, `TM-UI-07..09`, `TM-PROP-09` |
| **Lane C — Dark Hairline UI & `Links`** (`S4`, `S7`) | Locked `#0e0e0e` grammar, WCAG 2.2 AA, `Links` program tabs, big buckets, optional child sub-links, `angle`/`format` tags, cost presets UI | `TM-CST-03..06`, `TM-GEN-06`, `TM-UI-01..06, 10..11` |
| **Lane D — Attribution & Metrics Engines** (`S21`, `S10`/`S22`) | Pure versioned attribution runs, atomic pointer swap, split warmth ladders, marketing acronyms/honesty labels, cross-cycle cohorts, suppression | `TM-ATT-03..10`, `TM-CST-01..07`, `TM-STG-03..07`, `TM-SEC-10`, `TM-PROP-05..08` |
| **Lane E — `conversion-sdk` & Hive Adapter** (`S17`, `S18`, `S19` — *Hive adapter gated on Phase 0 repo read*) | Generic origin middleware, `/r/<ref>`, cookie/login persistence, simulator, thin Hive adapter | `TM-HOP-01..09`, `TM-REF-01..12`, `TM-GEN-01..04`, `TM-SEC-01..04`, `TM-WS-01..02` |
| **Wave 3 — Loop Closure & M2** (`S20`, `S23`, `S29`, connectors) | Reconciliation, external `erasure_ledger` + clock-advance retention, `Overview`, `/incomplete` (`Stalled Apps`), SendGrid ECDSA, IG/X connectors, M2 switch | `TM-RET-02..09`, `TM-SEC-07..09, 11, 14`, `TM-EDG-11`, `TM-UI-12`, `TM-D-01..03` |
| **Wave 4 — Live Cycle & Generalizability** (`S30`, `Learnings`, referrals) | Live invite-only non-Hive tenant, cycle seal (no `linkedin_api`), alerts, reminders w/ holdout, referrals (`referrer_subject_id`), LinkedIn API | `TM-GEN-07`, `TM-ATT-09..10`, `TM-RET-05..07`, `TM-SEC-15` |
| **Wave 5 — Causal Proof, AI/MCP & Open Multi-Tenancy** | Cluster-aware experiments, forecasts, runtime-firewalled AI/MCP, open signup, custom domains, KMS | `TM-SEC-16`, `TM-MT-08`, `TM-GEN-08`, `TM-UI-13` |

---

## 4. Exact Golden Fixtures Catalog (`fixtures/golden/`)

All fixtures use **synthetic, non-PII** values (example domain `example.test` or reserved demo slugs; zero real emails or tokens). Shared HMAC test key bytes live strictly in fixture metadata labeled `TEST_ONLY_DO_NOT_USE`.

### 4.1 Baseline Tenant Fixtures (Day 1 in B0)

| Tenant ID | Archetype | Key Config / Capabilities | Purpose |
|---|---|---|---|
| `org_hive_demo` | Hackathon preset (`Cal Hacks 14.0`, `AI Hackathon 2027`, `series_key = calhacks_flagship`) | All 8 capabilities `true`; stages: `started` (rev=F, prog=T) → `section_completed` (`1..5`) → `submitted` (rev=T, term=F) → `withdrawn` (rev=T) → `checked_in` (term=T, repeat=F); admissions firewall active; outreach vs reviewer mutex during `review_window` | Full Hive-shaped path, `/r/`, `/incomplete` labeled `Stalled Apps`, cross-cycle retention |
| `org_non_hive` | Non-Hive SaaS/event tenant (`Summit 2027`, `series_key = summit_series`) | `supports_arrival_logging=false`, `supports_cookie_binding=false`, `supports_stage_progress=false`, `supports_incomplete_pii_lookup=false`, `supports_reminder_execution=false`, `supports_decision_blindness_firewall=false`, `supports_opt_out=true`, `supports_erasure_webhook=true`; stages: `rsvp_created` (term=T, **allow_repeat=T**), `purchased` (term=T, **allow_repeat=T**), `refunded` (rev=T); CSV + webhook ingest | Proves core never requires `/r/`, draft autosave, admissions firewall, `Stalled Apps`, or 1-per-stage uniqueness |
| `org_collision_b` | Second tenant sharing `go.shared.example.test` with `org_hive_demo` | Minimal config; attempts identical short code `ig` and `flyers` on `host_shared_01` | Proves global-per-`host_id` uniqueness & zero cross-tenant hijacking |

### 4.2 Exact Golden Scenario Vectors (`GF-01` .. `GF-22`)

| Fixture ID | File | Input Summary (Frozen Clock `2026-10-01T12:00:00Z`) | Expected Output / Exact Invariants |
|---|---|---|---|
| `GF-01` | `gf01_edge_signed_click.json` | `GET https://go.shared.example.test/ig-f14` → `program_state=open`, `key_id=k2026a`, `cid=cid_001`, `iat=1790856000` (`2026-10-01T12:00:00Z`), user signs in 15 min later | **1** HTTP hop (`302` → `https://hive.example.test/apply?ref=<signed_click>`, **never** `/r/`); `click_origin=edge`; `ref_integrity=signed_click`; `registry_status=verified`; `touch_role=click`; edge queue count=1; origin arrival count=0; First=1.000000, Last=1.000000 on `ig-f14` |
| `GF-02` | `gf02_direct_origin_signed.json` | `GET https://hive.example.test/r/club-abc` (direct link, never hits `go.`) | Origin `/r/` logs `click_origin=origin` (count=1), edge count=0; `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`; sets `__Host-` cookie; mints `origin_signed` (or `signed_click` per B0 signing mode); `registry_status=verified`; First=1.0, Last=1.0 |
| `GF-03` | `gf03_bare_fallback_precedence.json` | Subject `s_bare_01` has T0 `signed_click` (`ig-f14`) then T1 `registry_bare` (`email-bare-1`, fallback mode), then T2 submits | **Both** touches retain exact `ref_integrity`; **do not** silently drop or silently equate without provenance! UI marks conversion `Mixed integrity (signed_click + registry_bare)`; per B0 precedence policy (explicitly tested in `TM-REF-06`): signed first=`ig-f14`, last=`email-bare-1` flagged `degraded_bare` **or** signed-priority view — never unlabeled |
| `GF-04` | `gf04_utm_only.json` | Arrival with `?utm_source=reddit&utm_medium=post` and **no** `ref` | `ref_integrity=utm_only`; `measurement_basis=reported`; `click_origin=none` (unless `/r/` hit); excluded from `signed_click` integrity KPI; visibly tagged `utm_only` |
| `GF-05` | `gf05_via_relay_nested_next.json` | Wrapped link with `via=partner_swe` and redirect target `/login?next=/apply?ref=<signed>&via=partner_swe&tab=1` | Entire `next` URL percent-encoded (inner `?`, `&`, `=` encoded once); round-trip decode preserves `ref`, `via=partner_swe`, `tab=1` intact; attribution credits placement child while preserving `via` relay parent |
| `GF-06` | `gf06_nurture_and_carry.json` | Returning signed-out user: T0 acquisition `signed_click` (`flyers-f14`, `is_nurture=false`) → binds; T1 clicks nurture email (`nurture-rem-1`, `is_nurture=true`) → logs in; T2 submits | `first_touch=flyers-f14`; `last_acquisition=flyers-f14` (nurture **must not** overwrite non-nurture acquisition slot!); raw `last_touch=nurture-rem-1` retained separately; carry hit logged (`touch_role=carry`) without creating duplicate acquisition credit |
| `GF-07` | `gf07_copied_url_shared.json` | Same `cid=cid_copy_07` inside valid signed click ref bound by `s_user_a` at T0, then forwarded and bound by `s_user_b` at T0+10m | `s_user_a` receives `touch_role=click`; `s_user_b` receives `touch_role=shared` (never duplicate `click` count on same `cid`!); click denominator remains **1**, unique binders=2 (1 `click`, 1 `shared`) |
| `GF-08` | `gf08_unknown_new_ref.json` | Newly minted link `new-ref-99` signed with active `key_id=k2026a`, **absent** from origin's stale local registry snapshot | Valid signature accepted with `registry_status=unverified` (NOT rejected, NOT marked `retired`); queued for async reconciliation; flips to `verified` once snapshot refreshes |
| `GF-09` | `gf09_retired_revoked_ref.json` | Link `revoked-ref-01` has **cryptographically valid** unexpired signature, but exists in local revocation / kill-switch list (`retired`) | Edge returns configured fallback/410/closed page (not campaign target); origin **rejects** binding (`registry_status=retired`); zero touch bound; `retired` strictly overrides valid signature |
| `GF-10` | `gf10_expiry_and_tamper.json` | 4 variants: (a) `age = TTL - 1s`, (b) `age = TTL`, (c) `age = TTL + 1s`, (d) 1-bit flipped in payload/sig, (e) unknown `key_id=k1999`, (f) rotated previous valid `key_id=k2025b` inside grace window | (a) accepted; (b) boundary deterministic per `<=` vs `<` frozen in B0; (c) `registry_status=expired` (degraded/rejected per B0 TTL rule, never silently `verified`); (d) `invalid_sig` rejected (0 touch); (e) `invalid_sig` rejected; (f) accepted during rotation grace window and rejected after grace expiry |
| `GF-11` | `gf11_mixed_origin_bucket.json` | Bucket `ig_bio_stories`: child A (`edge`, 100 clicks, 10 submits, `$50.00`), child B (`origin`, 40 clicks, 4 submits, `$20.00`), child C (`none` feed reel, `null` clicks, 6 submits, `$30.00`) | Bucket row `click_origin=mixed`, total cost `$100.00`, total submits `20`, **blended CPC = `—` (`null`)** — NEVER `$100/140 = $0.71`! Sub-rows: edge CPC `$0.50`, origin CPC `$0.50`, unmeasurable CPC `—`; blended CPA `$5.00` labeled `All measured submits` |
| `GF-12` | `gf12_uncosted_vs_zero.json` | Bucket `discord`: zero cost entries (`cost_status=uncosted`). Bucket `campus_slack`: explicit actual `$0.00` (`amount_cents=0, cost_status=actual`) | `discord`: `cost=null` → UI renders `—` / `Uncosted`, CPC `—`, CPA `—` (NEVER `$0.00` or `NaN`/`Infinity`). `campus_slack`: `cost=0` → UI renders `$0.00` (`Actual`), CPC `$0.00` (if clicks > 0, else `—`) |
| `GF-13` | `gf13_cost_supersession.json` | Bucket `campus_flyers`, drop `drop_fall_open`: preset `$40.00` print + `120 min × $20/hr` (`$40.00`) = **`$80.00`**. Then log actual `$63.50` at `(campus_flyers, drop_fall_open)`. Then child `sub_soda` logs actual `$25.00` (`scope=child_additive` vs `scope=child_carve_out`) | After drop actual: total = **`$63.50`** (`actual`, preset superseded — NOT `$143.50`!). With `child_additive` `$25.00`: bucket = `$88.50` (`drop_fall_open` `$63.50` + `sub_soda` `$25.00`). With `child_carve_out` `$25.00`: bucket = `$63.50` (unallocated parent `$38.50` + `sub_soda` `$25.00`). Conservation invariant holds in both modes |
| `GF-14` | `gf14_linkedin_vs_client.json` | Two posts: P1 (`provenance=linkedin_api`, org-profile metric + post metric, `collected_at=2026-10-01T00:00:00Z`), P2 (`provenance=client_supplied`, same date) | P1 org-profile `delete_by = 2026-11-26T00:00:00Z` (+56d); P1 post `delete_by = 2027-03-30T00:00:00Z` (+180d). P2 survives both purges. P1 **excluded** from `rollup_sealed`, AI prompts, and MCP responses |
| `GF-15` | `gf15_stage_reversal_resubmit.json` | `org_hive_demo` (`allow_repeat=false`): `submitted` (T0) → `withdrawn` (T1) → `submitted` (T2). Compare with `org_non_hive` (`allow_repeat=true`): `rsvp_created` (evt1, T0) → `rsvp_created` (evt2, T1) | `org_hive_demo`: net active submissions = **1** (history preserves all 3 transitions, NO recount to 2; withdrawn removes from active denominator). `org_non_hive`: **2** distinct conversion rows, each with independent attribution credits summing to `1.000000` |
| `GF-16` | `gf16_cross_cycle_hmac_rotation.json` | `series_key=calhacks_flagship`: Cycle 14 (2026) `s_al` acquired via `flyers-f14`; HMAC key rotates `hk_v1 → hk_v2` before Cycle 15 (2027); `s_al` returns in Cycle 15 (`is_returning=true`) AND refers `s_bo` (`referrer_subject_id=s_al`); `s_al` also returns in Cycle 16 (2028) past 24-mo linkage purge | Cycle 15 counts `s_al` as **reactivation** (returning), NOT new acquisition; `s_bo` counted as **referred** (`origin_program=ch14`, `origin_bucket=flyers-f14`); Cycle 14→15 and 14→16 cohort retention survives 24-mo linkage purge via pre-computed `series_cohort_membership` / cycle-pair rollups |
| `GF-17` | `gf17_subject_erasure_restore.json` | `s_erase_99` has touches, conversions, `event_dedupe` entries, queue/cache rows, and rollup contribution; emits `subject.deleted` at T1 → `erasure_ledger` (external) records keyed hash; then PG restores T0 snapshot (before T1!) | Immediately post-restore, before traffic opens: external ledger replay removes `s_erase_99` from `subject`, `touch`, `conversion`, scrubs/tombstones subject-derived `event_dedupe` keys, recomputes affected unsealed rollups; `s_erase_99` **never** resurrects; ledger contains **zero** plaintext emails/IDs |
| `GF-18` | `gf18_non_hive_csv_only.json` | `org_non_hive` imports 3 CSV rows (`purchased`, repeat order IDs `ord_1`, `ord_2` for same buyer `b_1`, `ord_3` for `b_2`) with inline `placement_ref` and `utm_only` row | Zero errors; `Stalled Apps` hidden; 0 Hive terms in UI/API; `b_1` produces 2 conversion rows (`ord_1`, `ord_2`); `rollup` shows `origin_arrival=unavailable` cleanly |
| `GF-19` | `gf19_linkedin_canary.json` | Canary row `provenance=linkedin_api`, unique marker string `CANARY_LI_9F3A2B` inside post title & metric note | Marker **must never** appear in: `rollup_sealed` rows, AI prompt context builder output, MCP tool response, or CSV export after `delete_by` |
| `GF-20` | `gf20_sendgrid_webhook.json` | 4 raw payloads: (a) valid ECDSA sig + `delivered` + `open` batch events, (b) 1 whitespace byte added post-sign, (c) oversized body (`SENDGRID_MAX_BODY_BYTES + 1`), (d) `open` event carrying recipient ID/email | (a) `200`, aggregate `delivered` count incremented, **per-person `open` dropped** (aggregate-only or ignored per spec); (b) `401`, zero body stored; (c) `413`, rejected before JSON buffer/parse; (d) zero recipient-level open row persisted anywhere |
| `GF-21` | `gf21_stalled_apps_payload.json` | 4 mock subjects on origin `/incomplete`: 2 incomplete (`furthest_section=3/5 · Short Essays`, idle 52h; `4/5 · Resume`, idle 12h), 1 `submitted`, 1 `rejected`; plus CSV-injection test name `=CMD('calc')` | Endpoint returns **only** the 2 incomplete rows; `submitted`/`rejected` rejected even if queried explicitly; **zero** essay/resume text fields; CSV export prefixes formula cells safely (`'=CMD...` / neutralizer); `Cache-Control: no-store`; zero email stored in Waggle PG |
| `GF-22` | `gf22_unattributed_residual.json` | Program has 100 active submissions; 74 have ≥1 eligible bound touch; 26 have 0 bound touches | `Unattributed` residual = `26` (`26.0%`); **zero** row in `source_bucket` / `placement_ref` / `short_binding` tables; **no** QR icon; UI displays `Unattributed` (never `Direct` or `Unattributed / Direct`) |

### 4.3 Compact Canonical Fixture Shapes (Data Contract Only — No App Code)

```json
// tenant_manifest (non-Hive example: org_non_hive)
{
  "org_id": "org_non_hive",
  "slug": "summit-demo",
  "display_name": "Summit Demo",
  "preset_key": "generic_event",
  "capabilities": {
    "supports_arrival_logging": false,
    "supports_cookie_binding": false,
    "supports_stage_progress": false,
    "supports_incomplete_pii_lookup": false,
    "supports_reminder_execution": false,
    "supports_decision_blindness_firewall": false,
    "supports_opt_out": true,
    "supports_erasure_webhook": true
  },
  "stages": [
    { "key": "rsvp_created", "order": 1, "is_terminal": true, "is_reversible": true, "is_funnel_eligible": true, "is_decision_blind": false, "supports_section_progress": false, "allow_repeat": true },
    { "key": "purchased", "order": 2, "is_terminal": true, "is_reversible": true, "is_funnel_eligible": true, "is_decision_blind": false, "supports_section_progress": false, "allow_repeat": true },
    { "key": "refunded", "order": 3, "is_terminal": true, "is_reversible": false, "is_funnel_eligible": false, "is_decision_blind": false, "supports_section_progress": false, "allow_repeat": true }
  ]
}
```

```json
// event_envelope (unified across Hive and non-Hive connectors)
{
  "event_id": "evt_01J9EXAMPLE0001",
  "org_id": "org_hive_demo",
  "program_id": "prog_ch14",
  "connector_id": "conn_hive_01",
  "identity_namespace": "hive_applicant_v2",
  "external_subject_id": "hmac_v2_8a1f...",
  "event_type": "touch.bound",
  "occurred_at": "2026-10-01T12:15:00Z",
  "provenance": "measured_origin",
  "dedupe_key": "conn_hive_01:touch.bound:cid_001:hmac_v2_8a1f...",
  "payload": {
    "placement_ref": "ig-f14",
    "via_ref": null,
    "cid": "cid_001",
    "key_id": "k2026a",
    "ref_integrity": "signed_click",
    "registry_status": "verified",
    "click_origin": "edge",
    "touch_role": "click",
    "is_nurture": false
  }
}
```

```json
// erasure_ledger_entry (stored OUTSIDE primary Postgres backup domain; zero plaintext PII)
{
  "ledger_seq": 42,
  "erased_at": "2026-10-02T09:00:00Z",
  "org_id": "org_hive_demo",
  "identity_namespace": "hive_applicant_v2",
  "key_version": "el_k1",
  "subject_keyed_hash": "sha256_hmac_b31d...",
  "scope": "subject_delete",
  "reason": "subject.deleted"
}
```

---

## 5. Detailed Test Matrix by Domain

### 5.1 Signed Click Refs, Bare Fallback, Rotation & Revocation (`TM-REF-*`)

| ID | Lane / Phase | Tier | Scenario & Precondition | Assertion / Invariant | Failure Mode Caught |
|---|---|---|---|---|---|
| `TM-REF-01` | B0, E | `U` | Encode/decode round-trip using B0 `REF_ALPHABET`, `key_id`, `iat`, `cid`, `placement_ref`, `sig` (`GF-01`) | Byte-exact decode; URL-safe without percent-escaping; fits QR compact budget (≤ B0 max URL length) | Charset breakage, oversized QR density |
| `TM-REF-02` | B0, E | `U` | Tamper any single bit in header, `placement_ref`, `cid`, `iat`, or `sig` (`GF-10d`) | Fails closed with `registry_status=invalid_sig`; zero fallback to bare ref | Forgery / truncation bugs |
| `TM-REF-03` | B0, E | `U` | Expiry boundaries: `TTL-1s`, `TTL`, `TTL+1s`, plus clock skew tolerance (`GF-10a-c`) | Deterministic transition at exact B0 boundary; expired never tagged `verified` | Off-by-one TTL or silent accept |
| `TM-REF-04` | B0, E | `U` | Key rotation: active `k2026a`, grace-window `k2025b`, expired `k2024a`, unknown `k1999` (`GF-10e-f`) | Minting always uses active key; verification accepts active + grace only; expired/unknown fail closed | Handover outage or zombie key |
| `TM-REF-05` | B0, E | `I` | Asymmetric edge-mint / origin-verify custody check (when configured) | Origin verifier key **cannot** mint a valid `signed_click`; symmetric test mode tags `origin_signed` explicitly | Overclaiming fraud resistance under shared HMAC |
| `TM-REF-06` | B0, D | `I` | Mixed journey: `signed_click` + `registry_bare` + `utm_only` (`GF-03`, `GF-04`) | Every touch preserves own `ref_integrity`; conversion view surfaces exact integrity mix badge; B0 precedence rule deterministic (no accidental overwrite) | Silent quality laundering |
| `TM-REF-07` | B, E | `E` | `unknown_new` valid signature absent from stale origin snapshot (`GF-08`) | Accepted with `registry_status=unverified`; reconciled to `verified` after snapshot sync; alerts if stuck > SLA | Dropping newly launched campaign links |
| `TM-REF-08` | B, E | `E` | `retired` revoked ref carrying valid unexpired signature (`GF-09`) | Edge does not forward to target; origin rejects binding (`registry_status=retired`); kill-switch list overrides crypto validity | Broken 60s kill switch |
| `TM-REF-09` | B0, E | `I` | Copied signed-click URL bound by 2 distinct subjects (`GF-07`) | First binder = `click`, second = `shared`; click denominator = 1; never inflates click count | Shared-URL click inflation |
| `TM-REF-10` | B0, E | `U` | Bare fallback disabled vs enabled tenant flag | When bare fallback disabled, bare ref yields `invalid_sig`/rejected; when enabled, accepted strictly as `registry_bare` (degraded) | Unintended downgrade path |
| `TM-REF-11` | B0, E | `U` | `via` relay parent present with valid child ref (`GF-05`) | Relay parent validated against same `(org_id, program_id)`; cross-org `via` rejected | Cross-tenant relay injection |
| `TM-REF-12` | B0, B | `U` | Reject dead `atk` / `M1 switch` field aliases in strict parser | Parser ignores or rejects legacy `via=<atk>` tokens cleanly without crashing | Stale protocol drift |

### 5.2 Redirect Topology, No-Double-Hop, Cookies, Prefetches & `next=` (`TM-HOP-*`)

| ID | Lane / Phase | Tier | Scenario & Precondition | Assertion / Invariant | Failure Mode Caught |
|---|---|---|---|---|---|
| `TM-HOP-01` | B0, E | `E+I` | Wrapped `go.` link (`GF-01`) end-to-end trace | Exactly **1** redirect hop (`go.` → `origin/landing?ref=<signed_click>`); **zero** requests hit `/r/`; `edge_clicks=1`, `origin_arrivals=0` | Double-hop latency + double-logging |
| `TM-HOP-02` | B0, E | `I` | Direct origin link `/r/<ref>` (`GF-02`) | Origin returns `302` (or configured landing) with `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`; `origin_arrivals=1`, `edge_clicks=0` | Cached redirects, ref leak in Referer, SEO indexing |
| `TM-HOP-03` | B, E | `I` | Global origin landing middleware receives `?ref=<signed_click>` from `go.` | Sets `__Host-<prefix>` with `Secure; HttpOnly; SameSite=Lax; Path=/` (**no** `Domain` attribute), `Cache-Control: no-store`, skips arrival log, strips ref only **after** bind | Cookie rejected by browser (`__Host-` violated) or arrival double-count |
| `TM-HOP-04` | E | `I` | Next.js `<Link>` prefetch (`Purpose: prefetch` / `Next-Router-Prefetch`) and link-preview bots vs mobile webview lacking `Sec-Fetch-*` | Prefetch/known preview bots do **not** increment clicks or allocate anonymous server sessions; bare mobile webview navigation (no `Sec-Fetch-*`) **still** binds ref | Inflated clicks or dropped IG/Discord webviews |
| `TM-HOP-05` | E | `U` | Nested `next=` encoding round-trip with `?`, `&`, `=`, `#`, unicode, repeated query params (`GF-05`) | Strictly encoded once; zero truncated `ref` or `via` after redirect through `/login?next=...` | Broken OAuth/email login handoff |
| `TM-HOP-06` | E | `I` | Browser refresh (`F5`) on landing URL with `?ref=<signed_click>` & returning signed-in user arrival | Refresh does not double-count edge/origin arrival; authenticated arrival binds immediately and clears cookie + strips `?ref=` | Refresh inflation, sticky post-bind ref |
| `TM-HOP-07` | E | `I` | Pending ref survives OAuth redirect (`GET` callback) & email magic-link login challenge (same-browser) | `__Host-` cookie + server-side pending bind survive challenge and bind once on completion; cookie cleared on bind, logout, and delete | Lost attribution at login |
| `TM-HOP-08` | E | `I` | Cross-site `form_post` OAuth callback (e.g., Apple Sign-In simulation) | Explicitly documents & tests fallback transport (server-side state token / URL `next` carrying signed ref) when `SameSite=Lax` cookie is omitted on POST | Silent attribution loss on Apple Sign-In |
| `TM-HOP-09` | B, E | `I` | High-stakes email / QR / bio link generator check | Generator defaults QR, bio, and **email** placement links to edge `go.` host (outage isolation); ordinary long digital links permit direct `/r/` | Single-point origin outage killing email/QR |

### 5.3 Multi-Tenant Isolation, Shared-Host Uniqueness, Pool Caps & RLS (`TM-MT-*`)

| ID | Lane / Phase | Tier | Scenario & Precondition | Assertion / Invariant | Failure Mode Caught |
|---|---|---|---|---|---|
| `TM-MT-01` | B0 | `I` | `org_hive_demo` and `org_collision_b` both attempt `short_binding.code = "ig"` on `host_shared_01` | **DB unique constraint rejects** second insert globally per `host_id` (error code `23505`); unauthenticated redirect resolves `org_id` from `(host_id, code)` unambiguously | Tenant hijacking / shadowing on shared host |
| `TM-MT-02` | B0 | `I` | Cross-tenant read/write/update/delete across **every** tenant-scoped table using `app_web` and `app_worker` (`NOBYPASSRLS`) | Zero rows returned or mutated when `SET LOCAL app.org_id = 'org_non_hive'` queries `org_hive_demo` IDs | Missing RLS policy |
| `TM-MT-03` | B0 | `I` | Connection-pool reuse under transaction pooling (`max=1` connection): Tx1 sets `org_hive_demo`, commits/rolls back; Tx2 runs **without** setting `app.org_id` | Tx2 fails closed (**0 rows** or explicit error), **never** reads `org_hive_demo`! Helper rejects queries outside explicit transaction | Session variable leak across PgBouncer/pool |
| `TM-MT-04` | B0 | `I` | `subject` uniqueness across two connectors in same org with identical `external_subject_id` | Distinct rows under `(org_id, identity_namespace, external_subject_id)`; zero silent merge | Cross-connector subject collision |
| `TM-MT-05` | B0 | `I` | `graphile_worker` isolated schema + `NOBYPASSRLS` worker iterating Org A → Org B | Job queue reads/locks without RLS deadlock; org context cleanly reset between Org A and Org B inside same worker run | Graphile deadlock or cross-org job bleed |
| `TM-MT-06` | A | `I` | Role split verification: `app_web` vs `app_worker` vs `migrator` | `app_web` cannot DDL, cannot read `worker`-only secret rows; `app_worker` cannot DDL; neither holds `BYPASSRLS` or superuser | Privilege escalation |
| `TM-MT-07` | A | `I` | Connection-budget enforcement test simulating peak ACA layout (`web` 2 reps × `POOL_WEB_MAX` + `worker` Job `POOL_WORKER_MAX` + `migrator` 1) | `pg_stat_activity` peak user connections **≤ 27** (< 35 `B1ms` user cap) under concurrent ingest + job drain + dashboard load | Exhausting `B1ms` connections (no PgBouncer) |
| `TM-MT-08` | Wave 5 | `I` | Open signup creates Org C + custom domain `go.orgc.test` | Zero visibility into Org A/B links, buckets, presets, or rollups; custom hostname pending TTL reaper reclaims abandoned hostnames | CF for SaaS 100-free quota exhaustion / leak |

### 5.4 Non-Hive Tenant Generalizability Proof & Connector Capabilities (`TM-GEN-*`)

| ID | Lane / Phase | Tier | Scenario & Precondition | Assertion / Invariant | Failure Mode Caught |
|---|---|---|---|---|---|
| `TM-GEN-01` | B0, E | `C` | Run full `conversion-sdk` conformance suite against **both** Hive mock and non-Hive mock | Both pass identically with zero `if (tenant === 'hive')` branches in core packages | Hidden tenant-type branching |
| `TM-GEN-02` | B0 | `U` | Static architectural lint across core packages (`packages/core`, `attribution`, `metrics`, `ui`, `conversion-sdk`) | Zero imports of `connectors/hive` or `packages/hive-sdk`; zero hardcoded literals `go.hackberkeley.org`, `Cal Hacks`, `Only Hive can`, `Stalled Apps` (outside `presets/calhacks/` and `connectors/hive/`) | Hive jargon leaking into core |
| `TM-GEN-03` | B0 | `I` | `org_non_hive` runs full ingest → rollup → attribution via inline `placement_ref` CSV/webhook (`GF-18`) | Zero requirement for `/r/`, transactional outbox, server-side auth tables, or draft autosave; `click_origin=none` / `origin_arrival=unavailable` reported honestly | Assuming every tenant owns an origin DB |
| `TM-GEN-04` | A, E | `I` | Capability-gated API enforcement: hit `/api/orgs/org_non_hive/incomplete` and reminder endpoints | Returns `404` or `403` `capability_disabled` (never `500` or empty fake data) when capability flag is `false` | Dead/broken endpoints on non-Hive tenants |
| `TM-GEN-05` | A | `U` | Connector manifest validator rejects unknown/missing capability flags or invalid `program_stage` ordering | Schema error on boot/registration; rejects `decision_blind=true` without firewall handler declared | Misconfigured tenant preset |
| `TM-GEN-06` | C | `UI` | Render full 5-nav shell logged in as `org_non_hive` | `Stalled Apps` tab **hidden** (or clearly disabled per B0 nav contract); zero hackathon copy (`hacker`, `essays`, `resume`, `building`, `school`); `Links`, `Overview`, `Learnings`, `Settings` fully functional | Hackathon UI dead screen |
| `TM-GEN-07` | Wave 4 | `I` | Live invite-only non-Hive tenant onboarding test (configuration-only) | Provisioned solely via tenant manifest + connector config + zero core schema migration or code deploy | Premature "generalizable" claim |
| `TM-GEN-08` | Wave 5 | `I` | Single-step signup program warmth evaluation (`supports_stage_progress=false`) | Applicant warmth `hot` rule ("2+ sections complete") does **not** misclassify single-step signups as permanently `cold`; marks section tier `unavailable` | Meaningless warmth metric |

### 5.5 Attribution Engine, Credit Invariants, Versioned Runs & Warmth/Cross-Cycle (`TM-ATT-*`)

| ID | Lane / Phase | Tier | Scenario & Precondition | Assertion / Invariant | Failure Mode Caught |
|---|---|---|---|---|---|
| `TM-ATT-01` | B0 | `U` | Exact First-Touch and Last-Touch calculations across multi-touch paths (`GF-01`, `GF-06`, `GF-22`) | Integer micro-credits (`1_000_000` = `1.000000`); exact sum per `(org, program, conversion, view)` equals `1_000_000` (if ≥1 eligible touch) or `0` (residual=1); neither view labeled canonical | Float drift, missing residual |
| `TM-ATT-02` | B0 | `I` | Versioned `attribution_run_id` rerun with injected crash **mid-write** under per-`(org_id, program_id)` advisory lock | Readers querying `current_run_id` see complete prior run (credit sum = `1_000_000` at every instant); failed run rows orphan cleanly; concurrent reruns serialize or skip without partial swap | Partial non-sum-to-1 credits |
| `TM-ATT-03` | D | `U` | Out-of-order late-arriving event before T0 triggers rerun | New `attribution_run_id` flips `first_touch` accurately, atomically swaps pointer, records audit delta; idempotent on second rerun | Stale First-Touch on late sync |
| `TM-ATT-04` | D | `U` | Nurture vs acquisition `last_acquisition` slot (`GF-06`) | Nurture email click never overwrites prior non-nurture `last_acquisition`; raw `last_touch` still visible | Nurture stealing acquisition credit |
| `TM-ATT-05` | D | `U` | Determinism: `event_dedupe` drops exact duplicate event IDs & dedupe keys | Re-ingesting identical batch 3× yields bit-identical touches, conversions, credits, and rollups | Double-counted conversions |
| `TM-ATT-06` | D | `U` | Split deterministic warmth ladders (Applicant vs Contact) | Applicant: `>=2 sections`→`hot`, started `<2`→`warm`, unstarted→`cold`. Contact: opted-in + click/repeat→`warm`, opted-in + 0 clicks→`cold`. **Never** merges populations; **never** outputs 0–100 score | Opaque score / population mixing |
| `TM-ATT-07` | D | `U` | Marketing acronym & honesty label parity (`CPC`, `CPA`, `CVR`, `CTR`, `ROAS`/`CPL` if applicable) | Zero-denominator returns `null` (`—`), never `NaN`/`Infinity`/`$0.00`; every metric carries `measurement_basis`, `click_origin`, `sample_size` (`Small sample` when `< SMALL_SAMPLE_MIN_N`) | Misleading metric cards |
| `TM-ATT-08` | D | `U` | `Model-sensitive` marker when `first` vs `last` credit share differs above threshold | Flags channel deterministically when `|first - last| / max(first,last)` crosses B0 threshold; renders plain muted text, not filled pill | Hiding attribution ambiguity |
| `TM-ATT-09` | D, Wave 4 | `I` | Cross-cycle returning vs new vs referred with HMAC key rotation (`GF-16`) | `hk_v1 → hk_v2` continuity preserves `s_al` as **reactivation** (not new acquisition); `s_bo` carries `referrer_subject_id=s_al` and `origin_program=ch14` | Student handover breaking LTV/return rate |
| `TM-ATT-10` | D, Wave 4 | `I` | Cycle N → N+1 → N+2 retention query runs **after** 24-month linkage purge simulation | Pre-computed `series_cohort_membership` / cycle-pair rollups still answer which Cycle N bucket drove highest Cycle N+1/N+2 return rate | Retention query returning empty after purge |

### 5.6 Cost Accounting, Presets, Supersession, Uncosted & Mixed Denominators (`TM-CST-*`)

| ID | Lane / Phase | Tier | Scenario & Precondition | Assertion / Invariant | Failure Mode Caught |
|---|---|---|---|---|---|
| `TM-CST-01` | B0, D | `U` | Uncosted bucket vs explicit `$0.00` actual (`GF-12`) | `uncosted` → `amount_cents=null` → renders `—` / `Uncosted` (CPC/CPA `—`). Explicit `actual` `0` → renders `$0.00` (`Actual`). Aggregates mark `partial_cost` if any child is `uncosted` (never treats `null` as `0`) | Treating missing cost as free (`$0.00`) |
| `TM-CST-02` | B0, D | `U` | Drop-level preset superseded by drop-level actual (`GF-13`) | Preset `$80.00` superseded by actual `$63.50` → total **`$63.50`**, `cost_status=actual` (audit retains superseded preset link) | Double-counting preset + actual (`$143.50`) |
| `TM-CST-03` | C, D | `U` | Child sub-link actual `$25.00` in both `child_additive` and `child_carve_out` modes (`GF-13`) | Conservation holds: `SUM(child_allocated) + unallocated_parent == bucket_total`; zero double-division over siblings | Broken loaded-cost rollup |
| `TM-CST-04` | C, D | `U` | Mixed-origin bucket (`edge` + `origin` + `none`, `GF-11`) | Blended CPC = **`null` (`—`)**; sub-rows expose isolated `edge` CPC (`$0.50`), `origin` CPC (`$0.50`), `unmeasurable` (`—`); `click_origin=mixed` | Mixing incompatible click denominators |
| `TM-CST-05` | C | `I` | `angle` / `format` tag validation on link creation | **Allowed** on typed child sub-links; **rejected/blocked** on universal bucket default link (`400 universal_link_forbids_creative_tags`) | Fabricated creative attribution on universal QR |
| `TM-CST-06` | C | `I` | Volunteer hourly-rate field generalization | Program stores optional labor-cost rule (not required hardcoded `hourly_rate`); `org_non_hive` omits labor math cleanly without `$NaN` | Hackathon labor assumption breaking SaaS org |
| `TM-CST-07` | D | `U` | Currency / integer-cent arithmetic | All stored math uses integer cents (or minor units + ISO currency code); zero cross-currency addition without explicit rejection | Floating-point penny drift / currency mix |

### 5.7 Stage Model, Reversals, Repeat Conversions & Honesty Enums (`TM-STG-*`)

| ID | Lane / Phase | Tier | Scenario & Precondition | Assertion / Invariant | Failure Mode Caught |
|---|---|---|---|---|---|
| `TM-STG-01` | B0 | `I` | `allow_repeat=false`: `submitted → withdrawn → submitted` (`GF-15`) | History retains 3 transition events; active net conversion count = **1** (no recount to 2); withdrawn subject leaves active submitted funnel | Double-counting resubmissions |
| `TM-STG-02` | B0 | `I` | `allow_repeat=true`: two `rsvp_created` / `purchased` events for same subject (`GF-15`, `GF-18`) | DB uniqueness permits distinct `conversion_key`/event IDs; **2** independent conversion rows, each with credit sum `1_000_000` | Breaking SaaS/recurring events |
| `TM-STG-03` | D | `U` | Unified `program_stage` enum integrity | Single source of truth across Planning, Funnel, Attribution, and API; rejects unknown stage keys at ingest (`400 unknown_stage`) | 4 competing stage definitions drifting |
| `TM-STG-04` | D | `U` | Progress monotonic tracking (`furthest_section`) vs `last_active_at` | Saving section 2 after reaching section 4 keeps `furthest_section=4`, updates `last_active_at`; never regresses funnel drop-off bar | Funnel regression on draft edit |
| `TM-STG-05` | D | `U` | Exact-once `is_funnel_eligible` projection | Non-funnel stages (`withdrawn`, `refunded`) excluded from forward conversion numerator while tracked cleanly in reversal rate | Inflated CVR |
| `TM-STG-06` | D | `U` | `rollup_daily` generic origin-arrival dimension | Columns keyed by `click_origin` (`edge`, `origin`, `none`), zero hardcoded `hive_arrivals` column name | Hive-shaped rollup schema |
| `TM-STG-07` | D | `U` | Cross-bucket `campaign` push filter (`program` → optional `campaign` → `source_bucket`) | Querying `campaign = ch14_apps_open` aggregates Instagram + Email + Discord drops accurately without adding a top-level `Campaigns` tab | Losing cross-channel push questions |

### 5.8 Retention, Clock-Advance Purge, `linkedin_api` Limits & External `erasure_ledger` (`TM-RET-*`)

| ID | Lane / Phase | Tier | Scenario & Precondition | Assertion / Invariant | Failure Mode Caught |
|---|---|---|---|---|---|
| `TM-RET-01` | B0 | `I` | Monthly partitioning for **both** `event` and `event_dedupe` | Partitions auto-created ahead of clock; dropping month M-R drops matching `event_dedupe` partition without full-table vacuum bloat | Unbounded `event_dedupe` growth |
| `TM-RET-02` | Wave 3 | `I` | Clock-advance purge for `linkedin_api` org-profile (+56d) & post (+180d) (`GF-14`) | At `delete_by - 1s`: present. At `delete_by + 1s`: deleted from base tables, derived rollups, caches, exports; `client_supplied` row untouched | Violating LinkedIn deletion limits |
| `TM-RET-03` | Wave 3 | `I` | `rollup_sealed` exclusion check (`GF-14`, `GF-19`) | Sealing a cycle inserts **zero** `linkedin_api` rows/aggregates; canary `CANARY_LI_9F3A2B` absent from `rollup_sealed` | Immutable sealed table violating deletion TTL |
| `TM-RET-04` | Wave 3 | `I` | `subject.deleted` cascade (`GF-17`) | Deletes/pseudonymizes `subject`, `touch`, `conversion`, unsealed rollups; scrubs/tombstones subject-derived `event_dedupe` keys; appends keyed hash to **external** `erasure_ledger`; zero plaintext ID/email in ledger | Partial erasure / PII left in dedupe |
| `TM-RET-05` | Wave 3, `D` | `D+I` | **Backup-restore resurrection drill (`TM-D-01`)** (`GF-17`) | Snapshot PG at T0 → erase `s_erase_99` at T1 (writes external Blob/R2 ledger) → restore T0 PG into fresh DB → run replay job **before** opening traffic → assert `s_erase_99` absent everywhere | Ledger rolled back inside PG snapshot |
| `TM-RET-06` | Wave 3 | `I` | Ledger isolation check | Confirm `erasure_ledger` storage target / credentials / bucket is **outside** primary Postgres backup domain; worker fails closed on startup if ledger unreachable in restore mode | Silent misconfig co-locating ledger in PG |
| `TM-RET-07` | Wave 4 | `I` | Clock-advance applicant linkage purge (`program_end + 24 months`) | PII/subject linkage purged at 24m while anonymized/pre-computed `series_cohort_membership` cycle-pair aggregates survive (`TM-ATT-10`) | Breaking 3-cycle retention or violating purge |
| `TM-RET-08` | Wave 3 | `I` | Replayed `subject.deleted` idempotency | Running external `erasure_ledger` replay 2× produces identical end state with zero errors | Non-idempotent restore drill |
| `TM-RET-09` | Wave 3 | `I` | Erasure webhook auth & replay safety | Unsigned or wrong-org `subject.deleted` webhook returns `401`/`403` and writes nothing; valid webhook queues erasure transactionally | Malicious cross-org deletion DoS |

### 5.9 PII, `no-store`, Access Control, Review-Window Mutex, SendGrid, Suppression & AI/MCP (`TM-SEC-*`)

| ID | Lane / Phase | Tier | Scenario & Precondition | Assertion / Invariant | Failure Mode Caught |
|---|---|---|---|---|---|
| `TM-SEC-01` | A, E | `I` | `/incomplete` (`Stalled Apps`) endpoint returns **only** incomplete records (`GF-21`) | Requesting explicit `subject_id[]` of `submitted`/`rejected` applicants fails closed / omits them; rejects Waggle source/bucket filter params entering Hive | PII oracle deanonymizing completed/rejected |
| `TM-SEC-02` | A, E | `I` | `/incomplete` payload schema assertion (`GF-21`) | Allowlist check: zero keys matching `essay`, `resume`, `transcript`, `gpa`, `demographics`, `review_score` | Accidental essay/resume exposure |
| `TM-SEC-03` | A, E | `I` | Zero persistent email storage in Waggle DB | After loading `/incomplete` + triggering CSV export, grep/query **all** Waggle PG tables, Redis/KV, R2, and Log Analytics capture for fixture email strings → **0 hits** | Transient PII leaking into storage/logs |
| `TM-SEC-04` | A, E | `I` | HTTP headers on `/incomplete`, `/r/<ref>`, landing cookie middleware, and export routes | `Cache-Control: no-store`, `Pragma: no-cache`, CDN Bypass Cache header config verified; zero `public`/`s-maxage` | Shared proxy caching applicant PII / cookies |
| `TM-SEC-05` | A | `I` | Review-window mutual exclusion (RBAC + time window) | User holding `admissions_reviewer` blocked from `outreach_pii` during active `review_window` (and vice versa); attempting dual assignment rejected (`409 role_mutex_conflict`); pre-review cutoff freezes exports | Dual-role bias / firewall breach |
| `TM-SEC-06` | A | `I` | CSV export safety (`GF-21`) | Formulas prefixed/neutralized (`=`, `+`, `-`, `@`, `\t`, `\r`); rate cap & row cap enforced (`429`); watermark header/footer includes actor + timestamp; `audit_log` records actor/filter/count/time (**never** raw email list) | Formula injection / unaudited mass scrape |
| `TM-SEC-07` | Wave 3 | `I` | SendGrid ECDSA raw-body verification (`GF-20a-c`) | Verified on **exact raw bytes** before JSON parse; 1 whitespace byte change → `401` + zero body stored; payload `> SENDGRID_MAX_BODY_BYTES` → `413` before buffering | Signature bypass / Worker OOM |
| `TM-SEC-08` | Wave 3 | `I` | Per-person email open-tracking ban (`GF-20d`) | Ingest drops/rejects recipient-level `open` events (only aggregate batch counters allowed); zero per-subject `email.opened` row in DB or API | Surreptitious pixel tracking violation |
| `TM-SEC-09` | Wave 3 | `I` | Admissions firewall DTO & query audit | Admissions reviewer DTO/API/export returns **zero** `source_bucket`, `placement_ref`, `via`, `utm_*`, or marketing tags | Marketing source leaking into judging |
| `TM-SEC-10` | D | `U+I` | Small-sample `< SMALL_SAMPLE_MIN_N` (`10`) + difference-attack defense | Fixed canonical/sponsor recap tables apply deterministic secondary suppression (or reject arbitrary ad-hoc slicing!) so `Total - Shown` never reveals suppressed cell `1..9` | Naive `<10` suppression defeated by subtraction |
| `TM-SEC-11` | Wave 3 | `I` | No anonymous server sessions on bots/crawlers | 100 unauthenticated bot hits to `go.`, `/r/`, and landing routes create **0** rows in `session` table | DB session-table bloat DoS |
| `TM-SEC-12` | A | `I` | Web-encrypt / worker-decrypt secret isolation | `app_web` env lacks decryption key (cannot plaintext-read stored connector token via unit/integration call); replacing live credential requires step-up auth + writes `audit_log` | Secret exfiltration / silent token swap |
| `TM-SEC-13` | A | `I` | Decision-blindness config for non-Hive tenant | Generic tenant flagging a `program_stage` as `is_decision_blind=true` (e.g., scholarship) triggers identical firewall assertion as Hive | Firewall hardcoded to Hive admissions |
| `TM-SEC-14` | Wave 3 | `I` | Pre-M2 privacy policy flag gate | Enabling M2 production mode without `privacy_policy_approved_at` + version reference returns explicit config gate failure | Launching live cookie binding without notice |
| `TM-SEC-15` | Wave 4 | `I` | Reminder execution with holdout group + opt-out check | Origin-executed reminder skips `opted_out=true` subjects and deterministic `holdout` cohort; logs aggregate send/holdout counts without storing emails in Waggle | Spamming opted-out applicants / lost lift test |
| `TM-SEC-16` | Wave 5 | `I` | **Runtime** AI/MCP `linkedin_api` firewall (`GF-19`) | Inject canary `CANARY_LI_9F3A2B` (`provenance=linkedin_api`) directly into DB; execute **every** AI prompt builder & MCP tool including dynamic filter/join paths → **0** canary occurrences | Dynamic SQL bypassing static import check |
| `TM-SEC-17` | B0 (`G0` all lanes) | `U` | Secret-scan & synthetic-fixture CI hygiene (`calhacksmarketing` public-repo rule) | Rejects commits containing real key prefixes, `.env`, non-synthetic email domains outside allowlist (`@example.test`, `@example.com`) | Secret/PII leak on public repo |

### 5.10 UI Dark Hairline Grammar, Accessibility (WCAG 2.2 AA) & QR Scan (`TM-UI-*`)

| ID | Lane / Phase | Tier | Scenario & Precondition | Assertion / Invariant | Failure Mode Caught |
|---|---|---|---|---|---|
| `TM-UI-01` | C | `UI` | Locked palette & surface tokens on `Links`, `Overview`, `Learnings`, `Settings`, `/incomplete` | Computed styles match `#0e0e0e` canvas, `#141414` rail/surface, `#1c1c1c` hover/active, `1px` `rgba(255,255,255,0.08)` hairlines; **zero** `box-shadow != none`; **zero** rounded card wrappers around data tables | Visual drift / Meta-Ads clutter |
| `TM-UI-02` | C | `UI` | No pill farms & no color-only meaning | Status labels (`Measured`, `Stale`, `Small sample`, `Estimated`, `Model-sensitive`, `Uncosted`) render plain muted text or single `≤8px` dot — **zero** filled opaque pill badges; every status conveys label via text/`aria-label` | Decorative pill clutter / colorblind failure |
| `TM-UI-03` | C | `UI` | Table discipline & typography | Single-row control bar; `6–8` fixed high-signal columns max at `1440×900`; right-aligned `tabular-nums` on every metric/rate/currency; monospace on slugs, short links, timestamps; click opens flat right inspector drawer | Dense/noisy table or misaligned numbers |
| `TM-UI-04` | C | `UI` | **WCAG 2.2 AA numerical contrast** across all text, muted labels, table headers, dots, inputs, links, and active states against `#0e0e0e`, `#141414`, `#1c1c1c` | Normal text `<18px`: **≥ 4.5:1**; large text & essential UI boundaries/focus indicators: **≥ 3.0:1**; **zero** critical/serious `axe-core` violations | Unreadable dark-on-dark hairline text |
| `TM-UI-05` | C | `UI` | Keyboard & screen-reader drawer navigation | Tab reaches every control with visible focus ring; `Enter`/`Space` opens row inspector; focus traps inside drawer; `Escape` closes and returns focus to trigger row; `—` exposes accessible name `Uncosted` / `Unavailable` | Broken keyboard UX / screen-reader reading "em dash" |
| `TM-UI-06` | C | `UI` | Charts visual hygiene | Full-width flat SVG/Canvas; hairline grid `rgba(255,255,255,0.06)`; line stroke `1.5–2px`; zero area fill gradients; zero decorative animations (and respects `prefers-reduced-motion`) | Slop chart gradients / motion bugs |
| `TM-UI-07` | B, C | `UI` | **QR container contrast & quiet zone inside dark drawer** | QR preview sits on solid `#ffffff` container with dark modules and measured quiet zone **≥ 4 modules** on all 4 sides even while drawer bg is `#141414`/`#1c1c1c` | Unscannable dark-mode QR |
| `TM-UI-08` | B, C | `U+UI` | **SVG + PNG QR decode round-trip** | Render downloadable SVG and PNG (standard print/screen sizes); decode with real QR decoder (`zxing`/`jsqr`) → **exact** byte match to wrapped `go.` URL; verify zero clipping, high contrast, valid ECC level (≥ M) | Broken export / clipped quiet zone |
| `TM-UI-09` | B, C | `UI` | `Unattributed` row rendering (`GF-22`) | Renders residual count/share cleanly with **no** link copy button, **no** QR preview/download, and label `Unattributed` (never `Direct`) | Offering QR for unattributed traffic |
| `TM-UI-10` | C | `UI` | Responsive check (`1440×900`, `1280×720`, `390×844`) | Zero horizontal page overflow; single-row control bar stays usable/collapsible; drawer stacks cleanly on mobile | Clipped mobile/laptop layout |
| `TM-UI-11` | C | `UI` | Exact 5-item navigation assertion | Logged in as `org_hive_demo`: exact nav items `Links`, `Stalled Apps`, `Overview`, `Learnings`, `Settings` (no extra tabs) | Nav drift |
| `TM-UI-12` | Wave 3 | `UI` | `Stalled Apps` (`/incomplete`) progress bar & action controls | Shows `3/5 · Short Essays`, `4/5 · Resume`, `last_active_at`, filter (`Stage`, `Idle > 48h`), `Export Emails (.csv)` and `Send Reminder` gated by outreach role; zero essay/resume preview | Missing operational workflow or excess data |
| `TM-UI-13` | Wave 5 | `UI` | Experiment / forecast views preserve honesty labels & dark hairline tokens | Confidence intervals & `Estimated` labels plain-text; no area gradients or pill farms | Wave 5 visual regression |

### 5.11 Edge Outage Isolation, Queue Bounds, R2 Minute-Sharding, Poison-Pill Replay & Season Flip (`TM-EDG-*`)

| ID | Lane / Phase | Tier | Scenario & Precondition | Assertion / Invariant | Failure Mode Caught |
|---|---|---|---|---|---|
| `TM-EDG-01` | B | `E` | **Full core/PG outage**: ingest endpoint returns `503` / hangs / unreachable while 200 QR/bio/email hits arrive on `go.` | **100%** of redirects return `302` within edge latency budget; zero 5xx to users; clicks enqueue cleanly in CF Queue (zero dropped clicks) | Core deploy/outage killing live QRs |
| `TM-EDG-02` | B | `E` | Queue push consumer bounds verification | Configured `max_batch_size ≤ 100`, `max_batch_timeout = 30s`, `max_concurrency ≤ 2`, jittered backoff; burst of 1,000 queued clicks never spawns >2 concurrent HTTP ingest calls | Thundering herd crushing `B1ms` |
| `TM-EDG-03` | B | `E` | Retry exhaustion → DLQ → **minute-sharded R2 NDJSON** | 500 failed clicks across 2 minutes produce **≤ 2–4 shard objects** (NOT 500 objects!), valid NDJSON lines, zero data loss | Unsharded R2 Class A op storm |
| `TM-EDG-04` | B | `E+I` | **Poison-pill replay** | 1 R2 NDJSON shard contains 10 valid lines + 1 malformed JSON line at index 3 + 1 schema-invalid line at index 7 | Valid 10 lines ingest cleanly; 2 bad lines land under `quarantine/` prefix with reason; replay watermark advances monotonically (never stalls/loops) | Corrupt record freezing recovery |
| `TM-EDG-05` | B | `I` | Full shard replay idempotency | Re-run replay over already-processed R2 prefix 2× | `event_dedupe` suppresses every duplicate; click/touch counts unchanged | Duplicate clicks after outage recovery |
| `TM-EDG-06` | B | `E` | **Atomic season flip** (`program_state:<program_id>`) | Program with 250 links flips `open → closed`: issues **exactly 1 KV write** (never 250!); every link reflects `closed` destination immediately after read | Partial rollout + KV write quota burn |
| `TM-EDG-07` | B | `E` | Free WAF rate-limit / bot flood simulation | Simulated flood from single IP hits rate limit rule (`429`) before waking `web` or consuming queue quota; unrelated legitimate IPs continue `302` normally | Bot flood billing overage |
| `TM-EDG-08` | B | `E` | Unknown short code / wrong host | Returns clean `404` (no open redirect, no stack trace, no cross-host leak); ignores arbitrary `?redirect=` / `?to=` query injection | Open redirect vulnerability |
| `TM-EDG-09` | B | `E` | Queue push idle cost check | With 0 clicks over simulated 1-hour idle window: push consumer executes **0** idle poll ops (if pull alternative ever toggled, assert cadence `≥ 300s` — never 1s!) | Empty-poll op burn |
| `TM-EDG-10` | B | `E` | KV cache miss / transient edge read error | Explicit bounded error/fallback behavior; never silently redirects to another tenant's URL | Fail-open cross-tenant redirect |
| `TM-EDG-11` | Wave 3, `D` | `D` | **Outage-to-recovery drill (`TM-D-02`)** | Stop `web` + `worker`, fire 200 synthetic hits across `go.` + direct `/r/` queue sim, restart, run `worker` `runOnce` drain + R2 replay → assert **200/200** accounted, **0** duplicates, peak PG conn ≤27 | Untested end-to-end recovery |

### 5.12 End-to-End Walking Skeleton (`TM-WS-*` — Mandatory in B0)

| ID | Lane / Phase | Tier | Full Vertical Flow (Local Stack, `$0` Cloud) | Exact Pass Criteria |
|---|---|---|---|---|
| `TM-WS-01` | B0 (Pass 1 — Hive-like) | `W` | (1) Seed `org_hive_demo` / `Cal Hacks 14.0` / `Instagram Bio & Stories` / universal link + `short_binding` in PG via `app_web` `SET LOCAL` tx → (2) Publish `(host, code)` + `program_state=open` to Miniflare KV → (3) Client `GET go.shared.example.test/ig-f14` → (4) Edge mints signed click ref, enqueues click, `302` directly to mock origin landing (NO `/r/`) → (5) Mock origin verifies sig, sets `__Host-` cookie, skips arrival log, binds on login, emits `touch.bound` + `conversion` (`submitted`) → (6) Core ingests, dedupes, runs versioned attribution → (7) UI renders **1** dark-hairline `Links` row with provenance (`edge`, `signed_click`, `verified`, `—` uncosted, `1` submit, `1.000000` First/Last) + inspector QR on `#ffffff` 4-module quiet zone | All 7 hops pass green; `edge_clicks=1`, `origin_arrivals=0`, `hop_count=1`, `credit_sum=1_000_000`, `cost_label="—"`, zero console/server errors, QR decodes back to exact `go.` URL |
| `TM-WS-02` | B0 (Pass 2 — Non-Hive) | `W` | Seed `org_non_hive` (`Summit 2027`, zero `/r/`, zero progress, `allow_repeat=true`) → (2) Import CSV/webhook with 2 repeat `purchased` events (`ord_1`, `ord_2`) + inline `placement_ref` → (3) Core ingests, dedupes, runs versioned attribution → (4) UI renders `Links` + `Overview` logged in as `org_non_hive` | `2` distinct conversions counted (`credit_sum=1_000_000` each), `Stalled Apps` tab **absent**, **0** Hive jargon strings in DOM/API, `org_hive_demo` rows **0%** visible, `origin_arrival=unavailable` shown honestly |

---

## 6. Property-Based Test Specifications (`TM-PROP-*`)

Run ≥200 generated cases per PR, ≥2,000 cases nightly with deterministic seed logging.

| ID | Phase | Target Function / System | Generators (with Edge Cases) | Algebraic Invariant |
|---|---|---|---|---|
| `TM-PROP-01` | B0 | Signed click ref codec | Random valid/invalid `placement_ref` (1–64 chars), `cid`, `key_id`, timestamps around `TTL`, single-bit flips, trailing bytes, non-ASCII | `decode(encode(x)) == x`; **any** 1-bit mutation fails closed (`invalid_sig`); encoded length ≤ URL/QR ceiling |
| `TM-PROP-02` | B0 | `next=` URL encoder/decoder | Arbitrary paths containing `?`, `&`, `=`, `%`, `#`, `+`, spaces, unicode, nested `next=` chains (depth 1–3) | `parse_query(build_login_url(dest)).next == dest` byte-exact with zero parameter smuggling or dropped `ref`/`via` |
| `TM-PROP-03` | B0 | Attribution credit conservation | Random sequences of 0–50 touches (`click`, `shared`, `carry`, `nurture`, `bare`, `signed`, `retired`, `invalid`) + 1–20 conversions (mixed `allow_repeat` T/F, withdrawals, out-of-order timestamps) | For every active eligible conversion and every view (`first`/`last`): `SUM(credit_micros) == 1_000_000` iff ≥1 eligible touch else `0` (and `unattributed_residual == 1`); permutation-invariant over ingest delivery order after rerun |
| `TM-PROP-04` | B0 | Dedupe idempotency | Random batch of valid events shuffled + randomly duplicated (1–5×) | Final `event`, `touch`, `conversion`, and `attribution_credit` sets identical to deduplicated single-pass baseline |
| `TM-PROP-05` | D | Cost supersession & conservation | Random tree of bucket presets, drop actuals, child `additive` / `carve_out` actuals, `uncosted` (`null`), and explicit `$0.00` actuals | `SUM(child_allocated) + unallocated_parent == bucket_total` (when no `uncosted` gap); dropping a duplicate preset never changes total if matching-scope `actual` exists; if any child is `uncosted`, rollup never reports `cost_status=actual` complete |
| `TM-PROP-06` | D | Mixed-origin denominator guard | Random buckets combining ≥0 `edge`, `origin`, and `none` sub-rows | Whenever ≥2 distinct measurable/unmeasurable origins exist in a bucket, aggregate `blended_cpc === null` (never divides total cost by partial click sum) |
| `TM-PROP-07` | D | Stage reversal state machine | Random sequences of `started`, `section_completed(1..N)`, `submitted`, `withdrawn`, `checked_in` for `allow_repeat=false` and `true` | `furthest_section` is monotonically non-decreasing; for `allow_repeat=false`, active submitted count ∈ `{0, 1}` regardless of withdraw/resubmit cycles |
| `TM-PROP-08` | D | RLS & tenant non-interference | Random interleaved ops across 3 orgs on pooled connections (`max=1`) including thrown/aborted transactions | Org A observable state is bit-identical with or without Org B/C traffic present; unset context always returns 0 rows / fails closed |
| `TM-PROP-09` | B | R2 NDJSON replay watermark | Random chunks of valid/corrupt/duplicate lines split across arbitrary minute shards with crash-resume at random line offsets | Valid lines eventually ingested **exactly once**; corrupt lines quarantined **exactly once**; watermark monotonically reaches end |

---

## 7. CI Gate Ordering & Promotion DAG

```mermaid
flowchart LR
  G0["G0: Secret/PII Scan + Lint\n+ Core Hive-Leak Check\n(<20s, $0)"] --> G1["G1: Unit + Property (200x)\n+ Golden Schema Check\n(<45s, $0)"]
  G1 --> G2["G2: PG Integration (RLS, Pool,\nPartitions, Cost, Attribution)\n+ Connector Conformance\n(<90s, $0)"]
  G1 --> G3["G3: Edge Miniflare Suite\n(No-Hop, Queue, R2, WAF, Flip)\n(<45s, $0)"]
  G2 --> G4["G4: UI Dark Hairline, WCAG AA\n& QR Decode Round-Trip\n(<90s, $0)"]
  G3 --> G4
  G2 --> G5["G5: Walking Skeleton\nPass 1 (Hive) + Pass 2 (Non-Hive)\n(<2m, $0)"]
  G3 --> G5
  G4 --> GATE_B0{"B0 Merge Gate\n(+ Helium XHigh Red Team\nfor B0 / Auth / Crypto)"}
  G5 --> GATE_B0
  GATE_B0 -->|"Green -> Fan Out"| PAR["Post-B0 Lanes A–E\n(Opus 5.6 ultracode)"]
  PAR --> N["Nightly Drills ($0–$0.05):\n2000x Property Fuzz + Restore/Ledger\nReplay + Outage Replay + Canary Leak"]
  N --> P0["Phase 0 External Gates\n(Device Matrix, Hive Read,\nCF KV/Queue/DNS, Policy)"]
  P0 --> M2["M2 Production Canary\n& Rollback Rehearsal"]
```

| Stage | Trigger | Required Tests | Failure Mode | Target Time | Cloud Cost |
|---|---|---|---|---|---|
| `G0` Hygiene | Every push / PR | `TM-SEC-17` (secret scan + synthetic-only email domain check), `TM-GEN-02` (no Hive imports/literals in core), `TM-REF-12` (no `atk`/`M1 switch` residue), typecheck | **Hard fail** | `<20s` | `$0` |
| `G1` Pure Logic | Every push / PR | All `U` tests + `TM-PROP-01..07` (200 cases, added as lanes land) + golden JSON schema validation (`GF-01..22`) | **Hard fail** | `<45s` | `$0` |
| `G2` DB & Contracts | Every PR touching core/DB/connectors | `TM-MT-01..07`, `TM-GEN-01, 03..05`, `TM-ATT-02, 09..10`, `TM-STG-01..02`, `TM-RET-01..04, 06..09`, `TM-SEC-01..16`, `TM-PROP-08` (each enforced once its owning lane/wave lands; B0 runs §3 B0 subset) | **Hard fail** | `<90s` | `$0` (Docker PG) |
| `G3` Edge | Every PR touching edge/redirect/QR | `TM-REF-01..11`, `TM-HOP-01..09`, `TM-EDG-01..10`, `TM-PROP-09` | **Hard fail** | `<45s` | `$0` (Miniflare) |
| `G4` UI / A11y / QR | Every PR touching UI/QR/exports | `TM-UI-01..13` (route-scoped in PR, full on merge), axe-core, WCAG luminance, SVG/PNG QR decode | **Hard fail** | `<90s` | `$0` (Playwright) |
| `G5` Walking Skeleton | B0 PR, every merge to `main`, release tags | `TM-WS-01` (Hive-like) + `TM-WS-02` (Non-Hive) | **Hard fail** | `<2m` | `$0` |
| `B0 Gate` | Once, before spawning parallel Lanes A–E | `G0–G5` green + Antigravity Helium XHigh red-team P0/P1 clearance | **Hard block on fan-out** | — | `$0` |
| `N` Nightly | Cron 1×/day (local/CI) | `TM-PROP-01..09` (2,000 cases), `TM-D-01` (`TM-RET-05` backup restore + external ledger replay), `TM-D-02` (`TM-EDG-11` outage/replay drill), `TM-SEC-16` canary AI/MCP sweep | Pages owner; blocks release | `<10m` | `$0` |
| `M2 Gate` | Pre-live production switch (`S29`) | All Phase 0 checks (Section 8) + `TM-SEC-14` privacy policy flag + `TM-D-03` live synthetic canary click→bind→rollback rehearsal | **Hard block on M2** | Manual + `<15m` | CF `$5/mo` + minimal Azure |

**Lane Backpressure Rule (not CI code, enforced by hourly checkpoint):** Pause new lane fan-out whenever unreviewed human gates queue `> 24h`. Evaluate lanes on merged green `TM-*` evidence, never raw token burn. Do **not** point CI schedules or polling workers at Neon Free (100 CU-hr/mo exhausts in ~16.7 days with continuous polling).

---

## 8. Phase 0 External / Device / Infra Gates (Cannot Be Proven by Mocks)

| Gate ID | Verification | Owner / Dependency | Pass Criteria |
|---|---|---|---|
| `P0-01` | **IG / LinkedIn 90-day expiring data exports** | Immediate (clock ticking daily) | Raw historical exports archived safely outside volatile windows |
| `P0-02` | **Hive repo read** | Gates `connectors/hive` **only** (does **not** block B0 core or generic `conversion-sdk`) | Confirm auth stack, middleware `Set-Cookie` capability (200 vs 302), hosting/CDN headers, draft autosave events, existing DB layout |
| `P0-03` | **Real-device login/cookie matrix** | iOS Safari, Android Chrome, IG/Discord/Slack in-app webviews, desktop Chrome/Firefox | Confirm `__Host-` `SameSite=Lax` survival across email magic link, Google OAuth, `Open in browser`, and `form_post` OAuth (e.g., Apple Sign-In) |
| `P0-04` | **Cloudflare DNS, KV kill-switch & SaaS hostnames** | Infra owner | Measure real `retired` KV propagation ≤ `60s`; verify `go.hackberkeley.org` delegation; verify stale `pending` custom-hostname reaper protects 100-free cap |
| `P0-05` | **CF Queues push vs pull billing check** | Infra owner (CF Workers Paid $5/mo) | Confirm push consumer emits 0 idle ops (and confirm empty-pull metering if pull alternative ever evaluated) |
| `P0-06` | **Account / credit custody & hard caps** | Infra/org owner | Prefer org-owned Azure acct; if friend's Founders Hub sponsorship is considered, restrict to synthetic data unless signed data-controller/ToS agreement + expiry date + exit runbook exist. Set Azure budget alerts (50/80/100% of ~$30/mo), Log Analytics **100 MB/day** cap, CF usage alerts, free WAF rate-limits |
| `P0-07` | **Live `B1ms` pool & restore rehearsal (`TM-D-03`)** | Pre-M2 | Peak `pg_stat_activity` ≤ 27 of 35 user conns under ACA Job 5-min `runOnce` load; 1 real PG backup restore + external Blob/R2 `erasure_ledger` replay green |
| `P0-08` | **Privacy policy & X API pricing** | Pre-M2 / optional connector | Updated privacy policy covers first-party cookie + Waggle transient PII processing (`Stalled Apps`); X owned-read private-metric pricing confirmed before enabling X connector |
| `P0-09` | **`ghcr.io` PAT rotation calendar** | Pre-deploy | Private package pull token expiry (≤1 yr) tracked in org runbook/calendar to avoid silent `ImagePullFailure` |

---

## 9. Explicit Non-Claims & Test Anti-Patterns (Do Not Fake)

1. **Do not claim symmetric HMAC signing defeats untrusted origin operators.** Only test and assert what the configured key-custody model actually guarantees (`TM-REF-05`).
2. **Do not claim review-window role mutex makes leaks cryptographically impossible.** It prevents dual active roles and enforces audit/watermark/pre-review cutoff; it cannot stop a second personal account or an already-downloaded CSV on a laptop (`TM-SEC-05`, `TM-SEC-06`).
3. **Do not replace `TM-SEC-16` (runtime canary) with a static import lint.** Dynamic SQL joins can leak `linkedin_api` rows into AI/MCP without importing a forbidden module.
4. **Do not test RLS as a Postgres superuser or `BYPASSRLS` role.** Tests run strictly as `app_web` / `app_worker` (`NOBYPASSRLS`) with `max=1` connection-reuse cases (`TM-MT-03`).
5. **Do not swallow `null` costs as `$0.00` or blend `edge` + `origin` clicks into one CPC.** Every helper and UI fixture distinguishes `uncosted` (`—`), explicit `$0.00` (`actual`), and `mixed` origins (`TM-CST-01`, `TM-CST-04`).
6. **Do not test `Unattributed` as a linkable bucket or label it `Direct`.** (`GF-22`, `TM-UI-09`.)
7. **Do not test `erasure_ledger` inside the same Postgres DB being restored.** That test passes falsely if the ledger lives inside the snapshot (`TM-RET-05`, `TM-RET-06`).
8. **Do not gate B0 or parallel core lanes on Hive repo access or repo privatization.** Only `connectors/hive` waits on `P0-02`; public pushes are allowed under `G0` secret/synthetic-fixture hygiene.
9. **Do not use real applicant emails, tokens, or `M1 switch`/`via=<atk>` residue in any fixture.**
