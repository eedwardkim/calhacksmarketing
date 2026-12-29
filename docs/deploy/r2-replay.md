# Click replay from R2

The edge queue retries a failed push five times over 26.5 minutes. After that the message goes to `waggle-clicks-dlq`, and a consumer writes it to R2 as `dlq/YYYY/MM/DD/HH/MM/<batch_uuid>.ndjson`. The worker task `edge.r2_replay` (lane L6) reads these files. It claims each one in `r2_replay_object`, looks back 48 hours, and handles at most 200 files per run. Lines it cannot parse go to `quarantine/YYYY/MM/DD/<batch_uuid>_<line>.json` without the raw subject id.

## Inspect

As `app_worker`, the only application role with access to the table:

```sql
SELECT status, count(*), sum(processed_count) AS processed, sum(quarantined_count) AS quarantined, min(first_seen_at) AS oldest
FROM r2_replay_object GROUP BY status;

SELECT object_key, status, attempts, last_error_class, updated_at FROM r2_replay_object
WHERE status = 'failed' OR quarantined_count > 0 OR (status = 'processing' AND updated_at < now() - interval '900 seconds')
ORDER BY updated_at DESC LIMIT 50;
```

| What you see | What it means |
|---|---|
| `processing`, updated less than 900 s ago | a run is working on it |
| `processing`, older | the run was killed; the next run claims the file again |
| `failed`, `attempts` rising | it fails every time; `last_error_class` says why |
| `quarantined_count` above 0 | the file is done, but some lines need a person |

Do not edit or delete rows to force a retry. `failed` files are claimed again on their own, and events are deduplicated, so a second pass counts nothing twice.

For quarantined lines, look at the files under `quarantine/` with an R2 token limited to that bucket. Fix the cause in the edge worker or the schema. Delete quarantined files once they are explained. An erasure request also has to clear this prefix.

## After an outage of more than 48 hours

Older files are outside the normal lookback, and the worker raises a critical alert. They are not lost, but nothing reads them until someone starts a backfill for their prefixes. L6 provides that override and defines how it is started. Until then:

1. List the hours to recover: every `dlq/YYYY/MM/DD/HH/` prefix between the start of the outage and 48 hours ago.
2. Stop any R2 lifecycle rule that would delete `dlq/` files.
3. Run the backfill prefix by prefix, oldest first. Watch the connection count, which must stay at or below 25.
4. Finish when every listed file has a `completed` row.
