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

Two more pages describe the device rather than the candidate:

- `v5` is the CT page built from released 5.29.5, as a baseline. The
  verifier holds it to the same CT window and label positions, but not to
  6.0 behavior: 5.29.5 blends the fill more lightly, keeps the brush preview
  in the labelmap, and cannot reject a preview that an undo brought back.
- `probe` draws one quad in five vertex buffer layouts with WebGL 2 alone.
  It shows whether the device reads the last vertex of an interleaved buffer
  as zeros (the Galaxy S24 with Exynos does), and whether the padding that
  Cornerstone adds to vertex buffers avoids it.

Both are advisory: the verifier reports them and never fails a run on them.

## Local run

From the repository root, install the workspace dependencies with the
pinned pnpm version. Use a virtual environment for Python. The 5.29.5
baseline is optional: without `LEGACY_DIR` the build skips it. Install it
as the workflow does, in a folder with no `node_modules` above it: a parent
`node_modules` can supply a package that the workflow's install lacks.

```sh
python3 -m venv /tmp/cs3d-ct
/tmp/cs3d-ct/bin/pip install pydicom==3.0.2 numpy==2.2.6
/tmp/cs3d-ct/bin/python scripts/ci/mobile/ct/prepare.py /tmp/cs3d-input mobile-dist
npm install --prefix /tmp/cs3d-5 --ignore-scripts --legacy-peer-deps \
  @cornerstonejs/core@5.29.5 @cornerstonejs/tools@5.29.5 \
  @cornerstonejs/metadata@5.29.5 @cornerstonejs/utils@5.29.5 \
  @kitware/vtk.js@36.4.1 d3-array@3.2.4 d3-interpolate@3.0.1 gl-matrix@3.4.3 \
  @dcmjs-org/core@1.1.1 @dcmjs-org/legacy@1.1.1 events@3.3.0
LEGACY_DIR=/tmp/cs3d-5 node scripts/ci/mobile/build.mjs
node --test scripts/ci/mobile/*.test.mjs
pnpm exec playwright install chromium --only-shell
node scripts/ci/mobile/desktop.mjs mobile-dist captures/phone 2.625 2
node scripts/ci/mobile/desktop.mjs mobile-dist captures/tablet 2 4
node scripts/ci/mobile/verify.mjs mobile-dist captures/*/*
```

`desktop.mjs` runs every page that the build contains unless you name
cases. Use a fresh output directory for each run. With a dedicated booted
simulator or Android emulator, pass its UDID or emulator serial to
`simulator.mjs`. The Android runner uses Playwright with Chrome and forwards
only the loopback test port. See [the ephemeral Android setup](android.sh)
for Chrome's first-run flags. Set `CS_TABLET=1` for four panes. Phones use
two. Case names are `synthetic auto canvas 2d 3d v5 probe`.

```sh
node scripts/ci/mobile/simulator.mjs "$UDID" mobile-dist captures/iphone probe synthetic auto canvas
node scripts/ci/mobile/verify.mjs mobile-dist captures/iphone/*
```

Each case saves a report and exact PNG frames. The report records the
requested mode, actual source and overlay render plans, browser, GPU, pixel
ratio and elapsed time. A case that ends without a report lists the
requests that the build could not serve. A page that fails while it loads,
before its own reporter starts (a script that does not load, an exception
while its modules run, or a rejected promise), sends that error as its
report at once, so the case ends in seconds instead of at its timeout: the
build puts [the startup reporter](startup.js) inline in every page. The
verifier fails such a case before it reads any frame; the probe and `v5`
stay advisory. The GPU ledger counts resources
known to Cornerstone. It cannot measure all driver allocations or predict
operating system kills.
The independent verifier compares the reference CT window, label geometry
and colors, unchanged panes and the brush footprint. It fails a frame that
does not match the expected picture: a flat gray CT, for example, fails the
CT window check. `REPLAY_PILOT=1` reads historical CT capture directories
without writing metrics or requiring the extra frames added here. With
`GITHUB_STEP_SUMMARY` set, it writes a table of the results there.

## CI setup

Keep these jobs advisory. [Mobile rendering](../../../.github/workflows/mobile-smoke.yml)
checks relevant PRs in Chromium with phone and tablet layouts.

[Physical mobile rendering](../../../.github/workflows/mobile-devices.yml)
runs only when a maintainer requests it. It builds the candidate, the 5.29.5
baseline and the probe in a job without secrets. The baseline has a step of
its own (`build.mjs <dir> --baseline`): when released 5.29.5 does not install
or build, the run reports the baseline as unavailable and the phones run the
6.0 pages without it. Its device job runs them on
real phones on BrowserStack and uses the `mobile-smoke-pilot` environment,
which holds `BROWSERSTACK_USERNAME` and `BROWSERSTACK_ACCESS_KEY`. Keep them
in that environment only. The environment's deployment branch rules must
allow `refs/pull/*/merge` for label and review requests, and the default
branch for comment and manual requests. The labels `run mobile smoke` and
`run mobile all` must exist in the repository. With required reviewers on the
environment, each device job waits for approval. Verify the [Local binary](https://www.browserstack.com/docs/local-testing/binary-params)
checksum against the approved binary before changing its pinned digest.
The tunnel permits only the HTTP test server on `bs-local.com:39625`.
Keep `--force-local` off because it overrides the `--only` restriction.

The `all` suite also runs Safari on iPhone 16 and iPad Pro 11-inch (M5)
simulators and Chrome on an Android 36 emulator. They do not draw with a
phone's GPU, so these jobs are advisory: a failure shows on the job but
does not fail the run. The simulators use the newest installed iOS runtime
unless `CS3D_IOS_VERSION` names one (for example `26-2`). The Android
emulator draws WebGL with SwiftShader. Verify its renderer before accepting
results.

## Request a device run

A user with repository write access requests a run on a pull request from
this repository. There are two suites:

- `smoke` runs the probe, automatic rendering, the synthetic checks and
  the 5.29.5 baseline on iPhone 16, Pixel 9 and Galaxy S24.
- `all` runs the same plus explicit 2D, 3D and Canvas rendering on those
  phones and on iPad Pro, Galaxy M32 and Pixel 6, and the simulators and
  the emulator.

Request one in any of these ways:

- **Label:** add the label `run mobile smoke` or `run mobile all` to the
  pull request. The run removes the label when it starts, so adding it
  again requests another run. Users with triage access can add labels too,
  so the run checks write access.
- **Review:** submit a review, for example with **Comment**, whose body is
  only `/run mobile smoke` or `/run mobile all`. The author must be an
  owner, member or collaborator of the repository and have write access.
- **Comment:** post the same command alone as a new comment on the PR's
  **Conversation** tab. GitHub runs comment workflows only from the
  [default branch](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#issue_comment),
  so this works once the workflow is there. Edits and inline review
  comments do not start runs.
- **Run workflow** on the default branch, with the PR number and the full
  SHA of its head. It refuses a SHA that no longer matches the PR head.

A label and a review [run the workflow file of the pull request](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request),
so they work from any branch of this repository, and they test the head
that the pull request had when the label or the review was added. A later
push does not change what that run tests. A comment requests the latest PR
head when the revision job reads it, so a push between the comment and
that lookup changes which commit the job builds. GitHub gives no secrets to
a pull request from a fork, and the workflow skips such requests. GitHub
starts no run for a label while the pull request has a merge conflict.

Open **Actions → Physical mobile rendering** and find the PR number.
If the device job waits for approval, check the pinned commit in its name
first. The job verifies the requester's access and the open PR again
before it uses the devices.

The PR builds in a separate job without device credentials. No job of the
workflow can use the Actions cache (`cache-mode: none`), so the PR's code
cannot write cache entries that other workflows restore. The device job
installs nothing and serves the build as static files, one session at a
time. Its runner comes from the commit of the workflow file: the default
branch for a comment, the pull request itself for a label or a review. A
last job checks the frames against the expected pictures and writes a table
of the results to the run's summary. Keep these [trust boundaries](https://docs.github.com/en/actions/reference/security/secure-use)
when changing the workflow.

Confirm the actual GPU in each report before closing a hardware-specific
finding. Missing capacity and timeouts have separate statuses. The
comparison job scores completed captures even if a later device failed.
Download the frames and metrics within three days.
