import { mountedViews } from '../../display/mounted';
import { ChangeTypes } from '../../enums';
import type { AnnotationModifiedEventType } from '../../types/EventTypes';
import filterAnnotationsForDisplay from '../../utilities/planar/filterAnnotationsForDisplay';
import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';

function annotationModifiedListener(evt: AnnotationModifiedEventType): void {
  const { annotation, changeType, viewportId, renderingEngineId } = evt.detail;
  if (viewportId && renderingEngineId) {
    triggerAnnotationRender({ viewportId, renderingEngineId });
  }

  // A throttled calculation reports only its last caller. Other panes may
  // have drawn the same annotation with the previous value before it ran.
  if (changeType !== ChangeTypes.StatsUpdated || !annotation) return;
  for (const viewport of mountedViews()) {
    if (
      viewport.id === viewportId &&
      viewport.renderingEngineId === renderingEngineId
    )
      continue;
    if (filterAnnotationsForDisplay(viewport, [annotation]).length) {
      triggerAnnotationRender(viewport);
    }
  }
}

export default annotationModifiedListener;
