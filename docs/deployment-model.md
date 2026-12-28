# Deployment model ruling

Default path, deliberately simple:

1. Local development first: Docker Compose + local Postgres + edge/worker mocks. Cost $0.
2. Production pilot when needed:
   - Cloudflare Workers Paid edge: one simple $5/month cash component for short-link redirects, KV, Queues, R2, outage isolation.
   - Azure core on available credits: Azure Container Apps for web + worker job, Azure PostgreSQL Flexible Server B1ms, Blob/R2 external erasure ledger, ghcr.io private images.
   - Everything else deferred unless evidence requires it: no NAT gateway, private endpoints, Service Bus, ACR, HA database, paid monitoring, or enterprise networking in v1.
3. Credits governance: use credits as a discount, not a dependency. Keep the core portable enough to move to a small VPS/free-tier fallback. Prefer an org-controlled credit path; if friend/startup credits are used, document owner, expiry, budget alerts, data-handling responsibility, and exit path.
4. Operator experience: one deployment runbook, one credits owner/setup checklist, one budget cap/alerts, no maze of vendors.
