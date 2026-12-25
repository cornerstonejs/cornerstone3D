---
id: karma-tests
title: Writing Karma Tests
summary: Instructions for writing and running Karma tests for Cornerstone3D rendering and tools, including visual inspection of test results
---

# Writing Karma Tests

Rendering tests compare the pixels on the canvas with a reference image.
Tool tests also check the stored data after a gesture.

### Running Karma Tests Locally

Run `pnpm test:ci` for a single pass in headless Chrome, including the
transfer syntax decoders. To watch a test while developing, use
`./scripts/run-karma.sh --browsers Chrome --no-single-run`.

![renderingTests](../assets/tests.gif)

### Generating HTML Review Reports

Use the repository wrapper to keep screenshots and a report from each run.

```bash
./scripts/run-karma.sh
./scripts/run-karma.sh --cpu
./scripts/run-karma.sh --next
```

The wrapper runs `npx karma start --single-run`, captures the log, and generates timestamped output under `reports/`.

The transfer syntax decode tests (`packages/dicomImageLoader/test/decoders_test.ts`) have their own Karma run, `karma.decoders.conf.js`, because their wasm codecs need longer timeouts than the main suite. The wrapper runs it after the main suite, except with `--cpu` or when `KARMA_GREP`, `KARMA_PACKAGE` or `KARMA_FILES` narrows the run. `pnpm test:ci` runs both too, and `pnpm test:decoders` runs the decoders alone.

Examples:

```bash
reports/legacy-karma/<timestamp>/legacy-karma.log
reports/legacy-karma-<timestamp>/index.html
reports/legacy-cpu-karma/<timestamp>/legacy-cpu-karma.log
```

Supported wrapper flags:

- `--cpu` sets the default rendering backend to Canvas. Tests that compare Canvas with WebGL or inspect vtk.js actors select their required backends explicitly.
- `--next` runs both the default and `--cpu` passes.

Any other arguments are passed directly to `karma start`, so you can keep using normal Karma CLI options:

```bash
./scripts/run-karma.sh --browsers Chrome --no-single-run
./scripts/run-karma.sh --reporters spec
```

Useful environment variables:

- `KARMA_FILES=<file>,<file>` bundles and runs only the named test files.
- `KARMA_GREP="<pattern>"` filters tests by title. All test files are still bundled first.
- `KARMA_PACKAGE=core|tools` loads the selected package's tests.
- `FORCE_CPU_RENDERING=true` sets the same default when running `karma start` directly.

Examples:

```bash
./scripts/run-karma.sh
./scripts/run-karma.sh --cpu
./scripts/run-karma.sh --cpu --browsers Chrome --no-single-run
KARMA_GREP="flip a stack viewport vertically" ./scripts/run-karma.sh --browsers Chrome --no-single-run
KARMA_PACKAGE=core ./scripts/run-karma.sh
```

### Baseline Images

The default and CPU runs share the committed images in
`packages/core/test/groundTruth/` and `packages/tools/test/groundTruth/`.
An existing image in `karma-baselines/cpu/` overrides the shared reference
for its CPU comparison. Missing references fall back to the shared image.
An unreadable file or a mismatch fails the test.

To refresh the committed ground truth, run `node utils/updateGroundTruth.js`.
If a verified difference requires a CPU-specific reference, limit generation
to that test and inspect the result before committing it.

```bash
CREATE_CPU_BASELINES=true KARMA_GREP='specific test name' ./scripts/run-karma.sh --cpu
KARMA_GREP='specific test name' ./scripts/run-karma.sh --cpu
```

Generation only writes missing CPU references. The second run compares the
rendered image against the generated reference. Tests that compare explicit
backends within one suite select those backends themselves.

### Reviewing Image Comparisons

When Karma tests use `compareImages()`, the HTML report includes persisted image artifacts for review.
This now applies to passing and failing image comparisons, not only failures.

For each comparison artifact, the report shows:

- `Expected`
- `Actual`
- `Compare`
- `Diff Mask`

The `Compare` panel overlays expected and actual with a slider, and each tile includes direct open links
so you can inspect the raw generated images in a separate tab.

The HTML report also supports filtering by status, and failed tests are rendered first in the report.

### Running Only One Karma Test Locally

Name the test file with `KARMA_FILES`. Nothing else is bundled, so this is the
fastest way to run a test again and again. Add `KARMA_GREP` for one test in it:

```bash
KARMA_FILES=packages/tools/test/utils_test.js npx karma start --single-run
KARMA_FILES=packages/core/test/a_test.js,packages/core/test/b_test.js npx karma start --single-run
KARMA_FILES=packages/tools/test/utils_test.js KARMA_GREP="Utilities" ./scripts/run-karma.sh
```

Compiled files are kept in `node_modules/.cache/karma-babel`, except in CI. A
changed source or lockfile is compiled again.

Use `KARMA_GREP` alone to look for a test by its title in the whole suite:

```bash
KARMA_GREP="flip a stack viewport vertically" ./scripts/run-karma.sh
KARMA_GREP="flip a stack viewport vertically" ./scripts/run-karma.sh --browsers Chrome --no-single-run
```

For ad hoc debugging, you can also still use Jasmine helpers such as `fdescribe` and `fit`.

### Check RTSTRUCT reconstruction in three views

The optional `contourCutsMprNext_test.js` case loads 2,265 contours from 31
segments on a synthetic CT grid. It checks that three views share one surface
conversion per segment and one set of cuts per segment during image loading.
The console reports worker task counts and when each reconstructed view first
shows a contour. The timings exclude network transfer and DICOM parsing.

The normal test suite makes no request for this fixture. To run the case,
download the public OHIF metadata to the local test cache. Check that its
SHA-256 is `00726fb13640109b2c6c4fc8bde1dc7fc935d9377864d3d3b041923eefadcd25`
before comparing timings with another build.

```sh
mkdir -p node_modules/.cache
curl --fail --compressed --output node_modules/.cache/cs3d-rtstruct.json \
  'https://d14fa38qiwhyfd.cloudfront.net/dicomweb/studies/1.3.6.1.4.1.5962.99.1.2968617883.1314880426.1493322302363.3.0/series/1.3.6.1.4.1.5962.99.1.2968617883.1314880426.1493322302363.268.0/metadata'
shasum -a 256 node_modules/.cache/cs3d-rtstruct.json
CS3D_RT_BENCH=1 KARMA_PACKAGE=tools KARMA_GREP='/projects the OHIF RTSTRUCT/' \
  pnpm exec karma start karma.conf.js --single-run --browsers ChromeHeadlessNoSandbox
```
