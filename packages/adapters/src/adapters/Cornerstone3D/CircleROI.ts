import { utilities } from '@dcmjs-org/dcmjs';
import MeasurementReport from './MeasurementReport';
import BaseAdapter3D from './BaseAdapter3D';
import { toScoord, toNumericValue, getValidatedNumericValue } from '../helpers';
import { extractAllNUMGroups, restoreAdditionalMetrics } from './metricHandler';
import { mapUnitToUCUM } from './unitMapper';

const { Circle: TID300Circle } = utilities.TID300;

class CircleROI extends BaseAdapter3D {
  static {
    this.init('CircleROI', TID300Circle);
    this.registerLegacy();
  }

  /** Gets the measurement data for cornerstone, given DICOM SR measurement data. */
  static getMeasurementData(
    MeasurementGroup,
    sopInstanceUIDToImageIdMap,
    metadata
  ) {
    const {
      state,
      NUMGroup,
      worldCoords,
      statsTargetId,
      ReferencedFrameNumber,
    } = MeasurementReport.getSetupMeasurementData(
      MeasurementGroup,
      sopInstanceUIDToImageIdMap,
      metadata,
      this.toolType
    );
    const allNUMGroups = extractAllNUMGroups(MeasurementGroup, statsTargetId);
    const measurementNUMGroups = allNUMGroups[statsTargetId] || {};
    state.annotation.data = {
      ...state.annotation.data,
      handles: {
        ...state.annotation.data.handles,
        points: worldCoords,
      },
      frameNumber: ReferencedFrameNumber,
    };
    if (statsTargetId) {
      const metrics = restoreAdditionalMetrics(measurementNUMGroups);
      // The tool recomputes its stats only when the units are missing, so a
      // restored radius is shown as is. SRs written before the radius was
      // stored carry only the perimeter, which gives it.
      const radius = metrics.radius ?? (metrics.perimeter ?? 0) / (2 * Math.PI);
      state.annotation.data.cachedStats = {
        [statsTargetId]: {
          area: NUMGroup
            ? toNumericValue(NUMGroup.MeasuredValueSequence.NumericValue)
            : 0,
          perimeter: 0,
          ...metrics,
          radius,
          radiusUnit: metrics.radiusUnit ?? metrics.unit,
        },
      };
    }

    return state;
  }

  /**
   * Gets the TID 300 representation of a circle, given the cornerstone representation.
   *
   * @param {Object} tool
   * @returns
   */
  static getTID300RepresentationArguments(tool, is3DMeasurement = false) {
    const { data, finding, findingSites, metadata } = tool;
    const { cachedStats = {}, handles } = data;

    const { referencedImageId } = metadata;
    const scoordProps = {
      is3DMeasurement,
      referencedImageId,
    };

    // Using image coordinates for 2D points
    const center = toScoord(scoordProps, handles.points[0]);
    const end = toScoord(scoordProps, handles.points[1]);

    const {
      area,
      radius,
      max,
      min,
      stdDev,
      mean,
      modalityUnit,
      radiusUnit,
      areaUnit,
    } = super.getCachedStats(cachedStats, metadata);

    // dcmjs writes the circle's SCOORD inside the first measurement it keeps.
    // When no radius was cached (for example, calculateStats is disabled),
    // use the world (mm) distance between the handles so the circle is
    // still exported.
    const hasCachedRadius = getValidatedNumericValue(radius) !== undefined;
    const [centerWorld, endWorld] = handles.points;
    const exportRadius = hasCachedRadius
      ? radius
      : Math.hypot(
          endWorld[0] - centerWorld[0],
          endWorld[1] - centerWorld[1],
          endWorld[2] - centerWorld[2]
        );
    const exportRadiusUnit = hasCachedRadius ? radiusUnit : 'mm';
    const perimeter = 2 * Math.PI * exportRadius;

    return {
      area: getValidatedNumericValue(area),
      areaUnit,
      perimeter: getValidatedNumericValue(perimeter),
      // 2*pi*radius has the radius unit; dcmjs defaults the perimeter to mm
      unit: exportRadiusUnit,
      modalityUnit: mapUnitToUCUM(modalityUnit),
      radiusUnit: exportRadiusUnit,
      radius: getValidatedNumericValue(exportRadius),
      max: getValidatedNumericValue(max),
      min: getValidatedNumericValue(min),
      stdDev: getValidatedNumericValue(stdDev),
      mean: getValidatedNumericValue(mean),
      points: [center, end],
      trackingIdentifierTextValue: this.trackingIdentifierTextValue,
      finding,
      findingSites: findingSites || [],
      ReferencedFrameOfReferenceUID: is3DMeasurement
        ? metadata.FrameOfReferenceUID
        : null,
      use3DSpatialCoordinates: is3DMeasurement,
    };
  }
}

export default CircleROI;
