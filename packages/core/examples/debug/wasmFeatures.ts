/**
 * WebAssembly features, each detected by validating the smallest module that
 * uses it: a browser without the feature finds the module invalid. Nothing is
 * instantiated, so the check needs no permission and no memory.
 */
const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
/** Type section: one function type with no parameters and no results. */
const VOID_TYPE = [0x01, 0x04, 0x01, 0x60, 0x00, 0x00];
/** Function section: one function of type 0. */
const ONE_FUNCTION = [0x03, 0x02, 0x01, 0x00];
const V128_ZERO = [0xfd, 0x0c, ...new Array(16).fill(0)];

/** A code section with one body: no locals, the instructions, `end`. */
function code(instructions: number[]): number[] {
  const body = [0x00, ...instructions, 0x0b];

  return [0x0a, body.length + 2, 0x01, body.length, ...body];
}

/** A type section with one function type of no parameters and these results. */
function resultType(...results: number[]): number[] {
  const type = [0x60, 0x00, results.length, ...results];

  return [0x01, type.length + 1, 0x01, ...type];
}

export type WasmFeature = {
  name: string;
  /** What Cornerstone or its codecs use it for, if anything. */
  use?: string;
  bytes: number[];
};

/**
 * The features the codecs and the volume reslicer use. The check adds shared
 * memory and streaming compilation, which it tries directly.
 */
export const WASM_FEATURES: WasmFeature[] = [
  {
    name: 'SIMD (128-bit)',
    use: 'volume reslicer and codecs',
    bytes: [
      ...HEADER,
      ...resultType(0x7b),
      ...ONE_FUNCTION,
      ...code([...V128_ZERO]),
    ],
  },
  {
    name: 'Threads (shared memory and atomics)',
    use: 'multi-threaded codecs, needs isolation',
    bytes: [
      ...HEADER,
      ...VOID_TYPE,
      ...ONE_FUNCTION,
      // A shared memory of one page.
      0x05,
      0x04,
      0x01,
      0x03,
      0x01,
      0x01,
      // i32.atomic.load of address 0, dropped.
      ...code([0x41, 0x00, 0xfe, 0x10, 0x02, 0x00, 0x1a]),
    ],
  },
];

/** Whether this browser validates the module of a feature. */
export function hasWasmFeature(feature: WasmFeature): boolean {
  try {
    return WebAssembly.validate(new Uint8Array(feature.bytes));
  } catch {
    return false;
  }
}
