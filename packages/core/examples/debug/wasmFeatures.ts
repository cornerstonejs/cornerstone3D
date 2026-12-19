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

export const WASM_FEATURES: WasmFeature[] = [
  {
    name: 'SIMD (128-bit)',
    use: 'the volume reslicer and the codecs',
    bytes: [
      ...HEADER,
      ...resultType(0x7b),
      ...ONE_FUNCTION,
      ...code([...V128_ZERO]),
    ],
  },
  {
    name: 'Relaxed SIMD',
    bytes: [
      ...HEADER,
      ...resultType(0x7b),
      ...ONE_FUNCTION,
      // i8x16.relaxed_swizzle of two constants.
      ...code([...V128_ZERO, ...V128_ZERO, 0xfd, 0x80, 0x02]),
    ],
  },
  {
    name: 'Threads (shared memory and atomics)',
    use: 'multi-threaded codecs, where the page is cross-origin isolated',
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
  {
    name: 'Bulk memory',
    bytes: [
      ...HEADER,
      ...VOID_TYPE,
      ...ONE_FUNCTION,
      0x05,
      0x03,
      0x01,
      0x00,
      0x01,
      // memory.copy of nothing.
      ...code([0x41, 0x00, 0x41, 0x00, 0x41, 0x00, 0xfc, 0x0a, 0x00, 0x00]),
    ],
  },
  {
    name: 'Exceptions (try and catch)',
    bytes: [
      ...HEADER,
      ...VOID_TYPE,
      ...ONE_FUNCTION,
      ...code([0x06, 0x40, 0x19, 0x0b]),
    ],
  },
  {
    name: 'Exceptions with exnref (try_table)',
    bytes: [
      ...HEADER,
      ...VOID_TYPE,
      ...ONE_FUNCTION,
      ...code([0x1f, 0x40, 0x00, 0x0b]),
    ],
  },
  {
    name: 'Tail calls',
    bytes: [...HEADER, ...VOID_TYPE, ...ONE_FUNCTION, ...code([0x12, 0x00])],
  },
  {
    name: 'Garbage collection (structs)',
    // A type section that declares one empty struct.
    bytes: [...HEADER, 0x01, 0x03, 0x01, 0x5f, 0x00],
  },
  {
    name: 'Memory64',
    bytes: [...HEADER, 0x05, 0x03, 0x01, 0x04, 0x01],
  },
  {
    name: 'Multiple memories',
    bytes: [...HEADER, 0x05, 0x05, 0x02, 0x00, 0x01, 0x00, 0x01],
  },
  {
    name: 'Multi-value results',
    bytes: [
      ...HEADER,
      ...resultType(0x7f, 0x7f),
      ...ONE_FUNCTION,
      ...code([0x41, 0x00, 0x41, 0x00]),
    ],
  },
  {
    name: 'Reference types',
    bytes: [
      ...HEADER,
      ...resultType(0x6f),
      ...ONE_FUNCTION,
      ...code([0xd0, 0x6f]),
    ],
  },
  {
    name: 'Sign extension',
    bytes: [
      ...HEADER,
      ...resultType(0x7f),
      ...ONE_FUNCTION,
      ...code([0x41, 0x00, 0xc0]),
    ],
  },
  {
    name: 'Saturating float to int',
    bytes: [
      ...HEADER,
      ...resultType(0x7f),
      ...ONE_FUNCTION,
      ...code([0x43, 0x00, 0x00, 0x00, 0x00, 0xfc, 0x00]),
    ],
  },
  {
    name: 'Extended constant expressions',
    // A global initialised by i32.add of two constants.
    bytes: [
      ...HEADER,
      0x06,
      0x09,
      0x01,
      0x7f,
      0x00,
      0x41,
      0x01,
      0x41,
      0x02,
      0x6a,
      0x0b,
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
