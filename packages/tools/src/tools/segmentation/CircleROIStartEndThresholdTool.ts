import { getToolAnnotations } from '../../stateManagement/annotation/toolAnnotations';
import type { CachedStats } from '../../types/AnnotationTypes';
import type {
  MeasurementValues,
  ToolMeasurements,
} from '../../types/MeasurementResultTypes';
import {
  finite,
  intensityValues,
  present,
  text,
} from '../../stateManagement/annotation/measurementValues';
import { markMeasured } from '../../stateManagement/annotation/resultFreshness';
import {
  voxelSliceAxis,
  sliceAxis,
  sliceCoordinate,
  placeRangeHandles,
  rangeCoordinate,
  followThresholdHandles,
} from '../../utilities/planar/thresholdProjection';
import type { Types } from '@cornerstonejs/core';
import {
  getEnabledElement,
  utilities as csUtils,
  utilities as coreUtils,
} from '@cornerstonejs/core';

import { vec3 } from 'gl-matrix';
import { addAnnotation } from '../../stateManagement/annotation/annotationState';
import { isAnnotationLocked } from '../../stateManagement/annotation/annotationLocking';
import {
  drawCircle as drawCircleSvg,
  drawHandles as drawHandlesSvg,
} from '../../drawingSvg';
import { getViewportsWithToolToRender } from '../../utilities/viewportFilters';
import getViewportICamera from '../../utilities/getViewportICamera';
import getWorldWidthAndHeightFromTwoPoints from '../../utilities/planar/getWorldWidthAndHeightFromTwoPoints';
import throttle from '../../utilities/throttle';
import debounce from '../../utilities/debounce';
import {
  hideElementCursor,
  resetElementCursor,
} from '../../cursors/elementCursor';
import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';
import {
  triggerAnnotationCompleted,
  triggerAnnotationModified,
} from '../../stateManagement/annotation/helpers/state';
import type {
  PublicToolProps,
  ToolProps,
  EventTypes,
  SVGDrawingHelper,
  Annotation,
} from '../../types';
import type {
  CircleROIStartEndThresholdAnnotation,
  ROICachedStats,
} from '../../types/ToolSpecificAnnotationTypes';
import CircleROITool from '../annotation/CircleROITool';
import type { StyleSpecifier } from '../../types/AnnotationStyle';
import {
  getCanvasCircleCorners,
  getCanvasCircleRadius,
} from '../../utilities/math/circle';
import {
  getCalibratedLengthUnitsAndScale,
  getCalibratedWorldArea,
  getCalibratedAspect,
} from '../../utilities/getCalibratedUnits';
import { isViewportPreScaled } from '../../utilities/viewport/isViewportPreScaled';
import { pointInEllipse } from '../../utilities/math/ellipse';
import { BasicStatsCalculator } from '../../utilities/math/basic';

import { filterAnnotationsWithinSamePlane } from '../../utilities/planar';
import { getMeasuredUnit, trackSlices } from '../../internal/measuredUnit';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'tools.segmentation.CircleROIStartEndThresholdTool'
);

const { transformWorldToIndex } = csUtils;

class CircleROIStartEndThresholdTool extends CircleROITool {
  static toolName;

  /** One stored result as values of getMeasurements(). */
  static readMeasurement(stats: CachedStats): MeasurementValues | undefined {
    const values: ToolMeasurements['CircleROIStartEndThreshold'] = present({
      area: finite(stats.area),
      areaUnit: text(stats.areaUnit),
      ...intensityValues(stats),
    });
    return values.area === undefined && values.mean === undefined
      ? undefined
      : values;
  }

  _throttledCalculateCachedStats: Function;
  editData: {
    annotation: Annotation;
    viewportsToRender: Types.IViewport[];
    handleIndex?: number;
    newAnnotation?: boolean;
    hasMoved?: boolean;
  } | null;
  isDrawing: boolean;
  isHandleOutsideImage = false;

  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
      configuration: {
        //Simplified handles, if false (5 handles : center, top, bottom, left, right)
        simplified: true,
        // Whether to store point data in the annotation
        storePointData: false,
        numSlicesToPropagate: 10,
        calculatePointsInsideVolume: true,
        getTextLines: defaultGetTextLines,
        statsCalculator: BasicStatsCalculator,
        showTextBox: false,
        throttleTimeout: 100,
      },
    }
  ) {
    super(toolProps, defaultToolProps);

    if (this.configuration.calculatePointsInsideVolume) {
      this._throttledCalculateCachedStats = throttle(
        this._calculateCachedStatsTool,
        this.configuration.throttleTimeout,
        { trailing: true }
      );
    } else {
      this._throttledCalculateCachedStats = debounce(
        this._calculateCachedStatsTool,
        this.configuration.throttleTimeout
      );
    }
  }

  /**
   * Based on the current position of the mouse and the current imageId to create
   * a CircleROI Annotation and stores it in the annotationManager
   *
   * @param evt -  EventTypes.NormalizedMouseEventType
   * @returns The annotation object, or `null` when there is nothing to
   *   measure on this viewport because a configured `targetsFilter` selects
   *   no target on it (eg a PT only filter on a CT viewport).
   *
   */
  addNewAnnotation = (
    evt: EventTypes.InteractionEventType
  ): Annotation | null => {
    const eventDetail = evt.detail;
    const { currentPoints, element } = eventDetail;
    const worldPos = currentPoints.world;

    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;

    const camera = getViewportICamera(viewport);
    const { viewPlaneNormal, viewUp } = camera;

    // Resolve the target before any drawing state is set, so that a viewport
    // with nothing to measure leaves the tool untouched rather than stuck
    // mid-draw with no editData for cancel() to unwind.
    const target = this.getTargetVolume(viewport);
    if (!target) {
      return null;
    }

    const volumeId = csUtils.getVolumeId(target.targetId);
    const imageVolume = target.imageVolume;
    const referencedImageId = csUtils.getClosestImageId(
      imageVolume,
      worldPos,
      viewPlaneNormal
    );

    this.isDrawing = true;

    const spacingInNormal = csUtils.getSpacingInNormalDirection(
      imageVolume,
      viewPlaneNormal
    );

    const startCoord = this._getStartCoordinate(
      worldPos,
      spacingInNormal,
      viewPlaneNormal
    );

    // We cannot simply add numSlicesToPropagate to startIndex because
    // the order of imageIds can be from top to bottom or bottom to top and
    // we want to make sure it is always propagated in the direction of the
    // view and also to make sure we don't go out of bounds.
    const endCoord = this._getEndCoordinate(
      worldPos,
      spacingInNormal,
      viewPlaneNormal
    );

    const FrameOfReferenceUID = viewport.getFrameOfReferenceUID();
    const { displaySetId, dimensionGroupNumber } = viewport.getViewReference({
      volumeId,
    });

    let points;
    if (this.configuration.simplified) {
      points = [[...worldPos], [...worldPos]] as [Types.Point3, Types.Point3];
    } else {
      points = [
        [...worldPos], // center
        [...worldPos], // top
        [...worldPos], // bottom
        [...worldPos], // left
        [...worldPos], // right
      ] as [
        Types.Point3,
        Types.Point3,
        Types.Point3,
        Types.Point3,
        Types.Point3,
      ];
    }

    const annotation: CircleROIStartEndThresholdAnnotation = {
      highlighted: true,
      invalidated: true,
      metadata: {
        toolName: this.getToolName(),
        viewPlaneNormal: <Types.Point3>[...viewPlaneNormal],
        viewUp: <Types.Point3>[...viewUp],
        FrameOfReferenceUID,
        referencedImageId,
        volumeId,
        spacingInNormal,
        displaySetId,
        dimensionGroupNumber,
      },
      data: {
        label: '',
        startCoordinate: startCoord,
        endCoordinate: endCoord,

        handles: {
          textBox: {
            hasMoved: false,
            worldPosition: <Types.Point3>[0, 0, 0],
            worldBoundingBox: {
              topLeft: <Types.Point3>[0, 0, 0],
              topRight: <Types.Point3>[0, 0, 0],
              bottomLeft: <Types.Point3>[0, 0, 0],
              bottomRight: <Types.Point3>[0, 0, 0],
            },
          },
          points,
          activeHandleIndex: null,
        },
        cachedStats: {
          pointsInVolume: [],
          projectionPoints: [],
          statistics: [],
        },
      },
    };

    // update the projection points in 3D space, since we are projecting
    // the points to the slice plane, we need to make sure the points are
    // computed for later export
    this._computeProjectionPoints(annotation, imageVolume);

    if (!addAnnotation(annotation, element)) {
      this.isDrawing = false;
      return null;
    }

    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    this.editData = {
      annotation,
      viewportsToRender,
      newAnnotation: true,
      hasMoved: false,
    };

    this._activateDraw(element);
    this.beginAnnotation(element, annotation);
    hideElementCursor(element);

    evt.preventDefault();

    triggerAnnotationRender(viewportsToRender);

    return annotation;
  };

  _endCallback = (evt: EventTypes.InteractionEventType): void => {
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const { annotation, viewportsToRender, newAnnotation, hasMoved } =
      this.editData;
    const { data } = annotation;

    if (newAnnotation && !hasMoved) {
      return;
    }

    // Circle ROI tool should reset its highlight to false on mouse up (as opposed
    // to other tools that keep it highlighted until the user moves. The reason
    // is that we use top-left and bottom-right handles to define the circle,
    // and they are by definition not in the circle on mouse up.
    annotation.highlighted = false;
    data.handles.activeHandleIndex = null;

    this._deactivateModify(element);
    this._deactivateDraw(element);

    resetElementCursor(element);

    const enabledElement = getEnabledElement(element);

    this.editData = null;
    this.isDrawing = false;

    if (!this.finishAnnotation(element, annotation, newAnnotation)) return;

    const target = this.getTargetVolume(enabledElement?.viewport, annotation);
    // The range follows the drag before the handles go to their slice.
    this._computeProjectionPoints(
      annotation as CircleROIStartEndThresholdAnnotation,
      target?.imageVolume
    );
    const rangeNormal = annotation.metadata.viewPlaneNormal;
    placeRangeHandles(
      annotation,
      sliceCoordinate(
        data.startCoordinate as number | Types.Point3,
        rangeNormal
      ),
      sliceCoordinate(data.endCoordinate as number | Types.Point3, rangeNormal)
    );

    if (target) {
      this._computePointsInsideVolume(
        annotation,
        target.imageVolume,
        target.targetId,
        enabledElement
      );
    }

    triggerAnnotationRender(viewportsToRender);

    if (newAnnotation) {
      triggerAnnotationCompleted(annotation);
    } else {
      triggerAnnotationModified(annotation, element);
    }
    this.doneEditMemo();
  };

  /**
   * it is used to draw the circleROI annotation in each
   * request animation frame. It calculates the updated cached statistics if
   * data is invalidated and cache it.
   *
   * @param enabledElement - The Cornerstone's enabledElement.
   * @param svgDrawingHelper - The svgDrawingHelper providing the context for drawing.
   */
  renderAnnotation = (
    enabledElement: Types.IEnabledElement,
    svgDrawingHelper: SVGDrawingHelper
  ): boolean => {
    let renderStatus = false;
    const { viewport } = enabledElement;
    let annotations = getToolAnnotations(this.getToolName(), viewport.element);

    if (!annotations?.length) {
      return renderStatus;
    }

    const camera = getViewportICamera(viewport);

    annotations = filterAnnotationsWithinSamePlane(annotations, camera);

    const styleSpecifier: StyleSpecifier = {
      toolGroupId: this.toolGroupId,
      toolName: this.getToolName(),
      viewport: enabledElement.viewport,
      viewportId: enabledElement.viewport.id,
    };

    for (let i = 0; i < annotations.length; i++) {
      const annotation = annotations[i] as CircleROIStartEndThresholdAnnotation;

      const { annotationUID, data, metadata } = annotation;
      const { startCoordinate, endCoordinate } = data;
      const { points, activeHandleIndex } = data.handles;

      styleSpecifier.annotationUID = annotationUID;

      const lineWidth = this.getStyle('lineWidth', styleSpecifier, annotation);
      const lineDash = this.getStyle('lineDash', styleSpecifier, annotation);
      const color = this.getStyle('color', styleSpecifier, annotation);

      const canvasCoordinates: Types.Point2[] = points.map((p) =>
        viewport.worldToCanvas(p)
      );
      const center = canvasCoordinates[0];

      const radius = getCanvasCircleRadius([
        canvasCoordinates[0],
        canvasCoordinates[1],
      ]);
      const { centerPointRadius } = this.configuration;
      const canvasCorners = getCanvasCircleCorners([
        canvasCoordinates[0],
        canvasCoordinates[1],
      ]);
      // range of slices to render based on the start and end slice, like
      // np.arange

      const focalPoint = camera.focalPoint;

      const first = sliceCoordinate(startCoordinate, metadata.viewPlaneNormal);
      const last = sliceCoordinate(endCoordinate, metadata.viewPlaneNormal);
      const roundedStartCoordinate = coreUtils.roundToPrecision(first);
      const roundedEndCoordinate = coreUtils.roundToPrecision(last);

      const cameraCoordinate = rangeCoordinate(annotation, focalPoint);
      const roundedCameraCoordinate =
        coreUtils.roundToPrecision(cameraCoordinate);

      // if the focalpoint is outside the start/end coordinates, we don't render
      if (
        roundedCameraCoordinate <
          Math.min(roundedStartCoordinate, roundedEndCoordinate) ||
        roundedCameraCoordinate >
          Math.max(roundedStartCoordinate, roundedEndCoordinate)
      ) {
        continue;
      }
      // The middle of an even number of slices lies halfway between two of
      // them, and both count as the middle. The limit leaves out a third one.
      const middle = (first + last) / 2;
      const { spacingInNormal = 0, viewPlaneNormal } = metadata;
      const sliceStep =
        spacingInNormal * Math.abs(viewPlaneNormal[sliceAxis(viewPlaneNormal)]);
      const isMiddleSlice =
        roundedCameraCoordinate === coreUtils.roundToPrecision(middle) ||
        Math.abs(cameraCoordinate - middle) < 0.75 * sliceStep;

      if (annotation.invalidated) {
        this._throttledCalculateCachedStats(annotation, enabledElement);
      }

      // If rendering engine has been destroyed while rendering
      if (!viewport.getRenderingEngine()) {
        cs3dLogger.warn('Rendering Engine has been destroyed');
        return renderStatus;
      }

      let activeHandleCanvasCoords;

      if (
        !isAnnotationLocked(annotationUID) &&
        !this.editData &&
        activeHandleIndex !== null &&
        isMiddleSlice
      ) {
        if (this.configuration.simplified) {
          activeHandleCanvasCoords = [canvasCoordinates[activeHandleIndex]];
        } else {
          activeHandleCanvasCoords = canvasCoordinates;
        }
      }

      if (activeHandleCanvasCoords) {
        const handleGroupUID = '0';

        drawHandlesSvg(
          svgDrawingHelper,
          annotationUID,
          handleGroupUID,
          activeHandleCanvasCoords,
          {
            color,
          }
        );
      }

      let lineWidthToUse = lineWidth;
      let lineDashToUse = lineDash;

      if (isMiddleSlice) {
        lineWidthToUse = lineWidth;
        lineDashToUse = []; // Use solid line for real line
      } else {
        lineDashToUse = [5, 5]; // Use dashed line for projected lines
      }

      const circleUID = '0';
      drawCircleSvg(
        svgDrawingHelper,
        annotationUID,
        circleUID,
        center,
        radius,
        {
          color,
          lineDash: lineDashToUse,
          lineWidth: lineWidthToUse,
        }
      );
      // draw center point, if "centerPointRadius" configuration is valid.
      if (centerPointRadius > 0) {
        if (radius > 3 * centerPointRadius) {
          drawCircleSvg(
            svgDrawingHelper,
            annotationUID,
            `${circleUID}-center`,
            center,
            centerPointRadius,
            {
              color,
              lineDash,
              lineWidth,
            }
          );
        }
      }

      renderStatus = true;

      if (this.configuration.showTextBox) {
        const textLines = this.configuration.getTextLines(data, { metadata });
        if (!textLines || textLines.length === 0) {
          continue;
        }
        const linkAnchorPoints: Types.Point2[] = [
          canvasCoordinates[0],
          canvasCoordinates[1],
        ];
        if (
          !this.renderLinkedTextBoxAnnotation({
            enabledElement,
            svgDrawingHelper,
            annotation,
            styleSpecifier,
            textLines,
            canvasCoordinates: linkAnchorPoints,
            placementPoints: canvasCorners,
          })
        ) {
          continue;
        }
      }
    }
    return renderStatus;
  };

  /**
   * Computes one projected circle for each slice from the start coordinate
   * to the end coordinate, both included. See `getStartEndProjectionPoints`.
   */
  _computeProjectionPoints(
    annotation: CircleROIStartEndThresholdAnnotation,
    imageVolume?: Types.IImageVolume
  ): void {
    followThresholdHandles(annotation, imageVolume);
  }

  _computePointsInsideVolume(
    annotation,
    imageVolume,
    targetId,
    enabledElement
  ) {
    const { data, metadata } = annotation;
    const { viewPlaneNormal, viewUp } = metadata;
    const { viewport } = enabledElement;
    const projectionPoints = data.cachedStats.projectionPoints;

    const pointsInsideVolume: Types.PointInShape[][] = [];
    // On a view that is tilted against the volume axes, the projections are
    // less than one voxel apart on the projection axis, so two of them can
    // round to the same slice. Their circles are centred at different points,
    // so each can take in other voxels of that slice. Measure each voxel once.
    const measuredVoxelIndexes = new Set<number>();

    const image = this.getTargetImageData(targetId);

    const canvasCoordinates = data.handles.points.map((p) =>
      viewport.worldToCanvas(p)
    );

    const baseTopLeftCanvas = getCanvasCircleCorners([
      canvasCoordinates[0],
      canvasCoordinates[1],
    ])[0];
    const baseBottomRightCanvas = getCanvasCircleCorners([
      canvasCoordinates[0],
      canvasCoordinates[1],
    ])[1];

    const basePos1 = viewport.canvasToWorld(baseTopLeftCanvas);
    const basePos2 = viewport.canvasToWorld(baseBottomRightCanvas);

    const { worldWidth, worldHeight } = getWorldWidthAndHeightFromTwoPoints(
      viewPlaneNormal,
      viewUp,
      basePos1,
      basePos2
    );
    // The calibration compares the handles against the pixel bounds of the
    // ultrasound regions of the image, so it reads index coordinates, as the
    // other ROI tools pass.
    const indexCoordinates = data.handles.points.map((point) =>
      image.imageData.worldToIndex(point)
    );
    const measureInfo = getCalibratedLengthUnitsAndScale(
      image,
      indexCoordinates
    );
    const aspect = getCalibratedAspect(image);
    const area = Math.abs(
      ((Math.PI / 4) *
        getCalibratedWorldArea(image, measureInfo, worldWidth * worldHeight)) /
        aspect
    );

    const modalityUnitOptions = {
      isPreScaled: isViewportPreScaled(viewport, targetId),
      isSuvScaled: this.isSuvScaled(
        viewport,
        targetId,
        annotation.metadata.referencedImageId
      ),
    };

    // The modality has to come from the volume being measured - the
    // annotation metadata has no Modality, so reading it from there left PT
    // statistics unitless instead of SUV.
    const modality = imageVolume?.metadata?.Modality;

    const { slices, onSample } = trackSlices(
      this.configuration.statsCalculator.statsCallback
    );

    for (let i = 0; i < projectionPoints.length; i++) {
      // If image does not exists for the targetId, skip. This can be due
      // to various reasons such as if the target was a volumeViewport, and
      // the volumeViewport has been decached in the meantime.
      if (!imageVolume) {
        continue;
      }

      const centerWorld = projectionPoints[i][0];
      const currentCanvasCoordinates = projectionPoints[i].map((p) =>
        viewport.worldToCanvas(p)
      );

      const [topLeftCanvas, bottomRightCanvas] = <Array<Types.Point2>>(
        getCanvasCircleCorners([
          currentCanvasCoordinates[0],
          currentCanvasCoordinates[1],
        ])
      );

      const topLeftWorld = viewport.canvasToWorld(topLeftCanvas);
      const bottomRightWorld = viewport.canvasToWorld(bottomRightCanvas);

      const worldPos1 = topLeftWorld;
      const worldPos2 = bottomRightWorld;

      const { dimensions, direction, imageData, voxelManager } = imageVolume;

      const worldPos1Index = transformWorldToIndex(imageData, worldPos1);

      const worldProjectionPointIndex = transformWorldToIndex(
        imageData,
        centerWorld
      );

      const indexOfProjection = voxelSliceAxis(direction, viewPlaneNormal);

      worldPos1Index[0] = Math.floor(worldPos1Index[0]);
      worldPos1Index[1] = Math.floor(worldPos1Index[1]);
      worldPos1Index[2] = Math.floor(worldPos1Index[2]);

      worldPos1Index[indexOfProjection] =
        worldProjectionPointIndex[indexOfProjection];

      const worldPos2Index = transformWorldToIndex(imageData, worldPos2);

      worldPos2Index[0] = Math.floor(worldPos2Index[0]);
      worldPos2Index[1] = Math.floor(worldPos2Index[1]);
      worldPos2Index[2] = Math.floor(worldPos2Index[2]);

      worldPos2Index[indexOfProjection] =
        worldProjectionPointIndex[indexOfProjection];

      // Check if one of the indexes are inside the volume, this then gives us
      // Some area to do stats over.

      if (
        CircleROITool.isInsideVolume(dimensions, [
          worldPos1Index,
          worldPos2Index,
        ])
      ) {
        const iMin = Math.min(worldPos1Index[0], worldPos2Index[0]);
        const iMax = Math.max(worldPos1Index[0], worldPos2Index[0]);

        const jMin = Math.min(worldPos1Index[1], worldPos2Index[1]);
        const jMax = Math.max(worldPos1Index[1], worldPos2Index[1]);

        const kMin = Math.min(worldPos1Index[2], worldPos2Index[2]);
        const kMax = Math.max(worldPos1Index[2], worldPos2Index[2]);

        const boundsIJK = [
          [iMin, iMax],
          [jMin, jMax],
          [kMin, kMax],
        ] as [Types.Point2, Types.Point2, Types.Point2];

        const center = centerWorld as Types.Point3;

        const ellipseObj = {
          center,
          xRadius: Math.abs(topLeftWorld[0] - bottomRightWorld[0]) / 2,
          yRadius: Math.abs(topLeftWorld[1] - bottomRightWorld[1]) / 2,
          zRadius: Math.abs(topLeftWorld[2] - bottomRightWorld[2]) / 2,
        };

        const pointsInShape = voxelManager.forEach(onSample, {
          isInObject: (pointLPS, pointIJK) => {
            if (!pointInEllipse(ellipseObj, pointLPS)) {
              return false;
            }
            const voxelIndex =
              pointIJK[0] +
              pointIJK[1] * dimensions[0] +
              pointIJK[2] * dimensions[0] * dimensions[1];
            if (measuredVoxelIndexes.has(voxelIndex)) {
              return false;
            }
            measuredVoxelIndexes.add(voxelIndex);
            return true;
          },
          boundsIJK,
          imageData,
          returnPoints: this.configuration.storePointData,
        });
        if (pointsInShape) pointsInsideVolume.push(pointsInShape);
      }
    }
    const stats = this.configuration.statsCalculator.getStatistics();
    const modalityUnit = getMeasuredUnit(
      modality,
      annotation.metadata.referencedImageId,
      modalityUnitOptions,
      targetId,
      slices
    );
    data.cachedStats.pointsInVolume = pointsInsideVolume;
    data.cachedStats.statistics = {
      Modality: modality,
      area,
      mean: stats.mean?.value,
      stdDev: stats.stdDev?.value,
      max: stats.max?.value,
      statsArray: stats.array,
      areaUnit: measureInfo.areaUnit,
      modalityUnit,
    };
    markMeasured(annotation, data.cachedStats.statistics);
  }

  _calculateCachedStatsTool(annotation, enabledElement) {
    const data = annotation.data;

    const { viewport } = enabledElement;

    const { cachedStats } = data;
    const target = this.getTargetVolume(viewport, annotation);
    if (!target) return cachedStats;

    const { targetId, imageVolume } = target;
    this._computeProjectionPoints(annotation, imageVolume);

    this._computePointsInsideVolume(
      annotation,
      imageVolume,
      targetId,
      enabledElement
    );

    annotation.invalidated = false;

    triggerAnnotationModified(annotation, viewport.element);

    return cachedStats;
  }

  _getStartCoordinate(
    worldPos: Types.Point3,
    spacingInNormal: number,
    viewPlaneNormal: Types.Point3
  ): number | undefined {
    const numSlicesToPropagate = this.configuration.numSlicesToPropagate;

    const numSlicesToPropagateFromStart = Math.round(numSlicesToPropagate / 2);
    // get end position by moving from worldPos in the direction of viewplaneNormal
    // with amount of numSlicesToPropagate * spacingInNormal
    // Double precision: a float32 vec3 rounds large coordinates.
    const startPos = [0, 0, 0] as Types.Point3;
    vec3.scaleAndAdd(
      startPos,
      worldPos,
      viewPlaneNormal,
      numSlicesToPropagateFromStart * -spacingInNormal
    );

    const startCoord = sliceCoordinate(startPos, viewPlaneNormal);

    return startCoord;
  }

  _getEndCoordinate(
    worldPos: Types.Point3,
    spacingInNormal: number,
    viewPlaneNormal: Types.Point3
  ): number | undefined {
    const numSlicesToPropagate = this.configuration.numSlicesToPropagate;
    const numSlicesToPropagateToEnd =
      numSlicesToPropagate - Math.round(numSlicesToPropagate / 2);

    // get end position by moving from worldPos in the direction of viewplaneNormal
    // with amount of numSlicesToPropagate * spacingInNormal
    // Double precision: a float32 vec3 rounds large coordinates.
    const endPos = [0, 0, 0] as Types.Point3;
    vec3.scaleAndAdd(
      endPos,
      worldPos,
      viewPlaneNormal,
      numSlicesToPropagateToEnd * spacingInNormal
    );

    const endCoord = sliceCoordinate(endPos, viewPlaneNormal);

    return endCoord;
  }
}

/**
 * _getTextLines - Returns the Area, mean and std deviation of the area of the
 * target volume enclosed by the rectangle.
 *
 * @param data - The annotation tool-specific data.
 * @param _context - Associated data to annotation.
 */
function defaultGetTextLines(data, _context = {}): string[] {
  const cachedVolumeStats = data.cachedStats.statistics;

  const { area, mean, max, stdDev, areaUnit, modalityUnit } = cachedVolumeStats;

  if (mean === undefined) {
    return;
  }

  const textLines: string[] = [];

  textLines.push(`Area: ${csUtils.roundNumber(area)} ${areaUnit}`);
  textLines.push(`Mean: ${csUtils.roundNumber(mean)} ${modalityUnit}`);
  textLines.push(`Max: ${csUtils.roundNumber(max)} ${modalityUnit}`);
  textLines.push(`Std Dev: ${csUtils.roundNumber(stdDev)} ${modalityUnit}`);

  return textLines;
}

CircleROIStartEndThresholdTool.toolName = 'CircleROIStartEndThreshold';
export default CircleROIStartEndThresholdTool;
