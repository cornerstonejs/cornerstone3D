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

export const GROUPS = [
  'Device and browser',
  'JavaScript and WebAssembly',
  'WebGL',
  'Texture formats',
  'Driver quirks',
  'WebGPU',
  'Cornerstone',
  'Decoding',
  'Benchmarks',
  'Memory',
] as const;

const DEVICE = GROUPS[0];
const JS = GROUPS[1];
const WEBGL = GROUPS[2];
const TEXTURES = GROUPS[3];
const QUIRKS = GROUPS[4];
const WEBGPU = GROUPS[5];
const CORNERSTONE = GROUPS[6];
const DECODING = GROUPS[7];
const BENCHMARKS = GROUPS[8];
const MEMORY = GROUPS[9];

export const CHECKS: Check[] = [
  {
    id: 'device.browser',
    group: DEVICE,
    title: 'Browser and OS',
    estimateMs: 500,
    timeoutMs: 5000,
    run: checkBrowser,
  },
  {
    id: 'device.screen',
    group: DEVICE,
    title: 'Screen and input',
    estimateMs: 100,
    timeoutMs: 3000,
    run: checkScreen,
  },
  {
    id: 'device.network',
    group: DEVICE,
    title: 'Network and storage',
    estimateMs: 500,
    timeoutMs: 6000,
    run: checkNetworkAndStorage,
  },
  {
    id: 'device.isolation',
    group: DEVICE,
    title: 'Isolation, shared memory, page state',
    estimateMs: 50,
    timeoutMs: 3000,
    run: checkIsolationAndPage,
  },
  {
    id: 'js.wasm',
    group: JS,
    title: 'WebAssembly features',
    estimateMs: 100,
    timeoutMs: 4000,
    run: checkWasm,
  },
  {
    id: 'js.workers',
    group: JS,
    title: 'Workers and OffscreenCanvas',
    estimateMs: 1500,
    timeoutMs: 15000,
    run: checkWorkers,
  },
  {
    id: 'js.apis',
    group: JS,
    title: 'Browser APIs',
    estimateMs: 1000,
    timeoutMs: 12000,
    run: checkBrowserApis,
  },
  {
    id: 'webgl.contexts',
    group: WEBGL,
    title: 'WebGL and GPU',
    estimateMs: 400,
    timeoutMs: 8000,
    run: checkWebGlContexts,
  },
  {
    id: 'webgl.limits',
    group: WEBGL,
    title: 'WebGL2 limits',
    estimateMs: 150,
    timeoutMs: 5000,
    run: checkWebGlLimits,
  },
  {
    id: 'webgl.precision',
    group: WEBGL,
    title: 'Shader precision',
    estimateMs: 100,
    timeoutMs: 4000,
    run: checkShaderPrecision,
  },
  {
    id: 'webgl.extensions',
    group: WEBGL,
    title: 'WebGL extensions',
    estimateMs: 300,
    timeoutMs: 6000,
    run: checkExtensions,
  },
  {
    id: 'textures.2d',
    group: TEXTURES,
    title: '2D texture formats',
    estimateMs: 1500,
    timeoutMs: 12000,
    run: checkTextures2d,
  },
  {
    id: 'textures.3d',
    group: TEXTURES,
    title: '3D texture formats',
    estimateMs: 1000,
    timeoutMs: 12000,
    run: checkTextures3d,
  },
  {
    id: 'textures.targets',
    group: TEXTURES,
    title: 'Render targets',
    estimateMs: 800,
    timeoutMs: 10000,
    run: checkRenderTargets,
  },
  {
    id: 'quirks.lastVertex',
    group: QUIRKS,
    title: 'Last vertex fetch (Galaxy S24 bug)',
    estimateMs: 300,
    timeoutMs: 6000,
    run: checkLastVertex,
  },
  {
    id: 'quirks.shaderMath',
    group: QUIRKS,
    title: 'Shader float precision',
    estimateMs: 200,
    timeoutMs: 5000,
    run: checkShaderMath,
  },
  {
    id: 'quirks.nanInf',
    group: QUIRKS,
    title: 'NaN, infinity, tiny floats',
    estimateMs: 300,
    timeoutMs: 5000,
    run: checkNanInf,
  },
  {
    id: 'quirks.fragCoord',
    group: QUIRKS,
    title: 'gl_FragCoord precision',
    estimateMs: 300,
    timeoutMs: 6000,
    run: checkFragCoord,
  },
  {
    id: 'quirks.discard',
    group: QUIRKS,
    title: 'Derivatives after discard',
    estimateMs: 200,
    timeoutMs: 5000,
    run: checkDerivativesAfterDiscard,
  },
  {
    id: 'quirks.unpack',
    group: QUIRKS,
    title: 'Odd-width row uploads',
    estimateMs: 300,
    timeoutMs: 6000,
    run: checkUnpackAlignment,
  },
  {
    id: 'quirks.floatTextures',
    group: QUIRKS,
    title: 'Float range and linear filtering',
    estimateMs: 300,
    timeoutMs: 6000,
    run: checkFloatTextures,
  },
  {
    id: 'webgpu',
    group: WEBGPU,
    title: 'WebGPU',
    estimateMs: 1500,
    timeoutMs: 15000,
    run: checkWebGpu,
  },
  {
    id: 'cs.init',
    group: CORNERSTONE,
    title: 'Cornerstone init',
    estimateMs: 2500,
    timeoutMs: 25000,
    run: checkCornerstoneInit,
  },
  {
    id: 'cs.selfTest',
    group: CORNERSTONE,
    title: 'Draw self-test',
    estimateMs: 2500,
    timeoutMs: 25000,
    run: checkSelfTest,
  },
  {
    id: 'cs.planar',
    group: CORNERSTONE,
    title: 'Planar viewport',
    estimateMs: 4000,
    timeoutMs: 25000,
    run: checkPlanarDraw,
  },
  {
    id: 'cs.reformat',
    group: CORNERSTONE,
    title: 'Oblique reformat',
    estimateMs: 2500,
    timeoutMs: 20000,
    run: checkReformat,
  },
  {
    id: 'cs.mip',
    group: CORNERSTONE,
    title: 'Slab and MIP',
    estimateMs: 3000,
    timeoutMs: 20000,
    run: checkSlabMip,
  },
  {
    id: 'cs.labelmap',
    group: CORNERSTONE,
    title: 'Labelmap',
    estimateMs: 4000,
    timeoutMs: 25000,
    run: checkLabelmap,
  },
  {
    id: 'cs.fusion',
    group: CORNERSTONE,
    title: 'Fusion',
    estimateMs: 2500,
    timeoutMs: 20000,
    run: checkFusion,
  },
  {
    id: 'cs.volume3d',
    group: CORNERSTONE,
    title: '3D viewport',
    estimateMs: 3000,
    timeoutMs: 25000,
    run: checkVolume3d,
  },
  {
    id: 'bench.draw',
    group: BENCHMARKS,
    title: 'Scroll and MIP speed',
    estimateMs: 5000,
    timeoutMs: 40000,
    run: checkDrawSpeed,
  },
  {
    id: 'bench.reslice',
    group: BENCHMARKS,
    title: 'Volume reslicer speed',
    estimateMs: 1500,
    timeoutMs: 15000,
    run: checkReslicer,
  },
  {
    id: 'bench.upload',
    group: BENCHMARKS,
    title: 'Texture upload speed',
    estimateMs: 1500,
    timeoutMs: 15000,
    run: checkUploadSpeed,
  },
  {
    id: 'decode.reference',
    group: DECODING,
    title: 'Uncompressed reference',
    estimateMs: 2000,
    timeoutMs: 25000,
    run: checkReferenceImage,
  },
  {
    id: 'decode.jpeg',
    group: DECODING,
    title: 'JPEG: baseline, extended, lossless',
    estimateMs: 3000,
    timeoutMs: 40000,
    run: decodeCheck('jpeg'),
  },
  {
    id: 'decode.jpegls',
    group: DECODING,
    title: 'JPEG-LS',
    estimateMs: 2000,
    timeoutMs: 30000,
    run: decodeCheck('jpegls'),
  },
  {
    id: 'decode.j2k',
    group: DECODING,
    title: 'JPEG 2000',
    estimateMs: 2500,
    timeoutMs: 30000,
    run: decodeCheck('j2k'),
  },
  {
    id: 'decode.htj2k',
    group: DECODING,
    title: 'HTJ2K',
    estimateMs: 1500,
    timeoutMs: 25000,
    run: decodeCheck('htj2k'),
  },
  {
    id: 'decode.rle',
    group: DECODING,
    title: 'RLE',
    estimateMs: 1000,
    timeoutMs: 20000,
    run: decodeCheck('rle'),
  },
  {
    id: 'decode.deflate',
    group: DECODING,
    title: 'Deflate',
    estimateMs: 1500,
    timeoutMs: 25000,
    run: decodeCheck('deflate'),
  },
  {
    id: 'decode.jpegxl',
    group: DECODING,
    title: 'JPEG XL',
    estimateMs: 1500,
    timeoutMs: 25000,
    run: decodeCheck('jpegxl'),
  },
  {
    id: 'bench.decode',
    group: BENCHMARKS,
    title: 'Decode speed',
    estimateMs: 4000,
    timeoutMs: 40000,
    run: checkDecodeSpeed,
  },
  {
    id: 'decode.others',
    group: DECODING,
    title: 'Uncompressed variants and retired JPEG',
    estimateMs: 3000,
    timeoutMs: 40000,
    run: decodeCheck('others'),
  },
  {
    id: 'textures.size3d',
    group: TEXTURES,
    title: '3D texture size limit',
    estimateMs: 5000,
    timeoutMs: 40000,
    run: (context) => checkVolumeTextureSizes(context),
  },
  {
    id: 'quirks.contextLoss',
    group: QUIRKS,
    title: 'WebGL context loss',
    estimateMs: 1500,
    timeoutMs: 12000,
    run: checkRawContextLoss,
  },
  {
    id: 'cs.contextLoss',
    group: CORNERSTONE,
    title: 'Cornerstone context loss',
    estimateMs: 4000,
    timeoutMs: 30000,
    run: checkCornerstoneContextLoss,
  },
  {
    id: 'cs.scenario.wholeBodyCtMpr',
    group: CORNERSTONE,
    title: 'Whole-body CT MPR (49 MB)',
    estimateMs: 30000,
    timeoutMs: 180000,
    run: scenarioCheck('wholeBodyCtMpr'),
  },
  {
    id: 'cs.scenario.wholeBodyPetMpr',
    group: CORNERSTONE,
    title: 'Whole-body PET MPR (3.6 MB)',
    estimateMs: 10000,
    timeoutMs: 90000,
    run: scenarioCheck('wholeBodyPetMpr'),
  },
  {
    id: 'cs.scenario.wholeBodyPetMip',
    group: CORNERSTONE,
    title: 'Whole-body PET MPR + MIP (3.6 MB)',
    estimateMs: 10000,
    timeoutMs: 90000,
    run: scenarioCheck('wholeBodyPetMip'),
  },
  {
    id: 'cs.scenario.wholeBodyFusionMpr',
    group: CORNERSTONE,
    title: 'Whole-body PET/CT fusion (53 MB)',
    estimateMs: 30000,
    timeoutMs: 180000,
    run: scenarioCheck('wholeBodyFusionMpr'),
  },
  {
    id: 'cs.scenario.tmtv',
    group: CORNERSTONE,
    title: 'Whole-body TMTV, 10 panes (53 MB)',
    estimateMs: 45000,
    timeoutMs: 300000,
    notOnPhones: true,
    deviceLimitOnStop: true,
    run: scenarioCheck('tmtv'),
  },
  {
    id: 'cs.surface',
    group: CORNERSTONE,
    title: 'PolySeg 3D surface',
    estimateMs: 15000,
    timeoutMs: 90000,
    run: checkSurface,
  },
  {
    id: 'cs.scenario.thinCtMpr',
    group: CORNERSTONE,
    title: 'Full-body CT MPR, 1,232 slices (~650 MB, heavy)',
    estimateMs: 120000,
    timeoutMs: 900000,
    heavy: true,
    deviceLimitOnStop: true,
    run: scenarioCheck('thinCtMpr'),
  },
  {
    id: 'memory',
    group: MEMORY,
    title: 'Memory and GPU ledger',
    estimateMs: 2000,
    timeoutMs: 20000,
    always: true,
    run: checkMemory,
  },
];

export function checkById(id: string): Check | undefined {
  return CHECKS.find((check) => check.id === id);
}

/** The checks of a run, in order: a phone leaves out those not for phones. */
export function checksOf(options: RunOptions): Check[] {
  return CHECKS.filter((check) => !(options.phone && check.notOnPhones));
}
