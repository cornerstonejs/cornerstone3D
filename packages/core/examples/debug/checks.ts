/**
 * Every check of the debug page, in the order it runs: from what cannot
 * harm the page (reading facts) to what can (large GPU allocations, a lost
 * context, downloads of real series). PolySeg comes late: its first use
 * loads and compiles a large module, which takes long on a phone. The
 * full-body CT comes after it, so that a tab the browser stops there leaves
 * every other result in. A check whose estimate no longer fits in the time
 * left is skipped and says so; the memory check always runs, last. The
 * estimates, in the report's catalog, are for a mid-range phone.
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
import {
  BUDGET_MS,
  CATALOG,
  GROUPS,
  HEAVY_BUDGET_MS,
} from './shared/reportFormat';
import type { Check, RunOptions } from './types';
import {
  checkExtensions,
  checkShaderPrecision,
  checkWebGlContexts,
  checkWebGlLimits,
} from './webglChecks';

// The time of a run, and each check's estimate, are of the report's
// catalog: the docs site's function checks a skip for time against them.
export { BUDGET_MS, GROUPS, HEAVY_BUDGET_MS };

/** How long each check of the report's list may take, and how it runs. */
const RUNS: Record<string, Pick<Check, 'timeoutMs' | 'run'>> = {
  'device.browser': { timeoutMs: 5000, run: checkBrowser },
  'device.screen': { timeoutMs: 3000, run: checkScreen },
  'device.isolation': {
    timeoutMs: 3000,
    run: checkIsolationAndPage,
  },
  'js.wasm': { timeoutMs: 4000, run: checkWasm },
  'js.workers': { timeoutMs: 15000, run: checkWorkers },
  'js.apis': { timeoutMs: 12000, run: checkBrowserApis },
  'webgl.contexts': {
    timeoutMs: 8000,
    run: checkWebGlContexts,
  },
  'webgl.limits': { timeoutMs: 5000, run: checkWebGlLimits },
  'webgl.precision': {
    timeoutMs: 4000,
    run: checkShaderPrecision,
  },
  'webgl.extensions': {
    timeoutMs: 6000,
    run: checkExtensions,
  },
  'textures.2d': { timeoutMs: 12000, run: checkTextures2d },
  'textures.3d': { timeoutMs: 12000, run: checkTextures3d },
  'textures.targets': {
    timeoutMs: 10000,
    run: checkRenderTargets,
  },
  'quirks.lastVertex': {
    timeoutMs: 6000,
    run: checkLastVertex,
  },
  'quirks.shaderMath': {
    timeoutMs: 5000,
    run: checkShaderMath,
  },
  'quirks.nanInf': { timeoutMs: 5000, run: checkNanInf },
  'quirks.fragCoord': { timeoutMs: 6000, run: checkFragCoord },
  'quirks.discard': {
    timeoutMs: 5000,
    run: checkDerivativesAfterDiscard,
  },
  'quirks.unpack': {
    timeoutMs: 6000,
    run: checkUnpackAlignment,
  },
  'quirks.floatTextures': {
    timeoutMs: 6000,
    run: checkFloatTextures,
  },
  webgpu: { timeoutMs: 15000, run: checkWebGpu },
  'cs.init': { timeoutMs: 25000, run: checkCornerstoneInit },
  'cs.selfTest': { timeoutMs: 25000, run: checkSelfTest },
  'cs.planar': { timeoutMs: 25000, run: checkPlanarDraw },
  'cs.reformat': { timeoutMs: 20000, run: checkReformat },
  'cs.mip': { timeoutMs: 20000, run: checkSlabMip },
  'cs.labelmap': { timeoutMs: 25000, run: checkLabelmap },
  'cs.fusion': { timeoutMs: 20000, run: checkFusion },
  'cs.volume3d': { timeoutMs: 25000, run: checkVolume3d },
  'bench.draw': { timeoutMs: 40000, run: checkDrawSpeed },
  'bench.reslice': { timeoutMs: 15000, run: checkReslicer },
  'bench.upload': { timeoutMs: 15000, run: checkUploadSpeed },
  'decode.reference': {
    timeoutMs: 25000,
    run: checkReferenceImage,
  },
  'decode.jpeg': {
    timeoutMs: 40000,
    run: decodeCheck('jpeg'),
  },
  'decode.jpegls': {
    timeoutMs: 30000,
    run: decodeCheck('jpegls'),
  },
  'decode.j2k': { timeoutMs: 30000, run: decodeCheck('j2k') },
  'decode.htj2k': {
    timeoutMs: 25000,
    run: decodeCheck('htj2k'),
  },
  'decode.rle': { timeoutMs: 20000, run: decodeCheck('rle') },
  'decode.deflate': {
    timeoutMs: 25000,
    run: decodeCheck('deflate'),
  },
  'decode.jpegxl': {
    timeoutMs: 25000,
    run: decodeCheck('jpegxl'),
  },
  'bench.decode': { timeoutMs: 40000, run: checkDecodeSpeed },
  'decode.others': {
    timeoutMs: 40000,
    run: decodeCheck('others'),
  },
  'textures.size3d': {
    timeoutMs: 40000,
    run: (context) => checkVolumeTextureSizes(context),
  },
  'quirks.contextLoss': {
    timeoutMs: 12000,
    run: checkRawContextLoss,
  },
  'cs.contextLoss': {
    timeoutMs: 30000,
    run: checkCornerstoneContextLoss,
  },
  'cs.scenario.wholeBodyCtMpr': {
    timeoutMs: 180000,
    run: scenarioCheck('wholeBodyCtMpr'),
  },
  'cs.scenario.wholeBodyPetMpr': {
    timeoutMs: 90000,
    run: scenarioCheck('wholeBodyPetMpr'),
  },
  'cs.scenario.wholeBodyPetMip': {
    timeoutMs: 90000,
    run: scenarioCheck('wholeBodyPetMip'),
  },
  'cs.scenario.wholeBodyFusionMpr': {
    timeoutMs: 180000,
    run: scenarioCheck('wholeBodyFusionMpr'),
  },
  'cs.scenario.tmtv': {
    timeoutMs: 300000,
    run: scenarioCheck('tmtv'),
  },
  'cs.surface': { timeoutMs: 90000, run: checkSurface },
  'cs.scenario.thinCtMpr': {
    timeoutMs: 900000,
    run: scenarioCheck('thinCtMpr'),
  },
  memory: { timeoutMs: 20000, run: checkMemory },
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
