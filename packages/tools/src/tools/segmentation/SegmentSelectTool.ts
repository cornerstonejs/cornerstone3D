import { getEnabledElement } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

import { BaseTool } from '../base';
import type { PublicToolProps, ToolProps, EventTypes } from '../../types';
import { check, representationFor } from '../../display/evaluation';
import { activeId } from '../../display/settings';
import { released } from '../../display/lifetime';
import { inputHeld } from '../../eventListeners/pointerState';
import { segmentationEntry } from '../../stateManagement/records';
import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';
import { getActiveSegmentation } from '../../stateManagement/segmentation/getActiveSegmentation';
import { setActiveSegmentIndex } from '../../stateManagement/segmentation/segmentIndex';
import {
  getHoveredContourSegmentationAnnotation,
  getSegmentIndexAtLabelmapBorder,
  getSegmentIndexAtWorldPoint,
} from '../../utilities/segmentation';
import { state } from '../../store/state';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import { SegmentationRepresentations, ToolModes } from '../../enums';

/**
 * Represents a tool used for segment selection. It is used to select a segment
 * by hovering over it.
 *
 */
class SegmentSelectTool extends BaseTool {
  static toolName: string;
  private hoverTimer: ReturnType<typeof setTimeout> | null;
  private hoverElement: HTMLDivElement | null = null;

  static SelectMode = {
    Inside: 'Inside',
    Border: 'Border',
  };

  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse'],
      configuration: {
        hoverTimeout: 100,
        mode: SegmentSelectTool.SelectMode.Border,
        searchRadius: 6, // search for border in a 6px radius
      },
    }
  ) {
    super(toolProps, defaultToolProps);
    this.hoverTimer = null;
  }

  mouseMoveCallback = (evt: EventTypes.InteractionEventType): boolean => {
    if (
      this.mode !== ToolModes.Active ||
      inputHeld() ||
      state.isInteractingWithTool
    ) {
      this._cancelPendingHover();
      return;
    }

    if (this.hoverTimer) {
      clearTimeout(this.hoverTimer);
    }

    // The hover activation is debounced, so the timer can still be pending after
    // the pointer has left the viewport (e.g. moving to the segmentation panel to
    // click a segment). Cancel it on mouseleave, otherwise a stale hover fires
    // ~hoverTimeout later and overrides the selection the user just made.
    const { element } = evt.detail;
    if (this.hoverElement !== element) {
      this._detachHoverLeaveListener();
      this.hoverElement = element;
      element.addEventListener('mouseleave', this._cancelPendingHover);
      element.addEventListener('pointerdown', this._cancelPendingHover, true);
      element.addEventListener('mousedown', this._cancelPendingHover, true);
    }

    const origin = getEnabledElement(element)?.viewport;
    const selected = origin && segmentationEntry(activeId(origin));
    const initialIndex = (selected?.data() as Segmentation)?.activeSegmentIndex;
    const reference = origin?.getViewReferenceId?.();
    this.hoverTimer = setTimeout(() => {
      this.hoverTimer = null;
      if (
        origin &&
        (released(origin) ||
          getEnabledElement(element)?.viewport !== origin ||
          selected !== segmentationEntry(activeId(origin)) ||
          initialIndex !==
            (selected?.data() as Segmentation)?.activeSegmentIndex ||
          reference !== origin.getViewReferenceId?.())
      )
        return;
      this._setActiveSegment(evt);
    }, this.configuration.hoverTimeout);

    return true;
  };

  private _cancelPendingHover = (): void => {
    if (this.hoverTimer) {
      clearTimeout(this.hoverTimer);
      this.hoverTimer = null;
    }
  };

  private _detachHoverLeaveListener = (): void => {
    if (this.hoverElement) {
      this.hoverElement.removeEventListener(
        'mouseleave',
        this._cancelPendingHover
      );
      this.hoverElement.removeEventListener(
        'pointerdown',
        this._cancelPendingHover,
        true
      );
      this.hoverElement.removeEventListener(
        'mousedown',
        this._cancelPendingHover,
        true
      );
      this.hoverElement = null;
    }
  };

  private _releaseHover = (): void => {
    this._cancelPendingHover();
    this._detachHoverLeaveListener();
  };

  onSetToolActive = (): void => {
    this._cancelPendingHover();
  };

  // Every transition out of Active makes the tool unable to hover-activate
  // (mouseMoveCallback bails unless Active), but the pointer may still be inside
  // the viewport, so no mouseleave is coming to cancel an already armed timer.
  onSetToolEnabled = (): void => {
    this._releaseHover();
  };

  onSetToolPassive = (): void => {
    this._releaseHover();
  };

  onSetToolDisabled = (): void => {
    this._releaseHover();
  };

  _setActiveSegment(evt = {} as EventTypes.InteractionEventType): void {
    if (
      this.mode !== ToolModes.Active ||
      inputHeld() ||
      state.isInteractingWithTool
    ) {
      return;
    }

    const { element, currentPoints } = evt.detail;

    const worldPoint = currentPoints.world;

    const enabledElement = getEnabledElement(element);

    if (!enabledElement) {
      return;
    }

    const { viewport } = enabledElement;

    const activeSegmentation = getActiveSegmentation(viewport);

    if (!activeSegmentation) {
      return;
    }

    this._setActiveSegmentForType(activeSegmentation, worldPoint, viewport);
  }

  _setActiveSegmentForType(
    activeSegmentation: Segmentation,
    worldPoint: Types.Point3,
    viewport: Types.IViewport
  ): void {
    const { segmentationId } = activeSegmentation;
    const entry = segmentationEntry(segmentationId);
    if (
      !entry ||
      entry.data() !== activeSegmentation ||
      activeId(viewport) !== segmentationId ||
      this.mode !== ToolModes.Active ||
      inputHeld() ||
      state.isInteractingWithTool
    )
      return;
    const kind = representationFor(viewport, entry);
    if (
      kind !== SegmentationRepresentations.Labelmap &&
      kind !== SegmentationRepresentations.Contour
    )
      return;
    if (!activeSegmentation.representationData[kind]) return;
    const searchRadius = this.configuration.searchRadius;
    const hoveredSegmentIndex =
      this.configuration.mode === SegmentSelectTool.SelectMode.Inside
        ? getSegmentIndexAtWorldPoint(segmentationId, worldPoint, {
            viewport,
            representationType: kind,
          })
        : kind === SegmentationRepresentations.Labelmap
          ? getSegmentIndexAtLabelmapBorder(segmentationId, worldPoint, {
              viewport,
              searchRadius,
            })
          : getHoveredContourSegmentationAnnotation(segmentationId, {
              viewport,
              worldPoint,
              searchRadius,
            });

    if (
      !hoveredSegmentIndex ||
      activeSegmentation.activeSegmentIndex === hoveredSegmentIndex
    )
      return;
    const action =
      kind === SegmentationRepresentations.Labelmap ? 'paint' : 'addContour';
    if (
      !check(viewport, action, {
        segmentationId,
        segmentIndex: hoveredSegmentIndex,
      }).allowed
    )
      return;

    setActiveSegmentIndex(segmentationId, hoveredSegmentIndex);

    const renderingEngine = viewport.getRenderingEngine();
    const viewports = renderingEngine.getViewports();

    triggerAnnotationRender(viewports);
  }
}

SegmentSelectTool.toolName = 'SegmentSelectTool';
export default SegmentSelectTool;
