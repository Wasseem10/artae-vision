# Review actual frames before assigning fall labels

December 6, 2026. The [43 decoded videos](ursul-video-audit.md) have no verified
event intervals. A local review packet now makes their full decoded frame
sequences inspectable and keeps proposed annotations separate from evidence.
This is developer evaluation tooling, not a second product workflow.

December 13 follow-up: run the [packet integrity verifier](ursul-review-integrity.md)
before review to check the generated viewer, timeline and image bytes against the
committed build record. This verifies files, not annotations.

## Use the packet

```powershell
# Use the video-audit environment with PyAV 19.0.1 and Pillow installed.
python scripts/build-ursul-review.py artifacts/ursul-video-2026-12-05 artifacts/ursul-review-new
python -m http.server 3357 --bind 127.0.0.1 --directory artifacts/ursul-review-new
```

Open `http://127.0.0.1:3357/index.html`. Serve only this packet directory on
loopback, not the whole repository. The builder uses no network or inference.
It verifies every MP4 against the committed audit before extracting frames and
refuses existing output directories. The viewer is written last, so a failed
extraction leaves no completed-looking review page.

1. Select a numbered clip and inspect all frames with the slider or previous/next
   buttons. Source categories and predictions are not displayed; archive paths
   remain in the provenance manifest. This reduces anchoring but is not a blinded
   study: a reviewer can still inspect the manifest.
2. Record a visible fall, no visible fall, or uncertainty. Record whether the
   action's start/end are visible and the maximum simultaneous person count
   only when reasonably observable. Unknown is distinct from zero people.
3. Optionally mark both interval boundaries using loaded frames. The viewer's
   proposed definition is visible loss of balance through ground/body-support
   contact, with inclusive zero-based indices. Ambiguous boundaries should stay
   unset. This definition still needs reviewer calibration and adjudication;
   it is not an adopted benchmark ground-truth convention.
4. Add notes and export a JSON draft before closing. Drafts live in page memory,
   not automatic browser persistence. Restore a saved draft to continue later.
   A successful restore replaces the current draft; export current work first.

Exports contain the packet ID, every clip's draft and `labelsVerified: false`.
After separate reviews, use the [draft comparison tool](ursul-review-comparison.md)
to expose disagreements and unresolved answers without promoting them to labels.
They never populate a benchmark or certify a reviewer. Import/export validation
rejects another packet, duplicate/missing clips, invalid counts, one-sided or
reversed intervals and out-of-range indices. Changing a label away from fall
clears its interval. Invalid imports retain the current draft. Interval buttons
are disabled while an image loads or fails, and late image loads cannot replace
a newer selection.

## Frame provenance and limits

The build extracts every frame, not sampled screenshots: **2,429 frames across
43 clips**. Each manifest entry includes integer PTS, rational time base, seconds,
frame index and JPEG SHA-256. Original MP4 hashes, the canonical audit digest,
decoder version, builder/template hashes and a canonical packet ID are retained.
The [build record](benchmarks/ursul-review-2026-12-06.json) pins the generated
packet; raw media and the full local frame manifest remain ignored artifacts.

JPEG previews are resized to fit 960 × 540 and are lossy. They preserve source
frame ordering and timestamps, not all original pixels. Frame stepping does not
reproduce action speed; PTS is not a verified capture or sensor clock. The viewer
does not independently authenticate edited packet files. For review, use the
generated artifact matching the build record, and retain the full manifest with
exports. Original footage belongs to Ivan Ursul's
[dataset, version 2](https://doi.org/10.6084/m9.figshare.28596332.v2), declared
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); attribution and the
JPEG transformation are also disclosed in the viewer.

No real action/person annotations were completed in this run. Synthetic browser
test labels are not dataset evidence. The sample remains development-only,
short (~1.9 seconds per clip), and unsuitable for continuous false-alarm claims.
Independent review, disagreements, cross-source overlap and a held-out split
remain unresolved. This tool cannot establish reviewer independence or turn
AI-generated observations into verified labels.

## Verification

```powershell
python -m unittest discover -s tests/benchmarks -p 'test_ursul*.py' -v
node scripts/check-ursul-review.cjs artifacts/ursul-review-new
```

The browser check resolves Playwright from `apps/web`; alternatively set
`ARTAE_PLAYWRIGHT_PATH` to an installed Playwright module directory. The CI job
uses the repository's pinned version, 1.63.0, and synthetic frames only.

Thirty Python tests pass, including four new checks for changed payload bytes,
unsafe/duplicate/missing paths, failed source audits, safe JSON embedding and
canonical digest stability. Browser checks exercise draft export/restore,
six invalid-import cases, delayed/missing/superseded images, interval clearing
and clip-to-clip state. Desktop (1400 px) and mobile (390 px) screenshots of the
real generated packet were inspected; the mobile page has no horizontal overflow.
No landing page, `/live`, detector, production data or deployment changed.

Next: independently review action coverage and proposed boundaries, retain
disagreements, and decide whether these clips support a clip-level development
check. Longer verified negatives and multi-person footage are still required
for the separate continuous-monitoring evaluation.
