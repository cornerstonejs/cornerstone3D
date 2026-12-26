import type { ByteArray } from 'dicom-parser';
import type { Types } from '@cornerstonejs/core';
import isSignedPixelData from './isSignedPixelData';

/**
 * Reads decoded bytes as 8 bit samples: signed grayscale as two's complement,
 * as the codecs do, and anything else as the unsigned bytes they are.
 */
export default function view8BitSamples(
  imageFrame: Types.IImageFrame,
  bytes: ByteArray
): ByteArray | Int8Array {
  const signed = isSignedPixelData({
    isSigned: imageFrame.pixelRepresentation,
    componentCount: imageFrame.samplesPerPixel,
  });

  return signed
    ? new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length)
    : bytes;
}
