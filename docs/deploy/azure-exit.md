# Leaving Azure

Start 30 days before the credits or the agreement end. Cloudflare Workers, KV, queues and R2 stay where they are, so links and QR codes keep working throughout. Only `web`, `worker`, PostgreSQL and the erasure ledger move.

The target needs PostgreSQL 16, a way to run two container images, a scheduler for one job every five minutes, and an administrator who can create a role with `BYPASSRLS`. Confirm the last point first, because many managed offerings do not allow it. Keep the pool limits: `web` 6 × 2, `worker` 4, at most 25 connections.

| When | Step |
|---|---|
| T-30 d | Choose the target. Write down the end date of the credits and what happens to the subscription then. |
| T-28 d | Create the target server and run `infra/bicep/scripts/bootstrap-roles.mjs` against it. Do not run the migrations: the restore needs an empty database. |
| T-25 d | Create the new ledger bucket and read [the `r2_s3` caveats](erasure-ledger-restore.md#the-r2_s3-backend). Copy all ledger objects with their names unchanged and compare the counts. |
| T-21 d | Rehearse with a copy: dump, restore, replay the ledger, start both images, check `/api/health`. Measure how long it takes and delete the copy. |
| T-14 d | Announce the maintenance window. Lower the DNS TTL of the `web` hostname. |
| T-7 d | Rehearse again with the final configuration. Fix a go or no-go date. |
| T-3 d | **Move**, as below. This leaves three days to go back. |
| after | Observe for at least two days, then remove the Azure resources. |

## The move

1. Disable the ingress of `web` and wait for the running `worker` job to end. The edge buffers clicks in its queue and then in R2, for up to 48 hours without manual work.
2. Dump the database, see below.
3. Restore it into the empty target database, see below. Compare row counts per table.
4. Copy the ledger objects written since T-25 d and replay the ledger.
5. Start `worker`, then `web`. Check `/api/health`, sign-in, one test link and one ingest call.
6. Change the DNS record. Update `BETTER_AUTH_URL` and the OAuth callback if the hostname changed. Update the `MIGRATOR_DATABASE_URL` secret in GitHub.
7. Watch `r2_replay_object` until the buffered clicks are processed.

**To go back** before any new data was written: start the Azure apps again and restore the DNS record.

### Dump and restore

`migrator` cannot dump: row level security applies to it, and `pg_dump` stops with an error. Create a temporary role on **both** servers as the administrator, with a random password:

```sql
CREATE ROLE waggle_exit LOGIN BYPASSRLS PASSWORD '<password>';
GRANT migrator, waggle_resolver TO waggle_exit WITH INHERIT TRUE, SET TRUE;
```

Use the client programs of PostgreSQL 16. The two grants around the restore let `waggle_resolver` take over its functions. Run them on the target database as `migrator`:

```bash
pg_dump --host <server> --username waggle_exit --dbname waggle --format custom --file waggle.dump
psql "<target-url-of-migrator>" -c 'GRANT USAGE, CREATE ON SCHEMA public TO waggle_resolver'
pg_restore --host <target> --username waggle_exit --dbname waggle --exit-on-error waggle.dump
psql "<target-url-of-migrator>" -c 'REVOKE CREATE ON SCHEMA public FROM waggle_resolver'
```

Then `pnpm db:migrate` against the target must report `0 applied`. Run `DROP ROLE waggle_exit;` on both servers. This procedure was rehearsed between two local PostgreSQL 16 databases with synthetic rows, not on Azure.

## Clean up

- Delete the PostgreSQL server. Do not just stop it: a stopped `B1ms` keeps billing its disk, and Azure starts it again after seven days (**Check**).
- Delete the backups and dumps, including local copies. They contain personal data.
- The ledger account cannot be deleted while entries are inside their immutable period. Keep the subscription active until the last period ends, at least 65 days after the last entry. If the subscription ends earlier, the copy from step 4 is the only ledger, so verify that copy before anything else.
- Remove the delete lock and then the resource group. Revoke the `ghcr.io` token if the target uses its own. Remove the old addresses from the OAuth client.
