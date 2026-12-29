# Provision and update

## 1. Accounts

Azure, Cloudflare, GitHub and Google Cloud (OAuth client). Each has two owners, both with MFA, and none depends on one person's email address. Deploying the template needs the Owner role on the resource group, because it creates a role definition, a role assignment and a lock.

## 2. Values

Keep them in one file outside the repository, readable only by you. The generator fills every variable:

```bash
umask 077
node infra/docker/local-env.mjs > "$HOME/.waggle-production.env"
```

Its random keys and passwords come from the system's cryptographic generator and can stay. Replace everything that is a placeholder, and add the variables of the second table. Store a copy in the shared password manager.

| Variable | web | worker | Secret | Set it to |
|---|---|---|---|---|
| `APP_WEB_DB_PASSWORD`, `APP_WORKER_DB_PASSWORD` | in the URL | in the URL | yes | keep; the template builds `DATABASE_URL` and `WORKER_DATABASE_URL` |
| `MIGRATOR_DB_PASSWORD` | never | never | yes | keep; used only in steps 4 and 5 and in the partition job |
| `VAULT_WRAP_PUBLIC_KEY_B64` | yes | yes | no | keep |
| `VAULT_WRAP_PUBLIC_KID` | yes | yes | no | keep; 0 to 255, the entry of the private ring that the public key belongs to |
| `VAULT_WRAP_PRIVATE_KEYS_JSON` | never | yes | yes | keep |
| `MESSAGE_HASH_KEY_B64`, `ERASURE_LEDGER_KEYS_JSON` | yes | yes | yes | keep |
| `BETTER_AUTH_SECRET`, `INGEST_HMAC_KEYS_JSON` | yes | | yes | keep |
| `REGISTRY_SIGNING_KID`, `REGISTRY_SIGNING_PRIVATE_KEY_B64` | yes | | key only | keep; origins need the matching public key |
| `INCOMPLETE_ASSERTION_KID`, `INCOMPLETE_ASSERTION_PRIVATE_KEY_B64` | yes | | key only | keep; origins need the matching public key |
| `CLICK_REF_EDGE_KEYS_JSON`, `CLICK_REF_ORIGIN_KEYS_JSON` | yes | | yes | replace the example organization id; edge and origins need the same rings |
| `EDGE_INGEST_BEARER_TOKEN`, `EDGE_INGEST_HMAC_SECRET` | yes | | yes | keep; the edge worker needs the same values |
| `BETTER_AUTH_URL` | yes | | no | public origin of `web` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | yes | | secret only | OAuth client |
| `INCOMPLETE_ORIGIN_URL`, `INCOMPLETE_SERVICE_TOKEN` | yes | | token only | from the origin operator |
| `INCOMPLETE_ALLOWED_ORG_ID`, `INCOMPLETE_ALLOWED_CONNECTION_ID` | yes | | no | optional UUIDs, both or neither; see below |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_KV_NAMESPACE_ID`, `CLOUDFLARE_API_TOKEN` | yes | | token only | token limited to writing this KV namespace |
| `R2_DLQ_BUCKET`, `R2_DLQ_ENDPOINT`, `R2_DLQ_PREFIX` | | yes | no | R2 bucket of the dead-letter shards |
| `R2_DLQ_ACCESS_KEY_ID`, `R2_DLQ_SECRET_ACCESS_KEY` | never | yes | yes | R2 token limited to this bucket |

`INCOMPLETE_ALLOWED_ORG_ID` and `INCOMPLETE_ALLOWED_CONNECTION_ID` name the one organization, and its one active connection that is assigned to a program, that may use the global `/incomplete` origin. A capability that a connection declares about itself is never enough. Leave both empty until that connection exists: participant lookup, export and reminders then answer `403 incomplete_origin_unbound` and nothing is sent to the origin. If only one is set, or a value is not a UUID, `web` refuses to serve. Phase 5 replaces both, together with `INCOMPLETE_ORIGIN_URL` and `INCOMPLETE_SERVICE_TOKEN`, by credentials stored per connection.

The template sets the ledger location itself, and the worker reaches the ledger through its managed identity. `ERASURE_LEDGER_ACCESS_KEY_ID` and `ERASURE_LEDGER_SECRET_ACCESS_KEY` are therefore not deployed.

| Deployment variable | Meaning |
|---|---|
| `PG_ADMIN_PASSWORD` | administrator of the server, at least 24 characters |
| `WEB_IMAGE`, `WORKER_IMAGE` | `ghcr.io/<owner>/waggle-web:<git-sha>` and `ghcr.io/<owner>/waggle-worker:<git-sha>` |
| `GHCR_USERNAME`, `GHCR_READ_TOKEN` | token with only `read:packages`, valid for at most one year |
| `BUDGET_CONTACT_EMAILS` | comma-separated, both owners |
| `BUDGET_START_DATE` | first day of the current month, `yyyy-MM-dd`; do not change it later |
| `DEPLOY_APPS` | `false` for the first deployment |
| `WEB_MIN_REPLICAS` | `1` during a program, otherwise `0` (default) |
| `OPERATOR_IP` | optional, your IPv4 address while you work on the database |
| `WEB_HOSTNAME`, `WEB_CERTIFICATE_ID` | after step 7 |
| `LEDGER_POLICY_LOCKED`, `PG_SERVER_NAME` | see [erasure-ledger-restore.md](erasure-ledger-restore.md) |

Never define `B0_SKELETON_ORG_IDS` outside the test suite. Never give `web` a `*_DB_PASSWORD`, `MIGRATOR_DATABASE_URL`, `WORKER_DATABASE_URL` or `TEST_DATABASE_URL`. The template rejects unknown variables, and `web` refuses to serve when it finds a worker-only secret.

Load the file in the shell that runs the next steps:

```bash
set -a; . "$HOME/.waggle-production.env"; set +a
```

## 3. Images and first deployment

Build from a clean checkout of the commit you release:

```bash
sha="$(git rev-parse HEAD)"
tag="${sha:0:12}"
for target in web worker; do
  image="ghcr.io/<owner>/waggle-$target:$tag"
  docker build --platform linux/amd64 --target "$target" --build-arg GIT_SHA="$sha" -t "$image" .
  [ "$(docker run --rm --entrypoint printenv "$image" GIT_SHA)" = "$sha" ] || { echo "$image has no commit id"; break; }
  docker push "$image"
done
```

`--build-arg GIT_SHA=<full-commit-sha>` is required for every image you publish. Each attribution run stores it as `code_sha`, so that a result can be traced to the code that produced it. Without it the image still runs, but records `unknown`, and that cannot be corrected later. It is not a secret and not a variable of step 2: it is part of the image. Local Compose builds leave it empty.

Set both packages to private. A package can be public even though nobody chose that. **Check** it after the first push.

```bash
az group create --name <resource-group> --location <region>
DEPLOY_APPS=false az deployment group create --resource-group <resource-group> \
  --parameters infra/bicep/main.bicepparam --query properties.outputs
```

This creates the server, the ledger, the logs and the budgets, but neither `web` nor `worker`: their roles and tables do not exist yet. `DEPLOY_APPS=false` leaves running apps alone, so it does not remove them later.

## 4. Roles and database

`OPERATOR_IP` must be set for this. Run it as the server administrator:

```bash
PGHOST=<server>.postgres.database.azure.com PGUSER=waggle_admin PGPASSWORD="$PG_ADMIN_PASSWORD" \
  node infra/bicep/scripts/bootstrap-roles.mjs
```

It creates `migrator`, `app_web`, `app_worker` and `waggle_resolver`, and the database `waggle` owned by `migrator`. It then reads everything back and fails on any difference. It sends password verifiers instead of passwords, and it can be repeated, for example to change a password. `infra/docker/pg-init/00-roles.sh` is for local and CI servers only, because it needs a superuser.

**Check:** Azure documents that its administrator may create roles on PostgreSQL 16, but not explicitly that this includes `BYPASSRLS`, which `waggle_resolver` needs. If the script stops with `database error 42501`, do not work around it by giving another role `BYPASSRLS`. Raise it as a specification issue.

## 5. Migrations

Run them before each deployment that contains new files in `packages/db/migrations`:

```bash
MIGRATOR_DATABASE_URL="postgresql://migrator:${MIGRATOR_DB_PASSWORD}@<server>.postgres.database.azure.com:5432/waggle?sslmode=verify-full" \
  pnpm db:migrate
```

## 6. Deploy web and worker

```bash
az deployment group create --resource-group <resource-group> --parameters infra/bicep/main.bicepparam
curl -fsS https://<web-host>/api/health
```

`/api/health` answers 200 only with a valid environment and a working database connection as `app_web`. Then run the job once by hand and read its log:

```bash
az containerapp job start --name waggle-worker --resource-group <resource-group>
```

To update, repeat step 3 (images only), step 5 and this step while `web` runs on one replica. To go back, deploy the previous tag. Migrations are not reversed.

## 7. Hostname and Cloudflare

1. Add the hostname and a managed certificate to the container app, then set `WEB_HOSTNAME` and `WEB_CERTIFICATE_ID` (the resource id of the certificate). **Check:** a deployment without these two is expected to remove the hostname again.
2. Subscribe to Workers Paid. Create the KV namespace, the R2 bucket and the queues `waggle-clicks` and `waggle-clicks-dlq`. The edge worker and its configuration come from `apps/edge`.
3. Add cache rules with **Bypass cache** for `/r/*`, `/incomplete*`, `/api/*` and the landing pages. These responses belong to one visitor and carry `Cache-Control: no-store`. The rule protects against a later setting that would override the header.
4. Add the WAF rate limits.

## 8. Before real data

- Lock the ledger policy: [erasure-ledger-restore.md](erasure-ledger-restore.md).
- Enable the partition job: [partition-maintenance.md](partition-maintenance.md).
- Remove `OPERATOR_IP` and deploy again. **Check** in the portal that the firewall rule `operator` is gone. An incremental deployment does not delete it, so delete it by hand:
  `az postgres flexible-server firewall-rule delete --resource-group <resource-group> --name <server> --rule-name operator`
- Measure the peak with `SELECT usename, count(*) FROM pg_stat_activity GROUP BY usename;`. It must stay at or below 25.

The rule `azure-services` admits every address inside Azure, including those of other customers. Without a VNet there is no narrower rule for Container Apps. TLS and the long role passwords are what protects the database.

## Logs

Ingestion stops for the rest of the day at 100 MB, so a crash loop can hide its own later messages. Logs must contain no personal data. This query in the workspace should return nothing:

```kusto
ContainerAppConsoleLogs_CL | where Log_s matches regex @"[^\s@]+@[^\s@]+\.[a-z]{2,}" | take 10
```

## Rotating the vault key

`VAULT_WRAP_PUBLIC_KID` is stored with every secret, so a wrong value labels secrets with the wrong key. Change it only together with `VAULT_WRAP_PUBLIC_KEY_B64`:

1. Add the new key to `VAULT_WRAP_PRIVATE_KEYS_JSON` under an unused id and deploy. The worker can now read both.
2. Set `VAULT_WRAP_PUBLIC_KEY_B64` and `VAULT_WRAP_PUBLIC_KID` to the new key and set `active_kid`. Deploy `web` and `worker` together.
3. Let `vault.rewrap` (lane L6) move the old rows.
4. When no `connection_secret` row has the old `wrap_key_version`, end the old key with `decrypt_until`.

## Off-season

Set `WEB_MIN_REPLICAS=0`. A stopped `B1ms` still bills its disk, and Azure starts it again after seven days (**Check**), so stopping it saves little.
