import type {
  IImageVolume,
  IImage,
  Metadata,
  ScalingParameters,
  PixelDataTypedArrayString,
} from '../types';
import { ImageQualityStatus } from '../enums';
import cache from './cache';
import getScalingParameters from '../utilities/getScalingParameters';
import { getScalingMode } from '../utilities/getScalingMode';
import { hasFloatScalingParameters } from '../utilities/hasFloatScalingParameters';
import { canRenderFloatTextures } from '../init';
import { coreLog } from '../utilities/logger';

const log = coreLog.getLogger('cache', 'volumeDataType');

// Integer types selected by typeFromSeries for monochrome images, from the
// narrowest to the widest.
const integerRanges: Partial<
  Record<PixelDataTypedArrayString, [number, number]>
> = {
  Uint8Array: [0, 255],
  Uint16Array: [0, 65535],
  Int16Array: [-32768, 32767],
};

/** The VTK mappers allocate from imageData. A stream may use a narrower
 * upload type than the array used for CPU volume reads. */
export function getVolumeTextureDataType(
  volume: IImageVolume
): PixelDataTypedArrayString {
  const upload = volume.imageData?.get?.('dataType') as
    | { dataType?: PixelDataTypedArrayString }
    | undefined;
  return upload?.dataType ?? volume.dataType;
}

/** The values that a volume has to hold. */
type ValueRange = {
  min: number;
  max: number;
  /** Whether a value between the two has a fraction. */
  fractional?: boolean;
};

/**
 * The narrowest type that holds every value of a type and the given values as
 * well. It is the type itself when nothing wider is needed, as for any float.
 */
export function widenDataType(
  type: PixelDataTypedArrayString,
  { min, max, fractional }: ValueRange
): PixelDataTypedArrayString {
  const range = integerRanges[type];

  if (!range) {
    return type;
  }

  if (fractional || !Number.isInteger(min) || !Number.isInteger(max)) {
    return 'Float32Array';
  }

  const holds = (candidate: [number, number]) =>
    candidate[0] <= Math.min(min, range[0]) &&
    candidate[1] >= Math.max(max, range[1]);
  const types = Object.keys(integerRanges) as PixelDataTypedArrayString[];

  return types.find((name) => holds(integerRanges[name])) ?? 'Float32Array';
}

/**
 * The type that a volume of the given type needs to hold a decoded frame. The
 * header of a series does not always describe its pixels: a CT can hold values
 * above its stored bits, and a loader can scale the pixels itself. The frame
 * reports its array and its extrema, so this costs constant time, even when
 * only a part of the series has been decoded.
 */
export function widenDataTypeForFrame(
  type: PixelDataTypedArrayString,
  image: IImage | undefined
): PixelDataTypedArrayString {
  const stored =
    image?.dataType ??
    (image?.voxelManager?.getWritableScalarData?.()?.constructor
      .name as PixelDataTypedArrayString);
  let needed = type;

  if (stored === 'Float64Array') {
    needed = stored;
  } else if (integerRanges[type] && image) {
    const { minPixelValue: min, maxPixelValue: max } = image;

    // Both extrema can be whole numbers while a value between them is not, so
    // a float frame counts as fractional.
    if (stored === 'Float32Array') {
      needed = stored;
    } else if (Number.isFinite(min) && Number.isFinite(max)) {
      needed = widenDataType(type, { min, max });
    }
  }

  if (needed !== type) {
    log.warn(
      `Decoded range [${image.minPixelValue}, ${image.maxPixelValue}] in a ${stored} exceeds the ${type} selected from the header. Using ${needed} for the volume.`
    );
  }

  return needed;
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
  // The bits of a palette image are those of its indices, and the loader gives
  // the colours that they stand for, in bytes.
  const type =
    volumeMetadata.PhotometricInterpretation === 'PALETTE COLOR'
      ? 'Uint8Array'
      : typeFromSeries(imageIds, volumeMetadata);
  if ((volumeMetadata.SamplesPerPixel ?? 1) !== 1) {
    return type;
  }
  // A cached frame is readable before load() and a synchronous volume
  // never receives a streaming callback. Check its decoded values now.
  return imageIds.reduce<PixelDataTypedArrayString>(
    (widest, id) => widenDataTypeForFrame(widest, cache.getImage(id)),
    type
  );
}

function typeFromSeries(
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

/** Only an integral, constant CT offset may start a compact GPU stream.
 * Every cached and arriving frame is checked before upload. CPU reads use
 * the conservative volume type regardless of the current texture format. */
export function canStreamCTAsInt16(imageIds: string[]): boolean {
  let offset: number;
  return (
    imageIds.length > 0 &&
    imageIds.every((id) => {
      const params = getScalingParameters(id);
      offset ??= params.rescaleIntercept;
      if (
        params.modality !== 'CT' ||
        params.rescaleSlope !== 1 ||
        !Number.isInteger(offset) ||
        params.rescaleIntercept !== offset
      )
        return false;
      const image = cache.getImage(id);
      return !image || fitsCTFrame(image, params);
    })
  );
}

function fitsDecodedInt16(imageId: string): boolean {
  const image = cache.getImage(imageId, ImageQualityStatus.FULL_RESOLUTION);
  return (
    !!image &&
    !image.imageQualityPending &&
    (image.imageQualityStatus == null ||
      image.imageQualityStatus === ImageQualityStatus.FULL_RESOLUTION) &&
    fitsCTFrame(image, getScalingParameters(imageId))
  );
}

// A progressive frame can fit the current upload before it establishes
// the final range. Keep the quality requirement in fitsDecodedInt16 only.
export function fitsCTFrame(image: IImage, params: ScalingParameters): boolean {
  if (!image?.preScale?.scaled) return false;

  const { minPixelValue: min, maxPixelValue: max, dataType } = image;
  const applied = image.preScale.scalingParameters;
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
