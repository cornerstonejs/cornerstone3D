import { VOILUTFunctionType } from '../enums';
import type { VOIRange } from '../types';
import { toLowHighRange } from './windowLevel';
import { getValidVOILUTFunction } from './buildMetadata';

export default function getVOIRangeFromWindowLevel(
  windowWidth: number | number[] | undefined,
  windowCenter: number | number[] | undefined,
  voiLUTFunction: VOILUTFunctionType | string = VOILUTFunctionType.LINEAR
): VOIRange | undefined {
  let center: number | undefined;
  let width: number | undefined;

  if (typeof windowCenter === 'number' && typeof windowWidth === 'number') {
    center = windowCenter;
    width = windowWidth;
  } else if (Array.isArray(windowCenter) && Array.isArray(windowWidth)) {
    center = windowCenter[0];
    width = windowWidth[0];
  }

  // A file can hold a window that is no number: the image then has none.
  if (!Number.isFinite(center) || !Number.isFinite(width)) {
    return;
  }

  // toLowHighRange throws on an unknown function, so use LINEAR for it
  return toLowHighRange(width, center, getValidVOILUTFunction(voiLUTFunction));
}
