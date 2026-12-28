# Waggle Canonical Implementation Specification

**Status:** Authoritative, contradiction-free implementation spec (no application code).
**Working name:** Waggle (placeholder; trademark check pending).
**Audience:** Claude coding lanes, orchestrator, and red team. **Read this file instead of `working_merge.md`.**
**Authority order:** `antigravity_generalizability_audit.md` + `antigravity_infrastructure_audit.md` + latest `user_feedback.md` + `CLAUDE_CAPABILITIES.md` + `DEPLOYMENT_MODEL.md` + `final_requirements_checklist.md` + `product_updates.md` (where not refined by audits). `working_merge.md` is retired except for verified provider/domain details already folded in here.

### Supersession Changelog (vs. `working_merge.md`)

| Area | Retired (`working_merge.md`) | Canonical ruling |
|---|---|---|
| Core & SDK | Hive-centric `packages/hive-sdk/`, split ingest contracts | Tenant-agnostic core, `packages/conversion-sdk/`, unified `stage.entered` contract, thin `packages/connectors/hive/`, non-Hive CI fixture from `B0` |
| Wire refs & hop | Plain refs only; `go.` → `/r/<ref>?w=1` double hop | Bare 7-char external placement ref; **44-char compact signed click ref** internally by default; bare ref is degraded fallback. **No `go.` → `/r/` double-hop**; email/QR/bio/evergreen stay on `go.` |
| Entity & nav | 6 tabs (`Links`, `Campaigns`, `Journeys`, `Now`, `People`, `Learnings`); mandatory 40-flyer bulk/volunteer ops | 5 tabs: `Links`, capability-gated `Incomplete` (Cal Hacks label: `Stalled Apps`), `Overview`, `Learnings`, `Settings`. Big source buckets + optional sub-links; bulk PDF/field ops deferred |
| PII recovery | "Never hold applicant emails" | On-demand, `no-store`, role-gated origin `/incomplete` endpoint; zero DB email persistence; review-window mutual exclusion; zero per-person open tracking |
| Visuals | Two competing visual themes; flyer-photo identity | Locked dark hairline grammar (`#0e0e0e`/`#141414`/`#1c1c1c`, WCAG 2.2 AA checked, `#ffffff` QR quiet zone); two density/layout refinements only |
| Privacy mode | `M1 switch`, `via=<atk>` residue | Full affiliate/cookie **`M2` is target**; policy amendment is a pre-launch prod gate only; `via=<parent_ref_or_signed_click>` |
| Hosting | Render ($45–100/mo), in-DB `erasure_ledger` | Local Docker Compose (`$0`) → Cloudflare Workers Paid (`$5/mo` cash) + Azure ACA `web` + ACA Job `worker` + PG `B1ms` + **external** `erasure_ledger` |
| Repo & orchestration | Privatize repo first; 50% cap; `ultracode+fast` on Opus 5.6 | Public pushes to `calhacksmarketing` OK (zero secrets/PII); **95%** window cap; **Opus 5.6 + `ultracode`** parallel lanes (no Opus 5.6 fast mode); **Fable 5.2 + `ultracode`** non-fast review/synthesis; hourly checkpoint; autonomous core build approved |

---

## 1. Product Invariant and Non-Goals

**Product invariant.** Waggle is a **tenant-agnostic marketing-to-outcome attribution platform**. It joins a tracked placement (link, QR, post, email, partner) → click or origin arrival → pseudonymous subject or opted-in contact → ordered, reversible conversion stages → loaded cost → honest cohort and attribution reports, while always surfacing the `Unattributed` residual and enforcing tenant isolation plus decision-blindness isolation.

**Foundational rules.**
1. **Tenant-agnostic core first.** Cal Hacks is Seed Tenant 1 (preset/config); Hive is one adapter behind the generic `conversion-sdk` contract. Core schemas, routes, nav, attribution, and metrics contain zero Cal Hacks/Hive identifiers.
2. **Prove generalizability on day 1.** CI runs both a Hive-like hackathon fixture tenant and a non-Hive fixture tenant starting in `B0` (§6, §10).
3. **Capture before dashboards.** Missed clicks and expired platform metrics cannot be recovered.
4. **Honesty over false precision.** Every metric carries provenance and measurement basis; uncosted renders `—` (never `$0.00`); missing renders `Not available` (never `0`); click counts state origin; two attribution views sit side by side with neither canonical.
5. **Privacy policy is a production compliance gate, not an architectural limit.** Build and test the full M2 affiliate/cookie system; policy updates and notices gate only the M2 production flip (§8).

**Non-goals (permanently out of scope).**
- Inbox, replies, or helpdesk; email composer or social scheduler (reminders execute in origin).
- Fingerprinting, probabilistic cross-device matching, bought identity data, ad pixels, or ad-audience uploads.
- Applicant scoring or exposing marketing source/referral data to admission/selection reviewers.
- Sponsor, mentor, or judge CRM; custom dashboard builder.
- Per-post application attribution for Instagram feed posts or reels sharing one bio link (`Estimated` or `Not measurable` only).
- Per-person email open tracking (aggregate batch delivery status only).
- Metricool as a LinkedIn fallback (redisplay restrictions; still bound by LinkedIn API rules).
- AGPL or Elastic-licensed dependencies without explicit approval (MIT, BSD, Apache OK).

**Adopted libraries / third-party tools.** `qrcode` (MIT), `gbstats` (MIT, CI cross-check for two-group tests), PostHog on tenant marketing sites only (`cookieless_mode: "always"`, `person_profiles: "never"`, never on conversion origins). Rejected: Bitly, Dub (self-host AGPL / paid vendor), Segment/RudderStack, HubSpot/Salesforce/Mautic for subjects, GA4, GrowthBook server, Nango (revisit at ~8 OAuth providers).

---

## 2. Tenant-Agnostic Entity Model

### 2.1 Canonical Hierarchy

```text
organization
  └─ program                      (timezone, currency, labor_rate, goals, series_key, privacy_mode, decision_blindness)
       └─ optional campaign       (cross-bucket push/wave, e.g., deadline_week)
            └─ source_bucket      (rollup parent, e.g., Campus Flyers, IG Bio & Stories, Email Blasts)
                 └─ placement_ref (logical placement: universal bucket default OR typed child sub-link)
                      └─ optional short_binding (host_id + canonical code or alias on edge short host)
```

**Foreign-key resolution without bucket duplication.** `program` owns both optional `campaign` records and `source_bucket` records. Every `placement_ref` requires `source_bucket_id` and accepts an optional `campaign_id` (and `source_bucket` may declare an optional `default_campaign_id` only when the entire bucket exists for one push). Cross-bucket campaign rollups group by `campaign_id`; channel rollups group by `source_bucket_id`. One bucket can therefore keep a program-wide universal link (`campaign_id = NULL`) alongside push-specific child sub-links (`campaign_id = deadline_week`).

- **Logical `placement_ref` vs. `short_binding`:** One `placement_ref` may expose an optional direct origin URL (`destination.arrival_url_pattern`, e.g., `https://origin.example/r/{ref}`), an optional wrapped short URL (`short_binding` on a `host_id`), or both.
- **Shared-host uniqueness:** `short_binding.code` is **globally unique per `host_id`** (never `(org_id, host_id)`). Unauthenticated redirects resolve `(host_id, code)` first and read `org_id` from the matched row. Shared default short domains require tenant-prefixed aliases (`/<org_slug>/<alias>`); dedicated org hosts permit unprefixed aliases. Aliases are **never** encoded in QR codes. Reserved names on every short host: `admin`, `api`, `health`, `privacy`, `terms`, `.well-known`, `robots.txt`, `favicon.ico`, `bio`.
- **Creative tag constraint:** `angle` and `format` tags live on `placement_ref` and are **prohibited** on universal bucket defaults (`is_universal_default = true`), because reusing one link across multiple creatives fabricates creative attribution. Creative tests require typed child sub-links (`is_universal_default = false`).

### 2.2 `Unattributed` Residual vs. `Unregistered link`

- **`Unattributed` is NEVER a `source_bucket`, `placement_ref`, `short_binding`, or QR code.** It is strictly a computed attribution residual row (`credit_kind = 'unattributed'`, `touch_id = NULL`) for conversions with zero eligible bound touches.
- **Never label `Unattributed` as `"Direct"`.** In this platform, a *direct link* is a tracked origin-endpoint URL (`/r/<ref>`).
- **`Unregistered link` (`utm_only`)** is a separate computed row for hand-built URLs carrying UTMs without a `ref`, grouped by `(utm_source, utm_medium)`, with a UI action to promote it into a `placement_ref`.

### 2.3 Unified `program_stage` Contract

One tenant-configurable stage model replaces all separate stage/pipeline/event enums. Every conversion stage for a program is a row in `program_stage` with:
- `key`, `label`, `position`, `stage_kind` (`subject_conversion` | `attendance` | `custom`)
- `is_terminal`, `is_reversible`, `is_funnel_eligible`, `is_repeatable` (true enables repeat purchases, recurring RSVPs, multi-session attendance), `is_decision_blind`, `supports_section_progress`
- `entry_semantics` (`first_entry_only` | `repeatable`)

Optional ordered draft sections live in `program_stage_section` (`stage_id`, `section_key`, `label`, `position`) — progress labels only, never answers or files.

**Separate non-subject populations:** Opted-in `contact_lead` (name, email, consent) and `partner` (org, business contact) are **never** merged per-person with pseudonymous conversion `subject`s and never share `program_stage` funnels. Joins between contact lists and subjects are aggregate-only via tracked campaign links.

**Deterministic warmth ladders (split, zero 0–100 scores):**
- *Subject/Applicant ladder:* Configured from `stage_key`, `furthest_section_position`, and `last_active_at` (Cal Hacks preset: `Hot` = started + ≥2 sections complete; `Warm` = account created or started <2 sections; `Cold` = bound touch/inactive). Single-step connectors without `supports_stage_progress` use stage-based tiers only.
- *Contact-lead ladder:* `Hot` = explicit RSVP/high-intent form action or ≥2 tracked clicks; `Warm` = opted in + ≥1 tracked click or repeat visit; `Cold` = opted in, 0 clicks. (Never uses email opens.)

### 2.4 Connector Capability Manifest

Core code **never** branches on connector name (e.g., `== 'hive'`). Every conversion connector declares a manifest bound to its `program`:

| Flag / Field | Meaning |
|---|---|
| `supports_arrival_logging` | Origin serves `/r/<ref>` and logs direct arrivals |
| `supports_edge_wrap` | Edge `go.` wrapper enabled for this program |
| `supports_first_party_cookie` | Origin sets server-side `__Host-` cookie |
| `supports_login_state_carry` | Origin copies pending refs into auth/OAuth attempt state |
| `supports_multi_touch` | Emits decoupled `touch.bound` + `stage.entered` (else inline `inline_ref` normalization) |
| `supports_stage_progress` | Emits lightweight `stage.progress` section updates |
| `supports_incomplete_pii_lookup` | Exposes on-demand authenticated `/incomplete` email endpoint |
| `supports_origin_reminders` | Executes reminder sends + random holdout assignments |
| `supports_self_report` | Captures optional self-reported source lens |
| `supports_decision_blindness` | Enforces reviewer/marketing firewall |
| `supports_opt_out` | Supports per-subject source-linking opt-out |
| `supports_erasure_webhook` | Emits `subject.deleted` |
| `supports_repeat_conversions` | Allows multiple conversions per `(subject, program, stage)` |
| `audience_age_policy` | `adult_18_plus` \| `mixed_or_unknown` \| `under_18_forced_m0` |
| `data_provenance_class` | `first_party` \| `client_supplied` \| `linkedin_api` \| `platform_reported` |
| `required_retention_rules` | Delete-by rules per object class |

---

## 3. Attribution and Link Wire Protocol

### 3.1 External Placement Ref vs. Compact Signed Click Ref

- **External placement ref (`ref7`):** **7 uppercase Crockford Base32 characters** = 6 CSPRNG chars + 1 Luhn-mod-32 check char using strictly the QR-alphanumeric 32-char subset `0123456789ABCDEFGHJKMNPQRSTVWXYZ` (excludes `I`, `L`, `O`, `U`, `~`, `=`). Case-insensitive on input; normalized uppercase. Used bare on all printed QRs, bios, emails, and links — **never** embed click suffixes in static/printed links.
- **Internal signed click ref (default wire format on redirect/arrival):** `<ref7>.<sig36>` (**44 chars total**, dot separator, zero padding, alphanumeric + `.`).
  Binary payload (22 bytes, big-endian, encoded to 36 Crockford Base32 chars with the 4 trailing pad bits verified as `0`):
  - `ver_src` (1 byte): high nibble = version (`0x1` = HMAC-SHA256-trunc80; `0x2` reserved for asymmetric Ed25519 in Phase 5 / untrusted reward-bearing tenants); low nibble = mint source (`0x1` = `edge`, `0x2` = `origin`).
  - `kid` (1 byte): key ring ID `0–255` (≥2 active verification keys accepted during rotation).
  - `ts` (4 bytes, uint32): seconds since `2026-01-01T00:00:00Z`.
  - `cid` (6 bytes, 48 bits): CSPRNG click nonce (`2.8×10¹⁴` values).
  - `mac` (10 bytes, 80 bits): `HMAC-SHA256(key[kid], "waggle.click.v1\0" || host_scope || "\0" || ref7 || "\0" || ver_src || kid || ts || cid)[0..9]`, where `host_scope` is the lowercased punycode hostname that minted the click (`go.host` for `0x11`, origin host for `0x12`).
- **Trust boundary honesty:** `0x1` symmetric HMAC blocks **end-user/browser tampering, backdating, and `edge`/`origin` flag spoofing** across redirects and cookies. It does **not** defend against a malicious tenant operator who holds the origin verification key. Reward-bearing or untrusted-operator deployments use `0x2` (asymmetric edge-private/origin-public verification) or online server verification.
- **Verification TTL:** **60 days** (`5,184,000 s`), matching max cookie life and longest attribution window. Short hour-scale TTLs are banned because they break next-morning "Open in browser" and delayed email opens. Signatures >60d old are not bound and increment `expired_click_ref` in data health.
- **Shared vectors:** `packages/contracts` freezes exact Luhn-mod-32 and `<ref7>.<sig36>` vectors tested identically in `edge`, `conversion-sdk`, and `core`.
- **Degraded bare fallback (`registry_bare`):** Used only for static tenant snippets, manual links, CSV uploads, or outage fallback. Always tagged lower integrity than signed clicks.

### 3.2 Direct vs. Wrapped Routing (No Double-Hop, No Double-Logging)

- **Default to wrapped (`go.`)** for: QR codes, flyers/print, Instagram/X bios, link-in-bio, **high-stakes email blasts**, evergreen seasonal links, spoken/typed aliases, non-origin destinations, and tenants lacking `supports_arrival_logging`. Reason: outage isolation, re-pointing, sparse QRs, and independent edge measurement.
- **Direct (`origin/r/<ref>`)** is first-class for ordinary digital placements (social posts, community messages, site buttons) only when the origin declares `supports_arrival_logging` and origin-downtime risk is acceptable.

**Wrapped flow (`go.` → origin landing directly — NEVER via `/r/`):**
1. Browser hits `https://go.host/<ref7>` (or alias).
2. Edge validates check char → reads KV `(host_id, code)` + separate `program_state:<program_id>` key → resolves scheduled destination URL → checks strict allowlist (§8) → classifies traffic (`@waggle/traffic`, IP in-memory only) → mints edge click ref (`ver_src = 0x11`, `ref_integrity = 'signed_click'`) → **async enqueue** click (`cid`, `click_origin = 'edge_redirect'`) to Cloudflare Queues (on queue error: minute-sharded NDJSON to R2 + alert).
3. Edge returns `302` (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`, zero cookies) **directly to the origin landing URL**, e.g., `https://origin.example/apply?ref=<ref7>.<sig36>[&via=<parent>]`.
4. Origin **global landing middleware** (not `/r/`) intercepts `?ref=`: verifies signature (`src == edge`), checks snapshot (`retired` vs `unknown_new`), skips arrival logging (already counted at edge), sets `__Host-` cookie (M2), preserves `?ref=`/`?via=` through `/login?next=<strictly URL-encoded>`, and ignores Next.js/router prefetches without dropping mobile webviews lacking `Sec-Fetch-*`.
*Known trade-off:* bypassing `/r/` puts `ref` in `?ref=` on the first landing hop; Phase 0 tests parameter stripping across target browsers/mail apps.

**Direct flow (`origin/r/<ref>` — zero edge):**
1. Browser hits `https://origin.example/r/<ref7>` (or alias).
2. Origin `/r/` validates check char → checks local registry snapshot → classifies traffic (`@waggle/traffic`, IP in-memory only) → mints origin click ref (`ver_src = 0x12`, `ref_integrity = 'origin_signed'`) → writes one `arrival` event (`cid`, `click_origin = 'origin_arrival'`) to local outbox → sets `__Host-` cookie (M2) → `302` (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`, `frame-ancestors 'none'`) to allowlisted **same-origin** path with `?ref=<ref7>.<sig36>[&via=<parent>]`.
3. `/r/` performs **zero outbound network calls**, budgets ≤50 ms p95, **never redirects off-origin**, and falls through to plain landing destination on any handler error.

**Nested `next` encoding:** Auth redirects (`/login?next=...`) MUST wrap the entire `next` target with `encodeURIComponent()` so nested `?ref=` and `&via=` survive intact. Round-trip tests and OAuth callback tests are mandatory.

### 3.3 Cookie, Login State, and Binding Semantics

- **Cookie (M2):** `__Host-<org>_ref; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=5184000` (60 days). Set **only** by server responses (Middleware or Route Handler with `Cache-Control: no-store`; never Server Component render, never JS on first-party origins). Scoped per `program_key`. Holds at most three stateless slots signed with the origin's cookie secret (no user ID, no PII): `first` (write-once), `last_acquisition` (updated on non-nurture arrivals only), and `nurture_last` (separate slot so reminder emails never overwrite `last_acquisition`).
- **Bot safety:** Never allocate anonymous server-side session rows for unauthenticated clicks or bots.
- **Mode flag per program:** `M0` (aggregate only, cookie `off`, no bind) → `M1` (URL + login state bind, cookie `off`) → `M2` (full affiliate, cookie `on` or `consent_gated` honoring GPC/non-US policy).
- **Login state (M1/M2):** When login starts (OAuth `state`, magic link, emailed code), copy pending refs from URL, `next`, and cookie into the server-side login-attempt record. Survives cross-browser magic links and cross-site **`form_post` OAuth/SAML callbacks** (e.g., Apple Sign-In) where `SameSite=Lax` cookies are dropped.
- **Binding:** Runs on first authenticated request (new **and** returning users) and any authenticated visit carrying `?ref=` or hitting `/r/`. Writes `marketing_touch` + `touch.bound` atomically in one transaction (idempotent), then redirects to clean URL stripping `ref`/`via` and clearing the cookie. Cookie also clears on logout, opt-out, or account deletion. Opted-out users receive no cookie while signed in and never bind.
- **Carry hits:** Subsequent landing hits carrying `?ref=` (e.g., "Open in browser" from an in-app webview into Safari/Chrome) update the cookie/bind and log `carry = true` (**excluded** from headline click/arrival counts; deduped on `cid` against refreshes/prefetches).

### 3.4 Precedence, `ref_integrity`, and Blending

`ref_integrity ∈ {'signed_click', 'origin_signed', 'registry_bare', 'utm_only'}`:
- **`first_touch`:** Earliest eligible touch within the attribution window wins regardless of `ref_integrity`; its `ref_integrity` is preserved (a later signed click never displaces an earlier bare first touch).
- **`last_touch`:** Latest eligible non-nurture touch wins. Within a 5-second same-`placement_ref` duplicate-hop window, `signed_click` / `origin_signed` overrides `registry_bare`. A distinct later `registry_bare` arrival may become `last_touch`. `mixed_integrity = true` is set whenever a conversion's `first_touch` and `last_touch` differ across signed (`signed_click`/`origin_signed`) vs. degraded (`registry_bare`/`utm_only`) integrity.
- **Headline totals:** Include `signed_click`, `origin_signed`, and `registry_bare`, **plus** an explicit integrity breakdown in Inspector and Data Health (API supports `integrity_filter = 'signed_only'`). `utm_only` routes to the separate `Unregistered link` row.
- **Nurture touches** (`is_nurture = true`, e.g., reminder emails) never overwrite `last_acquisition` and are evaluated primarily via holdout lift.

### 3.5 Revocation (`retired`) vs. Stale Snapshot (`unknown_new`)

Every signed registry snapshot carries `active[]`, `retired[]` (kept ≥60 days post-revocation), `snapshot_version`, `issued_at`, `ETag`, and `signature`. Resolution order:
1. **`retired` first:** Reject credit/binding **even if the signed click signature is valid**. Origin still serves destination cleanly; edge serves branded fallback page (never 404). Increment `retired_ref_hit`.
2. **`active`:** Accept (`registry_status = 'known'`).
3. **Absent (`unknown_new`):** If valid `signed_click` or `origin_signed` within 60-day TTL, accept as `unverified` (allows newly minted links to work immediately before the ~60s snapshot refresh; platform settles authoritatively at ingest). Bare refs accept as `unverified` arrival only (rate-limited).

**60-second kill switch & atomic season flip:** Revocation writes `retired` + updates snapshot (~60s propagation). Season flips (`pre_open → open → closed → event_live → post_event`) update **one** `program_state:<program_id>` KV key rather than rewriting hundreds of link keys.

### 3.6 Copied/Forwarded Links, `via` Relay, and Click Origin Separation

- **Copied links (`click` vs. `shared`):** On signed click refs (`click_id` present), keyed by `(org_id, program_id, placement_ref_id, click_id)`: the **first distinct `subject_id`** binds as `touch_class = 'click'`; every subsequent distinct `subject_id` binds as `touch_class = 'shared'` (first binding never rewritten); same `subject_id` is idempotent. Both earn placement credit; `shared` is counted separately for forward visibility and contest/reward exclusion. Bare refs lack `click_id` (`touch_class = 'click'`, forward detection unavailable).
- **`via` relay (cross-domain marketing site → origin):** Marketing site stores the **earliest** valid upstream ref in a first-party cookie (server/edge `Set-Cookie` preferred over JS to avoid Safari 7-day script caps) and keeps `?ref=` on the landing URL. Outbound buttons link to `origin/r/<button_ref>?via=<parent>` (or `go.host/<button_ref>?via=<parent>`). One parent only, no chains. Touch stores `touch_type = 'relay'`, `parent_placement_ref_id`. Credit goes to the parent; button-only visits without `via` credit `"site_origin_unknown"` (never `"direct"`).
- **Click origin separation:** Every click/arrival records `click_origin ∈ {'edge_redirect', 'origin_arrival', 'none'}`. Rollups store `edge_clicks` and `origin_arrivals` in separate columns and expose `click_origin_mode ∈ {'edge', 'origin', 'none', 'mixed'}`. Mixed buckets split into labeled sub-rows; never silently sum incompatible click origins into one unmarked CPC/CTR.

---

## 4. Data Model Invariants and Core Tables

**Conventions:** UUIDv7 PKs. Every tenant table has `org_id uuid not null` + **composite FKs `(org_id, <fk>)`**. Provider-derived rows carry `provenance text not null` (`first_party` | `edge_measured` | `origin_measured` | `platform_reported` | `client_supplied` | `linkedin_api` | `estimated`) and `delete_by timestamptz null` (propagated to every derived copy).

### 4.1 Tenancy, Roles, and Pooling Rules

- **DB roles:** `migrator` (DDL owner), `app_web` (`NOSUPERUSER NOBYPASSRLS`, no worker-decrypt secret access), `app_worker` (`NOSUPERUSER NOBYPASSRLS`, loops one `org_id` at a time).
- **Forced RLS + `SET LOCAL`:** Every tenant table enables `FORCE ROW LEVEL SECURITY` using `current_setting('app.org_id', true)::uuid`. A mandatory transaction wrapper runs `SELECT set_config('app.org_id', $1, true)` on **every** `app_web`/`app_worker` query (zero raw queries outside a transaction).
- **Isolated `graphile_worker`:** Lives in schema `graphile_worker` **outside** tenant RLS to prevent deadlocks.
- **Auth tables:** `auth.{user, session, account, verification}` have no `org_id`; reachable only via auth module.
- **Monthly partitions:** Automated test proves each newly attached `event` and `event_dedupe` partition enforces forced RLS before receiving writes.

### 4.2 Core Tables (Field-Level)

| Table | Key Fields & Constraints |
|---|---|
| `organization` | `id`, `slug UNIQUE`, `name`, `default_host_id`, `status`, `created_at` |
| `membership` | `(org_id, user_id) PK`, `role` (`owner`\|`admin`\|`marketer`\|`outreach`\|`reviewer`\|`analyst`\|`volunteer`\|`partner`), `can_export_contacts bool`, `created_at` — enforce mutual exclusion of `outreach` and `reviewer` when `program.review_window_active` |
| `host` | `id`, `org_id null` (`null` = shared platform host), `hostname UNIQUE`, `is_shared bool`, `cf_hostname_id null`, `status` (`pending`\|`active`\|`retired`), `pending_expires_at` (auto-reap unused SaaS hostnames) |
| `destination` | `(org_id, id) PK`, `name`, `base_url` (normalized `https`, exact host), `is_conversion_endpoint bool`, `arrival_url_pattern text null`, `landing_url_pattern text null`, `approved_by`, `status` |
| `api_key` | `(org_id, id) PK`, `key_prefix`, `key_hash`, `scope` (`ingest`\|`query`\|`mcp`\|`registry`), `connector_id null`, `last_four`, `expires_at`, `revoked_at` |
| `audit_log` | `(org_id, id) PK`, `actor_user_id`, `action` (`incomplete.export`\|`incomplete.reminder`\|`secret.rotated`\|`privacy_mode.changed`\|`role.changed`\|`erasure.requested`), `target_type`, `target_id`, `row_count int null`, `metadata_json` (no PII), `created_at` |
| `program` | `(org_id, id) PK`, `slug`, `name`, `series_key`, `timezone` (IANA), `currency`, `default_labor_rate_cents int`, `goals_json`, `privacy_mode` (`M0`\|`M1`\|`M2`), `cookie_mode` (`off`\|`consent_gated`\|`on`), `current_state` (`pre_open`\|`open`\|`closed`\|`event_live`\|`post_event`), `review_window_active bool`, `decision_blindness_enabled bool`, `audience_age_policy`, `active_attribution_run_id uuid null`, `sealed_at null` |
| `program_stage` | `(org_id, id) PK`, `program_id`, `key`, `label`, `position int`, `stage_kind`, `is_terminal`, `is_reversible`, `is_funnel_eligible`, `is_repeatable`, `is_decision_blind`, `supports_section_progress`, `entry_semantics` — `UNIQUE (org_id, program_id, key)` |
| `program_stage_section` | `(org_id, id) PK`, `program_id`, `stage_id`, `section_key`, `label`, `position int` — `UNIQUE (org_id, stage_id, section_key)` |
| `campaign` | `(org_id, id) PK`, `program_id`, `key`, `name`, `starts_at`, `ends_at`, `status` (`UNIQUE (org_id, program_id, key)`) |
| `source_bucket` | `(org_id, id) PK`, `program_id`, `default_campaign_id null`, `key`, `name`, `channel_group`, `sort_order`, `is_nurture_default bool` — `UNIQUE (org_id, program_id, key)`; excludes `unattributed` |
| `placement_ref` | `(org_id, id) PK`, `program_id`, `source_bucket_id`, `campaign_id null`, `ref_code` (7-char Crockford), `label`, `is_universal_default bool`, `parent_placement_id null`, `angle text null`, `format text null`, `published_form` (`wrapped`\|`direct`), `is_nurture bool`, `destination_id`, `status` (`active`\|`retired`), `retired_at null`, `version int` — partial `UNIQUE (org_id, source_bucket_id) WHERE is_universal_default AND status='active'`; `CHECK (NOT is_universal_default OR (angle IS NULL AND format IS NULL))`; `UNIQUE (org_id, ref_code)` |
| `short_binding` | `id PK`, `host_id`, `code` (ref7, alias, or `<org_slug>/<alias>` on shared hosts), `code_kind` (`canonical`\|`alias`), `org_id`, `placement_ref_id`, `status` (`active`\|`retired`), `schedule_json` (state → dest + path) — **global `UNIQUE (host_id, code)`** |
| `link_version` | `(org_id, id) PK`, `placement_ref_id`, `version int`, `destination_url`, `campaign_id null`, `source_bucket_id`, `effective_from`, `effective_to null` (append-only; edits never rewrite history) |
| `cost_entry` | `(org_id, id) PK`, `program_id`, `scope_kind` (`source_bucket`\|`placement_ref`\|`campaign`\|`shared_overhead`), `scope_id null`, `drop_key null`, `period_start date`, `period_end date`, `entry_kind` (`preset`\|`actual`), `cash_cents bigint`, `labor_minutes int`, `labor_rate_cents_snapshot int`, `in_kind_cents bigint`, `loaded_cents bigint` (generated), `currency`, `status` (`active`\|`superseded`), `superseded_by_id null`, `provenance`, `note`, `created_at` |
| `subject` | `(org_id, id) PK`, `identity_namespace text`, `external_subject_id text`, `hmac_key_version int`, `continuity_group_id null`, `series_key null`, `is_returning null`, `first_seen_program_id`, `referrer_subject_id null`, `opted_out_at null`, `deleted_at null` — **`UNIQUE (org_id, identity_namespace, external_subject_id)`** |
| `series_cohort_membership` | `(org_id, id) PK`, `series_key`, `cohort_key` (continuity-safe key; retention past `program_end + 24mo` must be disclosed in policy), `program_id`, `origin_bucket_id null`, `is_returning bool`, `referrer_cohort_key null`, `submitted bool`, `attended bool` (preserves Cycle N → N+1/N+2 return & referral quality past linkage purge & HMAC key rotation) |
| `event` | **Monthly range-partitioned on `occurred_at`.** PK `(org_id, occurred_at, id)`. Fields: `event_type`, `schema_version`, `program_id null`, `connector_id null`, `subject_id null`, `click_origin`, `carry bool`, `traffic_class`, `device_class`, `ref_code null`, `click_id null`, `ref_integrity null`, `registry_status null`, `link_version_id null`, `payload_json`, `provenance`, `delete_by null`. **Zero inbound FKs.** |
| `event_dedupe` | **Monthly range-partitioned on `bucket_month`** (matches `event` retention for clean partition drops). PK `(org_id, bucket_month, source_namespace, dedupe_key text)` (unbounded `text` for `sg_event_id`). Fields: `subject_id_hash null` (tombstone scrub on erasure), `expires_at` |
| `touch` | `(org_id, id) PK`, `program_id`, `subject_id`, `placement_ref_id null`, `link_version_id null`, `parent_placement_ref_id null`, `click_id null`, `touch_type` (`click`\|`relay`\|`referral`\|`utm_only`), `touch_class` (`click`\|`shared`), `position` (`first`\|`last`\|`post_login`\|`nurture`), `carried_by` (`url`\|`login_state`\|`cookie`\|`inline_conversion`), `ref_integrity`, `is_nurture bool`, `utm_json null`, `arrived_at`, `bound_at`, `delete_by null` — partial `UNIQUE (org_id, program_id, subject_id, placement_ref_id, click_id) WHERE click_id IS NOT NULL` |
| `conversion` | `(org_id, id) PK`, `program_id`, `subject_id`, `stage_id`, `occurrence_seq int default 1`, `instance_key text default 'default'`, `entered_at`, `current_state` (`active`\|`withdrawn`\|`declined`\|`deferred`\|`reversed`), `furthest_section_position null`, `furthest_section_key null`, `last_active_at null`, `self_reported_source null`, `is_returning null`, `delete_by null` — **`UNIQUE (org_id, program_id, subject_id, stage_id, instance_key)`** |
| `attribution_run` | `(org_id, id) PK`, `program_id`, `model_version`, `code_sha`, `window_days` (`7`\|`30`\|`60`), `ingestion_watermark`, `status` (`running`\|`committed`\|`failed`\|`superseded`), `started_at`, `committed_at null` |
| `attribution_credit` | `(org_id, run_id, id) PK`, `program_id`, `conversion_id`, `view` (`first_touch`\|`last_touch`\|`linear`\|`position_40_20_40`\|`time_decay_7d`), `credit_kind` (`attributed`\|`unattributed`\|`unregistered_utm`\|`relay_origin_unknown`), `touch_id null`, `source_bucket_id null`, `placement_ref_id null`, `campaign_id null`, `ref_integrity null`, `mixed_integrity bool`, `credit_weight numeric(12,10)` — exact sum `1.0000000000` per `(run_id, conversion_id, view)` verified pre-commit |
| `rollup_daily` | `(org_id, program_id, day, bucket_key, ...)` — `day` in program IANA timezone; separate `edge_clicks`, `origin_arrivals`, `carry_hits`, `shared_touches`, `unknown_ref_hits`, `conversions_by_stage jsonb`, `cost_status` (`actual`\|`preset`\|`uncosted`), `cash_cents null`, `loaded_cents null`, `provenance`, `delete_by null` |
| `rollup_sealed` | Immutable cycle-close snapshot. **`CHECK (provenance <> 'linkedin_api')`.** Holds only `first_party`, `edge_measured`, `origin_measured`, and `client_supplied` aggregates |
| `connection`, `connection_secret` | `connection_secret`: `org_id`, `provider`, `key_version`, `wrapped_dek`, `ciphertext`, `nonce` (AAD = `org_id\|provider\|key_version`). `web` encrypts only; `worker` decrypts |
| `sync_stream`, `external_object`, `metric_snapshot` | Append-only snapshots with `observed_at`, `provisional bool`, `provenance`, `delete_by null` (`external_object` also carries `delete_by`) |
| `contact_lead`, `partner`, `segment`, `experiment`, `assignment`, `insight`, `learning` | `contact_lead` PII field-encrypted with consent record; never joined per-person to `subject` |
| **External `erasure_ledger`** | **Outside primary Postgres backup domain** (dedicated Blob container or R2 bucket, versioned, append-only). Stores `{org_id, keyed_subject_hash, namespace, erased_at, reason, backup_expiry_after}`. Replayed after any DB restore before opening traffic |

**Origin-side tables (inside server-SDK origins, separate `marketing` schema):** `marketing_ref` (local signed registry snapshot + `retired[]`), `marketing_touch` (user ID, ref, `click_id`, `via`, `arrived_at`, `bound_at`, `position`, `carried_by`, `touch_class`), `marketing_outbox` (transactional relay queue), `marketing_optout`. Pending pre-login refs live in the origin's existing login-attempt state, not a new table.

### 4.3 Cost Supersession & Uncosted Rules

- An `actual` row on `(scope_kind, scope_id, drop_key)` automatically marks any `preset` row matching the exact same scope and `drop_key` as `status = 'superseded'` with `superseded_by_id`. Only `status = 'active'` rows enter rollups.
- When a child `placement_ref` logs an `actual` inside a bucket's preset `drop_key`, the bucket preset is **not** summed on top of the child: the child is carved out (`actual_partial` warning shown until the full drop is recorded or explicitly marked `replaces_preset = true`).
- Zero active `cost_entry` rows for a scope produces `cost_status = 'uncosted'`, `cash_cents = NULL`, `loaded_cents = NULL` → UI renders `—` (never `$0.00`).

### 4.4 Retention & Provenance Matrix

| Data class | Retention / Delete-by |
|---|---|
| Raw IP address | **Never stored** (edge or origin); daily-salted in-memory hash only |
| Ref cookie | 60 days or bind / logout / opt-out |
| Login-state pending refs | Until login attempt completes or expires |
| Failed webhook bodies | 0 s (`401`, counter only) |
| Redacted raw payloads | 30 days |
| Edge clicks & origin arrivals | 13 months |
| Subject linkage & per-subject events | `program_end + 24 months` (or immediate on deletion/opt-out; ≤30d end-to-end SLA) |
| Contact leads | Withdrawal or 24 months post-activity |
| `linkedin_api` (incl. every derived copy) | Org profile **8 weeks**; org posts/metadata **6 months**; page admin/reporting **1 year**; member activity/profiles **never imported**. **Excluded from `rollup_sealed`, AI prompts, and MCP at the runtime query layer** |
| `client_supplied` exports (e.g., LinkedIn CSV) & non-LinkedIn aggregates | Indefinite |
| `sg_message_id` keyed hash | 30 days post-send |

**Versioned attribution swap:** Acquire `pg_advisory_xact_lock(hashtextextended(org_id::text || ':' || program_id::text, 0))`, write all `attribution_credit` rows under new `run_id`, assert every `(conversion_id, view)` sums to `1.0000000000`, mark run `committed`, and atomically swap `program.active_attribution_run_id`. Readers filter strictly by `active_attribution_run_id`.

---

## 5. UI, Navigation, and Semantic Requirements

### 5.1 Top-Level Navigation (Exact — 5 Items Max)

No `Chat`, `Inbox`, `Campaigns`, `People`, or `Volunteer` tabs.

1. **`Links`** (primary landing screen) — scoped by top-level **Program** tabs (e.g., `Cal Hacks 14.0`, `AI Hackathon 2027`). Optional **Campaign** filter dropdown for cross-bucket pushes. Big **Source Buckets** are parent rows, each with **one universal default link + downloadable SVG/PNG QR**. Optional **typed child sub-links** hang beneath a bucket for `angle`/`format` tests or experiments (never mandatory). Mixed-origin buckets show labeled sub-rows (`edge` vs. `origin` vs. `unmeasurable`). `Unattributed` sits as a bottom computed residual row (no link, no QR, shows coverage). `Unregistered link` (`utm_only`) sits separately with "Promote to placement". Clicking any row opens a flat right-hand inspector drawer (QR preview, funnel, First vs. Last Touch cost math, `ref_integrity`, `click_origin`, provenance/freshness, schedule editor).
2. **`Incomplete`** (route `/incomplete`) — **capability-gated**: shown **only** when the active program's connector declares `supports_stage_progress` or `supports_incomplete_pii_lookup`; hidden/disabled cleanly otherwise. Label comes from tenant preset (Cal Hacks = **`Stalled Apps`**; default = **`Incomplete`**). Displays funnel step drop-off bar, per-subject progress (`3/5 · Short Essays`, `last_active_at`, deterministic warmth tier) with **zero essays, resumes, scores, or demographics**. Filter by stage/section + idle threshold (e.g., `Idle > 48h`). Role-gated actions (`Export Emails (.csv)`, `Send Reminder`) hit the origin's `/incomplete` endpoint **on demand** (`no-store`, zero DB email storage, review-window mutex enforced, formula-escaped CSV, rate/row caps, audited without PII, laptop CSV caveat stated).
3. **`Overview`** — deterministic templated headline sentence (never LLM-generated; includes dull, bad-news, and off-season variants), pace vs. goals, First vs. Last Touch side-by-side, Data Health failing checks (never a 0–100 score), Cost Presets summary.
4. **`Learnings`** — cycle recaps, sealed playbooks (excluding `linkedin_api`), cross-cycle retention & referral quality; experiments/forecasts plug in during Phase 4.
5. **`Settings`** — connectors & live worker checks, roles + review-window mutex, privacy mode (`M0`/`M1`/`M2` & `cookie_mode`), allowlisted destinations/hosts, team, secret last-4 rotation.

### 5.2 Locked Visual Grammar (Dark Hairline Linear/Vercel)

- **Surfaces:** `#0e0e0e` canvas, `#141414` rail/surface, `#1c1c1c` hover/active, `1px solid rgba(255,255,255,0.08)` hairlines. Zero drop shadows, zero rounded card boxes wrapping tables, zero Meta-Ads clutter, zero purple gradients/glass/orbs/sparkles/emoji headings/4-KPI-card rows.
- **Typography:** Clean sans-serif labels, right-aligned `tabular-nums` for metrics/rates/currency, muted monospace for refs/links/timestamps.
- **Tables & control bars:** One compact single-row control bar per screen, 6–8 fixed high-signal columns max, flat hairline rows, right-hand inspector drawer for detail.
- **Charts:** Flat, full-width, `rgba(255,255,255,0.06)` hairline gridlines, `1.5–2px` lines, muted high-contrast series colors, clean hover crosshair, zero area gradients or decorative animation; shared days-to-deadline axis where applicable.
- **WCAG 2.2 AA floor:** Numerically verify ≥4.5:1 body text and ≥3:1 large text/UI controls on `#0e0e0e`/`#141414` (brighten muted text hexes as needed); never color alone; full keyboard navigation.
- **QR scannability floor:** Every QR rendered inside dark UI/drawers MUST sit on a `#ffffff` container with a full **4-module white quiet zone**.
- **QR encoding:** Always uppercase bare canonical wrapped URL (e.g., `HTTPS://GO.HACKBERKELEY.ORG/7K3QXMH`, 35 chars → Level M: V2 25×25 [cap 38]; Level Q: V3 29×29 [cap 47]; Level H w/ logo: V3 29×29 [cap 35]). Never encode alias, UTMs, or click signature. Automated decode check blocks export on failure.
- **Design deliverable:** Build **two layout/density refinements within this exact dark hairline grammar** on ugly/sparse/stale/mixed data (desktop + mobile screenshots approved before scaling UI slices).

### 5.3 Honesty Labels & Fixed Semantics

Status/exception markers use **plain muted semantic text or one subtle dot — never filled background pills**. One exception marker per number; full definition, source, `click_origin`, interval, and freshness open on click.

| Enum | Canonical values / Display |
|---|---|
| `measurement_basis` | `Measured` \| `Reported` \| `Estimated` \| `Unavailable` |
| `click_origin` | `Edge redirect` \| `Origin arrival` \| `Mixed origins` \| `No click count` |
| `ref_integrity` | `Signed click` \| `Origin signed` \| `Bare fallback` \| `UTM only` |
| `cost_status` | `Actual` \| `Preset` \| `Uncosted` (renders **`—`**, never **`$0.00`**) |
| Missing value | `Not available` (never `0`) |
| Caution markers | `Immature` \| `Small sample (<30)` \| `Model-sensitive` \| `Stale` \| `Provisional` |

Fixed micro-copy surfaces beside numbers where relevant: click-counting origin (`"Counted at the edge redirect"` / `"Counted at origin arrival"`), print warning on direct links (`"A direct link cannot be re-pointed after printing"`), phone-to-laptop gap beside phone-heavy channels, and `Unattributed` coverage line (`"No tracked source: X of Y submissions (Z%)"`).

---

## 6. Conversion SDK, Connector Adapter Contract, and Fixtures

### 6.1 Generic `packages/conversion-sdk/` (Replaces `hive-sdk`)

Depends only on `contracts` and `traffic`. Adapters live in `packages/connectors/<name>/` (e.g., `packages/connectors/hive/`). Supports three origin tiers:
1. **Full server SDK:** `/r/<ref>`, landing middleware, `__Host-` cookie, login-state carry, transactional outbox, 60s registry pull, optional `/incomplete` & reminders.
2. **Stateless webhook / server `track`:** No DB outbox required (Auth0/Clerk/JWT/serverless); posts signed events directly (optionally `inline_ref`), uses `go.` for edge clicks.
3. **Low-code / CSV tier:** CSV conversion upload, hosted consent form, lightweight site snippet reading `?ref=` → thank-you event.

**Ingest API (`POST /v1/ingest/events`, `schema_version: 1`):**
- Headers: `Authorization: Bearer <ingest-only key>`, `X-Timestamp` (≤5 min skew), `X-Signature: v1=HMAC_SHA256(secret, timestamp + "." + raw_body)`.
- Max 500 events/batch; per-event result: `accepted` \| `duplicate` \| `rejected` (reason code).
- **Unified event types** (no tenant-specific event names in core):
  - `arrival` — `{ref, click_id, click_origin, via, carry, traffic_class, device_class, ref_integrity, registry_status}` (no `subject_id`)
  - `touch.bound` — `{subject_id, ref, click_id, via, arrived_at, position, carried_by, ref_integrity, touch_class, is_nurture, utm?}`
  - `stage.entered` — `{subject_id, stage_key, instance_key?, section_key?, section_position?, state_action: 'entered'|'withdrawn'|'resubmitted'|'declined'|'deferred'|'reversed', last_active_at?, is_returning?, self_reported_source?, inline_ref?}`. Origins emitting `inline_ref` are normalized at ingest into a synthetic `touch` (`carried_by = 'inline_conversion'`) so the single attribution engine never branches on tenant type.
  - `stage.progress` — `{subject_id, stage_key, furthest_section_key, furthest_section_position, last_active_at}` (no answers/resumes)
  - `daily_totals` — aggregate counts per `(day, stage_key)` + error class totals (never per-person errors)
  - `reminder.assigned` — `{subject_id, campaign_key, arm: 'sent'|'holdout'}`
  - `subject.deleted` — `{subject_id, reason: 'erased'|'opt_out'}`

**Registry sync (`GET /v1/registry/<program_key>`):** Returns signed snapshot (`active[]`, `retired[]`, `snapshot_version`, `issued_at`, `ETag`, `signature`). Pulled ~60s; last good copy retained on failure.

**On-demand `/incomplete` origin contract** (when `supports_incomplete_pii_lookup = true`): Accepts `{stage_key?, min_idle_hours?, cursor?, limit}` — **rejects** raw `subject_id[]` and **never** accepts Waggle source/channel filters (prevents deanonymization oracle and firewall leak). Origin verifies service token + `outreach` role + `review_window_active == false` and enforces server-side that every returned row is currently incomplete. Returns `{email, first_name?, stage_key, furthest_section_label, completed_sections, total_sections, last_active_at}` with `Cache-Control: no-store`.

### 6.2 Connector Adapter SDK (`packages/connector-sdk/`)

Every feed connector exports `{manifest, validateConfig, testConnection, syncStream(cursor), redactWebhook?(rawBytes, headers)}`. `testConnection` and `syncStream` run **only** in `worker` (never `web`, never direct DB writes). Provider compliance constraints:
- **SendGrid:** ECDSA over exact raw bytes with **byte cap before buffering**; `401` + counter only on failure. Scrub `email`, `ip`, URL query strings **in memory** before write. Unbounded `sg_event_id` text dedupe; `10 min` initial replay window (confirm in Phase 0). `sg_message_id` keyed hash deleted at 30d. Click tracking OFF on our links; **no `send_ref`, no `email.sent`, no per-person open tracking**; allowlisted marketing categories only; append webhook without altering existing ones.
- **Instagram:** Facebook Login (`instagram_basic`, `instagram_manage_insights`, `pages_read_engagement`; **never** `ads_management`; test `ads_read` only if Business Manager demands). 2-year post backfill, `story_insights` webhook + hourly poll backup, `views` (not retired `impressions`), 48h provisional lag.
- **X:** Tenant BYO developer app ($0.001 owned-read vs. $0.005); `start_time` bounded 30-day window (not `since_id`); day-27 finalization + >25d missed-sync alert; prepaid + console cap + internal stop.
- **LinkedIn:** CSV first (`client_supplied`). API (`linkedin_api`, Phase 3 optional) enforces 8w/6m/1y `delete_by`, zero member imports, runtime block from `rollup_sealed`/AI/MCP.
- **PostHog:** Tenant marketing site only (`cookieless_mode: "always"`, `person_profiles: "never"`), daily aggregate totals only.
- **Search Console:** Phase 3 service account, web search only (`Estimated` branded overlay).

### 6.3 Mandatory Multi-Tenant Golden Fixtures (`B0`)

1. **Fixture Tenant A — Hive-like Hackathon Tenant:** Full server SDK, `/r/`, `go.` wrap, draft section progress, `/incomplete` endpoint, admissions firewall, `series_key` (3 cycles), SendGrid aggregate, IG/X/LinkedIn CSV + canary `linkedin_api`.
2. **Fixture Tenant B — Non-Hive Tenant:** No `/r/`, no draft autosave, no `/incomplete`, no firewall, `is_repeatable = true` (repeat orders/RSVPs), inline-ref webhook + CSV-only conversions, shared default short host.

Combined fixture scenarios must include: edge-wrapped signed click (no double-hop), direct `origin_signed` click, `registry_bare` fallback, `mixed_integrity` path, `utm_only` unregistered link, `via` relay (with & without parent), carry hit, `unknown_new` valid signed ref, `retired` signed ref, expired >60d signed ref, copied link (`click` vs. `shared`), mixed-origin bucket, uncosted bucket (`—`), cost preset superseded by actual (+ partial child drop), `nurture` touch preserving `last_acquisition`, reversible withdrawal/resubmission, repeat conversion, cross-cycle returning vs. new vs. referred, `subject.deleted` + post-restore replay, `linkedin_api` canary, stale connector, `<30` small sample, DST transition day, zero-denominator metric, and cross-tenant/shared-host collision.

---

## 7. Metrics and Attribution Correctness Rules

- **Cost:** `Cash` and `Loaded = Cash + (labor_minutes / 60 × labor_rate_cents_snapshot) + in_kind_cents`. Shared overhead excluded from channel figures (labeled) and included in program totals. Uncosted = `—`, never `$0.00`.
- **Cohort rates only (no period ratios):** Group by entry day in program IANA timezone (DST-aware); fixed horizon (`D+7` live, `by_deadline` closed). Immature cohorts excluded from rankings and marked `Immature`.
- **Single-writer pure attribution (`packages/attribution`, zero I/O):** Computes credit from events/touches up to `ingestion_watermark`. SQL only sums; parity test asserts exact agreement.
- **Two primary views side-by-side (neither canonical):** **First known touch** ("What brought them in") and **Last non-nurture touch** ("What got them to act"). Every cost metric displays both columns. Rank flip between views → `Model-sensitive`. Windows: `30d` default (`7d`, `60d`). Comparison models (`linear`, `40/20/40`, `7d time decay`) carry `"Built on first/last pre-login paths"` warning. ML attribution locked until ≥300 outcomes and ≥20% multi-touch paths. Opens/impressions never earn individual credit. Sum = exactly `1.0000000000` per conversion; zero touches → `Unattributed`.
- **Measurement-health metrics (not rankings):** Tracked coverage, layer breakdown (`url` / `login_state` / `cookie` / `inline_conversion`), edge-to-bind ratio, `unknown_new` / `retired` / `expired` ref rates, `shared` ratio, `ref_integrity` mix, `utm_only` share.
- **Glossary constraints:** `CPM` (`views` on IG); `CPC` (names `click_origin`; `Not available` if `none`); `CPL` (new contacts vs. new subjects separate; returning = reactivated); `CPA` (names stage); `CPV`/`CPE` (within-platform only); `Reach` (never summed across days/channels); `Frequency`; `CTR` (platform vs. ours separate); `CVR` (cohort + counts); `Bounce rate` (PostHog `Reported` only; links show lower-bound click-to-account); `CAC` (loaded ÷ first-time converters/attendees); `LTV` (return rate until 2–3 cycles); `ROI` (off until value set); `ROAS`/`AOV` (paid/sponsor only); `North star` (loaded cost incl. overhead ÷ terminal/attended). Selection/accept rate is audience fit only — never marketing performance or sliced by school/building.
- **Cross-cycle retention & referral quality:** `series_key` + `is_returning` + `referrer_subject_id` (plus `series_cohort_membership`) separates **new acquisition**, **reactivation**, and **referred**.
- **Suppression, uncertainty, & reconciliation:** `<10` cells hidden with deterministic secondary suppression on **fixed canonical tables only** (document difference-attack limit; freeze filter combos on public/sponsor recaps). `<30` conversions show counts + CIs (`"at least this uncertain"` due to clustering), no rankings. Reconciliation gap >1% warns; >5% hides affected rankings.
- **Experiments (Phase 4):** Declared unit (individual vs. cluster); pre-registration; design effect `1 + (m - 1)ρ` warning; randomization inference for few clusters; A/A + SRM check; `gbstats` CI cross-check; same `click_origin`/link form across arms; never randomize admission/decisions or withhold final deadline notice; holdout ≤20%.

---

## 8. Security, Privacy, and Tenancy Rules

- **Isolation:** Composite `(org_id, fk)` FKs, forced RLS, `SET LOCAL` transaction helper, `NOSUPERUSER NOBYPASSRLS` runtime roles, isolated `graphile_worker`, generated cross-tenant tests across pooled connections, partitions, jobs, exports, caches, and shared hosts.
- **Vault:** Per-credential AES-256-GCM DEK wrapped with worker-only public key; `org_id|provider|key_version` AAD; `web` encrypts only, `worker` decrypts. *Honest scope:* stops secret exfiltration from compromised `web`, not malicious credential overwrite (mitigate with admin step-up auth + rotation audit logs). UI displays last 4 chars only; key ring + re-wrap + rotation drill in v1. Managed KMS required before open Phase 5 signup.
- **Repo & secrets:** Zero secrets, real PII, or sensitive fixtures in GitHub; `.env.example` names only; CI secret scanning. **Public pushing to `calhacksmarketing` is permitted** under strict hygiene (do not block on privatization).
- **Roles:** `owner`, `admin`, `marketer`, `outreach`, `reviewer`, `analyst`, `volunteer`, `partner`. Better Auth (Google OAuth + admin passkeys), single-use `state` bound to user+org, exact redirect URIs, break-glass runbook, annual student handover checklist.
- **Decision-blindness firewall & review-window mutex:** Origin marketing schema isolated from reviewer endpoints, serializers, PDFs, exports, Sentry, and support roles (verified by canary applicant in origin CI). During `review_window_active = true`, `outreach` / `/incomplete` PII access and `reviewer` role are **mutually exclusive** (honest note: does not prevent dual accounts or pre-review CSV hoarding — enforce cutoff policy + export audit/watermark).
- **Transient PII disclosure:** Proxying `/incomplete` emails through Waggle is processor data handling even without DB persistence; privacy policy must disclose it. Zero PII in logs or Log Analytics.
- **Redirect / SSRF / CSV / AI hygiene:** `go.` allowlist parses URL, enforces `https`, rejects userinfo/non-default port/nested `next`, punycode exact-host match, admin approval, fuzz-tested. `/r/` same-origin allowlisted paths + `no-store`/`no-referrer`/`noindex`/`frame-ancestors 'none'`. Outbound user URLs block private IPs + DNS re-check. CSV formula-escaping (`=`, `+`, `-`, `@`, `\t`, `\r`). AI/MCP enforces runtime query-layer `provenance <> 'linkedin_api'` (plus canary test), zero tools, citation check rejecting invented numbers, prompt injection treated as data. Per-tenant rate limits, payload caps, separate heavy-job queue. `under_18_forced_m0` locks program to `M0` pending counsel review.
- **Pre-launch M2 production checklist (gate only, not architecture):** (1) Origin policy amended (first-party cookie, attribution, hosting, transient `/incomplete` PII), (2) notice email/window completed if required, (3) non-US/GPC consent mode set (`consent_gated` or `on`), (4) origin opt-out live, (5) marketing-site notice covers ref cookie, (6) canary + erasure drills passed.

---

## 9. Local Deployment and Simple Production Deployment Model

**One default path — credit-funded, not credit-addicted.**

### 9.1 Local Development & CI (`$0`)

Docker Compose running PostgreSQL (matching prod major version), `web` (Next.js + Hono), `worker` (Graphile Worker `runOnce` + cron), Miniflare/Wrangler edge mock (KV + Queues + R2), Hive-like & non-Hive origin simulators, fake `/incomplete`, and fake connector providers. Zero cloud spend.

### 9.2 Minimal Production Pilot (`$5/mo` cash + `~$16–$34/mo` gross Azure credits)

| Layer | Service | Key Config / Trap Guard |
|---|---|---|
| **Edge** (`$5/mo` cash) | **Cloudflare Workers Paid** + KV + Queues + R2 free tier + CF for SaaS (100 free hostnames) + free WAF | **Workers Free disqualified** (hard daily cutoff until 00:00 UTC + 24h queue cap). **No D1.** Push consumer: `max_batch_size: 100`, `max_batch_timeout: 30s`, `max_concurrency: 1–2`, jittered retries, DLQ → **minute-sharded NDJSON** in R2 with watermark + `quarantine/` prefix. Auto-reap stale `pending` SaaS hostnames. WAF rate limits + billing alerts. |
| **Core `web`** (`$0` at `minReplicas: 0`; `~$10–12` raw at `1`) | **Azure Container Apps (ACA)** Consumption (`0.5 vCPU / 1 GiB`) | Single portable Docker image (Next.js UI + Hono API + no-store `/incomplete` — no split static host). `minReplicas: 0` off-season/pilot; `1` peak weeks; **`maxReplicas: 2` hard cap**. |
| **Core `worker`** (`$0` inside grant; `~$1.3–2.6` raw) | **ACA Job** (5-min cron, `runOnce` drain) | Separate runtime identity & secret scope (worker-only decrypt key). Keep cadence **≥5 min** (active vCPU is 8× idle rate; 1-min job costs nearly as much as always-on). |
| **Database** (`$0` Year-1 Free promo, else `~$16–19` raw) | **Azure PG Flexible Server `B1ms`** (32 GB SSD, **HA off**) | **No built-in PgBouncer on `B1ms`** (~35 user conn cap / 50 total). Strict app pool caps: `web` 5–8 × 2 = 16, `worker` 3–5 × 2 = 10, `migrator` 1 → **peak 27 < 35**. Minimum 32 GB (cannot shrink; stopped server still bills disk). |
| **External `erasure_ledger`** (`~$0.05–0.25`) | Dedicated **Azure Blob Storage** (Hot LRS, versioned, append-protected) *or* separate R2 bucket | Strictly **outside** Postgres backup domain; keyed hashes only. |
| **Registry & logs** (`$0`) | **`ghcr.io`** private packages + **Log Analytics** | Calendar-track annual `ghcr.io` PAT rotation. Hard-cap Log Analytics at **100 MB/day** (inside 5 GB/mo free grant). Optional Key Vault Standard (startup-cached, no HSM). |
| **Staging** (`$0`) | Local CI Postgres or **Neon Free** (synthetic only) | **No polling worker on Neon Free** (burns 182.5 > 100 CU-hr/mo). Never Render Free PG (30d delete) or Supabase Free (7d pause). |

**Total list value:** `~$21–27/mo` pilot/off-season; `~$32–39/mo` peak warm year-round. **Cache guard:** `Cache-Control: no-store` on `/r/`, landing cookie middleware, and `/incomplete` (+ CF Bypass Cache rule if proxied).

**Credit governance & exit path.** Prefer an org-controlled Azure account/credit path. If a friend's startup/Founders Hub sponsorship subscription is used, record owner, expiry date (auto-converts to PAYG), ToS/data-controller approval (keep real PII off without formal sign-off), budget alerts (`50% / 80% / 100%`), and month-11 promo review. One deployment runbook + one credits checklist. Post-credit exit: same Docker image + vanilla Postgres + Caddy on one small VPS or Fly.io/Neon (`~$10–15/mo` cash).

**Explicitly deferred (scale only on measured trigger):** Built-in PgBouncer / GP `D2s_v3` (>70% of 35 user conns), Zone-Redundant HA (paid external SLAs), always-on `worker` (`<60s` latency need), ACR, Service Bus, NAT GW, Private Endpoints/VNet, AKS, Front Door, Redis, paid APM, HSM KMS, multi-region DB, CF Pro/Business, dedicated cloud staging `B1ms`, paid X/LinkedIn/AI APIs.

**Service targets:** Edge redirect 99.95% / p95 ≤100 ms; origin `/r/` ≤50 ms added (no outbound call); edge click visible ≤2 min; origin event visible ≤5 min; dashboard query ≤1 s; kill switch / `program_state` flip ≤60 s.

---

## 10. Golden Walking-Skeleton Acceptance Tests

### 10.1 `B0` Walking Skeleton (CI-Blocking Before Lane Fan-Out)

1. **WS-1 Wrapped signed click (no double-hop):** Org → program → bucket → universal `placement_ref` + `short_binding` created in Postgres → published to KV mock → hit `go.host/<code>` → asserts `302` directly to origin landing URL with edge-signed `?ref=<ref7>.<sig36>` (never `/r/`), zero edge cookies, 1 queued edge click → origin middleware verifies signature, checks `program_state` + registry, sets `__Host-` cookie, skips arrival log → login/bind emits `touch.bound` + `stage.entered` → core ingests, dedupes, commits versioned `attribution_run` → UI renders 1 dark-hairline row showing `Edge redirect`, `Signed click`, `—` (not `$0.00`). Asserts `edge_clicks == 1`, `origin_arrivals == 0`, `carry_hits == 0`.
2. **WS-2 Direct origin click:** Hit `origin/r/<code>` → logs 1 `origin_arrival`, mints `origin_signed` click ref, sets `__Host-` cookie, `no-store`/`no-referrer`/`noindex`/`frame-ancestors 'none'`, redirects same-origin only → binds cleanly. Asserts `edge_clicks == 0`, `origin_arrivals == 1`.
3. **WS-3 Non-Hive fixture parity:** Tenant B (no `/r/`, no draft autosave, no `/incomplete`, no firewall, `is_repeatable = true`) records 2 repeat conversions via inline-ref webhook / CSV → same attribution engine credits both (`occurrence_seq = 1, 2`) → nav hides/disables `/incomplete` with zero Hive labels or dead tabs.
4. **WS-4 Shared-host isolation:** Tenant A and Tenant B share one default short host; duplicate `(host_id, code)` fails cleanly; unauthenticated lookup resolves the owning `org_id` with zero cross-tenant leak.
5. **WS-5 `retired` vs. `unknown_new`:** Valid edge-signed click ref for a `retired` ref is rejected at origin bind; valid edge-signed click ref absent from stale snapshot (`unknown_new`) is accepted as `unverified` and settled at ingest.
6. **WS-6 Copied link & `via` relay:** Two distinct subjects binding same `click_id` yield `click` then `shared` (first unchanged); `via` relay credits parent; button-only without `via` credits `"site_origin_unknown"`.
7. **WS-7 Tenancy, roles, partitions, vault boundary:** Generated cross-tenant tests pass on pooled connections via `SET LOCAL`; `migrator`/`app_web`/`app_worker` enforced; `graphile_worker` runs without RLS deadlock; new monthly `event` & `event_dedupe` partitions enforce RLS; `web` cannot decrypt `connection_secret`.
8. **WS-8 Wire vectors & constraints:** Luhn-mod-32 and 44-char `<ref7>.<sig36>` vectors match across `contracts`, `edge`, `conversion-sdk`, `core`; `encodeURIComponent(next)` round-trips `?ref=...&via=...`; `Unattributed` cannot own a link/QR; `angle`/`format` rejected on universal bucket defaults.

### 10.2 Phase 1–2 / Pre-M2 Gate Tests

- **Count-once & prefetch safety:** Carry hit excluded from headline clicks; router/RSC prefetches ignored; zero anonymous bot sessions.
- **Outage & DLQ replay:** Core down keeps `go.` redirecting and origin outbox buffering; queue down writes minute-sharded NDJSON to R2, watermark replay recovers 100% with zero dupes, corrupt record routes to `quarantine/`.
- **Three attribution layers independently:** URL-only (cookies blocked), login-state-only (cross-browser magic link + `form_post` OAuth), cookie-only (later ref-less visit). Cookie cleared at bind/logout/opt-out; credit unchanged after cookie deletion; nurture ref never clobbers `last_acquisition`.
- **Cost & integrity rules:** `actual` supersedes `preset`; partial child drop avoids double-count; uncosted renders `—`; mixed-origin bucket splits sub-rows; mixed `ref_integrity` precedence preserved.
- **Atomic attribution swap:** Concurrent reruns serialize on advisory lock and never leave credit sum ≠ `1.0000000000`.
- **`/incomplete` safety & firewall:** `no-store`, zero DB email storage, origin rejects raw `subject_id[]`, non-incomplete rows, unauthorized callers, and `review_window_active` dual-role users; CSV formula-escaped; `audit_log` has no PII; canary ref absent from every reviewer surface/export/Sentry event.
- **External erasure & retention:** `subject.deleted` purges linkage/touches/credit/events; restoring DB snapshot + replaying external `erasure_ledger` prevents resurrection; clock-advance deletes `linkedin_api` at 8w/6m/1y; runtime `linkedin_api` canary fails if exposed to `rollup_sealed`, AI prompts, or MCP.
- **Security & UX checks:** SendGrid byte-capped ECDSA raw-body `401` (zero storage) + in-memory PII scrub; `go.` allowlist fuzz; `/r/` error fallthrough; WCAG 2.2 AA numeric contrast check; QR `#ffffff` + 4-module quiet zone decodes in CI and physical print test; `M2 → M1 → M0 → M2` mode switch without deploy.

---

## 11. Exact `B0` Definition and Out-of-Scope Items

### 11.1 `B0` Bootstrap Slice (Hard Gate — Single Owner, Zero Parallel Lanes Until Green)

`B0` merges green **and** Antigravity Helium XHigh clears all P0/P1 findings before any parallel worktree/lane spawns:

1. **Monorepo & local stack:** `apps/{web,edge,worker}`, `packages/{contracts,db,vault,traffic,connector-sdk,conversion-sdk,attribution,metrics,ui,connectors/hive}`, `infra/fixtures`, `.claude/{agents,skills}` placeholders, CI boundary checks + secret scan, Docker Compose (`$0`).
2. **Frozen contracts (`packages/contracts`):** `schema_version: 1` ingest envelope, unified `program_stage` spec, connector capability manifest, honesty/semantic enums, Luhn-mod-32 + 44-char `<ref7>.<sig36>` wire spec with shared test vectors.
3. **Core DB baseline (`packages/db`):** Migrations, `migrator`/`app_web`/`app_worker` roles, `SET LOCAL` wrapper, isolated `graphile_worker`, all §4.2 core tables including global `UNIQUE (host_id, code)`, `program_state` KV key contract, `provenance`/`delete_by` mixins, monthly partitioned `event` + `event_dedupe`, namespaced `subject`, `conversion.instance_key`, `cost_entry` supersession, versioned `attribution_run`, `rollup_sealed` excluding `linkedin_api`, external `erasure_ledger` interface.
4. **Multi-tenant golden fixtures (`infra/fixtures`):** Fixture Tenant A (Hive-like) + Fixture Tenant B (non-Hive) covering §6.3.
5. **Walking skeleton:** End-to-end CI pass of `WS-1` through `WS-8`, including one minimal dark-hairline `Links` row + non-Hive `/incomplete` hide.
6. **Boundary rule:** `B0` freezes only the generic `conversion-sdk` contract; `packages/connectors/hive/` auth/middleware/hosting adapters wait on Phase 0 Hive repo read + real-device matrix.

### 11.2 Explicit Out-of-Scope Items

- **Deferred past `B0` (Wave 2+ parallel lanes):** Full Better Auth UI/RBAC, full Vault key-ring rotation UI, complete `Links`/`Overview`/`Learnings`/`Settings` screens & two dark-hairline refinements, cloud provisioning (CF/Azure), real connectors (IG/X/SendGrid/LinkedIn CSV/GSC/PostHog), Hive PR A/B, reconciliation jobs, full `/incomplete` UI + origin endpoint, SVG/PNG QR export UI, M2 production switch.
- **Deferred optional plugins / later phases:** 40-location bulk flyer creation & WASM PDF print sheets (S8), volunteer phone mode & field maps (S33), LinkedIn API upgrade (Phase 3), sponsor proof & referral links (Phase 3), cluster-aware experiments / forecasts / AI summaries / read-only MCP (Phase 4), open self-serve signup / billing / quotas / managed KMS / external security review / Meta Advanced Access / Google OAuth verification / Luma-Discord-YouTube-TikTok connectors (Phase 5), paid cloud scale-ups listed in §9.2.
- **Permanently out of scope:** All items in §1 Non-Goals.

### 11.3 Operating Rules for Claude Coding Lanes

- **Models & effort:** Implementation lanes default to **Opus 5.6 + `ultracode`** in parallel (`/batch` or isolated worktrees post-`B0`; fast mode is unavailable on Opus 5.6 — never downgrade models for fast mode). Synthesis, architecture, review, and adjudication use **Fable 5.2 + `ultracode`** (non-fast; fast mode only for supported mechanical/latency-sensitive tasks). Independent blind red team: **Antigravity Helium XHigh**.
- **Usage & control loop:** **95%** of each 5-hour Claude window. Recurring **hourly productivity checkpoint** during active build windows (inspect state, output, blockers, burn; restart/repurpose stalled lanes; escalate only milestones/exceptions). Pause lane fan-out if unreviewed human gates queue >24h.
- **Tooling:** Populate `.claude/agents/` and `.claude/skills/` after scaffold; verify live running app with `/run`, `/verify`, `/run-skill-generator`; review loops use `/code-review`, `/debug`, `/loop`, and `claude ultrareview`.
- **Autonomy & Phase 0 external priorities:** Routine core implementation decisions require no prompt. Stop only for external blockers/irreversible risks: Hive repo access & PR merges, DNS/CF/Azure credit custody & owner/expiry doc, privacy policy + M2 prod switch, OAuth apps/scopes, live prod deploys, spend past budget alerts. Immediate non-code Phase 0 items: export expiring IG (90d account-level clock) & LinkedIn history first; read Hive repo + run real-device login/cookie/`?ref=`-stripping/`form_post` matrix; verify X owned-read private-metric pricing; verify CF SaaS custom hostname + empty-pull billing.
