import { getToolCandidates } from '../../stateManagement/annotation/toolAnnotations';
import type {
  MeasurementValues,
  ToolMeasurements,
} from '../../types/MeasurementResultTypes';
import {
  channels,
  present,
  units,
} from '../../stateManagement/annotation/measurementValues';
import type { CachedStats, HydrateOptions } from '../../types/AnnotationTypes';
import type { ViewportSelector } from '../../display/types';
/* eslint-disable @typescript-eslint/no-empty-function */
import { vec2, vec3 } from 'gl-matrix';

import {
  getEnabledElement,
  metaData,
  utilities as csUtils,
} from '@cornerstonejs/core';
import type { Types, PlanarViewport } from '@cornerstonejs/core';

import { AnnotationTool } from '../base';
import { addAnnotation } from '../../stateManagement/annotation/annotationState';
import {
  dropResult,
  startStatsPass,
} from '../../stateManagement/annotation/resultFreshness';
import {
  triggerAnnotationCompleted,
  triggerAnnotationModified,
} from '../../stateManagement/annotation/helpers/state';
import { getCalibratedProbeUnitsAndValue } from '../../utilities/getCalibratedUnits';
import {
  drawHandles as drawHandlesSvg,
  drawTextBox as drawTextBoxSvg,
} from '../../drawingSvg';
import { getTextBoxCoordsCanvas } from '../../utilities/drawing';
import { state } from '../../store/state';
import { ChangeTypes, Events } from '../../enums';
import { getViewportsWithToolToRender } from '../../utilities/viewportFilters';
import {
  resetElementCursor,
  hideElementCursor,
} from '../../cursors/elementCursor';

import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';

import type {
  EventTypes,
  ToolHandle,
  PublicToolProps,
  SVGDrawingHelper,
  InteractionTypes,
} from '../../types';
import type { ProbeAnnotation } from '../../types/ToolSpecificAnnotationTypes';
import type { StyleSpecifier } from '../../types/AnnotationStyle';
import { getMeasuredUnit } from '../../internal/measuredUnit';
import { isViewportPreScaled } from '../../utilities/viewport/isViewportPreScaled';
import { markAnyOrientation } from '../../internal/anyOrientation';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'tools.annotation.ProbeTool'
);

const { transformWorldToIndex } = csUtils;

/**
 * ProbeTool let you get the underlying voxel value by putting a probe in that
 * location. It will give index of the location and value of the voxel.
 * You can use ProbeTool in all perpendicular views (axial, sagittal, coronal).
 * Note: annotation tools in cornerstone3DTools exists in the exact location
 * in the physical 3d space, as a result, by default, all annotations that are
 * drawing in the same frameOfReference will get shared between viewports that
 * are in the same frameOfReference. Probe tool's text box are dynamically
 * generated based on the viewport's underlying Modality. For instance, if
 * the viewport is displaying CT, the text box will shown the statistics in Hounsfield units,
 * and if the viewport is displaying PET, the text box will show the statistics in
 * SUV units.
 *
 * The resulting annotation's data (statistics) and metadata (the
 * state of the viewport while drawing was happening) will get added to the
 * ToolState manager and can be accessed from the ToolState by calling getAnnotations
 * or similar methods.
 *
 * To use the ProbeTool, you first need to add it to cornerstoneTools, then create
 * a toolGroup and add the ProbeTool to it. Finally, setToolActive on the toolGroup
 *
 * ```js
 * cornerstoneTools.addTool(ProbeTool)
 *
 * const toolGroup = ToolGroupManager.createToolGroup('toolGroupId')
 *
 * toolGroup.addTool(ProbeTool.toolName)
 *
 * toolGroup.addViewport('viewportId', 'renderingEngineId')
 *
 * toolGroup.setToolActive(ProbeTool.toolName, {
 *   bindings: [
 *    {
 *       mouseButton: MouseBindings.Primary, // Left Click
 *     },
 *   ],
 * })
 * ```
 *
 * Read more in the Docs section of the website.
 *
 */

class ProbeTool extends AnnotationTool {
  static toolName = 'Probe';

  /** One stored result as values of getMeasurements(). */
  static readMeasurement(stats: CachedStats): MeasurementValues | undefined {
    const value = channels(stats.value);
    if (value === undefined) return;
    const index = channels(stats.index);
    const values: ToolMeasurements['Probe'] = present({
      value,
      modalityUnit: units(stats.modalityUnit),
      index:
        Array.isArray(index) && index.length === 3
          ? (index as Types.Point3)
          : undefined,
    });
    return values;
  }

  public static probeDefaults = {
    supportedInteractionTypes: ['Mouse', 'Touch'],
    configuration: {
      shadow: true,
      preventHandleOutsideImage: false,
      getTextLines: defaultGetTextLines,
      handleRadius: '6',
      textCanvasOffset: {
        x: 6,
        y: -6,
      },
      /**
       * Canvas offset (in CSS px) applied to the interaction point while
       * placing or dragging via touch, so the probe point is not occluded
       * by the finger. Negative y moves the point above the contact point.
       * Set to { x: 0, y: 0 } to disable. Mouse interactions are unaffected.
       */
      touchCanvasOffset: {
        x: 0,
        y: -40,
      },
    },
  };

  constructor(toolProps: PublicToolProps = {}, defaultToolProps?) {
    super(
      toolProps,
      AnnotationTool.mergeDefaultProps(
        ProbeTool.probeDefaults,
        defaultToolProps
      )
    );
  }

  isPointNearTool(
    element: HTMLDivElement,
    annotation: ProbeAnnotation,
    canvasCoords: Types.Point2,
    proximity: number
  ): boolean {
    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;

    const { data } = annotation;
    const point = data.handles.points[0];
    const annotationCanvasCoordinate = viewport.worldToCanvas(point);

    return vec2.distance(canvasCoords, annotationCanvasCoordinate) < proximity;
  }

  toolSelectedCallback() {}

  static hydrate = (
    pane: ViewportSelector | string,
    points: Types.Point3[],
    options?: HydrateOptions<ProbeTool>
  ): ProbeAnnotation | undefined => {
    const base = this.hydrateBase(ProbeTool, pane, points, options);
    if (!base) return;
    const { metadata, viewport, placement } = base;
    const annotation = {
      annotationUID: options?.annotationUID || csUtils.uuidv4(),
      data: {
        handles: {
          points,
        },
      },
      highlighted: false,
      autoGenerated: false,
      invalidated: false,
      isLocked: false,
      isVisible: true,
      metadata,
    };
    if (!addAnnotation(annotation, placement)) return;
    triggerAnnotationRender(viewport);
    return annotation as ProbeAnnotation;
  };

  /**
   * Based on the current position of the mouse and the current imageId to create
   * a Probe Annotation and stores it in the annotationManager
   *
   * @param evt -  EventTypes.NormalizedMouseEventType
   * @param interactionType -  The interaction type used to add the annotation;
   * touch placements apply the configured touchCanvasOffset.
   * @returns The annotation object.
   *
   */
  addNewAnnotation = (
    evt: EventTypes.InteractionEventType,
    interactionType: InteractionTypes = 'Mouse'
  ): ProbeAnnotation => {
    const eventDetail = evt.detail;
    const { currentPoints, element } = eventDetail;

    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;

    // Dispatchers pass 'touch'/'mouse' (lowercase) despite the
    // InteractionTypes casing, so compare case-insensitively.
    const isTouch = interactionType.toLowerCase() === 'touch';
    const worldPos = this.getTouchAdjustedWorldPos(
      viewport,
      currentPoints,
      isTouch
    );

    this.isDrawing = true;

    const annotation = (<typeof AnnotationTool>(
      this.constructor
    )).createAnnotationForViewport<ProbeAnnotation>(viewport, {
      data: {
        handles: { points: [<Types.Point3>[...worldPos]] },
      },
    });

    addAnnotation(annotation, element);

    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    this.editData = {
      annotation,
      newAnnotation: true,
      viewportsToRender,
    };
    this._activateModify(element);
    this.beginAnnotation(element, annotation);

    hideElementCursor(element);

    evt.preventDefault();

    triggerAnnotationRender(viewportsToRender);

    return annotation;
  };

  /**
   * It checks if the mouse click is near ProveTool, it overwrites the baseAnnotationTool
   * getHandleNearImagePoint method.
   *
   * @param element - The element that the tool is attached to.
   * @param annotation - The annotation object associated with the annotation
   * @param canvasCoords - The coordinates of the mouse click on canvas
   * @param proximity - The distance from the mouse cursor to the point
   * that is considered "near".
   * @returns The handle that is closest to the cursor, or null if the cursor
   * is not near any of the handles.
   */
  getHandleNearImagePoint(
    element: HTMLDivElement,
    annotation: ProbeAnnotation,
    canvasCoords: Types.Point2,
    proximity: number
  ): ToolHandle | undefined {
    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;

    const { data } = annotation;
    const point = data.handles.points[0];
    const annotationCanvasCoordinate = viewport.worldToCanvas(point);

    const near =
      vec2.distance(canvasCoords, annotationCanvasCoordinate) < proximity;

    if (near === true) {
      return point;
    }
  }

  /**
   * Returns the world position for an interaction event. For touch
   * interactions the canvas point is shifted by
   * `configuration.touchCanvasOffset` before being projected to world, so
   * the placed/dragged point is not occluded by the finger. For mouse
   * interactions the original world position is returned unchanged.
   */
  protected getTouchAdjustedWorldPos(
    viewport: Types.IViewport,
    currentPoints: { canvas: Types.Point2; world: Types.Point3 },
    isTouch: boolean
  ): Types.Point3 {
    const { touchCanvasOffset } = this.configuration;

    if (!isTouch || !touchCanvasOffset) {
      return currentPoints.world;
    }

    const { x = 0, y = 0 } = touchCanvasOffset;

    if (!x && !y) {
      return currentPoints.world;
    }

    const [canvasX, canvasY] = currentPoints.canvas;

    return viewport.canvasToWorld([canvasX + x, canvasY + y]);
  }

  handleSelectedCallback(
    evt: EventTypes.InteractionEventType,
    annotation: ProbeAnnotation
  ): void {
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    annotation.highlighted = true;

    const viewportsToRender = getViewportsWithToolToRender(
      element,
      this.getToolName()
    );

    // Find viewports to render on drag.

    this.editData = {
      //handle, // This would be useful for other tools with more than one handle
      annotation,
      viewportsToRender,
    };
    this._activateModify(element);

    hideElementCursor(element);

    triggerAnnotationRender(viewportsToRender);

    evt.preventDefault();
  }

  _endCallback = (evt: EventTypes.InteractionEventType): void => {
    const eventDetail = evt.detail;
    const { element } = eventDetail;

    const { annotation, viewportsToRender, newAnnotation } = this.editData;

    const { viewportId, renderingEngine } = getEnabledElement(element);
    this.eventDispatchDetail = {
      viewportId,
      renderingEngineId: renderingEngine.id,
    };

    this._deactivateModify(element);

    resetElementCursor(element);

    if (newAnnotation) {
      if (!this.createMemo(element, annotation, { newAnnotation })) return;
    }

    this.editData = null;
    this.isDrawing = false;

    if (!this.finishAnnotation(element, annotation, newAnnotation)) return;

    triggerAnnotationRender(viewportsToRender);

    if (newAnnotation) {
      triggerAnnotationCompleted(annotation);
    }
    this.doneEditMemo();
  };

  _dragCallback = (evt) => {
    this.isDrawing = true;
    const eventDetail = evt.detail;
    const { currentPoints, element } = eventDetail;

    const { viewport } = getEnabledElement(element);
    const isTouch = evt.type === Events.TOUCH_DRAG;
    const worldPos = this.getTouchAdjustedWorldPos(
      viewport,
      currentPoints,
      isTouch
    );

    const { annotation, viewportsToRender, newAnnotation } = this.editData;
    const { data } = annotation;

    if (!this.createMemo(element, annotation, { newAnnotation })) return;

    data.handles.points[0] = [...worldPos] as Types.Point3;
    annotation.invalidated = true;

    triggerAnnotationRender(viewportsToRender);
  };

  _activateModify = (element) => {
    state.isInteractingWithTool = true;

    element.addEventListener(Events.MOUSE_UP, this._endCallback);
    element.addEventListener(Events.MOUSE_DRAG, this._dragCallback);
    element.addEventListener(Events.MOUSE_CLICK, this._endCallback);

    element.addEventListener(Events.TOUCH_END, this._endCallback);
    element.addEventListener(Events.TOUCH_DRAG, this._dragCallback);
    element.addEventListener(Events.TOUCH_TAP, this._endCallback);
  };

  _deactivateModify = (element) => {
    state.isInteractingWithTool = false;

    element.removeEventListener(Events.MOUSE_UP, this._endCallback);
    element.removeEventListener(Events.MOUSE_DRAG, this._dragCallback);
    element.removeEventListener(Events.MOUSE_CLICK, this._endCallback);

    element.removeEventListener(Events.TOUCH_END, this._endCallback);
    element.removeEventListener(Events.TOUCH_DRAG, this._dragCallback);
    element.removeEventListener(Events.TOUCH_TAP, this._endCallback);
  };

  /**
   * it is used to draw the probe annotation in each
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
    const { element } = viewport;

    let annotations = getToolCandidates(this.getToolName(), element);

    if (!annotations?.length) {
      return renderStatus;
    }

    annotations = this.filterInteractableAnnotationsForElement(
      element,
      annotations
    );

    if (!annotations?.length) {
      return renderStatus;
    }

    const renderingEngine = viewport.getRenderingEngine();

    const styleSpecifier: StyleSpecifier = {
      toolGroupId: this.toolGroupId,
      toolName: this.getToolName(),
      viewport: enabledElement.viewport,
      viewportId: enabledElement.viewport.id,
    };

    for (let i = 0; i < annotations.length; i++) {
      const annotation = annotations[i] as ProbeAnnotation;
      const annotationUID = annotation.annotationUID;
      const data = annotation.data;
      const point = data.handles.points[0];
      const canvasCoordinates = viewport.worldToCanvas(point);

      const targetId = this.getTargetId(viewport, data);
      styleSpecifier.annotationUID = annotationUID;

      const { color, lineWidth } = this.getAnnotationStyle({
        annotation,
        styleSpecifier,
      });

      if (!data.cachedStats) {
        data.cachedStats = {};
      }

      if (
        !data.cachedStats[targetId] ||
        data.cachedStats[targetId].value === null
      ) {
        data.cachedStats[targetId] = {
          Modality: null,
          index: null,
          value: null,
        };

        this._calculateCachedStats(
          annotation,
          renderingEngine,
          enabledElement,
          ChangeTypes.StatsUpdated
        );
      } else if (annotation.invalidated) {
        this._calculateCachedStats(annotation, renderingEngine, enabledElement);

        // An edit makes stale the statistics that a pane of the same images
        // computed for the image of the annotation while it showed it: drop
        // them where a pane holds that image but shows another, so that it
        // computes them again when it shows it. The statistics of this pane
        // stay, however it draws.
        const { referencedImageId } = annotation.metadata;
        const ownTargetIds = this.getMeasurementTargets(viewport, data);

        if (referencedImageId) {
          for (const targetId in data.cachedStats) {
            if (
              targetId.startsWith('imageId') &&
              !ownTargetIds.includes(targetId)
            ) {
              const referencedImageURI =
                csUtils.imageIdToURI(referencedImageId);
              const viewports = csUtils
                .getViewportsWithImageURI(referencedImageURI)
                .filter((vp) => vp.renderingEngineId === renderingEngine.id);

              const invalidatedStack = viewports.find((vp) => {
                const currentImageId = vp.getCurrentImageId();
                if (!currentImageId) return false;
                // The stack viewport that contains the imageId but is not
                // showing it currently
                const currentImageURI = csUtils.imageIdToURI(currentImageId);
                return currentImageURI !== referencedImageURI;
              });

              if (invalidatedStack) {
                dropResult(annotation, targetId);
              }
            }
          }
        }
      }

      // If rendering engine has been destroyed while rendering
      if (!viewport.getRenderingEngine()) {
        cs3dLogger.warn('Rendering Engine has been destroyed');
        return renderStatus;
      }

      const handleGroupUID = '0';

      drawHandlesSvg(
        svgDrawingHelper,
        annotationUID,
        handleGroupUID,
        [canvasCoordinates],
        { color, lineWidth, handleRadius: this.configuration.handleRadius }
      );

      renderStatus = true;

      const options = this.getLinkedTextBoxStyle(styleSpecifier, annotation);
      if (!options.visibility) {
        continue;
      }

      const textLines = this.configuration.getTextLines(data, targetId);
      if (textLines) {
        const textCanvasCoordinates = getTextBoxCoordsCanvas(
          [canvasCoordinates],
          element,
          textLines
        );

        const textUID = '0';
        drawTextBoxSvg(
          svgDrawingHelper,
          annotationUID,
          textUID,
          textLines,
          textCanvasCoordinates,
          options
        );
      }
    }

    return renderStatus;
  };

  _calculateCachedStats(
    annotation,
    renderingEngine,
    enabledElement,
    changeType = ChangeTypes.StatsUpdated
  ) {
    const data = annotation.data;
    const { renderingEngineId, viewport } = enabledElement;
    const { element } = viewport;

    const worldPos = data.handles.points[0];
    const { cachedStats } = data;
    const finishPass = startStatsPass(annotation);

    const targetIds = Object.keys(cachedStats);

    for (let i = 0; i < targetIds.length; i++) {
      const targetId = targetIds[i];

      const pixelUnitsOptions = {
        isPreScaled: isViewportPreScaled(viewport, targetId),
        isSuvScaled: this.isSuvScaled(
          viewport,
          targetId,
          annotation.metadata.referencedImageId
        ),
      };

      const image = this.getTargetImageData(targetId);

      // If image does not exists for the targetId, skip. This can be due
      // to various reasons such as if the target was a volumeViewport, and
      // the volumeViewport has been decached in the meantime.
      if (!image) {
        continue;
      }

      const { dimensions, imageData, metadata, voxelManager } = image;

      const modality = metadata?.Modality;
      let ijk = transformWorldToIndex(imageData, worldPos);

      ijk = vec3.round(ijk, ijk);

      if (csUtils.indexWithinDimensions(ijk, dimensions)) {
        this.isHandleOutsideImage = false;

        // Read voxel values with the image-space index: a stack's voxelManager
        // holds a single image, so the overwritten ijk[2] below is out of range.
        const voxelIJK: Types.Point3 = [ijk[0], ijk[1], ijk[2]];

        // Stack pixels live in one image. A point with no referenced image
        // reports its position in 3D volume order, just like a volume probe.
        if (targetId.startsWith('imageId:') && modality !== 'ECG') {
          const imageId = targetId.slice('imageId:'.length);
          const pane =
            viewport.getCurrentImageId?.() === imageId
              ? viewport
              : csUtils
                  .getViewportsWithImageURI(csUtils.imageIdToURI(imageId))
                  .find(
                    (candidate) => candidate.getCurrentImageId?.() === imageId
                  );
          if (!pane) continue;
          ijk[2] =
            (annotation.metadata.referencedImageId
              ? undefined
              : volumeSliceIndex(pane, imageId)) ?? stackIndex(pane, imageId);
        }

        let value: number | number[];
        let modalityUnit: string | string[];

        if (modality === 'ECG') {
          const calibratedResults = getCalibratedProbeUnitsAndValue(image, [
            ijk,
          ]);
          value = calibratedResults.values;
          modalityUnit = calibratedResults.units;
        } else if (modality === 'US') {
          value = voxelManager?.getAtIJKPoint(voxelIJK);
          const calibratedResults = getCalibratedProbeUnitsAndValue(image, [
            ijk,
          ]);
          const hasEnhancedRegionValues = calibratedResults.values.every(
            (v) => v !== null
          );
          value = (
            hasEnhancedRegionValues ? calibratedResults.values : value
          ) as number;
          modalityUnit = hasEnhancedRegionValues
            ? calibratedResults.units
            : 'raw';
        } else {
          value = voxelManager?.getAtIJKPoint(voxelIJK);
          modalityUnit = getMeasuredUnit(
            modality,
            annotation.metadata.referencedImageId,
            pixelUnitsOptions,
            targetId,
            new Set([voxelIJK[2]])
          );
        }

        cachedStats[targetId] = {
          index: ijk,
          value,
          Modality: modality,
          modalityUnit,
        };
        annotation.invalidated = true;
      } else {
        this.isHandleOutsideImage = true;
        cachedStats[targetId] = {
          index: ijk,
          Modality: modality,
        };
      }
    }
    finishPass();

    const invalidated = annotation.invalidated;
    annotation.invalidated = false;

    // Dispatching annotation modified only if it was invalidated
    if (invalidated) {
      triggerAnnotationModified(annotation, element, changeType);
    }

    return cachedStats;
  }
}

// A Probe shows on the slice through its point in any orientation, and so do
// the drag probe and the other tools built on it.
markAnyOrientation(ProbeTool);

const volumeIndices = new WeakMap<string[], Map<string, number>>();

function stackIndex(viewport: PlanarViewport, imageId: string) {
  // Not the current index: while a stack loads it is that of the next image.
  const index = viewport.getImageIds?.()?.indexOf(imageId) ?? -1;

  return index >= 0 ? index : viewport.getCurrentImageIdIndex();
}

function volumeSliceIndex(viewport: PlanarViewport, imageId: string) {
  const ids = viewport.getImageIds?.();
  if (!ids?.length) return;
  let index = volumeIndices.get(ids);
  if (!index) {
    index = new Map();
    volumeIndices.set(ids, index);
  }
  if (!index.has(imageId)) {
    const group = csUtils.getImageDimensionGroup(ids, imageId);
    const frames =
      group === undefined
        ? ids.slice()
        : ids.filter((id) => csUtils.getImageDimensionGroup(ids, id) === group);
    // Non-DICOM stacks may have no orientation or missing plane metadata.
    const required = frames[0]?.startsWith('wadouri:')
      ? [
          frames[0],
          frames[Math.floor(frames.length / 2)],
          frames[frames.length - 1],
        ]
      : frames;
    if (
      !required.every((id) => {
        const plane = metaData.get('imagePlaneModule', id);
        return plane?.imageOrientationPatient && plane.imagePositionPatient;
      })
    )
      return;
    const { sortedImageIds } = csUtils.sortImageIdsAndGetSpacing(frames);
    sortedImageIds.forEach((id, i) => index.set(id, i));
  }
  return index.get(imageId);
}

function defaultGetTextLines(data, targetId): string[] {
  const cachedVolumeStats = data.cachedStats[targetId];
  const { index, value, modalityUnit } = cachedVolumeStats;

  if (value === undefined || !index) {
    return;
  }

  const textLines = [];

  textLines.push(`(${index[0]}, ${index[1]}, ${index[2]})`);

  if (value instanceof Array && modalityUnit instanceof Array) {
    for (let i = 0; i < value.length; i++) {
      textLines.push(`${csUtils.roundNumber(value[i])} ${modalityUnit[i]}`);
    }
  } else {
    textLines.push(`${csUtils.roundNumber(value)} ${modalityUnit}`);
  }

  return textLines;
}

export default ProbeTool;
