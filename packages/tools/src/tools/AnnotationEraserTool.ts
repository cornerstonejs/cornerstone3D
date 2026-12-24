import { getToolCandidates } from '../stateManagement/annotation/toolAnnotations';
import { getEnabledElement } from '@cornerstonejs/core';
import { canEditAnnotation } from '../display/gesture';
import { isErasable } from '../stateManagement/annotation/annotationIndex';
import { BaseTool } from './base';
import type { EventTypes, PublicToolProps, ToolProps } from '../types';
import { removeAnnotation } from '../stateManagement/annotation/annotationState';
import { isAnnotationLocked } from '../stateManagement/annotation/annotationLocking';
import { setAnnotationSelected } from '../stateManagement/annotation/annotationSelection';
import { getToolGroupForViewport } from '../store/ToolGroupManager';

class AnnotationEraserTool extends BaseTool {
  static toolName: string;
  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
    }
  ) {
    super(toolProps, defaultToolProps);
  }
  preMouseDownCallback = (evt: EventTypes.InteractionEventType): boolean => {
    return this._deleteNearbyAnnotations(evt, 'mouse');
  };
  preTouchStartCallback = (evt: EventTypes.InteractionEventType): boolean => {
    return this._deleteNearbyAnnotations(evt, 'touch');
  };

  _deleteNearbyAnnotations(
    evt: EventTypes.InteractionEventType,
    interactionType: string
  ): boolean {
    const { renderingEngineId, viewportId, element, currentPoints } =
      evt.detail;

    const toolGroup = getToolGroupForViewport(viewportId, renderingEngineId);

    if (!toolGroup) {
      return false;
    }

    const { viewport } = getEnabledElement(element);
    const tools = toolGroup._toolInstances;
    const annotationsToRemove = [];

    for (const toolName in tools) {
      if (!isErasable(toolName)) continue;
      const toolInstance = tools[toolName];

      if (
        typeof toolInstance.isPointNearTool !== 'function' ||
        typeof toolInstance.filterInteractableAnnotationsForElement !==
          'function'
      ) {
        continue;
      }

      const annotations = getToolCandidates(toolName, element);

      const interactableAnnotations =
        toolInstance.filterInteractableAnnotationsForElement(
          element,
          annotations
        );

      if (!interactableAnnotations) {
        continue;
      }

      for (const annotation of interactableAnnotations) {
        if (
          toolInstance.isPointNearTool(
            element,
            annotation,
            currentPoints.canvas,
            10,
            interactionType
          ) &&
          canEditAnnotation(element, annotation) &&
          !isAnnotationLocked(annotation.annotationUID)
        ) {
          annotationsToRemove.push(annotation.annotationUID);
        }
      }
    }

    for (const annotationUID of annotationsToRemove) {
      setAnnotationSelected(annotationUID);
      removeAnnotation(annotationUID, { recordHistory: true, viewport });
    }

    evt.preventDefault();

    return true;
  }
}

AnnotationEraserTool.toolName = 'Eraser';
export default AnnotationEraserTool;
