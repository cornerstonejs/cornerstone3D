import type { CPUFallbackViewport, IImage } from '../../../../types';
import getVOILut from './getVOILut';
import getModalityLut from './getModalityLut';
import computeAutoVoi from './computeAutoVoi';

/** A stored-value table only works for a bounded integer domain. */
export function needsContinuousVOI(image: IImage): boolean {
  const type =
    image.dataType ??
    image.voxelManager?.getConstructor?.()?.name ??
    image.getPixelData?.()?.constructor.name;
  return (
    type === 'Float32Array' ||
    type === 'Float64Array' ||
    !Number.isInteger(image.minPixelValue) ||
    !Number.isInteger(image.maxPixelValue) ||
    image.maxPixelValue - Math.min(0, image.minPixelValue) > 65535
  );
}

/** Evaluate VOI at the sample itself, without rounding a fractional index. */
export function getPreScaledVOIFunction(viewport: CPUFallbackViewport) {
  const { windowWidth, windowCenter, voiLUTFunction } = viewport.voi;
  const map = getVOILut(
    windowWidth,
    windowCenter,
    viewport.voiLUT,
    voiLUTFunction
  );
  return viewport.invert ? (value: number) => 255 - map(value) : map;
}

export function continuousVOI(image: IImage, viewport: CPUFallbackViewport) {
  computeAutoVoi(viewport, image);
  const map = getPreScaledVOIFunction(viewport);
  if (image.isPreScaled || image.color) return map;
  const modality = getModalityLut(
    image.slope ?? 1,
    image.intercept ?? 0,
    viewport.modalityLUT
  );
  return (value: number) => map(modality(value));
}
