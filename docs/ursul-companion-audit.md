# Separate sensor clocks from video event labels

Follow-up: the [December 5 video audit](ursul-video-audit.md) now checks the
43 selected MP4 payloads. The observations below describe the earlier text-only run.

December 3, 2026. The text/CSV files accompanying the previously selected
[43 metadata folders](ursul-metadata-audit.md) were inspected before assigning
an evaluation clock or fall intervals. The sampled files have sensor-data
schemas; they do not supply a table of timed fall events.

## Observed sample

Each selected folder contains one text file and one MP4 entry. A CSV in the
same category's `all_csvs/` directory has the **text file's stem**. This identifies
the files compared below; it does not establish a temporal mapping to the video.

| Observation | Result |
| --- | ---: |
| Selected folders | 43 |
| Text logs inspected | 43 |
| CSV companions inspected | 43 |
| Folders with different MP4 and text filename stems | 30 |
| Tables with an unrecognized schema | 0 |
| Tables with inconsistent row widths | 0 |
| Text logs with repeated timestamp strings | 43 |

The text logs have 14 columns: time, device name, three acceleration axes,
three angular-rate columns, three angle columns, temperature, version and
battery level. The CSVs have five filtered-acceleration columns and no time
column. Neither observed schema contains event start/end or fall-label columns.
There are 20,358 data rows in each format across the sample, with 160–902 rows
per file. These are sensor-table rows, not measured video frames, seconds of
negative exposure or independent events.

The [per-file and pairing record](benchmarks/ursul-companions-2026-12-03.json)
retains exact column names, row counts, width anomalies, repeated time-string
counts, raw-file hashes and all 43 path pairings. It deliberately omits raw device
identifiers and signal values. All pairings retain `temporalAlignmentVerified:
false`, even when filename stems match.

## Implementation and verification

```powershell
python scripts/audit-ursul-companions.py artifacts/ursul-source-verified-2026-11-29 artifacts/ursul-companions-new
python -m unittest discover -s tests/benchmarks -p 'test_ursul*.py' -v
```

The script reuses the frozen metadata-folder sample and checks the cached ZIP
index against the committed hashes. It refuses ambiguous/missing companions
instead of picking a nearby filename. The existing member reader gains an
explicit text/CSV mode capped at 2 MiB compressed and decompressed; its JSON
default remains 16 KiB. Videos and other extensions remain disallowed. Exact
HTTP ranges, local-header checks, bounded decompression, sizes and CRC checks
still apply. Up to four fetches run concurrently, and output directories must
be new. Raw files remain local under generated filenames.

The final run fetched **1,344,046 archive bytes**, including ZIP header material,
and zero video payloads. All 86 files matched their directory CRCs. The report
pins the code and index plus a canonical parsed-JSON digest of the prior sample
manifest (sorted keys, compact separators, UTF-8), so line-ending differences
between checkouts do not change the sample identity. The full archive hash is
still unverified.

All 20 source-audit tests pass locally. Six new cases cover schema recognition,
unknown event-like columns, repeated time strings and malformed row widths,
strict UTF-8 parsing, duplicate headers, ambiguous pairing, differently named
video/text files, the larger opt-in text limit and refusal to read videos.
The earlier member-integrity and metadata tests remain enabled in CI. No UI or
visual layout changed; no new visual check applies.

## Consequence for evaluation

Do not use sensor row indices as video-frame indices, sensor timestamps as video
presentation times, or filename offsets as verified synchronization. Do not
derive ground-truth fall times from acceleration peaks without a separate
validated annotation procedure. The observed fields alone cannot support an
event-window recall claim.

This is a deterministic development sample, not a complete annotation search
or a statistical estimate. Other files, publisher documentation and external
annotations may provide additional information. No action-ID dictionary, video
duration, person count, payload decoding or cross-source overlap was verified.
No evaluation split was frozen and no detector was run or promoted.

Next, obtain/decode selected video payloads and establish permitted label
definitions. If timed annotations remain unavailable, use a clearly labeled
clip-level check or independently annotate event intervals before event-level
evaluation. Multi-person labels and longer verified negative footage remain
separate requirements.
