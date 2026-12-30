# Partition maintenance

`.github/workflows/db-maintain-partitions.yml` runs on the first day of each month at 03:00 UTC as `migrator`. One run:

1. creates missing partitions of `event` and `event_dedupe` for this month and the next 12, each with forced row level security, the `tenant_isolation` policy and no grants;
2. drops `event_YYYY_MM` partitions that ended at least 13 whole months ago;
3. lists `event_dedupe` partitions of the same age as `needs confirmation`, but never drops them;
4. fails if a default partition holds rows, a month is missing, or a policy or grant differs from the migration.

Its log is public. It prints partition names, sizes and counts only.

## Enable it

1. Create the GitHub environment `db-maintenance` and limit it to the default branch. Otherwise anyone who can push a branch could run changed SQL with the secret. Do not require reviewers, because every scheduled run would wait for one.
2. Add the environment secret `MIGRATOR_DATABASE_URL`: `postgresql://migrator:<password>@<server>.postgres.database.azure.com:5432/waggle?sslmode=verify-full`. No other database secret belongs in GitHub.
3. Start the workflow by hand and read its summary. **Check** that a GitHub-hosted runner passes the PostgreSQL firewall.
4. Set the repository variable `PARTITION_MAINTENANCE_ENABLED` to `true`. Without it, scheduled runs are skipped.

GitHub disables schedules in a public repository after 60 days without activity. Twelve months of partitions exist in advance, so there is time, but someone has to enable the workflow again.

## Drain the default partitions

A row lands in `event_default` or `event_dedupe_default` when no month fits its date. The job then fails with `event_default holds ... rows`, keeps creating other months, and drops nothing. The worker's retention job raises the same alert.

1. Look at the rows first, as `migrator`. Many rows, or dates far from today, point to a client with a wrong clock:

   ```sql
   SELECT org_id, date_trunc('month', occurred_at) AS month, count(*) FROM event_default GROUP BY 1, 2 ORDER BY 2;
   SELECT org_id, bucket_month, count(*) FROM event_dedupe_default GROUP BY 1, 2 ORDER BY 2;
   ```

2. Start the workflow with `drain_default`, at a quiet time. Reads and writes of `event` wait until it is done.
3. Start it once more without `drain_default`. This run applies retention again, so finish your inspection of recovered old rows first.

The drain is one transaction. The order matters, because PostgreSQL refuses to create a partition while the default partition still holds rows for it: copy the rows to a temporary table, delete them from the default partition, create the missing months with their policies, insert the rows again with each row's own `app.org_id`, compare the counts. If anything fails, nothing has changed.

If it answers `drain refused`, some rows have an infinite date or one outside the years 1 to 9999. Decide with the owner of the data what they should be. To delete the infinite ones, as `migrator`:

```sql
DELETE FROM event_default WHERE NOT isfinite(occurred_at);
DELETE FROM event_dedupe_default WHERE NOT isfinite(bucket_month);
```

If it answers `lock timeout`, another session held the table for more than five seconds. Run it again.

## Expire `event_dedupe` by hand

Dedupe keys must be kept for 13 months, and for 60 days after a program ended if that is later. `migrator` cannot check this, because row level security shows it no programs. Check it as `app_worker`, with the month in question:

```sql
DO $$
DECLARE
  v_month constant date := DATE '2026-01-01';
  v_org uuid;
  v_ended bigint;
  v_live bigint;
BEGIN
  FOR v_org IN SELECT list_compliance_org_ids() LOOP
    PERFORM set_config('app.org_id', v_org::text, true);
    SELECT count(*) INTO v_ended FROM program WHERE program_end_at BETWEEN now() - interval '60 days' AND now();
    SELECT count(*) INTO v_live FROM event_dedupe WHERE bucket_month = v_month AND expires_at > now();
    RAISE INFO 'org %: % programs ended in the last 60 days, % keys not expired', v_org, v_ended, v_live;
  END LOOP;
END
$$;
```

Drop the partition as `migrator` only if both numbers are 0 for every organization and the job listed it as `needs confirmation`:

```sql
DROP TABLE event_dedupe_2026_01;
```
