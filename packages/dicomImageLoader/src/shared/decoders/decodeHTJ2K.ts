import type { ByteArray } from 'dicom-parser';
import openJphFactory, {
  type HTJ2KModule,
} from '@cornerstonejs/codec-openjph/wasmjs';
// @ts-ignore
// import openjphWasm from '@cornerstonejs/codec-openjph/wasm';
const openjphWasm = new URL(
  '@cornerstonejs/codec-openjph/wasm',
  import.meta.url
);

import type { LoaderDecodeOptions } from '../../types';
import getPixelData from './getPixelData';
import { resolveWasmUrl, setWasmBasePathFromConfig } from '../wasmBasePath';

const local: {
  codec: HTJ2KModule | undefined;
  decodeConfig: LoaderDecodeOptions;
} = {
  codec: undefined,
  decodeConfig: {},
};

function calculateSizeAtDecompositionLevel(
  decompositionLevel: number,
  frameWidth: number,
  frameHeight: number
) {
  const result = { width: frameWidth, height: frameHeight };
  while (decompositionLevel > 0) {
    result.width = Math.ceil(result.width / 2);
    result.height = Math.ceil(result.height / 2);
    decompositionLevel--;
  }
  return result;
}

export function initialize(decodeConfig?: LoaderDecodeOptions): Promise<void> {
  local.decodeConfig = decodeConfig;
  setWasmBasePathFromConfig(decodeConfig);

  if (local.codec) {
    return Promise.resolve();
  }

  const openJphModule = openJphFactory({
    locateFile: (f) => {
      if (f.endsWith('.wasm')) {
        return resolveWasmUrl('openjphjs.wasm', openjphWasm);
      }

      return f;
    },
  });

  return openJphModule.then((instance) => {
    local.codec = instance;
  });
}

// https://github.com/chafey/openjpegjs/blob/master/test/browser/index.html
async function decodeAsync(compressedImageFrame: ByteArray, imageInfo) {
  await initialize();
  // A new decoder per frame: reusing one was much slower with older versions of
  // codec-openjph. Both now take the same time, but a reused decoder still holds
  // the previous frame when a header is invalid.
  const decoder = new local.codec.HTJ2KDecoder();
  // The decoder owns its encoded and decoded buffers in the WASM heap, so it
  // must be deleted after every decode or the worker's heap grows until it aborts.
  try {
    // get pointer to the source/encoded bit stream buffer in WASM memory
    // that can hold the encoded bitstream
    const encodedBufferInWASM = decoder.getEncodedBuffer(
      compressedImageFrame.length
    );

    // copy the encoded bitstream into WASM memory buffer
    encodedBufferInWASM.set(compressedImageFrame);

    // decode it
    // decoder.decode();
    const decodeLevel = imageInfo.decodeLevel || 0;
    decoder.decodeSubResolution(decodeLevel);
    // decoder.decodeSubResolution(decodeLevel, decodeLayer);
    // const resolutionAtLevel = decoder.calculateSizeAtDecompositionLevel(decodeLevel);

    // get information about the decoded image
    const frameInfo = decoder.getFrameInfo();
    // Overwrite width/height if subresolution
    if (imageInfo.decodeLevel > 0) {
      const { width, height } = calculateSizeAtDecompositionLevel(
        imageInfo.decodeLevel,
        frameInfo.width,
        frameInfo.height
      );
      frameInfo.width = width;
      frameInfo.height = height;
    }
    // get the decoded pixels
    const decodedBuffer = decoder.getDecodedBuffer();

    // The decoder only prints an error when the header is damaged. A frame that
    // ends early after the header still gives the pixels it has.
    if (!decodedBuffer.length) {
      throw new Error('The HTJ2K frame could not be decoded');
    }

    const imageOffset = `x: ${decoder.getImageOffset().x}, y: ${
      decoder.getImageOffset().y
    }`;
    const numDecompositions = decoder.getNumDecompositions();
    const numLayers = decoder.getNumLayers();
    const progessionOrder = ['unknown', 'LRCP', 'RLCP', 'RPCL', 'PCRL', 'CPRL'][
      decoder.getProgressionOrder() + 1
    ];
    const reversible = decoder.getIsReversible();
    const blockDimensions = `${decoder.getBlockDimensions().width} x ${
      decoder.getBlockDimensions().height
    }`;
    const tileSize = `${decoder.getTileSize().width} x ${
      decoder.getTileSize().height
    }`;
    const tileOffset = `${decoder.getTileOffset().x}, ${
      decoder.getTileOffset().y
    }`;
    // const colorTransform = decoder.getColorSpace();

    const decodedSize = `${decodedBuffer.length.toLocaleString()} bytes`;
    const compressionRatio = `${(
      decodedBuffer.length / encodedBufferInWASM.length
    ).toFixed(2)}:1`;

    const encodedImageInfo = {
      columns: frameInfo.width,
      rows: frameInfo.height,
      bitsPerPixel: frameInfo.bitsPerSample,
      signed: frameInfo.isSigned,
      bytesPerPixel: imageInfo.bytesPerPixel,
      componentsPerPixel: frameInfo.componentCount,
    };
    // The codec returns its own buffer, which stays valid after delete().
    const pixelData = getPixelData(
      frameInfo,
      decodedBuffer,
      imageInfo.signed
    );

    const encodeOptions = {
      imageOffset,
      numDecompositions,
      numLayers,
      progessionOrder,
      reversible,
      blockDimensions,
      tileSize,
      tileOffset,
      // colorTransform,
      decodedSize,
      compressionRatio,
    };

    return {
      ...imageInfo,
      pixelData,
      imageInfo: encodedImageInfo,
      encodeOptions,
      ...encodeOptions,
      ...encodedImageInfo,
    };
  } finally {
    decoder.delete();
  }
}

export default decodeAsync;
