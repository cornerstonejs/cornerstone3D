import { getEnabledElement, type Types } from '@cornerstonejs/core';
import {
  hideElementCursor,
  resetElementCursor,
} from '../../cursors/elementCursor';
import { beginSegmentDrawing } from '../../display/drawing';
import { check } from '../../display/evaluation';
import { editEntry, rejectChange } from '../../stateManagement/records';
import { captureRevision } from '../../utilities/captureRevision';
import { drawCircle, drawRect } from '../../drawingSvg';
import { Events } from '../../enums';
import { withPolicy } from '../../internal/strokePolicy';
import type { EventTypes, SVGDrawingHelper } from '../../types';
import getCenterAndRadiusInCanvas from '../../utilities/getCenterAndRadiusInCanvas';
import getEllipseWorldCoordinates from '../../utilities/getEllipseWorldCoordinates';
import getViewportICamera from '../../utilities/getViewportICamera';
import {
  resolveOverwritePolicy,
  type OverwritePolicy,
} from '../../utilities/segmentation/overwritePolicy';
import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';
import LabelmapBaseTool from './LabelmapBaseTool';

const moving = [Events.MOUSE_MOVE, Events.MOUSE_DRAG, Events.TOUCH_DRAG];
const finishing = [
  Events.MOUSE_UP,
  Events.MOUSE_CLICK,
  Events.TOUCH_TAP,
  Events.TOUCH_END,
];

type Outline = {
  viewport: Types.IViewport;
  start: Types.Point3;
  target: { segmentationId: string; segmentIndex: number };
  /** The rule of the press. The cut follows it on release. */
  policy: OverwritePolicy;
  current: () => boolean;
  finish?: () => void;
  points?: Types.Point3[];
};

/** Scissors draw a temporary outline in the originating pane. Only a complete
 * gesture can write pixels or add a history entry. */
export default abstract class ScissorsTool extends LabelmapBaseTool {
  protected abstract readonly shape: 'circle' | 'rectangle';
  private outline?: Outline;

  get isDrawing() {
    return !!this.outline;
  }

  preMouseDownCallback = (evt: EventTypes.InteractionEventType): boolean => {
    if (this.outline) return false;
    const { element, currentPoints } = evt.detail;
    const { viewport } = getEnabledElement(element);
    const target = this.getPaintTarget(viewport);
    if (!target) return false;
    if (!this.createEditData(element))
      return rejectChange('representation', target, viewport);

    const entry = editEntry(target);
    const outline: Outline = {
      viewport,
      start: [...currentPoints.world],
      target,
      policy: resolveOverwritePolicy(entry.parent, viewport),
      current: captureRevision(target, viewport),
    };
    this.outline = outline;
    for (const name of moving) element.addEventListener(name, this.move);
    for (const name of finishing) element.addEventListener(name, this.end);
    hideElementCursor(element);
    evt.preventDefault();
    outline.finish = beginSegmentDrawing(this, viewport, entry);
    return true;
  };

  cancel(element: HTMLDivElement) {
    const outline = this.outline;
    if (!outline || element !== outline.viewport.element) return;
    this.outline = undefined;
    for (const name of moving) element.removeEventListener(name, this.move);
    for (const name of finishing) element.removeEventListener(name, this.end);
    resetElementCursor(element);
    outline.finish?.();
    triggerAnnotationRender(outline.viewport);
    return outline.target.segmentationId;
  }

  private move = (event: Event) => {
    const evt = event as EventTypes.InteractionEventType;
    const { element, currentPoints } = evt.detail;
    const { currentPointsList } = evt.detail as EventTypes.TouchDragEventDetail;
    if (currentPointsList?.length > 1) {
      this.cancel(element);
      return;
    }
    const { viewport, start } = this.outline;
    const end = currentPoints.world;
    if (this.shape === 'rectangle') {
      const [x0, y0] = viewport.worldToCanvas(start);
      const [x1, y1] = viewport.worldToCanvas(end);
      this.outline.points = [
        start,
        viewport.canvasToWorld([x1, y0]),
        viewport.canvasToWorld([x0, y1]),
        end,
      ];
    } else {
      this.outline.points = getEllipseWorldCoordinates([start, end], viewport);
    }
    triggerAnnotationRender(viewport);
  };

  private end = (event: Event) => {
    const evt = event as EventTypes.InteractionEventType;
    const { element } = evt.detail;
    const outline = this.outline;
    if (!outline?.points) return;
    this.cancel(element);
    const { viewport, target, policy, current, points } = outline;
    const decision = check(viewport, 'paint', target);
    if ('reason' in decision)
      return rejectChange(decision.reason, target, viewport);
    const active = this.getActiveSegmentationData(viewport);
    if (
      !current() ||
      active?.segmentationId !== target.segmentationId ||
      active.segmentIndex !== target.segmentIndex
    ) {
      return rejectChange('changedWhileRunning', target, viewport);
    }
    const data = this.createEditData(element);
    if (!data) return rejectChange('representation', target, viewport);
    const { viewPlaneNormal, viewUp } = getViewportICamera(viewport);
    const operation = {
      ...data,
      ...target,
      points,
      viewPlaneNormal,
      viewUp,
      segmentColor: active.segmentColor,
      toolGroupId: this.toolGroupId,
    };
    this.applyActiveStrategy(
      getEnabledElement(element),
      withPolicy(operation, policy)
    );
  };

  renderAnnotation = (
    { viewport }: Types.IEnabledElement,
    helper: SVGDrawingHelper
  ): boolean => {
    if (
      this.outline?.viewport !== viewport ||
      !this.outline.points ||
      !this.outline.current()
    )
      return false;
    const { points, target } = this.outline;
    if (!check(viewport, 'paint', target).allowed) return false;
    const active = this.getActiveSegmentationData(viewport);
    if (
      active?.segmentationId !== target.segmentationId ||
      active.segmentIndex !== target.segmentIndex
    )
      return false;
    const color = `rgb(${active.segmentColor.slice(0, 3)})`;
    if (this.shape === 'rectangle') {
      drawRect(
        helper,
        this.getToolName(),
        '0',
        viewport.worldToCanvas(points[0]),
        viewport.worldToCanvas(points[3]),
        { color }
      );
    } else {
      const { center, radius } = getCenterAndRadiusInCanvas(points, viewport);
      drawCircle(helper, this.getToolName(), '0', center, radius, { color });
    }
    return true;
  };
}
