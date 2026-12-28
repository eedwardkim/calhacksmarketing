# Waggle Canonical Implementation Specification — V2

**Status:** **SOLE FROZEN CONTRACT / AUTHORITATIVE SPECIFICATION** (zero application code).
**Working name:** Waggle (placeholder; trademark check pending).
**Base repo state:** current `devin/core-bootstrap` HEAD at launch; `5850c4e` introduced `.claude/` agents/skills, and later pre-B0 commits only synchronized planning docs.
**Supersedes:** `working_merge.md`, `CANONICAL_SPEC.md` (v1), and all conflicting schema/wire/enum/layout/timing sections in `LANE_PACKETS.md`, `UX_SPEC.md`, and `TEST_MATRIX.md`. Also supersedes the repo-privatization hard-block and `ultracode+fast` notes in earlier independent audits (§8.5, §9.6).
**Rule for coding lanes:** Read this specification (or your lane's extracted slice + `packages/contracts`). Where any older planning doc disagrees with `CANONICAL_SPEC_V2.md`, **V2 wins unconditionally**.

---

## 1. Product Invariant, Non-Goals & Adopted Stack

**Product invariant.** Waggle is a **tenant-agnostic marketing-to-outcome attribution platform**. It joins a tracked placement (link, QR, post, email, partner) → click or origin arrival → pseudonymous subject or opted-in contact → ordered, reversible or repeatable conversion stages → loaded cost → honest cohort and attribution reports, while always surfacing the `Unattributed` residual and enforcing tenant isolation plus decision-blindness isolation.

**Foundational rules.**
1. **Tenant-agnostic core first.** Cal Hacks is Seed Tenant 1 (preset/config only, Appendix A). Hive is one adapter behind generic `packages/conversion-sdk/`. Core schemas, routes, nav, attribution, metrics, and role keys contain zero Cal Hacks, Hive, or hackathon identifiers.
2. **Prove generalizability on day 1.** CI runs both a Hive-like hackathon fixture (`org_hive_demo`) and a non-Hive repeat-conversion fixture (`org_non_hive`) starting in `B0`.
3. **Capture before dashboards.** Missed clicks and expiring platform metrics cannot be recovered.
4. **Honesty over false precision.** Every metric carries provenance and measurement basis. Uncosted renders `—` (never `$0.00`); explicit `$0.00` actual renders `$0.00`. Missing denominator renders `—` / `Not available` (never `0` or `NaN`). Click counts name their origin. `First touch` and `Last touch` sit side by side with neither declared canonical.
5. **Privacy policy is a production compliance gate, not an architectural limit.** Build and test the full M2 affiliate/cookie system; policy updates and notices gate only the M2 production flip (§8.7).
6. **Public-repo hygiene ruling.** Public pushes to `calhacksmarketing` are **permitted** under strict automated secret/PII scanning (§9.6). Do **not** block commits on repo privatization. *(Explicitly supersedes older audit privatization gates.)*

**Non-goals (permanently out of scope).**
- Inbox, replies, helpdesk, email composer, or social scheduler (reminders execute in the origin).
- Fingerprinting, probabilistic cross-device matching, bought identity data, ad pixels, or ad-audience uploads.
- Applicant scoring or exposing marketing source/referral data to admission/selection reviewers.
- Sponsor, mentor, or judge CRM; custom dashboard builder.
- Per-post application attribution for organic Instagram feed posts or reels sharing one bio link (`Estimated` or `Not measurable` only).
- Per-person email open tracking (aggregate batch delivery counters only).
- Metricool as a LinkedIn fallback (still bound by LinkedIn API redisplay/deletion rules).
- AGPL or Elastic-licensed dependencies without explicit approval (MIT, BSD, Apache-2.0 OK).

**Adopted libraries / third-party tools.** `qrcode` (MIT), `pngjs` (MIT), `jsqr` (Apache-2.0), `gbstats` (MIT, CI cross-check), `@noble/hashes` + `@noble/curves` (MIT), `better-auth` (MIT), `kysely` (MIT), `graphile-worker` (MIT), `zod` (MIT), PostHog on tenant marketing sites only (`cookieless_mode: "always"`, `person_profiles: "never"`, never on conversion origins). Rejected: Bitly, Dub (self-host AGPL / paid), Segment/RudderStack, HubSpot/Salesforce/Mautic for subjects, GA4, GrowthBook server, Nango (revisit at ~8 OAuth providers), native `canvas`/`sharp`/libvips in QR pipeline.

---

## 2. Tenant-Agnostic Entity Model, Stages & Capabilities

### 2.1 Canonical Hierarchy

```text
organization
  └─ program                      (slug, timezone, currency, series_key?, privacy_mode, cookie_mode, program_end_at?)
       ├─ optional campaign       (cross-bucket push/wave, e.g., deadline_week)
       └─ source_bucket           (rollup parent; 1 universal default link + optional typed child sub-links)
            └─ placement_ref      (logical placement; ref_code = 7-char Crockford Base32)
                 └─ optional short_binding (host_id + canonical ref7 or tenant-scoped alias on edge short host)
```

- **Bucket vs. campaign rollups without duplication.** `program` owns both `campaign` and `source_bucket`. Every `placement_ref` requires `source_bucket_id` and accepts optional `campaign_id` (`source_bucket.default_campaign_id` applies only when an entire bucket belongs to one push). Channel rollups group by `source_bucket_id`; push rollups group by `campaign_id`.
- **Direct vs. wrapped endpoints.** A `placement_ref` exposes an optional direct origin URL (`destination.arrival_url_pattern`, e.g., `https://origin.example.test/r/{ref}`), an optional wrapped short URL (`short_binding` on `host_id`), or both. `placement_ref.published_form` (`'wrapped' | 'direct' | 'both'`) MUST match reality: `'wrapped'`/`'both'` requires an active `short_binding`; `'direct'`/`'both'` requires the program's conversion connector to declare `supports_arrival_logging = true`.
- **Shared-host uniqueness.** `short_binding.code` is **globally unique per `host_id`** (`UNIQUE (host_id, code)`), never `(org_id, host_id)`. Canonical `ref7` codes are **unprefixed** on shared default hosts (generated with collision-retry loop up to 8 retries on `23505`; alert if collision rate exceeds 1%). Tenant-chosen **aliases** MUST be prefixed `<org_slug>/<alias>` on shared hosts; dedicated org hosts permit unprefixed aliases. Aliases are **never** encoded in QR codes.
- **Reserved path segments & org slugs.** Rejected on every `short_binding` first segment **and** every `organization.slug`: `admin`, `api`, `health`, `privacy`, `terms`, `.well-known`, `robots.txt`, `favicon.ico`, `bio`, `v1`, `static`, `assets`, `_next`.
- **Creative tag constraint.** Controlled `angle_tag_id` and `format_tag_id` live on `placement_ref` (backed by `program_tag`, **no free text**) and are **forbidden** on universal bucket defaults (`CHECK (NOT is_universal_default OR (angle_tag_id IS NULL AND format_tag_id IS NULL))`). Creative tests require typed child sub-links (`is_universal_default = false`).

### 2.2 `Unattributed` Residual vs. `Unregistered link`

- **`Unattributed` is NEVER a `source_bucket`, `placement_ref`, `short_binding`, or QR code.** `CHECK (key NOT IN ('unattributed', 'direct', 'unregistered_link', 'site_origin_unknown'))` applies to `source_bucket.key`. `Unattributed` is strictly a computed attribution residual row (`credit_kind = 'unattributed'`, `touch_id = NULL`, `credit_micros = 1000000`) for active funnel-eligible conversions with zero eligible bound touches.
- **Never label `Unattributed` as `"Direct"`.** A *direct link* is a tracked origin-endpoint URL (`/r/<ref>`).
- **`Unregistered link` (`utm_only`)** is a separate computed row (`credit_kind = 'unregistered_utm'`) for hand-built URLs carrying valid UTMs without a `ref`, grouped by `(utm_source, utm_medium)`. UI action **"Promote to placement"** is **prospective-only**: creates a new `placement_ref` + `utm_match_rule` effective at `effective_from` so future matching `utm_only` touches attach to the new `placement_ref` without rewriting historical `touch` or `link_version` rows.

### 2.3 Unified `program_stage` & Non-Subject Populations

One tenant-configurable stage model replaces all separate stage/pipeline/event enums. Every conversion stage is a row in `program_stage` (`key`, `label`, `position int`, `stage_kind`, `is_terminal`, `is_reversible`, `is_funnel_eligible`, `is_repeatable`, `is_decision_blind`, `supports_section_progress`, `entry_semantics`). Optional ordered draft progress sections live in `program_stage_section` (`stage_id`, `section_key`, `label`, `position`) — **excludes account creation**; labels only, never answers or files.

**Non-subject populations:** Opted-in `contact_lead` (field-encrypted email/name + consent) and `partner` (org + business contact) are **never** merged per-person with pseudonymous conversion `subject` rows and never share `program_stage` funnels. Joins between contact lists and subjects are aggregate-only via tracked campaign links.

### 2.4 Connector Capability Manifest (Exact 16 Entries)

Core code **never** branches on connector name (`== 'hive'`). Every conversion connector declares this exact manifest validated by Zod on boot/registration:

| # | Field | Type | Meaning |
|---|---|---|---|
| 1 | `supports_arrival_logging` | `boolean` | Origin serves `/r/<ref>` and emits `arrival` (`origin_arrival`) |
| 2 | `supports_edge_wrap` | `boolean` | Edge `go.` wrapper enabled for this program |
| 3 | `supports_first_party_cookie` | `boolean` | Origin sets server-side `__Host-` cookie |
| 4 | `supports_login_state_carry` | `boolean` | Origin copies pending refs into auth/OAuth attempt state |
| 5 | `supports_multi_touch` | `boolean` | Emits decoupled `touch.bound` + `stage.entered` (else `inline_ref` normalization) |
| 6 | `supports_stage_progress` | `boolean` | Emits `stage.progress` with `completed_section_keys[]` |
| 7 | `supports_incomplete_pii_lookup` | `boolean` | Exposes on-demand `POST /incomplete` endpoint |
| 8 | `supports_origin_reminders` | `boolean` | Exposes `POST /incomplete/reminders` with holdout & cooldown |
| 9 | `supports_self_report` | `boolean` | Captures optional self-reported source lens |
| 10 | `supports_decision_blindness` | `boolean` | Enforces reviewer/marketing firewall (`decision_blind` stages require this `true`) |
| 11 | `supports_opt_out` | `boolean` | Supports per-subject source-linking opt-out |
| 12 | `supports_erasure_webhook` | `boolean` | Emits `subject.deleted` |
| 13 | `supports_repeat_conversions` | `boolean` | Permits `is_repeatable = true` stages (multiple conversions per subject/stage) |
| 14 | `audience_age_policy` | enum | `'adult_18_plus' \| 'mixed_or_unknown' \| 'under_18_forced_m0'` |
| 15 | `data_provenance_class` | enum | `'first_party' \| 'origin_measured' \| 'client_supplied' \| 'linkedin_api' \| 'platform_reported'` |
| 16 | `required_retention_rules` | `RetentionRule[]` | `{ object_class, max_age_days \| anchor: 'program_end_plus_24m' }` |

---

## 3. Signed Ref Protocol, Routing, Binding & Edge KV Contracts

### 3.1 Exact 44-Char Crockford Base32 Signed Click Ref (`<ref7>.<sig36>`)

*(Deletes the base64url `<ver>.<kid>.<payload>.<sig>` format from earlier packets completely.)*

**Alphabet (`REF_ALPHABET`):** Uppercase Crockford Base32 `0123456789ABCDEFGHJKMNPQRSTVWXYZ` (32 chars; excludes `I`, `L`, `O`, `U`, `~`, `=`).
- **Bare external placement ref (`ref7`):** 6 CSPRNG chars + 1 Luhn-mod-32 check char. Static/printed QRs, bios, emails, and links carry **bare `ref7` only** — never click suffixes.
  - Input normalization: uppercase ASCII. On **human-typed bare `ref7` lookups only**, map `I`/`L` → `1` and `O` → `0` (still reject `U`). On **44-char signed click refs**, apply **strict canonical charset** (reject `I`, `L`, `O`, `U` inside `sig36`!).
- **Luhn-mod-32 check char formula (right-to-left over `c[0..5]`):**
  ```text
  factor = 2; sum = 0
  for i = 5 down to 0:
    codePoint = ALPHABET.indexOf(c[i])   // 0..31
    addend    = factor * codePoint       // 0..62
    factor    = (factor == 2) ? 1 : 2
    addend    = floor(addend / 32) + (addend % 32)
    sum      += addend
  checkChar = ALPHABET[(32 - (sum % 32)) % 32]
  verify(ref7): iterate i = 6 down to 0 starting factor = 1; valid iff (sum % 32) == 0
  ```
- **Internal signed click ref (`<ref7>.<sig36>`):** **44 chars exact** (`7 + 1 + 36`), dot separator, zero padding.
  Binary payload = **22 bytes big-endian** (176 bits → 36 Crockford Base32 chars = 180 bits):

| Byte offset | Length | Field | Exact Encoding & Semantics |
|---|---|---|---|
| `0` | 1 B | `ver_src` | High nibble = `ver`: `0x1` = HMAC-SHA256-trunc80 (`0x2` reserved for Ed25519 in Phase 5 — MUST return `unsupported_ref_version` until enabled). Low nibble = `mint_source`: `0x1` = `edge`, `0x2` = `origin`. Valid v1 bytes: **`0x11`** (`edge`) or **`0x12`** (`origin`). |
| `1` | 1 B | `kid` | uint8 key ring ID `0..255`, scoped strictly per **`(org_id, mint_source, kid)`**. Monotonic mod-256 rotation; never reuse a retired `kid` for ≥180d past verification expiry. |
| `2..5` | 4 B | `ts` | uint32 BE seconds since `REF_EPOCH = 2026-01-01T00:00:00Z` (`1767225600` Unix s). Valid until year 2162. |
| `6..11` | 6 B | `flags_cid` | **Bit 47 (MSB of byte 6) = `is_nurture` (1 bit: `1` = nurture hint, `0` = non-nurture).** **Bits 46..0 = `click_id` (47-bit CSPRNG nonce, `1.407×10¹⁴` values).** Externally serialized as `is_nurture: boolean` and `click_id`: 12 lowercase hex chars with MSB masked to `0` (`000000000000..7fffffffffff`). *Ruling:* `is_nurture` rides inside the MAC-authenticated payload so an `unknown_new` nurture blast landing before the 60s snapshot refresh protects the `last_acquisition` cookie slot immediately. At core ingest, authoritative DB `placement_ref.is_nurture` still wins on mismatch (with warning log). |
| `12..21` | 10 B | `mac` | First 10 bytes (80 bits) of HMAC-SHA256 computed below. |

- **Pad-bit rejection (MANDATORY):** When decoding `sig36` (36 chars × 5 bits = 180 bits → 176-bit payload + 4 trailing pad bits), verify **`(ALPHABET.indexOf(sig36[35]) & 0x0f) === 0`**. Reject non-zero pad bits with `non_zero_pad_bits` (mapped to `registry_status = 'invalid_sig'`). Prevents 16 malleable aliases per signature.
- **Exact MAC input & key scoping (fixes `host_scope` flaw):**
  Raw hostname `host_scope` is **removed** from the MAC input (under `Referrer-Policy: no-referrer`, origins behind ≥2 short hosts or post-rotation cannot reconstruct it). Authoritative `host_id` is recorded on the edge click event itself. Keys are strictly **256-bit CSPRNG secrets scoped per `(org_id, mint_source, kid)`** — **never** shared across organizations and **never** shared between `edge` (`0x11`) and `origin` (`0x12`).
  ```text
  mac_input =
    ASCII("waggle.click.v1")         || 0x00 ||
    ASCII(lowercase_uuid(org_id))    || 0x00 ||
    ASCII(uppercase(ref7))           || 0x00 ||
    payload_bytes[0..11]             // 12 raw binary bytes: ver_src(1) || kid(1) || ts(4 BE) || flags_cid(6 BE)
  mac = HMAC-SHA256(key[(org_id, mint_source, kid)], mac_input)[0..9]
  ```
  Compare using constant-time byte equality (`timingSafeEqual` / fixed-loop XOR; **Web Crypto / `@noble/hashes` only** in shared packages — zero Node-only `node:crypto` imports).
- **Clock skew, TTL & boundary:**
  - Future skew: reject if `ts_unix > now_unix + 300` (`5 min` tolerance) → `future_timestamp` (`invalid_sig`).
  - TTL (`SIGNED_CLICK_TTL_S = 5_184_000`, 60 days): valid iff **`(now_unix - ts_unix) <= 5_184_000`** (inclusive); `(now_unix - ts_unix) > 5_184_000` → **`expired`** (not bound, increments `expired_click_ref`).
- **Key retention:** Retain verification keys for **`>= 74 days`** (`60d TTL + 14d rotation grace`; default `90d`) after a `kid` stops minting, with `>= 2` verification keys (`current` + `previous`) active during rotation.
- **Honest trust boundary (`ver = 0x1`):** Under symmetric HMAC, origins verifying `0x11` locally receive the owning org's `(org_id, 'edge', kid)` verification key via authenticated `GET /v1/registry/[programKey]`. Therefore `0x1` **blocks end-user/browser tampering, backdating, cross-org forgery, `is_nurture` flipping, and accidental edge/origin key confusion** — it does **NOT** stop a malicious tenant operator who holds their own origin verifier key from forging `0x11` clicks for their own org. Reward-bearing or untrusted-operator deployments MUST use **`ver = 0x2`** (Ed25519 asymmetric edge-private / origin-public, Phase 5).
- **Dead token ban:** Reject/ignore legacy `atk` or `m1_switch` query/field tokens (`TM-REF-12`).
- **Parser error codes:** `ok | malformed | bad_checksum | unsupported_ref_version | invalid_mint_source | non_zero_pad_bits | unknown_kid | bad_mac | future_timestamp | expired | bare_ref_disabled | source_mismatch`.
- **Golden verification vectors (`TEST_ONLY_DO_NOT_USE`, verified Python/HMAC-SHA256):**
  - `org_id = "01940000-0000-7000-8000-000000000001"`, `ref6 = "7K3QXM"` → **`ref7 = "7K3QXMT"`** (invalid checksum example: `"7K3QXM0"`).
  - `kid = 1`, `now/ts_unix = 1790856000` (`2026-10-01T12:00:00Z` → `ts = 23630400 = 0x01689240`), `cid47 = 0x010203040506`.
  - `edge_key = hex("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f")`
  - `origin_key = hex("202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f")`
  - `V1_EDGE` (`0x11`, `is_nurture=0`): `body12 = 110101689240010203040506`, `mac10 = b0afe4c2e74ab9e9e2b3` → **`7K3QXMT.240G2T4J800G40R40M3B1BZ4RBKMNEF9WASG`** (44 chars; last char `G` = `16`, `16 & 0x0f == 0`).
  - `V2_NURTURE` (`0x11`, `is_nurture=1`): `body12 = 110101689240810203040506`, `mac10 = e0a655c1e0b3cfabc37b` → **`7K3QXMT.240G2T4J820G40R40M3E19JNR7GB7KXBRDXG`** (44 chars).
  - `V3_ORIGIN` (`0x12`, `is_nurture=0`): `body12 = 120101689240010203040506`, `mac10 = e1aa1e4a0f06b08a76c1` → **`7K3QXMT.280G2T4J800G40R40M3E3AGY987GDC4AEV0G`** (44 chars).
  - `BAD_PAD`: replace final `G` (`16`) of `V1_EDGE` with `H` (`17`, `17 & 0x0f == 1`) → MUST fail with `non_zero_pad_bits`.
- **Degraded bare fallback (`registry_bare`):** Permitted only when `program.allow_bare_fallback = true` (default `true` for static snippets/CSV/outage fallback; disabled in strict mode). Always tagged lower integrity than signed clicks.

### 3.2 Direct vs. Wrapped Routing (No Double-Hop, No Double-Logging)

- **Default to wrapped (`go.`)** for: QR codes, flyers/print, IG/X bios, link-in-bio, **high-stakes email blasts**, evergreen links, spoken/typed aliases, non-origin targets, and tenants lacking `supports_arrival_logging`.
- **Direct (`origin/r/<ref>`)** is allowed for ordinary digital placements only when `supports_arrival_logging = true`.

**Wrapped flow (`go.` → origin landing directly — NEVER via `/r/`):**
1. Client hits `https://go.host/<ref7>` (or `<org_slug>/<alias>` / `<alias>` on dedicated host).
2. Edge validates check char → reads KV `b:<host_id>:<code>` + `ps:<program_id>` → resolves destination for `state` → verifies pre-validated HTTPS allowlist → classifies traffic via `@waggle/traffic` (daily-salted in-memory IP hash; **zero raw IP stored**) → mints `0x11` signed click ref using `(org_id, 'edge', active_kid)` → **async enqueues** click (`click_origin = 'edge_redirect'`, `event_id` UUIDv7) to CF Queue (`waggle-clicks`; on enqueue error writes immutable batch NDJSON directly to R2 + alert).
3. Returns `302` (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`, zero cookies) **directly to origin landing URL** `?ref=<ref7>.<sig36>[&via=<via>]`.
4. Origin **global landing middleware** (not `/r/`) verifies `0x11` signature against cached registry snapshot (in-memory isolate cache, 60s TTL, `ETag`), skips arrival logging, sets `__Host-` cookie (M2), emits `Referrer-Policy: no-referrer` + `Cache-Control: no-store` while `?ref=` is on the landing URL, and preserves `?ref=`/`?via=` through `/login?next=<encoded>`.

**Direct flow (`origin/r/<ref>` — zero edge):**
1. Client hits `https://origin.example.test/r/<ref7>`.
2. Origin `/r/` validates check char → checks local snapshot → classifies traffic (no raw IP) → mints `0x12` ref (`origin_signed`) using local `(org_id, 'origin', active_kid)` → writes one `arrival` event (`click_origin = 'origin_arrival'`) to transactional outbox → sets `__Host-` cookie (M2) → `302` (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`, `Content-Security-Policy: frame-ancestors 'none'`) to allowlisted **same-origin** path with `?ref=<ref7>.<sig36>[&via=<via>]`.
3. Zero outbound network calls; ≤50 ms p95; never redirects off-origin; falls through to default landing path on handler error.

**Prefetch & `next=` safety:**
- Skip click logging / cookie mutation / session creation on case-insensitive headers: `Next-Router-Prefetch: 1`, `Purpose: prefetch`, `Sec-Purpose: prefetch`, `X-Purpose: preview`, `X-Moz: prefetch`, or methods `HEAD`/`OPTIONS`. **NEVER** drop requests merely because `Sec-Fetch-*` is absent (mobile in-app webviews omit them). Never allocate anonymous server sessions for unauthenticated clicks or bots.
- `next=` encoding & open-redirect validator: wrap full `next` target with `encodeURIComponent()` **exactly once**. Validator decodes once, enforces `length <= 2048`, starts with single `/`, rejects `//`, `/\`, any URI scheme (`:`), and CR/LF/control chars.

### 3.3 Cookie, Login State, Strip Rule & Binding Semantics

- **Cookie name (program-scoped):** `__Host-w_<org8>_<prog8>_ref` (`Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=5184000`, **NO `Domain`**, ≤64 chars). Local dev `http://localhost` fallback `w_dev_<org8>_<prog8>_ref` allowed **strictly** when `NODE_ENV !== 'production' && hostname === 'localhost'`.
- **Cookie payload:** Signed compact JSON (`≤1024 B`, HMAC-SHA256 w/ origin cookie secret, `≥74d` key retention, ≥2 active keys): `{ v: 1, kid, first: Slot|null, last_acq: Slot|null, nurture_last: Slot|null }` where `Slot = { ref, via?, arrived_at, carried_by }`. Zero user ID, zero PII.
- **Mode flags per program:** `privacy_mode ∈ {'M0','M1','M2'}` and `cookie_mode ∈ {'off','consent_gated','on'}`. `audience_age_policy = 'under_18_forced_m0'` hard-locks `M0` / `cookie_mode = 'off'` pending counsel approval. `consent_gated` suppresses cookie until affirmative consent and honors Global Privacy Control (`Sec-GPC: 1`).
- **Merge precedence (`login_state`, `cookie`, `url`):** `first` = earliest valid non-retired ref across all three; `last_acq` = latest valid **non-nurture** non-retired ref; `nurture_last` = latest valid **nurture** non-retired ref (never overwrites `last_acq`).
- **Login state (M1/M2):** On login start (OAuth `state`, magic link, emailed code), copy pending refs from URL, `next`, and cookie into the server-side login-attempt record (survives cross-browser magic links and cross-site `form_post` OAuth/SAML like Apple Sign-In where `SameSite=Lax` cookies drop).
- **URL strip rule (resolves URL-only vs. strip conflict):** Strip `?ref=` / `?via=` via `302` **only** when **(a)** the user is authenticated and binding committed, OR **(b)** cookie mode is active AND the browser echoed a prior cookie (`cookie_probe` present). In `M1` (cookie `off`) or when cookies are blocked, preserve `?ref=`/`?via=` in URL + `/login?next=` until bind completes!
- **Binding:** Runs on first authenticated request (new or returning) and any authenticated visit with `?ref=` or `/r/`. Atomically writes `touch` + outbox `touch.bound` (idempotent), clears cookie, and strips URL. Cookie also clears on logout, opt-out, or deletion. Opted-out users never bind and receive no cookie while signed in.

### 3.4 Precedence, `ref_integrity`, Revocation, `via` Relay & `carry_hits`

- **`ref_integrity ∈ {'signed_click','origin_signed','registry_bare','utm_only'}`:**
  - `first_touch`: earliest eligible non-retired touch in window wins regardless of integrity; preserves original `ref_integrity`.
  - `last_touch`: latest eligible **non-nurture** touch wins. Within a **5-second same-`placement_ref` duplicate-hop window**, signed (`signed_click`/`origin_signed`) overrides `registry_bare`. A distinct later `registry_bare` arrival (>5s or different `placement_ref`) MAY become `last_touch` (explicitly marked `degraded_bare` / `mixed_integrity = true`). *(Supersedes any packet rule forbidding later bare override.)*
  - `mixed_integrity = true` whenever a conversion's `first_touch` and `last_touch` cross signed vs. degraded (`registry_bare`/`utm_only`).
  - Headline totals include `signed_click`, `origin_signed`, and `registry_bare` with integrity breakdown in Inspector + Data Health (`integrity_filter = 'signed_only'` supported). `utm_only` routes to `Unregistered link`.
- **Snapshot resolution order (`registry_status ∈ {'verified','unverified','retired','expired','invalid_sig'}`):**
  1. **`retired` first:** Reject credit/binding **even if signature is cryptographically valid** (`retired_ref_hit`). Edge shows branded fallback URL; origin still serves destination cleanly. Core ingest **retroactively invalidates** any click minted or bound with `ts_unix >= retired_at`.
  2. **`verified`:** Present in `active[]`.
  3. **`unverified` (`unknown_new`):** Valid unexpired signed ref absent from stale snapshot → accept as `unverified` (origin stops accepting `unknown_new` **bare** refs if snapshot age `> 1h`; stops unverified signed accepts & alerts critical if snapshot age `> 24h`, quarantining for review; snapshot age `> 15m` raises `stale_snapshot` warning). Core settles authoritatively at ingest.
  4. **`unknown_new` bare-ref abuse guard:** Edge/origin rate-limit `60/min/host_id` + `10/min/daily_ip_hash`. Core caps distinct `unknown_new` bare codes at `1,000/(org_id, program_id, day)`; overflow aggregates into single sentinel `'__unknown_overflow__'` bucket.
- **Copied/forwarded links (`click` vs. `shared`):** On signed refs (`click_id IS NOT NULL`), keyed by `(org_id, program_id, placement_ref_id, click_id)`: **first distinct `subject_id`** wins `touch_class = 'click'` (serialized by partial unique index `WHERE click_id IS NOT NULL AND touch_class = 'click'` — loser catches `23505` and retries as `'shared'`). Subsequent distinct subjects bind `'shared'`; same subject is idempotent. Bare refs lack `click_id` (`touch_class = 'click'`, forward detection unavailable).
- **`via` relay (cross-domain marketing site → origin):** Accepts bare `ref7` or signed `<ref7>.<sig36>` (preferred). Validates format, same `(org_id, program_id)`, TTL (if signed), and `retired` list. One parent only, zero chains. On `touch`, **`placement_ref_id` stores the clicked outbound button ref** and **`parent_placement_ref_id` stores the validated upstream parent ref that earns credit** (`click` vs. `shared` therefore keys on the button's `(placement_ref_id, click_id)`). Malformed, expired, retired, cross-org, or self-relay (`via == ref`) sets `parent_placement_ref_id = NULL` and emits `credit_kind = 'relay_origin_unknown'`, `source_bucket_id = NULL`, `placement_ref_id = NULL`, `campaign_id = NULL` in `attribution_credit`.
- **`carry_hits` detection (honest rule):** Unauthenticated cookie-less origin hits **cannot** distinguish a first in-app webview hit from Safari "Open in browser" without server state. `carry = true` is emitted/counted **only** when: (a) an `origin_arrival` carries an already-bound cookie/login-state `click_id`, OR (b) core ingest detects a second landing/bind attempt with an identical `click_id` from an authenticated/cookie-bearing client (`carry_hits` excluded from headline `edge_clicks` / `origin_arrivals`).
- **Click origin separation:** Events/touches/rollups store `click_origin ∈ {'edge_redirect','origin_arrival','none'}`. Rollups keep `edge_clicks` and `origin_arrivals` separate and expose `click_origin_mode ∈ {'edge','origin','none','mixed'}`. Mixed buckets split into labeled sub-rows; blended CPC is **`NULL` (`—`)**.

### 3.5 Edge KV Schemas & Registry Snapshot Contract

**Edge KV keys (prefixed to eliminate slug collisions; Workers hold `CLICK_REF_EDGE_KEYS_JSON` secret separately — never in KV):**
- **Binding:** `b:<host_id>:<code_norm>` (`ref7` uppercase; alias lowercase `<org_slug>/<alias>` or `<alias>`):
  `{ v: number, org_id, program_id, placement_ref_id, ref_code, is_nurture: boolean, status: 'active'|'retired', retired_at: ISO8601|null, fallback_url: string|null, schedule: Record<ProgramState, { destination_url: string }> }`
  Publish-time **strict HTTPS allowlist validation** runs before every KV write (edge cannot query Postgres). KV writes check optimistic version (`existing.v >= incoming.v` skips write).
- **Program state (atomic 1-write season flip):** `ps:<program_id>`:
  `{ v: number, state: 'pre_open'|'open'|'closed'|'event_live'|'post_event', fallback_url: string|null, updated_at: ISO8601 }`
- **Eventual consistency:** Documented kill-switch SLA = `<= 60s` (`KILL_SWITCH_SLA_S = 60`).

**Signed registry snapshot (`GET /v1/registry/[programKey]`, handler `/api/v1/registry/[programKey]`):**
- Auth: `Authorization: Bearer <registry-scoped api_key>` (`org_id` derived strictly from key via `resolve_api_key`, and asserts `api_key.program_id IS NULL OR api_key.program_id = program.id` — slug existence never leaks across tenants!).
- Caching: `ETag: "<sha256_hex>"`, supports `If-None-Match` → `304 Not Modified`.
- Signing: **Ed25519** over **RFC 8785 JCS** canonical JSON of the body minus `signature`; returns `{ snapshot_version, program_key, org_id, issued_at, signing_kid, active: [{ ref_code, placement_ref_id, is_nurture, version }], retired: [{ ref_code, placement_ref_id, retired_at }], edge_verify_keys: [{ kid, key_b64, valid_from, verify_until }], signature }`.
- `retired[]` kept `>= 60d` post-`retired_at`; `edge_verify_keys[]` includes active + `>= 74d` retained keys strictly for the authenticated `org_id`.

---

## 4. Ingest, Edge, `/incomplete`, Reminder & SendGrid Wire Protocols

### 4.1 Unified Core Ingest (`POST /v1/ingest/events`, `schema_version: 1`)

*(Retires `origin.arrival`, `edge.click`, `stage.progressed`, `conversion.recorded`, `conversion.reversed`, `email.batch_summary` from earlier packets.)*

- **Auth & separate HMAC secret:**
  - `Authorization: Bearer <ingest-scoped api_key>` (token SHA-256 hashed in `api_key.key_hash`; resolves `org_id`, optional `program_id`, `connector_id`).
  - `X-Timestamp`: **Unix epoch seconds decimal ASCII** (e.g., `1790856000`). Max skew **`±300s`**.
  - `X-Signature`: **`v1=<64 lowercase hex>`** = `HMAC-SHA256(signing_secret, X-Timestamp + "." + raw_body_bytes)`. `signing_secret` is **strictly separate** from the Bearer token, stored encrypted in `api_key.signing_secret_enc` under `INGEST_HMAC_KEY_B64` (distinct from worker-only `VAULT_WRAP_*`).
  - Body cap: **`2 MiB` (`2,097,152` bytes)** enforced via stream byte-counter **before** buffering/JSON parse (`413`). Max **500 events/batch** (`422`).
- **Batch envelope:**
  `{ schema_version: 1, program_key: string, batch_id: uuid_v7, sent_at: ISO8601_UTC, events: EventEnvelope[1..500] }`
  `EventEnvelope = { event_id: string(1..128), event_type, occurred_at: ISO8601_UTC, provenance: ProvenanceEnum, payload: object }`
- **Exact 7 canonical `event_type` values:**
  1. **`arrival`** *(no `subject_id`)*: `{ ref: string|null, click_id: hex12|null, click_origin: 'edge_redirect'|'origin_arrival'|'none', via: string|null, carry: boolean, traffic_class: 'human'|'bot'|'preview'|'prefetch'|'unknown', device_class: 'mobile'|'tablet'|'desktop'|'webview'|'unknown', ref_integrity, registry_status, is_nurture?: boolean, utm?: Utm|null }`
  2. **`touch.bound`**: `{ identity_namespace, external_subject_id, hmac_key_version?, ref: string|null, click_id: hex12|null, via: string|null, arrived_at: ISO8601, carried_by: 'url'|'login_state'|'cookie'|'inline_conversion', ref_integrity, registry_status, touch_class: 'click'|'shared', is_nurture: boolean, utm?: Utm|null, referrer_subject_id?: string|null }`
     - `ref` is nullable **only** when `utm` is non-empty (`ref_integrity = 'utm_only'`).
  3. **`stage.entered`**: `{ identity_namespace, external_subject_id, hmac_key_version?, stage_key: string, instance_key?: string /* default 'default' */, state_action: 'entered'|'withdrawn'|'resubmitted'|'declined'|'deferred'|'reversed', completed_section_keys?: string[], current_section_key?: string|null, last_active_at?: ISO8601|null, is_returning?: boolean|null, referrer_subject_id?: string|null, self_reported_source?: string|null, inline_ref?: { ref: string|null, via?: string|null, utm?: Utm|null, arrived_at?: ISO8601|null }|null }`
     - `inline_ref` synthesizes a `touch` with `carried_by = 'inline_conversion'`, `arrived_at = inline_ref.arrived_at ?? event.occurred_at`; emits **no** fake `arrival` (if signed `click_id` matches an existing `edge_redirect`, links cleanly without double-counting).
  4. **`stage.progress`**: `{ identity_namespace, external_subject_id, hmac_key_version?, stage_key: string, completed_section_keys: string[], current_section_key?: string|null, last_active_at: ISO8601 }` (zero essays/resumes/answers).
  5. **`daily_totals`**: `{ day: 'YYYY-MM-DD', timezone: IANA_TZ, arrivals_count: int, binds_count: int, opt_outs_count: int, stage_counts: Record<stage_key, { entered: int, active: int, withdrawn: int, reversed: int }>, error_counts: Record<'invalid_ref'|'expired_ref'|'retired_ref'|'outbox_error'|'rate_limited', int> }` (latest `sent_at` replaces snapshot per `(org_id, program_id, day, connector_id)`).
  6. **`reminder.assigned`**: `{ identity_namespace, external_subject_id, hmac_key_version?, campaign_key: string, run_id: uuid, arm: 'sent'|'holdout', template_key?: string|null }` (never carries emails).
  7. **`subject.deleted`**: `{ identity_namespace, external_subject_id, hmac_key_version?, reason: 'erased'|'opt_out', requested_at: ISO8601 }`.
- **Shared field rules:**
  - `identity_namespace`: required on all 5 subject-bearing events (`^[a-z0-9_.-]{1,64}$`).
  - `external_subject_id`: opaque stable pseudonym, max 128 chars; canonical `conversion-sdk` format **`v<key_version>_<64 lowercase hex>`** = `HMAC-SHA256(subject_hmac_key[v], "waggle.subject.v1\0" || identity_namespace || "\0" || origin_user_id)`. Reject strings containing `@` (`invalid_schema`).
  - `utm`: `{ source?, medium?, campaign?, content?, term? }`, each nullable string trimmed, max 128 chars (`source`/`medium`/`campaign` lowercased; `content`/`term` case-preserved), control chars & email patterns rejected.
  - `referrer_subject_id`: same format as `external_subject_id`; self-referral (`=== external_subject_id`) ignored at attribution.
- **HTTP status codes:** `200` (all accepted/duplicate) · `207` (mixed batch w/ ≥1 rejected) · `400` (malformed JSON/envelope/headers) · `401` (bad token, revoked/expired, bad HMAC, skew >300s; **0 bytes stored/logged**) · `403` (wrong scope or `program_key` mismatch) · `413` (`> 2 MiB` pre-buffer) · `422` (0 or >500 events, unknown `program_key`, or 100% permanent rejects) · `429` (rate limit + `Retry-After`) · `500`/`503` (retryable).
- **Response body:** `{ batch_id, received_at, summary: { accepted, duplicate, rejected }, results: [{ index, event_id, status: 'accepted'|'duplicate'|'rejected', reason_code, retryable: boolean }] }`.
- **Frozen `reason_code` enum:** `ok`, `duplicate_event`, `invalid_schema`, `unknown_event_type`, `unknown_stage_key`, `unknown_program_key`, `invalid_state_action`, `invalid_timestamp`, `future_timestamp`, `missing_identity_namespace`, `missing_external_subject_id`, `invalid_ref_format`, `invalid_ref_sig`, `expired_ref`, `retired_ref`, `bare_ref_disabled`, `unsupported_ref_version`, `invalid_utm`, `invalid_click_origin`, `erased_subject_tombstoned`, `opted_out_subject`, `capability_disabled`, `unknown_new_rate_limited`, `payload_too_large`, `batch_too_large`, `unauthorized`, `forbidden_scope`, `rate_limited`, `internal_error`.
- **UTC `bucket_month` & `dedupe_key` formulas** (prevents month-boundary retry duplicates!):
  - **`bucket_month` = `date_trunc('month', occurred_at AT TIME ZONE 'UTC')::date`** (derived from `occurred_at`, **never** `now()` / program TZ!).
  - **`dedupe_key` never embeds plaintext `external_subject_id`:**
    - `arrival` (edge): `source_namespace = 'edge'`, `dedupe_key = 'arr:' || coalesce(placement_ref_id, 'unk') || ':' || coalesce(click_id, event_id)`
    - `arrival` (origin): `source_namespace = 'origin:' || connector_id`, `dedupe_key = 'arr:' || coalesce(click_id, event_id)`
    - `touch.bound`: `ingest:<connector_id>`, `'tb:' || event_id`
    - `stage.entered`: `ingest:<connector_id>`, `'se:' || event_id`
    - `stage.progress`: `ingest:<connector_id>`, `'sp:' || event_id`
    - `daily_totals`: `ingest:<connector_id>`, `'dt:' || event_id`
    - `reminder.assigned`: `ingest:<connector_id>`, `'ra:' || run_id || ':' || sha256(ledger_hash || ':' || campaign_key)`
    - `subject.deleted`: `ingest:<connector_id>`, `'sd:' || event_id`
    - SendGrid webhook: `'sendgrid:' || connection_id`, raw unbounded `sg_event_id`

### 4.2 Edge→Core Ingest (`POST /api/ingest/edge`)

- **Signing at push time (NOT click time!):** Queue retries span 4–14 days, so the CF push consumer signs `X-Timestamp` + `X-Signature: v1=<hex>` **at HTTP push time** using `EDGE_INGEST_HMAC_SECRET` + `Authorization: Bearer <EDGE_INGEST_BEARER_TOKEN>` (`scope = 'edge_ingest'`) + `X-Batch-Id: <uuid_v7>`.
- Max body **`1 MiB`**, max **`100` events/batch** (`QUEUE_BATCH_MAX = 100`).
- Item payload: `{ event_id: uuid_v7, org_id, program_id, host_id, placement_ref_id, ref_code, click_id: hex12, is_nurture: boolean, click_origin: 'edge_redirect', ref_integrity: 'signed_click', registry_status, traffic_class, device_class, via_ref: string|null, carry: false, occurred_at: ISO8601_UTC }`.
- Core verifies every `org_id` active, enforces tenant-scoped `dedupe_key`, checks `retired_at` retroactively, returns the same `200`/`207` response shape as §4.1.

### 4.3 On-Demand Origin `POST /incomplete` & `POST /incomplete/reminders`

- **`POST /incomplete` (NEVER `GET` query params; `Cache-Control: no-store`, `Pragma: no-cache`, `X-Content-Type-Options: nosniff`):**
  - **Auth & honest trust model:** `Authorization: Bearer <incomplete_service_token>` **plus** a `60s`-TTL Ed25519 operator assertion JWT (`iss: 'waggle-web'`, `sub`, `role: 'outreach'`, `program_key`, `exp`). Origin MUST independently enforce **`review_window_active == false`**, incomplete-only filtering, and (when origin staff IDs are mapped) the operator's own origin-side RBAC. *Honest note:* when operators exist only in Waggle (unmapped), Waggle `web` acts as trusted identity asserter for the human role while origin still enforces `review_window_active == false` and schema rejection.
  - **Request** (`additionalProperties: false` — rejects `subject_id`, `subject_ids`, `source_bucket`, `placement_ref`, `campaign`, `utm_*` with `400 forbidden_filter`!): `{ stage_key?: string, min_idle_hours?: int, cursor?: string, limit?: int /* 1..100, default 50 */ }`.
  - **Response:** `{ items: [{ email, first_name?: string, stage_key, completed_section_keys: string[], total_sections: int, furthest_section_label: string, last_active_at_hour: ISO8601_UTC_truncated_to_hour, idle_hours: int }], next_cursor: string|null, snapshot_at: ISO8601, total_incomplete_estimate?: int }` (hour-truncated timestamps reduce timing-correlation oracle risk). Zero essays, resumes, scores, or demographics.
  - **Export caps (Postgres `rate_limit_bucket`):** max `500` rows/export, `5` exports/user/24h, `20` exports/org/24h. Requires step-up (`auth_time <= 900s` / 15m), reason ≥10 chars, CWE-1236 formula neutralization (prefix `'` when **first char OR first non-whitespace char** ∈ `= + - @ \t \r`), and watermark comment (`# exported_by=... exported_at=... program=... filter=... row_count=... reason=...`).
- **`POST /incomplete/reminders` (when `supports_origin_reminders = true`):**
  - Same auth, assertion JWT, and origin `review_window_active == false` check; `no-store`.
  - **Request** (`additionalProperties: false`; zero free-text body, zero `subject_id[]`, zero Waggle source filters): `{ idempotency_key: uuid, dry_run: boolean, template_key: string, stage_key?: string, min_idle_hours?: int, holdout_percent: int /* 0..20; MUST be 0 if is_final_deadline */, is_final_deadline: boolean, campaign_key: string, max_recipients: int /* 1..2000 */ }`.
  - **Response:** `{ run_id, idempotency_key, dry_run, status: 'preview'|'queued'|'completed'|'rejected', counts: { eligible, skipped_cooldown, skipped_cap, skipped_opted_out, skipped_terminal, holdout_assigned, queued_for_send }, reason_code: string|null }`.
  - Hard cooldown `>= 72h`, max `3` reminders/program/subject, idempotency retention `30d`. Origin emits `reminder.assigned` (`arm: 'sent' | 'holdout'`) back to ingest without emails.

### 4.4 SendGrid Webhook (`POST /api/webhooks/sendgrid/[connectionId]`)

- Resolve `org_id` via `SECURITY DEFINER resolve_connection_for_webhook(connectionId)`.
- **Pre-buffer cap:** **`1 MiB` (`1,048,576` bytes)** (`413` before buffering/parse).
- **Signature verification:** `X-Twilio-Email-Event-Webhook-Signature` (base64 DER ASN.1 ECDSA P-256) + `X-Twilio-Email-Event-Webhook-Timestamp` (Unix seconds string). Verify **ECDSA P-256 / SHA-256** using plaintext SPKI PEM public key over **`timestamp_bytes || raw_body_bytes`** before JSON parse. Any failure → `401`, counter increment, **0 bytes stored**.
- **Replay window:** **`24 hours` (`86,400 s`)** *(fixes 10-minute drop bug against SendGrid's 24h retry backoff; verify live in Phase 0)* paired with unbounded `text` `sg_event_id` dedupe in `event_dedupe` (retained ≥30d).
- **Fail-closed category filter:** Drop ANY event missing `category`, empty `category[]`, or having zero overlap with `connection.config_json.allowed_categories[]` — **in memory before DB write**.
- **Dropped types & scrubbing:** Drop **`open`**, **`click`**, **`processed`**, and per-person `deferred` details. Persist only aggregate batch counters (`delivered`, `bounce`, `dropped`, `spamreport`, `unsubscribe`, `group_unsubscribe`, `group_resubscribe`). Scrub `email`, `ip`, `useragent`, URL query strings, and PII-bearing `reason` substrings **in memory**. Click tracking MUST be OFF on Waggle links; zero `send_ref`, zero `email.sent`, zero per-person opens. Store keyed `sg_message_id` HMAC hash in `message_hash_log` (`delete_by = occurred_at + 30d`). Append webhook without altering existing account webhooks.

---

## 5. Data Model, Tenancy, Roles, RLS & Core Tables

**Conventions:** **PostgreSQL 16** (matching Azure PG Flex GA). **Application-generated UUIDv7 PKs** (`id uuid PRIMARY KEY`, zero DB `DEFAULT uuidv7()` — does not exist in PG 16/17!). Every tenant table carries `org_id uuid NOT NULL` + composite FKs `(org_id, <fk>)`. Provider-derived tables carry `provenance text NOT NULL` (`'first_party'|'edge_measured'|'origin_measured'|'platform_reported'|'client_supplied'|'linkedin_api'|'estimated'`) and `delete_by timestamptz NULL` (propagated to every derived copy).

### 5.1 Login Roles, `SECURITY DEFINER` Resolvers, RLS & Pooling

- **Three separate DB login roles & pools (ZERO `SET LOCAL ROLE` switching between `web` and `worker`!):**
  - `migrator`: DDL owner, installs/migrates `graphile_worker` schema during deploy, runs monthly partition pre-creation job.
  - `app_web`: `NOSUPERUSER NOBYPASSRLS`; DML on app tables + `auth` schema; **Better Auth shares this pool** (never opens an unbudgeted pool).
  - `app_worker`: `NOSUPERUSER NOBYPASSRLS`; DML on app tables + `graphile_worker` tables (no DDL); iterates one `org_id` at a time.
- **Forced RLS expression (safe on empty GUC):** Every tenant table enables `FORCE ROW LEVEL SECURITY` using **`org_id = NULLIF(current_setting('app.org_id', true), '')::uuid`**.
- **Mandatory transaction wrapper (`withTenantTx`):** `try { BEGIN; SELECT set_config('app.org_id', $1, true); ...; COMMIT; } catch (e) { await ROLLBACK; throw e; } finally { client.release(); }`. Zero raw queries outside `withTenantTx` (except resolvers below).
- **Narrow `SECURITY DEFINER` resolvers** (owned by `migrator`, `SET search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC`):
  1. `resolve_short_binding(p_host_id uuid, p_code text)` → `(org_id, program_id, placement_ref_id, short_binding_id, status, schedule_json, ref_code, is_nurture, version)` — `GRANT` to `app_web`.
  2. `resolve_api_key(p_key_prefix text, p_key_hash text)` → `(org_id, api_key_id, scope, program_id, connector_id, signing_secret_enc, expires_at, revoked_at)` — `GRANT` to `app_web`.
  3. `list_active_org_ids()` → `SETOF uuid` — `GRANT` to **`app_worker` only**.
  4. `list_user_memberships(p_user_id uuid)` → `(org_id, org_slug, role, can_export_contacts)` — `GRANT` to `app_web`.
  5. `resolve_connection_for_webhook(p_connection_id uuid)` → `(org_id, program_id, connector_type, status, webhook_config_json)` — `GRANT` to `app_web`.
  6. `list_edge_host_bindings(p_hostname text)` → `(host_id, org_id, status)` — `GRANT` to `app_web`.
- **Auth tables (`auth.{user, session, account, verification}`):** Better Auth managed; no `org_id`; reachable only via `packages/auth`. **Soft-delete tombstone on `auth.user` (`deleted_at`)** — never hard-delete users referenced by `membership` or `audit_log`.

### 5.2 Complete Core Table Definitions

| Table | Fields, PK, Composite FKs & Key Constraints |
|---|---|
| `organization` | `id uuid PK`, `slug text UNIQUE CHECK (slug ~ '^[a-z0-9-]+$' AND slug NOT IN (<reserved>))`, `name text`, `default_host_id uuid NULL` (deferrable FK → `host`), `status` (`active\|suspended`), `created_at` |
| `membership` | `(org_id, user_id) PK`, `role` (`owner\|admin\|marketer\|outreach\|reviewer\|analyst\|volunteer\|partner`), `can_export_contacts bool DEFAULT false`, `created_at`. FK `user_id → auth.user` (`ON DELETE RESTRICT`) |
| `program_role_grant` | `(org_id, program_id, user_id) PK`, `role` (same 8 values), `can_export_contacts bool DEFAULT false`, `created_at`. Trigger `enforce_review_window_mutex` on `membership`, `program_role_grant`, and `program.review_window_active` evaluates effective roles **across both tables combined** and blocks holding `outreach` / export (and `owner`/`admin` implicit access!) alongside `reviewer` on any program where `review_window_active = true` |
| `host` | `id uuid PK`, `org_id uuid NULL` (`NULL` = shared platform host), `hostname text UNIQUE` (lowercased punycode), `is_shared bool`, `cf_hostname_id text NULL`, `status` (`pending\|active\|retired`), `pending_expires_at timestamptz NULL`, `created_at` |
| `destination` | `(org_id, id) PK`, `name text`, `base_url text` (normalized `https`, exact host), `allowed_path_prefixes text[] NOT NULL DEFAULT '{}'`, `is_conversion_endpoint bool`, `arrival_url_pattern text NULL`, `landing_url_pattern text NULL`, `approved_by uuid`, `status` (`active\|retired`), `created_at` |
| `api_key` | `(org_id, id) PK`, `program_id uuid NULL`, `connector_id uuid NULL`, `key_prefix text`, `key_hash text`, `signing_secret_enc bytea NULL` (AES-256-GCM under `INGEST_HMAC_KEY_B64`), `scope` (`ingest\|edge_ingest\|query\|mcp\|registry`), `last_four text`, `expires_at timestamptz NULL`, `revoked_at timestamptz NULL`, `created_at` |
| `audit_log` | `(org_id, id) PK`, `actor_type` (`user\|api_key\|system`), `actor_user_id uuid NULL` (FK `→ auth.user ON DELETE RESTRICT`), `actor_api_key_id uuid NULL` (composite FK `(org_id, actor_api_key_id) → api_key ON DELETE RESTRICT`), `action` (`incomplete.export\|incomplete.reminder\|incomplete.access_denied\|secret.rotated\|privacy_mode.changed\|role.changed\|role.denied\|erasure.requested\|link.retired\|program.state_changed\|cost.superseded\|cycle.sealed`), `target_type text`, `target_id text`, `row_count int NULL`, `reason text NULL`, `metadata_json jsonb` (zero PII), `created_at`. **`REVOKE UPDATE, DELETE, TRUNCATE FROM app_web, app_worker`** |
| `rate_limit_bucket` | `(org_id, bucket_key, window_start) PK`, `count int NOT NULL`, `expires_at timestamptz NOT NULL` (Postgres-backed rate limits across `maxReplicas: 2`; cleaned by worker) |
| `program` | `(org_id, id) PK`, `slug text`, `name text`, `series_key text NULL`, `timezone text` (IANA), `currency char(3)`, `default_labor_rate_cents int NULL`, `goals_json jsonb`, `privacy_mode` (`M0\|M1\|M2`), `cookie_mode` (`off\|consent_gated\|on`), `allow_bare_fallback bool DEFAULT true`, `privacy_policy_approved_at timestamptz NULL`, `privacy_policy_version text NULL`, `current_state` (`pre_open\|open\|closed\|event_live\|post_event`), `review_window_active bool DEFAULT false`, `decision_blindness_enabled bool DEFAULT false`, `audience_age_policy` (`adult_18_plus\|mixed_or_unknown\|under_18_forced_m0`), `program_end_at timestamptz NULL`, `active_attribution_run_id uuid NULL` (deferrable composite FK `(org_id, id, active_attribution_run_id) → attribution_run(org_id, program_id, id)`), `sealed_at timestamptz NULL`. `UNIQUE (org_id, slug)`; `CHECK (audience_age_policy <> 'under_18_forced_m0' OR (privacy_mode = 'M0' AND cookie_mode = 'off'))` |
| `program_stage` | `(org_id, id) PK`, `program_id`, `key text`, `label text`, `position int`, `stage_kind` (`subject_conversion\|attendance\|custom`), `is_terminal bool`, `is_reversible bool`, `is_funnel_eligible bool`, `is_repeatable bool`, `is_decision_blind bool`, `supports_section_progress bool`, `entry_semantics` (`first_entry_only\|repeatable`). `UNIQUE (org_id, program_id, key)`; `CHECK ((is_repeatable AND entry_semantics = 'repeatable') OR (NOT is_repeatable AND entry_semantics = 'first_entry_only'))` |
| `program_stage_section` | `(org_id, id) PK`, `program_id`, `stage_id`, `section_key text`, `label text`, `position int`. `UNIQUE (org_id, stage_id, section_key)` |
| `program_tag` | `(org_id, id) PK`, `program_id`, `dimension` (`angle\|format`), `slug text`, `label text`, `status` (`active\|deprecated`). `UNIQUE (org_id, program_id, dimension, slug)` |
| `campaign` | `(org_id, id) PK`, `program_id`, `key text`, `name text`, `starts_at timestamptz`, `ends_at timestamptz`, `status`. `UNIQUE (org_id, program_id, key)` |
| `source_bucket` | `(org_id, id) PK`, `program_id`, `default_campaign_id uuid NULL`, `key text CHECK (key NOT IN ('unattributed','direct','unregistered_link','site_origin_unknown'))`, `name text`, `channel_group text`, `sort_order int`, `is_nurture_default bool DEFAULT false`. `UNIQUE (org_id, program_id, key)` |
| `placement_ref` | `(org_id, id) PK`, `program_id`, `source_bucket_id`, `campaign_id uuid NULL`, `ref_code char(7)` (uppercase Crockford), `label text`, `is_universal_default bool`, `parent_placement_id uuid NULL`, `angle_tag_id uuid NULL`, `format_tag_id uuid NULL`, `published_form` (`wrapped\|direct\|both`), `is_nurture bool DEFAULT false`, `destination_id`, `manual_note text NULL`, `status` (`active\|retired`), `retired_at timestamptz NULL`, `version int DEFAULT 1`. Partial `UNIQUE (org_id, source_bucket_id) WHERE is_universal_default AND status = 'active'`; `CHECK (NOT is_universal_default OR (angle_tag_id IS NULL AND format_tag_id IS NULL))`; `UNIQUE (org_id, ref_code)` |
| `utm_match_rule` | `(org_id, id) PK`, `program_id`, `utm_source text`, `utm_medium text`, `placement_ref_id`, `effective_from timestamptz`, `created_by uuid`. Prospective-only promotion of `utm_only` |
| `short_binding` | `id uuid PK`, `host_id uuid FK → host`, `code text` (unprefixed `ref7`, `<org_slug>/<alias>` shared, or `<alias>` dedicated), `code_kind` (`canonical\|alias`), `org_id uuid`, `placement_ref_id uuid`, `status` (`active\|retired`), `schedule_json jsonb` (`ProgramState → { destination_id, path_override }`), `version int DEFAULT 1`. **Global `UNIQUE (host_id, code)`**. Every edit increments `version` and appends a `link_version` snapshot (precedence: `schedule_json` drives live edge routing; `link_version` records immutable historical attribution target) |
| `link_version` | `(org_id, id) PK`, `placement_ref_id`, `version int`, `destination_url text`, `campaign_id uuid NULL`, `source_bucket_id`, `angle_tag_key text NULL`, `format_tag_key text NULL`, `effective_from timestamptz`, `effective_to timestamptz NULL`. Append-only |
| `cost_entry` | `(org_id, id) PK`, `program_id`, `scope_kind` (`source_bucket\|placement_ref\|campaign\|shared_overhead`), `source_bucket_id uuid NULL`, `placement_ref_id uuid NULL`, `campaign_id uuid NULL`, `drop_key text NULL`, `period_start date`, `period_end date`, `entry_kind` (`preset\|actual`), `allocation_mode` (`additive\|carve_out`), `replaces_preset bool DEFAULT false`, `cash_cents bigint`, `labor_minutes int`, `labor_rate_cents_snapshot int NULL`, `in_kind_cents bigint DEFAULT 0`, `loaded_cents bigint GENERATED ALWAYS AS (cash_cents + ((labor_minutes::bigint * COALESCE(labor_rate_cents_snapshot, 0)::bigint + 30) / 60) + in_kind_cents) STORED`, `currency char(3)`, `status` (`active\|superseded`), `superseded_by_id uuid NULL`, `provenance`, `note text NULL`, `created_at`. CHECKs: `period_start <= period_end`, non-negative amounts, `labor_minutes = 0 OR labor_rate_cents_snapshot IS NOT NULL`, exactly matching non-null typed FK for `scope_kind`, trigger checks `currency = program.currency`. Partial `UNIQUE NULLS NOT DISTINCT` **`WHERE status = 'active'`** preventing duplicate `active` rows for `(org_id, program_id, scope_kind, source_bucket_id, placement_ref_id, campaign_id, drop_key, period_start, period_end, entry_kind)` |
| `subject` | `(org_id, id) PK`, `identity_namespace text`, `external_subject_id text`, `hmac_key_version int`, `ledger_hash text NULL` (`el_v<k>_<hex>`), `continuity_group_id uuid NULL`, `series_key text NULL`, `is_returning bool NULL`, `first_seen_program_id uuid`, `referrer_subject_id uuid NULL`, `opted_out_at timestamptz NULL`, `deleted_at timestamptz NULL`, `delete_by timestamptz NULL`. `UNIQUE (org_id, identity_namespace, external_subject_id)` |
| `erasure_tombstone` | `(org_id, ledger_hash) PK`, `identity_namespace text`, `erased_at timestamptz`, `reason text`. Checked on **every** live ingest + R2 DLQ replay (zero plaintext PII!) |
| `series_cohort_membership` | `(org_id, id) PK`, `series_key text`, `cohort_key text`, `program_id`, `origin_bucket_id uuid NULL`, `is_returning bool`, `referrer_cohort_key text NULL`, `stage_outcomes_json jsonb` (tenant-agnostic stage flags — zero hardcoded `submitted`/`attended`!), `ledger_hash text NULL`. `UNIQUE (org_id, series_key, cohort_key, program_id)`. Purged on `subject.deleted`! |
| `event` | **Monthly range-partitioned on `occurred_at` (UTC)** + monitored `DEFAULT` partition. PK `(org_id, occurred_at, id)`. Fields: `event_id text`, `event_type`, `schema_version int`, `program_id uuid NULL`, `connector_id uuid NULL`, `subject_id uuid NULL`, `click_origin`, `carry bool`, `traffic_class`, `device_class`, `ref_code text NULL`, `click_id text NULL`, `ref_integrity NULL`, `registry_status NULL`, `link_version_id uuid NULL`, `payload_json jsonb` (ZERO raw `external_subject_id` or emails!), `provenance`, `delete_by timestamptz NULL`. Zero inbound FKs |
| `event_dedupe` | **Monthly range-partitioned on UTC `bucket_month`** + monitored `DEFAULT` partition. PK `(org_id, bucket_month, source_namespace, dedupe_key text)`. Fields: `subject_id_hash text NULL` (scrubbed on erasure), `expires_at timestamptz` |
| `message_hash_log` | `(org_id, id) PK`, `connection_id uuid`, `program_id uuid`, `sg_message_id_hash text`, `hmac_key_version int`, `last_event_type text`, `occurred_at timestamptz`, `delete_by timestamptz NOT NULL` (`occurred_at + 30 days`) |
| `touch` | `(org_id, id) PK`, `program_id`, `subject_id`, `placement_ref_id uuid NULL`, `link_version_id uuid NULL`, `parent_placement_ref_id uuid NULL`, `click_id text NULL`, `touch_type` (`click\|relay\|referral\|utm_only`), `touch_class` (`click\|shared`), `click_origin` (`edge_redirect\|origin_arrival\|none`), `carry bool DEFAULT false`, `capture_hint_position text NULL` (capture-time hint **ignored** by attribution engine), `carried_by` (`url\|login_state\|cookie\|inline_conversion`), `ref_integrity`, `registry_status`, `is_nurture bool`, `utm_json jsonb NULL`, `arrived_at timestamptz`, `bound_at timestamptz`, `delete_by timestamptz NULL`. **Concurrency fixes:** (1) `UNIQUE (org_id, program_id, placement_ref_id, click_id) WHERE click_id IS NOT NULL AND touch_class = 'click'` (guarantees at most one `'click'`; loser retries as `'shared'`); (2) `UNIQUE (org_id, program_id, subject_id, placement_ref_id, click_id) WHERE click_id IS NOT NULL`; (3) `UNIQUE NULLS NOT DISTINCT (org_id, program_id, subject_id, placement_ref_id, arrived_at, carried_by) WHERE click_id IS NULL` (dedupes bare & `utm_only` binds!) |
| `conversion` | `(org_id, id) PK`, `program_id`, `subject_id`, `stage_id`, `occurrence_seq int DEFAULT 1`, `instance_key text DEFAULT 'default'`, `entered_at timestamptz` (anchored to first entry — stable on resubmission!), `current_state` (`active\|withdrawn\|declined\|deferred\|reversed`), `completed_section_keys text[] DEFAULT '{}'`, `current_section_key text NULL`, `furthest_section_position int NULL`, `last_active_at timestamptz NULL`, `self_reported_source text NULL`, `is_returning bool NULL`, `delete_by timestamptz NULL`. `UNIQUE (org_id, program_id, subject_id, stage_id, instance_key)` |
| `attribution_run` | `(org_id, id) PK`, `program_id`, `model_version text`, `code_sha text`, `window_days int` (`7\|30\|60`), `ingestion_watermark timestamptz`, `status` (`running\|committed\|failed\|superseded`), `started_at`, `committed_at NULL`. `UNIQUE (org_id, program_id, id)` |
| `attribution_credit` | `(org_id, run_id, id) PK`, `program_id`, `conversion_id`, `view` (`first_touch\|last_touch\|linear\|position_40_20_40\|time_decay_7d`), `credit_kind` (`attributed\|unattributed\|unregistered_utm\|relay_origin_unknown`), `touch_id uuid NULL`, `source_bucket_id uuid NULL`, `placement_ref_id uuid NULL`, `campaign_id uuid NULL`, `ref_integrity NULL`, `mixed_integrity bool DEFAULT false`, **`credit_micros integer NOT NULL CHECK (credit_micros >= 0 AND credit_micros <= 1000000)`**. When `credit_kind IN ('unattributed','unregistered_utm','relay_origin_unknown')`, `source_bucket_id`, `placement_ref_id`, and `campaign_id` are all `NULL` (`unregistered_utm` groups by `touch.utm_json->>'source'`, `touch.utm_json->>'medium'`). Composite FKs `(org_id, run_id) → attribution_run` and `(org_id, conversion_id) → conversion` (`ON DELETE CASCADE`). Pre-commit asserts `SUM(credit_micros) = 1000000` per `(run_id, conversion_id, view)` |
| `rollup_daily` | `id uuid PK`, `org_id`, `program_id`, `day date` (program IANA TZ), `source_bucket_id uuid NULL`, `placement_ref_id uuid NULL`, `campaign_id uuid NULL`, `click_origin`, `provenance`, `edge_clicks bigint`, `origin_arrivals bigint`, `carry_hits bigint`, `shared_touches bigint`, `unknown_ref_hits bigint`, `conversions_by_stage jsonb`, `cost_status` (`actual\|preset\|uncosted`), `cash_cents bigint NULL`, `loaded_cents bigint NULL`, `partial_cost bool`, `actual_partial bool`, `delete_by timestamptz NULL`. **`UNIQUE NULLS NOT DISTINCT (org_id, program_id, day, source_bucket_id, placement_ref_id, campaign_id, click_origin, provenance)`** |
| `rollup_sealed` | `(org_id, id) PK`, `program_id`, `sealed_at timestamptz`, `checksum_sha256 text`, `payload_json jsonb`, **`provenance text NOT NULL CHECK (provenance IN ('first_party','edge_measured','origin_measured','client_supplied'))`** (strict allowlist — blocks `NULL` and `linkedin_api`!) |
| `connection` | `(org_id, id) PK`, `program_id uuid NULL`, `connector_type text`, `display_name text`, `capability_manifest_json jsonb`, `config_json jsonb` (non-secret; incl. SendGrid public PEM & `allowed_categories[]`), `status` (`pending\|active\|error\|disabled`), `last_sync_at timestamptz NULL`, `last_test_status` (`pending\|ok\|failed\|null`), `last_test_at timestamptz NULL`, `last_error_class text NULL`, `created_at` |
| `connection_secret` | `(org_id, connection_id, secret_name) PK`, `provider text`, `key_version int`, `wrap_key_version int`, `ephemeral_pub_key bytea` (X25519 32 B), `wrap_nonce bytea` (12 B), `wrapped_dek bytea` (48 B incl. GCM tag), `ciphertext_nonce bytea` (12 B), `ciphertext bytea` (incl. GCM tag), `aad_canonical text` (`org_id\|provider\|key_version`), `last_four text`, `updated_at` |
| `sync_stream` | `(org_id, id) PK`, `connection_id`, `stream_key text`, `cursor_json jsonb`, `status` (`idle\|running\|error`), `last_success_at timestamptz NULL`, `last_error_class text NULL`, `updated_at`. `UNIQUE (org_id, connection_id, stream_key)` |
| `external_object` | `(org_id, id) PK`, `connection_id`, `object_type text`, `external_id text`, `parent_external_id text NULL`, `published_at timestamptz NULL`, `metadata_json jsonb`, `provenance`, `delete_by timestamptz NULL`. `UNIQUE (org_id, connection_id, object_type, external_id)` |
| `metric_snapshot` | `(org_id, id) PK`, `connection_id`, `external_object_id uuid NULL`, `metric_key text`, `metric_value numeric`, `window_start timestamptz`, `window_end timestamptz`, `observed_at timestamptz`, `provisional bool`, `provenance`, `delete_by timestamptz NULL` |
| `r2_replay_watermark` | `bucket_prefix text PK` (non-tenant infra table; `app_worker` only), `last_object_key text NULL`, `last_object_etag text NULL`, `processed_count bigint DEFAULT 0`, `quarantined_count bigint DEFAULT 0`, `updated_at timestamptz` |
| `contact_lead`, `partner`, `segment`, `experiment`, `assignment`, `insight`, `learning` | Standard `(org_id, id)` tenant tables. `contact_lead`: `email_enc`, `name_enc`, `consent_at`, `consent_channel`, `opted_out_at`, `unsubscribed_at`, `last_click_at`, `warmth_tier`, `delete_by` (zero per-person FK to `subject`; encrypted PII) |
| **External `erasure_ledger`** | **Outside Postgres backup domain** (Azure Blob Storage immutable per-entry objects *or* separate R2 bucket — never assume R2 in-place append!). Key format: `erasure/<org_id>/<YYYY>/<MM>/<DD>/<ledger_seq>_<entry_id>.json`. Body: `{ ledger_seq, erased_at, org_id, identity_namespace, ledger_kid, subject_keyed_hash, reason }` |

### 5.3 Conversion State Machine, Cost Math & Retention Rules

**Conversion transitions (`state_action`):**

| Action | Allowed Prior State | Result `current_state` | Notes |
|---|---|---|---|
| `entered` | *(none)* | `active` | Sets `entered_at = occurred_at` (anchored permanently for cohort day!) |
| `withdrawn` | `active` | `withdrawn` | Requires `program_stage.is_reversible = true` (else `invalid_state_action`). Excluded from active attribution credits on rerun |
| `resubmitted` | `withdrawn`, `deferred`, `declined` | `active` | Keeps original `entered_at`; increments history in `event` only (zero recount to 2!) |
| `declined` | `active` | `declined` | Requires `is_reversible = true`; excluded from active numerator |
| `deferred` | `active` | `deferred` | Excluded from active numerator until `resubmitted` |
| `reversed` | `active` | `reversed` | Requires `is_reversible = true` (e.g., refund); excluded from active numerator |

- `is_funnel_eligible = false` stages are excluded from forward CVR and funnel numerator (tracked in reversal metrics).
- `is_repeatable = true` assigns unique `instance_key` (e.g., order ID) + monotonic `occurrence_seq`.

**Cost supersession & partial-child arithmetic:**
- Drop-level `actual` matching `(scope_kind, typed_scope_fk, drop_key)` marks the matching `preset` row `status = 'superseded'`, `superseded_by_id = actual.id`. Only `status = 'active'` rows enter rollups.
- Child `placement_ref` `actual` inside a parent bucket's active `drop_key` preset:
  - `allocation_mode = 'carve_out'` (default when `replaces_preset = false`): parent residual = `max(0, bucket_preset - SUM(child_carve_out))`. If `SUM(child_carve_out) < bucket_preset`, set `actual_partial = true` warning. If `SUM(child_carve_out) > bucket_preset`, parent residual = `0` and bucket total = `SUM(child_carve_out)`.
  - `allocation_mode = 'additive'`: child spend adds on top of parent total.
  - `replaces_preset = true`: marks parent preset `status = 'superseded'`.
- Zero active rows → `cost_status = 'uncosted'`, `cash_cents = NULL`, `loaded_cents = NULL` → renders **`—`**. Explicit `$0.00` `actual` renders **`$0.00`**.

**Erasure HMAC, key retention, live tombstones & partition pre-creation:**
- `subject_keyed_hash = "el_v" || ledger_kid || "_" || hex(HMAC-SHA256(ledger_key[ledger_kid], "waggle.erasure.v1\0" || lowercase_uuid(org_id) || "\0" || identity_namespace || "\0" || external_subject_id))`.
- Retain every `ledger_kid` for **`>= max(pg_backup_retention_days + 30d, 65d)`**.
- On `subject.deleted`: delete `subject`, `touch`, `conversion` (cascades `attribution_credit`, preserving `SUM(credit_micros) = 1000000` on all remaining conversions!), `series_cohort_membership`; scrub `event_dedupe.subject_id_hash`; scrub `event.payload_json` & R2 `quarantine/` payloads containing `external_subject_id`; insert `erasure_tombstone`; append external `erasure_ledger` entry; enqueue unsealed rollup rebuild.
- **Partition pre-creation:** Daily narrow `migrator` job creates next 3 UTC months of `event` and `event_dedupe` partitions, enables `FORCE ROW LEVEL SECURITY` + tenant policy on each before writes, and alerts if either `DEFAULT` partition has `> 0` rows.
- **`event_dedupe` retention:** Retain `>= 13 months` while `program.program_end_at IS NULL` (active program); after close, drop partitions past `max(13m, closed window)` respecting retention limits.

**Retention matrix:**

| Data class | Retention / Delete-by |
|---|---|
| Raw IP address | **Never stored** (daily-salted in-memory hash only) |
| Ref cookie / Login-state pending refs | 60 days or bind/logout/opt-out · Login attempt expiry |
| Failed webhook bodies | `0 s` (`401`, counter only) |
| Redacted raw payloads / `sg_message_id` hash | 30 days |
| Edge clicks & origin arrivals | 13 months |
| Subject linkage & per-subject events | `program_end_at + 24 months` (or immediate on erasure; ≤30d SLA) |
| Contact leads | Withdrawal or 24 months post-activity |
| `linkedin_api` (incl. every derived copy) | Org profile **56 days (8w)**; posts/metadata **180 days (6m)**; page admin/reporting **365 days (1y)**; member data **never imported** |
| `client_supplied` CSV & non-LinkedIn aggregates | Indefinite |

---

## 6. Metrics, Attribution, Suppression & Reconciliation

- **Cost formulas:** `Cash` and `Loaded = cash + round_half_up(labor_minutes × rate_cents / 60) + in_kind`. Shared overhead excluded from channel rows (labeled separately in program total). **`Total` row cost/goal coverage rule:** `SUM(costed bucket loaded_cents) ÷ SUM(costed bucket goals)` with mandatory label **`(X of Y buckets costed)`** (never dilute costed spend across uncosted or `Unattributed` goals!).
- **Cohort rates & DST rule:** Group by entry day in program IANA timezone. **`D+7` = 7 calendar days** in program IANA timezone (e.g., `2026-11-01` → `2026-11-08` across 23h/25h DST days). Immature cohorts excluded from rankings and marked `Immature`.
- **Single-writer pure attribution (`packages/attribution`, zero I/O):** Computes `credit_micros` up to `ingestion_watermark`. **Exact conservation:** `SUM(credit_micros) = 1_000_000` per `(run_id, conversion_id, view)` for **every active funnel-eligible conversion** (including `unattributed` → single row `credit_micros = 1_000_000`). **Deterministic largest-remainder rounding** for fractional views (`linear`, `position_40_20_40`, `time_decay_7d`): floor each share to integer micros, distribute leftover `1_000_000 - SUM(floor)` one micro at a time by descending fractional remainder (ties broken by earliest `arrived_at`, then ascending `touch.id` UUID). Atomic swap acquires `pg_advisory_xact_lock(hashtextextended(org_id || ':' || program_id, 0))`, commits `attribution_run`, and updates `program.active_attribution_run_id`.
- **Two primary views side by side:** `first_touch` ("What brought them in") and `last_touch` ("What got them to act", non-nurture). `Model-sensitive` triggers when **rank flips OR `(|first - last| / max(first, last) >= 0.20 AND max(first, last) >= 15)`**. Windows: `30d` default (`7d`, `60d`). Comparison models warn `"Built on first/last pre-login paths"`. ML attribution locked until `>= 300` outcomes and `>= 20%` multi-touch paths.
- **Suppression & uncertainty (two distinct thresholds):**
  - `SMALL_SAMPLE_SUPPRESS_N = 10`: Aggregate views (`Overview`, `Learnings`, public/sponsor recaps) hide cells `1..9` as `<10` and apply deterministic complementary secondary suppression on **fixed canonical tables only** (hide the next-smallest non-zero cell in any row/column containing exactly one `<10` cell). **Internal operational views (`Links`, `Incomplete`) are explicitly exempt** so small buckets remain actionable. Document difference-attack limit; freeze filter combos on public recaps.
  - `SMALL_SAMPLE_CI_MIN_N = 30`: Show counts + CIs (`"at least this uncertain"` due to clustering); suppress rankings.
- **Reconciliation gap formula:** `gap_pct = abs(origin_daily_active - core_ingested_active) / max(origin_daily_active, core_ingested_active, 1) * 100` (`0` when both `0`). `> 1.0%` warns; **`> 5.0%` hides affected rankings**.
- **Glossary constraints:** `CPM` (`views` on IG); `CPC` (names `click_origin`; `—` if `none`/`mixed`); `CPL` (new contacts vs. new subjects separate); `CPA` (names stage); `CPV`/`CPE` (within-platform only); `Reach` (never summed across days/channels); `CTR` (platform vs. ours separate); `CVR` (cohort + counts); `Bounce rate` (PostHog `Reported` only); `CAC` (loaded ÷ first-time converters/attendees); `LTV` (return rate until 2–3 cycles); `ROI` (off until value set); `ROAS`/`AOV` (paid/sponsor only); `North star` (loaded incl. overhead ÷ terminal/attended). Selection/accept rate is audience fit only — never marketing performance.
- **Cross-cycle retention & referrals:** Uses `series_key`, `is_returning`, `referrer_subject_id`, and `series_cohort_membership` (conditioned on Cycle N milestone, splitting acquisition vs. reactivation).
- **Experiments (Phase 4):** Declared unit (individual/cluster), pre-registration, design effect `1 + (m - 1)ρ`, randomization inference, A/A + SRM, `gbstats` CI cross-check, identical `click_origin` across arms, holdout ≤20%, never randomize decisions or withhold final deadline notice.

---

## 7. UI, Navigation, Dark Hairline Tokens, QR & Honesty Contract

### 7.1 Locked Visual Grammar (WCAG 2.2 AA Verified)

- **Surfaces:** `#0e0e0e` canvas, `#141414` rail/surface/drawer, `#1c1c1c` hover/active, `#171717` sticky header/reconciliation strip, `#e8e8e8` primary button fill (`#0e0e0e` ink, `15.76:1`), `#2a1e13` steepest-drop tint, **`#ffffff` QR island** (immune to dark mode, `forced-color-adjust: none`). Zero drop shadows (`box-shadow: none`), zero rounded cards wrapping tables, zero filled pill farms, zero area gradients or decorative animations (`prefers-reduced-motion` → `0ms`).
- **Borders (SC 1.4.11 fixed):** Decorative dividers `1px solid rgba(255,255,255,0.08)` (`~1.20:1`, exempt decorative only); chart gridlines `rgba(255,255,255,0.06)`; **interactive control borders `#6e6e6e` (`≥3.34:1`)**; steepest-drop border `#8c5f2f` (`≥3.08:1`); **keyboard `:focus-visible` `#8ab4f8` (`2px solid`, `≥8.09:1`)**.
- **Text & semantic dots (`6×6px` dot + muted text, never filled pills):** `#f0f0f0` primary, `#a8a8a8` secondary, `#949494` mono, `#8a8a8a` muted (`≥4.94:1` on all 3 grounds), `#6b6b6b` disabled-only; semantic `#6ec89b` (`Measured`), `#7ab3e8` (`Estimated`), `#e5ad5b` (`Stale`/`Immature`/`Bare`), `#e8aa63` (`Steepest drop`), `#9e9ea6` (`Small sample`/`Unavailable`), `#b59be8` (`Model-sensitive`), `#eb7c7c` (`Error`/`Retired`).
- **Typography & density:** Sans UI (`Inter`), mono refs/URLs/timestamps (`JetBrains Mono`), right-aligned `tabular-nums` on every metric/currency/rate. Two refinements only within this grammar: **`Comfortable`** (default, 42px row) and **`Compact`** (34px row). **Autonomous lane rule:** `L5` builds both densities directly without blocking on mid-run human screenshot approval.

### 7.2 Exact 5-Item Navigation & Screens

1. **`Links`** (`/programs/:id/links`, landing default): Program tabs in top bar; single-row control bar; dynamic `bucket_group` tabs; 7 columns max (`SOURCE BUCKET`, `LINK / ORIGIN`, `CLICKS / SCANS`, `STARTED`, `SUBMITTED`/goal, `CONV. %`, `LOADED|CASH COST / GOAL`); parent bucket + optional child sub-links; mixed-origin split sub-rows (`blended CPC = —`); `Unattributed` pinned bottom residual (no link/QR); `Unregistered link` (`utm_only`) separate w/ **"Promote to placement"**; flat right-hand inspector drawer (QR island, funnel, First vs. Last Touch, explicit cost formula w/ post-event stage cost hidden until closed & denominator count always printed, `Manual note (unverified)`, split `Last click` vs. `Last conversion sync`, `link_version` history).
2. **`Incomplete`** (`/programs/:id/incomplete`, Cal Hacks preset label **`Stalled Apps`**): **4-state capability gating:**
   - `!supports_stage_progress` → **hidden from rail** (direct visit redirects to `/links`).
   - `supports_stage_progress` only (or lacks `outreach` / active review mutex) → **Aggregate-only** (Funnel drop-off edge vs. node + exact Reconciliation Strip + aggregate table; PII locked with explicit gate reason).
   - `+ supports_incomplete_pii_lookup + outreach` + no mutex → **Operational PII read** (on-demand `POST /incomplete`, `no-store`, exact hours `<72h`, `Unattributed` included, clear selection on filter change, page-only header checkbox, zero essays/resumes/opens, CSV export gated on `can_export_contacts`).
   - `+ supports_origin_reminders` → **Reminder execution** (`POST /incomplete/reminders`, locked templates, holdout `0..20%`, cooldown `>=72h`).
3. **`Overview`** (`/programs/:id/overview`): Sub-tabs `Now`, `Pace & Funnel`, `Attribution`, `Data Health` (incl. cross-screen reconciliation invariant + `linkedin_api` expiry), conditional `Contacts` (aggregate batch metrics, **zero per-person opens**) & `Partners`. Deterministic templated headline (never LLM).
4. **`Learnings`** (`/programs/:id/learnings`): `Retention & Referrals`, `Creative Tags` (child sub-links only; M0 clicks-only lock), `Cycle Seal` (`rollup_sealed`, excludes `linkedin_api`).
5. **`Settings`** (`/settings`): `Organization & Programs`, `Stages`, `Tags`, `Cost Presets`, `Connectors & Capabilities` (async `testConnection` job polling), `Roles & Access` (mutex), `Privacy, Retention & Audit`, `Display & Presets`.

### 7.3 Section-Progress Bitmask, Split Warmth Ladders & QR Floor

- **Section-progress contract (replaces scalar-only `furthest_section`):** Emit `completed_section_keys[]` (excluding account creation; e.g., `4` sections, not `5`). Render discrete square blocks (solid = done, dashed+dot = skipped, hollow = incomplete) + text `2/4 done · missing: Essays, Resume` or `2/4 done · skipped: Essays`.
- **Two strictly separate deterministic warmth ladders (zero 0–100 scores):**
  - `subject` (`warmth_population = 'subject'`): `Terminal` · `Stalled — Deep` (`>=2` sections, idle `> threshold`) · `Stalled — Early` (`0–1` sections, idle `> threshold`) · `Active — Deep` · `Active — Early` · `Account Only`. Anti-tautology rule: lift shown only within-tier from randomized holdouts!
  - `contact_lead` (`warmth_population = 'contact_lead'`): `Unsubscribed / Suppressed` · `Warm` (opt-in + `>=1` M2 click or `>=2` visits `<=14d`) · `Cool / Dormant` (`15–60d`) · `Cold` (0 clicks in M2) · **`Unobservable`** (when cookie tracking off — never fabricate `Cold`).
- **QR specification:** Uppercase bare canonical wrapped URL (e.g., `HTTPS://GO.EXAMPLE-ORG.TEST/7K3QXMT`, 35 chars). ECC **`Q` (25%)** for print/offline, **`M` (15%)** minimum screen-only; zero center logos in core MVP. Pure `#000000` on `#ffffff` with **`>= 4`-module quiet zone** baked into preview SVG, downloaded SVG, and PNG (`1024×1024` / `2048×2048`). Rendered via **pure-JS** `qrcode` + `pngjs` + `jsqr` automated decode gate (zero native `canvas`/`sharp`).

---

## 8. Security, Privacy, Vault & Compliance Rules

1. **Vault asymmetric wrapping (`packages/vault`):** Exact scheme = **X25519 ephemeral key agreement + HKDF-SHA256 (`info = "waggle.vault.wrap.v1|" || org_id || "|" || provider || "|" || key_version`) + AES-256-GCM DEK wrap**, encrypting secret payload with per-secret DEK and AAD `org_id|provider|key_version`. `app_web` holds **`VAULT_WRAP_PUBLIC_KEY_B64` only** (encrypt-only); `app_worker` holds **`VAULT_WRAP_PRIVATE_KEYS_JSON` only** (decrypt + `vault.rewrap` job).
   - **Honest scope of `app_web` secrets:** `app_web` does **NOT** decrypt outbound connector credentials (`connection_secret`), **but DOES hold:** (a) `INGEST_HMAC_KEY_B64` (separate key strictly for inbound `POST /v1/ingest/events` HMAC verification), (b) `INCOMPLETE_SERVICE_TOKEN` + `INCOMPLETE_ASSERTION_PRIVATE_KEY_B64` (for transient `/incomplete` PII proxy), and (c) `REGISTRY_SIGNING_PRIVATE_KEY_B64` (Ed25519 snapshot signer). Managed KMS required before open Phase 5 signup.
2. **Server-side step-up auth:** Sensitive mutations (secret rotation, role changes, privacy mode change) require **`now - session.auth_time <= 300s`** (5 min); CSV export requires **`<= 900s`** (15 min). **Never** trust a client-supplied `stepUp: true` boolean.
3. **RBAC & review-window mutex:** Exact 8 roles (`owner|admin|marketer|outreach|reviewer|analyst|volunteer|partner`) + `can_export_contacts`. `owner`/`admin` **DO NOT** implicitly bypass `outreach` / `/incomplete` checks during `review_window_active = true`. DB trigger blocks dual `outreach`/`reviewer` grants on active-review programs. *Honest note:* does not stop dual personal accounts or pre-review laptop CSVs — pair with cutoff policy, watermarking, and `audit_log`.
4. **`linkedin_api` runtime taint firewall (`ProvenanceFirewallPort`):** SQL `CHECK` on `rollup_sealed` is necessary but NOT sufficient. Every query/aggregation/cycle-seal/AI/MCP path runs through `ProvenanceFirewallPort`, which rejects any input lineage containing `provenance = 'linkedin_api'` (even if re-stamped `estimated`/`first_party`). Verified by dynamic-join canary `CANARY_LI_9F3A2B` (`TM-SEC-16`).
5. **Redirect / SSRF / AI / CSV hygiene:** `go.` allowlist parses URL, enforces `https`, punycode exact-host match, `destination.allowed_path_prefixes`, rejects userinfo/non-default port/nested `next`, admin approved. Outbound user URLs block private/link-local IPs with DNS re-check. AI/MCP enforces zero tools, citation verification, prompt injection treated as data.
6. **Public-repo scanning:** `scripts/verify/check-secrets.sh` and `check-no-pii.sh` run in **`B0`**, scan the **entire repo** (not just `fixtures/`), block Azure subscription/tenant UUIDs, storage account names, DNS zone IDs, real hostnames, sponsor/friend names, and emails outside allowlisted `@example.test` / `@example.invalid` / `@example.com`. Dynamic runtime secret canaries only (never commit fake key strings).
7. **Pre-launch M2 production checklist (gate only):** (1) Origin policy amended (cookie, attribution, hosting, transient `/incomplete` PII), (2) notice email/window completed if required, (3) non-US/GPC `cookie_mode` set, (4) origin opt-out live, (5) marketing-site cookie notice live, (6) canary + erasure drills passed, (7) `program.privacy_policy_approved_at` + version recorded.
8. **Explicit non-claims:** `ver=0x1` HMAC does not defeat a malicious tenant operator holding their own origin verifier key; review-window mutex does not prevent second accounts or downloaded CSVs; static import lints do not substitute for runtime `linkedin_api` canaries.

---

## 9. Repo Layout, Ports, Route Ownership, DB Migrations & Orchestration

### 9.1 Canonical Monorepo Tree & Stack Rulings

- **Web API framework:** **Next.js App Router Route Handlers** inside `apps/web` *(Hono retired — single Docker image, single port, shared Better Auth + `app_web` pool).*
- **DB query layer:** **Raw numbered `.sql` migrations + Kysely typed query wrapper over `pg.Pool`** *(zero Drizzle `_journal.json` merge conflicts).*
- **Pre-installed frozen `pnpm-lock.yaml` (`B0`):** `next`, `react`, `react-dom`, `tailwindcss@4`, `typescript`, `vitest`, `fast-check`, `zod`, `kysely`, `pg`, `graphile-worker`, `better-auth`, `qrcode`, `pngjs`, `jsqr`, `@noble/hashes`, `@noble/curves`, `@aws-sdk/client-s3`, `@azure/storage-blob`, `wrangler`, `miniflare`, `gbstats`.

```text
apps/
  web/         # Next.js App Router UI + Route Handlers + landing middleware (app_web pool)
  edge/        # CF Worker redirect + DLQ Consumer Worker + wrangler.toml.example (L2 owns!)
  worker/      # ACA Job Graphile Worker runOnce + scheduled governance jobs (app_worker pool)
packages/
  contracts/   # Zod schemas, wire codecs, ref vectors, HTTP DTOs, constants.ts, env.ts, ports.ts
  db/          # Raw numbered SQL migrations, out-of-order runner, Kysely types, withTenantTx
  auth/        # Better Auth, RBAC, review-window mutex, DB rate limiter, audit reader
  vault/       # X25519+HKDF+AES-256-GCM encrypt (web pubkey) / decrypt+rewrap (worker privkey)
  traffic/     # UA/bot/prefetch classifier, daily-salted in-memory IP hash (Web Crypto safe)
  qr/          # Pure-JS SVG/PNG QR generator + pngjs/jsqr decode verifier
  connector-sdk/
  connectors/{hive, sendgrid}/
  conversion-sdk/  # Generic origin middleware, /r/, cookie, login-state, outbox, registry pull, /incomplete client
  attribution/     # Pure zero-I/O attribution engine (credit_micros)
  metrics/         # Cost math, supersession, cohorts, warmth, suppression, reconciliation
  ingest/          # Batch/edge ingest validator, dedupe, tombstone check, utm_only promotion
  governance/      # External erasure_ledger (Blob/R2 S3), retention purge, cycle seal, provenance firewall
  simulator/       # Hive-like & non-Hive origin simulators, fake /incomplete, fake SendGrid
  ui/              # Locked dark-hairline CSS tokens & shared accessible primitives
infra/{docker, bicep, fixtures/golden}
scripts/verify/{check-secrets.sh, check-no-pii.sh, check-core-purity.sh}
.claude/{agents, skills}
```

### 9.2 Out-of-Order-Safe SQL Migration Ordering

`public.schema_migrations(filename text PK, sha256 text NOT NULL, applied_at timestamptz NOT NULL)`. Runner sorts all `*.sql` numerically, verifies checksum of already-applied files, and applies any missing filename in ascending order — safe when `L3` (`0030`) merges before `L2` (`0020`). Slots: `0001–0009` (`B0`), `0010–0019` (`L1`), `0020–0029` (`L2`), `0030–0039` (`L3`), `0040–0049` (`L4`), `0050–0059` (reserved/BFF), `0060–0069` (`L6`).

### 9.3 Frozen Inter-Package Ports (`packages/contracts/src/ports.ts`)

```ts
export interface AuthGuardPort {
  requireSession(req: Request): Promise<{ userId: string; authTimeUnix: number }>;
  requireRole(ctx: { userId: string; orgId: string; programId?: string }, roles: Role[]): Promise<void>;
  assertOutreachAllowed(ctx: { userId: string; orgId: string; programId: string; requireExport?: boolean }): Promise<void>;
  assertStepUp(authTimeUnix: number, maxAgeSec: number, nowUnix: number): void;
}
export interface VaultPort {
  encryptSecret(aad: VaultAad, plaintext: Uint8Array): Promise<WrappedSecretEnvelope>; // web + worker
  decryptSecret(aad: VaultAad, env: WrappedSecretEnvelope): Promise<Uint8Array>;      // worker only
  rewrapSecret(aad: VaultAad, env: WrappedSecretEnvelope, targetWrapKid: number): Promise<WrappedSecretEnvelope>; // worker only
}
export interface EdgePublisherPort {
  publishBinding(b: EdgeBindingKvValue, hostId: string, codeNorm: string): Promise<{ written: boolean }>;
  publishProgramState(programId: string, s: ProgramStateKvValue): Promise<{ written: boolean }>;
  buildRegistrySnapshot(orgId: string, programKey: string): Promise<SignedRegistrySnapshot>;
}
export interface R2ReplayNodePort { // Pure Node S3-compatible HTTP client — NEVER Workers R2Bucket!
  listShards(prefix: string, afterKey: string | null, limit: number): Promise<R2ShardRef[]>;
  replayShard(shard: R2ShardRef, onRecord: (r: unknown, line: number) => Promise<'ok'|'dup'|'quarantine'>): Promise<ShardResult>;
  writeQuarantine(key: string, payload: ScrubbedQuarantineRecord): Promise<void>;
  getWatermark(prefix: string): Promise<ReplayWatermark | null>;
  setWatermark(wm: ReplayWatermark): Promise<void>;
}
export interface QrRendererPort {
  renderSvg(urlUpper: string, ecc: 'M' | 'Q'): Promise<string>;
  renderPng(urlUpper: string, ecc: 'M' | 'Q', sizePx: 1024 | 2048): Promise<Uint8Array>;
  verifyDecode(bytes: Uint8Array, format: 'svg' | 'png', expectedUrlUpper: string): Promise<boolean>;
}
export interface AttributionEnginePort {
  computeRunCredits(input: AttributionInput): AttributionCreditRow[]; // pure, zero I/O
}
export interface MetricsEnginePort {
  computeCostBreakdown(entries: CostEntry[], scope: CostScope): CostBreakdown;
  computeWarmth(pop: 'subject' | 'contact_lead', input: WarmthInput): WarmthResult;
  computeReconciliation(originActive: number, coreActive: number): ReconciliationResult;
  applySuppression(table: CanonicalAggregateTable, minN: number): SuppressedTable;
}
export interface ErasureLedgerPort {
  hashSubjectId(orgId: string, namespace: string, externalSubjectId: string, kid?: number): string;
  appendEntry(entry: Omit<ErasureLedgerEntry, 'ledger_seq'>): Promise<ErasureLedgerEntry>;
  listEntriesSince(afterSeq: number): Promise<ErasureLedgerEntry[]>;
}
export interface ProvenanceFirewallPort {
  assertNoLinkedinTaint(inputProvenances: Iterable<Provenance>): void;
  filterAiMcpRows<T extends { provenance: Provenance }>(rows: T[]): T[];
  buildSealedRollup(inputs: SealedInput[]): SealedRollupPayload;
}
export interface IngestPipelinePort {
  ingestBatch(ctx: IngestAuthContext, batch: IngestBatchRequest): Promise<IngestBatchResponse>;
  ingestEdgeBatch(ctx: EdgeAuthContext, batch: EdgeBatchRequest): Promise<IngestBatchResponse>;
  checkTombstone(orgId: string, ledgerHash: string): Promise<boolean>;
}
export interface RateLimitPort {
  consume(orgId: string, bucketKey: string, limit: number, windowSec: number): Promise<{ allowed: boolean; retryAfterSec: number }>;
}
```

### 9.4 Complete HTTP Route & File Ownership Map (Zero Unowned Routes)

| Lane (Branch) | Owned Routes / Files |
|---|---|
| **`B0`** (base `5850c4e`) | `apps/web/src/{middleware.ts, app/layout.tsx, app/api/health/route.ts}`, `apps/web/{next.config.ts, package.json}`, `packages/contracts/**`, `packages/db/{migrations/0001_*, src/**}`, `infra/fixtures/golden/**`, `scripts/verify/**`, root `package.json` |
| **`L1`** (`lane/L1-auth-connectors`) | `/api/auth/[...all]`, `/api/audit`, `/api/settings/{roles, connections, api-keys}/**`, `packages/{auth, vault, connector-sdk}/**`, migrations `0010–0019` |
| **`L2`** (`lane/L2-edge-qr`) | `/api/qr/[placementRefId]`, `/api/links/[id]/publish`, `apps/edge/**` (incl. `wrangler.toml.example` & DLQ Consumer Worker), `packages/qr/**`, migrations `0020–0029` |
| **`L3`** (`lane/L3-engines`) | `/api/{programs, campaigns, source-buckets, links, costs, tags, stages, views}/**` (incl. `POST /api/links/promote-utm`), `packages/{attribution, metrics}/**`, migrations `0030–0039` |
| **`L4`** (`lane/L4-sdk-ingest`) | `/api/v1/ingest/events` (Next rewrite `/v1/ingest/events`), `/api/v1/registry/[programKey]` (rewrite `/v1/registry/[programKey]`), `/api/ingest/edge`, `/api/webhooks/sendgrid/[connectionId]`, `packages/{conversion-sdk, ingest, connectors/hive, connectors/sendgrid, simulator, traffic}/**`, migrations `0040–0049` |
| **`L5`** (`lane/L5-ui`) | Pages `/programs/[programId]/{links, incomplete, overview, learnings}`, `/settings`, `POST /api/incomplete`, `POST /api/incomplete/export`, `POST /api/incomplete/reminders`, `packages/ui/**` *(uses `apps/web/src/lib/qr-stub/` only if `L2` unmerged)* |
| **`L6`** (`lane/L6-worker-retention`) | `apps/worker/**` (`runOnce`, `edge.r2_replay`, `attribution.rerun`, `retention.purge`, `erasure.replay`, `connector.test_connection`, `connector.sync`, `vault.rewrap`, `cycle.seal`), `packages/governance/**`, migrations `0060–0069` |
| **`L7`** (`lane/L7-infra-ci`) | `infra/{docker, bicep}/**`, `.github/workflows/**`, `docs/deploy/**` *(NO ownership of `apps/edge/wrangler.toml.example` or `scripts/verify/*`)* |

### 9.5 Canonical Environment Variable Table

| Variable | Runtime Scope | Purpose |
|---|---|---|
| `DATABASE_URL` / `DB_POOL_MAX` | `web` (`6`) | `app_web` login pool (shared w/ Better Auth) |
| `WORKER_DATABASE_URL` / `WORKER_POOL_MAX` | `worker` (`4`) | `app_worker` login pool (overrides graphile-worker default `10`) |
| `MIGRATOR_DATABASE_URL` | deploy/maint only | DDL + `graphile_worker` install + monthly partition pre-create |
| `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | `web` | Better Auth sessions + exact OAuth callback origin |
| `VAULT_WRAP_PUBLIC_KEY_B64` | `web`, `worker` | X25519 public key (encrypt-only in `web`) |
| `VAULT_WRAP_PRIVATE_KEYS_JSON` | **`worker` only** | X25519 private key ring (`{kid: privB64}`) |
| `INGEST_HMAC_KEY_B64` | `web` | AES-256-GCM key decrypting `api_key.signing_secret_enc` (separate from vault!) |
| `REGISTRY_SIGNING_PRIVATE_KEY_B64` | `web` | Ed25519 signer for `GET /v1/registry/[programKey]` |
| `CLICK_REF_EDGE_KEYS_JSON` | `edge`, `web` (registry dist) | `{ org_id: { active_kid, keys: { kid: b64 } } }` |
| `CLICK_REF_ORIGIN_KEYS_JSON` | origin SDK, `web` (verify) | Separate `mint_source = origin` keyring |
| `SUBJECT_HMAC_KEYS_JSON` | origin SDK | Versioned subject pseudonym HMAC keys |
| `COOKIE_HMAC_KEYS_JSON` | origin SDK | Origin `__Host-` cookie signing keyring (`>= 74d` retention) |
| `MESSAGE_HASH_KEY_B64` | `web`, `worker` | Keyed HMAC for 30d `message_hash_log.sg_message_id_hash` |
| `ERASURE_LEDGER_KEYS_JSON` | `web` (tombstone check), `worker` | Versioned ledger HMAC keys (`>= max backup + 30d`) |
| `ERASURE_LEDGER_BACKEND`, `_BUCKET`, `_ENDPOINT` | `worker` (`web` health) | `azure_blob \| r2_s3` (strictly outside PG backup domain) |
| `EDGE_INGEST_BEARER_TOKEN`, `EDGE_INGEST_HMAC_SECRET` | `edge` push, `web` | Push-time HMAC auth for `POST /api/ingest/edge` |
| `R2_DLQ_BUCKET`, `R2_DLQ_ENDPOINT`, `R2_DLQ_PREFIX` | `edge` DLQ worker, `worker` | Node/S3-compatible DLQ shard replay |
| `INCOMPLETE_ORIGIN_URL`, `INCOMPLETE_SERVICE_TOKEN`, `INCOMPLETE_ASSERTION_PRIVATE_KEY_B64` | `web` | On-demand `/incomplete` & reminders proxy |

### 9.6 Hardware-Safe Orchestration & Lane Rules

- **Models:** Opus 5.6 + `ultracode` (no fast mode) for `B0`, `L1`, `L3`, `L4`, `L6`; Fable 5.2 + `ultracode` (non-fast) for synthesis/review; lighter/fast model OK for `L7` (YAML/Bicep/docs); blind red team: **Antigravity Helium XHigh**. *(2× promo context noted, but local RAM/CPU is the true bottleneck.)*
- **Concurrency cap:** Max **2 concurrent heavy-build lanes** on 2-vCPU / 7.7 GiB / 0-swap hosts (2–3 waves across two 5-hour windows).
- **Isolation:** Per-lane `TEST_DATABASE_URL` (`waggle_L1..L7`), `WEB_PORT` (`3001..3007`), `EDGE_PORT` (`8781..8787`), shared `PNPM_STORE_DIR`, no `git branch -D` in launchers, `flock` on `lanes.json`, prompt via stdin, `pnpm --filter <owned-pkgs...>` inside lanes, write **≤80-line** `<LANE>_REPORT.md` (`BOOTSTRAP_REPORT.md` for `B0`) to satisfy checkpoint tracking. Never point coding lanes at `working_merge.md`. Verify `git log b0-green..HEAD` empty and `git diff --name-only b0-green` strictly inside owned paths before merging.

---

## 10. Deployment & Operational Envelope

- **Local Dev & CI (`$0`):** Docker Compose — PostgreSQL 16 (env-driven creds, zero hardcoded passwords!), `web`, `worker`, Miniflare/Wrangler (`KV`, `Queues`, `R2`), Hive-like & non-Hive origin simulators, fake `/incomplete`, fake SendGrid.
- **Minimal Production Pilot (`$5/mo` cash + `~$16–34/mo` gross Azure credits):**
  - **CF Workers Paid (`$5/mo`):** KV, Queues, R2 free tier, CF for SaaS (100 free hostnames + auto-reap stale `pending`), free WAF rate limits. **No Workers Free** (daily cutoff + 24h queue cap), **no D1**.
  - **CF Queue → DLQ → R2 topology (fixes silent data-loss & cold-start traps):**
    - Push consumer (`waggle-clicks`): `max_batch_size: 100`, `max_batch_timeout: 30s`, `max_concurrency: 2`, HTTP fetch timeout **`30s`** (exceeds ACA 5–15s cold start!), `max_retries: 5`, jittered `retry_delay` (`30s, 60s, 180s, 420s, 900s`). Signs HMAC at push time.
    - **CF Queues DLQ is another Queue** (`waggle-clicks-dlq`), NOT R2! Explicit **DLQ Consumer Worker** drains `waggle-clicks-dlq` into **immutable unique per-batch R2 NDJSON objects**: **`dlq/YYYY/MM/DD/HH/MM/<batch_uuid>.ndjson`** (never overwrite a minute-only key!). Corrupt replay lines route to **`quarantine/YYYY/MM/DD/<batch_uuid>_<line>.json`** (scrubbed of raw `external_subject_id`).
    - *Idle-savings caveat:* Continuous trickle clicks keep ACA `web` warm, reducing `minReplicas: 0` savings.
  - **ACA `web`:** Consumption `0.5 vCPU / 1 GiB`, `minReplicas: 0` off-season / `1` peak, **`maxReplicas: 2` hard cap**. Single Docker image. `Cache-Control: no-store` (+ CF Bypass Cache rule) on `/r/`, landing cookie middleware, `/incomplete`.
  - **ACA Job `worker`:** 5-min cron (`*/5 * * * *`), `runOnce` drain. **`parallelism: 1`, `replicaCompletionCount: 1`, `replicaTimeout: 240` s (< 300s cron!), `replicaRetryLimit: 0`** + DB advisory lock inside `runOnce`. Override `graphile-worker` default pool size (`10`) to **`max: 4`**. Keep cadence `>= 5 min` (active vCPU is 8× idle rate).
  - **Azure PG Flexible Server `B1ms`:** PG 16, 32 GB SSD (cannot shrink; stopped server still bills disk), HA off, **no built-in PgBouncer** (**35 user conn cap / 50 total**).
    - **Exact connection accounting:** `app_web` (`DB_POOL_MAX = 6`, incl. Better Auth!) × `2` = **`12`** + `app_worker` (`WORKER_POOL_MAX = 4` + `1` reserve) × `2` (worst-case rollout overlap) = **`10`** + `migrator` = **`1`** + admin reserve = **`2`** → **Peak = `25` < `35` user cap** (`10` headroom).
  - **External `erasure_ledger`:** Dedicated Azure Blob container (Hot LRS, versioned, immutable per-entry blobs) or separate R2 bucket (`~$0.05–0.25/mo`), strictly outside PG backup domain.
  - **Registry & logs:** `ghcr.io` private packages (calendar-track annual PAT rotation) + Log Analytics capped **`100 MB/day`**.
  - **Staging (`$0`):** Local CI PG or Neon Free (synthetic only; **no polling worker** — burns 182.5 > 100 CU-hr/mo).
- **Credit governance & exit:** Prefer org-controlled Azure account; Founders Hub sponsorship requires documented owner, expiry date, ToS/data-controller approval (synthetic only without sign-off), `50/80/100%` alerts, month-11 review. Exit: same Docker image + vanilla PG + Caddy on small VPS/Fly (`~$10–15/mo`).
- **SLAs:** Edge `302` 99.95% / p95 ≤100 ms; `/r/` ≤50 ms added; edge click visible ≤2 min; origin event visible ≤5 min; dashboard ≤1 s; kill switch / `program_state` ≤60 s.
- **Deferred scale-ups:** PgBouncer / `D2s_v3` (>70% of 35 conns), HA, always-on worker, ACR, Service Bus, NAT GW, VNet/Private Endpoints, AKS, Front Door, Redis, paid APM, HSM KMS, multi-region DB, CF Pro/Business, dedicated cloud staging, paid X/LinkedIn/AI APIs.

---

## 11. Testing Strategy, Golden Fixtures & Gates

All `GF-01..22` golden fixtures live in `infra/fixtures/golden/` (split per domain file; synthetic `@example.test` only) and reuse `TEST_MATRIX.md` `TM-*` test IDs **with V2 canonical enum/column names**:
- **Baseline tenants:** `org_hive_demo` (all 16 manifest fields, Cal Hacks preset), `org_non_hive` (`is_repeatable = true`, no `/r/`, no progress, no firewall, inline webhook/CSV), `org_collision_b` (shared-host collision check).
- **Key `GF` updates aligned to V2 rulings:** `GF-01..02` use exact 44-char `<ref7>.<sig36>` vectors (§3.1) and `click_origin = 'edge_redirect' | 'origin_arrival'`; `GF-06` sets `is_nurture` bit in `flags_cid` (MSB byte 6); `GF-10` adds `non_zero_pad_bits`, `future_timestamp`, and `ver=0x2` → `unsupported_ref_version`; `GF-13` tests `allocation_mode` (`carve_out` vs `additive`) and `replaces_preset`; `GF-15` uses `instance_key`/`occurrence_seq`; `GF-17` tests live `erasure_tombstone` + post-restore replay + `series_cohort_membership` purge; `GF-19` tests `ProvenanceFirewallPort` dynamic-join canary `CANARY_LI_9F3A2B`; `GF-20` tests `24h` replay window + `1 MiB` pre-buffer cap + `message_hash_log`; `GF-21` tests `POST /incomplete` rejecting `subject_id[]`/source filters + whitespace-safe CSV escaping.
- **CI Promotion DAG:** `G0` Hygiene (`check-secrets.sh`, `check-no-pii.sh`, `check-core-purity.sh`, no `atk`/`m1_switch`) → `G1` Unit + `fast-check` properties (200 PR / 2,000 nightly) + golden schema check → `G2` PG 16 integration (RLS, pool, partitions, roles, mutex, attribution, cost) → `G3` Edge Miniflare (no double-hop, Queue→DLQ→R2 immutable shards, poison-pill replay, flip, WAF) → `G4` Pure-JS QR decode + WCAG AA contrast (`--border-control: #6e6e6e` + text ≥4.5:1) → `G5` Walking skeleton (`org_hive_demo` + `org_non_hive`) → **`B0` Gate** → Wave 1–3 lanes → Nightly drills (`TM-D-01` restore+ledger replay, `TM-D-02` outage replay, `TM-SEC-16` canary) → Phase 0 external gates (`IG/LI 90d export`, `Hive repo read` [blocks only `connectors/hive`], real-device cookie/`form_post` matrix, live CF KV ≤60s & Queue push billing, credit custody, `B1ms` pool/restore drill, policy amendment, `ghcr.io` PAT calendar) → M2 Canary.

---

## 12. Bounded `B0` Definition (Realistic 2–3 Hours) & Deferred Scope

### 12.1 `B0` Scope (Single Owner, Hard Gate Before Any Parallel Lane)

Realistic budget: **2.5–3.0 hours** (NOT 50–65 min). Strictly **contracts, schema, fixtures, hygiene, and a minimal walking skeleton** — zero full UI, zero full connector implementations:

1. **Scaffold & hygiene:** Monorepo skeleton (§9.1) + frozen `pnpm-lock.yaml` (pre-installed deps incl. `pngjs`, `jsqr`, `@noble/*`, `@aws-sdk/client-s3`, `@azure/storage-blob`, `kysely`, `better-auth`, `gbstats`) + `scripts/verify/{check-secrets.sh, check-no-pii.sh, check-core-purity.sh}` (**before any public push!**) + `apps/web/src/{middleware.ts, layout.tsx, api/health/route.ts}` + Docker Compose PG 16 (`$0`).
2. **Frozen `packages/contracts`:** `constants.ts` (Appendix B), `env.ts`, `ports.ts` (§9.3), **HTTP DTO schemas** (`LinksTableDto`, `LinkInspectorDto`, `OverviewDto`, `IncompleteResponseDto`, `ReminderResponseDto`, `AuditListDto`, `SettingsDto`, `ApiErrorDto`), exact 7 ingest event Zod schemas + `reason_code`, 16-field connector manifest, 44-char Crockford Base32 + Luhn-mod-32 codec (Web Crypto/`@noble/hashes`) + verified golden vectors (§3.1).
3. **Core DB baseline (`packages/db`):** Out-of-order-safe `schema_migrations` runner + `0001_b0_core.sql` creating `migrator`/`app_web`/`app_worker` roles, `graphile_worker` schema owned by `migrator`, all §5.2 core tables (app UUIDv7, `NULLIF` RLS, `SECURITY DEFINER` resolvers, monthly partitioned `event` + `event_dedupe` + `DEFAULT` partitions, `UNIQUE (host_id, code)`, `touch` click/shared race-fix index, `rollup_sealed` allowlist, `audit_log` revokes, review-window mutex trigger, `erasure_tombstone`, `message_hash_log`, `r2_replay_watermark`, `rate_limit_bucket`) + `withTenantTx` + Kysely typed wrapper.
4. **Stub barrel exports & minimal fixtures:** Typechecking stub barrels for `auth`, `vault`, `qr`, `attribution`, `metrics`, `ingest`, `governance`, `traffic`, `connector-sdk`, `conversion-sdk`, `ui`; baseline golden fixtures (`org_hive_demo`, `org_non_hive`, `org_collision_b`, `ref-vectors.json`, core `GF-01..03, 07..10, 12..15, 22`).
5. **Minimal Walking Skeleton (B0-mandatory assertions):**
   - `WS-1` (wrapped signed click, no double-hop, `edge_clicks=1`, `origin_arrivals=0`, 1 minimal dark-hairline `Links` row showing `Edge redirect`, `Signed click`, `—`)
   - `WS-3` (`org_non_hive` repeat conversion via inline webhook/CSV, `/incomplete` hidden, 0 Hive strings)
   - `WS-4` (shared-host global `UNIQUE (host_id, code)` collision rejection + unauthenticated `resolve_short_binding`)
   - `WS-7` (`app_web`/`app_worker` forced RLS on pooled `max=1` conn, `graphile_worker` non-deadlock, partition RLS check, `app_web` lacks `VAULT_WRAP_PRIVATE_KEYS_JSON`)
   - `WS-8` (44-char Crockford + Luhn-mod-32 + pad-bit + `ver=0x2` vector parity across `contracts`/`edge`/`core`, `next=` round-trip, `Unattributed` link ban, `angle`/`format` universal-default ban)
   - *(Basic `WS-2` `/r/` origin route, `WS-5` `retired`/`unknown_new`, and `WS-6` `click`/`shared` + `via` relay run as unit/DB-contract tests in `B0`; full end-to-end Miniflare/origin middleware integration finishes in `L2` + `L4`!)*
6. **`B0` Hard Gate (reconciled reviewers):** `G0–G5` green + **`contract-guardian`** + **`security-privacy-auditor`** + **`verification-runner`** + external blind **Antigravity Helium XHigh** red-team P0/P1 clearance + `BOOTSTRAP_REPORT.md` (≤80 lines) + tag `b0-green`.

### 12.2 Explicitly Deferred Past `B0`

- **Wave 1 (2 concurrent heavy lanes max + lightweight `L7`):** `L1` (Better Auth UI/RBAC/vault X25519/connector-sdk/`/api/audit`) + `L3` (full attribution/metrics/CRUD/views APIs) + `L7` (Docker/Bicep/CI workflows targeting merged paths only, lighter/fast model).
- **Wave 2:** `L2` (full CF Worker, DLQ Consumer Worker, Node S3 R2 replay client, pure-JS SVG/PNG QR + decode verifier) + `L4` (full `conversion-sdk`, `/r/`, cookie/login-state/`form_post`, ingest/registry/SendGrid ECDSA handlers, simulators, `connectors/hive` gated on Phase 0 Hive read).
- **Wave 3 (Window 2):** `L6` (`apps/worker` `runOnce`, `erasure_ledger` Blob/R2 replay, retention purge, `linkedin_api` firewall sweep, `cycle.seal`, `vault.rewrap`) + `L5` (full 5-tab UI, `Comfortable`+`Compact` densities, Playwright/WCAG sweep, `/incomplete` + export + reminders wired directly to merged `L1`/`L3`/`L6` — zero throwaway mock rework!).
- **Phase 3–5 & optional plugins:** 40-location bulk flyers/WASM PDF (S8), volunteer mobile ops (S33), IG/X/PostHog/GSC live connectors, LinkedIn API (Phase 3), sponsor proof & referral links (Phase 3), experiments/forecasts/AI/MCP (Phase 4), open signup/billing/managed KMS/Meta Advanced Access/Google OAuth verification (Phase 5), cloud scale-ups (§10).

---

## Appendix A: Tenant Preset Configuration Matrix (Not Core Assumptions)

| Config Slot | Cal Hacks Preset (`org_hive_demo` / `calhacks`) | Non-Hive Fixture (`org_non_hive` / `generic_event`) |
|---|---|---|
| Top `program` tabs | `Cal Hacks 14.0`, `AI Hackathon 2027` | `Summit 2027` |
| `/incomplete` nav label | `Stalled Apps` (enabled) | **Hidden** (`supports_stage_progress = false`) |
| `program_stage` keys | `account_created` (funnel=F, term=F, prog=F), `started` (prog=T, funnel=T), `submitted` (stage_kind=`subject_conversion`, term=F, rev=T, funnel=T), `withdrawn` (rev=T, funnel=F), `checked_in` (stage_kind=`attendance`, term=T, rev=F, funnel=T, repeat=F) | `rsvp_created` (term=T, rev=T, funnel=T, repeat=T), `purchased` (term=T, rev=T, funnel=T, repeat=T), `refunded` (term=T, rev=F, funnel=F, repeat=T) |
| `program_stage_section` (excl. acct creation) | `profile`, `essays`, `resume`, `team` (`4` total) | *(none)* |
| `source_bucket` keys | `campus_flyers`, `ig_bio_stories`, `email_blasts`, `club_partners`, `discord_community`, `linkedin` | `organic_search`, `newsletter`, `product_hunt`, `partner_links` |
| `bucket_group` tabs | `Offline / QR`, `Social`, `Email`, `Partners`, `Community` | `Search`, `Content`, `Partners` |
| Controlled `angle` tags | `prizes`, `founders`, `beginner-friendly`, `deadline`, `community` | `speed`, `pricing`, `case-study`, `demo` |
| Controlled `format` tags | `poster`, `hand-flyer`, `reel`, `story`, `carousel`, `email`, `post` | `banner`, `text-link`, `video`, `inline-cta` |
| Role display overrides | `outreach` → `Outreach PII`, `reviewer` → `Admissions Reviewer` | *(decision blindness off)* |
| `series_key` / `default_labor_rate_cents` | `calhacks_flagship` / `3000` ($30/h) | `summit_series` / `null` (cash-only) |
| Connector adapter | `connectors/hive` (behind `conversion-sdk`) | `webhook-generic` / CSV upload |

---

## Appendix B: Frozen Constants Registry (`packages/contracts/src/constants.ts`)

| Constant | Frozen Value |
|---|---|
| `REF_ALPHABET` | `"0123456789ABCDEFGHJKMNPQRSTVWXYZ"` |
| `REF_EPOCH_UNIX_S` | `1767225600` (`2026-01-01T00:00:00Z`) |
| `REF_SIG_BYTES` / `REF_TOTAL_CHARS` | `22` / `44` (`7 + 1 + 36`) |
| `SIGNED_CLICK_VER_HMAC` / `ED25519_RESERVED` | `0x1` / `0x2` (rejected: `unsupported_ref_version`) |
| `SIGNED_CLICK_TTL_S` / `COOKIE_TTL_S` | `5_184_000` (60d inclusive `<=`) |
| `CLOCK_SKEW_MAX_S` / `KEY_RETENTION_MIN_DAYS` | `300` (5 min) / `74` (default `90`) |
| `KILL_SWITCH_SLA_S` | `60` |
| `INGEST_MAX_BODY_BYTES` / `INGEST_MAX_EVENTS` | `2_097_152` (2 MiB) / `500` |
| `EDGE_INGEST_MAX_BODY_BYTES` / `QUEUE_BATCH_MAX` | `1_048_576` (1 MiB) / `100` |
| `QUEUE_BATCH_TIMEOUT_S` / `QUEUE_CONCURRENCY_MAX` | `30` / `2` |
| `SENDGRID_MAX_BODY_BYTES` / `SENDGRID_REPLAY_S` | `1_048_576` (1 MiB) / `86_400` (24h) |
| `CREDIT_TOTAL_MICROS` | `1_000_000` |
| `SMALL_SAMPLE_SUPPRESS_N` / `SMALL_SAMPLE_CI_MIN_N` | `10` / `30` |
| `MODEL_SENSITIVE_REL_DELTA` / `MIN_SUBJECTS` | `0.20` / `15` |
| `RECON_WARN_PCT` / `RECON_HIDE_PCT` | `1.0` / `5.0` |
| `INCOMPLETE_EXPORT_MAX_ROWS` / `COOLDOWN_MIN_H` | `500` / `72` |
| `LINKEDIN_ORG_TTL_D` / `POST_TTL_D` / `PAGE_TTL_D` | `56` / `180` / `365` |
| `APPLICANT_LINKAGE_TTL_MONTHS` | `24` (post `program_end_at`) |
| `POOL_WEB_MAX` / `POOL_WORKER_MAX` / `POOL_MIGRATOR_MAX` | `6` (×2=12) / `4` (×2=10 w/ reserve) / `1` (peak `25 < 35`) |
| `ACA_JOB_TIMEOUT_S` / `ACA_JOB_PARALLELISM` | `240` / `1` (`replicaRetryLimit: 0`) |
