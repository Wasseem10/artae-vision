# Bound unconfirmed browser writes

Follow-up: [December 26 read deadlines](storage-read-timeout-2026-12-26.md) close
the read-only transaction gap described below. The original write results and
limitations remain unchanged.

The database-open deadline did not cover transactions after connection setup.
A review write queued behind another connection's transaction could stay on
"Saving review" indefinitely, disabling the retry action. On the previous
production build (`2b7dba352`), a real held IndexedDB write lock kept the synthetic
review pending after 16.5 seconds without an application error.

Session/recording writes now use a shared transaction-completion helper. It
acknowledges success only on `complete`, rejects on `abort`, and attempts to abort
an unconfirmed transaction after 15 seconds. Synchronous enqueue failures also
abort the transaction; late callbacks cannot change a settled result. The caller
still closes its database connection in `finally`.

The error says the save was **not confirmed**, asks the user to close other Artae
tabs and check history before retrying, and retains the current draft. This
wording matters: abort can fail if a transaction already committed but its
completion callback was delayed. A timeout cannot prove rollback in that case.
No automatic review retry or optimistic completion is introduced.

## Verification

All 128 web unit tests, ESLint, TypeScript and the production build pass locally.
Six added unit cases cover the deadline, late completion/abort callbacks, timely
completion, native abort, explicit retry, partial enqueue failure, a transaction
that can no longer be aborted, and transaction-construction failure. Timers are
cleared on terminal paths.

The new production-build browser check holds a real IndexedDB transaction open
on a separate connection by continuing read requests inside it. It verifies:

- A queued review write shows the unconfirmed-save error and re-enables retry.
- The draft is retained and the UI never claims that the review completed.
- Releasing the lock does not commit the abandoned queued review.
- An explicit fresh retry persists the note and outcome through reload.

This check passed in Chromium 153.0.8010.12 with no page errors. Desktop 1400 px
and mobile 390 px screenshots were inspected; the error, note and retry action
fit without horizontal overflow. The existing review-isolation browser check
also passed both initially open and previously acknowledged cases, including
background recording commits and retained footage, with no page errors.

```powershell
$env:ARTAE_TEST_URL='http://127.0.0.1:3350/live'
node scripts/check-storage-write-timeout.cjs
node scripts/check-review-save-isolation.cjs
```

The new script blocks external/API requests, uses a disposable browser context,
and writes results/screenshots under `artifacts/storage-write-timeout/`. Web CI
runs it alongside the existing connection-setup and workflow checks. The
existing 11-minute browser-step and 17-minute job deadlines remain unchanged.

## Limits and next priority

This is controlled transaction contention, not a disk-fault, crash or durability
test. Slow legitimate writes can also reach the deadline, and browser suspension
can delay the timer. An already-committed write cannot be rolled back by this
helper; check history when confirmation was lost. Read-only transactions are
not bounded by this change. Drafts remain memory-only until confirmed and can
be lost if the page is closed before retrying. No database schema, account API,
detector, landing page or deployment changed.

Independent human annotation/adjudication and longer multi-person and negative
footage still gate accuracy improvements. This change improves demo recovery,
not measured fall detection.
