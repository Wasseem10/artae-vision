# Fall detection: prototype to supervised pilot

Status: September 29, 2026. The [pilot protocol](fall-pilot-plan.md) has the
operational gates; this page tracks the next engineering decisions and schedule.

## What works today

December 27 workflow follow-up: [history retry](history-retry-2026-12-27.md)
gives guests and signed-in users an explicit retry without resetting the current
recording or review draft. Loading/unavailable history no longer claims there
are no saved sessions, and read recovery does not clear separate save warnings.

December 26 reliability follow-up: [browser history read deadlines](storage-read-timeout-2026-12-26.md)
prevent a queued device-history request from keeping the workspace loading
indefinitely. A cross-tab lock check verifies recovery, ignored late results and
history restoration on reload. Detector accuracy and deployment are unchanged.

December 25 verification follow-up: [browser setup download budget](browser-ci-download-budget-2026-12-25.md)
addresses a hosted dependency-install timeout that prevented browser checks from
running. Setup remains bounded, required tests remain mandatory, and the failed
run is not treated as application or accuracy validation.

December 24 reliability follow-up: [browser write deadlines](storage-write-timeout-2026-12-24.md)
bound unconfirmed session/recording transactions after database setup. A queued
review can recover without losing its draft; the error distinguishes missing
confirmation from proven rollback. Held-lock and background-save checks pass.
This does not change detector accuracy or deploy the pending PR.

December 23 evidence follow-up: [invalid recording timing](invalid-evidence-timing-2026-12-23.md)
can no longer supply incident playback or account-coverage claims. Reports omit
invalid intervals with an explanation instead of substituting zero timestamps.
Stored footage remains intact; synthetic regression results do not establish
recording-clock or detector accuracy.

December 20 evidence follow-up: [post-load playback recovery](playback-rebuffering-2026-12-20.md)
adds bounded buffering and seeking waits after evidence has opened. Ordinary
pauses do not time out; retry retains review notes and the incident offset.
The controlled media-state checks do not establish network or detector accuracy.

December 16 evidence follow-up: [timestamp display](evidence-time-display-2026-12-16.md)
retains fractional seconds in footage labels and incident times, so a short
recording no longer appears to have zero duration merely because its endpoints
fall within one second. These are approximate session offsets, not verified
frame timestamps. Detection and recorded evidence are unchanged.

December 10 reliability follow-up: [camera signal loss](camera-signal-loss-2026-12-10.md)
now stops a session when an input video track is muted or disabled, even if its
video clock advances. Cleanup retains available results and requires an explicit
fresh start; an unmute cannot resume old fall history. This is demo reliability,
not improved detector accuracy or validation of hardware interruptions.

December 7 reliability follow-up: [camera startup](camera-startup-2026-12-07.md)
now times out unanswered permission requests after 30 seconds, cancels the wait
on Stop and releases streams delivered after cancellation or timeout. A late
grant cannot replace a newer session's camera. This is a demo recovery change;
independent labels and longer multi-person/negative footage still gate accuracy.

November 27 reliability follow-up: [browser-storage connection setup](storage-open-timeout-2026-11-27.md)
now fails after 15 seconds instead of leaving a review stuck saving indefinitely.
Late connections are closed, drafts remain available for retry, and the browser
regression verifies that a late callback cannot commit the failed review.
This does not bound transactions after setup or change detector accuracy.

November 25 accessibility follow-up: [pose guidance announcements](pose-guidance-announcements-2026-11-25.md)
now separate changing percentages from live camera guidance. A controlled
browser check verifies stable guidance text during metric updates while keeping
incident announcements enabled. Actual screen-reader speech remains untested.

November 23 workflow follow-up: [review without footage](review-without-footage-2026-11-23.md)
lets reviewers acknowledge an incident and save observations when video is
missing or pending. The same dialog explicitly discloses the limitation and
offers footage if it arrives later, retaining the draft. Accuracy is unchanged.

November 22 recording follow-up: [unexpected recorder stops](unexpected-recorder-stop-2026-11-22.md)
now fail visibly without an automatic restart, retain usable final footage and
leave detection running. Unit and controlled native-browser checks cover the
failure and explicit fresh-session recovery; detector accuracy is unchanged.

November 1 review follow-up: the [save-completion fix](review-save-completion-2026-11-01.md)
keeps an incident visibly pending until its review save finishes. A controlled
delay reproduces the premature closed status exposed by the playback CI test.
This improves review-state clarity without changing detector accuracy.

October 29 reliability follow-up: the [evidence playback readiness guard](playback-frame-readiness-2026-10-29.md)
keeps loading bounded until a frame is available and the initial incident seek
has finished. Metadata alone no longer dismisses loading. Controlled failure
and retry checks preserve review notes; detector accuracy remains unchanged.

October 28 reliability follow-up: the [hidden-tab guard](hidden-tab-recovery-2026-10-28.md)
ends startup or monitoring when the document becomes hidden, retains available
evidence, and requires an explicit fresh start. Three controlled browser cases
cover loading, a staged sample, and a synthetic camera. This is a lifecycle fix,
not improved detector accuracy or a guarantee of background monitoring.

October 23 reliability follow-up: the [video-source guard](video-source-reliability-2026-10-23.md)
stops a frozen input after 15 seconds without media-clock progress and handles
ended camera tracks explicitly. Local browser checks preserve existing evidence
and recover through a fresh session. This does not improve detector accuracy;
reviewed person labels and independent multi-person validation remain required.

`/live` runs pose inference in the browser, creates a possible-fall incident on
the staged sample, records playable evidence, and supports local human review.
The fall/sitting smoke test passes with the API unavailable. The current rule
is reproducible on [UR Fall](urfall-browser-benchmark.md) and a second
[subject-labeled source](gmdcsa24-browser-validation.md).

This is a working **workflow prototype**. The UR Fall reserved result was
2/20 fall clips detected with 1/30 daily-activity clips alerted. It is not a
dependable monitoring detector. The browser also needs an open active tab;
the installed-camera path is a separate system that has not inherited these
browser results.

The first person-separated [GMDCSA-24 check](gmdcsa24-browser-validation.md)
is also complete. The frozen pose-window candidate caught 24/38 falls and
alerted on 2/42 activities, versus 17/38 and 1/42 for the current rule. It
missed 14 falls and increased activity alerts, so it was **not promoted**.
The [failure audit](fall-failure-audit.md) breaks out bed-related misses and
records why threshold replay on rounded traces is only exploratory.

A third, independently sourced [CAUCAFall check](caucafall-independent-result.md)
is now complete. The current live rule caught 17/50 staged falls and alerted
on 0/50 daily-activity clips; the expanded-training pose-window candidate
caught only 3/50. Its failure rules out promotion. The activity footage
lasted about 8.6 minutes, far too little to estimate a field false-alert rate.

The subsequent [five-source audit](fall-cross-source-v4.md) confirmed that
misses are not explained by low pose visibility alone. A multi-source pose
classifier still failed on a held-out source, so it was not promoted. The
existing pose-window model supplies only device-local review suggestions;
the conservative temporal rule remains the automatic alert path. The five
source collections total 525 short clips, with about 0.49 hours of negative
video across four collections. Longer negative exposure and a new independent
test source remain necessary.

The [multi-person browser regression](caucafall-multiperson-regression.md)
now preserves the one-pose fall rule for the primary observation while tracking
additional people separately. On the already examined CAUCAFall clips, it
matched 20/50 staged falls versus 17/50 before, but alerted on 1/50 activity
clips versus 0/50 before. Side-by-side video smoke tests exercise both fall
positions and a sitting negative. This is a development result, not a fresh
multi-person validation; the next detector gate needs labeled footage with
more than one person and longer non-fall exposure.

A first-look [real multi-person source check](mpfdd-first-look-result.md) now
shows why that gate matters. On the 28 accessible MPFDD clips, both the
original and fused alert paths detected only 2/22 fall clips and alerted on
0/6 daily-activity clips. The additional tracks did not add a successful
fall clip; the activity footage lasted just 63 seconds. Improve person
observation and track continuity before changing alert thresholds or making
multi-person performance claims.

The follow-up [chair and shared-room accuracy check](chair-and-shared-room-accuracy-check.md)
added repeatable people-free chair regressions (zero poses across 124 static
and panned frames with the live model). On the already examined MPFDD clips,
neither a larger pose model nor a person-detector-plus-cropped-pose experiment
improved the 2/22 fall-clip result. Keep the current live detector while
collecting person-level labels and longer room-specific negative footage.

## Delivery sequence

| Gate | Concrete deliverable | Rough time after the prior gate |
| --- | --- | --- |
| 1. Independent detector check | Two earlier candidates received independent checks; the third multi-source experiment was development-only and failed its held-out-source stress test. Use the examined cases for development and find another untouched source with longer negative footage for the next frozen test. | More detector work is required; estimate several engineering days for another candidate, with data acquisition able to extend this. |
| 2. Always-on supervised prototype | Run the selected detector on one approved camera host without a browser tab. Verify startup, shutdown, reconnection, outage/restart recovery, playable evidence, and actual recipient receipt/acknowledgment. | About 1–2 engineering weeks if the host, camera, and notification route are available. |
| 3. Shadow pilot | Obtain written consent, fixed camera placement, named primary/backup reviewers, data and retention decisions, then measure scheduled versus analyzed hours and every candidate while existing care procedures remain primary. | Setup and observation take weeks; timing depends on participant/site access and actual monitored hours. |
| 4. Assisted or unattended use | Require the pilot's predeclared event recall, false-alert workload, delivery, evidence, uptime, and privacy gates. Review all failures and intended-use obligations. | No credible calendar date until field evidence passes those gates. |

These are planning estimates, not performance promises. For example, the pilot
plan's illustrative 300 analyzed camera-hours would take 150 days at one
two-hour session per day before accounting for missed sessions; extending hours
or adding consented cameras changes that schedule. Real accidental falls are
rare, so elapsed time alone does not establish fall sensitivity.

## Portfolio milestone

A resume-ready engineering case study does not require claiming an unattended
product. It should show a working demo, the architecture, a reproducible
cross-source comparison, a failure analysis, and a clear description of what
was and was not validated. Gate 1's result is recorded, so package those
artifacts with a short demo walkthrough and a concise resume bullet now. Do not present a
staged-clip score as field or medical accuracy.

Offline detector work can continue now. Gate 2 will need a chosen always-on
host and camera. Gate 3 will additionally need a consenting pilot site and
named reviewers; those decisions can be made after the independent benchmark.
