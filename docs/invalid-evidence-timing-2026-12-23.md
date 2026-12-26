# Reject invalid recording intervals in incident evidence

Saved metadata can outlive the code that created it. IndexedDB also retains
nonfinite numbers. Previously, an infinite-duration clip could match every event
after its start; negative or zero durations could match through the nearby-clip
fallback. A negative event offset could also select nearby footage. Report
generation could select that invalid clip and then substitute zero for invalid
fields, producing contradictory playback and interval metadata.

Incident matching and reports now share interval validation: start must be finite
and nonnegative, duration finite and positive, and the computed end finite and
strictly after the start. Event offsets must be finite and nonnegative. An invalid
interval has no finite gap to an event and cannot supply incident playback.
The account-footage availability message uses the same validated gap calculation.

Reports exclude invalid recording rows and disclose the exclusion. Requested
recording IDs remain visible; an existing invalid record is distinguished from
a genuinely missing ID. Stored footage is not deleted or repaired. The general
segment list remains available for manual inspection; this change controls
incident association and exported timing metadata.

## Verification

Four new regression tests failed on the previous implementation and pass after
the fix. They cover nonfinite starts/durations, negative starts/durations, zero
duration, endpoint overflow, invalid event offsets, a valid clip following an
invalid one, and requested invalid metadata in reports. Existing containing,
fractional-boundary and 250 ms nearby-segment behavior remains covered.

All 122 web unit tests, ESLint, TypeScript and the production build pass locally.
The expanded production-build review browser check passes seven cases with zero
page errors. Its new case restores a synthetic infinite-duration recording marked
account-saved from IndexedDB, verifies there is no incident video or evidence
download, verifies no account-coverage claim, and saves/exports a review with the
invalid-timing disclosure. The other six cases cover valid playback, nearby gaps,
missing footage, history persistence and fractional timestamp display.

Desktop (1400 px) and mobile (390 px) screenshots were inspected; the review
dialog has no horizontal overflow. Artifacts and the exported HTML are in
`artifacts/review-recording-gap/`. Reproduce against a local production server:

```powershell
$env:ARTAE_TEST_URL='http://127.0.0.1:3350/live'
node scripts/check-review-recording-gap.cjs
```

## Limits

These are synthetic metadata regressions, not measurements of recording-clock
accuracy or frame coverage. Finite, internally consistent metadata can still be
wrong. No media is decoded to certify timestamps, no stored records are migrated,
and no detector, landing page or deployment changes. Independent human review and
adjudication, plus longer multi-person and hard-negative footage, still gate
accuracy improvements.
