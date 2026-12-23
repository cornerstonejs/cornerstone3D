import { getEnabledElement, type Types } from '@cornerstonejs/core';
import { isDrawing } from '../../display/drawing';
import { filterFindings } from '../../display/evaluation';
import { released } from '../../display/lifetime';
import { recordsForElement } from './annotationIndex';

/** Tools that call filterAnnotationsForDisplay need only the indexed candidates.
 * That filter checks scope and visibility along with the tool's geometry. */
export function getToolCandidates(toolName: string, element: HTMLDivElement) {
  return recordsForElement(toolName, element).items;
}

/** Guides and tools with their own spatial test still respect display settings. */
export function getToolAnnotations(toolName: string, element: HTMLDivElement) {
  const { items, viewport } = recordsForElement(toolName, element);
  return viewport ? filterFindings(viewport, items) : items;
}

/** The markers of these tools in one pane, on any of its slices. They are tool
 * state, so no query for findings lists them. One that is still being drawn is
 * no input yet. */
export function promptsIn(
  viewport: Types.IViewport,
  toolNames: readonly string[]
) {
  if (
    released(viewport) ||
    getEnabledElement(viewport.element)?.viewport !== viewport
  )
    return [];
  return toolNames
    .flatMap((name) => getToolCandidates(name, viewport.element))
    .filter((record) => !isDrawing(record));
}
