import MeasurementReport from './MeasurementReport';
import {
  joinContourRings,
  splitContourRings,
  restoreHoleControls,
} from './contourRings';
import { vec3 } from 'gl-matrix';
import BaseAdapter3D from './BaseAdapter3D';
import { extractAllNUMGroups, restoreAdditionalMetrics } from './metricHandler';
import { mapUnitToUCUM } from './unitMapper';
import { toScoords, toArray, toNumericValue } from '../helpers';
import ControlPointPolyline from './ControlPointPolyline';
import {
  CONTOUR_RINGS_CODE,
  HOLE_CONTROLS_CODE,
  SPLINE_TYPE_CODE,
} from './constants';

/** Contour/polyline SR logic is shared by LivewireContour, registered as a subtype. */
class PlanarFreehandROI extends BaseAdapter3D {
  public static closedContourThreshold = 1e-5;

  static {
    this.init('PlanarFreehandROI', ControlPointPolyline);
    PlanarFreehandROI.registerSubType(PlanarFreehandROI, 'LivewireContour');
    PlanarFreehandROI.registerSubType(PlanarFreehandROI, 'SplineROI');
  }

  /**
   * Restores a PlanarFreehandROI annotation from a TID 1500 measurement group:
   * the contour, its control points and spline type, and the stats with their
   * units. The perimeter of an open contour is restored as its length.
   */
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

    const distanceBetweenFirstAndLastPoint = vec3.distance(
      worldCoords[worldCoords.length - 1],
      worldCoords[0]
    );

    let isOpenContour = true;

    // If the contour is closed, this should have been encoded as exactly the same point, so check for a very small difference.
    if (distanceBetweenFirstAndLastPoint < this.closedContourThreshold) {
      isOpenContour = false;
    }

    // Use decoded control points when present (CONTROL_POINTS_CODE SCOORD); otherwise fallback for open contours.
    let points = state.annotation.data.handles?.points ?? [];
    if (isOpenContour && points.length === 0) {
      points = [worldCoords[0], worldCoords[worldCoords.length - 1]];
    }

    const allNUMGroups = extractAllNUMGroups(MeasurementGroup, statsTargetId);
    const measurementNUMGroups = allNUMGroups[statsTargetId] || {};
    const SPLINE_TYPE = {
      CodingSchemeDesignator: SPLINE_TYPE_CODE.schemeDesignator,
      CodeValue: SPLINE_TYPE_CODE.value,
    };
    const numSeq = NUMGroup
      ? toArray((NUMGroup as Record<string, unknown>).ContentSequence)
      : [];
    const mgContentSeq = toArray(
      (MeasurementGroup as Record<string, unknown>).ContentSequence
    );
    // Holes come only from the ContourRings item. Separate boundaries are
    // never turned into holes because one encloses another.
    const ringItem = mgContentSeq.find((item) =>
      MeasurementReport.codeValueMatch(item, {
        CodeValue: CONTOUR_RINGS_CODE.value,
        CodingSchemeDesignator: CONTOUR_RINGS_CODE.schemeDesignator,
      })
    );
    const region =
      !isOpenContour && splitContourRings(worldCoords, ringItem?.TextValue);
    if (region) {
      const controls = mgContentSeq.find((item) =>
        MeasurementReport.codeValueMatch(item, {
          CodeValue: HOLE_CONTROLS_CODE.value,
          CodingSchemeDesignator: HOLE_CONTROLS_CODE.schemeDesignator,
        })
      );
      restoreHoleControls(
        region.holes,
        controls?.TextValue,
        state.annotation.metadata.referencedImageId
      );
    }
    if (!isOpenContour && !region) {
      worldCoords.pop(); // Remove the repeated closing point of a single boundary.
    }
    const splineTypeItem =
      numSeq.find((item) =>
        MeasurementReport.codeValueMatch(item, SPLINE_TYPE)
      ) ??
      mgContentSeq.find((item) =>
        MeasurementReport.codeValueMatch(item, SPLINE_TYPE)
      );

    state.annotation.data = {
      ...state.annotation.data,
      contour: region || { polyline: worldCoords, closed: !isOpenContour },
      handles: {
        ...state.annotation.data.handles,
        points,
      },
      frameNumber: ReferencedFrameNumber,
      ...(splineTypeItem && {
        spline: { type: splineTypeItem.TextValue },
      }),
    };

    if (statsTargetId) {
      const { perimeter, ...metrics } =
        restoreAdditionalMetrics(measurementNUMGroups);
      // dcmjs writes the length of an open contour as its perimeter
      const lengthStat = isOpenContour ? 'length' : 'perimeter';
      state.annotation.data.cachedStats = {
        [statsTargetId]: {
          ...(!isOpenContour && NUMGroup
            ? {
                area: toNumericValue(
                  NUMGroup.MeasuredValueSequence.NumericValue
                ),
              }
            : {}),
          ...metrics,
          // An SR may store the length of an open contour as a Length item
          ...(perimeter === undefined ? {} : { [lengthStat]: perimeter }),
        },
      };
    }
    return state;
  }

  static getTID300RepresentationArguments(tool, is3DMeasurement = false) {
    const { data, finding, findingSites, metadata } = tool;

    const { handles } = data;
    const { polyline, closed } = data.contour;
    const isOpenContour = closed !== true;

    const { referencedImageId } = metadata;
    const scoordProps = {
      is3DMeasurement,
      referencedImageId,
    };

    const rings =
      !isOpenContour && data.contour.holes?.length
        ? joinContourRings(polyline, data.contour.holes, scoordProps)
        : undefined;
    const points = toScoords(scoordProps, rings?.path ?? polyline);

    if (!isOpenContour && !rings) {
      // Need to repeat the first point at the end of to have an explicitly closed contour.
      const firstPoint = points[0];
      points.push(firstPoint);
    }

    const controlPoints =
      handles?.points?.length && toScoords(scoordProps, handles.points);

    const {
      area,
      areaUnit,
      modalityUnit,
      perimeter,
      mean,
      max,
      stdDev,
      length,
      unit,
    } = super.getCachedStats(data.cachedStats, metadata);

    return {
      /** From cachedStats */
      points,
      controlPoints,
      ...(rings && {
        contourRings: rings.contourRings,
        holeControls: rings.holeControls,
      }),
      area,
      areaUnit,
      perimeter: perimeter ?? length,
      // without it, dcmjs labels the perimeter mm
      unit,
      modalityUnit: mapUnitToUCUM(modalityUnit),
      mean,
      max,
      stdDev,
      /** Other */
      splineType: data.spline?.type,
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

export default PlanarFreehandROI;
