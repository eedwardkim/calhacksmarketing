# Click replay from R2

The edge queue retries a failed push five times over 26.5 minutes. After that the message goes to `waggle-clicks-dlq`, and a consumer writes it to R2 as `dlq/YYYY/MM/DD/HH/MM/<batch_uuid>.ndjson`. The worker task `edge.r2_replay` reads these files. It claims each one in `r2_replay_object`, looks back 48 hours, and handles at most 200 files per run. Lines it cannot parse go to `quarantine/YYYY/MM/DD/<batch_uuid>_<line>.json` without the raw subject id.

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

Do not edit or delete rows to force a retry. `failed` files are claimed again on their own, and events are deduplicated, so a second pass counts no event twice.

This does not hold for hits on refs that belong to no organization. They have no event to compare with, so `edge_unknown_ref_daily` relies on `r2_replay_object` to count each file once:

- If you delete rows from `r2_replay_object`, the unknown refs in those files are counted again.
- Files that were completed before migration `0060` are not counted afterwards.

For quarantined lines, look at the files under `quarantine/` with an R2 token limited to that bucket. Fix the cause in the edge worker or the schema. Delete quarantined files once they are explained. An erasure request also has to clear this prefix.

## After an outage of more than 48 hours

Older files are outside the normal lookback, and the worker raises the critical alert `dead_letter_shards_outside_lookback`. They are not lost, but nothing reads them until someone starts a backfill for their prefixes:

1. List the hours to recover: every `dlq/YYYY/MM/DD/HH/` prefix between the start of the outage and 48 hours ago.
2. Stop any R2 lifecycle rule that would delete `dlq/` files.
3. Run the backfill, oldest hour first. `--prefix` can be repeated. It takes whole hours with the slash at the end, and the folder must be the one in `R2_DLQ_PREFIX`.

   ```bash
   node --import tsx src/main.ts edge.r2_replay --prefix dlq/2026/10/01/00/ --prefix dlq/2026/10/01/01/
   ```

   On Azure, start one execution of the job with these arguments, as shown in [erasure-ledger-restore.md](erasure-ledger-restore.md#run-the-replay):
   `args: [node, --import, tsx, src/main.ts, edge.r2_replay, --prefix, dlq/2026/10/01/00/, --prefix, dlq/2026/10/01/01/]`
4. Read the exit code and the JSON line, and repeat the same command until the exit code is 0. There is no cursor: finished files are skipped because of their `completed` row.
5. Watch the connection count, which must stay at or below 25.

| Exit code | Output | What to do |
|---|---|---|
| 0 | `"status":"complete"` | Every file under these prefixes has a `completed` row. Go on with the next hours. |
| 1 | `[worker] ALERT edge.r2_replay failed: <class>` on stderr | Fix the cause and start again. |
| 2 | the usage text, or the names of missing variables | Correct the arguments or the environment. |
| 3 | `"status":"incomplete"` | Run it again. `remaining` above 0: the limit of 200 files or the time was used up. `busy` above 0: a run that was killed still holds a file, for up to 900 seconds. `failed` above 0: see `last_error_class` in the table above, because repeating alone may not help. |
| 4 | `"status":"busy"` | Another worker run held the lock for 30 seconds. Wait until it ends and start again. |

A `complete` run can still have `quarantined` above 0. Handle those lines as described under [Inspect](#inspect).
