import type { Types } from '@cornerstonejs/core';
import { cache, Enums } from '@cornerstonejs/core';
import { getArrayConstructor } from './dataTypeCodeHelper';
import type { ScaledArrayType } from './scaledArrayType';
import {
  SCALED_ARRAYS,
  describeArrayType,
  getRescale,
  getScaledArrayType,
} from './scaledArrayType';

/**
 * Reads the voxels of a NIfTI file and scales them with its slope and
 * intercept. `getScaledArrayType` chooses the type of the array, so that no
 * scaled value wraps, loses its fraction or is rounded to another stored value.
 *
 * Todo: add the scaling of PT and SUV
 * @param niftiHeader- The header of nifti file
 * @param niftiImageBuffer - The array buffer of nifti file
 * @returns {object} TypedArray and pixelRepresentation is 0 if scala data is unsigned
 */
export default function modalityScaleNifti(
  niftiHeader,
  niftiImageBuffer
): {
  scalarData: Types.PixelDataTypedArray;
  pixelRepresentation: number;
} {
  const { slope, inter } = getRescale(niftiHeader);
  const storedValues = readStoredValues(niftiHeader, niftiImageBuffer);
  const arrayType = getScaledArrayType(niftiHeader, storedValues);
  const scalarData = allocateScalarData(arrayType, storedValues.length);

  if (slope === 1 && inter === 0) {
    scalarData.set(storedValues);
  } else {
    for (let i = 0; i < storedValues.length; i++) {
      scalarData[i] = storedValues[i] * slope + inter;
    }
  }

  const { bitsAllocated, pixelRepresentation } = describeArrayType(arrayType);
  niftiHeader.numBitsPerVoxel = bitsAllocated;

  return {
    scalarData,
    pixelRepresentation,
  };
}

/**
 * The voxels as the file stores them. A typed array reads the byte order of
 * the device, which is little-endian wherever a browser runs, so the bytes of
 * a big-endian file are swapped first.
 */
function readStoredValues(
  { datatypeCode, littleEndian },
  niftiImageBuffer: ArrayBuffer
): Types.PixelDataTypedArray {
  const StoredArray = getArrayConstructor(datatypeCode);
  const size = StoredArray.BYTES_PER_ELEMENT;
  // A file that breaks off can end inside a voxel.
  const length = Math.floor(niftiImageBuffer.byteLength / size);

  if (littleEndian !== false || size === 1) {
    return new StoredArray(niftiImageBuffer, 0, length);
  }

  const bytes = new Uint8Array(niftiImageBuffer.slice(0));

  for (let start = 0; start < bytes.length; start += size) {
    for (let i = start, j = start + size - 1; i < j; i++, j--) {
      const byte = bytes[i];
      bytes[i] = bytes[j];
      bytes[j] = byte;
    }
  }

  return new StoredArray(bytes.buffer, 0, length);
}

function allocateScalarData(
  arrayType: ScaledArrayType,
  length: number
): Types.PixelDataTypedArray {
  const ScaledArray = SCALED_ARRAYS[arrayType];
  const sizeInBytes = length * ScaledArray.BYTES_PER_ELEMENT;

  if (!cache.isCacheable(sizeInBytes)) {
    throw new Error(Enums.Events.CACHE_SIZE_EXCEEDED);
  }

  cache.decacheIfNecessaryUntilBytesAvailable(sizeInBytes);

  return new ScaledArray(length);
}
