# Separate pose counts from person coverage

November 17, 2026. `summarize-person-coverage.cjs` converts a packet-matched
review into per-frame diagnostics for the primary stream, raw multi-pose stream,
and their combined observations. This makes missing-person and repeated-person
assignments inspectable without treating raw pose count as person coverage.

**The existing labels are provisional AI hypotheses, not independent ground
truth.** This analysis changes no detector, runs no inference, and supplies no
recall, accuracy, identity score or promotion decision. The tracking candidate
remains rejected. Human review and untouched multi-person footage are still
required before another candidate can pass the accuracy gate.

## Reproduce

From the repository root, create `artifacts` if needed and choose a new output
filename. The CLI refuses to overwrite an existing report or input file.

```powershell
node scripts/experiments/summarize-person-coverage.cjs docs/benchmarks/motion-review-packet-v1.json docs/benchmarks/motion-review-ai-draft-v1.json artifacts/person-coverage-2026-11-17.json
node --test tests/benchmarks/*.test.cjs
```

The packet digest, unique frame/slot identities, review coverage and count/actor
consistency are validated before analysis. Unknown stream names are rejected.
Output preserves the review's parsed-JSON digest and declared provenance, plus
raw-file hashes of the summarizer and both validation dependencies. Declarations
such as `humanAdjudicated: true` never turn the output into verified evidence.
Original review files and the pinned packet/reviewer sources are unchanged.

## Reading the output

Each frame retains its key, clip ID and visible-person count. For each stream:

- `assignedPeople` counts distinct `person-N` labels in that frame only.
- `extraAssignmentsToSamePerson` counts person-labeled observations beyond the
  first assignment to each actor. Primary and multi observations can overlap
  by design. The combined count is not a count of duplicate fused tracks.
- `unresolvedObservations` keeps both `uncertain` and `unreviewed`; neither
  becomes a person or a non-person observation automatically.
- `unrepresentedPeople` gives a conditional minimum and maximum. With visible
  count V, distinct assigned people A and unresolved observations U, these are
  `max(0, V - A - U)` and `V - A`. The minimum allows each unknown observation
  to represent a different, otherwise unassigned person. The maximum allows
  all unknown observations to be duplicates or non-person. These are logical
  bounds given the annotations, not statistical confidence intervals.
- A missing visible count produces `null` bounds, never a zero-person frame.
  No aggregate unique-person count is computed across frames or clips.

## Result on the existing draft

The command processed **21 selected frames, 52 observations and five clips**.
All four uncertain assignments remain unresolved. The table describes the
existing draft's implications; no label was independently verified in this run.

| Clip / selected seconds | Visible-person hypothesis | Primary unrepresented | Raw multi unrepresented | Combined unrepresented |
| --- | --- | --- | --- | --- |
| MPFDD rooftop, 4.9 / 5.0 / 5.1 | 2 | 1 | 1 | 1 |
| MPFDD classroom, 3.3 / 3.4 / 3.5 / 3.8 | 4 | 3 | 2 | 2 |
| MPFDD classroom, 3.9 | 4 | 3 | 3 | 2 |
| MPFDD classroom, 4.0 | 4 | 3 | 2–3 | 1–2 |
| MPFDD classroom, 4.5 / 4.6 / 4.7 | 4 | 3–4 | 3 | 2–3 |
| Lateral, forward and backward demos, three selected frames each | 1 | 0 | 0 | 0 |

At classroom 3.3 and 3.4 seconds, the four combined observations have only two
distinct actor assignments. Within the raw multi stream, three observations
have two actor assignments. At 3.9 seconds, the primary and multi streams each
cover a different actor according to the draft; combining them adds coverage
but still leaves two of four people unrepresented. At 4.0 seconds, the unknown
multi assignment widens the combined range to 1–2 rather than silently becoming
a confirmed missing person or a confirmed detection.

The demo frames illustrate why combined repetition alone is not a failure:
the primary and multi streams both represent the same single person. Inspect
within-stream repeats and unrepresented people separately before proposing
deduplication. Torso-center assignments still cannot prove duplicate skeletons
or furniture false positives. These selected, correlated development frames
cannot establish population performance.

## December 31 frame comparison

Run the command above with a fresh output path. Each frame now includes
`assignedOverlap`, which counts distinct person labels in primary only, both
streams, or multi only. `additionalPeopleFromMulti` bounds how many extra people
multi could contribute beyond primary. The minimum allows each unresolved
primary slot to account for one multi-only person. The maximum allows each
unresolved multi slot to add one distinct person up to the available visible
count. With an unknown count only slot capacity limits the maximum. These
bounds assume the supplied explicit assignments and counts are correct.

The existing provisional draft yielded the following results over 52 observations
on 21 selected frames. Times are packet keys in seconds.

| Clip | Sample times | Additional people per frame |
| --- | --- | --- |
| MPFDD S1 P2 F1 fall 1 | 4.9, 5.0, 5.1 | 0 |
| MPFDD S3 P4 F1 fall 4 | 3.3, 3.4, 3.5, 3.8, 3.9 | 1 |
| Same clip | 4.0 | 1 to 2 |
| Same clip | 4.5, 4.6, 4.7 | 0 to 1 |
| Three staged demos | All nine sampled frames | 0 |

All six frames with a positive lower bound come from one clip. Inspect 3.8 and
3.9 first. The assigned overlap changes from one shared actor to zero while
multi still contributes one additional actor. The unresolved primary assignments
at 4.5 through 4.7 prevent a firm conclusion about additional people there.
These counts cannot determine which individual fell or whether a track switched.

Of 67 JavaScript benchmark tests, 66 passed locally and one was skipped. New cases cover
repeated actors, shared assignments, unresolved slots and visible-count limits.
The change affects offline JSON only. Independent person labels remain pending.

## Which stream changed at 3.9 seconds?

The same reproduction command now emits `streamChanges`. It sorts sampled frames
by decoded time within each clip and compares only named actors assigned in
both adjacent samples. Each record gives the two frame keys, primary presence
and the number of multi assignments before and after. Reordering multi slots
alone produces no change. Missing or uncertain identities cannot bridge a gap.
Multi-frame clips require distinct, finite, nonnegative decoded times.

The provisional draft produces three changes, all in MPFDD S3 P4 F1 fall 4.

| Sample times (s) | Draft actor | Primary present | Multi assignments |
| --- | --- | --- | --- |
| 3.4 to 3.5 | person-4 | No in both | 2 to 1 |
| 3.8 to 3.9 | person-2 | Yes in both | 1 to 0 |
| 4.0 to 4.5 | person-4 | No in both | 1 to 2 |

I checked the 21 bundle images against the pinned manifest and inspected
frame-06.jpg and frame-07.jpg. The foreground person moves right toward the
stool. The primary center moves from normalized (0.389, 0.692) to (0.409, 0.711).
The nearby multi center at (0.387, 0.682) has no corresponding multi observation
in the next sample. The other multi center stays near (0.840, 0.770) by the
seated person on the right. This explains the decrease in overlap under the
draft assignments. It cannot establish track identity or continuous coverage
between samples. The 4.0 to 4.5 comparison spans half a second.

Local JavaScript benchmark results were 68 passed, one skipped and zero failed.
New cases exercise interleaved clips, reordered samples and slots, repeated
assignments, unresolved gaps and invalid clocks. The next review should
independently check the foreground assignment and seated-person duplicates.
No detector ran during this analysis.

## January 2 review of missing actor assignments

The same command now emits `assignmentGaps` beside `streamChanges`. The earlier
comparison required an explicit actor on both sides, so a person losing all
named assignments silently dropped out of the comparison. Each new record gives
the two neighboring sample keys, the actor assigned on just one side, the key
without that assignment and any uncertain or unreviewed slots at that sample.
Empty unresolved slots still allow a scene exit, occlusion or annotation error.
A gap counts a transition between samples. A missing middle sample can generate
two transitions. Equal counts can conceal a change in the people represented.

The provisional draft produced one such transition across 21 frames in five
clips. In MPFDD S3 P4 F1 fall 4, person-2 has the primary assignment at 4.0 s.
At 4.5 s the primary is uncertain and both multi observations are assigned to
person-4. I verified all 21 image hashes and inspected frame-08.jpg and
frame-09.jpg. The foreground person remains visible with the stool overlapping
their body. The 0.5 s gap between samples leaves intervening movements unknown.
The report cannot distinguish a lost track from ambiguous annotation or resolve
the full pose from its center. It provides no new detector score.

The local JavaScript benchmark suite passed 70 tests with one skip and zero
failures. New fixtures cover interleaved clips, unresolved slots on either
side, repeated assignments, equal counts with changed actors and empty frames.
Next, have separate reviewers label the packet blind to these draft conclusions
and compare their assignments before evaluating any tracking change.

## Verification and next step

Seven new regressions exercise repeated-person assignments, stream separation,
uncertainty bounds, null and zero counts, empty observations, complementary
streams, invalid inputs, provisional provenance and CLI overwrite protection.
All **57 JavaScript benchmark tests and seven Python audit tests** pass locally.
The existing comparator tests also pass after sharing its packet validator.
This is an offline JSON/report change; no website or visual layout changed.

Next, use the [independent review workflow](motion-review-comparison.md) to
resolve the person/duplicate hypotheses, then rerun this diagnostic on the
separately retained review. Evaluate any detector change against retained
regressions, untouched multi-person footage and longer hard negatives. The
current MPFDD result remains 2/22 fall clips and 0/6 activity clips, with only
about 63 seconds of negative footage; this report does not improve that result.
