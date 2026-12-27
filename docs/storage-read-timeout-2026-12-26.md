# Recover from blocked browser history reads

Follow-up: [December 27 history retry](history-retry-2026-12-27.md) adds in-page
recovery for guests and accounts, preserves the current session and separates
unavailable history from a confirmed empty history. The reload-only guidance
below describes the original deadline change.

The database-open and write deadlines did not cover history reads. A read queued
behind another tab's write transaction could leave the workspace loading and
disable Start indefinitely. Saved-session metadata and recording reads had the
same missing deadline.

These read requests now have a 15-second deadline, including time waiting for a
transaction lock. Timeout rejects the request and attempts to abort its read-only
transaction. Shared recording requests also reject on transaction abort. Timers
and abort listeners are removed when each request settles, and late results
cannot change that result. Callers close their database connections in `finally`.
The helper rejects write transactions so it cannot accidentally cancel a save.

Existing recovery paths now receive the failure: workspace loading shows
"Device history is unavailable" and enables monitoring; opening a saved session
can fall back to account footage where available. Stored sessions, recording
blobs and legacy inline-blob fallback are unchanged. Guest users can close the
blocking tab and reload to try history again.

## Verification

- All 134 web unit tests pass, including six new deadline, abort, cleanup,
  late-result, fresh-request and read-only-guard cases.
- ESLint, TypeScript and the production build pass locally.
- A production-build browser check holds a real IndexedDB write transaction in
  a second tab while `/live` reloads. It verifies that the blocked read times out,
  Start becomes enabled, releasing the lock cannot inject late history, and a
  fresh reload restores the synthetic session and its incident.
- The four existing history-order checks pass: newer history, stale errors,
  a new live session, and a current read error. Superseded results remain ignored.
- Existing storage replay checks pass for blocked writes and healthy storage,
  including retained events, playable/downloadable recordings, loading another
  session from disk and restoring healthy history after reload.
- Chromium 153.0.8010.12 reported no page errors in these checks. Desktop 1400 px
  and mobile 390 px screenshots were inspected; the warning wraps without
  horizontal overflow and Start remains available.

```powershell
$env:ARTAE_TEST_URL='http://127.0.0.1:3350/live'
node scripts/check-storage-read-timeout.cjs
node scripts/check-history-load-order.cjs
node scripts/check-storage-failure-replay.cjs
```

The new check uses synthetic history in a disposable context, blocks external
and account requests, and saves results/screenshots under
`artifacts/storage-read-timeout/`. CI runs it and retains failure artifacts.
The previous successful full browser step took 10 minutes 34 seconds; this new
check intentionally waits for a 15-second deadline. The browser budget increases
from 11 to 12 minutes and the whole job from 20 to 21 minutes, retaining the
separate six-minute dependency-install cap and all required checks.

## Limits and next priority

This is controlled lock contention, not a disk-fault or durability test. Each
read has its own deadline; opening the database and then loading session metadata
and blobs can take multiple deadline windows. Browser suspension can delay timers,
and legitimate slow reads can time out. Account services were unavailable in the
browser check; it does not verify account-copy recovery. The check verifies an
enabled Start action, not inference while storage remains locked.

No detector thresholds, model, schema, landing page, safety claims or deployment
changed. Independent human review/adjudication and longer multi-person and
negative footage remain the priority for measuring and improving fall accuracy.
