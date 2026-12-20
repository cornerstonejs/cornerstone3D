/**
 * Every check of the debug page, in the order it runs: from what cannot
 * harm the page (reading facts) to what can (large GPU allocations, a lost
 * context, downloads of real series). PolySeg comes late: its first use
 * loads and compiles a large module, which takes long on a phone. The
 * full-body CT comes after it, so that a tab the browser stops there leaves
 * every other result in. A check whose estimate no longer fits in the time
 * left is skipped and says so; the memory check always runs, last. The
 * estimates are for a mid-range phone.
 */
import {
  checkCornerstoneContextLoss,
  checkCornerstoneInit,
  checkDrawSpeed,
  checkFusion,
  checkLabelmap,
  checkPlanarDraw,
  checkReformat,
  checkReslicer,
  checkSelfTest,
  checkSlabMip,
  checkSurface,
  checkVolume3d,
  scenarioCheck,
} from './cornerstoneChecks';
import {
  checkDecodeSpeed,
  checkReferenceImage,
  decodeCheck,
} from './decodeChecks';
import {
  checkBrowser,
  checkBrowserApis,
  checkIsolationAndPage,
  checkNetworkAndStorage,
  checkScreen,
  checkWasm,
  checkWebGpu,
  checkWorkers,
} from './deviceChecks';
import { checkMemory } from './memoryChecks';
import {
  checkDerivativesAfterDiscard,
  checkFloatTextures,
  checkFragCoord,
  checkLastVertex,
  checkNanInf,
  checkRawContextLoss,
  checkShaderMath,
  checkUnpackAlignment,
} from './quirkChecks';
import {
  checkRenderTargets,
  checkTextures2d,
  checkTextures3d,
  checkUploadSpeed,
  checkVolumeTextureSizes,
} from './textureChecks';
import { CATALOG, GROUPS } from './shared/reportFormat';
import type { Check, RunOptions } from './types';
import {
  checkExtensions,
  checkShaderPrecision,
  checkWebGlContexts,
  checkWebGlLimits,
} from './webglChecks';

/** The time of a run without the heavy test, in ms: about two minutes. */
export const BUDGET_MS = 120000;
/**
 * The time the heavy test adds when it is ticked: its estimate, so that it
 * runs whenever the checks before it kept to their time.
 */
export const HEAVY_BUDGET_MS = 120000;

export { GROUPS };

/** How long each check of the report's list takes, and how it runs. */
const RUNS: Record<string, Pick<Check, 'estimateMs' | 'timeoutMs' | 'run'>> = {
  'device.browser': { estimateMs: 500, timeoutMs: 5000, run: checkBrowser },
  'device.screen': { estimateMs: 100, timeoutMs: 3000, run: checkScreen },
  'device.network': {
    estimateMs: 500,
    timeoutMs: 6000,
    run: checkNetworkAndStorage,
  },
  'device.isolation': {
    estimateMs: 50,
    timeoutMs: 3000,
    run: checkIsolationAndPage,
  },
  'js.wasm': { estimateMs: 100, timeoutMs: 4000, run: checkWasm },
  'js.workers': { estimateMs: 1500, timeoutMs: 15000, run: checkWorkers },
  'js.apis': { estimateMs: 1000, timeoutMs: 12000, run: checkBrowserApis },
  'webgl.contexts': {
    estimateMs: 400,
    timeoutMs: 8000,
    run: checkWebGlContexts,
  },
  'webgl.limits': { estimateMs: 150, timeoutMs: 5000, run: checkWebGlLimits },
  'webgl.precision': {
    estimateMs: 100,
    timeoutMs: 4000,
    run: checkShaderPrecision,
  },
  'webgl.extensions': {
    estimateMs: 300,
    timeoutMs: 6000,
    run: checkExtensions,
  },
  'textures.2d': { estimateMs: 1500, timeoutMs: 12000, run: checkTextures2d },
  'textures.3d': { estimateMs: 1000, timeoutMs: 12000, run: checkTextures3d },
  'textures.targets': {
    estimateMs: 800,
    timeoutMs: 10000,
    run: checkRenderTargets,
  },
  'quirks.lastVertex': {
    estimateMs: 300,
    timeoutMs: 6000,
    run: checkLastVertex,
  },
  'quirks.shaderMath': {
    estimateMs: 200,
    timeoutMs: 5000,
    run: checkShaderMath,
  },
  'quirks.nanInf': { estimateMs: 300, timeoutMs: 5000, run: checkNanInf },
  'quirks.fragCoord': { estimateMs: 300, timeoutMs: 6000, run: checkFragCoord },
  'quirks.discard': {
    estimateMs: 200,
    timeoutMs: 5000,
    run: checkDerivativesAfterDiscard,
  },
  'quirks.unpack': {
    estimateMs: 300,
    timeoutMs: 6000,
    run: checkUnpackAlignment,
  },
  'quirks.floatTextures': {
    estimateMs: 300,
    timeoutMs: 6000,
    run: checkFloatTextures,
  },
  webgpu: { estimateMs: 1500, timeoutMs: 15000, run: checkWebGpu },
  'cs.init': { estimateMs: 2500, timeoutMs: 25000, run: checkCornerstoneInit },
  'cs.selfTest': { estimateMs: 2500, timeoutMs: 25000, run: checkSelfTest },
  'cs.planar': { estimateMs: 4000, timeoutMs: 25000, run: checkPlanarDraw },
  'cs.reformat': { estimateMs: 2500, timeoutMs: 20000, run: checkReformat },
  'cs.mip': { estimateMs: 3000, timeoutMs: 20000, run: checkSlabMip },
  'cs.labelmap': { estimateMs: 4000, timeoutMs: 25000, run: checkLabelmap },
  'cs.fusion': { estimateMs: 2500, timeoutMs: 20000, run: checkFusion },
  'cs.volume3d': { estimateMs: 3000, timeoutMs: 25000, run: checkVolume3d },
  'bench.draw': { estimateMs: 5000, timeoutMs: 40000, run: checkDrawSpeed },
  'bench.reslice': { estimateMs: 1500, timeoutMs: 15000, run: checkReslicer },
  'bench.upload': { estimateMs: 1500, timeoutMs: 15000, run: checkUploadSpeed },
  'decode.reference': {
    estimateMs: 2000,
    timeoutMs: 25000,
    run: checkReferenceImage,
  },
  'decode.jpeg': {
    estimateMs: 3000,
    timeoutMs: 40000,
    run: decodeCheck('jpeg'),
  },
  'decode.jpegls': {
    estimateMs: 2000,
    timeoutMs: 30000,
    run: decodeCheck('jpegls'),
  },
  'decode.j2k': { estimateMs: 2500, timeoutMs: 30000, run: decodeCheck('j2k') },
  'decode.htj2k': {
    estimateMs: 1500,
    timeoutMs: 25000,
    run: decodeCheck('htj2k'),
  },
  'decode.rle': { estimateMs: 1000, timeoutMs: 20000, run: decodeCheck('rle') },
  'decode.deflate': {
    estimateMs: 1500,
    timeoutMs: 25000,
    run: decodeCheck('deflate'),
  },
  'decode.jpegxl': {
    estimateMs: 1500,
    timeoutMs: 25000,
    run: decodeCheck('jpegxl'),
  },
  'bench.decode': { estimateMs: 4000, timeoutMs: 40000, run: checkDecodeSpeed },
  'decode.others': {
    estimateMs: 3000,
    timeoutMs: 40000,
    run: decodeCheck('others'),
  },
  'textures.size3d': {
    estimateMs: 5000,
    timeoutMs: 40000,
    run: (context) => checkVolumeTextureSizes(context),
  },
  'quirks.contextLoss': {
    estimateMs: 1500,
    timeoutMs: 12000,
    run: checkRawContextLoss,
  },
  'cs.contextLoss': {
    estimateMs: 4000,
    timeoutMs: 30000,
    run: checkCornerstoneContextLoss,
  },
  'cs.scenario.wholeBodyCtMpr': {
    estimateMs: 30000,
    timeoutMs: 180000,
    run: scenarioCheck('wholeBodyCtMpr'),
  },
  'cs.scenario.wholeBodyPetMpr': {
    estimateMs: 10000,
    timeoutMs: 90000,
    run: scenarioCheck('wholeBodyPetMpr'),
  },
  'cs.scenario.wholeBodyPetMip': {
    estimateMs: 10000,
    timeoutMs: 90000,
    run: scenarioCheck('wholeBodyPetMip'),
  },
  'cs.scenario.wholeBodyFusionMpr': {
    estimateMs: 30000,
    timeoutMs: 180000,
    run: scenarioCheck('wholeBodyFusionMpr'),
  },
  'cs.scenario.tmtv': {
    estimateMs: 45000,
    timeoutMs: 300000,
    run: scenarioCheck('tmtv'),
  },
  'cs.surface': { estimateMs: 15000, timeoutMs: 90000, run: checkSurface },
  'cs.scenario.thinCtMpr': {
    estimateMs: 120000,
    timeoutMs: 900000,
    run: scenarioCheck('thinCtMpr'),
  },
  memory: { estimateMs: 2000, timeoutMs: 20000, run: checkMemory },
};

/** Every check of the debug page, in the order it runs. */
export const CHECKS: Check[] = CATALOG.map((entry) => ({
  ...entry,
  ...RUNS[entry.id],
}));

export function checkById(id: string): Check | undefined {
  return CHECKS.find((check) => check.id === id);
}

/** The checks of a run, in order: a phone leaves out those not for phones. */
export function checksOf(options: RunOptions): Check[] {
  return CHECKS.filter((check) => !(options.phone && check.notOnPhones));
}
