# Mobile rendering smoke checks

The bundle runs nine checks from
[pinch zoom](../../../tests/vitest-browser/pinchZoom.browser.test.ts),
[viewport display](../../../tests/vitest-browser/viewportDisplayExample.browser.test.ts)
and [smooth edges](../../../tests/vitest-browser/smoothEdges.browser.test.ts).
The pinch test dispatches two synthetic contacts through the browser event
listeners in one viewport. It does not simulate OS gesture arbitration.
A separate page tests a [public CT and aligned segmentation](ct/SOURCES.md).
It needs no DICOM server. The scripts generate de-identified binary inputs
from the pinned public study and check both SHA-256 hashes. Keep the credits
with screenshots. Do not put patient data or credentials in the bundle.

## Local run

From the repository root, install the workspace dependencies with the
pinned pnpm version. Use a virtual environment for Python.

```sh
python3 -m venv /tmp/cs3d-ct
/tmp/cs3d-ct/bin/pip install pydicom==3.0.2 numpy==2.2.6
/tmp/cs3d-ct/bin/python scripts/ci/mobile/ct/prepare.py /tmp/cs3d-input mobile-dist
node scripts/ci/mobile/build.mjs
node --test scripts/ci/mobile/*.test.mjs
pnpm exec playwright install chromium --only-shell
node scripts/ci/mobile/desktop.mjs mobile-dist captures/phone 2.625 2
node scripts/ci/mobile/desktop.mjs mobile-dist captures/tablet 2 4
node scripts/ci/mobile/verify.mjs mobile-dist captures/*/*
```

Use a fresh output directory for each run. With a dedicated booted simulator
or Android emulator, pass its UDID or emulator serial to `simulator.mjs`.
The Android runner uses Playwright with Chrome and forwards only the loopback
test port. See [the ephemeral Android setup](android.sh) for Chrome's
first-run flags. Set `CS_TABLET=1` for four panes. Phones use two.
Optional case names are `synthetic auto canvas 2d 3d`.

```sh
node scripts/ci/mobile/simulator.mjs "$UDID" mobile-dist captures/iphone synthetic auto canvas
node scripts/ci/mobile/verify.mjs mobile-dist captures/iphone/*
```

Each case saves a report and exact PNG frames. The report records the
requested mode, actual source and overlay render plans, browser, GPU, pixel
ratio and elapsed time. The GPU ledger counts resources known to Cornerstone.
It cannot measure all driver allocations or predict operating system kills.
The independent verifier compares the reference CT window, label geometry
and colors, unchanged panes and the brush footprint. `REPLAY_PILOT=1`
reads historical CT capture directories without writing metrics or
requiring the extra frames added here.

## CI setup

Keep these jobs advisory. [Mobile rendering](../../../.github/workflows/mobile-smoke.yml)
checks relevant PRs in Chromium. Set `MOBILE_EMULATORS=true` only after
checking host support for WebGL 2 and the Android 36 image with Chrome.
Select an installed Xcode simulator runtime with `CS3D_IOS_VERSION`
(default `26-1`). The hosted Android graphics driver differs from the
local macOS host driver. Verify its renderer before accepting results.

[Physical mobile rendering](../../../.github/workflows/mobile-devices.yml)
runs only when a maintainer requests it. Its device job uses the
`mobile-smoke-pilot` environment, which holds `BROWSERSTACK_USERNAME` and
`BROWSERSTACK_ACCESS_KEY`. Keep them in that environment only. Requests run
on the default branch, so the environment's deployment branches must include
it. With required reviewers on the environment, each device job waits for
approval. Verify the [Local binary](https://www.browserstack.com/docs/local-testing/binary-params)
checksum against the approved binary before changing its pinned digest.
The tunnel permits only the HTTP test server on `bs-local.com:39625`.
Keep `--force-local` off because it overrides the `--only` restriction.

## Request a device run

Once the workflow and its scripts are on the [default branch](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#issue_comment),
a user with repository write access can post one command
as a new comment on the PR’s **Conversation** tab. Put it alone in the
comment. Edits and inline review comments do not start runs.

- `/run mobile smoke` runs the smoke checks on iPhone 16, Pixel 9 and
  Galaxy S24 with automatic rendering.
- `/run mobile all` runs the same checks plus explicit 2D, 3D and Canvas
  rendering on those phones and on iPad Pro, Galaxy M32 and Pixel 6.

Both comments request the latest PR head when the revision job reads it.
A push between the comment and that lookup can therefore change which
commit the job builds. For a specific reviewed revision, use **Run workflow**
on the default branch with the PR number and full SHA. The manual phone
run refuses a SHA that no longer matches the PR head.

Open **Actions → Physical mobile rendering** and find the PR number.
If the device job waits for approval, check the pinned commit in its name
first. The job verifies the commenter's access and the open PR head again
before it uses the devices. If the head changed, review the new commit and
post a new command.

The PR builds in a separate job without device credentials. No job of the
workflow can use the Actions cache (`cache-mode: none`), so the PR's code
cannot write cache entries that other workflows restore. The trusted
device job serves static assets and uses one session at a time. A third
job decodes and checks the frames. Keep these [trust boundaries](https://docs.github.com/en/actions/reference/security/secure-use)
when changing the workflow.

Confirm the actual GPU in each report before closing a hardware-specific
finding. Missing capacity and timeouts have
separate statuses. The comparison job scores completed captures even if
a later device failed. Download the frames and metrics within three days.
