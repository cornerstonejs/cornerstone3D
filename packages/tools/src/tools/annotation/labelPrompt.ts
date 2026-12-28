import { getToolCandidates } from '../../stateManagement/annotation/toolAnnotations';
import { getEnabledElement } from '@cornerstonejs/core';
import type { Annotation, EventTypes } from '../../types';
import type AnnotationTool from '../base/AnnotationTool';
import { beginDrawing, endDrawing, isDrawing } from '../../display/drawing';
import {
  annotationEntry,
  captureRevision,
  isCurrent,
} from '../../stateManagement/records';
import { canEditAnnotation } from '../../display/gesture';
import { recordGesture } from '../../stateManagement/editHistory';
import { removeRecords } from '../../stateManagement/annotation/removeRecords';
import { pendingAnnotationEdit } from '../../stateManagement/annotation/annotationEdit';
import { triggerAnnotationCompleted } from '../../stateManagement/annotation/helpers/state';
import setAnnotationLabel from '../../utilities/setAnnotationLabel';
import { getViewportsWithToolToRender } from '../../utilities/viewportFilters';
import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';

/** No group is held across a dialog. The reply completes only the drawing
 * that opened it. Hosts can close their dialog when the signal aborts. */
export function promptForLabel(
  tool: AnnotationTool,
  evt: EventTypes.InteractionEventType,
  record: Annotation
) {
  const { element } = evt.detail;
  const viewport = getEnabledElement(element)?.viewport;
  const entry = annotationEntry(record.annotationUID);
  if (!entry || entry.data() !== record || !viewport) return;
  const controller = new AbortController();
  const views = getViewportsWithToolToRender(element, tool.getToolName());
  function discard() {
    controller.abort();
    if (isCurrent(entry)) removeRecords([record]);
    triggerAnnotationRender(views);
  }
  beginDrawing(
    {
      toolGroupId: tool.toolGroupId,
      getToolName: () => tool.getToolName(),
      cancel: discard,
    },
    element,
    record
  );

  function reply(label?: string) {
    if (!isDrawing(record) || controller.signal.aborted) return;
    endDrawing(record);
    if (
      !label ||
      !isCurrent(entry) ||
      getEnabledElement(element)?.viewport !== viewport ||
      !canEditAnnotation(element, record)
    ) {
      discard();
      return;
    }
    // The drawing with its label is one step. It comes before any edit that a
    // listener makes.
    recordGesture(pendingAnnotationEdit(entry, viewport, true));
    setAnnotationLabel(record, element, label);
    if (!isCurrent(entry)) return;
    triggerAnnotationCompleted(record);
    triggerAnnotationRender(views);
  }
  try {
    tool.configuration.getTextCallback(reply, {
      ...evt.detail,
      signal: controller.signal,
    });
  } catch (error) {
    reply();
    throw error;
  }
}

/** A dialog for an existing label never owns a pending create or a drag. */
export function editLabel(
  tool: AnnotationTool,
  evt: EventTypes.TouchTapEventType,
  proximity = 6
) {
  const { element, currentPoints } = evt.detail;
  const annotations = tool.filterInteractableAnnotationsForElement(
    element,
    getToolCandidates(tool.getToolName(), element)
  );
  const record = annotations?.find((a) =>
    tool.isPointNearTool(element, a, currentPoints.canvas, proximity, 'mouse')
  );
  if (!record || !canEditAnnotation(element, record)) return;
  const entry = annotationEntry(record.annotationUID);
  if (!entry) return;
  const current = captureRevision(entry);
  const viewport = getEnabledElement(element)?.viewport;
  let open = true;
  tool.configuration.changeTextCallback(
    record,
    evt.detail,
    (label?: string) => {
      if (!open) return;
      open = false;
      if (
        label == null ||
        !current() ||
        getEnabledElement(element)?.viewport !== viewport ||
        !canEditAnnotation(element, record)
      )
        return;
      if (setAnnotationLabel(record, element, label, { recordHistory: true })) {
        triggerAnnotationRender(
          getViewportsWithToolToRender(element, tool.getToolName())
        );
      }
    }
  );
  evt.stopImmediatePropagation();
  evt.preventDefault();
}
