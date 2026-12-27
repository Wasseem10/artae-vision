# Stop monitoring when a camera track cannot supply video

December 10, 2026. A live camera track can be disabled or report itself muted
while the video element's clock still advances. Previously, the monitor checked
ended camera tracks and clock stalls, but kept submitting frames in these cases.
An advancing clock alone is not evidence of an available camera signal.

## Change

Before drawing or submitting the next frame, the monitor now checks each camera
video track for `muted` or `enabled === false`. Either state stops the session
through the existing cleanup path: terminate the worker, stop recording, release
camera/capture tracks, retain available history and display an actionable error.
The user must start a new session after checking the camera. A later unmute does
not resume the old session or carry its temporal fall history across the gap.

This is the **input track's** status, not the video element's audio mute setting.
Silent preview playback still works. Normal sample playback and its buffering
watchdog are unchanged. Detection thresholds, models and alert policy are unchanged.

## Verification

The extended `scripts/check-video-source-health.cjs` runs a real local pose worker
and recorder with Chromium's fake camera. External and API requests are blocked.

- Against the previous production build, both disabled-track and forced-muted
  cases continued for at least five additional analyzed frames while the session
  remained running. Reproduce using `--expect-unprotected-camera`.
- The updated production-build check covers those two cases alongside frozen
  video, brief pause/recovery and camera disconnect. It asserts a visible error,
  stopped frame counts, terminated worker, released input/capture tracks and
  retained event count. A controlled unmute after cleanup does not resume the
  stopped session. Explicitly starting a sitting sample works without reload.
- Disabling a track uses the native writable `enabled` property. The mute case
  overrides the read-only `muted` value on a real synthetic track; it tests the
  application's reaction to that signal, not an actual OS/device interruption.
- All 118 web unit tests, TypeScript, ESLint and the production build pass.
  Desktop and 390px mobile screenshots check the new error presentation; the
  script checks overflow and page errors. No separate unit test mirrors the
  two-property condition; the browser cases exercise the lifecycle behavior.

```powershell
$env:ARTAE_TEST_URL = 'http://127.0.0.1:3350/live'
node scripts/check-video-source-health.cjs
```

Artifacts remain in `artifacts/video-source-health/`; before-change results are
in `camera-signal-before/results.json`. CI retains the full source-health check.
Its browser-step budget increases from nine to ten minutes for two additional
camera/restart cases; the overall job remains bounded at sixteen minutes.

## Limits and next priority

The check runs on the existing drawing timer, so a suspended page or OS can delay
it. Brief track muting also ends the session deliberately; recovery is explicit.
Black or frozen image content without a track-status change or clock stall is
not detected by this change. Controlled Chromium checks do not prove behavior
across all browsers, devices or OS camera-permission systems. Recording timestamp
coverage still does not prove that every event frame was captured.

No landing-page or `/live` layout changes, deployment, account data changes or
accuracy claims are included. Independent label review, untouched multi-person
footage and longer verified negative exposure remain the accuracy priorities.
