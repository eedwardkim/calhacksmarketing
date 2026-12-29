# Waggle Canonical Implementation Specification — V3

**Status:** **SOLE FROZEN CONTRACT / AUTHORITATIVE SPECIFICATION** (zero application code).
**Working name:** Waggle (placeholder; trademark check pending).
**Base repo state:** current `devin/core-bootstrap` HEAD at launch, recorded by the launcher as `<recorded_base_sha>`; pre-B0 commits only synchronize planning docs/agents.
**Supersedes:** `CANONICAL_SPEC_V2.md`, `CANONICAL_SPEC.md` (v1), `working_merge.md`, and all conflicting schema/wire/enum/layout/timing sections in `LANE_PACKETS.md`, `UX_SPEC.md`, and `TEST_MATRIX.md`. Also supersedes repo-privatization hard-blocks and `ultracode+fast` notes in earlier audits (§8.5, §9.6).
**Rule for coding lanes:** Read this specification (or your lane's extracted slice + `packages/contracts`). Where any older planning doc disagrees with `CANONICAL_SPEC_V3.md`, **V3 wins unconditionally**. Exact changes from V2 are recorded in `CANONICAL_V3_CHANGELOG.md`.

---

## 1. Product Invariant, Non-Goals & Adopted Stack

**Product invariant.** Waggle is a **tenant-agnostic marketing-to-outcome attribution platform**. It joins a tracked placement (link, QR, post, email, partner) → click or origin arrival → pseudonymous subject or opted-in contact → ordered, reversible or repeatable conversion stages → loaded cost → honest cohort and attribution reports, while always surfacing the `Unattributed` residual and enforcing tenant isolation plus decision-blindness isolation.

**Foundational rules.**
1. **Tenant-agnostic core first.** Cal Hacks is Seed Tenant 1 (preset/config only, Appendix A). Hive is one adapter behind generic `packages/conversion-sdk/`. Core schemas, routes, nav, attribution, metrics, and role keys contain zero Cal Hacks, Hive, or hackathon identifiers.
2. **Prove generalizability on day 1.** CI runs both a Hive-like hackathon fixture (`org_hive_demo`) and a non-Hive repeat-conversion fixture (`org_non_hive`) starting in `B0`.
3. **Capture before dashboards.** Missed clicks and expiring platform metrics cannot be recovered.
4. **Honesty over false precision.** Every metric carries provenance and measurement basis. Uncosted renders `—` (never `$0.00`); explicit `$0.00` actual renders `$0.00`. Missing denominator renders `—` / `Not available` (never `0` or `NaN`). Click counts name their origin. `First touch` and `Last touch` sit side by side with neither declared canonical.
5. **Privacy policy is a production compliance gate, not an architectural limit.** Build and test the full M2 affiliate/cookie system; policy updates and notices gate only the M2 production flip (§8.7).
6. **Public-repo hygiene ruling.** Public pushes to `calhacksmarketing` are **permitted** under strict automated secret/PII scanning (§9.6). Do **not** block commits on repo privatization.

**Non-goals (permanently out of scope).**
- Inbox, replies, helpdesk, email composer, or social scheduler (reminders execute in the origin).
- Fingerprinting, probabilistic cross-device matching, bought identity data, ad pixels, or ad-audience uploads.
- Applicant scoring or exposing marketing source/referral data to admission/selection reviewers.
- Sponsor, mentor, or judge CRM; custom dashboard builder.
- Per-post application attribution for organic Instagram feed posts or reels sharing one bio link (`Estimated` or `Not measurable` only).
- Per-person email open tracking (aggregate batch delivery counters only).
- Metricool as a LinkedIn fallback (still bound by LinkedIn API redisplay/deletion rules).
- AGPL or Elastic-licensed dependencies without explicit approval (MIT, BSD, Apache-2.0 OK).

**Adopted libraries / third-party tools (all verified npm packages, zero nonexistent deps).**
`qrcode` (MIT), `pngjs` (MIT), `jsqr` (Apache-2.0 — elect Apache-2.0 in `NOTICE`), `jstat` plus a minimal local `packages/metrics/src/types/jstat.d.ts` declaration (no `@types/jstat`, which is not published on npm) (MIT — provides `ibeta`, `ibetainv`, `beta.cdf/inv`, `binomial.cdf/pdf`, `normal.cdf/inv`, `studentt.inv` for Phase 4 experiment cross-checks paired with a small pure wrapper in `packages/metrics`), `canonicalize` (Apache-2.0 — RFC 8785 JCS), `uuid@11.x` (MIT — RFC 9562 `v7()`; pinned to v11 as last dual CJS+ESM major because `uuid@12+` dropped CommonJS), `@noble/hashes` + `@noble/curves` (MIT), `better-auth` (MIT), `kysely` (MIT), `graphile-worker` (MIT), `zod` (MIT), PostHog on tenant marketing sites only (`cookieless_mode: "always"`, `person_profiles: "never"`, never on conversion origins). Rejected: `gbstats` (nonexistent on npm / 404), `@types/jstat` (nonexistent on npm / 404), Bitly, Dub (self-host AGPL / paid), Segment/RudderStack, HubSpot/Salesforce/Mautic for subjects, GA4, GrowthBook server, Nango (revisit at ~8 OAuth providers), native `canvas`/`sharp`/libvips in QR pipeline.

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
- **Direct vs. wrapped endpoints.** A `placement_ref` exposes an optional direct origin URL (`destination.arrival_url_pattern`, e.g., `https://origin.example.invalid/r/{ref}`), an optional wrapped short URL (`short_binding` on `host_id`), or both. `placement_ref.published_form` (`'wrapped' | 'direct' | 'both'`) MUST match reality: `'wrapped'`/`'both'` requires an active `short_binding`; `'direct'`/`'both'` requires `EXISTS (SELECT 1 FROM connection WHERE org_id = NEW.org_id AND program_id = NEW.program_id AND status = 'active' AND (capability_manifest_json->>'supports_arrival_logging')::boolean = true)` (since `program` has no single `conversion_connector_id` FK). Enforced in the link-publish application service inside a transaction (and verified by deferrable constraint trigger on commit). Switching `direct → both` on a shared host handles `23505` gracefully with non-enumerating error copy (*"Code unavailable on this host"*).
- **Shared-host uniqueness.** `short_binding.code` is **globally unique per `host_id`** (`UNIQUE (host_id, code)`), never `(org_id, host_id)`. Canonical `ref7` codes are **unprefixed** on shared default hosts (generated with collision-retry loop up to `REF_CODE_MAX_RETRIES = 8` on `23505`; alert if collision rate exceeds `REF_COLLISION_ALERT_PCT = 0.01`). Tenant-chosen **aliases** MUST be prefixed `<org_slug>/<alias>` on shared hosts; dedicated org hosts permit unprefixed aliases **except** 7-char strings matching Crockford `ref7` (rejected to prevent alias/canonical ambiguity). Aliases are **never** encoded in QR codes.
- **Reserved path segments & org slugs.** Rejected on every `short_binding` first segment **and** every `organization.slug`: `admin`, `api`, `health`, `privacy`, `terms`, `.well-known`, `robots.txt`, `favicon.ico`, `bio`, `v1`, `static`, `assets`, `_next`. `program.slug` is **immutable** once the program has any active `short_binding` or ingested `event`.
- **Creative tag constraint.** Controlled `angle_tag_id` and `format_tag_id` live on `placement_ref` (backed by `program_tag`, **no free text**) and are **forbidden** on universal bucket defaults (`CHECK (NOT is_universal_default OR (angle_tag_id IS NULL AND format_tag_id IS NULL))`). Creative tests require typed child sub-links (`is_universal_default = false`).

### 2.2 `Unattributed` Residual vs. `Unregistered link`

- **`Unattributed` is NEVER a `source_bucket`, `placement_ref`, `short_binding`, or QR code.** `CHECK (key NOT IN ('unattributed', 'direct', 'unregistered_link', 'site_origin_unknown'))` applies to `source_bucket.key`. `Unattributed` is strictly a computed attribution residual row (`credit_kind = 'unattributed'`, `touch_id = NULL`, `credit_micros = 1000000`) for active funnel-eligible conversions with zero eligible tracked touches (and zero fallback `utm_only` touches).
- **Never label `Unattributed` as `"Direct"`.** A *direct link* is a tracked origin-endpoint URL (`/r/<ref>`).
- **`Unregistered link` (`utm_only`)** is a separate computed row (`credit_kind = 'unregistered_utm'`) for hand-built URLs carrying valid UTMs without a `ref`, grouped by `(utm_source, utm_medium)`. UI action **"Promote to placement"** (`POST /api/links/promote-utm`, owned by `L3`) is **prospective-only**: creates a new `placement_ref` + `utm_match_rule` effective at `effective_from` so future matching `utm_only` touches (`arrived_at >= effective_from`) attach to the new `placement_ref` in `packages/ingest` (`L4`) without rewriting historical `touch` or `link_version` rows.

### 2.3 Unified `program_stage` & Non-Subject Populations

One tenant-configurable stage model replaces all separate stage/pipeline/event enums. Every conversion stage is a row in `program_stage` (`key`, `label`, `position int`, `stage_kind`, `is_terminal`, `is_primary_goal`, `is_reversible`, `is_funnel_eligible`, `is_repeatable`, `is_decision_blind`, `supports_section_progress`, `entry_semantics`). Exactly one stage per program may set `is_primary_goal = true` (default column in `Links` for multi-terminal programs; top-bar selector switches across terminal/funnel goals). Optional ordered draft progress sections live in `program_stage_section` (`stage_id`, `section_key`, `label`, `position`) — **excludes account creation**; labels only, never answers or files.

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

**Alphabet (`REF_ALPHABET`):** Uppercase Crockford Base32 `0123456789ABCDEFGHJKMNPQRSTVWXYZ` (32 chars; excludes `I`, `L`, `O`, `U`, `~`, `=`).
- **Bare external placement ref (`ref7`):** 6 CSPRNG chars + 1 Luhn-mod-32 check char. Static/printed QRs, bios, emails, and links carry **bare `ref7` only** — never click suffixes.
  - Input normalization: uppercase ASCII. On **human-typed bare `ref7` lookups only**, map `I`/`L` → `1` and `O` → `0` (still reject `U`). On **44-char signed click refs**, apply **strict canonical charset** (reject `I`, `L`, `O`, `U` inside `sig36`).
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
| `6..11` | 6 B | `flags_cid` | **Bit 47 (MSB of byte 6) = `is_nurture` (`1` = nurture hint, `0` = non-nurture).** **Bits 46..0 = `click_id` (47-bit CSPRNG nonce).** Serialized as `is_nurture: boolean` and `click_id`: 12 lowercase hex chars with MSB masked to `0` (`000000000000..7fffffffffff`). At core ingest, authoritative DB `placement_ref.is_nurture` wins on mismatch (with warning log). |
| `12..21` | 10 B | `mac` | First 10 bytes (80 bits) of HMAC-SHA256 computed below. |

- **Pad-bit rejection (MANDATORY):** When decoding `sig36` (36 chars × 5 bits = 180 bits → 176-bit payload + 4 trailing pad bits), verify **`(ALPHABET.indexOf(sig36[35]) & 0x0f) === 0`**. Reject non-zero pad bits with `non_zero_pad_bits` (`registry_status = 'invalid_sig'`).
- **Exact MAC input & key scoping:** Raw hostname `host_scope` is excluded from MAC input. Keys are **256-bit CSPRNG secrets scoped strictly per `(org_id, mint_source, kid)`** — never shared across orgs or between `edge` (`0x11`) and `origin` (`0x12`):
  ```text
  mac_input =
    ASCII("waggle.click.v1")         || 0x00 ||
    ASCII(lowercase_uuid(org_id))    || 0x00 ||
    ASCII(uppercase(ref7))           || 0x00 ||
    payload_bytes[0..11]             // 12 raw bytes: ver_src(1) || kid(1) || ts(4 BE) || flags_cid(6 BE)
  mac = HMAC-SHA256(key[(org_id, mint_source, kid)], mac_input)[0..9]
  ```
  Constant-time compare via Web Crypto / `@noble/hashes` (zero `node:crypto` imports in shared packages or `apps/edge`).
- **Clock skew, TTL & key retention:** Future skew rejected if `ts_unix > now_unix + 300` (`CLOCK_SKEW_MAX_S = 300`) → `future_timestamp` (`invalid_sig`). Valid iff `(now_unix - ts_unix) <= 5_184_000` (`SIGNED_CLICK_TTL_S = 5_184_000`, 60d inclusive); strictly greater → `expired`. Retain verification keys `>= 74 days` (`KEY_RETENTION_MIN_DAYS = 74`; default `90d`) after mint stop with `>= 2` keys active during rotation.
- **Honest trust boundary (`ver = 0x1`):** Blocks end-user tampering, backdating, cross-org forgery, `is_nurture` flipping, and edge/origin key confusion — does **NOT** stop a malicious tenant operator holding their own origin verifier key from forging `0x11` clicks for their own org. Reward-bearing deployments require `ver = 0x2` (Ed25519, Phase 5).
- **Dead token ban & error codes:** Reject legacy `atk` or `m1_switch`. Parser error codes: `ok | malformed | bad_checksum | unsupported_ref_version | invalid_mint_source | non_zero_pad_bits | unknown_kid | bad_mac | future_timestamp | expired | bare_ref_disabled | source_mismatch`.
- **Golden verification vectors (`TEST_ONLY_DO_NOT_USE`, verified HMAC-SHA256):**
  - `org_id = "01940000-0000-7000-8000-000000000001"`, `ref6 = "7K3QXM"` → **`ref7 = "7K3QXMT"`** (invalid checksum: `"7K3QXM0"`).
  - `kid = 1`, `ts_unix = 1790856000` (`ts = 23630400 = 0x01689240`), `cid47 = 0x010203040506`.
  - `edge_key = hex("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f")`
  - `origin_key = hex("202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f")`
  - `V1_EDGE` (`0x11`, `is_nurture=0`): **`7K3QXMT.240G2T4J800G40R40M3B1BZ4RBKMNEF9WASG`** (44 chars; trailing `G` = `16`, `16 & 0x0f == 0`).
  - `V2_NURTURE` (`0x11`, `is_nurture=1`): **`7K3QXMT.240G2T4J820G40R40M3E19JNR7GB7KXBRDXG`** (44 chars).
  - `V3_ORIGIN` (`0x12`, `is_nurture=0`): **`7K3QXMT.280G2T4J800G40R40M3E3AGY987GDC4AEV0G`** (44 chars).
  - `BAD_PAD`: replace trailing `G` of `V1_EDGE` with `H` (`17`, `17 & 0x0f == 1`) → MUST fail with `non_zero_pad_bits`.
- **Degraded bare fallback (`registry_bare`):** Permitted only when `program.allow_bare_fallback = true` (default `true`; disabled in strict mode).

### 3.2 Direct vs. Wrapped Routing & Next.js Middleware Runtime Split

- **Default to wrapped (`go.`)** for QR codes, flyers/print, bios, link-in-bio, high-stakes email blasts, evergreen links, spoken/typed aliases, non-origin targets, and tenants lacking `supports_arrival_logging`. Direct (`origin/r/<ref>`) is allowed only when `supports_arrival_logging = true`.
- **Wrapped flow (`go.` → origin landing directly, never via `/r/`):**
  1. Edge validates check char → reads KV `h:<hostname>` to resolve `host_id`, then reads `b:<host_id>:<code_norm>` + `ps:<program_id>`. If the host mapping is missing/non-active, return configured branded `404` static fallback without minting or emitting a tenant event. If the host mapping is active but the binding or program-state KV entry misses, emit/enqueue an `org_id: null` unknown-ref record and return the branded `404` (never mint a signed `0x11` ref without `org_id`).
  2. Resolves destination for `state` → validates pre-approved HTTPS allowlist → classifies via `@waggle/traffic` (`TrafficClassifierPort`; daily-salted in-memory IP hash is **best-effort per isolate** across POPs/`maxReplicas: 2`, zero raw IP stored) → mints `0x11` ref using `(org_id, 'edge', active_kid)` → async enqueues click (`click_origin = 'edge_redirect'`, `carry = false`, `event_id` UUIDv7) to CF Queue (`waggle-clicks`; on enqueue error writes immutable NDJSON shard directly to R2 + alert).
  3. Returns `302` (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`, zero cookies) directly to landing URL `?ref=<ref7>.<sig36>[&via=<via>]`.
  4. **Origin vs. Waggle `middleware.ts` runtime split (`next@15.x`, Edge Runtime — zero `pg`, zero `node:crypto`, zero `withTenantTx`!):**
     - **Origin landing middleware is owned by `@waggle/conversion-sdk` (`packages/conversion-sdk`, Web Crypto-safe Edge core + Node adapter)** and runs inside the **tenant origin app** (NOT Waggle's `apps/web`). It handles prefetch skip, `next=` validation, `Referrer-Policy: no-referrer` + `Cache-Control: no-store` while `?ref=` is present, verifies **both `0x11` (`signed_click` via cached registry snapshot `edge_verify_keys[]`) and `0x12` (`origin_signed` via `CLICK_REF_ORIGIN_KEYS_JSON`)**, loads `privacy_mode`/`cookie_mode`/`allow_bare_fallback` from **origin-local program config** (omitted from the signed snapshot by design), echoes/mints `__Host-w_<org8>_<prog8>_ref` using `COOKIE_HMAC_KEYS_JSON` only when `privacy_mode = 'M2'` and `cookie_mode` permits, and performs stateless `302` URL strip **only** when the incoming request already echoes an **accepted** (valid, unexpired, non-retired) pending ref (§3.3). Origin Next.js 15 apps MUST exclude `/v1/*`, `/api/*`, `/_next/*`, `/favicon.ico` in `config.matcher` (Next.js 15 runs `middleware.ts` before `next.config.ts` rewrites). Authenticated DB/outbox binding (`touch.bound`, cookie clear, final strip) runs exclusively in the origin's **Node.js Runtime**.
     - **Waggle core `apps/web/src/middleware.ts`** (Edge Runtime, Web Crypto only, zero `COOKIE_HMAC_KEYS_JSON` and zero `CLICK_REF_ORIGIN_KEYS_JSON`) is scoped solely to Waggle SaaS web routes with explicit `config.matcher` excluding `/v1/:path*`, `/api/:path*`, `/_next/:path*`, `/favicon.ico`, `/robots.txt`. It enforces prefetch skip, `next=` validation, and security headers (`Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` on authenticated routes or requests carrying `?ref=`) — it never mints or verifies click refs or tracking cookies.
- **Direct flow (`origin/r/<ref>`, zero edge):** Validates check char → checks cached registry snapshot → classifies via `TrafficClassifierPort` → mints `0x12` ref (`origin_signed`). A freshly minted `/r/<bare>` click always writes `arrival` with `carry = false` (`click_origin = 'origin_arrival'`) to outbox. When `/r/` receives a request already carrying a valid signed ref whose exact `click_id` matches a cookie/`login_state` slot, it writes `arrival` with `carry = true` only when `occurred_at - slot.arrived_at > DUP_HOP_WINDOW_S` (`5s`), and skips a redundant carry arrival when `<= 5s`. URL-strip `302`s never emit `arrival`. Then sets `__Host-` cookie (M2) → `302` (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`, `Content-Security-Policy: frame-ancestors 'none'`) to allowlisted **same-origin** path with `?ref=<ref7>.<sig36>[&via=<via>]`. Zero outbound calls; ≤50 ms p95; never redirects off-origin.
- **Prefetch & `next=` safety:** Skip logging/cookie/session on case-insensitive `Next-Router-Prefetch: 1`, `Purpose: prefetch`, `Sec-Purpose: prefetch`, `X-Purpose: preview`, `X-Moz: prefetch`, or `HEAD`/`OPTIONS`. **Never** drop merely because `Sec-Fetch-*` is absent. Never allocate anonymous sessions for clicks/bots. Wrap `next` with `encodeURIComponent()` exactly once; validator decodes once, enforces `length <= 2048` (`NEXT_URL_MAX_LEN = 2048`), starts with single `/`, rejects `//`, `/\`, any URI scheme (`:`), and CR/LF/control chars.

### 3.3 Cookie Name, Envelope, Login State, Strip Rule & Binding

- **Collision-free cookie name (program-scoped):**
  `__Host-w_<org8>_<prog8>_ref` (`Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=5184000`, **NO `Domain`**), where `<org8>` = first **8 lowercase hex chars of `SHA-256(UTF8(lowercase_uuid(org_id)))`** and `<prog8>` = first **8 lowercase hex chars of `SHA-256(UTF8(lowercase_uuid(program_id)))`** (never UUIDv7 prefix — UUIDv7 starts with a Unix-second timestamp!). Example for `01940000-0000-7000-8000-000000000001`: `org8 = e1fa9113`. Local HTTP dev fallback `w_dev_<org8>_<prog8>_ref` permitted **strictly** when `NODE_ENV !== 'production' && hostname === 'localhost'`.
- **Signed cookie envelope (`<= 1024` bytes, `COOKIE_MAX_BYTES = 1024`):**
  Serialized as **`base64url(utf8_json(payload)) + "." + base64url(mac32)`** (unpadded base64url).
  - `payload = { v: 1, kid: uint8, first: Slot|null, last_acq: Slot|null, nurture_last: Slot|null }` where `Slot = { ref: string, via: string|null, arrived_at: ISO8601_UTC, carried_by: 'url'|'login_state'|'cookie' }`. Zero user ID, zero PII.
  - `mac32 = HMAC-SHA256(cookie_key[(org_id, program_id, kid)], "waggle.cookie.v1\0" || lowercase_uuid(org_id) || "\0" || lowercase_uuid(program_id) || "\0" || utf8_bytes(payload_b64u))` (constant-time verify; `COOKIE_HMAC_KEYS_JSON` scoped per `(org_id, program_id, kid)`, `>= 74d` retention).
- **Mode flags per program (enforced by DB `CHECK`):** `privacy_mode ∈ {'M0','M1','M2'}` and `cookie_mode ∈ {'off','consent_gated','on'}`. `M0` and `M1` **require** `cookie_mode = 'off'`; `M2` **requires** `cookie_mode ∈ {'consent_gated','on'}`. `audience_age_policy = 'under_18_forced_m0'` hard-locks `M0` + `off`. `consent_gated` suppresses cookie until affirmative consent and honors Global Privacy Control (`Sec-GPC: 1`).
- **Merge precedence (`login_state`, `cookie`, `url`):** `first` = earliest valid non-retired ref; `last_acq` = latest valid **non-nurture** non-retired ref; `nurture_last` = latest valid **nurture** non-retired ref (never overwrites `last_acq`).
- **Login state (`M1`/`M2`):** On login start (OAuth `state`, magic link, emailed code), copy pending refs from URL, `next`, and cookie into the server-side login-attempt record (survives cross-browser magic links and cross-site `form_post` OAuth/SAML like Apple Sign-In).
- **URL strip rule (single unambiguous rule, no separate probe cookie):** Executed in `@waggle/conversion-sdk` on the tenant origin. Strip `?ref=` / `?via=` via `302` **only** when **(a)** the user is authenticated and origin binding/outbox write committed (Node Runtime), OR **(b)** cookie mode is active AND the incoming `Cookie` header **already echoed** `__Host-w_<org8>_<prog8>_ref` containing the same **accepted** (valid, unexpired, non-retired) pending ref (Edge middleware — never redirect-loop on expired/retired refs; clear invalid/retired cookie instead). On first cookie-less arrival, write the cookie and preserve `?ref=`/`?via=` in the URL + `/login?next=` so cookie-blocked browsers still bind!
- **Binding:** Runs in origin Node Runtime on first authenticated request and any authenticated visit with `?ref=` or `/r/`. Atomically writes origin bind + outbox `touch.bound` (idempotent), clears cookie, and strips URL. Cookie also clears on logout, opt-out, or deletion. Opted-out users (`subject.opted_out_at IS NOT NULL`) never bind and receive no cookie while signed in.

### 3.4 Precedence, `ref_integrity`, Revocation, `via` Relay & `carry_hits`

- **`ref_integrity ∈ {'signed_click','origin_signed','registry_bare','utm_only'}`:**
  - `first_touch`: earliest eligible non-retired touch in window regardless of integrity; preserves original `ref_integrity`.
  - `last_touch`: latest eligible **non-nurture** touch wins. Within **`DUP_HOP_WINDOW_S = 5`** same-`placement_ref` duplicate-hop window, signed (`signed_click`/`origin_signed`) overrides `registry_bare`. A distinct later `registry_bare` arrival (>5s or different `placement_ref`) MAY become `last_touch` (marked `degraded_bare` / `mixed_integrity = true`).
  - `mixed_integrity = true` whenever `first_touch` and `last_touch` cross signed vs. degraded (`registry_bare`/`utm_only`), OR when a `via` relay mixes signed and bare refs.
  - Headline totals include `signed_click`, `origin_signed`, and `registry_bare` (`integrity_filter = 'signed_only'` supported). `utm_only` routes to `Unregistered link`.
- **Snapshot resolution order (`registry_status ∈ {'verified','unverified','retired','expired','invalid_sig'}`):**
  1. **`retired` first:** Reject credit/binding even if signature is valid (`retired_ref_hit`). Edge shows branded fallback; origin still serves destination cleanly. Core ingest **retroactively invalidates** signed refs when `minted_at >= retired_at`, and bare refs (no `minted_at`) when `arrived_at >= retired_at`.
  2. **`verified`:** Present in `active[]`.
  3. **`unverified` (`unknown_new`):** Valid unexpired signed ref absent from stale snapshot. Age thresholds: `> 900s` (`SNAPSHOT_WARN_STALE_S`) warns `stale_snapshot`; `> 3600s` (`BARE_CUTOFF_S`) stops accepting `unknown_new` **bare** refs; `> 86400s` (`SIGNED_CUTOFF_S`) stops accepting `unknown_new` **signed** refs, quarantines for review, and alerts critical. Core settles authoritatively at ingest.
  4. **`unknown_new` bare-ref abuse guard:** Edge/origin rate-limit `UNKNOWN_NEW_RATE_HOST_MIN = 60` /min/host + `UNKNOWN_NEW_RATE_IP_MIN = 10` /min/daily_ip_hash (best-effort per isolate). Core caps distinct `unknown_new` bare codes at `UNKNOWN_NEW_DAILY_CAP = 1000` /(org_id, program_id, day); overflow aggregates into `'__unknown_overflow__'`.
- **Deterministic `touch_type` classification:** `utm_only` iff `ref IS NULL` and `utm` is non-empty; otherwise `relay` iff `via` is non-empty (even when the parent is invalid/unknown, in which case parent FKs stay `NULL`); otherwise `referral` iff a non-self `referrer_subject_id` is present; otherwise `click`. `via` takes precedence over `referrer_subject_id` when both are present.
- **Copied/forwarded links (`click` vs. `shared`):** On signed refs (`click_id IS NOT NULL`), keyed by `(org_id, program_id, placement_ref_id, click_id)`: **first distinct `subject_id`** wins `touch_class = 'click'` via partial unique index **`uq_touch_single_click`** (`WHERE click_id IS NOT NULL AND touch_class = 'click'`). **Because `23505` aborts an enclosing PostgreSQL transaction block (`25P02`), core MUST execute the initial `'click'` insert inside `SAVEPOINT sp_touch_click`.** On `23505`, `ROLLBACK TO SAVEPOINT sp_touch_click` and verify constraint name **`err.constraint === 'uq_touch_single_click'`** before retrying insert as `'shared'` inside `SAVEPOINT sp_touch_shared`. If the retry hits `23505`, `ROLLBACK TO SAVEPOINT sp_touch_shared` and verify `err.constraint === 'uq_touch_subject_click'` — same subject re-send is idempotent (and triggers case (b) `carry_hits` below). *(When the same subject re-sends `'click'`, Index #1 fires first, retry as `'shared'` hits Index #2, and case (b) fires cleanly.)* Bare refs lack `click_id` (`touch_class = 'click'`).
- **`link_version` resolution:** choose `SELECT id FROM link_version WHERE org_id = $1 AND placement_ref_id = $2 AND effective_from <= $t ORDER BY effective_from DESC, version DESC LIMIT 1` without filtering `effective_to`; `$t` is decoded `minted_at` for signed refs, `arrived_at` for bare refs, and no lookup for `utm_only`. Relay button/parent versions resolve with their own placement/timestamp; inline refs use signed `minted_at` or `inline_ref.arrived_at ?? event.occurred_at`. Lanes close prior versions exactly once using `WHERE effective_to IS NULL`.

- **`via` relay (cross-domain marketing site → origin):** Accepts bare `ref7` (rejected if `program.allow_bare_fallback = false`) or signed `<ref7>.<sig36>` (preferred). Validates format, same `(org_id, program_id)`, TTL (if signed), and `retired` list. One parent only, zero chains. Self-relay check compares **bare uppercase `ref7`** (`via_ref7 === button_ref7`), never 44-char sig strings. On `touch`: `placement_ref_id` + `link_version_id` store the clicked outbound button ref/version; **`parent_placement_ref_id` + `parent_link_version_id`** store the validated upstream parent ref/version that earns credit. When button and `via` differ in integrity or nurture flag, effective `touch.ref_integrity` **and `touch.is_nurture`** take the **parent's** values (and `mixed_integrity = true` on signed/bare mismatch). Malformed, expired, retired, cross-org, disallowed-bare, or self-relay sets `parent_placement_ref_id = NULL` / `parent_link_version_id = NULL` and emits `credit_kind = 'relay_origin_unknown'` (`touch_id` = button `touch.id`, `source_bucket_id` / `placement_ref_id` / `campaign_id` all `NULL`).
- **`carry_hits` exact feasible path (unified `core:carry` namespace, bounded `<= 1 / (placement_ref_id, click_id, UTC hour)`):**
  - `edge_redirect` **always** emits `carry = false` (`carry = true` rejected with `invalid_schema`). `carry = true` with `click_id IS NULL` is rejected with `invalid_schema`.
  - **Single shared dedupe namespace (prevents cross-namespace double count across case a + case b):** Both paths insert a marker under **`source_namespace = 'core:carry'`**, **`dedupe_key = 'carry:' || coalesce(placement_ref_id::text, 'unk:' || ref_code) || ':' || click_id || ':' || to_char(occurred_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24')`** (`bucket_month` = UTC month of `occurred_at`). Only the first insert per `(org_id, placement_ref_id, click_id, UTC hour)` increments `rollup_daily.carry_hits`.
  - **Case (a) (`origin_arrival`):** When origin `/r/` sees a valid signed `click_id` already present in the visitor's cookie/`login_state` and the slot is older than `DUP_HOP_WINDOW_S` (`5s`), it emits `arrival` with `carry = true` (immediate repeats are skipped; URL-strip `302`s never emit `arrival`). Core does not re-enforce the 5-second delta. Core inserts the shared `'core:carry'` marker (never dropped by the `:first` arrival dedupe key!). On first insert, core increments `carry_hits` on `rollup_daily` keyed by `(org_id, program_id, day_in_program_tz(occurred_at), placement.source_bucket_id, placement_ref_id, placement.campaign_id, click_origin = 'origin_arrival', provenance = event.provenance)`. On conflict, returns `duplicate_event` without incrementing.
  - **Case (b) (core duplicate bind):** When `touch.bound` hits `uq_touch_subject_click` (`23505`, rolled back to `sp_touch_shared`) for the same `subject_id`, core inserts the **same** shared `'core:carry'` marker. If inserted (neither case a nor case b fired in that UTC hour), core increments `carry_hits` on `rollup_daily` keyed by `(org_id, program_id, day_in_program_tz(occurred_at), placement.source_bucket_id, placement_ref_id, placement.campaign_id, click_origin = 'none', provenance = 'first_party')` — zero second `touch`, zero `edge_clicks` / `origin_arrivals` increment, zero fake `edge_redirect` event.
  - `carry_hits` are **always excluded** from `edge_clicks` and `origin_arrivals`.
- **Click origin separation:** Events/rollups store `click_origin ∈ {'edge_redirect','origin_arrival','none'}`. Rollups keep `edge_clicks` and `origin_arrivals` separate and expose `click_origin_mode ∈ {'edge','origin','none','mixed'}`, computed strictly from rows where `edge_clicks > 0` or `origin_arrivals > 0` (so `click_origin = 'none'` carry-only rows never flip an `'edge'` placement to `'mixed'`).

### 3.5 Edge KV Schemas & Registry Snapshot Contract

**Edge KV keys (prefixed; Workers hold `CLICK_REF_EDGE_KEYS_JSON` secret separately — never in KV):**
- **Host mapping:** `h:<hostname>` (lowercase punycode, no trailing dot) → `{ v: number, host_id: uuid, org_id: uuid|null, status: 'pending'|'active'|'retired' }`; edge reads this first to resolve `host_id`, treats missing/non-`active` mappings as branded `404` without minting or emitting a tenant event, and publisher writes use the same skip-if-`existing.v >= incoming.v` rule.
- **Binding:** `b:<host_id>:<code_norm>` (`ref7` uppercase; alias lowercase `<org_slug>/<alias>` or `<alias>`):
  `{ v: number, org_id, program_id, placement_ref_id, ref_code, is_nurture: boolean, status: 'active'|'retired', retired_at: ISO8601|null, fallback_url: string|null, schedule: Record<ProgramState, { destination_url: string }> }`
  Pre-publish strict HTTPS allowlist check runs before every KV write. Writes skip if `existing.v >= incoming.v`. If both binding `fallback_url` and `ps.fallback_url` are `null`, edge serves a branded static `404` page.
- **Program state (atomic 1-write season flip):** `ps:<program_id>`:
  `{ v: number, state: 'pre_open'|'open'|'closed'|'event_live'|'post_event', fallback_url: string|null, updated_at: ISO8601 }`
- **Kill-switch SLA:** `KILL_SWITCH_SLA_S = 60`.

**Signed registry snapshot (`GET /v1/registry/[programKey]`, where `programKey` is the same immutable `program.slug` wire identifier, rewritten to `/api/v1/registry/[programKey]`, owned by `L4` via `RegistrySnapshotPort`):**
- Auth: `Authorization: Bearer <registry-scoped api_key>` (`org_id` derived via `resolve_api_key`; asserts `api_key.program_id IS NULL OR api_key.program_id = program.id` — slug existence never leaks across tenants).
- Caching: `ETag: "<sha256_hex>"`, supports `If-None-Match` → `304 Not Modified`.
- Signing: **Ed25519** (`REGISTRY_SIGNING_PRIVATE_KEY_B64` + `REGISTRY_SIGNING_KID`) over **RFC 8785 JCS** (`canonicalize` package) of body minus `signature`:
  `{ snapshot_version, program_key, org_id, issued_at, signing_kid, active: [{ ref_code, placement_ref_id, is_nurture, version }], retired: [{ ref_code, placement_ref_id, retired_at }], edge_verify_keys: [{ kid, key_b64, valid_from, verify_until }], signature }`.
- `retired[]` kept `>= 60d` post-`retired_at`; `edge_verify_keys[]` includes active + `>= 74d` retained keys strictly for the authenticated `org_id` (populated directly from `CLICK_REF_EDGE_KEYS_JSON` metadata).
- **Intentionally omitted fields:** `privacy_mode`, `cookie_mode`, and `allow_bare_fallback` are **not** included in the snapshot payload; `@waggle/conversion-sdk` reads them from origin-local program configuration (keeping policy flips explicit on the origin and preventing silent remote cookie enablement).

---

## 4. Ingest, Edge, `/incomplete`, Reminder & SendGrid Wire Protocols

### 4.1 Unified Core Ingest (`POST /v1/ingest/events`, Next rewrite → `/api/v1/ingest/events`, `schema_version: 1`)

- **Auth & separate HMAC secret:**
  - `Authorization: Bearer <token>` where token format is **`wgk_<scope_code>_<prefix8>_<rand32>`** (`scope_code`: `in`=`ingest`, `qy`=`query`, `mc`=`mcp`, `rg`=`registry`; `prefix8` = 8 lowercase alnum `[0-9a-z]` lookup prefix; **`rand32` = 32 CSPRNG chars from base62 `[0-9A-Za-z]` (`~190.5` bits entropy, strictly `>= 160` bits — hex is forbidden because 32 hex chars = only 128 bits)**). `key_hash = lower_hex(SHA-256(UTF8(token)))` looked up via `resolve_api_key(prefix8, key_hash)` with constant-time compare.
  - `X-Timestamp`: Unix epoch seconds decimal ASCII. Max skew **`±300s`** (`INGEST_TIMESTAMP_SKEW_S = 300`).
  - `X-Signature`: **`v1=<64 lower hex>`** = `HMAC-SHA256(signing_secret, X-Timestamp + "." + raw_body_bytes)`. `signing_secret` (**raw 32 CSPRNG bytes**, serialized as unpadded base64url in client config) is stored encrypted in `api_key.signing_secret_enc` over the **raw 32 bytes** (exact **`62` bytes total**): **`version(1B=0x01) || kid(1B) || nonce(12B) || ciphertext_with_tag(48B)`** using AES-256-GCM under **`INGEST_HMAC_KEYS_JSON[kid]`** with AAD `UTF8("waggle.api_key_hmac.v1|" || org_id || "|" || api_key_id || "|" || key_prefix)`.
  - Body cap: **`2 MiB` (`2,097,152` bytes)** enforced via stream byte-counter before buffering/parse (`413`). Max **500 events/batch** (`422`).
  - Ingest key/program binding: scope must be `ingest`, key must be unexpired/unrevoked, org must be active, and `api_key.connector_id` must be non-null. Resolve `program_key` inside that key's `org_id`; require `api_key.program_id IS NULL OR api_key.program_id = program.id`, and require the referenced connection to be active and either program-agnostic or assigned to the same program. Otherwise return `403`/`forbidden_scope` without cross-tenant existence leakage. That connection is authoritative for manifest enforcement, event `connector_id`, and dedupe namespaces.
- **Batch envelope** (`program_key` is the immutable tenant-scoped `program.slug` wire identifier — there is no separate `program.key` column):
  `{ schema_version: 1, program_key: string, batch_id: uuid_v7, sent_at: ISO8601_UTC, events: EventEnvelope[1..500] }`
  `ProvenanceEnum = 'first_party'|'edge_measured'|'origin_measured'|'client_supplied'` (ingest/conversion events only; broader provider-only classes `platform_reported`/`linkedin_api`/`estimated` are forbidden here). `EventEnvelope = { event_id: string(1..128), event_type, occurred_at: ISO8601_UTC, provenance: ProvenanceEnum, payload: object }`
- **Exact 7 canonical `event_type` values:**
  1. **`arrival`** *(no `subject_id`)*: `{ ref: string|null, click_id: hex12|null, click_origin: 'edge_redirect'|'origin_arrival'|'none', via: string|null, carry: boolean, traffic_class: 'human'|'bot'|'preview'|'prefetch'|'unknown', device_class: 'mobile'|'tablet'|'desktop'|'webview'|'unknown', ref_integrity, registry_status, is_nurture?: boolean, utm?: Utm|null }` (`carry = true` requires `click_origin = 'origin_arrival'` AND `click_id !== null`).
  2. **`touch.bound`**: `{ identity_namespace, external_subject_id, hmac_key_version?, ref: string|null, click_id: hex12|null, via: string|null, arrived_at: ISO8601, carried_by: 'url'|'login_state'|'cookie'|'inline_conversion', ref_integrity, registry_status, touch_class: 'click'|'shared', is_nurture: boolean, utm?: Utm|null, referrer_subject_id?: string|null }` (`ref` nullable **only** when `utm` is non-empty; rejected with `opted_out_subject` when `subject.opted_out_at IS NOT NULL`, or `erased_subject_tombstoned` when tombstoned).
  3. **`stage.entered`**: `{ identity_namespace, external_subject_id, hmac_key_version?, stage_key: string, instance_key?: string /* REQUIRED non-empty when stage.is_repeatable=true; defaults to 'default' ONLY when is_repeatable=false */, state_action: 'entered'|'withdrawn'|'resubmitted'|'declined'|'deferred'|'reversed', completed_section_keys?: string[], current_section_key?: string|null, last_active_at?: ISO8601|null, is_returning?: boolean|null, referrer_subject_id?: string|null, self_reported_source?: string|null /* max 256 chars, control chars rejected */, inline_ref?: { ref: string|null, via?: string|null, utm?: Utm|null, arrived_at?: ISO8601|null }|null }` (`inline_ref` synthesizes a `touch` with `carried_by = 'inline_conversion'`, `arrived_at = inline_ref.arrived_at ?? event.occurred_at`; emits no fake `arrival`. If `subject.opted_out_at IS NOT NULL`, `conversion` state still updates for aggregate reconciliation honesty, while `inline_ref` and `referrer_subject_id` are dropped without creating any `touch` or source link. **Empty or unverifiable `inline_ref` never rejects an otherwise valid conversion:** `ref: null` with a `utm` that is null or empty after normalization (even when `via` is present), or a non-null `ref` that fails verification (format, check character, signature, expiry, retirement, unknown placement), synthesizes no `touch`, while `conversion` state still updates and the event is `accepted` / `ok`. Structural and UTM-hygiene failures — unknown keys, `ref: ""` or longer than 128 chars, an invalid `arrived_at`, email-like or `%40` values, control chars — remain `invalid_schema`).
  4. **`stage.progress`**: `{ identity_namespace, external_subject_id, hmac_key_version?, stage_key: string, completed_section_keys: string[], current_section_key?: string|null, last_active_at: ISO8601 }` (zero essays/resumes/answers; **applies only to non-repeatable `is_repeatable = false` / `instance_key = 'default'` stages** — repeatable stages return `invalid_schema`).
  5. **`daily_totals`**: `{ day: 'YYYY-MM-DD', timezone: IANA_TZ, arrivals_count: int, binds_count: int, opt_outs_count: int, stage_counts: Record<stage_key, { entered: int, active: int, withdrawn: int, reversed: int }>, error_counts: Record<'invalid_ref'|'expired_ref'|'retired_ref'|'outbox_error'|'rate_limited', int> }`. **All counts are cumulative program-to-date snapshots as of `23:59:59.999` local program TZ on `day`.** Stored in `origin_daily_total` (latest `sent_at` wins).
  6. **`reminder.assigned`**: `{ identity_namespace, external_subject_id, hmac_key_version?, campaign_key: string, run_id: uuid, arm: 'sent'|'holdout', template_key?: string|null }` (never carries emails).
  7. **`subject.deleted`**: `{ identity_namespace, external_subject_id, hmac_key_version?, reason: 'erased'|'opt_out', requested_at: ISO8601 }` (**distinct semantics; do NOT conflate**):
     - **`reason = 'erased'` (hard erasure):** `app_web` inserts `erasure_tombstone` (`reason = 'erased'`), sets `subject.deleted_at = now()`, and enqueues `erasure.process` through `enqueueWorkerJob` from `@waggle/db` (which calls `public.enqueue_worker_job` with SQL-enforced tenant-prefixed keys) (`app_worker` performs deletions, performs the exact `{"erased":true}` payload scrub, external `erasure_ledger` append, and `attribution.rerun` / rollup rebuild — `app_web` holds zero Blob/R2 write credentials). Subsequent events for this `ledger_hash` fail with **`erased_subject_tombstoned`**.
     - **`reason = 'opt_out'` (per-subject source-linking opt-out — preserves aggregate conversion totals):** If the `ledger_hash` is already tombstoned, return `erased_subject_tombstoned` (no-op; never resurrect). Otherwise `app_web` atomically upserts `subject`, sets **`subject.opted_out_at = COALESCE(subject.opted_out_at, requested_at)`** (does **NOT** set `deleted_at`, does **NOT** insert `erasure_tombstone`, does **NOT** append to `erasure_ledger`), **deletes all `touch` rows for `(org_id, subject_id)`**, nulls `referrer_subject_id` on that subject, clears `series_cohort_membership.origin_bucket_id`, and nulls `event.subject_id` plus `event_dedupe.subject_id_hash` for that subject (dedupe rows still prevent event-id replays), keeps active `conversion` rows intact so aggregate counts remain honest and resolve to **`Unattributed`**, and enqueues **`attribution.rerun`** through `enqueueWorkerJob` from `@waggle/db` (SQL-enforced tenant-prefixed keys) for each affected `program_id`. Future `touch.bound` events fail with **`opted_out_subject`** (and `stage.entered` drops `inline_ref` / `referrer_subject_id` while maintaining conversion state). Stored `event.payload_json` never contains `external_subject_id`, `referrer_subject_id`, `hmac_key_version`, or subject-derived ledger hashes. On opt-out, the same single `UPDATE public.event` that nulls `subject_id` must, for `stage.entered`/`touch.bound`, also null top-level `ref_code`, `click_id`, `link_version_id` and strip payload keys `inline_ref`,`ref`,`via`,`utm`,`ref_code`,`click_id`; anonymous `arrival` rows remain untouched, `event_dedupe` rows remain for replay protection, conversion rows remain as `Unattributed`, and `series_cohort_membership` keeps `ledger_hash` while `origin_bucket_id` is nulled so later hard erasure can still supersede. A later `reason = 'erased'` supersedes opt-out and performs full hard erasure.
  - **Opt-out source stripping (strict privacy rule):** Every stored `event.payload_json` omits `external_subject_id`, `referrer_subject_id`, `hmac_key_version`, and subject-derived ledger hashes. On `reason='opt_out'`, in the same single `UPDATE public.event` that nulls `subject_id`, rows of type `stage.entered`/`touch.bound` also null top-level `ref_code`, `click_id`, `link_version_id` and strip payload keys `inline_ref`,`ref`,`via`,`utm`,`ref_code`,`click_id`; anonymous `arrival` rows are untouched, `event_dedupe` rows remain with null subject hash for replay protection, conversion rows remain as `Unattributed`, and `series_cohort_membership` keeps `ledger_hash` while `origin_bucket_id` is nulled so later hard erasure still supersedes. Post-opt-out `stage.entered` uses the same stripped event shape while updating conversion state.

- **Capability enforcement (`capability_disabled`):** Resolve the ingesting connection's 16-field manifest via the API key's non-null `connector_id` (ingest keys are never connectionless). `arrival` requires `supports_arrival_logging`; standalone `touch.bound` requires `supports_multi_touch`; progress fields/`stage.progress` require `supports_stage_progress`; `stage.entered.self_reported_source` requires `supports_self_report`; `reminder.assigned` requires `supports_origin_reminders`; `subject.deleted` `reason='erased'` requires `supports_erasure_webhook`; `subject.deleted` `reason='opt_out'` requires `supports_opt_out`; `is_repeatable=true` stages require `supports_repeat_conversions`. Origin-local cookie/login-state behavior separately honors `supports_first_party_cookie`/`supports_login_state_carry`.
- **Shared field rules:**
  - Type shorthands: `hex12` = exactly `/^[0-9a-f]{12}$/` (leading zeros preserved); `uuid_v7` = lowercase RFC 9562 UUIDv7; `ISO8601` = RFC3339 with an explicit offset (`Z` or numeric), naive timestamps rejected; `ISO8601_UTC` = RFC3339 serialized in UTC with trailing `Z` (up to 6 fractional digits accepted/normalized); `ISO8601_UTC_truncated_to_hour` = `YYYY-MM-DDTHH:00:00Z`.
  - `identity_namespace`: `^[a-z0-9_.-]{1,64}$`.
  - `external_subject_id`: opaque pseudonym, max 128 chars; SDK format `v<key_version>_<64 lower hex>` = `HMAC-SHA256(subject_hmac_key[v], "waggle.subject.v1\0" || identity_namespace || "\0" || origin_user_id)`. Reject strings containing `@`. Effective `hmac_key_version` is the explicit `hmac_key_version` when supplied, otherwise the `v<N>_` prefix when present, otherwise version `1` (legacy unprefixed pilot subjects; core never needs the origin-only subject HMAC secret); if both an explicit field and `v<N>_` prefix are present and disagree, reject `invalid_schema`.
  - `referrer_subject_id`: same format; forward-refs upsert a `subject` row after tombstone check (never resurrect erased referrers); self-referral ignored at attribution; **never** persisted raw inside `event.payload_json`.
  - `utm`: `{ source?, medium?, campaign?, content?, term? }`, trimmed max 128 chars (`source`/`medium`/`campaign` lowercased; `content`/`term` case-preserved), control chars & email patterns rejected.
- **HTTP status codes:** `200` (all accepted/dup) · `207` (mixed) · `400` (malformed JSON/envelope/headers) · `401` (bad token/HMAC/skew; 0 bytes stored) · `403` (wrong scope/`program_key`) · `413` (`> 2 MiB`) · `422` (0/>500 events, unknown `program_key`, or 100% permanent rejects) · `429` (+ `Retry-After`) · `500`/`503` (retryable).
- **Response body:** `{ batch_id, received_at, summary: { accepted, duplicate, rejected }, results: [{ index, event_id, status: 'accepted'|'duplicate'|'rejected', reason_code, retryable: boolean }] }`.
- **Frozen `reason_code` enum:** `ok`, `duplicate_event`, `invalid_schema`, `unknown_event_type`, `unknown_stage_key`, `unknown_program_key`, `invalid_state_action`, `invalid_timestamp`, `future_timestamp`, `missing_identity_namespace`, `missing_external_subject_id`, `missing_instance_key`, `invalid_ref_format`, `invalid_ref_sig`, `expired_ref`, `retired_ref`, `bare_ref_disabled`, `unsupported_ref_version`, `invalid_utm`, `invalid_click_origin`, `erased_subject_tombstoned`, `opted_out_subject`, `capability_disabled`, `unknown_new_rate_limited`, `payload_too_large`, `batch_too_large`, `unauthorized`, `forbidden_scope`, `review_window_active`, `rate_limited`, `internal_error`.
- **UTC `bucket_month` & `dedupe_key` formulas (never embeds plaintext `external_subject_id`):**
  - `bucket_month = date_trunc('month', occurred_at AT TIME ZONE 'UTC')::date`.
  - `arrival` (edge): `'edge'`, `'arr:' || coalesce(placement_ref_id, 'unk') || ':' || coalesce(click_id, event_id)`
  - `arrival` (origin, `carry = false`): `'origin:' || connector_id`, `'arr:' || coalesce(click_id, event_id) || ':first'`
  - `arrival` (origin, `carry = true`, **case a**) **AND** duplicate bind marker (core ingest on `uq_touch_subject_click` `23505`, **case b**): **unified namespace** `'core:carry'`, `'carry:' || coalesce(placement_ref_id::text, 'unk:' || ref_code) || ':' || click_id || ':' || to_char(occurred_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24')` *(at most 1 `carry_hit` per `(org_id, placement_ref_id, click_id, UTC hour)` across both paths combined!)*
  - `touch.bound`: `'ingest:' || connector_id`, `'tb:' || event_id`
  - `stage.entered`: `'ingest:' || connector_id`, `'se:' || event_id`
  - `stage.progress`: `'ingest:' || connector_id`, `'sp:' || event_id`
  - `daily_totals`: `'ingest:' || connector_id`, `'dt:' || event_id`
  - `reminder.assigned`: `'ingest:' || connector_id`, `'ra:' || run_id || ':' || sha256(ledger_hash || ':' || campaign_key)`
  - `subject.deleted`: `'ingest:' || connector_id`, `'sd:' || event_id`
  - SendGrid webhook: `'sendgrid:' || connection_id`, raw unbounded `sg_event_id`
- **`event_dedupe.subject_id_hash`:** Identical to `subject.ledger_hash` (computed via `ErasureLedgerPort.hashSubjectId()`), `NULL` on subjectless events.

### 4.2 Edge→Core Ingest (`POST /api/ingest/edge`)

- **Global env auth (NOT `resolve_api_key` — multi-tenant batches have no single `org_id`!):** Constant-time check against `EDGE_INGEST_BEARER_TOKEN` + push-time `X-Signature: v1=<64 lower hex>` = **`HMAC-SHA256(EDGE_INGEST_HMAC_SECRET, X-Timestamp + "." + X-Batch-Id + "." + raw_body_bytes)`** (`X-Batch-Id: <uuid_v7>`, skew `±300s`). Edge batch body shape is exactly `{ events: [...] }`; `batch_id` travels only in `X-Batch-Id` covered by the push HMAC. Tenant identity fields are all-or-none: either all of `org_id`/`program_id`/`placement_ref_id` are non-null, or all are null with `click_id`/`ref_integrity` null and `is_nurture=false`.
- Max body **`1 MiB`**, max **`100` events/batch** (`QUEUE_BATCH_MAX = 100`).
- Item payload: `{ event_id: uuid_v7, org_id: uuid|null, program_id: uuid|null, host_id: uuid, placement_ref_id: uuid|null, ref_code: string, click_id: hex12|null, is_nurture: boolean, click_origin: 'edge_redirect', ref_integrity: 'signed_click'|'registry_bare'|null, registry_status, traffic_class, device_class, via_ref: string|null, carry: false, occurred_at: ISO8601_UTC }`. Core stores matched items with `provenance = 'edge_measured'` (the field is authoritative/core-derived, not client-supplied).
- **KV-miss handling:** When `org_id IS NULL` (unknown host/code miss), increment aggregate `hit_count` in non-tenant `edge_unknown_ref_daily(host_id, day, hit_count)` — never insert fake `org_id` rows into RLS tenant tables. For matched items, core verifies `org_id` active, enforces tenant-scoped `dedupe_key`, checks `retired_at` retroactively, returns the §4.1 `200`/`207` response shape.

### 4.3 On-Demand Origin `POST /incomplete` & `POST /incomplete/reminders`

- **`POST /incomplete` (`Cache-Control: no-store`, `Pragma: no-cache`, `X-Content-Type-Options: nosniff`):**
  - **Auth:** `Authorization: Bearer <incomplete_service_token>` + **`60s`-TTL Ed25519 assertion JWT** (`alg: 'EdDSA'`, `kid` = pilot single `INCOMPLETE_ASSERTION_KID`, verified against `INCOMPLETE_ASSERTION_PUBLIC_KEY_B64`; multi-kid keyring deferred until key rotation starts; claims: `{ iss: 'waggle-web', aud: 'waggle-origin-incomplete', jti: uuid_v7, sub: uuid, org_id: uuid, program_key: string, role: 'outreach', iat, exp: iat + 60 }`). Origin MUST independently enforce **`review_window_active == false`**, incomplete-only filtering, and (when origin staff IDs are mapped) origin-side RBAC.
  - **Request** (`additionalProperties: false` — rejects `subject_id`, `subject_ids`, `source_bucket`, `placement_ref`, `campaign`, `utm_*` with `400 forbidden_filter`): `{ stage_key?: string, min_idle_hours?: int, cursor?: string, limit?: int /* default 50, max 100 */ }`.
  - **Origin response (pseudonymous key for transient RAM join):** `{ items: [{ identity_namespace: string, external_subject_id: string, email: string, first_name?: string, stage_key: string, completed_section_keys: string[], total_sections: int, furthest_section_label: string, last_active_at_hour: ISO8601_UTC_truncated_to_hour, idle_hours: int }], next_cursor: string|null, snapshot_at: ISO8601, total_incomplete_estimate?: int }`. Zero essays, resumes, scores, or demographics.
  - **Transient RAM-only join rule (closes P0-1):** BFF joins `(org_id, identity_namespace, external_subject_id)` against Waggle `subject` / `touch` / `attribution_credit` **strictly in request-scoped server RAM**, fetching at most **`INCOMPLETE_SCAN_MAX = 1000`** records (10 × 100) per filtered/reconciled view and returning at most **`INCOMPLETE_PAGE_MAX = 50`** joined rows per UI page. **NEVER** persist, cache, or log `(email, source_bucket)` or `(email, external_subject_id)` in DB, KV, Redis, telemetry, logs, browser storage, or URLs. BFF strips `external_subject_id` and `identity_namespace` before responding to the browser (returns resolved `source_bucket_key`, `source_bucket_label`, `placement_ref_code?`, `attribution_label`, `warmth_tier`). When `loaded_count < total_incomplete_estimate` or scan cap hits, UI MUST display: **`"Filtered across N loaded records (scan cap: 1,000)"`**.
  - **CSV export (shared by `/api/incomplete/export` & `Cycle Seal`):** Postgres `rate_limit_bucket` caps: `500` rows/export (`INCOMPLETE_EXPORT_MAX_ROWS`), `5`/user/24h (`INCOMPLETE_EXPORT_USER_DAILY_MAX`), `20`/org/24h (`INCOMPLETE_EXPORT_ORG_DAILY_MAX`). Step-up: **`auth_time <= 900s`** (`EXPORT_STEP_UP_MAX_AGE_S = 900`), reason `>= 10` chars. CWE-1236: prefix `'` when **first char OR first non-whitespace char** ∈ `= + - @ \t \r \n`, THEN apply **RFC 4180** quoting (wrap `"..."`, double internal `"`). Headers: `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="<sanitized>.csv"`, `Cache-Control: no-store`, `Pragma: no-cache`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`. Watermark comment: `# exported_by=<value max 128 chars> exported_at=<ISO8601> program=<slug> filter=<value max 128 chars> row_count=<n> reason=<value max 160 chars>`; every interpolated value strips `\r`, `\n`, and leading `#`, then truncates to its stated maximum.
- **`POST /incomplete/reminders` (when `supports_origin_reminders = true`):**
  - Same auth, assertion JWT, and origin `review_window_active == false`; **step-up `auth_time <= 300s`** (`STEP_UP_MUTATION_MAX_AGE_S = 300`, bulk email!).
  - **Request** (`additionalProperties: false`): `{ idempotency_key: uuid, dry_run: boolean, template_key: string, stage_key?: string, min_idle_hours?: int, holdout_percent: int /* 0..20; MUST be 0 if is_final_deadline */, is_final_deadline: boolean, campaign_key: string, max_recipients: int /* 1..2000 */ }`.
  - **Response:** `{ run_id, idempotency_key, dry_run, status: 'preview'|'queued'|'completed'|'rejected', counts: { eligible, skipped_cooldown, skipped_cap, skipped_opted_out, skipped_terminal, holdout_assigned, queued_for_send }, reason_code: string|null }`.
  - Cooldown `>= 72h` (`COOLDOWN_MIN_H`), max `3` reminders/program/subject (`REMINDER_MAX_PER_PROGRAM = 3`), idempotency `30d` (`REMINDER_IDEMPOTENCY_TTL_D = 30`). Origin emits `reminder.assigned` without emails.

### 4.4 SendGrid Webhook (`POST /api/webhooks/sendgrid/[connectionId]`)

- Resolve `org_id` via `SECURITY DEFINER resolve_connection_for_webhook(connectionId)`. `connection.config_json` keys: `{ sendgrid_public_key_pem: string, allowed_categories: string[] }`.
- Pre-buffer cap **`1 MiB` (`1,048,576` bytes)** (`413` pre-parse).
- Verify **ECDSA P-256 / SHA-256** (`X-Twilio-Email-Event-Webhook-Signature` base64 DER ASN.1) over **`timestamp_bytes || raw_body_bytes`** using `sendgrid_public_key_pem` before JSON parse (`401`, 0 bytes stored).
- Replay window: **`24 hours` (`86,400 s`)** + unbounded `text` `sg_event_id` dedupe (`>= 30d`).
- Fail-closed category filter: drop any event missing `category`, empty `category[]`, or zero overlap with `allowed_categories[]` in memory before DB write.
- Drop `open`, `click`, `processed`, and per-person `deferred` details. Persist aggregate counters only (`delivered`, `bounce`, `dropped`, `spamreport`, `unsubscribe`, `group_unsubscribe`, `group_resubscribe`). Scrub `email`, `ip`, `useragent`, URL query strings, and PII-bearing `reason` substrings in memory.
- **`sg_message_id_hash` canonical formula** (`message_hash_log`, `delete_by = occurred_at + 30d`; pilot pins `hmac_key_version = 1` with singular `MESSAGE_HASH_KEY_B64`, keyring migration deferred until rotation starts): normalize `norm_id = raw_sg_message_id.split('.filter')[0]`, then `lower_hex(HMAC-SHA256(MESSAGE_HASH_KEY_B64, "waggle.sgmsg.v1\0" || lowercase_uuid(org_id) || "\0" || lowercase_uuid(connection_id) || "\0" || norm_id))`.

---

## 5. Data Model, Tenancy, Roles, RLS & Core Tables

**Conventions:** **PostgreSQL 16**. **App-generated UUIDv7 PKs** via `uuid` package (`id uuid PRIMARY KEY`, zero DB `DEFAULT uuidv7()`). Tenant tables carry `org_id uuid NOT NULL` + composite FKs `(org_id, <fk>)`. Provider-derived tables carry `provenance text NOT NULL` (`'first_party'|'edge_measured'|'origin_measured'|'platform_reported'|'client_supplied'|'linkedin_api'|'estimated'`) and `delete_by timestamptz NULL`.

### 5.1 Passwordless Role Bootstrap, Explicit RLS Policies, `waggle_resolver` & Worker Enqueue

- **Three separate DB login roles & pools + one `NOLOGIN` resolver role (ZERO `SET LOCAL ROLE` in app code):**
  - `migrator`: `LOGIN NOSUPERUSER NOBYPASSRLS`; DDL owner; owns `auth` schema, runs migrations & monthly partition maintenance (`MIGRATOR_DATABASE_URL` deploy/maint only). Granted `GRANT waggle_resolver TO migrator WITH INHERIT FALSE, SET TRUE;` (PG 16) strictly so migrations can transfer resolver function ownership without `migrator` ever inheriting `BYPASSRLS`.
  - `app_web`: `LOGIN NOSUPERUSER NOBYPASSRLS`; DML on app tables + `auth` schema (Better Auth shares this pool; **zero DDL**, **zero direct `graphile_worker` grants** — enqueues strictly via `public.enqueue_worker_job(...)`).
  - `app_worker`: `LOGIN NOSUPERUSER NOBYPASSRLS`; DML on app tables + `graphile_worker` + `r2_replay_object` (zero DDL, zero `auth` access); iterates one `org_id` at a time.
  - **`waggle_resolver`** *(Option A — frozen least-privilege model compatible with PG 16 + Azure PG Flexible Server 16)*: **`NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS`**. Owns **only** the 8 narrow `SECURITY DEFINER` resolver functions below, with **`SELECT`-only** grants on `public.{organization, short_binding, api_key, membership, connection, host, placement_ref, event_default, event_dedupe_default}` and **zero** `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE` grants. Adds `0` connections to the PG pool cap.
- **Passwordless role bootstrap:** **`0001_b0_core.sql` contains ZERO `CREATE ROLE ... PASSWORD` or password literals.** Env-driven provisioning creates all 4 roles (`migrator`, `app_web`, `app_worker`, `waggle_resolver`) + `GRANT waggle_resolver TO migrator WITH INHERIT FALSE, SET TRUE;` before migrations:
  - Local dev/CI: `infra/docker/pg-init/00-roles.sh` reads `MIGRATOR_DB_PASSWORD`, `APP_WEB_DB_PASSWORD`, `APP_WORKER_DB_PASSWORD`.
  - Production (Azure PG Flex 16): Bicep/deploy step executed as `azure_pg_admin` creates roles from secret env vars (PG 16+ on Azure Flexible Server permits `azure_pg_admin` to create/grant `BYPASSRLS` without true superuser).
  - `packages/db` migrate runner runs `graphile-worker`'s schema migrations under `MIGRATOR_DATABASE_URL` (e.g. `makeWorkerUtils({ connectionString, maxPoolSize: 1 }).migrate()` then `release()`) **immediately before** applying `0001_b0_core.sql` (which asserts `graphile_worker.add_job` exists). The migration step then grants `app_worker` `USAGE` on the `graphile_worker` schema/sequences plus DML on its tables and `EXECUTE` on its functions; `app_web` still receives zero direct `graphile_worker` grants.
  - `0001_b0_core.sql` asserts all **4** roles exist, verifies `migrator`/`app_web`/`app_worker` have `NOT rolsuper AND NOT rolbypassrls` and `waggle_resolver` has `NOT rolcanlogin AND NOT rolsuper AND rolbypassrls` (`RAISE EXCEPTION` on mismatch), and applies `GRANT`/`REVOKE` only.
- **Explicit RLS policies (every tenant table + partition retains `ENABLE` + `FORCE ROW LEVEL SECURITY`):**
  - **Standard tenant tables** (have `org_id uuid NOT NULL`): `FOR ALL USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid) WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)`.
  - **`organization`** (no `org_id`, PK = `id`): `FOR ALL USING (id = NULLIF(current_setting('app.org_id', true), '')::uuid) WITH CHECK (id = NULLIF(current_setting('app.org_id', true), '')::uuid)`.
  - **`host`** (`org_id uuid NULL`, `NULL` = shared platform host): **`host_tenant_select`** (`FOR SELECT USING (org_id IS NULL OR org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)`); **`host_tenant_insert`** (`FOR INSERT WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)` — PostgreSQL forbids `USING` on `INSERT`); **`host_tenant_update`** (`FOR UPDATE USING (...) WITH CHECK (...)` with the same tenant predicate in both); **`host_tenant_delete`** (`FOR DELETE USING (...)` — PostgreSQL forbids `WITH CHECK` on `DELETE`); plus **`host_shared_migrator`** (`FOR ALL TO migrator USING (org_id IS NULL) WITH CHECK (org_id IS NULL)`) so `migrator` (`NOBYPASSRLS`) can seed/mutate shared platform hosts while tenant rows stay governed by `app.org_id`.
  - **Partitioned tables (`event`, `event_dedupe`) + every child partition incl. `event_default` and `event_dedupe_default`:** Explicit `ENABLE` + `FORCE ROW LEVEL SECURITY` + `tenant_isolation` policy on parent AND every partition! On `event_default` and `event_dedupe_default` only, add two distinctly named policies **`default_drain_migrator_select`** (`FOR SELECT TO migrator USING (true)`) and **`default_drain_migrator_delete`** (`FOR DELETE TO migrator USING (true)`) so `migrator` can drain unexpected rows into newly created monthly partitions (setting `app.org_id` per row on `INSERT`) without possessing `BYPASSRLS`.
  - **Non-tenant infra tables (`r2_replay_object`, `edge_unknown_ref_daily`):** No RLS; `REVOKE ALL FROM PUBLIC`; `r2_replay_object` granted to `app_worker` only; `edge_unknown_ref_daily` granted `INSERT/UPDATE/SELECT` to `app_web` and `SELECT/DELETE` to `app_worker`.
- **Mandatory transaction wrapper (`withTenantTx`):** `try { BEGIN; SELECT set_config('app.org_id', $1, true); ...; COMMIT; } catch (e) { await ROLLBACK; throw e; } finally { client.release(); }`.
- **Narrow `SECURITY DEFINER` resolvers** (**`waggle_resolver`-owned** — `0001_b0_core.sql` runs `GRANT USAGE, CREATE ON SCHEMA public TO waggle_resolver;` before `ALTER FUNCTION ... OWNER TO waggle_resolver;` and `REVOKE CREATE ON SCHEMA public FROM waggle_resolver;` immediately after, as required by PG 16 ownership-transfer rules; all set `SET search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC`):
  1. `resolve_short_binding(p_host_id uuid, p_code text)` → `(org_id, program_id, placement_ref_id, short_binding_id, status, schedule_json, ref_code, is_nurture, version)` — `app_web`.
  2. `resolve_api_key(p_key_prefix text, p_key_hash text)` → `(org_id, api_key_id, key_hash, scope, program_id, connector_id, signing_secret_enc, expires_at, revoked_at)` — `app_web`.
  3. `list_active_org_ids()` → `SETOF uuid` — **`app_worker` only**.
  4. `list_user_memberships(p_user_id uuid)` → `(org_id, org_slug, role, can_export_contacts)` — `app_web`.
  5. `resolve_connection_for_webhook(p_connection_id uuid)` → `(org_id, program_id, connector_type, status, config_json)` — `app_web`.
  6. `list_edge_host_bindings(p_hostname text)` → `(host_id, org_id, status)` — `app_web`; dedicated hosts return zero rows when their owning organization is `suspended` (shared hosts remain visible).
  7. **`count_default_partition_rows()`** → `(event_default_count bigint, event_dedupe_default_count bigint)` — **`app_worker` only** (zero row data, zero `org_id`s; detects suspended AND bogus `org_id` rows inside `*_default` under `FORCE RLS`).
  - All ingress/UI resolvers fail closed for suspended orgs; in particular `list_edge_host_bindings` filters dedicated hosts whose owning organization is not `active`, while still returning shared hosts.
  8. **`list_compliance_org_ids()`** → `SETOF uuid` — **`app_worker` only**; returns every organization id (`active` and `suspended`) strictly for statutory erasure replay and retention purge iteration. It must not be used for ordinary workload scheduling.
- **Narrow `app_web` worker-enqueue wrapper (resolves P0-4):**
  - **`public.enqueue_worker_job(p_task text, p_payload jsonb, p_run_at timestamptz DEFAULT now(), p_job_key text DEFAULT NULL, p_job_key_mode text DEFAULT 'replace') RETURNS bigint`** — **`migrator`-owned** (`SECURITY DEFINER SET search_path = public, graphile_worker, pg_temp`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE ... TO app_web`; `app_web` holds **zero** direct grants on `graphile_worker` schema/functions/tables).
  - Enforces strict task allowlist **`('erasure.process', 'connector.test_connection', 'connector.sync', 'attribution.rerun', 'cycle.seal')`** (rejects worker-only tasks `edge.r2_replay`, `erasure.replay`, `retention.purge`, `vault.rewrap` and unknown tasks with `42501`), validates `p_job_key_mode IN ('replace', 'preserve_run_at', 'unsafe_dedupe')` (`22023`), requires `jsonb_typeof(p_payload) = 'object'` and rejects unless the tenant equality predicate **IS TRUE** (`(p_payload->>'org_id')::uuid = NULLIF(current_setting('app.org_id', true), '')::uuid`), so missing, unset, mismatched, or malformed tenant `org_id` fails closed with `42501`; rejects any non-null `p_job_key` not starting with `v_context_org::text || ':'` (`42501`) or with empty/whitespace suffix or length `> 512` (`22023`), and delegates to `SELECT (graphile_worker.add_job(identifier := p_task, payload := p_payload::json, run_at := p_run_at, job_key := p_job_key, job_key_mode := p_job_key_mode)).id` (application code calls `enqueueWorkerJob` from `@waggle/db` with an org-local unprefixed `jobKey`; callers handle nullable `bigint` when an active lock prevents `job_key` replace).
- **Graphile-worker RLS ownership:** `packages/db` migrations must create `app_worker_all` (`FOR ALL TO app_worker USING (true) WITH CHECK (true)`) on every RLS-enabled graphile-worker private table; later lanes verify this instead of adding duplicate `CREATE POLICY` migrations.
- **`auth` schema DDL ownership (resolves P0-4):** **`0001_b0_core.sql` (`migrator`) creates the `auth` schema and all Better Auth tables (`auth.user`, `auth.session`, `auth.account`, `auth.verification`, incl. `auth.user.deleted_at timestamptz NULL` and Better Auth UUID id columns permitted `DEFAULT pg_catalog.gen_random_uuid()` as the sole DB UUID-default exception)** and grants `USAGE ON SCHEMA auth` + `SELECT, INSERT, UPDATE, DELETE` on those 4 tables to `app_web` (`app_web` has zero DDL; `app_worker` has zero `auth` access). Better Auth MUST set **`database.schemaName: "auth"` and `advanced.database.generateId: "uuid"` and top-level `telemetry: { enabled: false }`; physical table/column names MUST be derived from the installed `better-auth@1.7.32` schema/adapter (never assumed snake_case)** (never auto-migrating or running Better Auth CLI against `app_web`; schema changes land as numbered `migrator` SQL migrations in `0010–0019`). No `org_id`; reachable only via `packages/auth`. Soft-delete `auth.user.deleted_at timestamptz NULL` (never hard-delete).

### 5.2 Exact Review-Window Mutex & `/incomplete` Truth Table (Resolves P0-5)

**Single invariant:** **`owner` and `admin` have ZERO implicit `outreach` / `/incomplete` PII / export access in ANY state** (neither `review_window_active = false` nor `true`). `can_export_contacts` is honored **only** on an active `outreach` role row (**`role = 'outreach' AND can_export_contacts = true` on the same row** in `membership` or `program_role_grant`, enforced by `assertOutreachAllowed`) and is **forbidden** (`CHECK`) on any `reviewer` row. During `program.review_window_active = true`, **all `/incomplete` PII reads, CSV exports, and `POST /incomplete/reminders` calls are hard-blocked (`403 review_window_active`) for every role**, enforced independently by both Waggle BFF and origin. **Concurrency lock (`0010`):** every branch of `enforce_review_window_mutex` requires `READ COMMITTED` (otherwise `23514` `enforce_review_window_mutex_isolation`) and takes `pg_advisory_xact_lock(hashtextextended('review_window_mutex:' || org_id::text, 0))` before validating dual `outreach` + `reviewer` state; it takes no `FOR UPDATE` lock on `program`. On `program` it is an `AFTER UPDATE` trigger, so the row lock always precedes the advisory lock. A transaction that holds the advisory lock must therefore not update a `program` row afterwards (`40P01`).

| Effective Roles on `(org, program)` (union of `membership` + `program_role_grant`) | `review_window_active = false`: Grant Mutation | `review_window_active = false`: `/incomplete` PII Read / Export / Remind | `review_window_active = true`: Grant Mutation | `review_window_active = true`: `/incomplete` PII Read / Export / Remind |
|---|---|---|---|---|
| `owner` / `admin` only (no `outreach`, no `reviewer`) | Allowed (step-up ≤300s) | **DENIED** (`403`; aggregate-only UI) | Allowed (except granting self both `outreach` & `reviewer`) | **DENIED** (`403 review_window_active`) |
| `owner` / `admin` + explicit `outreach` (no `reviewer`) | Allowed | Read + Remind **ALLOWED** (step-up ≤300s for remind); Export iff `outreach.can_export_contacts = true` (step-up ≤900s) | Cannot add `reviewer` on this program (`23514`) | **DENIED** (`403 review_window_active`) |
| `outreach` only (no `reviewer`) | N/A | Same as row above | Cannot add `reviewer` on this program (`23514`) | **DENIED** (`403 review_window_active`) |
| `reviewer` only (no `outreach`, `can_export_contacts = false`) | N/A | **DENIED** (`403`; aggregate-only) | Cannot add `outreach` or `can_export_contacts = true` (`23514`) | **DENIED** (`403 review_window_active`) |
| Both `outreach` AND `reviewer` (via any mix of `membership` + `program_role_grant`) | Allowed (warning logged before review opens) | **DENIED** (`403`: resolve conflict before outreach!) | **BLOCKED by DB trigger** (`23514`) — and flipping `review_window_active` `false → true` **fails** (`23514`) until conflict cleared! | **DENIED** (`403 review_window_active`) |
| `marketer` / `analyst` / `volunteer` / `partner` | N/A | **DENIED** (`403`; aggregate-only where allowed) | N/A | **DENIED** (`403 review_window_active`) |

### 5.3 Complete Core Table Definitions

| Table | Fields, PK, Composite FKs & Key Constraints |
|---|---|
| `organization` | `id uuid PK`, `slug text UNIQUE CHECK (slug ~ '^[a-z0-9-]+$' AND slug NOT IN ('admin','api','health','privacy','terms','.well-known','robots.txt','favicon.ico','bio','v1','static','assets','_next'))`, `name text`, `default_host_id uuid NULL` (deferrable FK → `host`), `status` (`active\|suspended`), `created_at` |
| `membership` | `(org_id, user_id) PK`, `role` (`owner\|admin\|marketer\|outreach\|reviewer\|analyst\|volunteer\|partner`), `can_export_contacts bool DEFAULT false`, `created_at`. FK `user_id → auth.user ON DELETE RESTRICT`; `CHECK (role <> 'reviewer' OR NOT can_export_contacts)` |
| `program_role_grant` | `(org_id, program_id, user_id) PK`, `role` (same 8 values), `can_export_contacts bool DEFAULT false`, `created_at`. `CHECK (role <> 'reviewer' OR NOT can_export_contacts)`. Trigger `enforce_review_window_mutex` on `membership`, `program_role_grant`, and `program.review_window_active` enforces §5.2 verbatim |
| `host` | `id uuid PK`, `org_id uuid NULL` (`NULL` = shared platform host), `hostname text UNIQUE` (lowercased punycode), `is_shared bool`, `cf_hostname_id text NULL`, `status` (`pending\|active\|retired`), `pending_expires_at timestamptz NULL`, `created_at` |
| `destination` | `(org_id, id) PK`, `name text`, `base_url text` (normalized `https`, exact host), `allowed_path_prefixes text[] NOT NULL DEFAULT '{}'`, `is_conversion_endpoint bool`, `arrival_url_pattern text NULL`, `landing_url_pattern text NULL`, `approved_by uuid`, `status` (`active\|retired`), `created_at` |
| `api_key` | `(org_id, id) PK`, `program_id uuid NULL`, `connector_id uuid NULL`, `key_prefix text` (`prefix8`), `key_hash text`, `signing_secret_enc bytea NULL` (`v1\|kid\|nonce\|ct+tag`), `scope` (`ingest\|query\|mcp\|registry` — **no `edge_ingest`**!), `last_four text`, `expires_at timestamptz NULL`, `revoked_at timestamptz NULL`, `created_at`. `UNIQUE (key_prefix)`; `CHECK (scope <> 'ingest' OR connector_id IS NOT NULL)` |
| `audit_log` | `(org_id, id) PK`, `actor_type` (`user\|api_key\|system`), `actor_user_id uuid NULL` (FK `→ auth.user ON DELETE RESTRICT`), `actor_api_key_id uuid NULL` (composite FK `ON DELETE RESTRICT`), `action` (`incomplete.export\|incomplete.reminder\|incomplete.access_denied\|secret.rotated\|privacy_mode.changed\|review_window.changed\|role.changed\|role.denied\|erasure.requested\|link.retired\|program.state_changed\|cost.superseded\|cycle.sealed\|connection.changed\|connection.deleted\|api_key.created\|api_key.revoked`), `target_type text`, `target_id text`, `row_count int NULL`, `reason text NULL`, `metadata_json jsonb` (zero PII; `connection.*` and `api_key.*` entries carry structural metadata only: ids, closed vocabularies, field and top-level key names, counts — never a `config_json` value, `display_name`, token, `key_hash`, signing secret or `last_four`), `created_at`. **`REVOKE UPDATE, DELETE, TRUNCATE FROM app_web, app_worker`** |
| `rate_limit_bucket` | `(org_id, bucket_key, window_start) PK`, `count int NOT NULL`, `expires_at timestamptz NOT NULL` |
| `program` | `(org_id, id) PK`, `slug text` (immutable post-publish), `name text`, `series_key text NULL`, `timezone text` (IANA), `currency char(3)`, `default_labor_rate_cents int NULL`, `goals_json jsonb`, `privacy_mode` (`M0\|M1\|M2`), `cookie_mode` (`off\|consent_gated\|on`), `allow_bare_fallback bool DEFAULT true`, `privacy_policy_approved_at timestamptz NULL`, `privacy_policy_version text NULL`, `current_state` (`pre_open\|open\|closed\|event_live\|post_event`), `review_window_active bool DEFAULT false`, `decision_blindness_enabled bool DEFAULT false`, `audience_age_policy` (`adult_18_plus\|mixed_or_unknown\|under_18_forced_m0`), `program_end_at timestamptz NULL`, `active_attribution_run_id uuid NULL` (deferrable composite FK → `attribution_run`), `sealed_at timestamptz NULL`. `UNIQUE (org_id, slug)`; `CHECK ((privacy_mode IN ('M0','M1') AND cookie_mode = 'off') OR (privacy_mode = 'M2' AND cookie_mode IN ('consent_gated','on')))`; `CHECK (audience_age_policy <> 'under_18_forced_m0' OR (privacy_mode = 'M0' AND cookie_mode = 'off'))` |
| `program_stage` | `(org_id, id) PK`, `program_id`, `key text`, `label text`, `position int`, `stage_kind` (`subject_conversion\|attendance\|custom`), `is_terminal bool`, `is_primary_goal bool DEFAULT false`, `is_reversible bool`, `is_funnel_eligible bool`, `is_repeatable bool`, `is_decision_blind bool`, `supports_section_progress bool`, `entry_semantics` (`first_entry_only\|repeatable`). `UNIQUE (org_id, program_id, key)`; partial `UNIQUE INDEX (org_id, program_id) WHERE is_primary_goal`; `CHECK ((is_repeatable AND entry_semantics = 'repeatable') OR (NOT is_repeatable AND entry_semantics = 'first_entry_only'))` |
| `program_stage_section` | `(org_id, id) PK`, `program_id`, `stage_id`, `section_key text`, `label text`, `position int`. `UNIQUE (org_id, stage_id, section_key)` |
| `program_tag` | `(org_id, id) PK`, `program_id`, `dimension` (`angle\|format`), `slug text`, `label text`, `status` (`active\|deprecated`). `UNIQUE (org_id, program_id, dimension, slug)` |
| `campaign` | `(org_id, id) PK`, `program_id`, `key text`, `name text`, `starts_at timestamptz`, `ends_at timestamptz`, `status` (`active`|`retired` only). `UNIQUE (org_id, program_id, key)` |
| `source_bucket` | `(org_id, id) PK`, `program_id`, `default_campaign_id uuid NULL`, `key text CHECK (key NOT IN ('unattributed','direct','unregistered_link','site_origin_unknown'))`, `name text`, `channel_group text`, `sort_order int`, `is_nurture_default bool DEFAULT false`. `UNIQUE (org_id, program_id, key)` |
| `placement_ref` | `(org_id, id) PK`, `program_id`, `source_bucket_id`, `campaign_id uuid NULL`, `ref_code char(7)`, `label text`, `is_universal_default bool`, `parent_placement_id uuid NULL`, `angle_tag_id uuid NULL`, `format_tag_id uuid NULL`, `published_form` (`wrapped\|direct\|both`), `is_nurture bool DEFAULT false`, `destination_id`, `manual_note text NULL`, `status` (`active\|retired`), `retired_at timestamptz NULL`, `version int DEFAULT 1`. Partial `UNIQUE INDEX (org_id, source_bucket_id) WHERE is_universal_default AND status = 'active'`; `CHECK (NOT is_universal_default OR (angle_tag_id IS NULL AND format_tag_id IS NULL))`; `UNIQUE (org_id, ref_code)` |
| `utm_match_rule` | `(org_id, id) PK`, `program_id`, `utm_source text`, `utm_medium text`, `placement_ref_id`, `effective_from timestamptz`, `created_by uuid NOT NULL REFERENCES auth.user(id) ON DELETE RESTRICT`. `UNIQUE (org_id, program_id, utm_source, utm_medium, effective_from)`; `CHECK (utm_source = lower(btrim(utm_source)) AND utm_medium = lower(btrim(utm_medium)) AND length(utm_source) BETWEEN 1 AND 128 AND length(utm_medium) BETWEEN 1 AND 128)`; composite FK `(org_id, placement_ref_id) → placement_ref` |
| `short_binding` | `id uuid PK`, `host_id uuid FK → host`, `code text`, `code_kind` (`canonical\|alias`), `org_id uuid`, `placement_ref_id uuid`, `status` (`active\|retired`), `schedule_json jsonb` (`ProgramState → { destination_id, path_override }`, `path_override` validated against `destination.allowed_path_prefixes`), `version int DEFAULT 1`. **Global `UNIQUE (host_id, code)`**. Every edit increments `version` and appends `link_version` |
| `link_version` | `(org_id, id) PK`, `placement_ref_id`, `version int`, `destination_url text`, `campaign_id uuid NULL`, `source_bucket_id`, `angle_tag_key text NULL`, `format_tag_key text NULL`, `effective_from timestamptz`, `effective_to timestamptz NULL`. Append-only |
| `cost_entry` | `(org_id, id) PK`, `program_id`, `scope_kind` (`source_bucket\|placement_ref\|campaign\|shared_overhead`), `source_bucket_id uuid NULL`, `placement_ref_id uuid NULL`, `campaign_id uuid NULL`, `drop_key text NULL` (**REQUIRED non-null when `scope_kind = 'shared_overhead'`**), `period_start date`, `period_end date`, `entry_kind` (`preset\|actual`), `allocation_mode` (`additive\|carve_out`), `replaces_preset bool DEFAULT false`, `cash_cents bigint`, `labor_minutes int`, `labor_rate_cents_snapshot int NULL`, `in_kind_cents bigint DEFAULT 0`, `loaded_cents bigint GENERATED ALWAYS AS (cash_cents + ((labor_minutes::bigint * COALESCE(labor_rate_cents_snapshot, 0)::bigint + 30) / 60) + in_kind_cents) STORED`, `currency char(3)`, `status` (`active\|superseded`), `superseded_by_id uuid NULL`, `provenance`, `note text NULL`, `created_at`. CHECKs: `period_start <= period_end`, non-negative amounts, `labor_minutes = 0 OR labor_rate_cents_snapshot IS NOT NULL`, `scope_kind <> 'shared_overhead' OR drop_key IS NOT NULL`, exact matching non-null typed FK for `scope_kind`, trigger `currency = program.currency`. Partial `UNIQUE INDEX ... NULLS NOT DISTINCT WHERE status = 'active'` over `(org_id, program_id, scope_kind, source_bucket_id, placement_ref_id, campaign_id, drop_key, period_start, period_end, entry_kind)` |
| `subject` | `(org_id, id) PK`, `identity_namespace text`, `external_subject_id text`, `hmac_key_version int`, `ledger_hash text NULL` (`el_v<k>_<hex>`), `continuity_group_id uuid NULL`, `series_key text NULL`, `is_returning bool NULL`, `first_seen_program_id uuid`, `referrer_subject_id uuid NULL`, `opted_out_at timestamptz NULL`, `deleted_at timestamptz NULL`, `delete_by timestamptz NULL`. `UNIQUE (org_id, identity_namespace, external_subject_id)`. Self-FK: **`FOREIGN KEY (org_id, referrer_subject_id) REFERENCES subject (org_id, id) ON DELETE SET NULL (referrer_subject_id)`** |
| `erasure_tombstone` | `(org_id, ledger_hash) PK`, `identity_namespace text`, `erased_at timestamptz`, `reason text CHECK (reason = 'erased')` *(opt-out never writes a tombstone or `erasure_ledger` entry; see §4.1 #7)* |
| `series_cohort_membership` | `(org_id, id) PK`, `series_key text`, `cohort_key text`, `program_id`, `origin_bucket_id uuid NULL`, `is_returning bool`, `referrer_cohort_key text NULL`, `stage_outcomes_json jsonb` (tenant-agnostic stage flags), `ledger_hash text NULL`. `UNIQUE (org_id, series_key, cohort_key, program_id)`. Waves 1–3 must not populate/invent cohort derivation; opt-out only nulls `origin_bucket_id` by `(org_id, ledger_hash)` and hard erasure deletes by `(org_id, ledger_hash)` |
| `event` | **Monthly range-partitioned on UTC `occurred_at`** (24 pre-created months anchored at UTC 2026-01 + `event_default`, ALL w/ `FORCE RLS`). PK `(org_id, occurred_at, id)`. Fields: `event_id text`, `event_type`, `schema_version int`, `program_id uuid NULL`, `connector_id uuid NULL`, `subject_id uuid NULL` (zero FK; nulled by `erasure.process`), `click_origin`, `carry bool DEFAULT false`, `traffic_class`, `device_class`, `ref_code text NULL`, `click_id text NULL`, `ref_integrity NULL`, `registry_status NULL`, `link_version_id uuid NULL`, `payload_json jsonb` (ZERO raw `external_subject_id`, `referrer_subject_id`, or emails!), `provenance`, `delete_by timestamptz NULL` |
| `event_dedupe` | **Monthly range-partitioned on UTC `bucket_month`** (24 pre-created months anchored at UTC 2026-01 + `event_dedupe_default`, ALL w/ `FORCE RLS`). PK `(org_id, bucket_month, source_namespace, dedupe_key text)`. Fields: `subject_id_hash text NULL` (`= subject.ledger_hash`; scrubbed on erasure), `expires_at timestamptz` |
| `origin_daily_total` | `(org_id, program_id, day, connector_id) PK`, `timezone text NOT NULL`, `sent_at timestamptz NOT NULL`, `arrivals_count bigint NOT NULL`, `binds_count bigint NOT NULL`, `opt_outs_count bigint NOT NULL`, `stage_counts_json jsonb NOT NULL`, `error_counts_json jsonb NOT NULL`, `updated_at timestamptz NOT NULL` (latest `sent_at` replaces row) |
| `message_hash_log` | `(org_id, id) PK`, `connection_id uuid`, `program_id uuid`, `sg_message_id_hash text`, `hmac_key_version int`, `last_event_type text`, `occurred_at timestamptz`, `delete_by timestamptz NOT NULL` (`occurred_at + 30 days`) |
| `touch` | `(org_id, id) PK`, `program_id`, `subject_id`, `placement_ref_id uuid NULL`, `link_version_id uuid NULL`, `parent_placement_ref_id uuid NULL`, `parent_link_version_id uuid NULL` (composite FK → `link_version`), `click_id text NULL`, `touch_type` (`click\|relay\|referral\|utm_only`), `touch_class` (`click\|shared`), `click_origin` (`edge_redirect\|origin_arrival\|none`), `capture_hint_position text NULL` (ignored by attribution), `carried_by` (`url\|login_state\|cookie\|inline_conversion`), `ref_integrity`, `mixed_integrity bool DEFAULT false`, `registry_status`, `is_nurture bool`, `utm_json jsonb NULL`, `arrived_at timestamptz`, `bound_at timestamptz`, `delete_by timestamptz NULL`. **`CHECK (placement_ref_id IS NOT NULL OR click_id IS NULL)`**. Unique indexes: (1) **`uq_touch_single_click`**: `CREATE UNIQUE INDEX ... ON touch (org_id, program_id, placement_ref_id, click_id) WHERE click_id IS NOT NULL AND touch_class = 'click'`; (2) **`uq_touch_subject_click`**: `CREATE UNIQUE INDEX ... ON touch (org_id, program_id, subject_id, placement_ref_id, click_id) WHERE click_id IS NOT NULL`; (3) **`uq_touch_bare_or_utm`**: `CREATE UNIQUE INDEX ... ON touch (org_id, program_id, subject_id, placement_ref_id, (coalesce(utm_json->>'source', '')), (coalesce(utm_json->>'medium', '')), arrived_at, carried_by) NULLS NOT DISTINCT WHERE click_id IS NULL` *(PG 16 requires an index — not a table `UNIQUE` constraint — with parenthesized expressions)* |
| `conversion` | `(org_id, id) PK`, `program_id`, `subject_id`, `stage_id`, `occurrence_seq int DEFAULT 1`, `instance_key text DEFAULT 'default'`, `entered_at timestamptz` (anchored permanently on first entry), `current_state` (`active\|withdrawn\|declined\|deferred\|reversed`), `completed_section_keys text[] DEFAULT '{}'`, `current_section_key text NULL`, `furthest_section_position int NULL`, `last_active_at timestamptz NULL`, `self_reported_source text NULL`, `is_returning bool NULL`, `delete_by timestamptz NULL`. `UNIQUE (org_id, program_id, subject_id, stage_id, instance_key)` |
| `attribution_run` | `(org_id, id) PK`, `program_id`, `model_version text`, `code_sha text`, `window_days int` (`7\|30\|60`), `ingestion_watermark timestamptz`, `status` (`running\|committed\|failed\|superseded`), `started_at`, `committed_at NULL`. `UNIQUE (org_id, program_id, id)` |
| `attribution_credit` | `(org_id, run_id, id) PK`, `program_id`, `conversion_id`, `view` (`first_touch\|last_touch\|linear\|position_40_20_40\|time_decay_7d`), `credit_kind` (`attributed\|unattributed\|unregistered_utm\|relay_origin_unknown`), `touch_id uuid NULL` (button `touch.id` on `relay_origin_unknown`), `source_bucket_id uuid NULL`, `placement_ref_id uuid NULL`, `campaign_id uuid NULL`, `ref_integrity NULL`, `mixed_integrity bool DEFAULT false`, `credit_micros integer NOT NULL CHECK (credit_micros >= 0 AND credit_micros <= 1000000)`. When `credit_kind IN ('unattributed','unregistered_utm','relay_origin_unknown')`, `source_bucket_id`, `placement_ref_id`, and `campaign_id` are all `NULL`. Composite FKs → `attribution_run` and `conversion` (`ON DELETE CASCADE`) |
| `rollup_daily` | `id uuid PK`, `org_id`, `program_id`, `day date` (program TZ), `source_bucket_id uuid NULL`, `placement_ref_id uuid NULL`, `campaign_id uuid NULL`, `click_origin`, `provenance`, `edge_clicks bigint`, `origin_arrivals bigint`, `carry_hits bigint` *(case a: `click_origin = 'origin_arrival'`, `provenance = event.provenance`; case b: `click_origin = 'none'`, `provenance = 'first_party'`; excluded from `edge_clicks`/`origin_arrivals`/`click_origin_mode`)*, `shared_touches bigint`, `unknown_ref_hits bigint`, `conversions_by_stage jsonb`, `cost_status` (`actual\|preset\|uncosted`), `cash_cents bigint NULL`, `loaded_cents bigint NULL`, `partial_cost bool` (some child/sibling buckets uncosted), `actual_partial bool` (active child `carve_out` sum `<` parent bucket preset), `delete_by timestamptz NULL`. `UNIQUE NULLS NOT DISTINCT (org_id, program_id, day, source_bucket_id, placement_ref_id, campaign_id, click_origin, provenance)` |
| `rollup_sealed` | `(org_id, id) PK`, `program_id`, `sealed_at timestamptz`, `checksum_sha256 text`, `payload_json jsonb`, `provenance text NOT NULL CHECK (provenance IN ('first_party','edge_measured','origin_measured','client_supplied'))` |
| `connection` | `(org_id, id) PK`, `program_id uuid NULL`, `connector_type text`, `display_name text`, `capability_manifest_json jsonb`, `config_json jsonb` (SendGrid: `sendgrid_public_key_pem`, `allowed_categories[]`), `status` (`pending\|active\|error\|disabled`), `last_sync_at timestamptz NULL`, `last_test_status` (`pending\|ok\|failed\|null`), `last_test_at timestamptz NULL`, `last_error_class text NULL`, `created_at` |
| `connection_secret` | `(org_id, connection_id, secret_name) PK`, `provider text`, `key_version int`, `wrap_key_version int`, `ephemeral_pub_key bytea` (32B raw X25519), `wrap_nonce bytea` (12B), `wrapped_dek bytea` (48B), `ciphertext_nonce bytea` (12B), `ciphertext bytea`, `aad_canonical text` (`org_id\|connection_id\|secret_name\|provider\|key_version\|wrap_key_version`), `last_four text`, `updated_at` |
| `sync_stream` | `(org_id, id) PK`, `connection_id`, `stream_key text`, `cursor_json jsonb`, `status` (`idle\|running\|error`), `last_success_at timestamptz NULL`, `last_error_class text NULL`, `updated_at`. `UNIQUE (org_id, connection_id, stream_key)` |
| `external_object` | `(org_id, id) PK`, `connection_id`, `object_type text`, `external_id text`, `parent_external_id text NULL`, `published_at timestamptz NULL`, `metadata_json jsonb`, `provenance`, `delete_by timestamptz NULL`. `UNIQUE (org_id, connection_id, object_type, external_id)` |
| `metric_snapshot` | `(org_id, id) PK`, `connection_id`, `external_object_id uuid NULL`, `metric_key text`, `metric_value numeric`, `window_start timestamptz`, `window_end timestamptz`, `observed_at timestamptz`, `provisional bool`, `provenance`, `delete_by timestamptz NULL` |
| `r2_replay_object` | **Non-tenant infra table (`app_worker` only, replaces `r2_replay_watermark`).** `(bucket_prefix text, object_key text, etag text) PK`, `status text CHECK (status IN ('processing','completed','failed'))`, `attempts int DEFAULT 1`, `processed_count int DEFAULT 0`, `quarantined_count int DEFAULT 0`, `last_error_class text NULL`, `first_seen_at timestamptz DEFAULT now()`, `processed_at timestamptz NULL`, `updated_at timestamptz DEFAULT now()`. Atomic claim: `INSERT INTO r2_replay_object (bucket_prefix, object_key, etag, status, attempts) VALUES ($1,$2,$3,'processing',1) ON CONFLICT (bucket_prefix, object_key, etag) DO UPDATE SET status='processing', attempts=r2_replay_object.attempts+1, updated_at=now() WHERE r2_replay_object.status='failed' OR (r2_replay_object.status='processing' AND r2_replay_object.updated_at < now() - interval '900 seconds') RETURNING status` |
| `edge_unknown_ref_daily` | **Non-tenant infra table (no fake `org_id`).** `(host_id uuid, day date) PK`, `hit_count bigint NOT NULL DEFAULT 0`, `updated_at timestamptz DEFAULT now()` |
| `contact_lead`, `partner`, `segment`, `experiment`, `assignment`, `insight`, `learning` | Standard `(org_id, id)` tenant tables. `contact_lead`: `email_enc`, `name_enc`, `consent_at`, `consent_channel`, `opted_out_at`, `unsubscribed_at`, `last_click_at`, `warmth_tier`, `delete_by` (zero FK to `subject`) |
| **External `erasure_ledger`** | **Outside Postgres backup domain** (prod default: Azure Blob immutable versioned objects; alt `r2_s3` uses Bucket Lock / write-once no-delete IAM token — never assume S3 Object Lock parity on R2). Key: **`erasure/<org_id>/<YYYY>/<MM>/<DD>/<iso_utc_compact>_<entry_id>.json`** (`entry_id` = UUIDv7, `iso_utc_compact` = `YYYYMMDDTHHMMSSmmmZ`). Body: `{ entry_id, erased_at, org_id, identity_namespace, ledger_kid, subject_keyed_hash, reason }` (zero integer `ledger_seq`!) |

- **B0 hardening invariants:** `organization.default_host_id` must reference a shared host or same-org dedicated host (deferred constraint trigger, `23514`); deactivating/deleting/moving a program-bound conversion connection or flipping `supports_arrival_logging` false must violate active `direct`/`both` `placement_ref` rows (`23514`); alias `short_binding.code` values whose `I/L/O` human normalization folds to a valid canonical `ref7` are rejected; `rollup_daily.carry_hits` must be zero when `click_origin = 'edge_redirect'`.

### 5.4 Conversion State Machine, Cost Math, Erasure & Partition Maintenance

- **Conversion transitions (`state_action`):** `entered` (new → `active`; **duplicate on existing `active` = idempotent `duplicate_event`; on `withdrawn|declined|deferred|reversed` = `invalid_state_action`!**) · `withdrawn` (`active` → `withdrawn`, needs `is_reversible`) · `resubmitted` (`withdrawn|deferred|declined` → `active`, preserves original `entered_at`) · `declined` (`active` → `declined`, needs `is_reversible`) · `deferred` (`active` → `deferred`) · `reversed` (`active` → `reversed`, needs `is_reversible`). `is_repeatable = true` requires explicit non-empty `instance_key` (else `missing_instance_key`).
- **Section-progress merge rules:** `stage.progress` and progress fields on `stage.entered` are accepted only when `program_stage.supports_section_progress = true` (otherwise `capability_disabled`). Every `completed_section_keys[]` entry and non-null `current_section_key` must reference an existing `program_stage_section` for that stage (`invalid_schema` otherwise). Completed sections are monotonic: merge as a union, never remove a previously completed key, and store deterministically ordered by section `position` then `section_key`. `furthest_section_position` is the maximum position among completed keys (`NULL` when none). Omitted `current_section_key` preserves the existing value; explicit `null` clears it. `last_active_at` never regresses (`GREATEST(existing, incoming)`). New conversions default to empty completed keys.
- **Cost supersession:** Single transaction runs `UPDATE cost_entry SET status = 'superseded', superseded_by_id = $new WHERE ...` **before** inserting replacement `actual`. Subset-period `actual` rows emit a UI warning and do not silently split presets. Child `placement_ref` `actual` inside parent bucket's active `drop_key` preset: `carve_out` residual = `max(0, bucket_preset - SUM(child_carve_out))` (`actual_partial = true` if sum `<` preset); `additive` adds on top; `replaces_preset = true` supersedes the matching parent preset. Zero active rows → `uncosted` (`—`); explicit `$0.00` `actual` renders `$0.00`.
- **Erasure HMAC, `erasure.process` & `opt_out` separation:** `subject_keyed_hash = "el_v" || ledger_kid || "_" || lower_hex(HMAC-SHA256(ledger_key[ledger_kid], "waggle.erasure.v1\0" || lowercase_uuid(org_id) || "\0" || identity_namespace || "\0" || external_subject_id))`. Retain every `ledger_kid` `>= max(pg_backup_retention_days + 30d, 65d)` (`LEDGER_KEY_RETENTION_MIN_DAYS = 65`). For **`reason = 'erased'`**, `app_worker`'s `erasure.process` deletes `subject`, `touch`, `conversion` (cascades `attribution_credit`), `series_cohort_membership`; **nulls `event.subject_id` and sets matched `event.payload_json` to exactly `{"erased":true}`**, `event_dedupe.subject_id_hash`, and R2 `quarantine/`; appends external `erasure_ledger` object; enqueues unsealed `attribution.rerun` / rollup rebuild. For **`reason = 'opt_out'`**, `app_web` executes §4.1 #7 synchronously in `withTenantTx` (sets `opted_out_at`, unlinks/deletes `touch` rows, nulls `event.subject_id`/`event_dedupe.subject_id_hash` for that subject, keeps `conversion` rows intact for `Unattributed` aggregate honesty, writes zero `erasure_tombstone` and zero `erasure_ledger` entry) and enqueues `attribution.rerun`.
- **Partition pre-creation (orphan resolved!):** `0001_b0_core.sql` pre-creates **24 UTC months** of `event` and `event_dedupe` partitions + `*_default` (all with explicit `FORCE RLS`). Monthly GH Actions workflow **`db-maintain-partitions.yml`** (`0 3 1 * *`, `MIGRATOR_DATABASE_URL` secret) guarantees `>= 12` future months exist. It may auto-drop only `event_YYYY_MM` partitions strictly older than `EVENT_RETENTION_MONTHS = 13`; it must not auto-drop `event_dedupe_YYYY_MM` using cross-tenant SQL under `NOBYPASSRLS` `migrator` because `program` and monthly partitions read as zero rows, so dedupe expiry is report/manual-confirmation only until a migrator-owned readiness resolver is added. `app_worker` (`retention.purge`, zero DDL) calls **`waggle_resolver`-owned `count_default_partition_rows()`** (catches suspended AND bogus `org_id` rows!) and raises a critical alert if either count `> 0` (recovery: `migrator` reads/deletes `*_default` via `default_drain_migrator_select`/`default_drain_migrator_delete` policy and inserts each row into the newly created month partition with `set_config('app.org_id', row.org_id::text, true)` in a single transaction).
- **`event_dedupe` retention:** Retain `>= 13 months` (`EVENT_RETENTION_MONTHS = 13`) while `program_end_at IS NULL`; after close, retain `max(13m from occurred_at, 60d post-program_end_at)`.
- **Retention matrix:** Raw IP: never stored · Cookie / login state: 60d or bind/logout/opt-out · Failed webhook body: `0s` · Redacted raw payloads / `sg_message_id_hash`: `30d` (`MESSAGE_HASH_TTL_D = 30`) · Edge clicks & origin arrivals: `13m` · Subject linkage: `program_end_at + 24m` (or ≤30d erasure SLA) · Contact leads: withdrawal or 24m post-activity · `linkedin_api` (incl. every derived copy): org profile `56d`, posts/metadata `180d`, page admin `365d`, member data never imported · `client_supplied` CSV & non-LinkedIn aggregates: indefinite.

---

## 6. Metrics, Attribution, Suppression & Reconciliation

- **Cost formulas:** `Cash` and `Loaded = cash + ((labor_minutes * rate_cents + 30) / 60) + in_kind` (integer half-up cents). Shared overhead excluded from channel rows (shown separately in program total). **`Total` row coverage rule:** `SUM(costed bucket loaded_cents) ÷ SUM(costed bucket goals)` labeled **`(X of Y buckets costed)`**.
- **Cohort rates & DST rule:** Group by entry day in program IANA timezone. `D+7` = 7 calendar days in program IANA TZ. Immature cohorts excluded from rankings and marked `Immature`.
- **Single-writer pure attribution (`packages/attribution`, zero I/O, exact formulas):**
  - Default window **`ATTRIBUTION_WINDOW_DAYS_DEFAULT = 30`** (`7 | 30 | 60`). For each active funnel-eligible conversion `C` entered at `C.entered_at`:
    - Eligible tracked touches `E` (`touch_type ∈ {'click','relay','referral'}`, `registry_status ∈ {'verified','unverified'}`, `C.entered_at - W <= arrived_at <= C.entered_at`), sorted by `(arrived_at ASC, touch.id ASC)`.
    - Subset `N = E.filter(!is_nurture)` (`non_nurture` touches).
    - **Fallback-only `utm_only`:** if `E` is empty and >=1 `utm_only` touch exists in window, credit the latest `utm_only` touch (`credit_kind = 'unregistered_utm'`, `credit_micros = 1_000_000`). If neither exists, emit `credit_kind = 'unattributed'`, `touch_id = NULL`, `credit_micros = 1_000_000`.
    - **`first_touch`:** earliest touch in `E` (`w = [1]`).
    - **`last_touch`:** latest touch in `N` (`w = [1]`). If `N` is empty (nurture-only path), emit `credit_kind = 'unattributed'` (nurture touch still visible in Inspector!).
    - **`linear`:** over `N` (empty → `unattributed`): `w[i] = 1 / n`.
    - **`position_40_20_40`:** over `N` (empty → `unattributed`): `n = 1` → `[1.0]`; `n = 2` → `[0.5, 0.5]`; `n = 3` → `[0.4, 0.2, 0.4]`; `n >= 4` → `w[0] = 0.4`, `w[n-1] = 0.4`, `w[1..n-2] = 0.2 / (n - 2)`.
    - **`time_decay_7d`:** over `N` (empty → `unattributed`): `raw[i] = 2^(-((C.entered_at_ms - N[i].arrived_at_ms) / 604_800_000))`; `w[i] = raw[i] / SUM(raw)`.
    - **Deterministic largest-remainder rounding:** `floor_i = Math.floor(w[i] * 1_000_000)`; distribute `1_000_000 - SUM(floor_i)` `+1` micros sorted by `(frac_i DESC, arrived_at ASC, touch.id ASC)`. Assert **`SUM(credit_micros) === 1_000_000`** per `(run_id, conversion_id, view)`.
  - Atomic swap acquires `pg_advisory_xact_lock(hashtextextended(org_id || ':' || program_id, 0))`, commits `attribution_run`, and updates `program.active_attribution_run_id`.
- **Side-by-side primary views & `Model-sensitive`:** `first_touch` and `last_touch` always side by side. `Model-sensitive` triggers on rank flip OR `(|first - last| / max(first, last) >= 0.20 AND max(first, last) >= 15)`. ML attribution locked until `ML_ATTRIBUTION_MIN_OUTCOMES = 300` and `ML_ATTRIBUTION_MIN_MULTI_TOUCH_PCT = 0.20`.
- **Suppression & uncertainty:** `SMALL_SAMPLE_SUPPRESS_N = 10` on aggregate views (`Overview`, `Learnings`, public/sponsor recaps); deterministic complementary secondary suppression runs **iteratively to fixed point** (suppressing one cell can create a new singleton in the orthogonal axis; single-non-zero row suppresses row total / marks `n/a`). Internal operational views (`Links`, `Incomplete`) are exempt. `SMALL_SAMPLE_CI_MIN_N = 30` shows CIs and suppresses rankings.
- **Reconciliation unit & gap:** Per `(program_id, stage_key)` across every `is_funnel_eligible = true` stage (worst-case `max(gap_pct)` surfaces as program badge). `origin_daily_active = origin_daily_total.stage_counts_json[stage_key].active` vs `core_ingested_active = COUNT(conversion WHERE stage_id = s AND current_state = 'active' AND entered_at <= day_end_in_program_tz)`. `gap_pct = (origin === 0 && core === 0) ? 0 : Math.abs(origin - core) / Math.max(origin, core, 1) * 100`. `> 1.0%` (`RECON_WARN_PCT`) warns; `> 5.0%` (`RECON_HIDE_PCT`) hides affected rankings. **On `Overview` (`OverviewReconciliationSchema`):** when the worst stage has `< SMALL_SAMPLE_SUPPRESS_N` distinct subjects in that same window, or `origin_active < SMALL_SAMPLE_SUPPRESS_N`, `origin_active`, `core_active` and `delta_pct` are withheld together (`null` with `suppressed = true`, `reason = 'small_sample'`; never a fake zero), while the coarse `status` (`unavailable | ok | warn | hide`) stays visible so that lost data still shows. `computeReconciliation` itself never suppresses.
- **Glossary & Phase 4 Experiments:** `CPM`, `CPC` (names origin; `—` if `none`/`mixed`), `CPL`, `CPA`, `CPV`/`CPE`, `Reach` (never summed), `CTR`, `CVR`, `Bounce rate`, `CAC`, `LTV`, `ROI`, `ROAS`/`AOV`, `North star`. Selection/accept rate is audience fit only. Experiments (Phase 4) use declared unit, design effect `1 + (m - 1)ρ`, randomization inference, A/A + SRM, **`jstat`** (`ibeta`/`binomial`/`normal`/`studentt`) CI cross-check, identical `click_origin`, holdout `<= 20%`.

---

## 7. UI, Navigation, Dark Hairline Tokens, QR & Honesty Contract

### 7.1 Locked Visual Grammar (WCAG 2.2 AA Verified)

- **Surfaces:** `#0e0e0e` canvas, `#141414` rail/surface/drawer, `#1c1c1c` hover/active, `#171717` sticky header/reconciliation strip, `#e8e8e8` primary CTA (`#0e0e0e` ink, `15.76:1`), `#241414` danger subtle, `#2a1e13` steepest-drop tint, **`#ffffff` QR island** (`forced-color-adjust: none`). Zero drop shadows, zero rounded cards wrapping tables, zero filled pill farms, zero decorative animations (`prefers-reduced-motion` → `0ms`).
- **Borders (SC 1.4.11 fixed & verified):** Decorative dividers `1px solid rgba(255,255,255,0.08)` (exempt; banned from interactive boundaries); chart gridlines `rgba(255,255,255,0.06)`; **interactive control borders `#6e6e6e` (`3.18:1` on `#2a1e13`, `3.34:1` on `#1c1c1c`, `3.79:1` on `#0e0e0e`)**; **steepest-drop border `#966734` (`3.31:1` on `#2a1e13`, `3.48:1` on `#1c1c1c`, `3.94:1` on `#0e0e0e`)**; **keyboard `:focus-visible` `#8ab4f8` (`2px solid`, `outline-offset: 2px`, `>= 7.70:1` on all dark grounds)**, with **dark `#0e0e0e` focus ring override** over light surfaces (`#ffffff` QR island `19.3:1`, `#e8e8e8` CTA `15.76:1`).
- **Text & semantic dots (`6×6px` dot + muted text):** `#f0f0f0` primary, `#a8a8a8` secondary, `#949494` mono, `#8a8a8a` muted + placeholder text (`>= 4.70:1` on all dark grounds), `#6b6b6b` disabled-only; semantic `#6ec89b` (`Measured`), `#7ab3e8` (`Estimated`), `#e5ad5b` (`Stale`/`Immature`/`Bare`), `#e8aa63` (`Steepest drop`), `#9e9ea6` (`Small sample`/`Unavailable`), `#b59be8` (`Model-sensitive`), `#eb7c7c` (`Error`/`Retired`).
- **WCAG 2.2 AA interaction invariants:** Desktop `pointer: fine` targets `>= 24×24px` (SC 2.5.8); `scroll-margin-top/bottom` matching sticky headers/strips (SC 2.4.11); clean reflow at `320px` (SC 1.4.10); tooltips keyboard-focusable and `Esc`-dismissible (SC 1.4.13).
- **Typography & density:** `Inter` UI, `JetBrains Mono` refs/URLs/timestamps, right-aligned `tabular-nums`. **`Comfortable`** (42px row, default) and **`Compact`** (34px row); `L5` builds both autonomously.

### 7.2 Exact 5-Item Navigation, Mixed-Origin Cells & Reconciliation Strip

1. **`Links`** (`/programs/:id/links`, default):
   - Program tabs + Goal `▾` selector (defaults to `program_stage.is_primary_goal = true`) + dynamic `bucket_group` tabs. Top Bar click metric adapts to program origin mode: `edge` → `N edge clicks`; `origin` → `N origin arrivals`; `none` → `No click tracking`; `mixed` → `N edge · M origin`.
   - 7 columns max (`SOURCE BUCKET`, `LINK / ORIGIN`, `CLICKS / SCANS`, `STARTED`, goal column, `CONV. %`, `LOADED|CASH COST / GOAL`).
   - **Mixed-origin rules:** Collapsed `click_origin = 'mixed'` parent renders **`100 edge · 40 origin`** (never summed!), `CPC`/`CTR`/`Click-to-Start` = **`—`**, `Start-to-Submit` and `Cost / Goal` labeled `All measured goals`. Expanded `mixed` parent shows origin-segmented subtotal rows (`Edge redirect`, `Origin arrival`, `No click tracking`) above child rows. `Total` row renders **`X edge · Y origin`** (never summed).
   - `Unattributed` pinned bottom residual (no link/QR); `Unregistered link` (`utm_only`) separate w/ **"Promote to placement"**. Flat right-hand inspector drawer (QR island, funnel, First vs. Last Touch, cost formula, `Manual note (unverified)`, split `Last click` vs. `Last conversion sync`, `link_version` history).
2. **`Incomplete`** (`/programs/:id/incomplete`, Cal Hacks preset label `Stalled Apps`):
   - **4-state capability gating:** (1) `!supports_stage_progress` → hidden (redirect to `/links`); (2) `supports_stage_progress` only OR lacks `outreach` OR `review_window_active = true` → Aggregate-only (exact reason banner); (3) `+ supports_incomplete_pii_lookup + outreach` + `review_window_active = false` → Operational PII read (`POST /incomplete`, transient RAM join, `Source ▾` filter + `"Filtered across N loaded records (scan cap: 1,000)"`, `Unattributed` included, CSV export iff `outreach.can_export_contacts`); (4) `+ supports_origin_reminders` → Reminders (`POST /incomplete/reminders`, step-up ≤300s).
   - **Deterministic mutually exclusive Reconciliation Strip precedence** (evaluated once per account; sums to `100%` of `Total Accounts`): `1. Terminal / Completed` → `2. Withdrawn / Declined / Reversed` → `3. Opted-out` → `4. Holdout` → `5. Cooldown / Excluded` → `6. Stalled` (`idle_hours > STALL_THRESHOLD_DEFAULT_H = 48`) → `7. Active` (`<= 48h`) → `8. Account Only`.
3. **`Overview`** (`/programs/:id/overview`): `Now`, `Pace & Funnel`, `Attribution`, `Data Health` (reconciliation invariant, `unknown_new` SLA, `DEFAULT` partition alert, `linkedin_api` expiry), conditional `Contacts` (aggregate only) & `Partners`. Deterministic templated headline.
4. **`Learnings`** (`/programs/:id/learnings`): `Retention & Referrals`, `Creative Tags`, `Cycle Seal` (`rollup_sealed`, CSV export uses §4.3 headers/CWE-1236/watermark).
5. **`Settings`** (`/settings`): `Organization & Programs`, `Stages`, `Tags`, `Cost Presets`, `Connectors & Capabilities` (async `testConnection` job polling), `Roles & Access` (§5.2 truth table), `Privacy, Retention & Audit`, `Display & Presets`.

### 7.3 Section-Progress Bitmask, Split Warmth Ladders & QR Integer Scaling

- **Section-progress bitmask:** `completed_section_keys[]` (excluding account creation). Square blocks (solid = done, dashed+dot = skipped, hollow = incomplete) + text `2/4 done · 1 skipped`.
- **Two separate deterministic warmth ladders (exact contract slugs):**
  - `subject`: `terminal` · `stalled_deep` (`>=2` sections, idle `> 48h`) · `stalled_early` (`0–1` sections, idle `> 48h`) · `active_deep` · `active_early` · `account_only`. Precedence: terminal, then no `last_active_at` → `account_only`, then strict idle `>48h` and deep `>=2` sections. Within-tier holdout-only lift!
  - `contact_lead`: `unsubscribed_suppressed` · `warm` (`<=14d`) · `cool_dormant` (`>14d` and `<=60d`) · `cold` (`>60d` or 0 clicks) · `unobservable` (`cookie_tracking_enabled = false`). Precedence: opted/unsubscribed → suppressed, then tracking off → unobservable, then click age. `WarmthInput.cookie_tracking_enabled` is required.
- **QR integer scaling & capacity budget (pure-JS `qrcode` + `pngjs` + `jsqr`, zero native `canvas`/`sharp`):**
  - Encode **uppercase bare canonical wrapped URL only** (ISO/IEC 18004 **Alphanumeric mode**; e.g., `HTTPS://GO.EXAMPLE-ORG.INVALID/7K3QXMT`, 38 chars → **V3 ECC Q**, `29×29` + 8 quiet-zone = `37×37`). Host budget: **`QR_MAX_HOST_LEN = 51`**, **`QR_MAX_URL_LEN = 67`** (`HTTPS://` + host + `/` + `ref7` → fits **V4 Alphanumeric ECC Q**, `33×33` + 8 = `41×41`).
  - PNG (`targetPx ∈ {1024, 2048}`): `modulePx = Math.floor(targetPx / (dataMods + 8))`, `gridPx = modulePx * (dataMods + 8)`, `padLeft = Math.floor((targetPx - gridPx) / 2)`, `padTop = Math.floor((targetPx - gridPx) / 2)` (remaining 0–1 px absorbed right/bottom). Pure `#000000` modules on pure `#ffffff` canvas — **zero anti-aliasing, zero gray pixels, `>= 4`-module quiet zone**.
  - Inspector download controls: **`Download PNG — Digital (1024px)`**, **`Download PNG — Print (2048px, ECC Q)`**, and **`Download SVG (Vector, ECC Q)`**.
- **Suspended-org compliance:** `list_active_org_ids()` may exclude suspended organizations for ordinary workload iteration, but statutory erasure replay and retention purges must still cover suspended organizations; `linkedin_api` TTL sweeps include `insight` alongside other derived copies.


---

## 8. Security, Privacy, Vault & Compliance Rules

1. **Vault asymmetric wrapping (`packages/vault`, exact frozen scheme):**
   - Keys: **raw 32-byte X25519** (`VAULT_WRAP_PUBLIC_KEY_B64` + its key id `VAULT_WRAP_PUBLIC_KID` in `web`+`worker`; `VAULT_WRAP_PRIVATE_KEYS_JSON` in **`worker` only**). `encryptSecret` accepts only `wrapKeyVersion = VAULT_WRAP_PUBLIC_KID`; opening an envelope with a key other than the labelled one logs a warning that names key ids only.
   - `aad_canonical = lowercase_uuid(orgId) || "|" || lowercase_uuid(connectionId) || "|" || secretName || "|" || provider || "|" || keyVersion || "|" || wrapKeyVersion` (UTF-8; `|` forbidden in `secretName`/`provider`).
   - `shared = x25519(ephemeral_priv32, recipient_pub32)`; `salt = ephemeral_pub32 || recipient_pub32` (64B); `info = UTF8("waggle.vault.wrap.v1|" || aad_canonical)`; `kek = HKDF-SHA256(shared, salt, info, 32)`.
   - `wrapped_dek = AES-256-GCM(kek, wrap_nonce12, UTF8(aad_canonical), dek32)` (**48B**); `ciphertext = AES-256-GCM(dek32, ct_nonce12, UTF8(aad_canonical), plaintext)`.
   - **Honest scope of `app_web` secrets:** `app_web` never decrypts `connection_secret`, but holds: `INGEST_HMAC_KEYS_JSON` (inbound `/v1/ingest/events`), `INCOMPLETE_SERVICE_TOKEN` + `INCOMPLETE_ASSERTION_PRIVATE_KEY_B64` (transient `/incomplete` proxy), `REGISTRY_SIGNING_PRIVATE_KEY_B64` (Ed25519 snapshot signer), `ERASURE_LEDGER_KEYS_JSON` (HMAC hashing & tombstone check only — zero Blob/R2 write creds), and `MESSAGE_HASH_KEY_B64`. Managed KMS deferred to Phase 5.
2. **Server-side step-up auth:** Sensitive mutations (secret rotation, role/privacy-mode/review-window changes, `POST /incomplete/reminders`) require **`now - session.auth_time <= 300s`**; CSV exports require **`<= 900s`**. Never trust client flags.
3. **RBAC & review-window mutex:** §5.2 truth table enforced verbatim in DB trigger + BFF + origin. Non-claim: does not stop dual personal accounts or pre-review laptop CSVs.
4. **`linkedin_api` runtime taint firewall (`ProvenanceFirewallPort`):** SQL `CHECK` on `rollup_sealed` + runtime lineage check across every query/seal/AI/MCP path (`CANARY_LI_9F3A2B`).
5. **Redirect / SSRF / AI / CSV hygiene:** `go.` parses URL, enforces `https`, punycode exact-host, `allowed_path_prefixes`, rejects userinfo/non-default port/nested `next`, admin-approved. Outbound URLs block private/link-local IPs w/ DNS re-check. AI/MCP zero tools, citation check.
6. **Public-repo scanning (`B0`):** `check-secrets.sh` and `check-no-pii.sh` scan the **entire repo** (block Azure/tenant UUIDs, storage names, DNS zone IDs, real hostnames — except that `docs/**` and `.claude/**` are path-exempt solely for historical real-hostname/core-purity text, never for secrets/emails/UUIDs, emails outside RFC 2606 **`@example.invalid` only**; dynamic runtime secret canaries only). `check-core-purity.sh` scans core packages + `apps/web` + `packages/ui` (excluding `presets/calhacks/` and `connectors/hive/`) and blocks: `go.hackberkeley.org`, `calhacks.io`, `Cal Hacks`, `Only Hive can`, `Stalled Apps`, `admissions`, `essays`, `resume`, `hacker`, `hive_arrivals`, `packages/hive-sdk`, `via=<atk>`, `M1 switch`, plus word-boundary regexes **`\batk\b`** and **`\bm1_switch\b`** (avoids false positives like `catwalk`).
7. **M2 production compliance gate:** (1) Policy amended, (2) notice email/window completed if required, (3) non-US/GPC `cookie_mode` set, (4) origin opt-out live, (5) marketing-site cookie notice live, (6) canary + erasure drills passed, (7) `privacy_policy_approved_at` + version recorded.
8. **Explicit non-claims:** `ver = 0x1` HMAC does not defeat a malicious tenant operator holding their own origin verifier key; review-window mutex does not block second accounts/laptop CSVs; static import lints do not substitute for runtime canaries; per-isolate IP hashing is best-effort.

---

## 9. Repo Layout, Ports, Route Ownership, Env Vars & Orchestration

### 9.1 Canonical Monorepo Tree & Pre-Installed Frozen `pnpm-lock.yaml` (`B0`)

- **Web API:** Next.js `15.x` App Router Route Handlers (`apps/web`, Hono retired). `next.config.ts` (`B0`) pre-adds rewrites `/v1/ingest/events → /api/v1/ingest/events` and `/v1/registry/:programKey → /api/v1/registry/:programKey`.
- **DB:** Raw numbered `.sql` migrations + Kysely typed wrapper over `pg.Pool`.
- **`pnpm-workspace.yaml` must include `apps/*`, `packages/*`, and `packages/connectors/*` so nested connector packages resolve. **Exact workspace package names (cross-lane contract):** `@waggle/web`, `@waggle/edge`, `@waggle/worker`, `@waggle/contracts`, `@waggle/db`, `@waggle/auth`, `@waggle/vault`, `@waggle/edge-client`, `@waggle/traffic`, `@waggle/qr`, `@waggle/connector-sdk`, `@waggle/connectors-hive`, `@waggle/connectors-sendgrid`, `@waggle/conversion-sdk`, `@waggle/attribution`, `@waggle/metrics`, `@waggle/ingest`, `@waggle/governance`, `@waggle/simulator`, `@waggle/ui`.
- **Exact `B0` lockfile dependencies (zero nonexistent packages; keep Node 22 >=22.12 and the verified graphile/wrangler/miniflare/tailwind pins through Wave 3):** `next@15.x`, `react`, `react-dom`, `tailwindcss@4`, `@fontsource/inter` (OFL-1.1), `@fontsource/jetbrains-mono` (OFL-1.1), `typescript@5.9.x` (TS 5 line for `typescript-eslint` compatibility), `vitest`, `fast-check`, `zod`, `kysely`, `pg`, `graphile-worker`, `better-auth`, `qrcode`, `pngjs`, `jsqr`, `jstat`, `canonicalize`, `uuid@11.x`, `@noble/hashes`, `@noble/curves`, `@aws-sdk/client-s3`, `@azure/storage-blob`, `wrangler`, `miniflare`, plus devDeps `@playwright/test`, `@axe-core/playwright` (dev-only MPL-2.0 accessibility scanner), `tsx`, `@types/pg`, `@types/pngjs`, `@types/qrcode`, `@types/node`, `@types/react`, `@types/react-dom`, `@tailwindcss/postcss`, `@cloudflare/workers-types`, `eslint@9.x`, `@eslint/js@9.x`, `typescript-eslint@8.x`, `eslint-config-next@15.x` (plus local `packages/metrics/src/types/jstat.d.ts` — zero `@types/jstat`).

```text
apps/
  web/         # Next.js 15 UI + Route Handlers + Edge middleware.ts + src/lib/{container,env,db,errors}.ts
  edge/        # CF Worker redirect + DLQ Consumer Worker + wrangler.toml.example (L2, Workers runtime only)
  worker/      # ACA Job Graphile Worker runOnce + governance jobs (L6, app_worker pool)
packages/
  contracts/   # Zod schemas, wire codecs, ref vectors, DTOs, constants.ts, env.ts, ports.ts
  db/          # Numbered SQL migrations, out-of-order runner, Kysely types, withTenantTx
  auth/        # Better Auth, RBAC, mutex helpers, DB rate limiter, audit reader
  vault/       # X25519+HKDF+AES-256-GCM encrypt (web pubkey) / decrypt+rewrap (worker privkey)
  edge-client/ # Node-side CF KV REST publisher (L2 — separates Node REST from Workers runtime!)
  traffic/     # Web Crypto-safe UA/bot/prefetch classifier + daily-salted in-memory IP hash (L4)
  qr/          # Pure-JS SVG/integer-PNG QR renderer + pngjs/jsqr verifier (L2)
  connector-sdk/
  connectors/{hive, sendgrid}/
  conversion-sdk/ # Generic origin middleware, /r/, cookie, login-state, outbox, registry pull, /incomplete client
  attribution/ # Pure zero-I/O attribution engine (credit_micros)
  metrics/     # Cost math, cohorts, warmth, suppression, reconciliation, jstat experiment helpers + src/types/jstat.d.ts
  ingest/      # Batch/edge ingest, dedupe, tombstone check, RegistrySnapshotPort (L4)
  governance/  # External erasure_ledger (Blob/R2 S3), retention purge, cycle seal, provenance firewall (L6)
  simulator/   # Hive-like & non-Hive origin simulators, fake /incomplete, fake SendGrid
  ui/          # Locked dark-hairline CSS tokens & accessible primitives
infra/{docker/pg-init/00-roles.sh, bicep, fixtures/golden}
scripts/verify/{check-secrets.sh, check-no-pii.sh, check-core-purity.sh}
.claude/{agents, skills}
```

### 9.2 Out-of-Order-Safe SQL Migration Ordering

`public.schema_migrations(filename text PK, sha256 text NOT NULL, applied_at timestamptz NOT NULL)`. Sorts `*.sql` numerically, verifies checksums, applies missing files ascending. Slots: `0001–0009` (`B0`), `0010–0019` (`L1`), `0020–0029` (`L2`), `0030–0039` (`L3`), `0040–0049` (`L4`), `0050–0059` (reserved/BFF), `0060–0069` (`L6`).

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
export interface EdgePublisherPort { // Node CF KV REST adapter in packages/edge-client (L2)
  publishHostMapping(hostname: string, h: EdgeHostKvValue): Promise<{ written: boolean }>;
  publishBinding(b: EdgeBindingKvValue, hostId: string, codeNorm: string): Promise<{ written: boolean }>;
  publishProgramState(programId: string, s: ProgramStateKvValue): Promise<{ written: boolean }>;
}
export interface RegistrySnapshotPort { // Node + PG + Ed25519 in packages/ingest (L4)
  buildRegistrySnapshot(orgId: string, programKey: string): Promise<SignedRegistrySnapshot>;
}
export interface TrafficClassifierPort { // Web Crypto safe in packages/traffic (L4, used by L2 edge)
  classify(input: { method: string; userAgent: string | null; headers: Record<string, string | undefined> }): {
    isPrefetch: boolean;
    trafficClass: 'human' | 'bot' | 'preview' | 'prefetch' | 'unknown';
    deviceClass: 'mobile' | 'tablet' | 'desktop' | 'webview' | 'unknown';
  };
  hashDailyIp(rawIp: string | null, dayUtc: string, saltBytes: Uint8Array): Promise<string | null>;
}
export interface R2ReplayNodePort { // Pure Node S3 HTTP + r2_replay_object status table (L6)
  listShards(prefix: string, continuationToken: string | null, limit: number): Promise<{ shards: R2ShardRef[]; nextToken: string | null }>;
  claimObject(bucketPrefix: string, objectKey: string, etag: string): Promise<'claimed' | 'already_completed' | 'busy'>;
  markObjectCompleted(bucketPrefix: string, objectKey: string, etag: string, stats: { processed: number; quarantined: number }): Promise<void>;
  markObjectFailed(bucketPrefix: string, objectKey: string, etag: string, errorClass: string): Promise<void>;
  replayShard(shard: R2ShardRef, onRecord: (r: unknown, line: number) => Promise<'ok'|'dup'|'quarantine'>): Promise<ShardResult>;
  writeQuarantine(key: string, payload: ScrubbedQuarantineRecord): Promise<void>;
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
export interface ErasureLedgerPort { // Restore-safe UUIDv7 keys, zero ledger_seq
  hashSubjectId(orgId: string, namespace: string, externalSubjectId: string, kid?: number): string;
  appendEntry(entry: Omit<ErasureLedgerEntry, 'entry_id'> & { entry_id?: string }): Promise<ErasureLedgerEntry>;
  listEntries(params: { orgId?: string; sinceIso: string; cursor?: string | null; limit?: number }): Promise<{ entries: ErasureLedgerEntry[]; nextCursor: string | null }>;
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

### 9.4 Complete HTTP Route & File Ownership Map

| Lane (Branch) | Owned Routes / Files |
|---|---|
| **`B0`** (base `devin/core-bootstrap` synced HEAD recorded by launcher as `<recorded_base_sha>`) | `apps/web/src/{middleware.ts, app/layout.tsx, app/api/health/route.ts}`, `apps/web/src/lib/{container.ts, env.ts, db.ts, errors.ts}`, `apps/web/src/app/(app)/programs/[programId]/links/page.tsx` (1-row `WS-1` stub, replaced by `L5`), `apps/web/{next.config.ts, package.json, postcss.config.*}`, `packages/contracts/**`, `packages/db/{migrations/0001_*, src/**}`, `packages/metrics/src/types/jstat.d.ts` (initial stub; maintained by `L3`), `infra/docker/pg-init/00-roles.sh`, `infra/fixtures/golden/**`, `scripts/verify/**`, root `package.json`, `vitest.config.ts`, `pnpm-lock.yaml` |
| **`L1`** (`lane/L1-auth-connectors`) | `/api/auth/[...all]`, `/api/audit`, `/api/settings/{roles, connections, api-keys}/**`, `packages/{auth, vault, connector-sdk}/**`, migrations `0010–0019` |
| **`L2`** (`lane/L2-edge-qr`) | `/api/qr/[placementRefId]`, `/api/links/[id]/publish`, `apps/edge/**` (incl. `wrangler.toml.example` & DLQ Consumer Worker), `packages/{qr, edge-client}/**`, migrations `0020–0029` |
| **`L3`** (`lane/L3-engines`) | `/api/{programs, campaigns, source-buckets, links, costs, tags, stages, views}/**` (incl. **`POST /api/links/promote-utm`**, but excluding `/api/links/[id]/publish`, which is `L2`), `packages/{attribution, metrics}/**`, migrations `0030–0039` |
| **`L4`** (`lane/L4-sdk-ingest`) | `/api/v1/ingest/events` (via rewrite `/v1/ingest/events`), `/api/v1/registry/[programKey]` (via rewrite `/v1/registry/[programKey]`), `/api/ingest/edge`, `/api/webhooks/sendgrid/[connectionId]`, `packages/{conversion-sdk, ingest, connectors/hive, connectors/sendgrid, simulator, traffic}/**` (incl. `RegistrySnapshotPort`; reads `utm_match_rule`), migrations `0040–0049` |
| **`L5`** (`lane/L5-ui`) | Pages `/programs/[programId]/{links, incomplete, overview, learnings}`, `/settings`, `apps/web/playwright.config.ts`, `apps/web/e2e/**`, `POST /api/incomplete`, `POST /api/incomplete/export`, `POST /api/incomplete/reminders`, `packages/ui/**`, `apps/web/src/{components,styles}/**`, `apps/web/src/lib/api-client/**`, plus narrowly `scripts/verify/skeleton/ws-{1,3}.test.ts` only as needed to replace the B0 env/org stub with authenticated test sessions (no other `scripts/verify/**` edits) |
| **`L6`** (`lane/L6-worker-retention`) | `apps/worker/**` (`runOnce`, **`erasure.process`**, `erasure.replay`, `edge.r2_replay`, `attribution.rerun`, `retention.purge`, `connector.test_connection`, `connector.sync`, `vault.rewrap`, `cycle.seal` — `app_web` may enqueue only the 5 §5.1 allowlisted tasks through `@waggle/db` `enqueueWorkerJob`), `packages/governance/**`, migrations `0060–0069` |
| **`L7`** (`lane/L7-infra-ci`) | `Dockerfile`, `.dockerignore`, `infra/{docker, bicep}/**` (excl. `pg-init/00-roles.sh` owned by `B0`), `.github/workflows/**` (incl. `db-maintain-partitions.yml`), `docs/deploy/**` |

### 9.5 Canonical Environment Variable & Keyring Metadata Table

*(Standard keyring entry metadata: `{ key_b64, valid_from: ISO8601_UTC, verify_until: ISO8601_UTC | null }`, with `active_kid` at ring top.)*

| Variable | Runtime Scope | Format / Purpose |
|---|---|---|
| `NODE_ENV` | all | `development \| test \| production` (gates localhost cookie fallback) |
| `GIT_SHA` | `web`, `worker` | Optional, not a secret: lowercase hex commit id (`7..40` chars; empty = unset), baked into release images at build time. Stored as `attribution_run.code_sha`, which is `'unknown'` only outside release builds |
| `DATABASE_URL` / `DB_POOL_MAX` | `web` (`6`) | `app_web` pool (shared w/ Better Auth) |
| `WORKER_DATABASE_URL` / `WORKER_POOL_MAX` | `worker` (`4`) | `app_worker` pool |
| `MIGRATOR_DATABASE_URL` | deploy/maint | DDL + monthly `db-maintain-partitions.yml` |
| `MIGRATOR_DB_PASSWORD`, `APP_WEB_DB_PASSWORD`, `APP_WORKER_DB_PASSWORD` | bootstrap script | Env-driven login role creation for `migrator`/`app_web`/`app_worker` (`waggle_resolver` is `NOLOGIN`, zero password; never in SQL files) |
| `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | `web` | Better Auth sessions + callback origin |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `web` | Better Auth Google OAuth |
| `VAULT_WRAP_PUBLIC_KEY_B64` | `web`, `worker` | Raw 32B X25519 public key (encrypt-only in `web`) |
| `VAULT_WRAP_PUBLIC_KID` | `web`, `worker` | Decimal integer `0..255`, not a secret: the id of `VAULT_WRAP_PUBLIC_KEY_B64`, stored as `connection_secret.wrap_key_version`. `worker` refuses to start unless that entry exists in `VAULT_WRAP_PRIVATE_KEYS_JSON` with the same public key bytes; it may differ from `active_kid` during a staged rotation |
| `VAULT_WRAP_PRIVATE_KEYS_JSON` | **`worker` only** | `{ active_kid, keys: { kid: { priv_b64, pub_b64, valid_from, decrypt_until } } }` |
| `INGEST_HMAC_KEYS_JSON` | `web` | `{ active_kid, keys: { kid: { key_b64, valid_from, verify_until } } }` (decrypts `api_key.signing_secret_enc`) |
| `REGISTRY_SIGNING_KID`, `REGISTRY_SIGNING_PRIVATE_KEY_B64` | `web` | Raw 32B Ed25519 signer seed for `/v1/registry/[programKey]` |
| `REGISTRY_SIGNING_PUBLIC_KEYS_JSON` | origin SDK | `{ active_kid, keys: { kid: { pub_b64, valid_from, verify_until } } }` |
| `CLICK_REF_EDGE_KEYS_JSON` | `edge`, `web` | `{ org_id: { active_kid, keys: { kid: { key_b64, valid_from, verify_until } } } }` |
| `CLICK_REF_ORIGIN_KEYS_JSON` | origin SDK, `web` | Same keyring shape, separate `mint_source = origin` |
| `SUBJECT_HMAC_KEYS_JSON` | origin SDK | `{ active_version, keys: { v: { key_b64, valid_from, verify_until } } }` |
| `COOKIE_HMAC_KEYS_JSON` | origin SDK | `{ org_id: { program_id: { active_kid, keys: { kid: { key_b64, valid_from, verify_until } } } } }` |
| `MESSAGE_HASH_KEY_B64` | `web`, `worker` | Keyed HMAC for 30d `message_hash_log.sg_message_id_hash` *(pilot pins `hmac_key_version = 1`; keyring migration when rotation starts)* |
| `ERASURE_LEDGER_KEYS_JSON` | `web` (hash/check), `worker` | `{ active_kid, keys: { kid: { key_b64, valid_from, verify_until } } }` |
| `ERASURE_LEDGER_BACKEND`, `_BUCKET`, `_ENDPOINT`, `_CONTAINER`, `_ACCOUNT_URL`, `_AUTH_MODE` | `worker` (`web` health) | `azure_blob \| r2_s3`, `managed_identity \| s3_keys` (zero write creds in `web`!) |
| `ERASURE_LEDGER_ACCESS_KEY_ID`, `ERASURE_LEDGER_SECRET_ACCESS_KEY` | `worker` only | Required only when `_AUTH_MODE = s3_keys` |
| `EDGE_INGEST_BEARER_TOKEN`, `EDGE_INGEST_HMAC_SECRET` | `edge` push, `web` | Global env auth + push-time HMAC for `POST /api/ingest/edge` |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_KV_NAMESPACE_ID` | `web` (`L2` REST) | `EdgePublisherPort` KV writes |
| `R2_DLQ_BUCKET`, `R2_DLQ_ENDPOINT`, `R2_DLQ_PREFIX` | `edge` DLQ worker, `worker` | Node/S3-compatible DLQ shard replay |
| `R2_DLQ_ACCESS_KEY_ID`, `R2_DLQ_SECRET_ACCESS_KEY` | `worker` only | S3 credentials for `R2ReplayNodePort` (`edge` uses R2 binding) |
| `INCOMPLETE_ORIGIN_URL`, `INCOMPLETE_SERVICE_TOKEN` *(pilot single-origin)* | `web` | Pilot global shortcut (per-connection creds deferred to Phase 5) |
| `INCOMPLETE_ASSERTION_KID`, `INCOMPLETE_ASSERTION_PRIVATE_KEY_B64` | `web` | Raw 32B Ed25519 seed for 60s assertion JWT |
| `INCOMPLETE_ASSERTION_PUBLIC_KEY_B64` | origin SDK | Verifies operator assertion JWT *(pilot single active `INCOMPLETE_ASSERTION_KID`; keyring migration when rotation starts)* |

### 9.6 Hardware-Safe Orchestration & Lane Rules

- **Models:** Opus 5.6 + `ultracode` (non-fast) for `B0`, `L1`, `L3`, `L4`, `L6`; Fable 5.2 + `ultracode` (non-fast) for synthesis/review; lighter/fast model OK for `L7`; blind red team: **Antigravity Helium XHigh**.
- **Concurrency cap:** Max **2 concurrent heavy-build lanes** on 2-vCPU / 7.7 GiB / 0-swap hosts.
- **Isolation:** Per-lane `TEST_DATABASE_URL` (`waggle_L1..L7`), `WEB_PORT` (`3001..3007`), `EDGE_PORT` (`8781..8787`), shared `PNPM_STORE_DIR`, no `git branch -D`, `flock` on `lanes.json`, prompt via stdin for Claude (or a short attached file-reference prompt for CLIs such as Antigravity that lack stdin-prompt support), `pnpm --filter <owned-pkgs...>`, ≤80-line `<LANE>_REPORT.md` (`BOOTSTRAP_REPORT.md` for `B0`). Verify `git diff --name-only <recorded_base_sha>` strictly inside owned paths before merging (`b0-green` for Wave 1, `integration` for later waves).

---

## 10. Deployment & Operational Envelope

- **Local Dev & CI (`$0`):** Docker Compose — PostgreSQL 16 (env-driven role bootstrap via `00-roles.sh`), `web`, `worker`, Miniflare/Wrangler (`KV`, `Queues`, `R2`), Hive-like & non-Hive simulators, fake `/incomplete`, fake SendGrid.
- **Minimal Production Pilot (`$5/mo` cash + `~$16–34/mo` gross Azure credits):**
  - **CF Workers Paid (`$5/mo`):** KV, Queues, R2 free tier, CF for SaaS (100 free hostnames + auto-reap stale `pending`), free WAF rate limits. No Workers Free, no D1.
  - **CF Queue → DLQ → R2 topology:** Push consumer (`waggle-clicks`): `max_batch_size: 100`, `max_batch_timeout: 30s`, `max_concurrency: 2`, HTTP timeout **`30s`**, `max_retries: 5`, dynamic `msg.retry({ delaySeconds })` schedule `[30, 60, 180, 420, 900]` (**`1,590s = 26.5 min` push retries**) before moving to `waggle-clicks-dlq` (4–14d retention). Explicit **DLQ Consumer Worker** drains to immutable **`dlq/YYYY/MM/DD/HH/MM/<batch_uuid>.ndjson`**; `edge.r2_replay` tracks `(bucket_prefix, object_key, etag)` in `r2_replay_object` (atomic claim SQL in §5.3) over a **`48h` lookback** (zero dropped concurrent/out-of-order shards! If an outage exceeds `R2_REPLAY_LOOKBACK_HOURS = 48`, raise a critical alert and trigger manual-prefix backfill override). Corrupt lines route to `quarantine/YYYY/MM/DD/<batch_uuid>_<line>.json` (scrubbed of raw `external_subject_id`).
  - **ACA `web`:** `0.5 vCPU / 1 GiB`, `minReplicas: 0` off-season / `1` peak, **`maxReplicas: 2`**. `Cache-Control: no-store` (+ CF Bypass Cache rule) on `/r/`, landing middleware, `/incomplete`.
  - **ACA Job `worker`:** 5-min cron (`*/5 * * * *`), `runOnce`, **`parallelism: 1`, `replicaCompletionCount: 1`, `replicaTimeout: 240s`, `replicaRetryLimit: 0`**, DB advisory lock, `graphile-worker` pool `max: 4`.
  - **Azure PG Flexible Server `B1ms`:** PG 16, 32 GB SSD, HA off, no PgBouncer; production database is created/owned by `migrator` (or otherwise grants `CREATE` on the database to `migrator`) so non-superuser schema migrations and graphile-worker migrations can run (**35 user conn cap**). Exact peak: `app_web` (`6 × 2 = 12`) + `app_worker` (`(4+1) × 2 = 10`) + `migrator` (`1`) + admin reserve (`2`) = **`25 < 35`** (`waggle_resolver` is `NOLOGIN`, adds `0` connections).
  - **External `erasure_ledger`:** Dedicated Azure Blob immutable versioned container (default) or separate R2 bucket w/ Bucket Lock / write-once IAM token.
  - **Registry & logs:** `ghcr.io` private packages (annual PAT rotation) + Log Analytics capped `100 MB/day`.
  - **Staging (`$0`):** Local CI PG or Neon Free (synthetic only; no polling worker).
- **SLAs:** Edge `302` 99.95% / p95 ≤100 ms; `/r/` ≤50 ms added; edge click ≤2 min; origin event ≤5 min; dashboard ≤1 s; kill switch ≤60 s.
- **Deferred scale-ups:** PgBouncer / `D2s_v3`, HA, always-on worker, ACR, Service Bus, NAT GW, VNet/Private Endpoints, AKS, Front Door, Redis, paid APM, HSM KMS, multi-region DB, CF Pro/Business, dedicated cloud staging, paid X/LinkedIn/AI APIs.

---

## 11. Testing Strategy, Golden Fixtures & Gates

All `GF-01..22` live in `infra/fixtures/golden/` (synthetic `@example.invalid` **only**!). V3 supersedes stale `TEST_MATRIX.md` `GF-04..06, 11, 16..21` names/rules and `Lane A–E` labels (`L1–L7` canonical):
- **Baseline tenants:** `org_hive_demo` (all 16 manifest fields, Cal Hacks preset), `org_non_hive` (`is_repeatable = true`, no `/r/`, no progress, no firewall, inline webhook/CSV), `org_collision_b` (shared-host collision check).
- **Canonical `GF` highlights:** `GF-01..02` exact 44-char vectors (§3.1) · `GF-04` `Unregistered link` (`utm_only`) + prospective `utm_match_rule` · `GF-05` `via` relay + `parent_link_version_id` + `parent.is_nurture` precedence + `relay_origin_unknown` · `GF-06` `is_nurture` bit 47 (`V2_NURTURE`) · `GF-10` `non_zero_pad_bits`, `future_timestamp`, `ver = 0x2` → `unsupported_ref_version` · `GF-11` mixed-origin parent/Total/Top Bar cells · `GF-13` `carve_out`/`additive`/`replaces_preset`/`shared_overhead` `drop_key` · `GF-15` `instance_key` required for `is_repeatable = true` (`stage.progress` rejected on repeatable stages) · `GF-16` `carry_hits` unified `core:carry` cross-namespace dedupe (case a + case b `<= 1` total/UTC hr, `rollup_daily` keying `origin_arrival` vs `none`/`first_party`, `click_origin_mode` unaffected) · `GF-17` `subject.deleted` split (`reason = 'erased'`: `erasure_tombstone` + `erasure.process` + post-PG-restore UUIDv7 `erasure_ledger` replay + `referrer_subject_id ON DELETE SET NULL`; `reason = 'opt_out'`: `opted_out_at`, touches deleted, active conversion kept as `Unattributed`, zero tombstone/ledger entry, `inline_ref` dropped, subsequent `erased` supersedes) · `GF-19` `ProvenanceFirewallPort` dynamic canary `CANARY_LI_9F3A2B` · `GF-20` SendGrid `24h` replay + `1 MiB` cap + `.filter*` normalized `sg_message_id_hash` · `GF-21` `POST /incomplete` pseudonymous RAM join, `INCOMPLETE_SCAN_MAX`, `review_window_active`, whitespace/`\n` CWE-1236, assertion JWT claims, step-up `300s`/`900s` · `GF-22` `org_non_hive` `is_primary_goal` + `utm_only` + `Unattributed` + `mixed`.
- **CI Promotion DAG:** `G0` Hygiene (`check-secrets.sh`, `check-no-pii.sh` [`@example.invalid` only], `check-core-purity.sh` [full banned list w/ `\batk\b`, `\bm1_switch\b`], zero `gbstats`/`@types/jstat`/`ledger_seq`/`r2_replay_watermark`) → `G1` Unit + `fast-check` (200 PR / 2,000 nightly) + golden vector check → `G2` PG 16 integration (passwordless `00-roles.sh` w/ 4 roles, `waggle_resolver` `NOLOGIN BYPASSRLS` owning all 8 resolvers while `migrator`/`app_web`/`app_worker` remain `NOBYPASSRLS`, `host_shared_migrator`, `default_drain_migrator_select`/`default_drain_migrator_delete`, `public.enqueue_worker_job` allowlist & cross-tenant rejection, `auth` schema DDL + `database.schemaName: "auth"` and `advanced.database.generateId: "uuid"` and top-level `telemetry: { enabled: false }`; physical table/column names MUST be derived from the installed `better-auth@1.7.32` schema/adapter (never assumed snake_case), `organization`/`host`/partition/`DEFAULT` RLS, pool, mutex §5.2 truth table + advisory-lock race, `uq_touch_single_click` `SAVEPOINT` retry + same-subject case b, `utm_match_rule` constraints, `origin_daily_total`, attribution math, cost, `r2_replay_object` atomic claim & out-of-order shards) → `G3` Edge Miniflare (no double-hop, Queue→DLQ→R2 immutable shards, poison-pill replay, KV flip, WAF) → `G4` Pure-JS integer-scaled QR decode (incl. `forced-colors: active`, `#ffffff` zero gray pixels) + WCAG 2.2 AA (`#6e6e6e`, **`#966734` on `#2a1e13`**, dark focus override, `320px`, `24×24px`, `scroll-margin`, keyboard tooltips) → `G5` Walking skeleton (`org_hive_demo` + `org_non_hive`) → **`B0` Gate** → Wave 1–3 lanes → Nightly drills (`TM-D-01` restore+UUIDv7 ledger replay, `TM-D-02` outage replay, `TM-SEC-16` canary) → Phase 0 external gates → M2 Canary.

---

## 12. Bounded `B0` Definition (2.5–3.0 Hours) & Deferred Scope

### 12.1 `B0` Scope (Single Owner, Hard Gate Before Any Parallel Lane)

1. **Scaffold, runtime split & hygiene:** Monorepo (§9.1) + frozen `pnpm-lock.yaml` (**zero `gbstats`, zero `@types/jstat`**, includes `jstat`, `canonicalize`, `uuid@11.x`, `@playwright/test`, `@axe-core/playwright`, `tsx`, `@types/{pg,pngjs,qrcode,node,react,react-dom}`, `@tailwindcss/postcss`, `@cloudflare/workers-types`, `eslint@9.x`, `@eslint/js@9.x`, `typescript-eslint@8.x`, `eslint-config-next@15.x` plus local `packages/metrics/src/types/jstat.d.ts`) + `scripts/verify/{check-secrets.sh, check-no-pii.sh, check-core-purity.sh}` + `apps/web/next.config.ts` (pre-added `/v1/ingest/events` and `/v1/registry/:programKey` rewrites) + `apps/web/src/middleware.ts` (Edge Runtime, Web Crypto only, `matcher` excluding `/v1`, `/api`, `/_next`, headers/prefetch/`next=` only; origin ref/cookie middleware lives in `@waggle/conversion-sdk`) + `apps/web/src/lib/{container.ts, env.ts, db.ts, errors.ts}` + `apps/web/src/app/(app)/programs/[programId]/links/page.tsx` (1-row `WS-1` stub) + `infra/docker/pg-init/00-roles.sh` (all 4 roles incl. `waggle_resolver` + `GRANT waggle_resolver TO migrator WITH INHERIT FALSE, SET TRUE`) + Docker Compose PG 16.
2. **Frozen `packages/contracts`:** `constants.ts` (Appendix B complete), `env.ts` (all §9.5 keyrings), `ports.ts` (§9.3 incl. `EdgePublisherPort`, `RegistrySnapshotPort`, `TrafficClassifierPort`, updated `R2ReplayNodePort` & `ErasureLedgerPort`), HTTP DTOs (`LinksTableDto`, `LinkInspectorDto`, `OverviewDto`, **`IncompleteResponseDto` incl. `identity_namespace` + `external_subject_id` + scan metadata**, `ReminderResponseDto`, `AuditListDto`, `SettingsDto`, `ApiErrorDto` frozen as `{ error: { code, message, request_id } }` with static non-identifier-safe `message` only), `AuthGuardError` (`constructor(code, message)`, `status` derived as 401 only for `unauthorized` else 403, static safe message) plus its `apps/web/src/lib/errors.ts` mapping, exact 7 ingest schemas + `reason_code`, 16-field manifest, 44-char Crockford Base32 codec + golden vectors (§3.1).
3. **Core DB baseline (`packages/db`):** Out-of-order-safe `schema_migrations` (runs `graphile-worker` migrations under `MIGRATOR_DATABASE_URL` (e.g. `makeWorkerUtils({ connectionString, maxPoolSize: 1 }).migrate()` then `release()`) prior to SQL files) + Vitest db project coverage for both `packages/**` and `apps/**` `*.db.test.ts` files + passwordless `0001_b0_core.sql` (4-role existence & attribute assertions, `GRANT`/`REVOKE`, `auth.{user,session,account,verification}` DDL incl. `auth.user.deleted_at timestamptz NULL` + `app_web` DML grants, all 8 `waggle_resolver`-owned `SECURITY DEFINER` resolvers incl. `count_default_partition_rows()` and `list_compliance_org_ids()`, `migrator`-owned `public.enqueue_worker_job(...)` allowlist wrapper, ALL §5.3 tables, explicit `organization`/`host`/`event`/`event_dedupe`/`*_default` `FORCE RLS` policies + `host_shared_migrator` + `default_drain_migrator_select`/`default_drain_migrator_delete`, 24 pre-created UTC monthly partitions, `UNIQUE (host_id, code)`, `utm_match_rule` UNIQUE/CHECK/FKs, `uq_touch_single_click` + `uq_touch_subject_click` + `CREATE UNIQUE INDEX uq_touch_bare_or_utm ... NULLS NOT DISTINCT`, `touch.parent_link_version_id`, `origin_daily_total`, `r2_replay_object`, `edge_unknown_ref_daily`, `program` mode CHECK, `program_stage.is_primary_goal`, `subject` self-FK `ON DELETE SET NULL (referrer_subject_id)`, `rollup_sealed` allowlist, `audit_log` revokes, §5.2 `enforce_review_window_mutex` trigger (advisory lock per §5.2 / `0010`), `erasure_tombstone` (`reason = 'erased'`), `message_hash_log`, `rate_limit_bucket`) + `withTenantTx` + Kysely wrapper + shared `writeAttributionRun` helper in `packages/db/src/attribution-runs.ts` (single transaction: advisory lock, insert run/credits with application-generated UUIDv7 ids/zero DB id defaults, mark prior committed run superseded, activate pointer before commit) for reuse by `L3` routes and `L6` `attribution.rerun`.
4. **Stub barrel exports & minimal fixtures:** Workspace manifests predeclare the complete internal `workspace:*` dependency graph so post-B0 lanes never edit root dependency/lockfile metadata; typechecking barrels for `auth`, `vault`, `edge-client`, `qr`, `attribution`, `metrics`, `ingest`, `governance`, `traffic`, `connector-sdk`, `connectors/hive`, `connectors/sendgrid`, `conversion-sdk`, `simulator`, `ui`; fixtures (`org_hive_demo`, `org_non_hive`, `org_collision_b`, `ref-vectors.json`, core `GF-01..03, 07..10, 12..15, 22`).
5. **Minimal Walking Skeleton:** `WS-1` (wrapped signed click, no double-hop, `edge_clicks=1`, `origin_arrivals=0`, 1 minimal dark-hairline `Links` row at `links/page.tsx`) · `WS-3` (`org_non_hive` repeat conversion, `/incomplete` hidden, 0 Hive strings) · `WS-4` (shared-host `UNIQUE (host_id, code)` + `host` SELECT RLS + `waggle_resolver`-owned `resolve_short_binding`) · `WS-7` (`app_web`/`app_worker`/`migrator` remain `NOBYPASSRLS` with forced RLS on `max=1` pool; `organization`/`host`/`DEFAULT` partition RLS holds on direct reads; all 8 `waggle_resolver`-owned resolvers return expected rows without `app.org_id`; `waggle_resolver` cannot login and has zero DML; `public.enqueue_worker_job` permits only the 5 allowlisted tasks matching `app.org_id` and `app_web` has zero direct `graphile_worker` grants; `auth` schema tables created by `migrator` and usable via `database.schemaName: "auth"` and `advanced.database.generateId: "uuid"` and top-level `telemetry: { enabled: false }`; physical table/column names MUST be derived from the installed `better-auth@1.7.32` schema/adapter (never assumed snake_case); `app_web` lacks `VAULT_WRAP_PRIVATE_KEYS_JSON`) · `WS-8` (44-char Crockford + pad-bit + `ver=0x2` parity, `next=` round-trip, `Unattributed` link ban, `angle`/`format` default ban, `erasure_ledger` UUIDv7 post-restore replay unit contract). *(Full `WS-2`, `WS-5`, `WS-6` end-to-end finish in `L2` + `L4`.)*
6. **`B0` Hard Gate:** `G0–G5` green + `contract-guardian` + `security-privacy-auditor` + `verification-runner` + blind **Antigravity Helium XHigh** red-team P0/P1 clearance + `BOOTSTRAP_REPORT.md` (≤80 lines) + tag `b0-green`.

### 12.2 Wave Plan & Deferred Scope

- **Wave 1 (max 2 heavy lanes + `L7`):** `L1` + `L3` + `L7`.
- **Wave 2:** `L2` (`apps/edge` + `packages/edge-client` + `packages/qr`) + `L4` (`conversion-sdk` + `ingest` + `RegistrySnapshotPort` + `traffic` + `connectors/{hive,sendgrid}` + `simulator`).
- **Wave 3:** `L6` (`apps/worker` incl. `erasure.process`, `r2_replay_object`, retention, firewall, `cycle.seal`, `vault.rewrap`) + `L5` (5-tab UI replacing `links/page.tsx` stub, `Comfortable`+`Compact`, WCAG/Playwright sweep, `/incomplete` + reminders).
- **Phase 3–5 & deferred P2s:** 40-location bulk flyers/WASM PDF, volunteer mobile ops, IG/X/PostHog/GSC live connectors, LinkedIn API, sponsor proof/referrals, experiments (`jstat`)/forecasts/AI/MCP, open signup/billing/managed KMS, per-connection `/incomplete` creds (Phase 5), `ver = 0x2` Ed25519 click signing (Phase 5), optional `past_timestamp_too_old` cutoff, cloud scale-ups (§10).

---

## Appendix A: Tenant Preset Configuration Matrix (Not Core Assumptions)

| Config Slot | Cal Hacks Preset (`org_hive_demo` / `calhacks`) | Non-Hive Fixture (`org_non_hive` / `generic_event`) |
|---|---|---|
| Top `program` tabs | `Cal Hacks 14.0`, `AI Hackathon 2027` | `Summit 2027` |
| `/incomplete` nav label | `Stalled Apps` (enabled) | **Hidden** (`supports_stage_progress = false`) |
| `program_stage` keys | `account_created` (funnel=F, term=F, prog=F), `started` (prog=T, funnel=T), **`submitted`** (`subject_conversion`, `is_primary_goal=T`, term=F, rev=T, funnel=T; **withdrawal uses `state_action='withdrawn'` here — no separate `withdrawn` stage!**), `checked_in` (`attendance`, term=T, rev=F, funnel=T, repeat=F) | `rsvp_created` (term=T, rev=T, funnel=T, repeat=T), **`purchased`** (`is_primary_goal=T`, term=T, rev=T, funnel=T, repeat=T), `refunded` (term=T, rev=F, funnel=F, repeat=T) |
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
| `REF_CODE_MAX_RETRIES` / `REF_COLLISION_ALERT_PCT` | `8` / `0.01` |
| `SIGNED_CLICK_VER_HMAC` / `ED25519_RESERVED` | `0x1` / `0x2` (rejected: `unsupported_ref_version`) |
| `SIGNED_CLICK_TTL_S` / `COOKIE_TTL_S` | `5_184_000` (60d inclusive `<=`) |
| `CLOCK_SKEW_MAX_S` / `INGEST_TIMESTAMP_SKEW_S` | `300` / `300` (5 min) |
| `KEY_RETENTION_MIN_DAYS` / `LEDGER_KEY_RETENTION_MIN_DAYS` | `74` (default `90`) / `65` |
| `DUP_HOP_WINDOW_S` / `CARRY_DEDUPE_WINDOW_S` | `5` / `3600` (1 UTC hour; unified `core:carry` namespace across case a + b) |
| `NEXT_URL_MAX_LEN` / `COOKIE_MAX_BYTES` | `2048` / `1024` |
| `QR_MAX_HOST_LEN` / `QR_MAX_URL_LEN` | `51` / `67` (V4 Alphanumeric ECC Q; `<= 47` fits V3) |
| `KILL_SWITCH_SLA_S` | `60` |
| `SNAPSHOT_WARN_STALE_S` / `BARE_CUTOFF_S` / `SIGNED_CUTOFF_S` | `900` (15m) / `3600` (1h) / `86_400` (24h) |
| `UNKNOWN_NEW_RATE_HOST_MIN` / `UNKNOWN_NEW_RATE_IP_MIN` / `UNKNOWN_NEW_DAILY_CAP` | `60` / `10` / `1000` |
| `INGEST_MAX_BODY_BYTES` / `INGEST_MAX_EVENTS` | `2_097_152` (2 MiB) / `500` |
| `EDGE_INGEST_MAX_BODY_BYTES` / `QUEUE_BATCH_MAX` | `1_048_576` (1 MiB) / `100` |
| `QUEUE_BATCH_TIMEOUT_S` / `QUEUE_CONCURRENCY_MAX` | `30` / `2` |
| `QUEUE_MAX_RETRIES` / `QUEUE_FETCH_TIMEOUT_S` | `5` / `30` |
| `QUEUE_RETRY_DELAYS_S` | `[30, 60, 180, 420, 900]` (sum `1,590s = 26.5 min`) |
| `R2_REPLAY_LOOKBACK_HOURS` / `R2_REPLAY_MAX_SHARDS_PER_RUN` / `R2_REPLAY_LEASE_EXPIRE_S` | `48` / `200` / `900` |
| `SENDGRID_MAX_BODY_BYTES` / `SENDGRID_REPLAY_S` | `1_048_576` (1 MiB) / `86_400` (24h) |
| `MESSAGE_HASH_TTL_D` / `EVENT_RETENTION_MONTHS` | `30` / `13` |
| `CREDIT_TOTAL_MICROS` / `ATTRIBUTION_WINDOW_DAYS_DEFAULT` | `1_000_000` / `30` (`7 \| 30 \| 60`) |
| `SMALL_SAMPLE_SUPPRESS_N` / `SMALL_SAMPLE_CI_MIN_N` | `10` / `30` |
| `MODEL_SENSITIVE_REL_DELTA` / `MODEL_SENSITIVE_MIN_SUBJECTS` | `0.20` / `15` |
| `ML_ATTRIBUTION_MIN_OUTCOMES` / `ML_ATTRIBUTION_MIN_MULTI_TOUCH_PCT` | `300` / `0.20` |
| `RECON_WARN_PCT` / `RECON_HIDE_PCT` | `1.0` / `5.0` |
| `STALL_THRESHOLD_DEFAULT_H` | `48` |
| `INCOMPLETE_LIMIT_DEFAULT` / `INCOMPLETE_LIMIT_MAX` | `50` / `100` |
| `INCOMPLETE_SCAN_MAX` / `INCOMPLETE_PAGE_MAX` | `1000` / `50` |
| `INCOMPLETE_EXPORT_MAX_ROWS` / `INCOMPLETE_EXPORT_USER_DAILY_MAX` / `INCOMPLETE_EXPORT_ORG_DAILY_MAX` | `500` / `5` / `20` |
| `COOLDOWN_MIN_H` / `REMINDER_MAX_PER_PROGRAM` | `72` / `3` |
| `REMINDER_HOLDOUT_MAX_PCT` / `REMINDER_MAX_RECIPIENTS` / `REMINDER_IDEMPOTENCY_TTL_D` | `20` / `2000` / `30` |
| `STEP_UP_MUTATION_MAX_AGE_S` / `EXPORT_STEP_UP_MAX_AGE_S` | `300` (5m) / `900` (15m) |
| `LINKEDIN_ORG_TTL_D` / `LINKEDIN_POST_TTL_D` / `LINKEDIN_PAGE_TTL_D` | `56` / `180` / `365` |
| `APPLICANT_LINKAGE_TTL_MONTHS` | `24` (post `program_end_at`) |
| `API_KEY_RAND_LEN` / `SIGNING_SECRET_ENC_BYTES` | `32` (base62 `[0-9A-Za-z]`, ~190.5 bits; no hex) / `62` (`1+1+12+32+16`) |
| `POOL_WEB_MAX` / `POOL_WORKER_MAX` / `POOL_MIGRATOR_MAX` | `6` (×2=12) / `4` (×2=10 w/ reserve) / `1` (peak `25 < 35`; `waggle_resolver` `NOLOGIN` = `0`) |
| `ACA_JOB_TIMEOUT_S` / `ACA_JOB_PARALLELISM` / `ACA_JOB_RETRY_LIMIT` | `240` / `1` / `0` |
