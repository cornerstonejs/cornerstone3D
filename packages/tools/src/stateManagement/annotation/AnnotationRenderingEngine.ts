import {
  getEnabledElement,
  triggerEvent,
  getRenderingEngine,
} from '@cornerstonejs/core';
import { Events, ToolModes } from '../../enums';
import { draw as drawSvg } from '../../drawingSvg';
import getToolsWithModesForElement from '../../utilities/getToolsWithModesForElement';
import { segmentationContourDrawers } from '../../tools/displayTools/Contour/contourDrawers';
import type { AnnotationRenderedEventDetail } from '../../types/EventTypes';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'stateManagement.annotation.AnnotationRenderingEngine'
);
const { Active, Passive, Enabled } = ToolModes;

/**
 * AnnotationRenderingEngine is a class that is responsible for rendering
 * annotations defined in the renderAnnotation method of annotation tools on the page.
 * It mimics the RenderingEngine in the Cornerstone Core. Here it uses requestAnimationFrame
 * is used to render annotations by calling renderAnnotations() on each enabled tool. Note: This
 * is a Singleton class and should not be instantiated directly. To trigger
 * an annotation render for an HTML element containing a viewport you can use
 *
 * ```
 * triggerAnnotationRender(element)
 * ```
 */
class AnnotationRenderingEngine {
  public hasBeenDestroyed: boolean;
  private _needsRender: Set<HTMLDivElement> = new Set();
  private _afterRender = new Map<HTMLDivElement, Array<() => void>>();
  private _animationFrameSet = false;
  private _animationFrameHandle: number | null = null;
  private _viewportElements: Set<HTMLDivElement>;

  constructor() {
    this._viewportElements = new Set();
  }

  /**
   * Add the viewport's HTMLDivElement to the viewports for rendering. This method
   * just informs the annotationRenderingEngine about the viewport and
   * does not initiate a render.
   * @param viewportId - Viewport Unique identifier
   * @param element - HTMLDivElement
   */
  public addViewportElement(viewportId: string, element: HTMLDivElement) {
    this._viewportElements.add(element);
  }

  /**
   * Remove the viewport's HTMLDivElement from subsequent annotation renders
   * @param viewportId - Viewport Unique identifier
   */
  public removeViewportElement(viewportId: string, element: HTMLDivElement) {
    this._viewportElements.delete(element);

    // delete element from needsRender if element exist
    this._needsRender.delete(element);
    this._afterRender.delete(element);

    if (!this._needsRender.size) this._reset();
  }

  /**
   * It tells the AnnotationRenderingEngine to render the viewport element the next
   * time it renders.
   *
   * @param element - The element to render.
   */
  public renderViewport(element: HTMLDivElement): void {
    this._setViewportsToBeRenderedNextFrame([element]);
  }

  /**
   * Requests a render of the element and calls `callback` once that render
   * has drawn, also when it fails. This render draws the contours of
   * segmentations, so their render event waits for it. An element that this
   * engine does not draw gets the call at once.
   *
   * @param element - The element of the viewport.
   * @param callback - Called once, after the draw.
   */
  public afterNextRender(element: HTMLDivElement, callback: () => void): void {
    if (!this._viewportElements.has(element)) {
      callback();
      return;
    }
    const callbacks = this._afterRender.get(element) ?? [];
    callbacks.push(callback);
    this._afterRender.set(element, callbacks);
    this._setViewportsToBeRenderedNextFrame([element]);
  }

  /**
   * _throwIfDestroyed Throws an error if trying to interact with the `RenderingEngine`
   * instance after its `destroy` method has been called.
   */
  private _throwIfDestroyed() {
    if (this.hasBeenDestroyed) {
      throw new Error(
        'this.destroy() has been manually called to free up memory, can not longer use this instance. Instead make a new one.'
      );
    }
  }

  private _renderFlaggedViewports = () => {
    try {
      this._throwIfDestroyed();
      // Consume a request before drawing. If a listener flags the same pane
      // again, its new request belongs to the next frame.
      for (const element of [...this._needsRender]) {
        if (
          !this._needsRender.delete(element) ||
          !this._viewportElements.has(element)
        )
          continue;
        // Taken before the draw: a callback added during it waits for the
        // next render.
        const callbacks = this._afterRender.get(element);
        this._afterRender.delete(element);
        try {
          this._triggerRender(element);
        } catch (error) {
          console.error('Cornerstone annotation render failed', error);
        }
        for (const callback of callbacks ?? []) {
          try {
            callback();
          } catch (error) {
            console.error(
              'Cornerstone annotation render callback failed',
              error
            );
          }
        }
      }
    } finally {
      this._animationFrameSet = false;
      this._animationFrameHandle = null;
      if (!this.hasBeenDestroyed) this._render();
    }
  };

  private _setAllViewportsToBeRenderedNextFrame() {
    const elements = [...this._viewportElements.values()];

    elements.forEach((element) => {
      this._needsRender.add(element);
    });

    this._renderFlaggedViewports();
  }

  private _setViewportsToBeRenderedNextFrame(elements: HTMLDivElement[]) {
    const elementsEnabled = [...this._viewportElements.values()];

    // Add the viewports to the set of flagged viewports
    elements.forEach((element) => {
      // only enabledElement need to render
      if (elementsEnabled.indexOf(element) !== -1) {
        this._needsRender.add(element);
      }
    });

    // Render any flagged viewports
    this._render();
  }

  /**
   * _render Sets up animation frame if necessary
   */
  private _render() {
    // If we have viewports that need rendering and we have not already
    // set the RAF callback to run on the next frame.
    if (this._needsRender.size > 0 && this._animationFrameSet === false) {
      this._animationFrameHandle = window.requestAnimationFrame(
        this._renderFlaggedViewports
      );

      // Set the flag that we have already set up the next RAF call.
      this._animationFrameSet = true;
    }
  }

  _triggerRender(element) {
    const enabledElement = getEnabledElement(element);

    if (!enabledElement) {
      // Happens during testing, and isn't an issue as it just means there
      // is overlap between shutdown and re-render
      return;
    }

    const renderingEngine = getRenderingEngine(
      enabledElement.renderingEngineId
    );
    if (!renderingEngine) {
      cs3dLogger.warn('rendering Engine has been destroyed');
      return;
    }

    const groupTools = getToolsWithModesForElement(element, [
      Active,
      Passive,
      Enabled,
    ]);
    // Contours of segmentations draw in every viewport, also without a tool
    // group, as labelmaps and surfaces do. A tool group adds interaction.
    const enabledTools = [
      ...groupTools,
      ...segmentationContourDrawers(enabledElement.viewport, groupTools),
    ];

    const { renderingEngineId, viewportId } = enabledElement;
    const eventDetail: AnnotationRenderedEventDetail = {
      element,
      renderingEngineId,
      viewportId,
    };

    // const enabledToolsWithAnnotations = enabledTools.filter((tool) => {
    //   const annotations = getAnnotations(tool.getToolName(), {FrameOfReferenceUID});
    //   return annotations && annotations.length;
    // });

    drawSvg(element, (svgDrawingHelper) => {
      let anyRendered = false;
      const handleDrawSvg = (tool) => {
        if (tool.renderAnnotation) {
          const rendered = tool.renderAnnotation(
            enabledElement,
            svgDrawingHelper
          );
          anyRendered = anyRendered || rendered;
        }
      };

      /**
       * We should be able to filter tools that don't have annotations, but
       * currently some of tools have renderAnnotation method BUT
       * don't keep annotation in the state, so if we do so, the tool will not be
       * rendered.
       */
      enabledTools.forEach(handleDrawSvg);

      if (anyRendered) {
        triggerEvent(element, Events.ANNOTATION_RENDERED, { ...eventDetail });
      }
    });
  }

  /**
   * _reset Resets the `RenderingEngine`
   */
  private _reset() {
    window.cancelAnimationFrame(this._animationFrameHandle);

    this._needsRender.clear();
    this._animationFrameSet = false;
    this._animationFrameHandle = null;

    this._setAllViewportsToBeRenderedNextFrame();
  }
}

const annotationRenderingEngine = new AnnotationRenderingEngine();

export { annotationRenderingEngine };
