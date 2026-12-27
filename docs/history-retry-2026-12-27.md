# Retry history without losing the current session

The read deadline added on December 26 released a blocked workspace, but guests
still had to reload to recover history. The page could show both "Device history
is unavailable" and "No saved sessions yet." Reloading could discard an unsaved
recording or review draft. The account refresh also shared save-error state,
allowing a successful read to clear an unrelated save warning.

Past sessions now exposes one Refresh history / Retry history action for guests
and signed-in users. A pending read shows a loading status and disables repeated
refreshes. The empty-history message appears only after a complete successful
history load. Warnings sit beside the retry action and have their own state;
refresh does not clear a recording or review save warning.

Refreshing combines fetched rows with available rows for the current account,
deduplicates IDs and keeps the current in-memory session's metadata. It does not
reset the selected session, playback, incident feed or review drafts. Failed
saved-agent fetches also retain previously available agents. Scope checks and
effect cancellation prevent superseded loads from applying to another account.
The existing account-change handler still clears the previous owner's data.

## Verification

- All 134 web unit tests, ESLint, TypeScript and the production build pass locally.
  Existing partial-history tests also assert separate history/job completeness.
- The extended native IndexedDB lock check verifies a truthful empty state after
  a successful empty read, no empty claim during loading or failure, timeout
  recovery through Retry history without reloading, and no late history after
  lock release. A further injected list-read failure retains the selected
  incident, one history row and an unsaved review note through a fresh retry.
- The existing blocked-write and healthy-storage replay checks now refresh the
  list with a selected recording. Playback and events remain available; the
  blocked-write save warning remains visible after a successful history read.
- The four history-order cases continue to check newer selection, stale errors,
  new live session and current read failure. A fifth case holds a list-read
  callback, starts a new live session, then releases the older list result. The
  new session remains listed and the real pose model reaches analysis normally.
- All three browser scripts passed in Chromium 153.0.8010.12 with no page errors.
- Desktop 1400 px and mobile 390 px warning/retry screenshots were inspected.
  The action and warning fit without horizontal overflow. The controls use
  native buttons, a status message, an alert and `aria-busy`; actual assistive
  technology announcements have not been manually verified.

Run against a local production build:

```powershell
$env:ARTAE_TEST_URL='http://127.0.0.1:3350/live'
node scripts/check-storage-read-timeout.cjs
node scripts/check-storage-failure-replay.cjs
node scripts/check-history-load-order.cjs
```

Results and screenshots are written under the corresponding ignored `artifacts/`
directories. These existing scripts already run in Web quality CI. Test fixtures
use disposable browser contexts and block account/production API requests.

The preceding read-deadline commit `f5b07ead91958b0600093f21bfc90f95706ac2c5`
passed [Web quality](https://github.com/Wasseem10/artae-vision/actions/runs/51980028785)
and [Browser API quality](https://github.com/Wasseem10/artae-vision/actions/runs/51980028735).
Those runs validate that preceding commit, not this follow-up.

## Limits and next priority

This checks controlled Chromium failure/recovery, not authenticated account
switching in production, disk durability or detector accuracy. Available rows
are retained conservatively during refresh; external deletions may remain listed
until a page reload. Review drafts and recordings that never saved still require
the page to remain open. Retry does not repair browser storage or recover data
that was never saved.

No detector, landing page, database schema or safety claim changed. Independent
human reviews and adjudication, then untouched multi-person and longer negative
footage, remain necessary for a defensible accuracy improvement.
