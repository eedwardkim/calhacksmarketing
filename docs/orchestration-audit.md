# ORCHESTRATION_AUDIT.md — Adversarial Harness & Execution Audit

**Audit target:** `ORCHESTRATOR_RUNBOOK.md`, `restart_b0_when_ready.py`, `launch_post_b0_lanes.py`, `lane_runner.py`, `scan_lane_boundaries.py`, `b0_gate.py`, `integrate_lane.py`, `preflight_check.py`, cross-checked against `CANONICAL_SPEC_V2.md`, `LANE_PACKETS_AUDIT.md`, `adopt_prompts_v2.py`, `sync_planning_docs.py`, `make_resume_prompt.py`, `prompt_redteam_final.txt`, `LANE_PROMPTS_V2/*.txt`, live `prompt_*.txt`, `/home/ubuntu/repos/calhacksmarketing`, and live host state.
**Code written:** None (report only).
**Verdict:** **NO-GO as written.** Launching `B0` or `L1`–`L7` with the current harness will crash or falsely fail `preflight_check.py`, run `B0` against the wrong prompt/spec if steps are run out of order, block `L1` and leak `L3`/`L7` boundary violations in `scan_lane_boundaries.py`, starve Wave 3 (`L5`/`L6`) of merged `L1`–`L3` code, risk committing unignored/unscanned files to a public repo, and expose this 2-vCPU / 7.7 GiB / 0-swap VM to OOM collapse.

---

## Executive Summary

| Sev | Count | Core Failure Domains |
|---|---:|---|
| **P0** | 9 | `preflight_check.py` crash/false failures; missing Docker/PG/auth token & unverified `--effort ultracode`; `launch_post_b0_lanes.py` branches Wave 3 off `b0-green` instead of `integration`; `scan_lane_boundaries.py` untracked-dir bypass + `L1` false-block + `L3`/`L5` mismatch; `b0_gate.py` missing `.gitignore`/DB env/skeleton & post-commit tag check; `integrate_lane.py` zero hygiene/verify gates; `sync_planning_docs.py` un-scanned public `git push`; DB `postgres` superuser + cluster-global role race; missing §9.5 env vars & prompt HEAD mismatch (`5850c4e` vs `0bc851b`) |
| **P1** | 8 | `launch_post_b0_lanes.py` default 3-lane Opus launch & zero RAM/concurrency/live-PID guards; `NODE_OPTIONS`/Vitest/build-lock missing on 2-vCPU/0-swap VM; `b0_gate.py` buffered 30m timeouts & orphan risk; `lane_runner.py` unlocked non-atomic `lanes.json` + zombie PID blindness + untracked `git_progress`; `make_resume_prompt.py` disconnected from launchers; `V3` silent auto-pickup without audit gate; `L6`/`L7` branch-name drift & Runbook token omission; `scan_lane_boundaries.py` regex & >500 KB blind spots |
| **P2** | 5 | `ORCHESTRATOR_RUNBOOK.md` batch/wave drift & missing `kill`/delta telemetry; `BOOTSTRAP_REPORT.md` editable by all lanes; CLI `-p` prompt exposure & unclosed FDs; `prompt_redteam_final.txt` `HEAD` vs `integration` ambiguity; `adopt_prompts_v2.py` naive substring gate & `git` `--no-tags` note |

---

## P0 — Stop-the-Line Blockers

### P0-1. `preflight_check.py` crashes (`NameError`) and permanently fails even on valid V2 setup
- **Where:** `preflight_check.py:12,21-22,27,31-32` (verified live: `20/47 checks passed` right now).
- **Defects:**
  1. Line 27 uses lowercase `false` instead of `False` → immediate `NameError` if any prompt is missing.
  2. Line 12 checks V1 artifacts (`CANONICAL_SPEC.md`, `LANE_PACKETS.md`, `UX_SPEC.md`, `TEST_MATRIX.md`) — never checks `CANONICAL_SPEC_V2.md` or `LANE_PROMPTS_V2/`.
  3. Line 22 requires `docs/deployment-model.md > 5000` bytes; `DEPLOYMENT_MODEL.md` is **`1092` bytes** → guaranteed permanent `FAIL`.
  4. Lines 31–32 run naive negative substring checks (`docs/ux-spec.md`, `docs/test-matrix.md`, `docs/lane-packets.md`, `5850c4e`, `CALHACKS_MEGAPLAN`, `working_merge.md`). Even **after** `adopt_prompts_v2.py`, **all 8** `LANE_PROMPTS_V2/*.txt` fail because they mention those names in *"Do NOT read..."* rules (and `prompt_L5.txt` cites `docs/ux-spec.md`; `prompt_b0.txt` cites `5850c4e`).
  5. Never checks: `waggle_b0`/`waggle_L1..L7` DB existence, `app_web`/`app_worker`/`migrator` roles, `CLAUDE_CODE_OAUTH_TOKEN`, `claude` CLI flags, `docs/canonical-spec.md` byte-parity with V2, `git` cleanliness, or `Swap` / disk free.
- **Fix:** Fix `false` → `False`; check `CANONICAL_SPEC_V2.md` + `docs/canonical-spec.md` SHA-256 parity; lower `deployment-model.md` threshold to `> 500`; replace substring bans with regexes that ignore negated `"Do NOT read"` lines (or remove `docs/lane-packets.md` literals from prompts); add PG DB/role, `CLAUDE_CODE_OAUTH_TOKEN`, and `claude` binary checks.

### P0-2. Runtime startup blockers: unreachable Docker/PG, unset `CLAUDE_CODE_OAUTH_TOKEN`, unverified `--effort ultracode`, stale live `prompt_b0.txt`
- **Where:** `ORCHESTRATOR_RUNBOOK.md:8-9`, `restart_b0_when_ready.py:18,31`, `launch_post_b0_lanes.py:63`, `lane_runner.py:36`, live env.
- **Observed facts:**
  - `/var/run/docker.sock` is absent here (cannot verify `waggle-pg`, DBs, or roles in this shell; confirm host vs sandbox before launch). Zero `psql`/`postgres` binaries installed.
  - `CLAUDE_CODE_OAUTH_TOKEN` is **unset** in current env, and neither `restart_b0_when_ready.py` nor `launch_post_b0_lanes.py` validates it before spawning. `ORCHESTRATOR_RUNBOOK.md:9` only mentions binding it for B0 — **omits** Wave 1–3 (`launch_post_b0_lanes.py`). Prior `b0bootstrap.stdout` hit `"You've hit your 5-hour limit · resets 1:10am (UTC)"`.
  - `/home/ubuntu/.local/bin/claude` (`2.1.358`) `--help` lists `--effort <level>` as `(low, medium, high, xhigh, max)` — **`ultracode` is NOT listed**. Verify with a dry-run before launching; all three Python launchers hardcode `--effort ultracode`.
  - Live `/home/ubuntu/calhacks-planning/prompt_b0.txt` (`17304` B) is still the **stale V1 prompt** (cites `docs/ux-spec.md`, `working_merge.md` rules). Skipping `adopt_prompts_v2.py` launches V1 prompt against V2 spec.
  - `LANE_PROMPTS_V2/prompt_b0.txt:70` tells B0 to assert `git log -1` stays `5850c4e`, but actual `HEAD` is **`0bc851b`** → guaranteed false verification failure.
- **Fix:** Confirm Docker daemon + `waggle-pg` on the execution host; assert `CLAUDE_CODE_OAUTH_TOKEN` is non-empty in both launchers (and document binding for all waves); verify exact `--effort` flag accepted by `claude 2.1.358`; run `adopt_prompts_v2.py` and replace hardcoded `5850c4e` check in `prompt_b0.txt` with `$(git rev-parse --short HEAD)` captured at launch (or `0bc851b`).

### P0-3. Wave 3 worktree base mismatch: `launch_post_b0_lanes.py` always branches from `b0-green` instead of `integration`
- **Where:** `launch_post_b0_lanes.py:25,45`, `scan_lane_boundaries.py:52-55`, `LANE_PROMPTS_V2/prompt_L5.txt:3`, `LANE_PROMPTS_V2/prompt_L6.txt:8`, `ORCHESTRATOR_RUNBOOK.md:17-19,25`.
- **Defect:** `launch_post_b0_lanes.py:45` creates every new lane branch from **`b0-green`**. Yet `L5` explicitly expects `L1`–`L3` merged (*"wire straight to live BFF/ports"*) and `L6` explicitly imports `L2`'s `apps/edge/src/replay-node.ts`. Branching them off `b0-green` gives them empty B0 stubs. Conversely, switching `launch_post_b0_lanes.py` to branch off `integration` without fixing `scan_lane_boundaries.py:54` (`git diff --name-only b0-green`) causes the scanner to flag **all previously merged lanes' files** as `out_of_bounds`!
- **Fix:** Add `--base-ref` (default `b0-green` for Wave 1; `integration` for Wave 2/3 after prior wave merges) to `launch_post_b0_lanes.py`, record `base_sha` per lane in `lanes.json`, and pass `--base <base_sha>` to `scan_lane_boundaries.py` and `git log <base_sha>..HEAD` check in `integrate_lane.py`.

### P0-4. `scan_lane_boundaries.py` untracked-directory bypass + ownership mismatches (`L1` blocked, `L3`/`L5` overlap, `L7` suffix bypass)
- **Where:** `scan_lane_boundaries.py:6-13,29-36,46-55` (all cases verified via Python harness).
- **Defects:**
  1. **Untracked-dir bypass:** Line 46 calls `git status --porcelain` **without `-uall` (`--untracked-files=all`)**. Git collapses untracked directories (e.g., `?? apps/web/src/app/api/links/`), so: (a) `p.is_file()` is `False`, skipping **all** `BANNED` regex checks inside untracked dirs, and (b) `L3` **bypasses** line 29's exclusion of `apps/web/src/app/api/links/[id]/publish/route.ts` whenever `links/` is untracked!
  2. **`L1` false-reject (blocks integration):** `LANE_PROMPTS_V2/prompt_L1.txt:18` grants `apps/web/src/app/api/connectors/**`, but `OWNED['L1']` omits `apps/web/src/app/api/connectors/` → `integrate_lane.py L1` **fails unconditionally** if `L1` creates connector routes.
  3. **`L3`/`L5` `/api/views/` collision:** `OWNED['L3']` includes `apps/web/src/app/api/views/` even though `CANONICAL_SPEC_V2.md` §9.4 and `prompt_L3.txt:12` assign it exclusively to **`L5`**.
  4. **`L5` extra prefixes:** `OWNED['L5']` permits `apps/web/src/app/programs/` and `apps/web/src/app/settings/`, outside V2 §9.4's `(app)/` route group.
  5. **File-prefix false-accepts:** Line 36 uses `path.startswith(p)` for file entries (`'Dockerfile'`, `'docker-compose.yml'`, `'.dockerignore'`), allowing `Dockerfile.bak`, `docker-compose.yml.evil`, and `.dockerignore2` in `L7`.
- **Fix:** Use `git status --porcelain=v1 -z -uall` (handles untracked files individually + quoted paths like `[id]`/`(app)`); normalize paths with `posixpath.normpath` and reject `..`; add `apps/web/src/app/api/connectors/` to `L1`; remove `apps/web/src/app/api/views/` from `L3`; remove stray `programs/` and `settings/` from `L5`; enforce exact match for entries not ending with `/`.

### P0-5. `b0_gate.py` risks public secret/artifact commits, misses DB env & `verify:skeleton`, and tags/commits out of order
- **Where:** `b0_gate.py:6,22-45`; live repo has **no `.gitignore`**.
- **Defects:**
  1. Line 41 runs `git add -A` while the repo currently lacks `.gitignore` — any `.env*`, `node_modules/`, `.next/`, or debug artifact is staged for the public repo.
  2. Lines 27–33 run `check-secrets.sh`, `check-no-pii.sh`, and `check-core-purity.sh` **before** `pnpm test`/`build` (line 35–38), never re-scanning build/test outputs before `git add -A`.
  3. Line 6 never injects `TEST_DATABASE_URL`, `MIGRATOR_DATABASE_URL`, `DATABASE_URL`, `WORKER_DATABASE_URL`, `PNPM_STORE_DIR`, or V2 §9.5 test secrets → `pnpm test` fails on PG-backed tests unless manually exported.
  4. Never runs `pnpm db:migrate` or `pnpm verify:skeleton` (`CANONICAL_SPEC_V2.md` §12.1 mandatory B0 gate!).
  5. Checks `b0-green` existence at line 44 **after** `git add -A` and `git commit` (line 41–42) — leaves an orphaned commit if `b0-green` exists; never checks current branch is `devin/core-bootstrap`.
- **Fix:** Verify branch == `devin/core-bootstrap`, `b0-green` absent, and `.gitignore` present (blocking `node_modules`, `.next`, `.env*`, `*.log`) up front; load B0 test env (`waggle_b0` + `PNPM_STORE_DIR`); run `db:migrate` (×2 idempotency) → `typecheck` → `lint` → `test` → `build` → `verify:skeleton` → **then** `check-secrets.sh`/`check-no-pii.sh`/`check-core-purity.sh`; stage cleanly and tag `b0-green`.

### P0-6. `integrate_lane.py` skips all public-repo hygiene gates, self-commit checks, and post-merge verification
- **Where:** `integrate_lane.py:21-42`.
- **Defects:**
  1. Never runs `check-secrets.sh`, `check-no-pii.sh`, or `check-core-purity.sh` before `git add -A` + `git commit` (line 26–27) — a lane can commit secrets, PII, or `hive-sdk` directly into the branch/integration!
  2. Never checks `git log <base_sha>..HEAD` is empty (enforcing prompt's no-commit rule) or that `REPO` has a clean working tree / no active `MERGE_HEAD` before `git checkout integration` (lines 33–36).
  3. **Zero post-merge verification:** never runs `db:migrate`, `typecheck`, `lint`, `test`, `build`, or `verify:skeleton` after `git merge --no-ff` (line 38).
  4. Commits `CONTRACT_CHANGE_REQUEST.md` and `Lx_REPORT.md` silently onto `integration` without surfacing CCRs for orchestrator triage.
- **Fix:** Refuse dirty `REPO` or active `MERGE_HEAD`; assert `git log <base_sha>..HEAD` empty (or flag explicitly); run `scan_lane_boundaries.py --base <base_sha>` + `check-secrets.sh` + `check-no-pii.sh` + `check-core-purity.sh` inside `wt` before `git add -A`; fail/warn if `CONTRACT_CHANGE_REQUEST.md` exists; run scoped post-merge `db:migrate` + `typecheck`/`lint`/`test` (+ `build` when `apps/web` touched) under a global heavy-command lock before printing `INTEGRATED`.

### P0-7. `sync_planning_docs.py` auto-pushes to public `origin` without hygiene scanning
- **Where:** `sync_planning_docs.py:25-31`, `ORCHESTRATOR_RUNBOOK.md:6`.
- **Defect:** Runs `git add docs && git commit && git push` straight to public GitHub (`github.com/eedwardkim/calhacksmarketing`) **before** `scripts/verify/check-secrets.sh` / `check-no-pii.sh` even exist (B0 creates them!). Also commits `FINAL_IMPLEMENTATION_BLUEPRINT.md` alongside `CANONICAL_SPEC_V3.md` (if `> 1000` B, un-audited!), creating doc drift against `restart_b0_when_ready.py` (which copies only `canonical-spec.md` and `deployment-model.md`).
- **Fix:** Remove automatic `git push` (require explicit manual push after secret/PII scan); drop `FINAL_IMPLEMENTATION_BLUEPRINT.md` or align copy lists in one manifest; stop duplicating doc writes inside `restart_b0_when_ready.py`.

### P0-8. DB role/bootstrap flaw: `postgres` superuser used as `MIGRATOR_DATABASE_URL` + cluster-global role race
- **Where:** `restart_b0_when_ready.py:22-27`, `launch_post_b0_lanes.py:55-60`, `CANONICAL_SPEC_V2.md:5.1`.
- **Defects:**
  1. `MIGRATOR_DATABASE_URL` is set to `postgresql://postgres:postgres@127.0.0.1:5432/waggle_*` (**superuser**), NOT a dedicated `migrator` role. `SECURITY DEFINER` resolvers (`resolve_short_binding`, `resolve_api_key`, etc.) owned by `postgres` run with superuser privileges — masking RLS/grant defects and violating parity with Azure PG `B1ms` (`azure_pg_admin` is non-superuser).
  2. Postgres roles (`migrator`, `app_web`, `app_worker`) are **cluster-global**, not per-database. If `B0`/`L1`–`L7` run `0001_b0_core.sql` concurrently against `waggle_L1..L7` creating/altering those roles, concurrent `CREATE ROLE` / `ALTER ROLE` collides on `pg_authid` (`42710` / tuple concurrently updated) or overwrites passwords/grants across lanes.
  3. Hardcoded `waggle_web_dev`/`waggle_worker_dev`/`postgres` credentials in launcher env risk leaking into logs/reports if a lane dumps env vars.
- **Fix:** Bootstrap cluster-global roles (`migrator`, `app_web`, `app_worker` — non-superuser, `NOBYPASSRLS`) **once** via a pre-B0 script; pass `MIGRATOR_DATABASE_URL=postgresql://migrator:<dev_pw>@...` to launchers (reserve `postgres` strictly for cluster bootstrap); keep `0001_b0_core.sql` free of `CREATE ROLE` / `ALTER ROLE` password mutation (idempotent `GRANT`s only, or separate cluster init script).

### P0-9. Launchers omit 16+ required `CANONICAL_SPEC_V2.md` §9.5 env vars & pool caps
- **Where:** `restart_b0_when_ready.py:20-30`, `launch_post_b0_lanes.py:53-61` vs `CANONICAL_SPEC_V2.md` §9.5.
- **Missing variables:** `DB_POOL_MAX=6`, `WORKER_POOL_MAX=4`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `VAULT_WRAP_PUBLIC_KEY_B64`, `VAULT_WRAP_PRIVATE_KEYS_JSON`, `INGEST_HMAC_KEY_B64`, `REGISTRY_SIGNING_PRIVATE_KEY_B64`, `CLICK_REF_EDGE_KEYS_JSON`, `CLICK_REF_ORIGIN_KEYS_JSON`, `SUBJECT_HMAC_KEYS_JSON`, `COOKIE_HMAC_KEYS_JSON`, `MESSAGE_HASH_KEY_B64`, `ERASURE_LEDGER_KEYS_JSON`, `EDGE_INGEST_BEARER_TOKEN`, `EDGE_INGEST_HMAC_SECRET`, `INCOMPLETE_SERVICE_TOKEN`, `INCOMPLETE_ASSERTION_PRIVATE_KEY_B64`.
- **Risk:** Every lane either invents incompatible ad-hoc defaults or fails strict `env.ts` Zod validation at boot (and `app_web` vs `app_worker` key isolation isn't exercised!).
- **Fix:** Generate ephemeral synthetic test keypairs/tokens per lane launch (or load from an untracked `/home/ubuntu/calhacks-planning/.env.lanes.local` outside the repo, never committed), set `DB_POOL_MAX=6` and `WORKER_POOL_MAX=4`, and keep `VAULT_WRAP_PRIVATE_KEYS_JSON` scoped strictly to worker/test-runner helpers — never passed to `web` server processes.

---

## P1 — High-Risk Bugs, VM Collapse & Tracking Gaps

### P1-1. VM resource collapse risk (2 vCPU / 7.7 GiB / 4.6 GiB avail / 0B swap)
- **Where:** `launch_post_b0_lanes.py:19,63`, `b0_gate.py:35-38`, `/home/ubuntu/.pnpm-store` (empty).
- **Defects:**
  - Default `--lanes` is **`L1,L3,L7`** (3 concurrent lanes), contradicting `ORCHESTRATOR_RUNBOOK.md:17` (`L1,L3` initially). All lanes launch with `claude-opus-5-6 --effort ultracode` (no lighter model option for `L7` despite Runbook/V2 §9.6!).
  - Zero `MemAvailable` gate, zero max-concurrent-alive-lanes check, zero `NODE_OPTIONS=--max-old-space-size=1536`, zero `VITEST_MAX_WORKERS=1`, and **no shared `flock` serializing `pnpm install`/`tsc`/`vitest`/`next build` across worktrees**.
  - `/home/ubuntu/.pnpm-store` is empty (`4096` B); concurrent Wave 1 `pnpm install` will thrash CPU/RAM/network.
  - Rerunning `launch_post_b0_lanes.py` on an existing worktree blindly spawns a **second overlapping Claude PID** in the same worktree (never checks `alive(existing_pid)`).
- **Fix:** Default `--lanes L1,L3`; add `--max-concurrent 2` + `MemAvailable >= 3 GiB` guard + refuse launch if lane PID in `lanes.json` is still alive; add `--model`/`--effort` override for `L7`; export `NODE_OPTIONS=--max-old-space-size=1536` and `VITEST_MAX_WORKERS=1`; serialize heavy commands via a wrapper `flock /home/ubuntu/calhacks-planning/build.lock`; warm `/home/ubuntu/.pnpm-store` once during `B0`.

### P1-2. `launch_post_b0_lanes.py` mid-loop crash orphans processes & `--skip-worktree-create` crashes
- **Where:** `launch_post_b0_lanes.py:32,40,65-69`.
- **Defects:** Writes `lanes.json` only **after** the entire `for lane in lanes:` loop finishes (line 68) — if `prompt_L3.txt` is missing, `L1` runs untracked! Opens `lanes.lock` with `'w'` (truncating before locking). Passing `--skip-worktree-create` when `wt` doesn't exist crashes `Popen(..., cwd=wt)` with `FileNotFoundError`.
- **Fix:** Persist `lanes.json` atomically (`tmp` + `os.replace`) **inside** the loop after each spawn; validate all prompt files & worktree paths **before** spawning any process; open `lanes.lock` with `'a+'`.

### P1-3. `lane_runner.py` unsafe `lanes.json` locking, zombie PID blindness, and broken progress/limit detection
- **Where:** `lane_runner.py:20-34,43,52,78-84,97-106`.
- **Defects:**
  - `register()`/`save()` never acquire `lanes.lock` and write `lanes.json` non-atomically → concurrent `lane_runner.py` + launcher calls silently drop entries or corrupt JSON.
  - `alive(pid)` uses `os.kill(pid, 0)` → reports zombie (`Z`) processes as `alive`.
  - `git_progress()` runs `git diff --shortstat` → prints `clean` when all work is untracked files!
  - `checkpoint()` scans only the last 4000 bytes for `'5-hour limit'` / `'hit your' and 'limit'` → misses `429`, `usage_limit`, `resets `, `401`/expired OAuth token; records zero `MemAvailable`, loadavg, or diff-delta metrics.
  - `launch_claude()` / `launch_agy()` omit `start_new_session=True`.
- **Fix:** Share a `lanes_store.py` helper using `flock('a+')` + atomic `os.replace`; inspect `/proc/<pid>/stat` state `!= 'Z'`; include untracked file count/bytes in `git_progress()`; scan broader error patterns + log `MemAvailable` and loadavg in `checkpoint()`; add `start_new_session=True`.

### P1-4. `make_resume_prompt.py` is disconnected from both launchers
- **Where:** `make_resume_prompt.py:10`, `restart_b0_when_ready.py:18`, `launch_post_b0_lanes.py:46`, `ORCHESTRATOR_RUNBOOK.md:13,32`.
- **Defect:** `make_resume_prompt.py` writes `prompt_resume_<lane>.txt`, but **neither** `restart_b0_when_ready.py` nor `launch_post_b0_lanes.py` accepts `--prompt-file` — forcing manual script edits or ad-hoc `lane_runner.py claude` calls (which drop **all** DB/port/`PNPM_STORE_DIR` env vars!).
- **Fix:** Add `--prompt-file <path>` to both `restart_b0_when_ready.py` and `launch_post_b0_lanes.py`, and forbid launching coding lanes through bare `lane_runner.py claude` (which lacks DB/port env).

### P1-5. Silent un-audited `CANONICAL_SPEC_V3.md` / `LANE_PROMPTS_V3` auto-pickup
- **Where:** `restart_b0_when_ready.py:7-8`, `sync_planning_docs.py:6,14-15`, `adopt_prompts_v2.py:3-4` (`lanes.json` shows `canonical_spec_v3` PID `23353` registered at `23:27`!).
- **Defect:** All three scripts silently prefer `V3` whenever it exists and is `>= 5000` B (`1000` B in `sync_planning_docs.py`, `>= 3000` B in `adopt_prompts_v2.py`) — **with zero check for a `CANONICAL_V3_AUDIT.md` GO verdict**, risking launching lanes against a partial or un-audited spec/prompt set.
- **Fix:** Pin an explicit `--spec-version V2` (or require explicit flag `--allow-v3` + matching `*_AUDIT.md` `GO` marker) instead of implicit filesystem fallback.

### P1-6. `b0_gate.py` silent 2-hour buffered hangs & orphaned child processes on timeout
- **Where:** `b0_gate.py:9,35-38`.
- **Defect:** Runs 4 serial `pnpm` steps with `timeout=1800` each (up to 2 hours) using `capture_output=True` (zero live progress). If `timeout` trips, `subprocess.run` kills only `pnpm`, leaving orphaned `next`/`vitest`/`node` children consuming RAM on a 0-swap VM.
- **Fix:** Stream output to timestamped log files (tail last lines on error); launch with `start_new_session=True` and kill the process group (`os.killpg`) on timeout; trim per-step timeouts (e.g., `typecheck`/`lint` `300s`, `test`/`build` `900s`).

### P1-7. Branch-name mismatch (`L6`/`L7`) between `LANE_PROMPTS_V2` and launcher/integrator
- **Where:** `launch_post_b0_lanes.py:10`, `integrate_lane.py:5` vs `LANE_PROMPTS_V2/prompt_L6.txt:3`, `prompt_L7.txt:3`.
- **Mismatch:**
  - `L6`: scripts use `lane/L6-worker-retention`; V2 prompt says `lane/L6-governance-worker`.
  - `L7`: scripts use `lane/L7-infra-ci`; V2 prompt says `lane/L7-deploy-ci`.
- **Fix:** Standardize on the script names (`lane/L6-worker-retention`, `lane/L7-infra-ci`) in V2 prompts or update both scripts + `CANONICAL_SPEC_V2.md` §9.4 together.

### P1-8. `scan_lane_boundaries.py` anti-pattern regex & >500 KB blind spots
- **Where:** `scan_lane_boundaries.py:16-20,58-62`.
- **Defects:**
  - `one-minute-cron` regex `r'\*/1 \* \* \* \*|0 \*/1 \* \* \*'` falsely flags **`0 */1 * * *` (hourly)** while missing **`* * * * *`** (every minute!).
  - `double-hop` regex triggers false positives on comments/docs/negative tests explaining the ban (same for `hive-sdk` in prohibition comments).
  - Line 58 skips files **`> 500000` bytes** from `BANNED` checks.
  - Missing high-signal checks required by V2: dead tokens `atk`/`m1_switch`, `DEFAULT uuidv7()`, `SET LOCAL ROLE`, `VAULT_WRAP_PRIVATE_KEYS_JSON` under `apps/web/`, `node:crypto` in `packages/contracts/` or `apps/edge/` or `packages/traffic/`, and hardcoded `waggle_web_dev` / `postgres:postgres`.
- **Fix:** Fix cron regex to `r'(^|[\s"\'])(\*/1|\*)\s+\*\s+\*\s+\*\s+\*($|[\s"\'])'`; scan added lines (`git diff -U0`) for `BANNED` checks (and full content only for untracked code files, excluding `*.md` docs unless secret/PII); raise/remove the 500 KB skip (stream-scan); add the missing V2 anti-pattern checks.

---

## P2 — Operational Hygiene & Drift

1. **Report-file protection (`scan_lane_boundaries.py:27`):** `path == "BOOTSTRAP_REPORT.md"` returns `True` for **all** lanes (`L1`–`L7`), letting any lane overwrite/delete `BOOTSTRAP_REPORT.md`. **Fix:** Allow `BOOTSTRAP_REPORT.md` only for `B0`; allow `<lane>_REPORT.md` only for its own lane (and decide whether reports belong in `/home/ubuntu/calhacks-planning/reports/` outside the public repo).
2. **`ORCHESTRATOR_RUNBOOK.md` drift & missing `kill` command:** Line 25 batch order (`L7/L1`, `L3/L2`, `L4/L6`, `L5/wire-up`) works only if `L2` merges before `L6` and `L1–L3` merge before `L5` — spell out hard dependency gates (`L5` waits on `L1,L2,L3`; `L6` waits on `L2,L3`). Line 32 says *"Kill/restart lanes with zero productive diffs for 20 minutes"*, but `lane_runner.py` has no `kill` subcommand or 20-min delta tracker. **Fix:** Document explicit dependency edges and add `lane_runner.py kill <name>` (kills process group `SIGTERM`→`SIGKILL`).
3. **CLI arg prompt exposure & leaked FDs (`restart_b0_when_ready.py:31-32`, `launch_post_b0_lanes.py:50,63`, `lane_runner.py:38-49`):** Passing 8–17 KB prompts via `-p <text>` leaks them into `/proc/<pid>/cmdline` and approaches Linux's 128 KiB single-arg limit on large resume prompts; stdout/stderr file objects are never closed in parent. **Fix:** Pipe prompt via `stdin` (`-p` reading stdin or tempfile) and close `out`/`err` after `Popen`.
4. **`prompt_redteam_final.txt` & `integration` vs `devin/core-bootstrap` ambiguity:** `integrate_lane.py:33-36` merges into **`integration`**, never updating `devin/core-bootstrap` (where `b0-green` was tagged), and `git config` sets `remote.origin.tagopt=--no-tags`. `prompt_redteam_final.txt:4` runs `git diff b0-green..HEAD` without specifying `integration`, so if `devin/core-bootstrap` is checked out it reviews an **empty diff**! **Fix:** Change `prompt_redteam_final.txt` to `b0-green..integration` (and document final fast-forward/PR merge back to `devin/core-bootstrap` + explicit tag push policy).
5. **`adopt_prompts_v2.py:10-12` naive check:** Rejects any prompt containing the literal words `CALHACKS_MEGAPLAN` or `working_merge.md` (even inside a *"Do NOT read..."* prohibition). **Fix:** Match only positive-read lines or rely on regex excluding negated sentences, and verify exact `V2` marker + zero `5850c4e` mismatch.

---

## Cross-Matrix Audits

### A. Boundary & Branch Ownership Matrix

| Lane | `launch_post_b0_lanes.py` / `integrate_lane.py` Branch | `LANE_PROMPTS_V2` Branch | `scan_lane_boundaries.py` Defect |
|---|---|---|---|
| `L1` | `lane/L1-auth-connectors` | `lane/L1-auth-connectors` | **P0:** Missing `apps/web/src/app/api/connectors/` (blocks L1!) |
| `L2` | `lane/L2-edge-qr` | `lane/L2-edge-qr` | OK on owned prefixes; untracked-dir bypass still applies |
| `L3` | `lane/L3-engines` | `lane/L3-engines` | **P0:** Includes `apps/web/src/app/api/views/` (L5's!) + `[id]/publish/` bypassed when `links/` untracked |
| `L4` | `lane/L4-sdk-ingest` | `lane/L4-sdk-ingest` | OK on owned prefixes; untracked-dir bypass still applies |
| `L5` | `lane/L5-ui` | `lane/L5-ui` | **P0/P1:** Extra `apps/web/src/app/programs/` & `settings/` outside `(app)/` |
| `L6` | `lane/L6-worker-retention` | **`lane/L6-governance-worker`** | **P1:** Branch name mismatch |
| `L7` | `lane/L7-infra-ci` | **`lane/L7-deploy-ci`** | **P1:** Branch name mismatch + **P0:** `startswith` accepts `Dockerfile.bak` / `docker-compose.yml.evil` / `.dockerignore2` |

### B. Environment Variables & DB Bootstrap Matrix

| Requirement (`CANONICAL_SPEC_V2.md` §5.1, §9.5) | `restart_b0_when_ready.py` | `launch_post_b0_lanes.py` | `b0_gate.py` | Status |
|---|---|---|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` validated | No | No | N/A | **P0** |
| `MIGRATOR_DATABASE_URL` non-superuser `migrator` | `postgres:postgres` | `postgres:postgres` | Missing | **P0** |
| `DATABASE_URL` (`app_web`), `WORKER_DATABASE_URL` (`app_worker`) | Yes (hardcoded dev pw) | Yes (per-lane DB, hardcoded dev pw) | Missing | **P0/P1** |
| `DB_POOL_MAX=6`, `WORKER_POOL_MAX=4` | Missing | Missing | Missing | **P0** |
| `BETTER_AUTH_*`, `VAULT_WRAP_*`, `INGEST_HMAC_KEY_B64`, `REGISTRY_SIGNING_PRIVATE_KEY_B64`, `CLICK_REF_*`, `SUBJECT_HMAC_*`, `COOKIE_HMAC_*`, `MESSAGE_HASH_*`, `ERASURE_LEDGER_*`, `EDGE_INGEST_*`, `INCOMPLETE_*` | Missing | Missing | Missing | **P0** |
| `PNPM_STORE_DIR` | Yes (dir empty) | Yes (dir empty) | Missing | **P1** |
| `NODE_OPTIONS`, `VITEST_MAX_WORKERS` | Missing | Missing | Missing | **P1** |
| `WEB_PORT`/`EDGE_PORT`/`WORKER_PORT` isolated | `3000/8780/3100` | `3001..7 / 8781..7 / 3101..7` | N/A | OK |

### C. Merge / Tag / Report Lifecycle Trace

```text
Current broken flow:
  sync_planning_docs.py -> commits docs + AUTO-PUSHES publicly (no secret/PII scan; picks un-audited V3)
  restart_b0_when_ready.py -> reads stale prompt_b0.txt (unless adopted); expects 5850c4e (HEAD=0bc851b)
  b0_gate.py -> NO .gitignore, NO DB env, NO db:migrate/verify:skeleton, scans BEFORE build, commits then checks b0-green
  launch_post_b0_lanes.py -> branches ALL lanes (even Wave 3 L5/L6!) off b0-green; default 3 Opus lanes; no RAM/alive guard
  scan_lane_boundaries.py -> collapses untracked dirs (no -uall), blocks L1 connectors, overlaps L3/L5 views, diffs b0-green
  integrate_lane.py -> NO check-secrets/no-pii/purity, NO post-merge tests, merges into `integration` (leaves devin/core-bootstrap behind)
  prompt_redteam_final.txt -> diffs b0-green..HEAD (empty if devin/core-bootstrap is checked out!)
```

---

## Ordered Fix Checklist (Minimum to Reach Safe GO)

**Before launching B0:**
1. Verify Docker daemon + `waggle-pg` on target host; pre-create `waggle_b0`, `waggle_L1..L7` and cluster-global non-superuser roles (`migrator`, `app_web`, `app_worker`) **once**.
2. Verify `claude 2.1.358` `--effort` flag (`xhigh`/`max` vs `ultracode`) and bind `CLAUDE_CODE_OAUTH_TOKEN` in launcher checks for **both** B0 and Wave 1–3.
3. Run `adopt_prompts_v2.py` (pinned to `V2`, blocking un-audited `V3` auto-pickup) and replace `5850c4e` assertion in `prompt_b0.txt` with `0bc851b` / launch `HEAD`.
4. Fix `preflight_check.py` (`False`, V2 artifacts, `deployment-model.md > 500`, negated-ref regex, PG DB/role & token checks).
5. Remove auto `git push` from `sync_planning_docs.py` (gate pushes on `check-secrets.sh` + `check-no-pii.sh`).
6. Patch `b0_gate.py`: pre-check branch/tag/`.gitignore`, inject `waggle_b0` + §9.5 env + `PNPM_STORE_DIR`, run `db:migrate` (×2) + `verify:skeleton`, re-run hygiene scripts **after** build/test, stream logs with `killpg` timeout.

**Before launching Wave 1–3:**
7. Fix `scan_lane_boundaries.py`: `-z -uall`, exact file match, add `L1` `api/connectors/`, remove `L3` `api/views/`, tighten `L5`, accept `--base <base_sha>`, fix cron regex, remove 500 KB skip, lock `BOOTSTRAP_REPORT.md` to B0 only, add V2 anti-pattern checks.
8. Patch `launch_post_b0_lanes.py`: default `--lanes L1,L3`, `--base-ref`, `--prompt-file`, `--model`/`--effort` override for `L7`, `MemAvailable >= 3 GiB` + alive-PID + `NODE_OPTIONS`/`VITEST_MAX_WORKERS` guards, `lanes.lock` (`'a+'`) + per-spawn atomic `lanes.json`, stdin prompt, full §9.5 env injection (non-superuser `migrator`), align `L6`/`L7` branch names.
9. Patch `integrate_lane.py`: verify clean `REPO` / no `MERGE_HEAD` / zero unauthorized lane commits, pass `--base <base_sha>` to scanner, run hygiene scripts before commit, surface `CONTRACT_CHANGE_REQUEST.md`, run serialized post-merge `db:migrate` + verification.
10. Patch `lane_runner.py` (shared locked `lanes.json`, zombie check, untracked `git_progress`, `MemAvailable`/429/auth checkpointing, `kill` subcommand) and update `prompt_redteam_final.txt` to diff `b0-green..integration`.
