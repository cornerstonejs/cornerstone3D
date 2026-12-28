import { getEnabledElement, type Types } from '@cornerstonejs/core';
import type { ViewerGesture } from '@cornerstonejs/core/utilities/viewerGestureBridge';
import { MouseBindings } from '../../enums';
import getMouseEventPoints from '../../eventListeners/mouse/getMouseEventPoints';
import StackScrollTool from '../../tools/StackScrollTool';
import { getAnnotationNearPoint } from '../../utilities/getAnnotationNearPoint';
import getToolForPointer from './getToolForPointer';

/**
 * Whether the tools take a gesture on a viewport whose viewer has gestures of
 * its own, as the wheel zoom of a whole slide: an active tool is bound to it,
 * or it is a press with Shift on an annotation, which selects and moves it.
 * Without this one gesture did two things: a wheel with the zoom tool on it
 * zoomed twice, and a line drawn with Shift also zoomed to its box.
 *
 * The stack scroll tool takes none on a viewport without slices, where it does
 * nothing, so the wheel that it is usually bound to stays with the viewer.
 */
export default function takesViewerGesture({
  element,
  event,
  touches,
  ...ids
}: ViewerGesture): boolean {
  const isWheel = event.type === 'wheel';
  const tool = getToolForPointer(
    ids,
    event,
    touches
      ? { touches }
      : { buttons: event.buttons | (isWheel ? MouseBindings.Wheel : 0) }
  );

  if (tool) {
    return !(tool instanceof StackScrollTool) || hasSlices(element);
  }

  return (
    !isWheel && !touches && event.shiftKey && isOnAnnotation(element, event)
  );
}

function hasSlices(element: HTMLDivElement): boolean {
  const viewport = getEnabledElement(element)?.viewport as
    | (Types.IViewport & { scroll?: unknown })
    | undefined;

  return typeof viewport?.scroll === 'function';
}

function isOnAnnotation(element: HTMLDivElement, event: MouseEvent): boolean {
  const points = getMouseEventPoints(event, element);

  return Boolean(points && getAnnotationNearPoint(element, points.canvas));
}
