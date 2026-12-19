import { decodeImageFrame } from '../decodeImageFrameWorker';

// Only the little-endian decoder runs here. The WASM loaders require a browser.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLossless', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());

const stored = [0, 1, 2, 3, 5, 6, 9, 10];

async function decode(options = {}, values = stored, signed = false) {
  return decodeImageFrame(
    {
      rows: 1,
      columns: values.length,
      samplesPerPixel: 1,
      photometricInterpretation: 'MONOCHROME2',
      bitsAllocated: 16,
      bitsStored: 16,
      pixelRepresentation: signed ? 1 : 0,
    },
    '1.2.840.10008.1.2.1',
    new Uint8Array(Uint16Array.from(values).buffer),
    {},
    {
      preScale: {
        enabled: true,
        scalingParameters: {
          modality: 'CT',
          rescaleSlope: 0.5,
          rescaleIntercept: -2,
        },
      },
      ...options,
    }
  );
}

describe('5.29 fractional rescale in the worker', () => {
  // Both extrema are integers, so an extrema check alone would truncate
  // the inner pixels. A requested integer buffer must not change the result.
  it.each([
    ['the default buffer', {}],
    [
      'a requested integer target',
      { targetBuffer: { type: 'Int16Array', length: stored.length } },
    ],
  ] as const)('retains fractions with %s', async (_, options) => {
    const frame = await decode(options);
    expect(frame.pixelData).toBeInstanceOf(Float32Array);
    expect(Array.from(frame.pixelData)).toEqual([
      -2, -1.5, -1, -0.5, 0.5, 1, 2.5, 3,
    ]);
    expect(frame).toMatchObject({
      smallestPixelValue: -2,
      largestPixelValue: 3,
      preScale: { scaled: true },
    });
  });

  it('keeps raw pixels when float rendering is unavailable', async () => {
    const frame = await decode({ allowFloatRendering: false });
    expect(Array.from(frame.pixelData)).toEqual(stored);
    expect(frame.preScale?.scaled).toBeFalsy();
  });
});

describe('streamed 16-bit CT', () => {
  const options = {
    additionalDetails: { volumeId: 'ct' },
    targetBuffer: { type: 'Float32Array' },
    preScale: {
      enabled: true,
      scalingParameters: {
        modality: 'CT',
        rescaleSlope: 1,
        rescaleIntercept: -1024,
      },
    },
  };
  it.each([false, true])(
    'stores only frames that fit in two bytes per sample (signed %s)',
    async (signed) => {
      const frame = await decode(options, [0, 1023, 4095], signed);
      expect(frame.pixelData).toBeInstanceOf(Int16Array);
      expect(Array.from(frame.pixelData)).toEqual([-1024, -1, 3071]);
      const extreme = signed ? -32768 : 65535;
      const last = await decode(options, [0, extreme], signed);
      expect(last.pixelData).toBeInstanceOf(Float32Array);
      expect(Array.from(last.pixelData)).toEqual([-1024, extreme - 1024]);
    }
  );

  it('honors caller storage, standalone and fractional float requests', async () => {
    const out = new Float32Array(stored.length);
    const supplied = await decode({
      ...options,
      targetBuffer: { ...options.targetBuffer, arrayBuffer: out.buffer },
    });
    expect(supplied.pixelData.buffer).toBe(out.buffer);
    expect(Array.from(out)).toEqual(stored.map((v) => v - 1024));
    const standalone = await decode({
      ...options,
      additionalDetails: undefined,
    });
    expect(standalone.pixelData).toBeInstanceOf(Float32Array);
    const fractional = await decode({
      additionalDetails: options.additionalDetails,
      targetBuffer: options.targetBuffer,
    });
    expect(fractional.pixelData).toBeInstanceOf(Float32Array);
    expect(fractional.pixelData[1]).toBe(-1.5);
  });
});

describe('negative slopes and valid destination ranges', () => {
  it.each([
    [-1, 0, [0, -1, -4095]],
    [-1, 4095, [4095, 4094, 0]],
    [-0.5, 0.25, [0.25, -0.25, -2047.25]],
  ] as const)(
    'orders the transformed bounds for slope %s and intercept %s',
    async (rescaleSlope, rescaleIntercept, expected) => {
      const preScale = {
        enabled: true,
        scalingParameters: { modality: 'CT', rescaleSlope, rescaleIntercept },
      };
      const raw = [0, 1, 4095];
      const narrow = new Uint8Array(3).fill(13);
      const frame = await decode(
        {
          preScale,
          targetBuffer: { type: 'Uint8Array', arrayBuffer: narrow.buffer },
        },
        raw
      );
      expect(Array.from(frame.pixelData)).toEqual(Array.from(expected));
      expect(frame.smallestPixelValue).toBe(Math.min(...expected));
      expect(frame.largestPixelValue).toBe(Math.max(...expected));
      expect(Array.from(narrow)).toEqual([13, 13, 13]);
      const noTarget = await decode({ preScale }, raw);
      expect(Array.from(noTarget.pixelData)).toEqual(Array.from(expected));
    }
  );

  it('uses a wider requested buffer at its byte offset, preserving signed inputs', async () => {
    const output = new Int16Array(5).fill(13);
    const frame = await decode(
      {
        preScale: {
          enabled: true,
          scalingParameters: { rescaleSlope: -1, rescaleIntercept: 0 },
        },
        targetBuffer: {
          type: 'Int16Array',
          arrayBuffer: output.buffer,
          offset: 2,
        },
      },
      [-10, 0, 100],
      true
    );
    expect(frame.pixelData.buffer).toBe(output.buffer);
    expect(Array.from(output)).toEqual([13, 10, 0, -100, 13]);
    expect(frame.smallestPixelValue).toBe(-100);
    expect(frame.largestPixelValue).toBe(10);
  });

  it('orders the range for PT and dose transforms and treats an empty transform as identity', async () => {
    for (const [scalingParameters, max] of [
      [
        { modality: 'PT', rescaleSlope: -1, rescaleIntercept: 0, suvbw: 2 },
        -8190,
      ],
      [{ modality: 'RTDOSE', doseGridScaling: -2 }, -8190],
      [{}, 4095],
    ] as const) {
      const frame = await decode(
        { preScale: { enabled: true, scalingParameters } },
        [0, 4095]
      );
      expect(Array.from(frame.pixelData)).toEqual([0, max]);
      expect(frame.smallestPixelValue).toBe(Math.min(max, 0));
      expect(frame.largestPixelValue).toBe(Math.max(max, 0));
    }
  });
});
