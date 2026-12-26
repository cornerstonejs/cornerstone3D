import getRenderingEngine, {
  getRenderingEngines,
} from './RenderingEngine/getRenderingEngine';
import type { IEnabledElement } from './types';
import { viewportHasFrameOfReferenceUID } from './RenderingEngine/Viewports/ViewportArchitectureTypes';

/**
 * A convenience method to find an EnabledElement given a reference to its
 * associated element. Commonly used in code that's handling a custom
 * event emitted by this library.
 *
 * @example
 * Using the renderingEngine to find the enabled element:
 * ```javascript
 * const element = getRenderingEngine(renderingEngineId)
 *    .getViewport(viewportId)
 *    .element
 *
 * const enabledElement = getEnabledElement(element)
 * ```
 *
 * @example
 * Using a cornerstone event's "element"
 * ```javascript
 * // Our "cornerstone events" contain the source element, which is
 * // raised on the viewport's div element
 * const { element } = evt.detail
 * const enabledElement = getEnabledElement(element)
 * ```
 *
 * @param element - a reference to an EnabledElement/Viewport's div element
 * @returns the associated EnabledElement, or undefined if no matching EnabledElement
 * can be found. An application can mount a view again under the same ids before
 * it destroys the old one: the ids then name the viewport of the new element, and
 * the old element has none.
 */
export default function getEnabledElement(
  element: HTMLDivElement | undefined
): IEnabledElement | undefined {
  if (!element) {
    return;
  }

  const { viewportUid, renderingEngineUid } = element.dataset;
  const enabledElement = getEnabledElementByIds(
    viewportUid,
    renderingEngineUid
  );
  const owner = enabledElement?.viewport.element;

  return !owner || owner === element ? enabledElement : undefined;
}

/**
 * Similar to {@link getEnabledElement}, but takes the IDs of the
 * renderingEngine and viewport as parameters to return the associated
 * EnabledElement.
 *
 * @param viewportId - The Id of the viewport
 * @param renderingEngineId - The Id of the rendering engine.
 * @returns The enabled element which is an object that contains the viewport, rendering
 * engine, viewport Id, rendering engine Id, and the Frame of Reference UID.
 */
export function getEnabledElementByIds(
  viewportId: string,
  renderingEngineId: string
): IEnabledElement {
  if (!renderingEngineId || !viewportId) {
    return;
  }

  const renderingEngine = getRenderingEngine(renderingEngineId);

  if (!renderingEngine || renderingEngine.hasBeenDestroyed) {
    return;
  }

  const viewport = renderingEngine.getViewport(viewportId);

  if (!viewport) {
    return;
  }

  const FrameOfReferenceUID = viewportHasFrameOfReferenceUID(viewport)
    ? viewport.getFrameOfReferenceUID()
    : undefined;

  return {
    viewport,
    renderingEngine,
    viewportId,
    renderingEngineId,
    FrameOfReferenceUID,
  };
}

/**
 * Returns the enabled element when exactly one engine contains this viewport ID.
 * Use getEnabledElementByIds with both IDs when several engines share a name.
 */
export function getEnabledElementByViewportId(viewportId: string) {
  let match: string;
  for (const engine of getRenderingEngines()) {
    if (!engine.getViewport(viewportId)) continue;
    if (match !== undefined) return;
    match = engine.id;
  }
  return match === undefined
    ? undefined
    : getEnabledElementByIds(viewportId, match);
}

/**
 * Get all the enabled elements from all the rendering engines
 * @returns An array of enabled elements.
 */
export function getEnabledElements(): IEnabledElement[] {
  const enabledElements = [];

  const renderingEngines = getRenderingEngines();

  renderingEngines.forEach((renderingEngine) => {
    const viewports = renderingEngine.getViewports();

    viewports.forEach(({ element }) => {
      enabledElements.push(getEnabledElement(element));
    });
  });

  return enabledElements;
}
