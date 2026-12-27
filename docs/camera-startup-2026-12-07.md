# Recover from unanswered camera permission

December 7, 2026. The monitor previously awaited `getUserMedia` without a deadline.
If the browser never answered the permission request, the pose worker stayed
allocated and the session remained in startup until the user pressed Stop.

## Change

Camera acquisition now has a 30-second deadline. On expiry, the existing failure
path stops the session and pose worker, shows an actionable camera-permission
message and enables explicit retry or selection of a sample video. Stop, hidden-tab
cleanup and component cleanup cancel the pending wait through the existing stop
function. A cancelled startup cannot later attach video or resume inference.

Browser permission requests cannot be cancelled by this helper. Instead, every
track from a stream delivered after timeout/cancellation is stopped immediately
when the promise resolves. A late rejection is consumed. The abandoned request
cannot replace the stream belonging to a newer session. A timely stream becomes
the caller's responsibility; normal monitoring cleanup continues to stop it.

## Verification

- The previous local production build remained in camera startup after 32 seconds
  with an unanswered permission promise. The new browser regression includes
  `--expect-unbounded` to reproduce that behavior against the old build.
- All 118 web unit tests, TypeScript, ESLint and the production build pass.
  Six new unit cases cover the deadline, cancellation, already-aborted signals,
  timely grants, synchronous/asynchronous denials, late rejection and retry isolation.
- The production-build browser test holds the first camera permission promise.
  It checks the timeout error, terminated worker and enabled restart. A second
  case cancels using Stop. In both cases a fresh synthetic camera starts first;
  the old grant is then released. Its tracks stop while the new camera remains
  live and analyzed-frame counts continue increasing. Final Stop ends the new
  tracks as well.
- Desktop and 390px mobile screenshots check the timeout message and wrapping.
  The script checks for horizontal overflow and browser page errors. No physical
  camera, external API or account is used; pose inference is real and local.

With a local production server running, from the repository root:

```powershell
$env:ARTAE_TEST_URL = 'http://127.0.0.1:3350/live'
node scripts/check-camera-startup.cjs
```

Results and screenshots are retained in `artifacts/camera-startup/after/`;
baseline output is under `before/`. Web CI runs the new check with the existing
workflow suite and uploads these artifacts on failure.

## Limits and next priority

The deadline covers the camera-permission/acquisition promise, not all browser
startup work. A suspended page or OS may delay timers. The native permission
prompt may remain visible after the application stops waiting; an eventual
grant is cleaned up but this does not revoke permission or control browser UI.
Controlled Chromium promises and fake devices do not prove behavior on every
browser, hardware failure or operating-system permission dialog.

No detector, landing page, `/live` layout, notification policy, account data or
deployment changed. This improves demo recovery, not detection accuracy.
Independent labels, longer negative footage and multi-person evaluation remain
the next accuracy gate; the separate source-review work is tracked in PR #23.
