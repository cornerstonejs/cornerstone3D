import type { ByteArray } from 'dicom-parser';
import type { Types } from '@cornerstonejs/core';
import unpackBinaryFrame from '../../imageLoader/wadouri/unpackBinaryFrame';
import { dropNativePadding } from './nativeFrameBytes';
import view8BitSamples from './view8BitSamples';

async function decodeLittleEndian(
  imageFrame: Types.IImageFrame,
  frameData: ByteArray
): Promise<Types.IImageFrame> {
  const pixelData = dropNativePadding(imageFrame, frameData);
  let arrayBuffer = pixelData.buffer;

  let offset = pixelData.byteOffset;
  const length = pixelData.length;

  if (imageFrame.bitsAllocated === 16) {
    // if pixel data is not aligned on even boundary, shift it so we can create the 16 bit array
    // buffers on it
    if (offset % 2) {
      arrayBuffer = arrayBuffer.slice(offset);
      offset = 0;
    }

    if (imageFrame.pixelRepresentation === 0) {
      imageFrame.pixelData = new Uint16Array(arrayBuffer, offset, length / 2);
    } else {
      imageFrame.pixelData = new Int16Array(arrayBuffer, offset, length / 2);
    }
  } else if (imageFrame.bitsAllocated === 8) {
    imageFrame.pixelData = view8BitSamples(imageFrame, pixelData);
  } else if (imageFrame.bitsAllocated === 1) {
    const { rows, columns, samplesPerPixel } = imageFrame;
    const samples = rows * columns * samplesPerPixel;

    // Eight pixels share a byte, and one byte for each pixel is what the rest
    // of the pipeline reads. The legacy WADO-URI loader has unpacked its frames.
    imageFrame.pixelData =
      length < samples ? unpackBinaryFrame(pixelData, 0, samples) : pixelData;
  } else if (imageFrame.bitsAllocated === 32) {
    // if pixel data is not aligned on even boundary, shift it
    if (offset % 2) {
      arrayBuffer = arrayBuffer.slice(offset);
      offset = 0;
    }

    // @ts-expect-error
    if (imageFrame.floatPixelData || imageFrame.doubleFloatPixelData) {
      throw new Error(
        'Float pixel data is not supported for parsing into ImageFrame'
      );
    }

    if (imageFrame.pixelRepresentation === 0) {
      imageFrame.pixelData = new Uint32Array(arrayBuffer, offset, length / 4);
    } else if (imageFrame.pixelRepresentation === 1) {
      imageFrame.pixelData = new Int32Array(arrayBuffer, offset, length / 4);
    } else {
      imageFrame.pixelData = new Float32Array(arrayBuffer, offset, length / 4);
    }
  }

  return imageFrame;
}

export default decodeLittleEndian;
