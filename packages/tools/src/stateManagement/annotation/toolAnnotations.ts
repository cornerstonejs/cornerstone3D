import { filterFindings } from '../../display/evaluation';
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
