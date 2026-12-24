import { Enums } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import getWorldGrid from './getWorldGrid';

const { CalibrationTypes } = Enums;

/** Image index points, column first: `[i, j]` or `[i, j, k]`. */
type IndexHandles = ReadonlyArray<Types.Point2 | Types.Point3>;
const PIXEL_UNITS = 'px';
const VOXEL_UNITS = 'voxels';
/**
 * DICOM Region Data Types as defined in the DICOM standard
 * https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.8.5.5.html#sect_C.8.5.5.1.2
 */
const SUPPORTED_REGION_DATA_TYPES = [
  1, // Tissue
  2, // Color Flow
  3, // PW Spectral Doppler
  4, // CW Spectral Doppler
];

const SUPPORTED_PROBE_VARIANT = [
  '4,3', // x: seconds & y : cm
  '4,7', // x: seconds & y : cm/sec
  '4,-1', // x: seconds & y : mV (ECG)
  '-2,-1', // x: ms & y : mV (ECG)
];

/**
 * DICOM Pixel Physical Units as defined in the DICOM standard
 * https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.8.5.5.html#sect_C.8.5.5.1.6
 */
const UNIT_MAPPING = {
  0: 'px',
  1: 'percent',
  2: 'dB',
  3: 'cm',
  4: 'seconds',
  5: 'hertz',
  6: 'dB/seconds',
  7: 'cm/sec',
  8: 'cm\xb2',
  9: 'cm\xb2/s',
  0xc: 'degrees',
  /** Extension for ECG amplitude (not in DICOM table). */
  [-1]: 'mV',
  /** Extension for ECG time in milliseconds (not in DICOM table). */
  [-2]: 'ms',
};

const EPS = 1e-3;
const SQUARE = '\xb2';

// everything except REGION/Uncalibrated
const types = [
  CalibrationTypes.ERMF,
  CalibrationTypes.USER,
  CalibrationTypes.ERROR,
  CalibrationTypes.PROJECTION,
  CalibrationTypes.CALIBRATED,
  CalibrationTypes.UNKNOWN,
];

/**
 * Extracts the calibrated length units, area units, and the scale
 * for converting from internal spacing to image spacing.
 *
 * A region whose two axes have different units, for example an ECG region in
 * ms and mV, gives no length calibration, so the length is in pixels.
 * `UltrasoundDirectionalTool` measures along one axis of such a region.
 *
 * @param handles - to detect if spacing information is different between points
 * @param image - to extract the calibration from
 * @returns Object containing the units, area units, and scale
 */
const getCalibratedLengthUnitsAndScale = (image, handles: IndexHandles) => {
  const { calibration, hasPixelSpacing, spacing = [1, 1, 1] } = image;
  let unit = hasPixelSpacing ? 'mm' : PIXEL_UNITS;
  const volumeUnit = hasPixelSpacing ? 'mm\xb3' : VOXEL_UNITS;
  let areaUnit = unit + SQUARE;
  const baseScale = calibration?.scale || 1;
  let scale = baseScale / (calibration?.columnPixelSpacing || spacing[0]);
  let scaleY = baseScale / (calibration?.rowPixelSpacing || spacing[1]);
  let scaleZ = baseScale / spacing[2];
  let calibrationType = '';

  if (
    !calibration ||
    (!calibration.type && !calibration.sequenceOfUltrasoundRegions)
  ) {
    return { unit, areaUnit, scale, scaleY, scaleZ, volumeUnit };
  }

  if (types.includes(calibration?.type)) {
    calibrationType = calibration.type;
  }

  if (calibration.type === CalibrationTypes.UNCALIBRATED) {
    return {
      unit: PIXEL_UNITS,
      areaUnit: PIXEL_UNITS + SQUARE,
      scale,
      scaleY,
      scaleZ,
      volumeUnit: VOXEL_UNITS,
    };
  }

  if (calibration.sequenceOfUltrasoundRegions) {
    const region = calibration.sequenceOfUltrasoundRegions.find(
      (region) =>
        handles.every(
          (handle) =>
            handle[0] >= region.regionLocationMinX0 &&
            handle[0] <= region.regionLocationMaxX1 &&
            handle[1] >= region.regionLocationMinY0 &&
            handle[1] <= region.regionLocationMaxY1
        ) &&
        (SUPPORTED_REGION_DATA_TYPES.includes(region.regionDataType) ||
          SUPPORTED_PROBE_VARIANT.includes(
            `${region.physicalUnitsXDirection},${region.physicalUnitsYDirection}`
          ))
    );

    if (
      region &&
      region.physicalUnitsXDirection === region.physicalUnitsYDirection
    ) {
      const physicalDeltaX = Math.abs(region.physicalDeltaX);
      const physicalDeltaY = Math.abs(region.physicalDeltaY);
      scale = 1 / physicalDeltaX;
      scaleY = 1 / physicalDeltaY;

      // 1 to 1 aspect ratio, we use just one of them
      calibrationType = 'US Region';
      unit = UNIT_MAPPING[region.physicalUnitsXDirection] || 'unknown';
      areaUnit = unit + SQUARE;
    }
  }

  return {
    unit: unit + (calibrationType ? ` ${calibrationType}` : ''),
    areaUnit: areaUnit + (calibrationType ? ` ${calibrationType}` : ''),
    volumeUnit: volumeUnit + (calibrationType ? ` ${calibrationType}` : ''),
    scale,
    scaleY,
    scaleZ,
  };
};

/**
 * Converts an in-plane world area to the `areaUnit` of `calibrate`.
 *
 * The world area divides by the i and j steps of the grid in the world to give
 * pixels², then by `scale` (i) and `scaleY` (j). Because the result is a
 * product, it does not depend on which world side pairs with i or j. A
 * width/height pairing would matter only when the scale does not come from
 * `spacing`: an ultrasound region, or a calibration with its own column/row
 * pixel spacing.
 *
 * @param calibrate - the result of `getCalibratedLengthUnitsAndScale`
 * @returns the area in the calibrated area unit
 */
const getCalibratedWorldArea = (
  image,
  calibrate: { scale: number; scaleY: number },
  worldArea: number
) => {
  const { spacing = [1, 1, 1] } = getWorldGrid(image);
  return (
    worldArea / (spacing[0] * calibrate.scale * spacing[1] * calibrate.scaleY)
  );
};

const getCalibratedProbeUnitsAndValue = (image, handles: IndexHandles) => {
  const [imageIndex] = handles;
  const { calibration } = image;
  let units = ['raw'];
  let values = [null];
  let calibrationType = '';

  if (
    !calibration ||
    (!calibration.type && !calibration.sequenceOfUltrasoundRegions)
  ) {
    return { units, values };
    // Todo: add support for other scenarios
  }

  if (calibration.sequenceOfUltrasoundRegions) {
    const supportedRegionsMetadata =
      calibration.sequenceOfUltrasoundRegions.filter(
        (region) =>
          (SUPPORTED_REGION_DATA_TYPES.includes(region.regionDataType) ||
            SUPPORTED_PROBE_VARIANT.includes(
              `${region.physicalUnitsXDirection},${region.physicalUnitsYDirection}`
            )) &&
          SUPPORTED_PROBE_VARIANT.includes(
            `${region.physicalUnitsXDirection},${region.physicalUnitsYDirection}`
          )
      );

    if (!supportedRegionsMetadata?.length) {
      return { units, values };
    }

    const region = supportedRegionsMetadata.find(
      (region) =>
        imageIndex[0] >= region.regionLocationMinX0 &&
        imageIndex[0] <= region.regionLocationMaxX1 &&
        imageIndex[1] >= region.regionLocationMinY0 &&
        imageIndex[1] <= region.regionLocationMaxY1
    );

    if (!region) {
      return { units, values };
    }

    // Todo: I think this is a ok assumption for now that if the referencePixelX0 and referencePixelY0
    // are not defined, then we can assume 0 for them
    const { referencePixelX0 = 0, referencePixelY0 = 0 } = region;
    const { physicalDeltaX, physicalDeltaY } = region;
    // Reference Pixel Physical Value X/Y (0018,6028)/(0018,602A): the physical
    // value at the reference pixel. The metadata providers give the Tags name;
    // an application's own metadata can have the DICOM keyword.
    const referenceValueX =
      region.referencePhysicalPixelValueX ??
      region.referencePixelPhysicalValueX ??
      0;
    const referenceValueY =
      region.referencePhysicalPixelValueY ??
      region.referencePixelPhysicalValueY ??
      0;

    const yValue =
      referenceValueY +
      (imageIndex[1] - region.regionLocationMinY0 - referencePixelY0) *
        physicalDeltaY;

    const xValue =
      referenceValueX +
      (imageIndex[0] - region.regionLocationMinX0 - referencePixelX0) *
        physicalDeltaX;

    calibrationType =
      region.physicalUnitsYDirection === -1 ? 'ECG Region' : 'US Region';
    values = [xValue, yValue];
    units = [
      UNIT_MAPPING[region.physicalUnitsXDirection] ?? 'unknown',
      UNIT_MAPPING[region.physicalUnitsYDirection] ?? 'unknown',
    ];
  }

  return {
    units,
    values,
    calibrationType,
  };
};

/** Gets the aspect ratio of the screen display relative to the image
 * display in order to square up measurement values.
 * That is, suppose the spacing on the image is 1, 0.5 (x,y spacing)
 * This is displayed at 1, 1 spacing on screen, then the
 * aspect value will be 1/0.5 = 2
 */
const getCalibratedAspect = (image) => image.calibration?.aspect || 1;

export {
  getCalibratedLengthUnitsAndScale,
  getCalibratedWorldArea,
  getCalibratedAspect,
  getCalibratedProbeUnitsAndValue,
};
