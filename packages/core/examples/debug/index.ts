/**
 * The device check of cornerstonejs.org/debug: about four minutes of checks
 * that ask the user nothing, ending in a Markdown report. The docs site
 * serves this example at `/debug` (a rewrite, so the address stays).
 *
 * - `debug.html`: the page with its start button.
 * - `?auto=1`: starts at once (for CI). The heavy test is in by default;
 *   `&heavy=0` leaves it out, here and before a Start by hand.
 * - `?cpu=1`: Cornerstone draws with the CPU, as in the other examples.
 * - `?budget=20&heavy=0`: a run of 20 seconds instead of 120, to see the
 *   skips (the heavy test adds 120 seconds of its own).
 * - `?scenario=ctMpr&run=...`: one scenario of the rendering check, which
 *   the page opens in a frame of its own.
 */
// First, so it records every console call, also of the library's loggers,
// which keep the console methods they find when they are made. A named import
// that is used: the package declares no side effects, so a bare import of the
// module would be dropped from the build.
import { installPageErrors } from './pageErrors';
import { addStyles as addRenderingCheckStyles } from '../renderingCheck/styles';
import { runScenarioPage } from '../renderingCheck/runScenario';
import { getScenario } from '../renderingCheck/scenarios';
import { installContextSpy } from './contextSpy';
import { runDebugPage } from './debugPage';
import { addStyles } from './styles';

// Installed already when the module loaded; the call keeps the import.
installPageErrors();
// Before any WebGL context exists, so the context loss check finds those of
// the rendering engine it starts.
installContextSpy();

// At /debug the page is served from /live-examples/ under a base address:
// the binaries next to the page are found from that directory.
(window as unknown as { PUBLIC_URL?: string }).PUBLIC_URL = new URL(
  '.',
  document.baseURI
).pathname;

const params = new URLSearchParams(location.search);
const scenario = getScenario(params.get('scenario') ?? '');

if (scenario) {
  addRenderingCheckStyles();
  void runScenarioPage(scenario, {
    runId: params.get('run') ?? 'debug',
    attempt: params.get('attempt') ?? '0',
    queue: [],
    auto: true,
    cpu: params.get('cpu') === '1',
    texture3d: params.get('textureMode') === '3d',
    returnToList: false,
    forDeviceCheck: true,
  });
} else {
  addStyles();
  void runDebugPage();
}
