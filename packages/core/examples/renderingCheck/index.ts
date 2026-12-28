/**
 * The rendering check: a page that a user opens to find out whether
 * Cornerstone3D draws on their device; its report, one zip file, is what the
 * user sends back. It needs no server: the tests run in a second tab of this
 * same page, and the results come back through the storage of the browser.
 *
 * - `renderingCheck.html`: the check page, with the list of tests.
 * - `renderingCheck.html?scenario=ctMpr&run=...`: one test, run in its tab.
 * - `renderingCheck.html?auto=1&scenarios=ctMpr,petCtFusion`: runs those
 *   tests in this tab without questions and comes back to the list (for CI).
 * - `&cpu=1` on any of them draws with the CPU instead of the GPU, and
 *   `&textureMode=3d` asks for 3D textures, as 5.x drew a reformat.
 */
import { runCheckPage } from './checkPage';
import { runScenarioPage } from './runScenario';
import { getScenario } from './scenarios';
import { addStyles } from './styles';

addStyles();

const params = new URLSearchParams(location.search);
const scenario = getScenario(params.get('scenario') ?? '');

if (scenario) {
  void runScenarioPage(scenario, {
    runId: params.get('run') ?? 'single',
    attempt: params.get('attempt') ?? '0',
    queue: (params.get('queue') ?? '').split(',').filter(Boolean),
    auto: params.get('auto') === '1',
    cpu: params.get('cpu') === '1',
    texture3d: params.get('textureMode') === '3d',
    returnToList: params.get('back') === 'list',
  });
} else {
  void runCheckPage();
}
