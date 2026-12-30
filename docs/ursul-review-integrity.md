# Verify the files a reviewer actually sees

December 13, 2026. The [frame-review builder](ursul-review-packet.md) checked
source videos and recorded generated-image hashes. The viewer itself did not
authenticate its files after generation. A replaced or missing JPEG could
therefore undermine an otherwise correctly formatted annotation draft.

## Verification command

Before opening or sharing the recorded December 6 review packet:

```powershell
python scripts/verify-ursul-review.py artifacts/ursul-review-verified-2026-12-06 artifacts/ursul-integrity-new.json
```

The standard-library-only verifier uses the **committed December 6 build record**
as its reference. It checks exact manifest bytes, canonical packet identity,
provenance fields, exact viewer bytes, clip/frame order, count/endpoints and
every referenced JPEG's SHA-256. The pinned viewer includes the embedded
timeline, so changing its timestamps or controls also fails verification.
Recalculating a modified local manifest's digest does not replace that reference.

Reads are bounded to 2 MiB per file. Names must be flat generated filenames;
missing files and symbolic links are rejected. A report is written only after
all checks pass, using exclusive creation to preserve existing output. No media
is fetched, decoded again, uploaded or sent through a model. Draft labels are
not read, approved or imported into a benchmark.

The [recorded verification](benchmarks/ursul-review-integrity-2026-12-13.json)
passed for all **43 clips and 2,429 frame files**, including the original
nonzero video-clock origins. It records the trusted build-record digest and
verifier code digest. `labelsVerified`, `newInference` and `promoted` remain
false. This is a provenance check, not detection or annotation accuracy.

## Tests

```powershell
python -m unittest discover -s tests/benchmarks -p 'test_ursul*.py' -v
```

Eight new tests cover intact bytes, changed/missing images, self-consistent
replacement manifests, changed viewer/timestamps, symbolic links, unsafe paths,
bounded reads, existing output preservation and absence of output on failure.
The full local suite ran 38 tests: 37 passed and the symbolic-link case was
skipped because the Windows host lacks link-creation privilege. Linux CI runs
that case as well. These fixtures use synthetic bytes, not action labels.
The existing viewer, builder, images and UI are unchanged, so no new visual
layout check applies; their prior screenshots remain documented in the review
packet report.

## Limits and next priority

The committed record must be trusted. This is a point-in-time file check, not
a signature, filesystem lock or runtime enforcement in the browser. Files can
change after verification; retain the verified artifact and report together.
Extra unreferenced files and exported annotation drafts are not authenticated.
The verifier does not check original MP4s again or determine what the images
depict. It detects byte changes, including benign re-encoding or viewer newline
changes; do not silently update pins to make a mismatch pass. A legitimately
regenerated packet needs a separately reviewed build record.

Independent action/person labels and adjudicated event boundaries are still
missing. Longer verified negative and multi-person footage also remain required.
No detector, landing page, `/live` workflow, deployment or safety claim changed.
