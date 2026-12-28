# Waggle (Tenant-Agnostic Marketing Attribution Core): Final Mega-Plan

**Date:** 2026-12-28 · **Status:** Approved for autonomous implementation of the tenant-agnostic core (zero app code in this document) · **Working name:** Waggle (trademark check deferred)
**Supersedes:** `working_merge.md`, `final_candidate_before_user_feedback.md`, `CALHACKS_MEGAPLAN.md`, and conflicting notes inside earlier reviews. Reconciles `final_requirements_checklist.md`, `user_feedback.md`, `product_updates.md`, `CLAUDE_CAPABILITIES.md`, `DEPLOYMENT_MODEL.md`, `antigravity_generalizability_audit.md`, and `antigravity_infrastructure_audit.md`.

**Evidence tags:** `[checked]` verified in live docs/sites on 2026-12-28 (or pricing baseline Dec 2026) · `[test]` must pass a Phase 0 real-device/account spike · `[estimate]` planning figure to confirm on evidence.

---

## Changelog (From Old Candidate & `working_merge.md`)

| Area | Earlier candidate / `working_merge.md` | Final ruling |
|---|---|---|
| **Architecture scope** | Hive-centric (`HIVE` core box, `packages/hive-sdk/`, two ingest contracts, Cal Hacks hardcoded in UI/schema) | **Tenant-agnostic core first.** Generic `packages/conversion-sdk/` + capability manifest; Cal Hacks is the initial preset, Hive is one adapter (§2, §11). |
| **Wire ref integrity** | Plain 7-char refs; signed click tokens demoted to optional S50 | Simple external affiliate placement refs + **compact signed click refs internally by default** (edge-minted Ed25519; origin-minted HMAC); bare refs are flagged degraded fallback (§3). |
| **Redirect topology** | `go.` → `/r/<ref>?w=1` double hop + double log; email default direct | **Zero double-hop.** Wrapped `go.` redirects straight to origin landing `?ref=<signed_click>`; origin global middleware verifies, sets cookie, skips arrival log. QR, bio, and **email** default to `go.` for outage isolation (§3). |
| **Navigation & workflow** | 6 tabs (`Links`, `Campaigns`, `Journeys`, `Now`, `People`, `Learnings`); mandatory 40-building flyer sheets (S8) & volunteer phone mode (S33) | **5 tabs exact:** `Links`, `Stalled Apps`, `Overview`, `Learnings`, `Settings`. Links-first, program-scoped big source buckets with 1 universal link + SVG/PNG QR + optional child sub-links. Bulk 40-code PDF/phone field ops demoted to Phase 3+ plugins (§2). |
| **Stalled Apps & PII** | Zero applicant emails ever; Hive sends all reminders | Capability-gated **`Stalled Apps`** (`/incomplete`): section progress + last active, role-gated on-demand origin endpoint for email export/reminder (no persistent Waggle email DB, no essays/resumes, review-window mutex, no per-person open tracking) (§6.3). |
| **Visual grammar** | Two competing visual directions; flyer-photo materiality | **Locked** dark hairline Linear/Vercel aesthetic (`#0e0e0e`/`#141414`/`#1c1c1c`), two layout/density refinements only, WCAG 2.2 AA contrast, forced white QR quiet zone (§2.5). |
| **Data tighteners** | Generic scores vague; creative tags Phase 3; manual costs only; unguarded cross-cycle purge | Split deterministic warmth ladders (contact vs applicant), `angle`/`format` tags in **Phase 1**, cost presets with supersession (`—` uncosted, never `$0.00`), versioned `subject_id` HMAC + pre-purge cycle-pair rollups (§8). |
| **Bootstrap & parallelism** | Fan out 6 lanes immediately after thin S0 | **Hard `B0` bootstrap gate** (canonical spec + dual-tenant golden fixtures + walking skeleton + tenancy baseline) before any parallel lane fan-out (§4). |
| **Runtime & data traps** | `link.ref` per `(org_id, host)`; `erasure_ledger` inside Postgres; in-place credit reruns; `linkedin_api` sealable | Global-per-host codes, separate `program_state` KV key, external `erasure_ledger`, versioned `attribution_run_id` pointer swap, `event_dedupe` partitioned, `linkedin_api` runtime-blocked from `rollup_sealed`/AI/MCP (§3, §5, §6). |
| **Infra & cost** | Render ($45–$100/mo) + Cloudflare ($5/mo), ~$60–$135/mo; `$150` cap | **Hybrid Minimal Stack:** Cloudflare Workers Paid ($5/mo cash) + Azure ACA `web` + 5-min ACA Job `worker` + PG `B1ms` + external Blob/R2 ledger + `ghcr.io` (~$21–$27/mo pilot list value, $0 Azure cash on credits; portable VPS fallback ~$10–$15/mo) (§5). |
| **Orchestration & approvals** | 50% cap; Opus fast-mode assumed; privatization blocker; wait for "Go" | **Autonomous core approved.** **95% cap** (+ holiday 2× Claude usage promo through **Jan 3, 2027**). **Opus 5.6 + `ultracode` + parallel lanes** (fast mode unavailable on Opus 5.6); Fable 5.2 non-fast `ultracode`/max for synthesis/review; hourly productivity checkpoint; public repo allowed with strict no-secrets hygiene (§10). |

*(From `final_candidate_before_user_feedback.md`: replaced token-first framing with affiliate-link 3-layer UX, made direct origin links first-class alongside `go.`, treated privacy policy as a pre-launch gate rather than design constraint, and dropped `M1 switch / via=<atk>` residue in favor of the `M2` target.)*

---

## 1. Executive Decisions & Scope

**What we are building.** A tenant-agnostic marketing attribution platform that connects placements (QR, bio, email, social, partner, direct links) to verified conversion funnels, section progress, revenue/cost, and cross-cycle retention—while isolating marketing data from decision-makers.

**Core decisions**

| # | Decision | Rule |
|---|---|---|
| 1 | **Tenant-agnostic core first** | Zero org/event/admissions names in core schemas, SDKs, or engines. Cal Hacks is the initial preset; Hive is one adapter implementing the generic `conversion-sdk` contract. Prove generalizability in CI from `B0` with a non-Hive fixture tenant. |
| 2 | **Affiliate UX + signed internals** | External links use simple placement refs. Redirects mint compact **signed click refs** internally by default (`signed_click` at edge, `origin_signed` at origin). Bare registry refs (`registry_bare`) are degraded fallback only. |
| 3 | **Hybrid links, zero double-hop** | Direct origin links (`<origin>/r/<ref>`) are first-class for digital placements. Edge wrapper (`go.`) is default for QR/print, bio/link-in-bio, email, evergreen/re-pointable, non-origin targets, and independent audits. Wrapped links 302 directly to origin landing `?ref=<signed_click>`, never through `/r/`. |
| 4 | **Three-layer attribution** | (1) URL ref transports across apps/devices/"Open in browser", (2) server-set `__Host-` first-party cookie + login state persist inside the origin domain, (3) server-side binding at signup/login/returning/authenticated arrival makes attribution durable after cookie deletion. |
| 5 | **Full `M2` target** | Build and test the full affiliate/cookie system. Privacy policies are pre-launch compliance gates (`M0`/`M1`/`M2` deployment flags), never architecture-weakening constraints. |
| 6 | **Links-first, big source buckets** | 5 fixed tabs (`Links`, `Stalled Apps`, `Overview`, `Learnings`, `Settings`). Program tabs hold big source buckets (1 universal link + SVG/PNG QR each) plus optional child sub-links. No mandatory per-building bulk ops. |
| 7 | **Capability-gated `Stalled Apps`** | Shows section progress + last active and calls an authenticated origin endpoint on demand for outreach emails/reminders. Zero persistent email DB storage, zero essays/resumes, zero per-person open tracking; decision-blindness firewall intact. |
| 8 | **Honesty over vanity** | Label every metric `Measured`, `Reported`, `Estimated`, or `Unavailable`. State click origin (`edge`/`origin`/`none`/`mixed`). Show First vs Last Touch side by side (neither canonical). Render uncosted as `—`, never `$0.00`. |
| 9 | **Simple, waste-free deployment** | Local Docker Compose ($0) → CF Workers Paid ($5/mo cash) + Azure ACA/PG `B1ms` on credits + portable VPS exit. No premature enterprise networking/HA/brokers. |
| 10 | **No unrecoverable guesswork** | Cross-device unscanned-to-desktop journeys and word of mouth land in an explicit **Unattributed** residual row (never called "Direct"), paired with a separate `Reported` self-report lens. |

**Non-goals:** Inbox/helpdesk; email composer/social scheduler (X charges $0.20/post with link `[checked]`); fingerprinting, probabilistic cross-device matching, bought identity data, ad pixels, or ad-audience uploads; applicant scoring or reviewer visibility of source data; sponsor/mentor/judge CRM; custom dashboard builder; per-post `Measured` attribution for shared-bio social posts (Instagram feed/reels).

**Build / reuse / reject & licences:** Build registry, `conversion-sdk`, thin edge wrapper, signed ingest, attribution/cost ledgers, snapshots, UI. Reuse PostHog (marketing site only, cookieless), MIT `qrcode`, MIT `gbstats` (CI cross-check). Contingency only: Dub free pointed at an owned hostname (never `bit.ly`/`tinyurl.com`). Reject Bitly, Segment/RudderStack, HubSpot/Salesforce/Mautic for hackers, GA4 (14-mo retention), GrowthBook server, Nango (revisit at ~8 OAuth providers), self-hosted Dub (AGPL), and **Metricool** (terms bar redisplay; ~$85/mo annual API tier; still LinkedIn API data `[checked]`). **Licence rule:** MIT/BSD/Apache allowed; AGPL/Elastic requires explicit approval.

---

## 2. Tenant-Agnostic Core Architecture

### 2.1 Four Core Components (Zero Tenant Hardcoding)

```mermaid
flowchart LR
  U["Visitor / QR / Bio / Email"] -->|"Wrapped: go./code"| EDGE["EDGE: CF Workers Paid\n(KV: host+code, program_state;\nEd25519 mint; SendGrid verify)"]
  EDGE -->|"302 direct w/ ?ref=code.sig\n(NO /r/ hop)"| ORIG["CONVERSION ORIGIN\n(generic conversion-sdk or adapter:\nmiddleware, /r/, login state, outbox)"]
  U -->|"Direct: origin/r/code"| ORIG
  EDGE -->|"Async enqueue"| Q["CF Queues\n(push: 100 / 30s / conc 1-2)"]
  Q -->|"Retries / DLQ\n(minute-sharded NDJSON)"| R2["CF R2\n(DLQ + replay + QR)"]
  ORIG -->|"Signed batch POST\n/v1/ingest/events"| WEB["WEB: ACA web (Next.js + Hono)\nLinks, Stalled Apps, Overview,\nLearnings, Settings, API"]
  Q -->|"Signed batch POST\n/v1/ingest/edge"| WEB
  WEB -.->|"On-demand no-store\n(no DB email storage)"| ORIG_INC["Origin /incomplete\n(capability-gated)"]
  WEB -->|"SET LOCAL RLS\npool 5-8/rep"| PG["Postgres Flex B1ms\n(32 GB, HA off, <27/35 conn)"]
  JOB["WORKER: ACA Job (5-min cron)\nGraphile Worker runOnce,\nseparate decrypt secrets"] -->|"pool 3-5\ngraphile_worker schema"| PG
  R2 -->|"Replay + quarantine/"| JOB
  JOB -->|"Keyed hashes only"| LEDGER["External erasure_ledger\n(Blob/R2 outside DB backup)"]
  GHCR["ghcr.io private ($0)"] -.-> WEB
  GHCR -.-> JOB
```

**Runtime boundaries:** (1) Nothing in an end-user conversion path calls Waggle at request time (origins read local snapshot + write local outbox). (2) Edge never touches Postgres; core never polls Cloudflare. (3) `attribution`, `metrics`, and `traffic` packages perform zero I/O. (4) `web` cannot import decryption keys. (5) Connectors never write directly to Postgres. (6) `packages/conversion-sdk/` depends only on `contracts` and `traffic`.

**Repo layout:** `apps/{web,edge,worker}/` · `packages/{contracts,db,vault,traffic,connector-sdk,conversion-sdk,attribution,metrics,ui}/` · `packages/connectors/{hive,sendgrid,instagram,x,linkedin,csv,gsc,posthog}/` · `infra/fixtures/` · `docs/{adr,slices,runbooks,providers}/`.

### 2.2 Canonical Entity Hierarchy & Unified Stage Model

```text
organization
 └─ program (timezone [IANA], optional series_key, labor_rate, privacy_mode, decision_blind)
     ├─ program_stage (single canonical stage spec; see below)
     ├─ campaign (optional cross-bucket push tag, e.g., deadline_week)
     └─ source_bucket (rollup parent; 1 universal default link + SVG/PNG QR)
         └─ placement_ref (universal or typed child sub-link; optional angle, format)
             ├─ short_binding (optional; host_id + global-unique code/alias; schedule)
             └─ origin_endpoint_id (optional; origin /r/<ref> pattern)
```

- **`Unattributed` is never a `source_bucket` or linkable row.** It is strictly the computed residual of conversions with zero bound touches.
- **One `program_stage` spec replaces four competing enums:** `key`, `label`, `order`, `is_terminal`, `is_reversible`, `funnel_eligible`, `counts_as_conversion`, `repeat_policy` (`once_per_program` vs `repeatable`), `decision_blind`, `has_section_progress`. Contact-lead pipelines (`interested`, `rsvpd`) and partner pipelines (`identified → contacted → kit_sent → live → converted`) are scoped to `lead_kind`, never mixed with conversion stages.
- **Repeat conversions supported natively:** `conversion` uniqueness is `(org_id, program_id, subject_id, stage_key, occurrence_key)`. `once_per_program` uses `occurrence_key = 'default'` (resubmission after withdrawal does not recount); `repeatable` uses order/RSVP/session ID.
- **Generic identity & click columns:** `subject` is unique on `(org_id, identity_namespace, external_subject_id)`. `rollup_daily` stores `edge_clicks` and `origin_arrivals` (never "Hive arrivals") plus `click_origin`.
- **Global-per-host short codes:** `short_binding` enforces `UNIQUE (host_id, canonical_code)` and `UNIQUE (host_id, alias)` globally across tenants on shared hosts. Edge resolves `org_id` *from* the lookup—never before. Direct origin codes are unique per `(org_id, origin_endpoint_id, canonical_code)`. Splitting `placement_ref` from `short_binding` lets one logical placement hold both a wrapped URL and a direct URL.

### 2.3 Unified Ingest Contract & Connector Capabilities

One envelope (`POST /v1/ingest/events`, max 500 events/batch, per-event `accepted`/`duplicate`/`rejected`, Bearer ingest-only key, `X-Timestamp` ±5 min, `X-Signature: v1=HMAC_SHA256(secret, ts + "." + raw_body)`):

- **Core event types (versioned after Phase 0):** `arrival`, `touch.bound`, `account.created`, `stage.entered`, `stage.reverted`, `stage.progress` (`furthest_section`, `completed_sections_count`, `last_active_at`—never answers), `reminder.assigned` (holdout arm), `subject.deleted`, `daily.totals` (reconciliation + aggregate-only validation errors).
- **Non-SDK origins (CSV, snippet, Segment-style `track`, webhooks):** Inline `ref` on `stage.entered` is **normalized at ingest into the exact same `touch` + `conversion` rows**—zero tenant-type branching in the attribution engine.
- **`conversion-sdk` capability manifest** (each adapter declares booleans; UI/routes gate honestly): `supports_origin_arrivals`, `supports_cookie_binding`, `supports_stage_progress`, `supports_incomplete_pii_lookup`, `supports_reminder_execution`, `supports_decision_blindness`, `supports_opt_out`, `supports_erasure_webhook`.
- **Stateless/SaaS origins:** Do not require a relational outbox; direct HTTPS ingest, site snippet (`?ref=` cookie + thank-you report), CSV upload, hosted signup form (contact leads), and form adapters (hidden `ref` field) all feed the same contract.
- **Registry snapshot (`GET /v1/registry/<program_key>`):** Signed (ETag, ~60s pull or refresh-on-read) containing `active` refs, bounded `retired` tombstones, aliases, destination paths, `program_state`, and **edge Ed25519 public verifier keys (`kid`)**. Origins retain last good copy indefinitely if core is unreachable.

### 2.4 Core Navigation & Leads Model

**Exact top-level navigation:** **`Links` · `Stalled Apps` · `Overview` · `Learnings` · `Settings`** (no Chat, Inbox, or extraneous ops tabs).

| Tab | Role |
|---|---|
| **`Links`** (primary) | Program tabs (e.g., `Cal Hacks 14.0`, `AI Hackathon 2027`), optional `campaign` push filter, big source buckets with 1 universal link + SVG/PNG QR + optional typed child sub-links (`angle`/`format` tags on single-creative sub-links only), inline copy explaining click origin, cost preset editor. |
| **`Stalled Apps`** (`/incomplete`) | Funnel drop-off bar, `furthest_section`, `completed_sections`, `last_active_at`, filters (`stage`, `idle > Xh`), role-gated on-demand PII export/reminder (§6.3). If tenant lacks `supports_stage_progress` / `supports_incomplete_pii_lookup`, renders honest capability-gated notice (preset may tailor sub-label while preserving tab slot). |
| **`Overview`** | Pace vs goal, deterministic headline sentence (incl. off-season state), First vs Last Touch side by side, Unattributed & tracked coverage, Data Health failing checks (no fake health score), Cost Presets summary. |
| **`Learnings`** | Cycle close playbook, sealed rollups (excl. `linkedin_api`), cross-cycle retention & referral quality, experiments/alerts (Phases 3–4). |
| **`Settings`** | Connections (table + live worker check + status: `Healthy`/`Delayed`/`Needs reconnecting`/`Limited by platform`), team/RBAC/review-window mutex, privacy mode (`M0`/`M1`/`M2`), destination allowlist, branding, cost defaults. |

**Leads (3 unmerged populations):** (1) **Contact leads** (opted-in form/RSVP: name, email, consent; field-encrypted, export/sync only—we never send). (2) **Subjects/Applicants** (pseudonymous `subject_id`, bound refs, stage history; transient operational email *only* via gated `Stalled Apps` endpoint). (3) **Partners** (org name, business contact, placements). Never merge contact leads and applicants per person (report aggregate interest-list → account → submit funnel instead).

### 2.5 Locked Visual Grammar (Dark Hairline Minimalism)

- **Palette & surfaces:** `#0e0e0e` canvas, `#141414` rail/surface, `#1c1c1c` hover/active, `1px solid rgba(255,255,255,0.08)` hairlines. Zero drop shadows, zero rounded card boxes around tables, zero gradients/orbs/sparkles/AI homepage.
- **Typography:** Clean sans labels, right-aligned `tabular-nums` for all metrics/rates/currency, muted monospace for slugs/short links/timestamps.
- **No pill farms:** Status/exception markers (`Measured`, `Reported`, `Estimated`, `Stale`, `Small sample`, `Model-sensitive`, `Degraded ref`) render as plain muted semantic text or one subtle dot—never filled pills. One exception marker per number; click opens provenance/definition/origin/freshness.
- **Tables & inspector:** One compact single-row control bar, 6–8 high-signal columns max. Row click opens a flat right-hand inspector drawer (QR preview, funnel, First vs Last cost math, provenance).
- **Charts:** Flat full-width, `rgba(255,255,255,0.06)` gridlines, `1.5–2px` crisp lines, muted consistent channel colors, crosshair hover, no area fills or decorative animations. Shared days-to-deadline axis on cycle charts.
- **Hard accessibility & scan gates:** All text, muted labels, and focus rings must numerically pass **WCAG 2.2 AA** (≥4.5:1 normal text, ≥3:1 large text/UI controls on `#0e0e0e`/`#141414`). **QR previews inside dark drawers MUST render on solid `#FFFFFF` with a full 4-module white quiet zone.** S4 delivers **two layout/density refinements** within this locked grammar using ugly data (3-click campaign, 60-char name, stale connector, 4 conversions, uncosted row, mixed-origin bucket), approved by Edward from phone + desktop screenshots.

---

## 3. Attribution & Signed-Click-Ref Wire Specification

### 3.1 External Refs vs. Internal Signed Click Values

- **External placement ref:** 6 random Crockford Base32 chars + 1 check char from the same 32-char QR-alphanumeric-safe alphabet (`~` and `=` excluded), case-insensitive (e.g., `7K3QXMH`; ~1B values). **QR codes ALWAYS encode only the uppercase canonical short URL (`HTTPS://GO.<HOST>/7K3QXMH`)**—never aliases, UTMs, or click signatures. Reserved `go.` names: `admin`, `api`, `health`, `privacy`, `terms`, `.well-known`, `robots.txt`, `favicon.ico`.
- **Internal wire format (`.` separator reserved):** `<ref>.<v1_click_payload>` appended **on redirect**, never on print.

| `ref_integrity` | Minted by | Algorithm & Key Custody | What it protects |
|---|---|---|---|
| **`signed_click`** (default wrapped) | Edge Worker | **Compact Ed25519** (`v`, `kid`, `ref`, `cid`, `ts`, `via?`, `org_hint?`) signed by edge private key; origins/core hold **public verifier only** via registry snapshot. | Prevents client tampering *and* prevents an untrusted origin from forging edge clicks. URL carries signature only after 302 (QR stays 25×25!). |
| **`origin_signed`** (default direct) | Conversion origin | Truncated **HMAC-SHA256** (`v`, `kid`, `ref`, `cid`, `ts`, `via?`) with origin's dedicated signing key (separate from cookie secret). | Prevents client tampering across URL/cookie/login hops. *Honest limit:* does not defend against a malicious origin operator itself. |
| **`registry_bare`** (degraded fallback) | Static link / snippet / outage | Bare 7-char placement ref validated against registry snapshot. | Preserves attribution when signing/edge is unavailable; flagged degraded in UI & Data Health. |
| **`utm_only`** | Unregistered hand-built link | Standard `utm_*` params (no ref). | Credited to explicit `Unregistered link` row; Links UI offers promotion to real placement. |

- **Signature TTL = 60 days** (matches cookie/max attribution window; shorter TTL breaks next-day "Open in browser" and email previews). Replay/forwarding blast radius is handled by `cid`:
  - **`cid` & `click` vs `shared`:** Random per-click nonce `cid`. First distinct `subject_id` binding a `cid` writes `touch_kind = 'click'`; later distinct `subject_id`s binding the same `cid` write `touch_kind = 'shared'` (earlier binding never rewritten; same subject idempotent). Both credit the placement unless reward policy restricts `shared`.
- **Revocation vs `unknown_new`:** Check **explicit `retired` tombstones first → reject immediately** (no cookie, no credit, even with valid signature). If signature valid and ref absent from stale snapshot → accept provisionally as `unknown_new`/`unverified` and resolve authoritatively at ingest. Invalid signature/check-char → reject (`invalid_ref` counter only).
- **Precedence & `nurture` protection:** `touch` stores chronological `first` and `last` slots (plus post-login touches), keeping **`last_acquisition` separate from `nurture` touches** so a reminder email to a returning signed-out visitor cannot erase their acquisition last touch. Any credit row using `registry_bare`/`utm_only` displays `Degraded integrity` + a `Signed-only` filter toggle.
- **Exact `via` relay (e.g., marketing site → origin):** Marketing site preserves upstream `?ref=` in its own first-party cookie (server/edge `Set-Cookie` preferred; script fallback risks Safari 7-day cap `[test]`) and appends `?via=<parent_signed_or_ref>` onto outbound origin links. One parent only (earliest, no chains). Origin records `touch_kind = 'relay'` on the site button; credit goes to the parent (site earns credit only when no parent exists).

### 3.2 Two Link Forms & Zero-Double-Hop Flow

| Default Form | Pre-selected for | Click counted at |
|---|---|---|
| **Wrapped (`go.<host>/<code>`)** | QR/print, bio/link-in-bio, **email blasts** (outage isolation!), evergreen/season-retargeted links, spoken aliases, non-origin targets, sponsor/paid audit placements | Edge (`edge_clicks`, `Measured`), independent of origin |
| **Direct (`<origin>/r/<code>`)** | Ordinary digital links on origin (website buttons, story stickers, Discord/Slack, X/LinkedIn posts) where extra hop adds no value | Origin (`origin_arrivals`, `Measured`) |

```text
WRAPPED (single hop, NO /r/ hop)
 1 Edge         check char → KV lookup (host, code) + program_state:<id> → scheduled URL
                → exact-match allowlist → classify traffic → mint signed_click (Ed25519 + cid)
                → async enqueue edge_click (cid) → 302 Cache-Control: no-store, Referrer-Policy: no-referrer
                → <origin_landing>?ref=<code>.<signed_click>   (no cookie set at edge)
 2 Origin MW    global landing middleware (NOT /r/) parses ?ref=, verifies edge pubkey,
                checks retired vs unknown_new, skips arrival log (already counted!),
                sets __Host- cookie [M2], keeps ?ref= until bind (no-store, Vary hygiene)

DIRECT (canonical on-origin)
 1 Origin /r/   check char → local registry (retired/known/unknown_new) → log origin_arrival (cid)
                → mint origin_signed (HMAC + cid) → set __Host- cookie [M2]
                → 302 allowlisted same-origin path ?ref=<code>.<origin_signed>
                (no-store, no-referrer, noindex, frame-ancestors 'none'; error falls through to /apply)

BOTH → LOGIN & BIND
 3 Login        307 → /login?next=<strictly URL-encoded landing+ref> (round-trip tested!)
                Pending refs copied into server-side login state (OAuth state / email code record) [M1+]
 4 Bind         First authenticated request (signup/login/returning/already-signed-in):
                gather candidates (URL/next + login state + cookie) → idempotent write
                (subject, cid/ref, arrived_at) + touch.bound in same tx (or outbox)
                → record carried_by (url | login_state | cookie) → strip URL ref & clear cookie
```

- **Cookie spec (`M2`):** `__Host-<ns>_ref; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=5184000` (60d), server-set only (Middleware/Route Handler—never RSC render), HMAC-signed with origin cookie secret, holds only `{first, last, last_acq}` refs + `cid` + timestamps (no user ID), cleared on bind/logout/delete, flaggable `on | consent_gated | off`. **Never allocate anonymous server sessions for bot hits.** Prefetch filtering carefully avoids dropping mobile webviews lacking `Sec-Fetch-*`.
- **Carry hits:** Navigating internally or via "Open in browser" with `?ref=` runs cookie logic without adding a headline arrival (`carry: true`).
- **Shared traffic classifier (`packages/traffic`):** Runs identically at edge and origin. Classes: `human`, `prefetch`, `bot`, `internal` (excluded by default, never deleted). Uses UA + timing + network (never network alone); iCloud Private Relay & VPN exits allowlisted. **IP used in memory only, never stored.** Uniques = daily-salted estimate (error measured via 30-phone campus-NAT test; never rank flyers on uniques).
- **Atomic season flip & 60s kill switch:** Changing program state (`pre_open → open → closed → weekend → gallery`) updates **one `program_state:<program_id>` KV key** (never rewrites hundreds of link keys). Dead/mistyped `go.` links show a branded fallback page, never a bare 404.
- **Honest limits & mixed-origin buckets:** Phone-scan→laptop-apply, closed in-app browser→typed URL, cleared cookies, and cross-site POST OAuth (`form_post`, e.g., Apple Sign-In dropping `SameSite=Lax` `[test]`) are disclosed beside phone-heavy channels. **Never sum `edge_clicks` + `origin_arrivals` + unmeasurable posts into one CPC:** mixed buckets show `click_origin = 'mixed'`, expand to labeled sub-rows, and compute rates per origin.

### 3.3 QR Encoding Rules (Offline Flyers / Slides)

For 35-char uppercase `HTTPS://GO.HACKBERKELEY.ORG/7K3QXMH` (direct 39-char URL forces 29×29 at M `[checked]`): **M** = V2 25×25 (cap 38, indoor default) · **Q** = V3 29×29 (cap 47, outdoor/scuffed) · **H** = V3 29×29 (cap 35, center logo, zero headroom). Pick smallest fitting version, ≥2 cm handheld (or 1/10 scan distance), **solid white 4-module quiet zone**, printed ref underneath, SVG/PNG export blocked unless CI automated decode passes. Core ships single-bucket SVG/PNG; bulk 40-code WASM PDF sheets & volunteer phone mode are optional Phase 3+ plugins.

---

## 4. `B0` Bootstrap Gate, Phases & Parallel Lanes

**Hard rule: zero parallel coding lanes until `B0` merges green and Antigravity Helium XHigh clears all P0/P1 findings.**

### 4.1 `B0` Bootstrap Slice (Single Owner, Non-Fast `ultracode`/Max)

1. Canonical reconciled spec committed (`MEGAPLAN_FINAL_GEMINI.md` → `docs/adr/` baseline).
2. Frozen core entity, `program_stage` (with `repeat_policy`), `source_bucket`/`placement_ref`/`short_binding`, `connector-sdk` capability manifest, and `packages/conversion-sdk/` contracts.
3. Frozen **signed-click-ref wire spec + shared test vectors** (`signed_click` Ed25519, `origin_signed` HMAC, `registry_bare`, `utm_only`, `retired` vs `unknown_new`, `cid` `click`/`shared`, `via` relay, `nurture` vs `last_acquisition`, zero-double-hop).
4. Core tenancy/provenance baseline: `SET LOCAL` transaction helper, `app_web`/`app_worker`/`migrator` role split, global-per-host uniqueness, `provenance` + `delete_by` mixins, monthly partitioned `event` + `event_dedupe`, `cost_entry` supersession scope.
5. Locked semantic/honesty enums (`measurement_basis`, `click_origin`, `ref_integrity`, `cost_status` with `—`, `attribution_view`, split warmth ladders, WCAG + QR quiet-zone tokens).
6. **Dual-tenant golden fixtures (day 1 generalizability):** (a) Hackathon/Hive-like preset tenant, (b) non-Hive tenant (no `/r/`, no draft autosave, no decision-blindness firewall, repeat conversions / CSV-only)—covering every edge case above plus `linkedin_api` vs `client_supplied`, withdrawal/resubmission, cross-cycle returning/referred, and `subject.deleted`.
7. **End-to-end walking skeleton in CI:** org/program/bucket/universal link in Postgres → KV mock → edge redirects with signed click ref (no double hop) → mock origin verifies pubkey, sets cookie, binds, emits `touch.bound` + `stage.entered` → core ingests/dedupes → computes 1 First/Last credit row → UI renders 1 dark-hairline row with provenance. Second CI pass asserts the non-Hive tenant runs cleanly with zero Hive/`Stalled Apps` leaks.
8. Scaffold `.claude/agents/` and `.claude/skills/` plus PR/nightly CI tiers.
*(Gate note: Only the generic `conversion-sdk` freezes in `B0`; `connectors/hive` auth/middleware code waits for the Phase 0 Hive repo read.)*

### 4.2 Streamlined Phases & Slices

| Phase | Target | Exit Gate |
|---|---|---|
| **0. Reality Spike** | Zero prod code: IG/LinkedIn exports first, Hive repo read, real-device matrix, X PPU test, CF SaaS/DNS, credits owner, privacy policy owner | §11.4 items answered; IG/LinkedIn exports archived |
| **`B0`. Bootstrap** | Canonical contracts, tenancy core, dual-tenant fixtures, walking skeleton | CI green + red-team P0/P1 clear (unlocks parallel lanes) |
| **1. Capture (`M0`)** | Universal links + SVG/PNG QR, `go.` edge + R2 recovery, `angle`/`format` tags, cost presets, dark hairline UI, IG/X/CSV snapshots, `calhacks.io` / bio presets | Outage + queue-recovery + fuzz + zero-double-hop + M0 clean + WCAG + QR decode + screenshot approval |
| **2. Close Loop (`M2`)** | `conversion-sdk` + Hive PR A/B, attribution engine, reconciliation, external `erasure_ledger`, SendGrid (no per-person opens), `Overview`, `Stalled Apps`, `M2` switch | ≤1% Hive diff (7d), ≥95% same-browser join, 3 layers alone pass, cookie-delete durable, canary clean, policy live, rollback tested |
| **3. Live Cycle (`M2`)** | Invite-only live non-Hive tenant, contact leads/partners, origin-executed reminders w/ holdout, alerts, content analysis, GSC, sponsor proof, referrals, `Learnings`/seal, LinkedIn API, optional bulk-flyer/volunteer plugins | ≥70% tracked/self-reported coverage, non-Hive tenant zero code change, retention clock-advance passes |
| **4. Causes (`M2`)** | Cluster-aware experiments, forecasts, runtime-firewalled AI/MCP, school penetration recap | A/A passes, 2 learnings reused, canary `linkedin_api` blocked from prompts/MCP |
| **5. Open SaaS** | Open signup, custom domains, managed KMS, quotas/billing, Meta/Google approvals, extra connectors (Luma/Discord/YouTube/TikTok), external pentest | Stranger builds org + link in 10 min; external security review passes |

**Post-`B0` Parallel Lanes** (`ultracode`, `/batch` / isolated worktrees; core slice IDs trimmed of old S8 bulk PDF & S33 phone mode):

| Lane | Sequence | Notes |
|---|---|---|
| **A — Platform & Vault** | S2 (Auth/RBAC/review-window mutex/audit) → S12 (Vault + `connector-sdk`) → S13 (IG), S14 (X), S24 (SendGrid) | Web-encrypt/worker-decrypt; IG/X non-blocking to core loop |
| **B — Edge & Recovery** | S5 (`go.` single-hop + Ed25519 + `program_state` + WAF) → S6 (push consumer, minute-sharded R2 DLQ/replay, caps) → S15/S16 (site relay, link-in-bio presets) | Queue-outage drill & fuzz in CI |
| **C — Interface** | S4 (locked dark hairline + 2 density refinements, WCAG/white QR) → S7 (`Links`: buckets, universal SVG/PNG QR, child sub-links, `angle`/`format`, cost presets w/ supersession) → S11/S25/S28 (`Overview`, Data Health) → S31 (`Stalled Apps` `/incomplete` + leads) | Screenshot gate for S4/S11/S25/S28 |
| **D — Math & Data** | S9 (Cost presets/actuals + LinkedIn CSV) → S21 (Pure `attribution` + versioned run swap) → S10/S22 (`metrics`, cohorts, warmth, mixed-origin guard) → S20 (Reconciliation) → S23 (External `erasure_ledger` + retention) | Matches hand-worked golden fixtures |
| **E — SDK & Adapter** | S18 (Generic `conversion-sdk` + simulator) → S17 (adapter PR A, *after Phase 0 repo read*) → S19 (adapter PR B) → S29 (**M2 production switch** + canary + rollback) | Critical path: `B0` → S6 → S18 → S19 → S29 (+ policy) |

**Deferred optional plugins (Phase 3+):** S8b (40-code bulk WASM PDF sheets), S33 (volunteer phone mode/field map), S30 (live invite-only non-Hive tenant), S32 (reminders PR C), S34 (alerts), S35 (content analysis), S36 (GSC), S37 (sponsor proof), S38 (referrals PR D), S39 (`Learnings`/seal), S40 (LinkedIn API), S41–S45 (Phase 4), S46–S49 (Phase 5).

*(Minimum-viable fallback if an event opens early: ship `B0`, S5, S6, S18, S17, S19, S23, S29—data capture first, dashboards second.)*

---

## 5. Simple Deployment Path, Infrastructure & Cost Model

### 5.1 One Default Path (Zero Vendor Maze)

1. **Stage 0 — Local Dev / CI ($0):** Docker Compose, local Postgres, Wrangler/Miniflare edge mocks, `conversion-sdk` simulator, synthetic fixtures.
2. **Stage 1 — Production Pilot (Hybrid Minimal Stack):**
   - **Edge:** **Cloudflare Workers Paid ($5/mo cash)** — 10M req, 30M CPU ms, 1M KV writes / 10M reads, **1M Queue ops, 4–14d retention**, R2 free tier (10 GB, 1M Class A, 10M Class B, $0 egress; note overage rises $0.015 → $0.0185/GB-mo Jan 1, 2027 `[checked]`), **100 free Cloudflare for SaaS custom hostnames**, free WAF rate limits. No hard daily shutoffs.
   - **Web/API:** **Azure Container Apps (ACA) Consumption** — single portable Docker image (Next.js + Hono, no separate SWA/Pages split), 0.5 vCPU / 1 GiB. `minReplicas: 0` off-season/pilot ($0), toggle `minReplicas: 1` during launch/deadline/review weeks (~$10.04 net–$11.83 raw/mo).
   - **Worker:** **ACA Job** (separate identity & decrypt secrets), **5-min cron**, `runOnce` drain against Graphile Worker (`graphile_worker` schema outside tenant RLS). *$0 inside free grant or ~$1.30–$2.59/mo raw.* **(Never 1-min cron:** ACA bills active vCPU 8× idle—a 1-min job costs ~$9.72/mo raw!)
   - **Database:** **Azure Database for PostgreSQL Flexible Server — Burstable `B1ms`** (1 vCore, 2 GiB, **32 GB SSD** [cannot shrink], **HA disabled**). $0 for 12 mo on eligible Free/Students grant, else ~$16–$19/mo.
     - **`B1ms` pool cap (NO built-in PgBouncer on Burstable!):** Hard ceiling 50 total / ~35 user connections. Enforce: `web` max 5–8 conn/rep (max 2 rep = 16) + `worker` Job 3–5 conn (conc 1–2 = 10) + migrator 1 = **peak 27 < 35 user conns** (8 ops headroom).
   - **Queue delivery:** **Worker push consumer** (`max_batch_size: 100`, `max_batch_timeout: 30s`, `max_concurrency: 1–2`, jittered backoff, DLQ → **minute-sharded NDJSON in R2** w/ replay watermark & `quarantine/` prefix). Zero empty-poll waste, zero thundering herd. *(HTTP pull alternative only at ≥5-min cadence after verifying empty-pull billing.)*
   - **External `erasure_ledger`:** Dedicated **Azure Blob Storage** account/container (Hot LRS, versioned, append-protected, keyed hashes only) *or* separate R2 bucket — **outside** primary Postgres backup domain.
   - **Registry & telemetry:** **`ghcr.io` private ($0; calendar-tracked PAT rotation)** · **Azure Monitor Log Analytics capped at 100 MB/day** (inside 5 GB/mo free grant; zero PII logged) · optional **Azure Key Vault Standard** ($0 base, startup-cached secrets, no HSM).
   - **Staging:** Local CI Postgres or **Neon Free** (synthetic fixtures, **no polling worker**).
3. **Portable exit path (post-credits):** Same Docker image + vanilla Postgres + R2/S3 runs on a small VPS (Docker Compose + Caddy) or Fly.io/Neon for **~$10–$15/mo total cash** in hours.

| Tier | Cash / mo | Azure Credit Burn / mo | Total List Value / mo |
|---|---|---|---|
| **Local Dev / CI** | **$0** | **$0** | **$0** |
| **Pilot / Off-season (`minReplicas: 0`)** | **$5.00** (CF) | **$16–$22** ($0 w/ 12-mo PG promo) | **$21–$27** (~$250–$325/yr) |
| **Peak / Review (`minReplicas: 1`)** | **$5.00** (CF) | **$27–$34** ($10–$15 w/ PG promo) | **$32–$39** (~$385–$470/yr if warm all yr) |
| **Zero-credit portable VPS exit** | **~$10–$15** | **$0** | **~$10–$15** |
| *Avoided Azure overkill anti-pattern* | *$5* | *~$458–$1,175+* | *GP HA PG + NAT GW + PEs + Service Bus + ACR + oversized ACA* |

### 5.2 Deferred Upgrades & Credits Governance

- **Deferred until objective trigger:** GP `D2s_v3` + built-in PgBouncer (+$120–$135/mo; trigger: sustained >70% of 35 user conns or >3 replicas—try sidecar PgBouncer first) · Zone-Redundant HA (~2× DB; trigger: paid external SLA) · Always-on worker (~$10–$12/mo; trigger: <60s latency/`LISTEN` need) · ACR ($5–$20/mo) · Service Bus ($10–$677/mo) · NAT GW ($32.85/mo+) / Private Endpoints ($7.30/mo ea+) / VNet · AKS/Front Door/Redis/Datadog/HSM · CF Pro+/Bot Mgmt · D1 · Dedicated staging `B1ms`. Paid connector APIs (X, LinkedIn, AI, high-volume SendGrid) require explicit enablement.
- **Credits governance (one checklist, one runbook, one budget alert):** Prefer an **org-controlled** Azure subscription. Microsoft Founders Hub / Sponsorship credits tie to a dedicated new subscription, are non-transferable, expire without manual extension, and auto-convert to PAYG `[checked]`. If a friend's startup sponsorship is used, **restrict it to synthetic workloads** unless data-controller/ToS approval, budget alerts (50/80/100% of ~$30–$40/mo), expiry calendar, month-11 Free-promo cliff check, and exit owner are documented.
- **Top rejected free-tier/cloud traps (guardrails baked into runbook):** Render Free PG (30d expiry → deletion) · Render Free Web (15-min sleep, 50–60s cold start) · Supabase Free (7d pause, no backups) · Neon Free w/ polling (182.5 > 100 CU-hr/mo dies in ~16.7d) · CF Workers Free (midnight-UTC hard blackouts) · CF KV writes (10× read cost → isolate `program_state`) · CF SaaS stale `pending` hostnames (auto-reap!) · CF unmetered overages (free WAF + alerts) · Unsharded R2 fallback (minute-shard!) · Azure App Service `F1` (60 CPU min/day, no SSL) · PG stopped storage still bills · Log Analytics uncapped (~$2.30/GB) · CF proxy caching `no-store` PII/cookie routes (explicit Bypass Cache rules!).

---

## 6. Security, Multi-Tenancy, Privacy & Retention

### 6.1 Secrets & Multi-Tenant Isolation

- **Vault:** Per-credential AES-256-GCM key bound to `(org_id, provider, version)`. Key ring + re-wrap rotation drill ships with S12. **Web encrypts, worker decrypts** (stops credential *exfiltration* from compromised `web`; does *not* stop malicious overwrite—mitigated by admin step-up auth + rotation audit logs). UI shows last 4 chars only; API never returns secrets. Managed KMS gates Phase 5 open signup.
- **Isolation:** Every tenant table has `org_id`, composite FKs, and forced RLS. Roles: `migrator` (owns schema) vs `app_web` / `app_worker` (`NOSUPERUSER NOBYPASSRLS`). **Explicit `SET LOCAL` transaction wrapper** on every tenant query; cross-tenant jobs loop org-by-org. `graphile_worker` schema isolated without tenant RLS. Generated isolation tests cover pooled connections, jobs, exports, caches, and every new monthly partition before writes.
- **Per-tenant fairness (Phase 1):** Rate limits, payload caps, separate heavy queues (imports/PDFs) so noisy uploads cannot starve click ingest.

### 6.2 RBAC Matrix & Threats

| Capability | Owner | Admin | Marketer | Analyst | Outreach PII | Reviewer (blind) | Volunteer | Partner |
|---|---|---|---|---|---|---|---|---|
| Funnel / attribution / costs | ✓ | ✓ | ✓ | ✓ | Aggregate | **NONE** | – | Own placements (agg) |
| Links / campaigns / costs edit | ✓ | ✓ | ✓ | – | – | – | Confirm assigned | – |
| Contact leads view/export | ✓ | ✓ | If granted | – | – | – | – | – |
| `Stalled Apps` transient PII | ✓ | ✓ | If granted | – | ✓ *(window lock!)* | **MUTEX BLOCK** | – | – |
| Connections / secrets / allowlist / privacy | ✓ | ✓ | – | – | – | – | – | – |
| Delete org / transfer ownership | ✓ | – | – | – | – | – | – | – |

- **Key threat controls:** Forged/replayed ingest (HMAC ±5 min + partitioned `event_dedupe`) · Fabricated public ref links (registry check + check char + unknown-ref rate limits + rank on conversions, not clicks; `signed_click` Ed25519 blocks untrusted-origin forging) · Cookie stuffing (`SameSite=Lax`, top-level only, `frame-ancestors 'none'`, rewards tied to submissions) · Open redirect / phishing (URL API parse, `https` only, no userinfo, default port, exact punycode host allowlist, admin domain approval, no `next` redirect on `go.`) · Shared-domain abuse (outside tenants never share `go.hackberkeley.org`; default shared domain adds quotas + takedown SLA) · OAuth hijack (single-use `state` bound to user+org, exact callbacks) · SSRF (private IP block + DNS re-check) · CSV formula injection (escape cells) · Prompt injection (data only, zero tools) · Passkeys (canonical login origin only) · Self-referral (block own account, cap rewards).

### 6.3 `Stalled Apps` (`/incomplete`) & Decision-Blindness Contract

- **No persistent applicant emails in Waggle DB.** Waggle calls an authenticated origin `/incomplete` endpoint on demand (`Cache-Control: no-store`, Cloudflare Bypass Cache rule).
- **Origin enforces server-side:** (1) every returned record is currently `incomplete`, (2) caller holds `outreach_pii` role, (3) **review-window mutual-exclusion lock is inactive**. Never pass raw `subject_id[]` oracle lists from Waggle; never pass Waggle marketing source filters to Hive (preserves decision-blindness!).
- **Hard guardrails:** Zero essays, resumes, demographics, or reviewer scores; **zero per-person email-open tracking** (aggregate batch delivery status only); exports audited (`actor`, `filter`, `count`), watermarked, rate-limited, capped, formula-safe. **Honest limits:** Waggle acts as a **transient PII processor** (disclosed in privacy policy), and downloaded CSVs cannot be recalled from laptops (mitigated by pre-review cutoff policy until origin-executed reminders ship); mutual exclusion is operational role+time-window enforcement, not cryptographic defense against second accounts.
- **Decision-blindness firewall (generic, used as Hive admissions firewall):** Marketing tables live in their own schema; support/admin roles lack access; CI enumerates every reviewer endpoint/DTO/PDF/export asserting zero marketing fields; canary subject verified across all surfaces + Sentry.

### 6.4 Privacy Modes, Retention, Erasure & Suppression

- **Modes (flag per program, zero rebuild):** **`M0`** aggregate only (no cookie, no binding) · **`M1`** URL + login state binding (no cookie) · **`M2` (target)** full affiliate + first-party cookie (`on` or `consent_gated` for non-US/GPC if required). Under-18 tenant audiences stay in `M0` pending counsel (Cal Hacks is 18+ `[checked]`).
- **Retention:** Raw IP **never stored** (memory-only classifier + daily-salted uniques) · Ref cookie 60d / until bind or logout · Login-state refs until login expires · Failed webhooks **0s** · Redacted raw payloads 30d · Edge clicks & origin arrivals 13 mo · Subject linkage & per-subject events: program end + 24 mo *(with versioned `subject_id` HMAC continuity & pre-purge cycle-pair rollups disclosed in policy!)* · Contact leads: withdrawal or 24 mo inactive · `linkedin_api`: §7 · Aggregates & `client_supplied`: indefinite.
- **Deletion (`subject.deleted`, 30-day SLA):** (1) Origin deletes touches + undelivered outbox, sends `subject.deleted` last. (2) Core deletes events, touches, conversions, credit, leads, assignments, and scrubs `event_dedupe` subject-derived keys. (3) Daily non-personal aggregates kept (disclosed). (4) Sealed cycles (`rollup_sealed`, excl. `linkedin_api`!) stay immutable. (5) **External `erasure_ledger`** (outside Postgres backup domain, keyed hashes only) replays after every DB restore before traffic opens.
- **Small numbers (`<10`):** Hide cells `<10` with deterministic secondary suppression **on fixed canonical tables only** (freeze filter combinations on public/sponsor recaps to block difference attacks). Disclosed as a hygiene floor, not formal differential privacy.
- **Counsel confirmation items:** legal entity, policy text & notice period, non-US/GPC consent, DPA/residency/billing for external orgs.

---

## 7. Provider Compliance & Connectors

**Depth rule:** Append-only daily snapshots (value, observed_at, provisional flag, `provenance`, `delete_by`). Missing = `Unavailable`, never `0`. `docs/providers/<name>.md` records check dates; connector slices cannot start on facts >30 days old.

| Provider | Phase | Key Compliance, Limits & Implementation Rules |
|---|---|---|
| **Instagram** | 1 | Professional acct linked to FB Page. **Facebook Login** (IG Login lacks story `link_clicks` & insights webhook `[checked]`). Scopes: `instagram_basic`, `instagram_manage_insights`, `pages_read_engagement` — **never request `ads_management`**; prefer direct Page role (test `ads_read` alone if BM-assigned `[test]`). History: **2-yr posts, 24-h stories, 90-d account series** `[checked]` (export immediately!). `story_insights` webhook + hourly poll. 48-h lag (provisional). Gaps: 100+ followers, <5-viewer story error, `impressions` retired post-2024-07-02 (use `views` `[checked]`). 60-d token / 90-d inactivity expiry. External orgs need Advanced Access + Business Verification + deletion callback + annual Data Use Checkup (Phase 5; start in Phase 3). |
| **X** | 1 | User-context OAuth 2.0 PKCE. **Every tenant connects its own X app** ($0.001 owned `/2/users/{id}/tweets` vs $0.005 lookup `[checked]`). **30-day private-metric wall** `[checked]`: daily refresh bounded by `start_time` (excl. RTs/replies), day-27 final, alert if >25d misses 2 syncs. Est. $1.80/mo @ 60 posts; prepaid + cycle limit + app budget stop. Phase 0 confirms PPU returns private metrics (else public + our clicks). `url_link_clicks` includes bots (`Reported`). |
| **SendGrid** | 2 | Separate edge Worker ingest endpoint (not `go.`). **Raw-body byte cap** before buffering. ECDSA over timestamp + raw bytes (10-min window `[test]`); failed sig = **401, store counter only**. Drop `email`, `ip`, query strings **in memory**. No `send_ref`, no `email.sent`. Unbounded text `sg_event_id` dedupe `[checked]`; keyed-hash `sg_message_id` (key destroyed 30d). **Click tracking OFF.** **Per-person open tracking banned** (aggregate batch status only; `sg_machine_open` flags Apple MPP). No PII in `custom_args`/`category` (string or array). Additive-only webhook setup (shared acct safe). |
| **LinkedIn** | CSV (1) / API (3) | **CSV first (`client_supplied`, indefinite, AI-eligible `[checked]`).** Community Management API optional upgrade (501(c)(3) "commercial use" risk; **one shot per app**; entity alignment; `rw_organization_admin` + `r_organization_social`; dev tier 500 app / 100 member calls/d, 12-mo deadline; v202601 sunsets 2027-01-15 `[checked]`; 60-d token). **Strict `delete_by` `[checked]`:** 1 yr Page admin/reporting, 6 mo org posts/metadata, 8 wk org profile, 48 h member activity (never import), 24 h member profile (never import). **No `linkedin_api` in `rollup_sealed`, AI prompts, or MCP** (enforced at runtime query layer!). Reject Metricool. |
| **PostHog** | 1 | Marketing site only (never conversion origin). `cookieless_mode: "always"`, `person_profiles: "never"`, URL scrubbing, daily totals copied in (1-yr free retention). Counts/bounce are `Reported`. |
| **Search Console** | 3 | Service account on verified property (no OAuth verification yet). Branded filter web-only (gen-AI view lacks query breakdown `[checked]`). Branded overlay = `Estimated`, zero per-person credit. |

**Per-post measurability:** Story link stickers (`Direct`), X/LinkedIn/email (`Direct` or `go.`) = `Measured`. **IG feed posts/reels share the bio link** = time-window `Estimated` only when sparse, otherwise `Not measurable`. Added analysis views (Phase 3): popular-but-useless, post-to-link caption matching, post half-life (≥30 clicks, excl. deadline week), creative patterns, days-to-deadline curve, tracked vs self-reported.

---

## 8. Metrics, Attribution Views, Warmth & Experiments

### 8.1 Cost Model, Presets & Honesty Enums

- **Cash** = money spent; **Loaded** = cash + volunteer hours × snapshotted `labor_rate` + in-kind. **Shared overhead** (design, swag, setup, hosting) tracked separately; channel views exclude it (stated), program totals include it.
- **Cost presets & supersession:** Editable defaults per `(program, source_bucket)` / named drop populate Loaded Cost out of the box (`cost_status = 'preset'`). Actual `cost_entry` rows declare a drop/period supersession scope and strictly replace presets (no double-counting, no silent proration over child links). **Uncosted = `—` (`Uncosted`), never `$0.00`.**
- **Locked enums:** `measurement_basis` (`measured | reported | estimated | unavailable`) · `click_origin` (`edge | origin | none | mixed`) · `ref_integrity` (`signed_click | origin_signed | registry_bare | utm_only`) · `cost_status` (`actual | preset | uncosted`) · `attribution_view` (`first | last`).
- **Attribution rules:** First known touch ("what brought them in") vs Last acquisition touch ("what got them to act") **always side by side; neither canonical for cost**. Differing ranks flag `model-sensitive`. Default window 30d (7d/60d options). `nurture` touches isolated from `last_acquisition` and judged by holdout. Linear, 40/20/40, and 7d time-decay sit in comparison view (marked built on first+last pre-login paths). Opens/impressions never earn credit. **Versioned runs:** advisory lock per `(org_id, program_id)` + new `attribution_run_id` + atomic `current_run_id` pointer swap (never in-place edits; credit sums to **exactly 1** per conversion; `Unattributed` is a real row with `touch_id = null`). ML attribution locked below 300 outcomes & 20% multi-touch. Associations ≠ causes.

### 8.2 Cohort Outcomes, Measurement Health & Marketing Glossary

**Cohort rule:** Group by entry day into earlier stage; read at fixed horizon (**D+7** live, **"by deadline"** closed). Exclude immature cohorts. Never show period ratios (>100% in deadline week). `<30` conversions → counts + 95% intervals, **no rankings**.

- **Funnel outcomes:** `click_to_account` (accounts ÷ human clicks, lower bound) · `start_rate` (started ÷ accounts) · `completion_rate` (submitted ÷ started) · `section_reach` (section *n* ÷ started) · `accept_rate` (accepted ÷ submitted; **audience fit only, never marketing performance or sliced by school/building!**) · `confirm_rate` (confirmed ÷ accepted) · `show_rate` (checked_in ÷ confirmed) · **North star:** loaded cost incl. overhead ÷ checked-in attendees.
- **Data Health metrics (show failing checks, never a score):** `tracked_coverage` (bound submissions ÷ origin total; >1% reconciliation diff warns, >5% hides rankings) · `layer_breakdown` (`url` vs `login_state` vs `cookie` only) · `edge_to_arrival_ratio` · `unknown_ref_rate` · `unregistered_share` (`utm_only`) · `degraded_integrity_share` · `shared_click_share`.

| Acronym | Formula / Rule | Acronym | Formula / Rule |
|---|---|---|---|
| **CPM** | cost ÷ impressions × 1,000 (*"per 1,000 views"* on IG) | **CVR** | stage ÷ prior stage, by cohort, w/ counts |
| **CPC** | cost ÷ human clicks (origin labeled; `Unavailable` if none) | **Bounce** | PostHog site-only (`Reported`); links use `click_to_account` |
| **PPC** | Buying-model tag (not a metric) | **CAC** | loaded cost ÷ **first-time** attendees (excl. overhead per channel) |
| **CPL** | cost ÷ new leads (contacts vs new accounts split; returning = reactivated) | **LTV** | future attendances × value (return rate until 2–3 cycles) |
| **CPA** | cost ÷ named action (default: submitted) | **ROI** | (value − loaded cost) ÷ loaded cost (off until value set) |
| **CPI** | Hidden (no app) | **ROAS** | attributed revenue ÷ ad spend (paid/sponsor only) |
| **CPV / CPE** | cost ÷ video views / engagements (within 1 platform) | **AOV** | sponsor revenue ÷ sponsor deals (sponsor recap only) |
| **Reach / Freq** | Never sum Reach across days/channels; Freq = imp ÷ reach | **CTR** | clicks ÷ impressions (platform vs ours separate) |

*(Custom weights like 1.5× first-timer = **mission value**, never dollars. Worked sanity check: $120 cash + 6h×$20 = $240 loaded; 400 scans → 90 started → 48 submitted → 22 accepted → 18 confirmed → 14 attended ⇒ CPC $0.30/$0.60, CPA $2.50/$5.00, cost/attendee $8.57/$17.14, completion 53%, submit→attend 29% [95% CI 18–43%, wider due to friend/club clustering]. Self-report shown beside, never added.)*

### 8.3 Warmth Ladders, Creative Tags, Cross-Cycle & Experiments

- **Deterministic warmth tiers (ban opaque 0–100 scores; NEVER merge populations):**
  - **Contact ladder:** **Warm** (opted in + clicked open-apps link or repeat visits) · **Cold** (opted in, zero clicks).
  - **Applicant/Subject ladder:** **Hot** (started + ≥2 completed sections, or program-configured progress threshold) · **Warm** (started <2 sections, or account w/ repeat link visit) · **Cold** (account, zero start/repeat click). Non-progress tenants omit section threshold via capability flag.
- **Creative tags (Phase 1 S7):** Optional `angle` (e.g., `prizes`, `founders`, `beginner-friendly`) and `format` on **single-creative child sub-links** (warn if applied to reused universal bucket link).
- **Cross-cycle retention & referral quality:** Requires versioned **`subject_id` HMAC continuity** across annual handovers (never break returning identity on secret rotation!) + `series_key` + `is_returning` + explicit `referrer_subject_id` / origin-program link. Pre-compute `series_cohort_membership` cycle-pair rollups before 24-mo purge runs; distinguish **new acquisition** vs **reactivated** vs **referred**.
- **Experiments (Phase 4):** Unit declared up front (person vs cluster). Pre-register hypothesis, 1 primary metric, MDE, stop date (no peeking). Individual power 5%→7% ≈ **2,200/arm**; cluster DE `1+(m−1)ρ` = **5×–21×** (m=200, ρ=0.02–0.10 `[checked]`). Few clusters → randomization inference. A/A + SRM + `gbstats` CI cross-check. **Same link form in all arms.** Holdouts ≤20%; final-deadline notice never withheld; nothing affecting admission randomized; capacity advice uses aggregate show rates only.
- **AI & MCP (Phase 4):** Code computes math; model cites facts (unbacked numbers rejected). Zero tools; prompt-injection inputs treated as data. **Runtime query-layer filter `provenance != 'linkedin_api'`** verified by canary integration test (not just build-time import check).

---

## 9. Verification & CI Gates

| Tier | Cadence / Budget | Contents |
|---|---|---|
| **PR** | Every push (≤12 min) | Types, lint, unit/property tests, shared wire-spec vectors, generated RLS isolation matrix, package boundaries, secret scan, migration up/down, QR CI decode |
| **Nightly** | `main` (≤45 min) | Full isolation (pools/jobs/partitions/exports/caches), **dual-tenant** E2E (direct + wrapped, Chromium + WebKit), visual diffs + WCAG AA contrast, retention clock-advance, golden-set parity, canary `linkedin_api` AI/MCP block |
| **Field** | Phase gates (human) | Real-device login matrix, real-printer QR scan test (indoor/outdoor/bad light/old phones), 30-phone NAT test, 10-min unaided usability |

**Must-pass tests:** `B0` dual-tenant walking skeleton · zero-double-hop + count-once + carry=0 · `retired` rejected vs `unknown_new` accepted · `cid` `click` vs `shared` · `nurture` preserves `last_acquisition` · allowlist fuzz (userinfo/backslash/homograph/subdomain/nested) · `/r/` never off-origin & error fallthrough · `M0` clean · outage drills (core down, queue→minute-sharded R2 replay w/ poison-pill quarantine, 24h unreachable) · `B1ms` peak <27/35 conns · vault web-cannot-decrypt + rotation + restore · 3 layers alone + delete-cookies durable · cookie set/clear/no-frame/tamper + `form_post` · firewall canary (incl. Sentry & `/incomplete` mutex) · SendGrid raw-cap/401/replay/no-PII/no-per-person-opens · external `erasure_ledger` restore replay · `linkedin_api` clock-advance purge incl. derived + excluded from `rollup_sealed` · attribution sum=1, reorder-invariant, atomic pointer swap · mode toggle `M2↔M1↔M0`.

**Merge rule:** PR green, nightly green, zero open P0/P1 red-team findings, review + red-team records attached, external/human gate cleared where required.

---

## 10. Orchestration Operating Model

**Autonomous approval:** Edward has approved **autonomous implementation of the tenant-agnostic core**. Do **not** prompt for routine coding, refactoring, or slice choices. Pause **only** for external blockers or irreversible risks: merges into Hive/`calhacks.io`, live privacy policy/email notices, production DNS/OAuth scopes, third-party credit PII custody, LinkedIn submission, or spend above cap.

| Role | Agent / Model | Responsibilities & Limits |
|---|---|---|
| **Approver** | Edward | External/irreversible gates, visual screenshot approval (`S4`/`S11`/`S25`/`S28`), policy, live prod/OAuth/spend |
| **Orchestrator** | Devin | Task packets, worktrees, independent clean-checkout verification, merges, hourly checkpoints. **Zero application code written by Devin.** |
| **Implementation** | **Opus 5.6 + `ultracode` + parallel lanes** | Default for all coding/tests/migrations in isolated worktrees. *(Fast mode is **unavailable on Opus 5.6**—runs standard speed even if enabled; never downgrade models just to get fast mode!)* |
| **Mechanical / latency-sensitive** | Fable 5.2 or Opus 5.5 + `fast` | Optional only where supported and strictly mechanical/well-scoped. |
| **Synthesis / review** | **Fable 5.2 + `ultracode` (non-fast / max)** | Knowledge briefs (dated provider docs), fresh-context code review, adjudication, phase-gate reports, ADR updates. Cannot dismiss a reproducing test. |
| **Red team** | **Antigravity Helium XHigh** | Independent cross-family attack (isolation, attribution, privacy, compliance, stats, redirects, firewall, design), blind to implementer/reviewer reasoning. Fallback marked "same-family red team". |
| **Tie-breaker (opt.)** | Astro 6.3 | `B0`/S0 envelope challenge, S1/S5/S12/S19 second red team, unresolved P0/P1 disputes. |

- **Usage posture:** **95% of each 5-hour Claude window** (supersedes 50%). **Holiday 2× Claude usage promotion through January 3, 2027:** treat effective budget as doubled through Jan 3; keep unblocked parallel lanes maximally and productively occupied (never idling needlessly, never bypassing `B0` or quality gates).
- **Claude Code tooling:** `ultracode` dynamic workflows & xhigh effort · `.claude/agents/` custom subagents & `.claude/skills/` reusable skills (created in `B0`) · `/batch` or explicit parallel git worktrees after `B0` · `/run`, `/verify`, `/run-skill-generator` (verify live app, not just unit tests!) · `/code-review`, `/debug`, `/loop`, `claude ultrareview` (cloud multi-agent review).
- **10-step slice loop:** Brief (Fable) → Packet + worktree (Devin) → Failing acceptance tests (Opus) → Implement to green PR tier (Opus) → Clean-checkout verify (Devin) → Blind parallel review (Fable + Antigravity) → Adjudicate (Fable; P0 blocks merge, P1 blocks gate, P2 logged) → Fix (2 failed rounds escalate to Edward) → Human gate if applicable → Squash-merge + flag deploy + monitor.
- **Hourly productivity checkpoint:** Recurring hourly orchestrator loop during active builds inspecting every lane's state, merged output, blockers, usage burn, and stall risk; restart/repurpose/replace idle lanes; message Edward only on meaningful milestones or exceptions.
- **Repo hygiene:** **Public pushing to `calhacksmarketing` is allowed** (privatization is *not* a blocker per latest ruling), under strict zero-secrets / zero-PII / zero-sensitive-fixture hygiene enforced by commit + CI secret scanning. Commit and push frequently.

---

## 11. Initial Preset & Adapter: Cal Hacks / Hive

*Everything below lives strictly in tenant config, presets, `packages/connectors/hive/`, and onboarding runbooks—never in core code.*

### 11.1 Cal Hacks Tenant Preset
- **Program tabs:** `Cal Hacks 14.0` (`series_key: calhacks_flagship`, 18+ `[checked]`, `labor_rate: $20/hr` placeholder, IANA `America/Los_Angeles`, `decision_blind: true`, `privacy_mode: M2` at launch). Additional tabs: `AI Hackathon 2027`, `Club Recruitment`.
- **Default source buckets:** `Campus Flyers (QR)` (`go.`), `Instagram Bio & Stories` (mixed: bio `go.`, story stickers direct/`go.`), `Email Blasts` (`go.`), `Club Partners`, `Discord & Community`, `LinkedIn`. (`Unattributed` rendered as computed residual, never a bucket!)
- **Hosts:** `go.hackberkeley.org` (dedicated, never shared with other tenants!) + `hive.hackberkeley.org` (direct `/r/<ref>`).
- **Stage preset (`once_per_program`):** `account.created` → `application.started` (`is_returning`) → `section_completed` (Profile, Short Essays, Resume, etc.—no answers!) → `application.submitted` → `withdrawn`/`resubmitted` → `accepted`/`deferred` → `confirmed`/`declined` → `checked_in` (walk-ins separate in show rate). Rejections & validation errors: daily totals only.
- **Stalled Apps preset:** Displays exact nav label `Stalled Apps`, enables `outreach_pii` mutually exclusive with admissions reviewers during review window.

### 11.2 Hive Adapter PRs (`packages/connectors/hive/` wraps `conversion-sdk`)
- **PR A (`S17`, M0):** `marketing` schema (`marketing_ref`, `marketing_outbox`, relay job), `/r/<ref>`, global landing middleware (verifies edge Ed25519 for `go.` clicks, skips arrival log), `?next=` strict encoding, emailed-code-first in embedded browsers, Sentry scrubbing of `next`/`ref`/`via` `[checked]`, `Referrer-Policy`, registry sync.
- **PR B (`S19`, M1/M2 flags):** `__Host-hv_ref` cookie, login-state pending refs, `marketing_touch`, atomic bind + outbox, funnel/section events, daily totals, optional randomized self-report (never merged into credit), opt-out, deletion cascade, on-demand `/incomplete` endpoint (enforces incomplete-only + role + review-window mutex), admissions firewall CI tests.
- **PR C (`S32`, Phase 3):** Origin-executed reminders with ≤20% holdout (final-deadline never withheld).
- **PR D (`S38`, Phase 3):** Opaque referral links (`referrer_subject_id`), firewalled from admissions, rewards on submissions.

### 11.3 `calhacks.io` Relay & Pre-Launch Privacy Checklist
- **`calhacks.io` PR (`S15`):** Replace bare Hive links `[checked]` with affiliate links (`?via=` relay + first-party cookie); replace Hack Month TinyURL `[checked]` with `go.`; cookieless PostHog w/ URL scrubbing; update `calhacks.io` privacy notice.
- **Pre-launch compliance checklist (gates `S29` production `M2` switch only—never architecture):**
  1. Hive privacy policy updated (first-party ref cookie, source linking, hosting providers, **transient `Stalled Apps` PII processing**, versioned continuity/cycle-pair rollups, non-personal aggregate retention). Current policy bars analytics/ad cookies & promises email notice `[checked]`.
  2. Notice email sent with owner-set notice period.
  3. Non-US / GPC consent decision (`on` vs `consent_gated` flag).
  4. Account-settings opt-out live (Hive PR B).
  5. `calhacks.io` notice covers ref cookie + cookieless PostHog.
  6. Production-config canary, firewall, `/incomplete` mutex, and external `erasure_ledger` restore tests pass.
- **14.0 timing anchor:** 13.0 deadlines were Sep 13/20. Target `M2` live 2 weeks before 14.0 apps open, notice ≥14 days earlier, rehearsed on an earlier Hive-run event.

### 11.4 Immediate Phase 0 External Actions (Parallel to Core `B0`)
1. **Do first (clock ticking):** Export **Instagram** (account series >90d lost daily; 2-yr posts recoverable `[checked]`) and **LinkedIn** (rolling 12 mo `[checked]`). X 13.0 private metrics already past 30d `[checked]`.
2. Hive repo read + owner named; revise `connectors/hive` contract against real code.
3. Real-device matrix: Google & emailed code × Safari/Chrome/IG/LinkedIn/X in-app browsers × iOS/Android + "Open in browser" + 8-day Safari re-check + `Set-Cookie` on 200 vs 302 + `?ref=` stripping + `form_post` OAuth.
4. X prepaid test (`non_public_metrics`/`organic_metrics` at $0.001 owned read).
5. Cloudflare zone/SaaS test (`go.hackberkeley.org` custom hostname + KV kill-switch latency + queue empty-pull billing if pull considered).
6. Confirm Azure credit/account custody, SendGrid plan/webhook slot/retry signing, IG Page direct role, legal entity (Cal Hacks vs Hackathons at Berkeley `[checked]`), privacy policy owner, and `14.0` dates.

### 11.5 Key Risk Triggers
- Hive cannot be modified → stop full build; use Dub + nightly totals CSV.
- Privacy policy stalls → ship Phase 1 (`M0`) value; hold `M2` switch until notice clears.
- Placements/costs go unlogged live → halt new features; fix bucket workflow first.
- LinkedIn API rejected → CSV (`client_supplied`) remains canonical; no Metricool.
- No second org commits after 1 full cycle → freeze multi-tenant expansion at isolation.

---

## 12. Key Verified Sources

[Hive](https://hive.hackberkeley.org) · [Hive privacy policy](https://hive.hackberkeley.org/privacy) · [Cal Hacks](https://calhacks.io) · [IG insights](https://developers.facebook.com/docs/instagram-platform/insights) · [IG media insights](https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights) · [LinkedIn share stats](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics) · [LinkedIn storage](https://learn.microsoft.com/en-us/linkedin/marketing/data-storage-requirements) · [LinkedIn AI policy](https://learn.microsoft.com/en-us/linkedin/marketing/developer-ai-policy) · [LinkedIn app review](https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review) · [X metrics](https://docs.x.com/x-api/fundamentals/metrics) · [X pricing](https://docs.x.com/x-api/getting-started/pricing) · [SendGrid events](https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/event) · [SendGrid security](https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/getting-started-event-webhook-security-features) · [CF Queues pricing](https://developers.cloudflare.com/queues/platform/pricing/) · [PostHog cookieless](https://posthog.com/docs/privacy/data-collection) · [Search Console API](https://developers.google.com/webmaster-tools/v1/searchanalytics/query) · [Metricool plans](https://help.metricool.com/en/plans-add-ons-and-api-access-explained-xux1u) · [Dub pricing](https://dub.co/pricing) · [gbstats](https://pypi.org/project/gbstats/)
