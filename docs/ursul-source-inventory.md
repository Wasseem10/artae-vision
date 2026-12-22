# A concrete next-source inventory before detector evaluation

November 29, 2026. The earlier data plan left the Ursul archive unexamined because
a full transfer was slow. The public ZIP supports byte-range requests, so its
index can now be audited without fetching its video payloads. This is a data
preparation result, **not an accuracy result or a frozen evaluation split**.

## Source and observed contents

The [publisher metadata](https://api.figshare.com/v2/articles/28596332) identifies
version 2, DOI `10.6084/m9.figshare.28596332.v2`, a 2,529,520,868-byte
`VideoDataset.zip`, and CC BY 4.0. Its description advertises 999 falls and
1,017 activities. The API title says Video-Based, despite the older Sensor-Based
URL slug and sensor-related tags. These declarations are not a verification of
the contained footage.

The [observed index record](benchmarks/ursul-source-inventory-2026-11-29.json)
shows why importing every `.mp4` as an independent labeled example would be wrong:

| Index observation | Count |
| --- | ---: |
| All ZIP directory entries, including folders/resource forks | 22,397 |
| MP4 entries after excluding `__MACOSX/` resource forks | 2,017 |
| Subject/location/activity video paths | 2,014 |
| Such paths under `ADL` | 1,017 |
| Such paths under `Fall` | 997 |
| Source subject IDs / location IDs | 29 / 5 |
| Other MP4 entries, excluded from the subject-clip inventory | 3 |

The three exclusions are `VideoDataset/timelapse.mp4`,
`VideoDataset/Fall/timelapse_20x.mp4` and
`VideoDataset/Fall/timelapse_20x_v2.mp4`. Their names indicate compilations;
their contents were not decoded. Two sit in the Fall folder, explaining the
difference between its 999 MP4 entries and 997 subject-grouped paths.

One subject-grouped filename is `20240917125928.broken.mp4` under subject 14.
It stays visible as a review candidate, not silently discarded or called
decodable. Each of the 2,014 subject-grouped paths has a sibling `metadata.json`
entry. Those JSON contents and any event annotations have **not** been inspected.
No repeated recording-name IDs were found; this is not a content-duplicate check.

Eight subject IDs have only ADL paths, eight have only Fall paths, and 13 have
both. Per-subject counts are retained in the record. A subject-separated split
must account for this class imbalance; grouping by filenames at random could
put the same subject in development and evaluation. Source subject IDs do not
prove identity, consent, or separation from earlier collections.

## Reproduce the bounded index check

```powershell
python scripts/inventory-ursul-source.py artifacts/ursul-new-inventory
python -m unittest discover -s tests/benchmarks -p 'test_ursul_inventory.py' -v
```

Use a new output directory. The script checks the published version, file ID,
size, URL and declared MD5 against fixed source pins. It requires exact HTTP 206
byte ranges and refuses an unexpected full-archive response before reading its
body. It accepts this archive's single-disk, non-ZIP64, comment-free layout and
bounds the central directory to 4 MiB. Unsupported layouts fail for review.

The successful run fetched **2,941,807 archive bytes**: the 22-byte end record
and central directory. Publisher metadata is a separate small request. Artifacts
retain the raw index/end bytes, publisher metadata, all 2,014 candidate paths and
a summary. The committed summary records source/index/script hashes and explicit
`fullArchiveHashVerified: false`, `videoPayloadsFetched: 0`,
`annotationContentsInspected: false`, `newInference: false` and `promoted: false`.
ZIP CRCs describe declared entries; they do not verify unfetched video bytes.

Seven offline tests cover exact range handling, refusal to consume a full
response, truncated/oversized responses, invalid ZIP layouts, resource forks,
compilations, underscore-style recording IDs, suspect filenames, class counts,
repeated IDs and output preservation. CI runs the same tests without network or
media downloads. No application UI changed; no visual check applies.

## Next gate

December 2 follow-up: a [43-file companion-metadata sample](ursul-metadata-audit.md)
matches the path identifiers but contains no timed-event fields. This advances
metadata inspection only; other annotation formats and actual videos remain
unexamined. The November 29 record below is retained as the earlier inventory.

1. Inspect companion metadata and annotation semantics before choosing clips.
   Do not infer timed events from the Fall folder or count every ADL second as
   independently verified negative exposure.
2. Obtain and hash selected payloads, decode every frame, inspect the `.broken`
   candidate and verify duration, timebase, person count and label completeness.
   Check content duplication and overlap with previously examined sources.
3. Freeze subject-separated development/evaluation lists before running a model;
   report the per-subject class distribution and retain exact source hashes.
   Reserve fresh evaluation footage from threshold selection.
4. Evaluate a frozen candidate against retained regressions and this independently
   sourced footage only after these checks. This index alone establishes neither
   long continuous negatives nor multi-person test coverage.

For longer untrimmed footage, the [SAFER-Activities dataset card](https://huggingface.co/datasets/SAFER-Activities/SAFER-Activities)
still requires login and acceptance of its access conditions. It advertises
timed annotations and official subject/view splits, but also warns of blacked-out
unannotated gaps. Those gaps cannot automatically count as negative exposure.
Its published license is CC BY-NC-SA 4.0. No access conditions were accepted,
files fetched, or account settings changed in this run.

The live detector remains unchanged. Independent person annotations for the
existing multi-person failures and longer verified negative footage remain
necessary; this source inventory does not satisfy those gates.
