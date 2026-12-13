import { getEnabledElement } from '@cornerstonejs/core';
import type { CINETypes } from '../../types';

// IDs are local to a rendering engine. The element also remains available to
// stopClip during teardown, after the viewport has been disabled.
const state = new WeakMap<
  HTMLDivElement,
  { owner: object; data: CINETypes.ToolData }
>();

export function addToolState(
  element: HTMLDivElement,
  data: CINETypes.ToolData
) {
  const owner = getEnabledElement(element)?.viewport;
  if (owner) state.set(element, { owner, data });
}

export function getToolState(
  element: HTMLDivElement
): CINETypes.ToolData | undefined {
  const entry = state.get(element);
  if (!entry) return;
  const owner = getEnabledElement(element)?.viewport;
  if (!owner || owner === entry.owner) return entry.data;
}
