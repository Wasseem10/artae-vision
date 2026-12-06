# Check actual video payloads before detector evaluation

Follow-up: the [December 6 review packet](ursul-review-packet.md) exposes every
decoded frame for manual annotation drafts; labels remain unverified.

December 5, 2026. The same deterministic development sample used for the
[metadata](ursul-metadata-audit.md) and [sensor companion](ursul-companion-audit.md)
audits now has downloaded, hashed and decoded MP4 payloads. This is data
preparation, not an accuracy benchmark or evidence of field reliability.

## Observations

| Check | Observed result |
| --- | ---: |
| Selected MP4s | 43 (21 ADL paths, 22 Fall paths) |
| Payloads matching ZIP sizes and CRCs | 43 |
| Videos decoded to end with matching declared frame counts | 43 |
| Decoded frames | 2,429 total; 56–57 per clip |
| Missing/non-increasing frame timestamps or flagged corrupt frames | 0 |
| Clips with a nonzero first presentation timestamp | 22 |
| Stream-declared duration | 1.867–1.900 seconds per clip |
| Archive bytes fetched, including member headers | 34,289,481 |

All streams are H.264. The sum of stream-declared durations is approximately
80.974 seconds. This is **not measured negative exposure**: it mixes path
categories and has no independently verified action intervals. Such short
clips cannot establish continuous-monitoring false-alarm rates or long-range
tracking quality. They may also omit the history required by a temporal rule;
inspect action coverage before defining a benchmark.

The filename-warning candidate, `20240917125928.broken.mp4`, decoded all 56
declared frames with increasing timestamps. A local three-frame visual spot
check at indices 0, 28 and 55 showed a person moving from a seated/leaning
position onto a padded mat. That is a limited model-assisted observation, not
independent labeling, a verified event boundary or a reason to dismiss the
filename warning. The report retains the original archive path.

The [per-clip record](benchmarks/ursul-video-2026-12-05.json) includes raw SHA-256,
ZIP CRC, decoder/library versions, dimensions, frame counts, timestamp origins
and delta ranges. Twenty-one first timestamps are zero; 22 are about 32–33 ms.
Preserve the actual clock when comparing future annotations. These checks do
not establish browser timestamp behavior, sensor alignment or capture-time
speed. The full archive checksum remains unverified.

## Reproduction and validation

```powershell
# Separate environment recommended; the recorded run used PyAV 19.0.1.
python -m pip install av==19.0.1
python scripts/audit-ursul-video.py artifacts/ursul-source-verified-2026-11-29 artifacts/ursul-video-new
python -m unittest discover -s tests/benchmarks -p 'test_ursul*.py' -v
```

First obtain the pinned index cache using the [source inventory procedure](ursul-source-inventory.md).
The script reuses the committed 43-folder companion manifest, verifies index
hashes and fetches only those MP4 members. Selection uses no model score or
video appearance. Video reading requires an explicit mode capped at 3 MiB
compressed and decompressed per member; the default JSON limit remains 16 KiB
and the separate text mode remains 2 MiB. Header/name/size/CRC checks and bounded
HTTP ranges remain in force. Existing output directories are never overwritten.
Raw media stays in ignored local artifacts; only the per-clip audit is committed.

PyAV decodes every frame with strict error detection. A timing check requires
nonempty successful decoding, present and increasing frame timestamps, no
flagged corrupt frames, and no disagreement with a positive declared frame
count. An unknown declared count is explicitly null, not proof of completeness;
all 43 observed clips had positive matching counts. Missing timestamps are not
bridged when calculating consecutive deltas. A second local decoder check uses
FFmpeg 7.1 with `-v error -xerror -i <clip> -map 0:v:0 -an -f null -`.
All 43 checks exited zero without error output; the local cross-check record
is `artifacts/ursul-video-2026-12-05/ffmpeg-crosscheck.json`.

All 26 offline tests pass without installing PyAV or fetching data. Six added
tests cover nonzero origins, missing/duplicate/backward timestamps, empty and
partial decodes, corruption, declared-count disagreement, stream ambiguity,
explicit video opt-in and size limits. Decoder fixtures exercise failure
handling; they do not measure real detection performance. No UI changed;
visual inspection was limited to the media spot check described above.

## Remaining blocker and next priority

The sample is development data, not a frozen independent evaluation. No detector
ran and no model was promoted. Human-reviewed action labels, event intervals,
person counts, capture-time interpretation, duplicates/source overlap and
subject-separated evaluation lists remain unresolved. The next useful step is
to review action coverage and timed labels on this now-accessible footage,
then decide whether it supports a clearly labeled clip-level development check.
Obtain longer verified negatives and multi-person footage separately before
making continuous-monitoring or tracking claims.
