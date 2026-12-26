# Recover from buffering after evidence opens

The evidence player previously stopped watching load progress after its first
decoded frame and initial seek. A subsequent `waiting` or `seeking` state could
leave review playback stuck without the application's retry action.

On the previous production build (`8ca74ced24501888b972b6597fc07fd003f88695`),
the controlled post-load waiting fixture still had no application error or retry
button after 16.5 seconds. The revised player now:

- Shows a buffering or seeking status after initial loading completes.
- Starts a 15-second deadline that repeated wait/seek signals cannot extend.
- Shows a playback error and the existing manual retry action if it expires.
  The native player is paused at timeout, preventing a silent automatic resume.
- Clears the pending deadline when a frame becomes available, a seek completes,
  playback resumes or ends, or the user pauses without an outstanding seek.
- Continues to watch a seek while the player is paused. An ordinary pause has
  no timeout. Removing a player clears its timer.

Retry uses the existing replacement-player path: it returns to the incident's
requested offset and retains review drafts. Stored recordings, incident matching,
detector logic and the landing page are unchanged.

## Verification

```powershell
$env:ARTAE_TEST_URL='http://127.0.0.1:3350/live'
node scripts/check-evidence-playback.cjs
```

The production-build browser regression uses real local sample inference and
recording, then checks corrupt bytes, missing media, initial load/seek deadlines,
late errors, draft persistence and review-save ordering. The added cases control
one loaded video's `readyState`, `seeking` and `paused` getters and dispatch
native event types. Native decoding still runs underneath: these are deterministic
media-state simulations, not measurements of bandwidth or OS failures.

Added checks cover a sustained playback wait, a repeated waiting signal eight
seconds into that wait, a stalled paused seek, retry at the original offset,
late signals from the removed player, brief recovery, and an intentional pause
lasting 16.5 seconds without a false error. Desktop (1440 px) and mobile (390 px)
timeout screenshots are generated under `artifacts/evidence-playback/`.

The expanded browser regression passed with zero page errors in local Chrome
159.0.8154.108. Its saved review and note also survived reload. Desktop/mobile
screenshots were inspected; the error and retry action remain readable, with no
horizontal dialog overflow at 390 px. All 118 existing web unit tests, ESLint,
TypeScript and the production build passed.

The broader CI browser step previously took 8 minutes 59 seconds. These cases
add about 47 seconds of deliberate waits, so its deadline increases from 10 to
11 minutes and the overall job from 16 to 17 minutes. Both remain bounded.

## Limits and next priority

This watches media readiness events, not frozen image content or missing events.
Browser suspension can delay timers. Late valid frame events can clear an error
before a manual retry, but the timeout does not automatically resume playback.
Retry cannot repair corrupt bytes, renew an expired account URL or supply an
unsupported codec. Native network interruptions, authenticated media URLs,
Safari/Firefox and assistive-technology announcements remain separate checks.

This is evidence-review reliability work, not increased fall-detection accuracy.
Independent annotation and adjudication of the prepared review packet, plus
longer multi-person and hard-negative footage, remain the accuracy priorities.
