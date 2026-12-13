import { getRenderingEngine, type Types } from '@cornerstonejs/core';
import { drawingViewport } from '../../stateManagement/annotation/annotationIndex';
import { released } from '../../display/interactions';
import { scopeContext, atContourSource } from '../../display/scope';
import type { Annotation } from '../../types';
import getViewportsForAnnotation from '../getViewportsForAnnotation';

/** Prefer the gesture. If an event names a pane that is gone, never move the
 * edit to another pane. Only data operations without a pane need a search. */
export default function viewportForContourEvent({
  annotation,
  viewportId,
  renderingEngineId,
}: {
  annotation: Annotation;
  viewportId?: string;
  renderingEngineId?: string;
}): Types.IViewport | undefined {
  const drawing = drawingViewport.get(annotation)?.deref();
  const matches = (pane: Types.IViewport) =>
    pane && !released(pane) && atContourSource(scopeContext(pane), annotation);
  if (viewportId && renderingEngineId) {
    const pane = getRenderingEngine(renderingEngineId)?.getViewport(viewportId);
    return matches(pane) ? pane : undefined;
  }
  if (drawing && matches(drawing)) return drawing;
  return getViewportsForAnnotation(annotation).find(matches);
}
