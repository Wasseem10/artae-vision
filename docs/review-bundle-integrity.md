# Verify the local images before person annotation

November 28, 2026. `verify-motion-review-bundle.cjs` checks a copied review
bundle against the repository's frozen packet manifest. This closes a gap
between the builder's original checks and a later reviewer opening local files:
a valid `packet.json` does not by itself establish that its JPEG files or the
packet embedded in `index.html` are still the recorded ones.

## Before opening a bundle

Use a trusted checkout of this repository and keep research media local. From
the repository root, run:

```powershell
node scripts/experiments/verify-motion-review-bundle.cjs artifacts/motion-review-2e93db8 artifacts/review-bundle-check.json
```

Choose a new output filename. A mismatch exits nonzero without writing a success
report. An existing output is never overwritten. If verification fails, obtain
the original bundle again or rebuild it from the pinned sources; do not edit the
manifest to make changed images pass. Recheck after copying or moving files to
another reviewer. The command does not transmit any files or create labels.

## Checks

- Validate the bundle packet's content digest and require it to equal the
  trusted `docs/benchmarks/motion-review-packet-v1.json` packet ID.
- Check every frame's JPEG bytes against its recorded SHA-256 hash. Require
  unique, flat builder-style filenames and regular files; reject traversal,
  external paths, alternate separators, directories and symbolic links.
- Verify that the local review template and validator still match the pinned
  source hashes. Reconstruct the exact HTML from those sources and the trusted
  packet, then compare it with `index.html`. This checks the embedded observation
  data as well as the page code; inspecting the adjacent JSON alone cannot do so.
- Leave the bundle, packet, original labels and pinned source files unchanged.
  Extra files such as exported drafts are ignored; they are not verified labels.

## Observed verification

The existing `motion-review-2e93db8` bundle passed: **21 images, 52 observation
slots, five clips**, packet ID
`0a0e79286bafeb1e027378690219623feb06a7198a565f01fd01b18a58ef320a`.
The [pixel-free verification record](benchmarks/review-bundle-integrity-2026-11-28.json)
records each checked image hash, page hash and verifier source hash. A repeated
CLI run targeting the same report was rejected, and its bytes stayed unchanged.

Eight new regression tests cover swapped/modified images, missing and non-file
assets, rewritten packet digests, unsafe and duplicate names, links, changed
embedded observations/page code, source pins and failure exit/output behavior.
The swapped-image fixture explicitly passes the earlier manifest-only validator
and fails the new byte check. Fixtures contain synthetic bytes, not research
images or invented annotations.

Locally, 64 JavaScript tests and seven Python tests pass. One additional JavaScript
test is skipped because this Windows account cannot create file symlinks; Linux
CI runs that case. The existing pinned-source tests also pass. No website or
review-page layout changes were made, so no new visual check applies.

## Limits and next step

This establishes consistency with a trusted repository manifest, not independent
authentication of source footage. It does not decode JPEGs, prove labels correct,
authenticate a reviewer, establish annotation independence or measure accuracy.
Files can change after verification; preserve the checked bundle. All outputs
keep `labelsVerified`, `adjudicated`, `promoted` and `newInference` false.

Independent reviewers still need to inspect the blank packet and retain separate
exports before comparing annotations. The four uncertain assignments in the AI
draft remain unresolved. No detector is changed or promoted. Untouched multi-person
footage and longer hard negatives remain required after annotation review.
