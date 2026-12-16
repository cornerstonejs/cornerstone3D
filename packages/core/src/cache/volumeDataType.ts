import type {
  IImageVolume,
  Metadata,
  PixelDataTypedArrayString,
} from '../types';
import { ImageQualityStatus } from '../enums';
import cache from './cache';
import getScalingParameters from '../utilities/getScalingParameters';
import { getScalingMode } from '../utilities/getScalingMode';
import { hasFloatScalingParameters } from '../utilities/hasFloatScalingParameters';
import { canRenderFloatTextures } from '../init';

/** The VTK mappers allocate from imageData. A completed stream can use a
 * narrower upload type than the stable type of its CPU volume reads. */
export function getVolumeTextureDataType(
  volume: IImageVolume
): PixelDataTypedArrayString {
  const upload = volume.imageData?.get?.('dataType') as
    | { dataType?: PixelDataTypedArrayString }
    | undefined;
  return upload?.dataType ?? volume.dataType;
}

/**
 * Choose a type that covers the scaled range of every frame. For an
 * integer CT whose metadata would require a float, use the measured
 * range only when all full-resolution frames are already decoded and
 * scaled. A cached subset cannot establish the range of a volume.
 *
 * @param imageIds - All frames, including every dimension group.
 * @param volumeMetadata - The metadata of the volume (`makeVolumeMetadata`).
 * @returns The array type of the volume.
 */
export function getVolumeDataType(
  imageIds: string[],
  volumeMetadata: Metadata
): PixelDataTypedArrayString {
  const { BitsAllocated } = volumeMetadata;
  switch (BitsAllocated) {
    case 8:
    case 16: {
      const { min, max, fractional } = getSeriesRange(volumeMetadata, imageIds);
      if (fractional) return 'Float32Array';
      if (
        (volumeMetadata.BitsStored ?? BitsAllocated) <= 8 &&
        min >= 0 &&
        max <= 255
      ) {
        return 'Uint8Array';
      }
      if (min >= 0 && max <= 65535) {
        return 'Uint16Array';
      }
      if (min >= -32768 && max <= 32767) {
        return 'Int16Array';
      }
      // A CT may advertise 16 stored bits yet use far less of that range.
      // Only narrow once every frame has a final, measured scaled range.
      if (BitsAllocated === 16 && decodedCTFitsInt16(imageIds)) {
        return 'Int16Array';
      }
      return 'Float32Array';
    }

    case 24:
      return 'Uint8Array';

    case 32:
      return 'Float32Array';

    case 64:
      return 'Float64Array';

    default:
      throw new Error(
        `Bits allocated of ${BitsAllocated} is not defined to generate scalarData for the volume.`
      );
  }
}

/** Validate the pixels against the scaling used at decode time. Metadata
 * alone cannot prove that a previously requested float stream now fits. */
export function decodedCTFitsInt16(imageIds: string[]): boolean {
  return imageIds.length > 0 && imageIds.every(fitsDecodedInt16);
}

function fitsDecodedInt16(imageId: string): boolean {
  const image = cache.getImage(imageId, ImageQualityStatus.FULL_RESOLUTION);
  if (
    !image ||
    image.imageQualityPending ||
    (image.imageQualityStatus != null &&
      image.imageQualityStatus !== ImageQualityStatus.FULL_RESOLUTION) ||
    !image.preScale?.scaled
  )
    return false;

  const { minPixelValue: min, maxPixelValue: max, dataType } = image;
  const applied = image.preScale.scalingParameters;
  const params = getScalingParameters(imageId);
  return (
    params.modality === 'CT' &&
    !hasFloatScalingParameters(params) &&
    applied?.rescaleSlope === params.rescaleSlope &&
    applied?.rescaleIntercept === params.rescaleIntercept &&
    (dataType === 'Int16Array' ||
      dataType === 'Uint16Array' ||
      dataType === 'Uint8Array') &&
    Number.isInteger(min) &&
    Number.isInteger(max) &&
    min >= -32768 &&
    min <= max &&
    max <= 32767
  );
}

/**
 * Check every frame's metadata once. A single non-integral slope or
 * reversed range anywhere in the series can widen the whole volume.
 */
function getSeriesRange(
  { BitsAllocated, BitsStored, PixelRepresentation },
  imageIds: string[]
) {
  const bits = BitsStored || BitsAllocated;
  const signed = PixelRepresentation === 1;
  const storedMin = signed ? -(2 ** (bits - 1)) : 0;
  const storedMax = storedMin + 2 ** bits - 1;
  let min = Infinity;
  let max = -Infinity;
  const allowFloat = canRenderFloatTextures();
  for (const imageId of imageIds) {
    const params = getScalingParameters(imageId);
    if (hasFloatScalingParameters(params)) {
      if (allowFloat) return { fractional: true, min, max };
      // The worker returns this frame unscaled without float rendering.
      min = Math.min(min, storedMin);
      max = Math.max(max, storedMax);
      continue;
    }
    const mode = getScalingMode(params);
    const factor = mode === 'PT_SUV' ? params.suvbw : 1;
    const slope =
      mode === 'RTDOSE'
        ? params.doseGridScaling
        : (params.rescaleSlope ?? 1) * factor;
    const intercept =
      mode === 'RTDOSE' ? 0 : (params.rescaleIntercept ?? 0) * factor;
    const a = storedMin * slope + intercept;
    const b = storedMax * slope + intercept;
    min = Math.min(min, a, b);
    max = Math.max(max, a, b);
  }
  return { min, max, fractional: false };
}
