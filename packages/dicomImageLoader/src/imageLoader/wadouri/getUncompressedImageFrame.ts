import type { DataSet } from 'dicom-parser';
import { logging } from '@cornerstonejs/metadata';
import unpackBinaryFrame from './unpackBinaryFrame';

const log = logging.loaderLog.getLogger('wadouri');

const EXPLICIT_BIG_ENDIAN = '1.2.840.10008.1.2.2';

/**
 * dicom-parser keeps Explicit VR Big Endian pixel data in file byte order. The
 * decoders take little endian words, as dcmjs 1.x gives them (NAT-U-BIN-7), so
 * swap the frame copy here, where the data leaves dicom-parser.
 */
function toLittleEndianWords(
  dataSet: DataSet,
  frame: Uint8Array,
  wordBytes: number
): Uint8Array {
  if (dataSet.string('x00020010') !== EXPLICIT_BIG_ENDIAN) {
    return frame;
  }
  for (let i = 0; i + wordBytes <= frame.length; i += wordBytes) {
    for (let lo = i, hi = i + wordBytes - 1; lo < hi; lo++, hi--) {
      const byte = frame[lo];
      frame[lo] = frame[hi];
      frame[hi] = byte;
    }
  }
  return frame;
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

  if (photometricInterpretation === 'YBR_FULL_422') {
    samplesPerPixel = 2;
    log.warn(
      `Using SamplesPerPixel of 2 for YBR_FULL_422 photometric interpretation.
      See http://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.7.6.3.html for more information.`
    );
  }

  const pixelDataOffset = pixelDataElement.dataOffset;
  const pixelsPerFrame = rows * columns * samplesPerPixel;

  let frameOffset;

  if (bitsAllocated === 8) {
    frameOffset = pixelDataOffset + frameIndex * pixelsPerFrame;
    if (frameOffset >= dataSet.byteArray.length) {
      throw new Error('frame exceeds size of pixelData');
    }

    return new Uint8Array(
      dataSet.byteArray.buffer.slice(frameOffset, frameOffset + pixelsPerFrame)
    );
  } else if (bitsAllocated === 16) {
    frameOffset = pixelDataOffset + frameIndex * pixelsPerFrame * 2;
    if (frameOffset >= dataSet.byteArray.length) {
      throw new Error('frame exceeds size of pixelData');
    }

    return toLittleEndianWords(
      dataSet,
      new Uint8Array(
        dataSet.byteArray.buffer.slice(
          frameOffset,
          frameOffset + pixelsPerFrame * 2
        )
      ),
      2
    );
  } else if (bitsAllocated === 1) {
    frameOffset = pixelDataOffset + frameIndex * pixelsPerFrame * 0.125;
    if (frameOffset >= dataSet.byteArray.length) {
      throw new Error('frame exceeds size of pixelData');
    }

    return unpackBinaryFrame(dataSet.byteArray, frameOffset, pixelsPerFrame);
  } else if (bitsAllocated === 32) {
    frameOffset = pixelDataOffset + frameIndex * pixelsPerFrame * 4;
    if (frameOffset >= dataSet.byteArray.length) {
      throw new Error('frame exceeds size of pixelData');
    }

    return toLittleEndianWords(
      dataSet,
      new Uint8Array(
        dataSet.byteArray.buffer.slice(
          frameOffset,
          frameOffset + pixelsPerFrame * 4
        )
      ),
      4
    );
  }

  throw new Error('unsupported pixel format');
}

export default getUncompressedImageFrame;
