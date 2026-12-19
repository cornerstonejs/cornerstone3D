/**
 * The device check of cornerstonejs.org/debug: about two minutes of checks
 * that ask the user nothing, ending in a Markdown report. The docs site
 * serves this example at `/debug` (a rewrite, so the address stays).
 *
 * - `debug.html`: the page with its start button.
 * - `?auto=1`: starts at once (for CI); `&heavy=1` adds the heavy test.
 * - `?cpu=1`: Cornerstone draws with the CPU, as in the other examples.
 * - `?budget=20`: a run of 20 seconds instead of 120, to see the skips.
 * - `?scenario=ctMpr&run=...`: one scenario of the rendering check, which
 *   the page opens in a frame of its own.
 */
import { addStyles as addRenderingCheckStyles } from '../renderingCheck/styles';
import { runScenarioPage } from '../renderingCheck/runScenario';
import { getScenario } from '../renderingCheck/scenarios';
import { installContextSpy } from './contextSpy';
import { runDebugPage } from './debugPage';
import { addStyles } from './styles';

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
  });
} else {
  addStyles();
  void runDebugPage();
}
