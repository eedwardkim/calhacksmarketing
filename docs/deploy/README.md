# Deployment and operations

Runbooks for the production pilot described in [the canonical specification](../canonical-spec.md), sections 5.1, 5.4, 9.5 and 10. Values in `<angle brackets>` are placeholders. No real name, id, host or address belongs in this repository.

| Runbook | Use it to |
|---|---|
| [provision.md](provision.md) | create the accounts, deploy, set secrets, update and rotate keys |
| [partition-maintenance.md](partition-maintenance.md) | enable the monthly job, drain the default partitions, expire `event_dedupe` |
| [erasure-ledger-restore.md](erasure-ledger-restore.md) | restore PostgreSQL without bringing erased people back |
| [r2-replay.md](r2-replay.md) | inspect click replay and quarantine, recover after a long outage |
| [azure-exit.md](azure-exit.md) | leave Azure before the credits end |
| [go-live.md](go-live.md) | pass the external gates and the M2 privacy gate, keep the expiry calendar |

The templates compile and the scripts ran against local PostgreSQL 16. Nothing here has run against a real Azure, Cloudflare or GitHub account yet. Steps marked **Check** depend on provider behaviour that has to be confirmed the first time.

## What runs where

| Part | Where | Size |
|---|---|---|
| `web` | Azure Container Apps | 0.5 vCPU, 1 GiB, 0 or 1 to 2 replicas |
| `worker` | Azure Container Apps job, every 5 minutes, one pass | 0.5 vCPU, 1 GiB, at most 240 s, no retry |
| PostgreSQL 16 | Azure Flexible Server | `B1ms`, 32 GB, no HA |
| Erasure ledger | Azure Blob, versioned and immutable | Hot LRS |
| Logs | Log Analytics | 100 MB a day, 31 days |
| Edge redirect, queues, KV, R2 | Cloudflare Workers Paid | |
| Images | private packages on `ghcr.io` | |

Staging is local or CI PostgreSQL with synthetic data. There is no second server.

## Connection budget

`B1ms` allows 50 connections and reserves 15, so 35 remain.

| User | Calculation | Connections |
|---|---|---|
| `app_web`, shared with Better Auth | `DB_POOL_MAX` 6 × `maxReplicas` 2 | 12 |
| `app_worker` | (`WORKER_POOL_MAX` 4 + 1 reserve) × 2 overlapping runs | 10 |
| `migrator` | migrations or partition maintenance | 1 |
| Administrator | reserve | 2 |
| **Peak** | | **25 of 35** |

This holds in steady state. While a new `web` revision starts, the old one still serves. Two replicas each would use 24 instead of 12 connections, for a total of 37, which is over the limit. Deploy when `web` runs on one replica, so that the overlap stays at 12.

## Cost

Target: $5 a month in cash for Cloudflare Workers Paid, and $16 to $34 a month gross from Azure credits. The Azure budget is $40 a month and sends mail at 50 % ($20), 80 % ($32) and 100 % ($40), for actual and for forecast cost. A budget only informs. It does not stop anything, and it does not include Cloudflare.

## Deliberately not in v1

General-purpose PostgreSQL such as `D2s_v3`, PgBouncer, zone-redundant HA, NAT gateway, private endpoints, VNet, Service Bus, Redis, Azure Container Registry, an always-on worker, a schedule shorter than five minutes, uncapped logs or a paid APM, Key Vault HSM, AKS, Front Door, App Service and a cloud staging server.
