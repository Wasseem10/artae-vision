# Companion metadata does not yet supply timed fall labels

December 2, 2026. Following the [archive inventory](ursul-source-inventory.md),
the new `audit-ursul-metadata.py` inspects a deterministic sample of companion
JSON files before video selection or model evaluation. It uses the frozen ZIP
index and reads only the selected metadata members through bounded HTTP ranges.

## Selection and observed result

The sample takes the lexically first clip path in each source subject/category
pair and adds the metadata beside any filename flagged for review. This selects
**43 distinct metadata files**: 42 subject/category pairs plus the file beside
`20240917125928.broken.mp4`. The selection uses neither detector results nor
video appearance, and is not a statistical sample of the whole source.

All 43 objects contain exactly five fields: `subjectId`, `locationId`,
`actionId`, `side` and `attempt`. Each value and its JSON type agrees with the
corresponding folder components. There are **zero path-field disagreements and
zero additional keys**. The [per-file record](benchmarks/ursul-metadata-2026-12-02.json)
retains the path, raw-payload SHA-256, keys, compared values and any disagreements.

These sampled files provide recording identifiers, not fall onset/end times.
They also do not state the number of visible people. Agreement between a folder
and its metadata does not independently verify the action or the subject.
The matching metadata beside the `.broken` filename does not establish that its
video decodes. Other JSON files, text/CSV companions and possible annotation
sources remain unexamined; this is not evidence that the entire archive lacks
timed labels.

## Reproduce and verify

First generate the inventory artifacts as described in the source inventory.
Then use a new output directory:

```powershell
python scripts/audit-ursul-metadata.py artifacts/ursul-source-verified-2026-11-29 artifacts/ursul-metadata-new
python -m unittest discover -s tests/benchmarks -p 'test_ursul*.py' -v
```

The cached central directory and end record must match the committed inventory
hashes and geometry. The reader verifies each local ZIP header, filename,
compression method, declared sizes and final payload CRC. Metadata members are
limited to 16 KiB compressed and decompressed; unsupported/encrypted members,
truncated responses, inconsistent headers and oversized decompression fail.
At most four public HTTP requests run concurrently. No archive paths are
extracted to disk; raw results use generated local filenames.

The final run fetched **7,661 archive bytes**, including headers, names, extra
fields and compressed metadata. It fetched no video payloads and ran no inference.
Raw JSON files stay in the local artifact directory. The committed report pins
the sample reader and range-reader source hashes; the whole archive's published
MD5 remains unverified. CRC agreement is not independent source authentication.

All 14 source-audit tests pass locally. Seven new tests exercise stored/deflated
members, altered headers/names/payloads, size limits and decompression bounds,
truncation, deterministic sample selection, strict field/type comparisons,
unknown fields and output preservation. CI runs both source-audit modules without
network or media downloads. No application UI changed, so no visual check applies.

## Next decision

December 3 follow-up: the [text/CSV companion audit](ursul-companion-audit.md)
finds sensor logs and filtered-acceleration tables in all 43 sampled folders.
They do not supply event intervals, and video/sensor synchronization remains
unverified. The earlier JSON observations above remain unchanged.

Inspect the remaining text/CSV annotation formats and the action-ID definitions.
If no suitable event intervals exist, a separate labeling protocol is needed
before event-window scoring; folder labels alone could support only a clearly
qualified clip-level experiment. Verify selected video payloads and source overlap,
then freeze subject-separated lists before running models. Keep the original
multi-person review and longer negative-exposure requirements as separate gates.
No labels were created, split frozen, model promoted or detector changed here.
