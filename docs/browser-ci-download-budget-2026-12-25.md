# Allow bounded time for slow browser dependency downloads

[Web quality run 51723133866](https://github.com/Wasseem10/artae-vision/actions/runs/51723133866)
failed during browser setup at commit `a0978be80`, not during the new storage-write
regression. Type generation, typecheck, lint, all 128 unit tests and the production
build passed. The browser verification step was skipped after setup failed; it
must not be counted as passing for that run.

The installer log shows Ubuntu package downloads still progressing, including
fonts and media libraries, before Actions reported the three-minute setup
timeout. This differs from an application assertion failure. The diagnostic log
was retained by the existing failure-artifact step.

The browser-dependency step now has six minutes. The overall job ceiling moves
from 17 to 20 minutes to preserve the existing 11-minute browser-test allocation
and time for the other checks and failure diagnostics. These are maximum budgets,
not deliberate delays. The pinned Ubuntu runner, Playwright version, install
command, Bash pipefail behavior, logging, required tests and failure handling
are unchanged. No automatic retry loop or optional test is introduced.

## Verification and limits

The edited workflow parses and passes `git diff --check`. A new hosted run is
required to verify installation and the full browser suite; its result is linked
in PR #17. No UI changes require new screenshots, and the previous local storage
and review regression results remain documented in the
[write-timeout report](storage-write-timeout-2026-12-24.md).

A passing rerun demonstrates that those checks executed on that runner. It cannot
prove that every slow mirror will finish within six minutes or that the extra
budget alone caused recovery. Longer outages still fail and retain setup logs
when the runner remains available. No detector, labels, production resources or
deployment changed. Independent reviews and longer multi-person/hard-negative
footage remain the accuracy gate.
