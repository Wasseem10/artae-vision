# Evidence timestamp display

Short recordings previously appeared as `0:00–0:00` because the monitor floored
both endpoints to whole seconds. Stored offsets and durations retained their
fractional values. That label obscured usable short evidence after an interrupted
session and made nearby incidents difficult to distinguish.

The footage buttons, event log and incident-review header now display session
offsets as `minutes:seconds.milliseconds`, rounded to the nearest millisecond.
Rounding the full offset before splitting minutes and seconds handles minute
rollover. The footage section explains that these offsets are approximate.
The live elapsed timer retains its whole-second display.

## Verification

On the local production build, the existing review browser check passed all six
cases with no page errors:

| Fixture | Observed result |
| --- | --- |
| Segment starts 30 ms after event | Nearby-recording warning and exported report agree |
| Segment ends 40 ms before event | Nearby-recording warning and exported report agree |
| Segment contains event | No nearby-recording warning; playback opens |
| No matching recording | Review and note survive reload; report discloses missing evidence |
| Start 0.125 s, duration 0.375 s | Button shows `0:00.125–0:00.500` after history reload; event at 0.25 s shows `0:00.250` |
| Start 59.9996 s, duration 0.5004 s | Button shows `1:00.000–1:00.500` after history reload |

Desktop (1400 px) and mobile (390 px) review screenshots were inspected. The
new timestamp text fits the mobile dialog and segment controls without horizontal
overflow. Artifacts are generated under `artifacts/review-recording-gap/`.
All 118 existing web unit tests, ESLint, TypeScript and the production build pass.
The existing Web quality workflow runs the expanded browser check.

Reproduce with a local production server and:

```powershell
$env:ARTAE_TEST_URL='http://127.0.0.1:3350/live'
node scripts/check-review-recording-gap.cjs
```

## Limits and next priority

These are synthetic interval fixtures with sample-video playback, not measured
frame coverage. Millisecond display precision does not establish timestamp
accuracy, prove that a particular frame was recorded or improve fall detection.
Matching, seeking, stored values and report metadata retain their existing
behavior; report metadata already includes fractional seconds. Offsets that
round to the same millisecond can still share a display value.

No detector or landing-page change, deployment, or model promotion is included.
Independent annotation of the prepared review footage and longer hard-negative,
multi-person recordings remain the accuracy priorities.
