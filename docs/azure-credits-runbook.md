# Azure Credits & Deployment Operations Runbook

**Audience:** Cal Hacks student engineering & ops team.
**Scope:** One default architecture, one owner checklist, exact accounts, guardrails, deploy order, exit plan, and data rules. Zero application code.
**Source of truth:** `DEPLOYMENT_MODEL.md` and `antigravity_infrastructure_audit.md` (December 2026 US list pricing).
**Core rule:** **Credit-funded, not credit-addicted.** Keep total raw Azure list cost under **$40/mo** so leaving credits takes hours, not a rewrite.

---

## 1. The One Default Architecture

Build and test locally first (**$0**: Docker Compose, local Postgres, Wrangler/Miniflare mocks, synthetic fixtures). Move to this exact stack for pilot/production:

| Layer | Exact Choice | Key Settings | Monthly Cost |
|---|---|---|---|
| **Edge & outage isolation** | **Cloudflare Workers Paid** | KV (`h:<hostname>` host mappings, `b:<host_id>:<code>` bindings + single `ps:<program_id>` program-state key), Queues (4–14d retention, push consumer: batch `100`, `30s` timeout, concurrency `1–2`, jittered retries), Cloudflare for SaaS (first 100 custom hostnames free), free WAF rate-limit rules. `go.` 302s straight to origin landing with signed click ref (**no `/r/` double-hop**). | **$5.00 cash** |
| **Edge DLQ / fallback / QR assets** | **Cloudflare R2** | Minute-sharded NDJSON micro-batches (never 1 object/click); `r2_replay_object` object/etag tracking + `quarantine/` prefix. *(Note: overage storage rises $0.015 → $0.0185/GB-mo Jan 1, 2027.)* | **$0.00** (10 GB free) |
| **Core web / API** | **Azure Container Apps (ACA) Consumption** | One portable Docker image (`0.5 vCPU / 1 GiB`). `minReplicas: 0` default (off-season/pilot); `minReplicas: 1` during launch/review weeks only. `maxReplicas: 2`, DB pool cap **6 conn/replica**. | **$0** off-season / **~$10.04–$11.83** warm (gross) |
| **Core background worker** | **ACA Job** (separate runtime identity) | `0.5 vCPU / 1 GiB`, **5-minute cron**, `runOnce` drain on `graphile_worker` schema (`NOBYPASSRLS`). `parallelism: 1`, `replicaTimeout: 240s`, `replicaRetryLimit: 0`, DB pool cap **4 conn**. | **$0** w/ free grant / **~$1.30–$2.59** raw |
| **Database** | **Azure PG Flexible Server `B1ms`** | 1 vCore, 2 GiB RAM, **32 GB SSD** (disk cannot shrink), 32 GB backup, **HA off**, **no built-in PgBouncer** (strict peak **25 < 35 user conn**: `web` 12 + `worker` 10 + migrator 1 + admin reserve 2). | **$0** (12-mo promo) or **~$16–$19** gross |
| **External `erasure_ledger`** | **Dedicated Azure Blob Storage** *(R2 swap on exit)* | Hot LRS, versioned, append-protected, **keyed hashes only** (no plaintext PII). Kept **outside** the Postgres backup domain so DB restores cannot resurrect deleted subjects. | **$0.00** (12-mo 5 GB free) or **~$0.05–$0.25** |
| **Container registry** | **GitHub Container Registry (`ghcr.io`)** | Private packages; pull via calendar-tracked PAT (max 1-year expiry). | **$0.00** |
| **Logs & monitoring** | **Azure Monitor Log Analytics** | **Hard cap: 100 MB/day** (31-day retention, inside 5 GB/mo free grant). Zero PII in logs. | **$0.00** |
| **Secrets** | **ACA env-scoped secrets** | Separate scopes for `web` vs. `worker` so compromised `web` cannot read worker-only decryption keys. *(Optional later: Standard Key Vault, $0 base, startup-cached, no HSM.)* | **$0.00** |
| **Staging / PR previews** | **Local CI Postgres** *(optional: Neon Free)* | Synthetic data only. If using Neon Free, **never attach a polling worker** (0.25 CU × 730h burns the 100 CU-hr/mo cap in ~16.7 days). | **$0.00** |

**Total expected spend:**
- **Pilot / off-season (`minReplicas: 0`):** **$5/mo cash** + **$16–$22/mo gross Azure credits** ($0 if 12-mo Free/Students promo covers `B1ms`) = **$21–$27/mo list value** (~$250–$325/yr).
- **Peak launch / review (`minReplicas: 1`):** **$5/mo cash** + **$27–$34/mo gross Azure credits** ($10–$15 if promo active) = **$32–$39/mo list value** (~$385–$470/yr if held warm all year).

---

## 2. Exact Accounts & Subscriptions Needed

Exactly **four** accounts — no other vendors in v1 (no Redis, Service Bus, ACR, Datadog, Sentry, Supabase, Render, or paid social/AI APIs):

| Account | Who Owns It | Exact Plan / Scope | Required Admins |
|---|---|---|---|
| **1. GitHub** | Cal Hacks org | Repository (public or private per owner choice) + `ghcr.io` private packages + **1 pull PAT** (max 1-year expiry). Public pushing is allowed, but CI secret/PII scans are mandatory and no sensitive credentials or real fixtures may be committed. | Primary + Backup Owner |
| **2. Cloudflare** | Cal Hacks org | **1 Workers Paid plan ($5/mo)** on org card. Hosts Workers, KV, Queues, R2, Cloudflare for SaaS, WAF rate limits, and `go.` zone/NS delegation. | Primary + Backup Owner |
| **3. Azure** | **Preferred:** Cal Hacks org subscription (Students / Free / org Sponsorship). **Fallback:** Friend's Founders Hub / Sponsorship sub (see Section 8). | **1 dedicated subscription**, **1 resource group**, **1 standard US region** (e.g., East US). | Primary + Backup Owner (+ Sponsor on friend sub) |
| **4. Domain Registrar** | Existing org holder of `hackberkeley.org` | One-time DNS record / NS delegation for `go.hackberkeley.org` to Cloudflare (no need to touch apex DNS). | Existing DNS admin |

**Why single-owner breaks student teams:** Never attach billing, 2FA, or Owner role solely to a graduating student's personal email. Every account above needs a **Backup Owner** with verified access.

**Critical Founders Hub / Sponsorship rule:** Credits are bound to a **new, dedicated subscription** (non-transferable), have a **hard expiration with no manual extension**, and **auto-convert to Pay-As-You-Go** when depleted or expired.

---

## 3. One Owner Checklist

The **Credits & Infra Owner** completes every box before live traffic:

- [ ] **Account custody:** Org-owned Azure subscription confirmed — *or* friend's Sponsorship sub documented with written data-handling/ToS clearance, credit sponsor contact, expiry date, and exit owner (otherwise synthetic data only).
- [ ] **Two-owner access:** Primary + Backup Owner confirmed on GitHub, Cloudflare, and Azure (org emails preferred, MFA enabled).
- [ ] **Repo hygiene:** `calhacksmarketing` may remain public per Edward, but CI secret/PII scans must pass and no credentials, sensitive tokens, or real personal data may be committed.
- [ ] **Spec gate:** `B0` spec contradictions reconciled (and Hive cookie/login matrix checked if enabling `connectors/hive`).
- [ ] **DNS checked:** Verified `hackberkeley.org` DNS owner; decided apex zone vs. `go.hackberkeley.org` NS delegation.
- [ ] **Budget & caps live:** Azure **$40/mo** budget alerts (50% / 80% / 100%), Log Analytics **100 MB/day** hard cap, Cloudflare billing alerts, and free WAF rate-limit rules enabled.
- [ ] **Expiration dates logged:** Every item in Section 5 entered on a **shared org calendar** (not personal) with both owners invited.
- [ ] **Connection & restore verified:** Peak `B1ms` connections measured **≤25 of 35**; one full DB backup restore + external `erasure_ledger` replay drill passed.
- [ ] **Monthly 10-minute check scheduled:** Review Azure meter burn, `B1ms` disk usage (cannot shrink!), Cloudflare usage, and stale `pending` custom hostnames.
- [ ] **Handover booked:** Next semester's owner added at least 30 days before current owner rolls off.

---

## 4. Budget Alerts & Cost Guardrails

> **Warning:** Azure budget alerts **only send email — they do not stop billing.** Check alerts promptly.

| Control | Exact Setting | Who Gets Notified / Action |
|---|---|---|
| **Azure Cost Management Budget** | **$40/mo** total subscription budget (covers ~$34/mo peak with small buffer; tracks **actual + forecasted**) | Primary Owner, Backup Owner (+ Sponsor if friend sub) |
| — **50% ($20/mo)** | Early check | Normal near peak; if off-season, check if `web` is stuck at `minReplicas: 1` or DB scaled up |
| — **80% ($32/mo)** | Action warning | Confirm peak window is intentional; verify no runaway storage/egress/add-on meter |
| — **100% ($40/mo)** | Hard escalation | Freeze non-essential deploys; inspect top meter; scale `web` to `0` or trigger exit plan (Section 7) |
| **Log Analytics Daily Cap** | **100 MB/day** hard stop (≤3.1 GB/mo, inside 5 GB free grant) | Prevents ~$2.30/GB ingestion surprises; verify zero noisy debug/PII logs |
| **Cloudflare Alerts & WAF** | Billing/usage notifications on Workers, KV writes, Queues, R2 + **free WAF rate-limit rules** on `go.` and ingest endpoint | Workers Paid meters overages instead of cutting off — WAF blocks bot/DDoS cost spikes |
| **Cloudflare for SaaS cleanup** | Auto-reap stale `pending` custom hostnames after a fixed TTL | Prevents abandoned hostnames from eating the 100-free cap ($0.10/mo each after) |
| **Peak-window discipline** | Toggle `web` `minReplicas: 1` **only** during launch/deadline/review weeks | Return to `0` right after the window to save ~$10–$12/mo |

---

## 5. Expiration Tracking

Fill this table on Day 1 and mirror every reminder onto a **shared org calendar**:

| Item | Owner | Subscription / Account | Start Date | Expiry / Cliff Date | Auto-Behavior at Expiry | Calendar Reminders |
|---|---|---|---|---|---|---|
| **Azure Sponsorship / Founders Hub credits** | | | `YYYY-MM-DD` | `YYYY-MM-DD` | **No extension; auto-converts to Pay-As-You-Go** | **T-60, T-30, T-14, T-7d** (start exit at T-30) |
| **Azure 12-mo Free / Students promo** | | | `YYYY-MM-DD` | `YYYY-MM-DD` | `B1ms` + 32 GB PG + 5 GB Blob quietly bill **~$16–$20/mo** at month 13 | **Month 11** budget check |
| **`ghcr.io` image-pull PAT** | | GitHub | `YYYY-MM-DD` | `YYYY-MM-DD` *(≤1 yr)* | Silent `ImagePullFailure` on deploys/restarts | **T-30, T-7d** (rotate & update ACA secret) |
| **Owner / Student handover** | | All 4 accounts | `YYYY-MM-DD` | `YYYY-MM-DD` | Lockout after graduation / lost MFA | **T-30d** before term end |
| **Edge/ingest signing keys & connector tokens** | | Cloudflare + ACA | `YYYY-MM-DD` | `YYYY-MM-DD` | Failed signature checks / connector auth | Per rotation schedule |
| **R2 overage rate change** | | Cloudflare | Dec 2026 | **2027-01-01** | Storage overage rises $0.015 → $0.0185/GB-mo (only >10 GB) | Check only if >8 GB used |
| **Data retention (`linkedin_api` if enabled)** | | Core DB + backups | N/A | Rolling | **8-week / 6-month** delete-by windows | Automated job + monthly audit |

---

## 6. Deployment Order (Do Not Skip Gates)

1. **Local validation ($0):** Complete `B0` spec reconciliation; confirm repo secret/PII hygiene gates; run Docker Compose + local Postgres + Wrangler/Miniflare with synthetic fixtures. Confirm no double-hop, `retired` vs. `unknown_new`, minute-sharded R2 fallback, `no-store` `/incomplete`, RLS + partitioning, `erasure_ledger` restore, and `linkedin_api` canary test.
2. **Custody & guardrails:** Settle Azure subscription ownership, add Backup Owner, enable the **$40/mo** Azure budget alerts (50%/80%/100%), Log Analytics cap plan, Cloudflare billing alerts, and free WAF rate-limit rules.
3. **External storage & registry:** Create private `ghcr.io` packages + tracked pull PAT. Create dedicated **Blob Storage** container for `erasure_ledger` (Hot LRS, versioned, append-protected, keyed hashes only). Create **Cloudflare R2** bucket (DLQ/fallback + QR assets).
4. **Database & schema:** Provision **PG Flexible Server `B1ms`** (32 GB SSD, **HA off**, firewall restricted, automated backups on). Create the application database owned by `migrator` (or grant database `CREATE` to `migrator`). Run migrations using 1 connection: tenant RLS, monthly `event` / `event_dedupe` partitions, and isolated `graphile_worker` schema (`NOBYPASSRLS`).
5. **Logs & secret scopes:** Create **Log Analytics** capped at **100 MB/day**. Configure **separate** ACA env-scoped secret sets for `web` and `worker`.
6. **Core compute:** Deploy `web` ACA App (`0.5 vCPU / 1 GiB`, `minReplicas: 0`, `maxReplicas: 2`, pool `6`/replica) and `worker` ACA Job (`0.5 vCPU / 1 GiB`, **5-min cron**, `runOnce`, `parallelism: 1`, pool `4`). Confirm `web` cannot read worker-only decryption keys.
7. **Edge layer:** Upgrade Cloudflare to **Workers Paid ($5/mo)**. Create KV (`h:<hostname>` + `b:<host_id>:<code>` + `ps:<program_id>`), Queue (4–14d retention, push consumer: batch `100`, `30s`, concurrency `1–2`, DLQ → minute-sharded R2 NDJSON). Delegate/point `go.hackberkeley.org`. Set `Cache-Control: no-store` and Cloudflare **Bypass Cache** rules on `/r/`, landing cookie middleware, and `/incomplete`. *(Verify empty-pull billing first if ever switching push → pull.)*
8. **Pre-traffic drills:**
   - Verify **60s kill switch** KV propagation and zero `/r/` hop on wrapped `go.` links.
   - Verify peak `B1ms` connections **≤25 of 35** while `worker` job runs.
   - Simulate Azure downtime: confirm `go.` stays up, clicks buffer in Queue/R2, and drain cleanly without thundering herds.
   - Run **one full `B1ms` backup restore + external `erasure_ledger` replay drill**; verify zero PII in Log Analytics.
9. **Go live:** Cut over QR, bio, and email links. Toggle `web` `minReplicas: 1` only for launch/deadline/review weeks, then return to `0`.

---

## 7. Rollback & Exit Plan

### Fast Rollback (Incidents & Bad Deploys)

- **Bad `web` or `worker` deploy:** Roll back the ACA revision to the prior `ghcr.io` image tag. `go.` links keep redirecting on Cloudflare uninterrupted.
- **Bad link / season transition:** Flip the single `ps:<program_id>` KV key (target ≤60s). Never bulk-rewrite individual link keys.
- **Azure outage or DB maintenance:** Leave `go.` running. Clicks buffer in Cloudflare Queues (4–14 days) and spill to minute-sharded R2 NDJSON; drain on recovery using `r2_replay_object` + `quarantine/` prefix.
- **Bad migration / DB corruption:** Restore `B1ms` backup to a **new** server, **replay the external `erasure_ledger` before reopening traffic**, re-check connection caps, then swap connection strings.
- **PII / `Stalled Apps` leak:** Disable `/incomplete` immediately, confirm `no-store` / Bypass Cache rules, scrub Log Analytics if affected, and run the erasure procedure.

### Planned Exit Off Azure (Before Credits Expire or Ownership Changes)

Target fallback: **keep Cloudflare Workers Paid ($5/mo) + R2 ($0) untouched**. Move the same Docker image (`web` + 5-min `worker` cron) + vanilla Postgres to **one small VPS (Docker Compose + Caddy)** or **Fly.io (≥1 GB RAM) + Neon** (~**$10–$15/mo total cash**).

1. **T-30 days:** Provision target VPS/Fly + Postgres. Test backup restore + move/verify `erasure_ledger` (in R2 or new separate bucket outside DB backups).
2. **T-14 days:** Deploy `web` + `worker` against target DB with synthetic smoke test. Keep Azure as primary.
3. **T-7 days (Cutover):** Freeze non-essential writes → dump Azure PG → restore to target → **replay external `erasure_ledger`** → verify row counts, RLS, partitions, and `worker` cron → switch Cloudflare Queue push target & origin ingest URLs to the new `web` endpoint → replay any buffered/R2 DLQ clicks.
4. **T-3 days (Cleanup & kill Pay-As-You-Go risk):** Once zero missed clicks are confirmed, export a final encrypted archive + ledger copy to org storage. **Delete all Azure resources** (PG server, Blob, ACA App/Job, Log Analytics — remember a *stopped* `B1ms` still bills disk + backup storage!). Confirm the subscription shows $0 ongoing usage and notify the sponsor / unlink card before expiry.

---

## 8. What NOT to Enable (and Data Rules)

### Do Not Enable in v1

| Service / Setting | Trap / Wasted Cost | Unlock Trigger |
|---|---|---|
| **PG General Purpose (`D2s_v3` / `D2ds_v4`) + PgBouncer** | ~$137–$152+/mo (8–18× `B1ms`) | Sustained >70% of 35 user connections (try a tiny sidecar PgBouncer first) |
| **Zone-Redundant Postgres HA** | ~2× DB cost (~$275–$300+/mo on GP) | Paid multi-tenant SLA / revenue customers |
| **NAT Gateway / Private Endpoints / VNet** | ~$32.85/mo NAT + $7.30/mo per PE + data fees | Regulated enterprise requirement or mandatory static egress IP |
| **Azure Service Bus / dedicated Redis** | Service Bus Std ~$10/mo, Prem ~$677/mo | Needs beyond CF Queues + Graphile Worker |
| **Azure Container Registry (ACR)** | Basic $5/mo (no free tier), Std $20, Prem $50 | Compliance ban on `ghcr.io` or unmanageable PAT rotation |
| **Always-on `worker` (`minReplicas: 1`) or 1-min cron** | Active vCPU is **8×** idle rate; 1-min cron costs ~$9.72/mo raw (~same as warm container ~$11.66/mo) | Proven <60s background latency or `LISTEN/NOTIFY` need |
| **Uncapped Log Analytics / Datadog / Sentry** | ~$2.30/GB past 5 GB free + SaaS fees | Measured need beyond capped 100 MB/day logs |
| **Key Vault Premium HSM / auto-cert / per-req reads** | $1/key/mo HSM, $3/cert renewal, latency + op fees | External compliance mandate only |
| **Oversized ACA, AKS, Front Door, App Service `B1`×2** | ~$26–$93+/mo wasted baseline | Documented traffic bottleneck |
| **Dedicated staging `B1ms` / DB-per-PR cloud envs** | ~$16+/mo per DB | Large team needing prod-scale cloud staging |
| **Disqualified free tiers for prod** | Render PG (**30-day delete**), Render Web (50–60s sleep), Supabase Free (**7-day pause**), Neon Free w/ polling (**16.7-day burn**), CF Workers Free (**daily shutoff**), Azure `F1` (60 min/day, no SSL), CF D1 (500 MB / scan traps) | **Never for prod** |
| **Paid APIs / CF Pro+ / Bot Mgmt / Argo** | Variable / $20–$200+/mo | Explicit owner approval & live need |

### When Azure Credits SHOULD vs. SHOULD NOT Hold Real / Sensitive Data

| Data Type | Org-Controlled Azure Sub | Friend's Startup Sponsorship Sub | Hard Rule |
|---|---|---|---|
| **Synthetic / dev / staging fixtures** | **Yes** | **Yes** | Default for all early build & testing |
| **Anonymous click / link / campaign analytics (no PII)** | **Yes** | **Only with sign-off** (written owner, ToS check, expiry, $40/mo alert, exit plan) | Must keep `go.` outage-isolated on Cloudflare |
| **Real production data & transient `Stalled Apps` flows** | **Yes** (once gates in Sections 3 & 6 pass) | **No by default** — blocked unless signed data-handling/sub-processor agreement, ToS clearance for unrelated workloads, expiry date, and exit owner are all in place | Do **not** risk applicant PII, student handover lockout, or ToS revocation |
| **Persistent applicant emails in Postgres** | **Never** | **Never** | `Stalled Apps` / `/incomplete` is transient, on-demand, `Cache-Control: no-store`, CDN-bypassed |
| **PII in Log Analytics, R2/DLQ, or `erasure_ledger`** | **Never** | **Never** | `erasure_ledger` stores **keyed hashes only** outside Postgres backup domain |
| **`linkedin_api` fields in sealed rollups / AI / long exports** | **Never** | **Never** | Enforce exclusion + **8-week / 6-month** delete-by windows |
| **Single-owner sub or <30 days left on credits** | **No** | **No** | Add Backup Owner or execute Section 7 exit first |
| **Regulated / enterprise / paid-SLA tenant data** | **No** | **No** | Requires Phase 5 paid org infra, not sponsorship credits |
