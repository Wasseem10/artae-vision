# Compare review drafts before adjudication

The exact-frame viewer exports unverified drafts. Two matching drafts must not
silently become benchmark labels, particularly when both still say unreviewed
or uncertain. `scripts/compare-ursul-reviews.py` now validates and pairs two
exports by clip ID, checks the packet against its committed build record, and
produces a per-clip disagreement report without modifying either draft.

## Use

Two reviewers should inspect the same verified packet separately, without seeing
each other's answers. Export each draft from the viewer. Keep reviewer provenance
and independence records separately; a filename or this tool cannot establish
who did the work. Then run:

```powershell
python scripts/compare-ursul-reviews.py `
  artifacts/ursul-review-verified-2026-12-06 `
  reviewer-left.json reviewer-right.json comparison.json
```

Use a new output filename. The command rejects the same input path twice,
duplicate JSON keys, malformed or mismatched drafts, duplicate/missing clips,
invalid counts and invalid intervals. Each draft is bounded to 1 MB. It checks
all referenced JPEGs and the viewer against the existing committed packet pins.
Neither the frozen viewer nor its build record needs regeneration.

The JSON report includes:

- Both drafts' per-clip answers and notes, ordered by the packet's clip IDs.
- Separate action agreement, disagreement, unresolved and inconsistent counts. Only pairs
  where both answers are `fall` or `nonfall` and neither contradicts its people
  count enter `actionComparable`; two
  uncertain or unreviewed answers never count as an agreement. No accuracy or
  agreement percentage is calculated.
- Per-side `consistencyIssues`: a `fall` answer with `maximumPeople: 0` is
  reported as `fall_with_zero_people`. If either side has this contradiction,
  the pair is `inconsistent`, increments `actionInconsistent` and requires
  adjudication. Neither matching nor differing labels on that pair count as
  comparable actions. All original answers and notes remain intact. Unknown
  people (`null`) are not zero and remain a separate unresolved field.
- Differences in action, coverage, maximum people and interval endpoints.
  Unknown coverage/counts and absent fall intervals remain explicitly unresolved.
  `needsAdjudication` flags these differences or missing fields. A false value
  means only that these fields match, are populated and pass the implemented
  consistency check, not that labels are correct.
- Signed **right minus left** interval differences in frame indices and seconds.
  Seconds use each frame's integer PTS and rational time base, not assumed FPS
  or zero-based video clocks. No tolerance silently resolves a disagreement.
- For two marked falls, `intervalOverlap` gives shared frames, union frames and
  `frameIoU` (shared divided by union). Both endpoints count. For example, frames
  0 through 1 and 1 through 3 share one of four frames (0.25). Disjoint marks
  score zero. Missing marks or other action pairs yield null. Older version 2
  reports omit this field. Frame counts weight each frame equally even when
  presentation durations vary. Use the signed timestamp deltas for timing.
- Draft digests, identical-byte disclosure, packet integrity results, build-record
  digest and comparator digest for traceability.

All outputs retain `labelsVerified: false`, `reviewerIndependenceVerified: false`,
`newInference: false` and `promoted: false`. Identical bytes in separate files
are allowed but disclosed; different bytes also do not prove independent review.
There is no automatic adjudication, benchmark conversion or detector promotion.

Comparison reports now use **schema version 2** because `actionComparison` can
also be `inconsistent`. Draft inputs remain version 1; the frozen viewer and
packet are unchanged. Consumers of comparison reports must handle the new
category explicitly. Inconsistent takes precedence over unresolved when one
draft contradicts itself and the other is unfinished; the unresolved fields
are still listed. The four action counts partition the clips without overlap.

## December 21 consistency regression

A synthetic case with matching `fall`, complete coverage, zero people and
matching marked intervals previously produced one action agreement and
`needsAdjudication: false` for that clip. It now produces zero comparable
actions, one inconsistent pair and `needsAdjudication: true`, preserving the
answers and proposed boundary deltas for review. This is a test-fixture result,
not a change in measured detector accuracy or actual review labels.

Three new regression tests cover matching contradictions, a contradiction on
either side against every other action label, unknown versus zero people,
valid nonfall/zero-person pairs, positive people counts, denominator partitioning
and unchanged input drafts. The full local suite ran 50 tests: 49 passed and the
existing symlink test was skipped for lack of Windows link-creation privilege.
CI runs that case on Linux. No UI or frozen viewer changed; no new visual layout
check applies. This rule catches this explicit contradiction only, not every
possible annotation error or disagreement with the video.

## Verification on December 19, 2026

Nine new synthetic tests cover pairing despite reordered rows, preservation of
notes, unresolved denominators, action/coverage/person disagreements, missing
boundaries, variable-timestamp boundary deltas, schema and interval failures,
duplicate JSON keys, oversized drafts, changed frame bytes, same-path inputs,
exclusive output creation and no report after failed validation. The complete
suite ran 47 tests locally: 46 passed and the existing symlink test was skipped
because this Windows host lacks link-creation privilege. Linux CI includes it.

The CLI was also run against the actual frozen 43-clip/2,429-frame packet with
two **synthetically generated blank drafts**. It verified the packet and returned
0 comparable actions, 0 action agreements and 43 unresolved clips. This checks
wiring and guards against a misleading perfect-agreement result; it is not real
annotation work. The inputs and report remain ignored artifacts under
`artifacts/ursul-comparison-smoke-2026-12-19/`.

```powershell
python -m unittest discover -s tests/benchmarks -p 'test_ursul*.py' -v
```

This is a CLI-only addition. The frozen viewer, landing page and `/live` UI have
no layout changes requiring new visual checks. The existing browser regression
continues in CI.

## December 30 interval checks

Synthetic cases covered identical single frames, touching endpoints, separated
intervals, containment, swapped reviewers and missing marks. The local suite
passed 51 tests with one Windows symlink skip. Running the CLI against the
verified packet with two synthetic blank exports left all 43 clips unresolved
and all overlaps null. Reviewers can now spot disjoint intervals despite matching
action answers. Overlap does not establish that they marked the same person.
Existing adjudication rules still apply to every endpoint difference.

## Remaining gate

No real independently completed review pair is available yet. No accuracy gain
or new benchmark is claimed. Obtain separate human reviews, retain disagreements
and adjudicate them before treating any answers as labels. Even agreed labels
on this short development sample cannot establish held-out performance or
continuous false-alarm rates. Longer verified multi-person and hard-negative
footage remains necessary. Packet verification is point-in-time; preserve the
checked files and report together.
