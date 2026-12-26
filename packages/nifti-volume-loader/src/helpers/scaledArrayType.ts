import type { Types } from '@cornerstonejs/core';
import { utilities } from '@cornerstonejs/core';
import { getArrayConstructor } from './dataTypeCodeHelper';
import * as NIFTICONSTANTS from './niftiConstants';

/** The arrays that the scaled voxels of a file can be in. */
const SCALED_ARRAYS = {
  Uint8Array,
  Uint16Array,
  Int16Array,
  Float32Array,
  Float64Array,
};

type ScaledArrayType = keyof typeof SCALED_ARRAYS;

/** The values that the integer types of up to 16 bits can hold. */
const STORED_RANGES: Record<number, [number, number]> = {
  [NIFTICONSTANTS.NIFTI_TYPE_UINT8]: [0, 255],
  [NIFTICONSTANTS.NIFTI_TYPE_INT8]: [-128, 127],
  [NIFTICONSTANTS.NIFTI_TYPE_UINT16]: [0, 65535],
  [NIFTICONSTANTS.NIFTI_TYPE_INT16]: [-32768, 32767],
};

const ARRAY_RANGES: Partial<Record<ScaledArrayType, [number, number]>> = {
  Uint8Array: [0, 255],
  Uint16Array: [0, 65535],
  Int16Array: [-32768, 32767],
};

/** The number of steps that a Float32Array can tell apart on each side of 0. */
const FLOAT32_STEPS = 2 ** 24;

/**
 * The slope and the intercept of a file. NIfTI scales the voxels only when
 * scl_slope is not zero, so a file without a slope has no intercept either.
 */
function getRescale({ scl_slope, scl_inter }): {
  slope: number;
  inter: number;
} {
  if (!scl_slope || !Number.isFinite(scl_slope)) {
    return { slope: 1, inter: 0 };
  }

  return {
    slope: scl_slope,
    inter: Number.isFinite(scl_inter) ? scl_inter : 0,
  };
}

/** The integer array that suits a file, when its scaled values fit in it. */
function getIntegerArrayType(
  datatypeCode: number,
  isRescaleNegative: boolean
): ScaledArrayType | undefined {
  switch (datatypeCode) {
    case NIFTICONSTANTS.NIFTI_TYPE_UINT8:
      return isRescaleNegative ? 'Int16Array' : 'Uint8Array';
    case NIFTICONSTANTS.NIFTI_TYPE_UINT16:
      return isRescaleNegative ? 'Int16Array' : 'Uint16Array';
    case NIFTICONSTANTS.NIFTI_TYPE_INT8:
    case NIFTICONSTANTS.NIFTI_TYPE_INT16:
      return 'Int16Array';
  }
}

/**
 * The type of the array that holds the scaled voxels of a file.
 *
 * It is an integer type when the slope and the intercept are whole numbers and
 * the scaled values fit in it. The header alone proves that for many files.
 * For the others the lowest and the highest stored value decide, and without
 * the stored values the answer is a Float32Array, which can hold them all. The
 * exception is a file that needs more digits than a Float32Array has. It gets
 * a Float64Array.
 *
 * @param niftiHeader - the header of the file
 * @param storedValues - the voxels of the file before the scaling
 * @throws when the loader cannot read the datatype of the file
 */
function getScaledArrayType(
  niftiHeader,
  storedValues?: Types.PixelDataTypedArray
): ScaledArrayType {
  const { datatypeCode } = niftiHeader;
  const StoredArray = getArrayConstructor(datatypeCode);

  if (StoredArray === Float64Array) {
    return 'Float64Array';
  }

  if (StoredArray === Float32Array) {
    return 'Float32Array';
  }

  const { slope, inter } = getRescale(niftiHeader);
  const integerType =
    Number.isInteger(slope) && Number.isInteger(inter)
      ? getIntegerArrayType(datatypeCode, slope < 0 || inter < 0)
      : undefined;
  const scaled = ([first, last]: [number, number]) => {
    const ends = [first * slope + inter, last * slope + inter];
    return { min: Math.min(...ends), max: Math.max(...ends) };
  };
  const fits = ({ min, max }) => {
    const range = ARRAY_RANGES[integerType];
    return !!range && min >= range[0] && max <= range[1];
  };

  if (integerType && fits(scaled(STORED_RANGES[datatypeCode]))) {
    return integerType;
  }

  if (!storedValues?.length) {
    return 'Float32Array';
  }

  const stored = utilities.getMinMax(storedValues);
  const range = scaled([stored.min, stored.max]);

  if (fits(range)) {
    return integerType;
  }

  return Math.max(-range.min, range.max) > Math.abs(slope) * FLOAT32_STEPS
    ? 'Float64Array'
    : 'Float32Array';
}

/** The members of the image pixel module that describe an array type. */
function describeArrayType(arrayType: ScaledArrayType): {
  bitsAllocated: number;
  bitsStored: number;
  highBit: number;
  pixelRepresentation: number;
} {
  const bits = SCALED_ARRAYS[arrayType].BYTES_PER_ELEMENT * 8;

  return {
    bitsAllocated: bits,
    bitsStored: bits,
    highBit: bits - 1,
    pixelRepresentation: arrayType.startsWith('Uint') ? 0 : 1,
  };
}

export type { ScaledArrayType };
export { SCALED_ARRAYS, getRescale, getScaledArrayType, describeArrayType };
