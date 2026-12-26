# Phase 2.2 release pipeline: rulings and deferred items

Recorded while building the plan natively (2026-12-25/26). Final review: opus, whole branch — no Critical; 3 Important + 1 re-graded Minor fixed test-first (commit 44e8ebf).

## Rulings

- T6 enqueuePatchJobs stub → T9 replaces body; expireDrafts(store, now) in T6, called per org by T9 worker via patch_due_orgs — consistent (T6 signature takes store,now; T9 will call it inside an org-scoped tx: Ruling: expireDrafts takes (tx, store, now) and is org-scoped — needed because RLS hides other orgs — cost: none).
- Ruling: Task 1 (emulator boot check) runs after Task 9, not first — spec §6.8.8 says it doesn't block; keeps the Mac free for server tests — cost if wrong: patch-method finding arrives later.
- Task 2: Ruling: S3_* local defaults live in infra/.env.example (setup-env.sh copies/appends them) instead of new script logic reading s3-config.json — the same local-only secret is already committed there; simpler — cost: none.
- Task 2: Ruling: BlobStore provided directly in AppModule (deps.store) like DB/MAILER, no StorageModule — matches existing pattern — cost: none.
- Task 2: Ruling: S3 client uses requestChecksumCalculation WHEN_REQUIRED — SDK default signs an empty-body CRC32 into presigned PUTs, which SeaweedFS refuses — cost: none.
- Task 3: Ruling: ota_app gets DELETE on all 7 new tables (plan said 3) — db-guard requires full CRUD on every non-append-only table — cost: none (RLS still applies).
- Task 3: Ruling: added unique (id, org_id) on channels (migration 0005, placed before the FKs) so deployments can use a composite FK — same pattern as apps — cost: none.
- Task 3: Ruling: buildWorld seeds one row per release table as ota_owner (seedReleaseRows) so the isolation snapshot covers them; Task 10 may switch to API-made rows — cost: none.
- Task 5: Ruling: native-v1 asset entries are {path, sha256, size, url} like launchAsset (spec named only launchAsset's fields + url) — the engine in build 5 reads this shape — cost: build 5 adjusts if it wants more fields.
- Task 5: Ruling: Expo assets compared as a multiset of (hash, key, contentType, url); fileExtension is not checked — Expo's manifest carries no path, extension is cosmetic — cost: none.
- Task 6: Ruling: commit's keyId is the app key's keyId name (e.g. "main"), not its public id — it's what the customer's CLI and Expo's signature header use — cost: CLI build adjusts naming if wrong.
- Task 6: Ruling: validation order is state → stale → key → signatures → description/rollback consistency → blob hashing (cheap checks before streaming storage) — spec lists blobs first, outcome identical — cost: none.
- Task 6: Ruling: a CI token of the same org but another project with an invalid body gets 422 (body validation runs before the project check), 404 with a valid body — reveals nothing beyond its own org — cost: minor info.
- Task 6: Ruling: release routes added to ROUTES now (plan put it in Task 10) so the route-coverage test stays green; world app gets an RSA key "expo" for the commit case — cost: none.
- Task 7: Ruling: redeploying the current release keeps paused and previous; deploying a different release clears paused, rolledBackAt and rollbackSequence — spec says deploy clears rolled_back_at; un-pausing on a new release matches "point the channel at it" — cost: a paused channel resumes on a new deploy.
- Task 7: Ruling: deployment routes added to ROUTES now (with PUT in RouteCase) so route coverage stays green — cost: none.
- Task 9: Ruling: migration is 0007_patch_due_orgs.sql (0006 was taken by Task 3), with definer_select policies on patch_jobs and releases for ota_owner (ota_owner is NOBYPASSRLS, same pattern as 0002) — cost: none.
- Task 9: Ruling: the worker starts from createApp(…, {patchWorker}) which bootstrap passes from PATCH_WORKER (on|off, default on), not a Nest module — tests build apps via createApp without it, and onClose stops the worker before the pool ends — cost: none.
- Task 9: Ruling: the patch_due_orgs test lives in patches.test.ts (it needs release fixtures), not db-definer.test.ts; written after the function, so it pins behaviour rather than driving it — cost: weaker TDD evidence for that one test.
- Task 9: Ruling: two concurrent runOnce → one 'done', the other 'idle' (SKIP LOCKED hides the claimed job) — cost: none.
- Task 10: Ruling: all new routes were already added to ROUTES in Tasks 6–7, so isolation and matrix ran them from then on; Task 10 only updates docs — cost: none.
- Task 10: Ruling: README smoke line says what the person actually did (sign-up, verify, sign-in, org, CLI approve/deny); two-factor steps stay covered by headless runs only — cost: none.
- Task 1: Ruling: swapped the bundle by repacking and re-signing the release APK (plan allowed adb push or rebuild); emulator Medium_Phone API 37 — cost: none.
- Final: Ruling: the body limit is raised for every route, not just commit — Nest's Fastify adapter has no per-route bodyLimit decorator; auth routes stay behind rate limits — cost: larger bodies accepted on other routes.
- Final: Ruling: declined-to-judge items (duplicate JSON keys in signed bytes, Expo rollback not bound to a release, bsdiff memory in the API process, synchronous 200 MB hashing, un-pause on a new deploy) stand — each is a protocol limit, accepted by the spec, or build 7 sizing — cost: revisit at build 3/5/7.

Note: the Task 7 ruling's "clears rollbackSequence" part was overturned by the final review; rollbackSequence is now kept as a high-water mark.

## Fixed after the final review

- staged bytes swapped between hash and copy — commit now copies staging to a server-only verify key, hashes that, copies it to the blob — test "bytes re-PUT to the upload link after hashing never become the verified blob" RED→GREEN, suite 2145/2145
- concurrent commits both passing stale_draft — phase 3 locks the app_sequences row first — test "a commit waits for the app's sequence lock…" RED→GREEN, suite 2145/2145
- a new deploy clearing rollbackSequence — kept as the high-water mark — test "rollback, then a newer release, then the rolled-back release again → 409" RED→GREEN, suite 2145/2145
- (re-graded Minor→Important: a release the spec allows can't commit) Fastify's 1 MiB body limit — bodyLimit 8 MiB — test "a 2000-file release commits…" RED (413)→GREEN, suite 2145/2145

## Deferred minors

- phase 3 doesn't re-check draft status/expiry or key status; a draft expired mid-commit can 500 (NoSuchKey) or commit as expired.
- two concurrent first deploys to one deployment → second gets a 500 (unique violation); use ON CONFLICT or retry.
- worker's bsdiff has no timeout; a hang holds the job lock and stop() waits forever.
- one org's storage error aborts the worker tick for every org; patch_due_orgs has no ORDER BY.
- worker handles one job per 5 s tick (~12/min/instance).
- worker holds a DB transaction open through two S3 downloads and bsdiff.
