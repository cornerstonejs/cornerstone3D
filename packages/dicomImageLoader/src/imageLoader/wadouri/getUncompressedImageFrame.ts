import type { DataSet } from 'dicom-parser';
import { logging } from '@cornerstonejs/metadata';
import unpackBinaryFrame from './unpackBinaryFrame';

const log = logging.loaderLog.getLogger('wadouri');

const EXPLICIT_BIG_ENDIAN = '1.2.840.10008.1.2.2';

/** Bytes per word of the Pixel Data VR; a missing VR is OW, as in dcmjs. */
function getWordBytes(vr?: string): number {
  if (vr === 'OB') {
    return 1;
  }
  return vr === 'OF' || vr === 'OL' ? 4 : vr === 'OD' || vr === 'OV' ? 8 : 2;
}

/**
 * Copies `length` bytes at `start` of the pixel data. dicom-parser keeps
 * Explicit VR Big Endian pixel data in file byte order; the decoders take
 * little endian words, as dcmjs 1.x gives them (NAT-U-BIN-7). The swap width
 * is the word of the VR (OW is 16 bit, also for 8, 1 or 32 bit pixels).
 */
function readFrameBytes(
  dataSet: DataSet,
  pixelDataElement,
  start: number,
  length: number
): Uint8Array {
  const wordBytes =
    dataSet.string('x00020010') === EXPLICIT_BIG_ENDIAN
      ? getWordBytes(pixelDataElement.vr)
      : 1;
  const first = start - (start % wordBytes);
  const end = Math.ceil((start + length) / wordBytes) * wordBytes;
  const offset = pixelDataElement.dataOffset;
  // Copy relative to the view; Buffer#slice is a view, so use the Uint8Array slice.
  const bytes = Uint8Array.prototype.slice.call(
    dataSet.byteArray,
    offset + first,
    offset + end
  ) as Uint8Array;
  if (wordBytes === 1) {
    return bytes;
  }
  for (let i = 0; i + wordBytes <= bytes.length; i += wordBytes) {
    for (let lo = i, hi = i + wordBytes - 1; lo < hi; lo++, hi--) {
      const byte = bytes[lo];
      bytes[lo] = bytes[hi];
      bytes[hi] = byte;
    }
  }
  return bytes.slice(start - first, start - first + length);
}

/**
 * Function to deal with extracting an image frame from an encapsulated data set.
 */

function getUncompressedImageFrame(
  dataSet: DataSet,
  frameIndex: number
): Uint8Array {
  const pixelDataElement =
    dataSet.elements.x7fe00010 || dataSet.elements.x7fe00008;
  const bitsAllocated = dataSet.uint16('x00280100');
  const rows = dataSet.uint16('x00280010');
  const columns = dataSet.uint16('x00280011');

  let samplesPerPixel = dataSet.uint16('x00280002');

  /**
   * From: http://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.7.6.3.html
   *
   * Though the chrominance channels are downsampled, there are still nominally
   * three channels, hence Samples per Pixel (0028,0002) has a value of 3, not
   * 2. I.e., for pixel data in a Native (uncompressed) format, the Value Length
   * of Pixel Data (7FE0,0010) is not:
   *
   * Rows (0028,0010) * Columns (0028,0011) * Number of Frames (0028,0008) *
   * Samples per Pixel (0028,0002) * (⌊(Bits Allocated (0028,0100)-1)/8⌋+1)
   *
   * padded to an even length, as it would otherwise be, but rather is:
   *
   * Rows (0028,0010) * Columns (0028,0011) * Number of Frames (0028,0008) * 2 *
   * (⌊(Bits Allocated (0028,0100)-1)/8⌋+1)
   *
   * padded to an even length.
   */
  const photometricInterpretation = dataSet.string('x00280004');

  if (
    photometricInterpretation === 'YBR_FULL_422' ||
    photometricInterpretation === 'YBR_PARTIAL_422'
  ) {
    samplesPerPixel = 2;
    log.warn(
      `Using SamplesPerPixel of 2 for ${photometricInterpretation} photometric interpretation.
      See http://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.7.6.3.html for more information.`
    );
  }

  const pixelDataOffset = pixelDataElement.dataOffset;
  const pixelsPerFrame = rows * columns * samplesPerPixel;

  const bytesPerPixel = { 8: 1, 16: 2, 32: 4 }[bitsAllocated];
  if (bytesPerPixel) {
    const frameStart = frameIndex * pixelsPerFrame * bytesPerPixel;
    if (pixelDataOffset + frameStart >= dataSet.byteArray.length) {
      throw new Error('frame exceeds size of pixelData');
    }
    return readFrameBytes(
      dataSet,
      pixelDataElement,
      frameStart,
      pixelsPerFrame * bytesPerPixel
    );
  }
  if (bitsAllocated === 1) {
    // Frames are bit packed back to back (PS3.5 8.1.1), so a frame can start
    // part way through a byte when rows * columns is not a multiple of 8.
    const frameBitOffset = frameIndex * pixelsPerFrame;
    const frameOffset = pixelDataOffset + Math.floor(frameBitOffset / 8);
    const bitOffset = frameBitOffset % 8;
    if (frameOffset >= dataSet.byteArray.length) {
      throw new Error('frame exceeds size of pixelData');
    }
    if (dataSet.string('x00020010') !== EXPLICIT_BIG_ENDIAN) {
      return unpackBinaryFrame(
        dataSet.byteArray,
        frameOffset,
        pixelsPerFrame,
        bitOffset
      );
    }
    const pixelData = readFrameBytes(
      dataSet,
      pixelDataElement,
      0,
      pixelDataElement.length
    );
    return unpackBinaryFrame(
      pixelData,
      frameOffset - pixelDataOffset,
      pixelsPerFrame,
      bitOffset
    );
  }

  throw new Error('unsupported pixel format');
}

export default getUncompressedImageFrame;
