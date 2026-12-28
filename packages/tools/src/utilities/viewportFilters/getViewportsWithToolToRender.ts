import { getEnabledElement } from '@cornerstonejs/core';
import filterViewportsWithFrameOfReferenceUID from './filterViewportsWithFrameOfReferenceUID';
import filterViewportsWithToolEnabled from './filterViewportsWithToolEnabled';
import filterViewportsWithParallelNormals from './filterViewportsWithParallelNormals';

/**
 * Given a cornerstone3D enabled `element`, and a `toolName`, find all viewports
 * looking at the same Frame Of Reference that have the tool with the given `toolName`
 * active, passive or enabled.
 *
 * @param element - The target cornerstone3D enabled element.
 * @param toolName - The string toolName.
 * @param requireParallelNormals - If true, only return viewports that have parallel normals.
 *
 * @returns Matching viewport instances from this rendering engine.
 */
export default function getViewportsWithToolToRender(
  element: HTMLDivElement,
  toolName: string,
  requireParallelNormals = true
) {
  const enabledElement = getEnabledElement(element);
  if (!enabledElement) return [];
  const { renderingEngine, FrameOfReferenceUID } = enabledElement;

  let viewports = renderingEngine.getViewports();

  viewports = filterViewportsWithFrameOfReferenceUID(
    viewports,
    FrameOfReferenceUID
  );
  viewports = filterViewportsWithToolEnabled(viewports, toolName);

  const viewport = renderingEngine.getViewport(enabledElement.viewportId);

  if (requireParallelNormals) {
    viewports = filterViewportsWithParallelNormals(viewports, viewport);
  }

  return viewports;
}
