# Go-live gates

## Phase 0: external gates

These need real accounts, devices or people, so CI cannot prove them. Record the date, the evidence and who confirmed it outside this repository.

| Gate | Passed when |
|---|---|
| `P0-01` | Platform exports that expire (for example after 90 days) are archived. |
| `P0-02` | The first tenant's origin system was reviewed (sign-in, `Set-Cookie` on 200 and 302, CDN headers, draft saving, schema), and its connector passes all 16 capability checks against the live system. |
| `P0-03` | Cookie and login state survive on real devices: iOS Safari, Android Chrome, common in-app browsers, magic link, OAuth, "open in browser" and `form_post`. |
| `P0-04` | The link hostname is live, and stale pending custom hostnames are removed automatically. |
| `P0-05` | A paused or retired link stops within 60 seconds, and an idle queue causes no operations. |
| `P0-06` | The organization owns the Azure subscription or has a signed agreement. All four accounts have two owners with MFA. The $40 budget and the 100 MB log cap are active, and a test alert arrived. |
| `P0-07` | The live `B1ms` stays at or below 25 connections with the 5-minute worker. The partition job is enabled. A real restore with ledger replay succeeded, and the logs contain no personal data. |
| `P0-08` | The M2 checklist below is complete, and SendGrid's 24-hour retry was observed live. |
| `P0-09` | WAF rules are active, and every expiry date below is in the shared calendar. |

The specification names the range `P0-01` to `P0-09` without defining it. The wording follows the external gates in [the implementation blueprint](../implementation-blueprint.md). That document pairs 04 with 05 and 06 with 09, so the split within these pairs is ours.

## M2: production privacy gate

`privacy_mode = 'M2'` needs all seven (specification section 8, item 7):

- [ ] The privacy policy of the origin is amended.
- [ ] Notice was sent and its waiting period is over, if one is required.
- [ ] `cookie_mode` is set, including visitors outside the US and those who send Global Privacy Control.
- [ ] Opt-out works on the origin.
- [ ] The marketing site shows its cookie notice.
- [ ] The `linkedin_api` canary drill (`TM-SEC-16`) and the erasure drill (`TM-D-01`) passed. A drill that is reported as not implemented has not passed.
- [ ] `privacy_policy_approved_at` and `privacy_policy_version` are recorded on the program.

The database does not enforce the last item, so check it as `app_web`:

```sql
BEGIN;
SELECT set_config('app.org_id', '<org_id>', true);
SELECT slug, privacy_mode, cookie_mode, privacy_policy_version, privacy_policy_approved_at FROM program
WHERE privacy_mode = 'M2' AND (privacy_policy_approved_at IS NULL OR privacy_policy_version IS NULL);
COMMIT;
```

It must return no program.

## Expiry calendar

Put each date into a calendar that both owners see, with a reminder 30 days before.

| What | Expires | If missed |
|---|---|---|
| `GHCR_READ_TOKEN` | at most 1 year | new replicas and every worker run fail to pull the image |
| Azure credits or agreement | per contract | everything on Azure stops; start [azure-exit.md](azure-exit.md) at T-30 d |
| `CLOUDFLARE_API_TOKEN`, R2 token | as created | links cannot be published; clicks are not replayed |
| `GOOGLE_CLIENT_SECRET` | as created | nobody can sign in with Google |
| `verify_until` and `decrypt_until` in the key rings | per key | old links, cookies or secrets stop working |
| Click-ref keys | keep at least 74 days after the last use, 90 by default | valid links are rejected |
| Ledger keys | keep at least 65 days, or backup retention plus 30 | a restore cannot repeat erasures |
| Domain registration | yearly | every printed QR code is dead |
| GitHub schedules | after 60 days without activity in the repository | no new partitions, no drills |

## This repository is public

It stays public. Nothing here depends on it being private.

- No credential, tenant id, account id, storage name, hostname or address, not even in a comment, commit message, issue or screenshot. `check-secrets.sh` and `check-no-pii.sh` run first in CI, but they only find known patterns.
- Examples use `@example.invalid`, `<placeholders>`, and the nil or `01940000-0000-7…` UUIDs.
- Action logs are public too. Do not print environment variables, connection errors or rows.
- Production secrets live in the GitHub environment `db-maintenance`, in Azure and in Cloudflare. A pull request from a fork gets none of them.
- If a secret was pushed, rotate it first. Deleting the commit does not make it secret again.
