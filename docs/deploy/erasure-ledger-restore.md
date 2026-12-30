# Erasure ledger and database restore

A PostgreSQL backup still contains people who were erased after it was taken. The `erasure_ledger` lives outside the backup and records each erasure, so that a restore can repeat them. **No traffic may reach a restored database before the replay is complete.**

Objects are named `erasure/<org_id>/<YYYY>/<MM>/<DD>/<YYYYMMDDTHHMMSSmmmZ>_<entry_id>.json`. `entry_id` is a UUIDv7. The entries hold a keyed hash of the subject and no personal data. There is no integer sequence, because a restore would rewind it and new entries would collide with old ones.

## Restore

1. **Close.** Stop `web`, so that nothing is written during the restore. The worker job keeps running against the old server, which is harmless.
   `az containerapp ingress disable --name waggle-web --resource-group <resource-group>`
2. **Restore.** This always creates a new server:
   `az postgres flexible-server restore --resource-group <resource-group> --name <new-server> --source-server <server> --restore-time <iso-utc>`
3. **Check the roles** on the new server with `infra/bicep/scripts/bootstrap-roles.mjs`, as in [provision.md](provision.md), step 4. Then run `pnpm db:migrate`. Firewall rules may be missing on the new server.
4. **Replay.** Pause the schedule, point only the worker at the new server, and run the command `erasure.replay`, as described [below](#run-the-replay). Go on only after a run that printed `"status":"complete"` and ended with exit code 0.

   ```bash
   az containerapp job update --name waggle-worker --resource-group <resource-group> --cron-expression "0 0 1 1 *"
   az containerapp job secret set --name waggle-worker --resource-group <resource-group> \
     --secrets "worker-database-url=postgresql://app_worker:${APP_WORKER_DB_PASSWORD}@<new-server>.postgres.database.azure.com:5432/waggle?sslmode=verify-full"
   ```

   A scheduled run would work through the restored job queue while erased people are still in the database. The new expression means once a year. Step 6 sets the normal schedule again.

5. **Verify.** The number of objects per organization must equal the number of its tombstones. Count the objects with `az storage blob list --auth-mode login --account-name <storage-account> --container-name erasure-ledger --prefix "erasure/<org_id>/" --num-results "*" --query "length(@)"`, and the tombstones as `app_worker`:

   ```sql
   BEGIN;
   SELECT set_config('app.org_id', '<org_id>', true);
   SELECT count(*) FROM erasure_tombstone;
   COMMIT;
   ```

   A subject that was erased twice has two objects but one tombstone. Compare distinct `subject_keyed_hash` values if the numbers differ.
6. **Reopen.** Set `PG_SERVER_NAME=<new-server>` and deploy the template. It adopts the restored server, sets both connection URLs and the schedule of the worker, and opens `web`. Update the GitHub secret `MIGRATOR_DATABASE_URL`. Keep `PG_SERVER_NAME` set from now on.
7. Delete the old server when the new one has its own backups. It bills until then.

The object count needs a data role such as Storage Blob Data Reader for the operator. Being Owner of the resource group is not enough.

## Run the replay

**A plain `az containerapp job start` does not replay anything.** It drains the job queue. The replay is a command of its own inside the worker image:

```bash
node --import tsx src/main.ts erasure.replay                                  # the whole ledger
node --import tsx src/main.ts erasure.replay --since 2026-10-01T00:00:00.000Z # entries from this time on
```

`--since` takes a UTC time that ends in `Z`. Leave it out for the first run after a restore.

To run it on Azure, start one execution of the job with different arguments. An override replaces the whole template, so begin with the current one:

```bash
az containerapp job show --name waggle-worker --resource-group <resource-group> --query properties.template --output yaml > replay.yaml
# In replay.yaml, give the container `worker` this line, next to `image`:
#   args: [node, --import, tsx, src/main.ts, erasure.replay]
az containerapp job start --name waggle-worker --resource-group <resource-group> --yaml replay.yaml
az containerapp job execution show --name waggle-worker --resource-group <resource-group> --job-execution-name <execution>
az containerapp job logs show --name waggle-worker --resource-group <resource-group> --container worker --execution <execution>
```

The change applies to this execution only. The last command belongs to the `containerapp` extension. The same lines are in `ContainerAppConsoleLogs_CL`. **Check** all of this in a restore exercise before real data arrives: the worker command is tested, the override on Azure is not.

The replay reads the entries of active and suspended organizations, oldest first and then by `entry_id`. Every run can be repeated safely. It prints one line of JSON with counts and no personal data:

| Exit code | Output | What to do |
|---|---|---|
| 0 | `"status":"complete"`, `"next_since":null` | Done. Go on with step 5. |
| 1 | `[worker] ALERT erasure.replay failed: <class>` on stderr | Fix the cause and start again. What was replayed stays replayed. |
| 2 | the usage text, or the names of missing variables | Correct the arguments or the environment. |
| 3 | `"status":"incomplete"`, `"next_since":"<time>"` | The run stopped before the 240 second limit of the job. Start it again with `--since <next_since>`, or without it to begin from the start. Repeat until exit code 0. |
| 4 | `"status":"busy"` | Another worker run held the lock for 30 seconds. Wait until it ends and start again. |

An execution that Azure stopped has no such line and does not count as complete. `missing_orgs` counts organizations that are in the ledger but not in the restored database, for example because they are newer than the backup.

Keep `web` closed until exit code 0. The drill `TM-D-01` (`apps/worker/src/tm-d-01.db.test.ts`) covers the replay with suspended organizations and rotated keys. It simulates the restore, so the exercise with a real one is still needed (`P0-07` in [go-live.md](go-live.md)).

## Retention and lock

The template keeps each entry immutable for the longer of 65 days and the backup retention plus 30 days, and it puts a delete lock on the storage account. The worker may read and create objects, but not overwrite or delete them. Every `ledger_kid` in `ERASURE_LEDGER_KEYS_JSON` must stay for the same time, otherwise old entries cannot be matched.

A new policy is unlocked, which means an owner can still remove it. Lock it before real data arrives. **This cannot be undone.** A locked period can be extended up to five times and never shortened.

```bash
etag="$(az storage container immutability-policy show --account-name <storage-account> \
  --container-name erasure-ledger --query etag --output tsv)"
az storage container immutability-policy lock --account-name <storage-account> \
  --container-name erasure-ledger --if-match "$etag"
```

Then set `LEDGER_POLICY_LOCKED=true` for every later deployment, because a locked policy accepts no redeployment. If you raise the backup retention, extend the policy by hand first.

Entries written before the lock keep the unlocked policy they were created with.

## The `r2_s3` backend

`ERASURE_LEDGER_BACKEND=r2_s3` is meant for leaving Azure. It is not equivalent:

- R2 has no S3 Object Lock. Use an R2 bucket lock rule, or a token that can write but not delete.
- A bucket lock is a setting that an account administrator can remove. A locked Azure policy cannot be removed by anyone.
- A token without delete permission protects against the worker, not against an administrator. It may still allow overwriting. **Check** this and write with `If-None-Match: *`.
- Use a separate bucket and separate credentials from the click dead-letter bucket.

The worker then needs `ERASURE_LEDGER_ACCESS_KEY_ID` and `ERASURE_LEDGER_SECRET_ACCESS_KEY` with `ERASURE_LEDGER_AUTH_MODE=s3_keys`. `web` never gets them.
