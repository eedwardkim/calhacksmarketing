# Erasure ledger and database restore

A PostgreSQL backup still contains people who were erased after it was taken. The `erasure_ledger` lives outside the backup and records each erasure, so that a restore can repeat them. **No traffic may reach a restored database before the replay is complete.**

Objects are named `erasure/<org_id>/<YYYY>/<MM>/<DD>/<YYYYMMDDTHHMMSSmmmZ>_<entry_id>.json`. `entry_id` is a UUIDv7. The entries hold a keyed hash of the subject and no personal data. There is no integer sequence, because a restore would rewind it and new entries would collide with old ones.

## Restore

The replay task `erasure.replay` arrives with lane L6. Until it exists, do not put real data into the database.

1. **Close.** Stop `web`, so that nothing is written during the restore. The worker job keeps running against the old server, which is harmless.
   `az containerapp ingress disable --name waggle-web --resource-group <resource-group>`
2. **Restore.** This always creates a new server:
   `az postgres flexible-server restore --resource-group <resource-group> --name <new-server> --source-server <server> --restore-time <iso-utc>`
3. **Check the roles** on the new server with `infra/bicep/scripts/bootstrap-roles.mjs`, as in [provision.md](provision.md), step 4. Then run `pnpm db:migrate`. Firewall rules may be missing on the new server.
4. **Replay.** Point only the worker at the new server and start it. The replay reads every entry, ordered by time and then `entry_id`, for active and suspended organizations. It can be repeated safely.

   ```bash
   az containerapp job secret set --name waggle-worker --resource-group <resource-group> \
     --secrets "worker-database-url=postgresql://app_worker:${APP_WORKER_DB_PASSWORD}@<new-server>.postgres.database.azure.com:5432/waggle?sslmode=verify-full"
   az containerapp job start --name waggle-worker --resource-group <resource-group>
   ```

5. **Verify.** The number of objects per organization must equal the number of its tombstones. Count the objects with `az storage blob list --auth-mode login --account-name <storage-account> --container-name erasure-ledger --prefix "erasure/<org_id>/" --num-results "*" --query "length(@)"`, and the tombstones as `app_worker`:

   ```sql
   BEGIN;
   SELECT set_config('app.org_id', '<org_id>', true);
   SELECT count(*) FROM erasure_tombstone;
   COMMIT;
   ```

   A subject that was erased twice has two objects but one tombstone. Compare distinct `subject_keyed_hash` values if the numbers differ.
6. **Reopen.** Set `PG_SERVER_NAME=<new-server>` and deploy the template. It adopts the restored server, sets both connection URLs and opens `web`. Update the GitHub secret `MIGRATOR_DATABASE_URL`. Keep `PG_SERVER_NAME` set from now on.
7. Delete the old server when the new one has its own backups. It bills until then.

The object count needs a data role such as Storage Blob Data Reader for the operator. Being Owner of the resource group is not enough.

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
