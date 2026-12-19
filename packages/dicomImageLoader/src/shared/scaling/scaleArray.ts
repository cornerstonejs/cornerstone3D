import type { Types } from '@cornerstonejs/core';
import { getScalingMode } from './getScalingMode';

export default function scaleArray(
  array: Types.PixelDataTypedArray,
  scalingParameters,
  source: Types.PixelDataTypedArray = array
): boolean {
  const arrayLength = array.length;
  const {
    rescaleSlope = 1,
    rescaleIntercept = 0,
    suvbw,
    doseGridScaling,
  } = scalingParameters;

  switch (getScalingMode(scalingParameters)) {
    case 'PT_SUV':
      for (let i = 0; i < arrayLength; i++) {
        array[i] = suvbw * (source[i] * rescaleSlope + rescaleIntercept);
      }
      break;
    case 'RTDOSE':
      for (let i = 0; i < arrayLength; i++) {
        array[i] = source[i] * doseGridScaling;
      }
      break;
    case 'RESCALE':
      for (let i = 0; i < arrayLength; i++) {
        array[i] = source[i] * rescaleSlope + rescaleIntercept;
      }
      break;
    default:
      if (array !== source) array.set(source);
  }

  return true;
}
