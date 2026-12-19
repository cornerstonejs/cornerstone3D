import { vtkOffscreenMultiRenderWindow } from './vtkClasses';
import uuidv4 from '../utilities/uuidv4';
import type {
  OffscreenCanvasContainer,
  VtkOffscreenMultiRenderWindow,
} from '../types';
import { attachWebGLContextEvents } from './helpers/attachWebGLContextEvents';
import {
  CANVAS_BYTES_PER_PIXEL,
  RENDER_BUFFER_BYTES_PER_PIXEL,
  removeGpuMemoryEntry,
  setGpuMemoryEntry,
} from '../utilities/gpuMemoryLedger';

/**
 * Manages a pool of WebGL contexts for parallel rendering.
 * Enables us distribute viewports across multiple contexts
 * for improved performance.
 */
class WebGLContextPool {
  private contexts: VtkOffscreenMultiRenderWindow[] = [];
  private offScreenCanvasContainers: OffscreenCanvasContainer[] = [];
  private viewportToContext: Map<string, number> = new Map();
  private viewportSizes: Map<string, { width: number; height: number }> =
    new Map();
  private contextMaxSizes: Map<number, { width: number; height: number }> =
    new Map();
  private detachContextEvents: Array<() => void> = [];

  /**
   * The prefix of the GPU memory ledger keys of this pool. The fixed cost of
   * each context is booked by its render window when vtk.js creates the
   * context (see `vtkStreamingOpenGLRenderWindow`), not here, because vtk.js
   * creates a context only at its first render.
   */
  private readonly ledgerKey = `contextPool:${uuidv4()}`;

  /**
   * Creates a pool with the specified number of WebGL contexts
   * @param count - Number of contexts to create
   * @param renderingEngineId - Owning engine id, carried on the
   * WEBGL_CONTEXT_LOST / WEBGL_CONTEXT_RESTORED events emitted for these
   * contexts
   * @param onContextRestored - Called with the index of a context after the
   * browser restored it and its GL objects were dropped
   */
  constructor(
    count: number,
    renderingEngineId = '',
    onContextRestored?: (contextIndex: number) => void
  ) {
    for (let i = 0; i < count; i++) {
      const offscreenMultiRenderWindow =
        vtkOffscreenMultiRenderWindow.newInstance();
      const container = Object.assign(document.createElement('div'), {
        width: 0,
        height: 0,
      });
      offscreenMultiRenderWindow.setContainer(container);

      this.detachContextEvents.push(
        attachWebGLContextEvents(
          offscreenMultiRenderWindow,
          renderingEngineId,
          i,
          () => onContextRestored?.(i)
        )
      );

      this.contexts.push(offscreenMultiRenderWindow);
      this.offScreenCanvasContainers.push(container);
    }
  }

  private renderBufferKey(contextIndex: number): string {
    return `${this.ledgerKey}:renderBuffer:${contextIndex}`;
  }

  private canvasKey(viewportId: string): string {
    return `${this.ledgerKey}:canvas:${viewportId}`;
  }

  /**
   * Records the GPU memory of the canvas of a viewport and of the render
   * buffer of its context, from the sizes that this pool tracks.
   *
   * The engine fits the offscreen canvas to the viewports that remain after
   * a removal, but leaves it as it is when no viewport remains, so the charge
   * of the render buffer stays then.
   */
  private updateLedger(contextIndex: number, viewportId?: string): void {
    const size = viewportId ? this.viewportSizes.get(viewportId) : undefined;
    const max = this.contextMaxSizes.get(contextIndex);

    if (viewportId) {
      setGpuMemoryEntry(this.canvasKey(viewportId), {
        kind: 'canvas',
        bytes: size ? size.width * size.height * CANVAS_BYTES_PER_PIXEL : 0,
      });
    }

    if (!max || max.width * max.height === 0) {
      return;
    }

    setGpuMemoryEntry(this.renderBufferKey(contextIndex), {
      kind: 'renderBuffer',
      bytes: max.width * max.height * RENDER_BUFFER_BYTES_PER_PIXEL,
    });
  }

  /**
   * Gets the context and container at the specified index
   * @param index - Context index
   * @returns Context and container, or null if index is invalid
   */
  getContextByIndex(index: number): {
    context: VtkOffscreenMultiRenderWindow;
    container: OffscreenCanvasContainer;
  } | null {
    if (index >= 0 && index < this.contexts.length) {
      return {
        context: this.contexts[index],
        container: this.offScreenCanvasContainers[index],
      };
    }
    return null;
  }

  /**
   * Associates a viewport with a specific context index
   * @param viewportId - ID of the viewport
   * @param contextIndex - Index of the context to assign
   */
  assignViewportToContext(viewportId: string, contextIndex: number): void {
    this.viewportToContext.set(viewportId, contextIndex);
  }

  /**
   * Gets the context index assigned to a viewport
   * @param viewportId - ID of the viewport
   * @returns Context index, or undefined if not assigned
   */
  getContextIndexForViewport(viewportId: string): number | undefined {
    return this.viewportToContext.get(viewportId);
  }

  /**
   * Gets all contexts in the pool
   * @returns Array of all contexts
   */
  getAllContexts(): VtkOffscreenMultiRenderWindow[] {
    return this.contexts;
  }

  /**
   * Gets the number of contexts in the pool
   * @returns Number of contexts
   */
  getContextCount(): number {
    return this.contexts.length;
  }

  /**
   * Updates the size of a viewport and recalculates the maximum size for its context
   * @param viewportId - ID of the viewport
   * @param width - New width
   * @param height - New height
   * @returns True if the maximum size for the context changed
   */
  updateViewportSize(
    viewportId: string,
    width: number,
    height: number
  ): boolean {
    const contextIndex = this.viewportToContext.get(viewportId);
    if (contextIndex === undefined) {
      return false;
    }

    // Update viewport size
    this.viewportSizes.set(viewportId, { width, height });

    // Calculate new maximum size for this context
    const previousMax = this.contextMaxSizes.get(contextIndex);
    const newMax = this.calculateMaxSizeForContext(contextIndex);

    // Update the max size
    this.contextMaxSizes.set(contextIndex, newMax);
    this.updateLedger(contextIndex, viewportId);

    // Return whether the max size changed
    return (
      !previousMax ||
      previousMax.width !== newMax.width ||
      previousMax.height !== newMax.height
    );
  }

  /**
   * Gets the maximum size for a given context
   * @param contextIndex - Index of the context
   * @returns Maximum width and height, or default size if no viewports
   */
  getMaxSizeForContext(contextIndex: number): {
    width: number;
    height: number;
  } {
    return this.contextMaxSizes.get(contextIndex);
  }

  /**
   * Calculates the maximum size needed for a context based on its viewports
   * @param contextIndex - Index of the context
   * @returns Maximum width and height
   */
  private calculateMaxSizeForContext(contextIndex: number): {
    width: number;
    height: number;
  } {
    let maxWidth = 0;
    let maxHeight = 0;

    // Find all viewports assigned to this context
    this.viewportToContext.forEach((assignedContext, viewportId) => {
      if (assignedContext === contextIndex) {
        const size = this.viewportSizes.get(viewportId);
        if (size) {
          maxWidth = Math.max(maxWidth, size.width);
          maxHeight = Math.max(maxHeight, size.height);
        }
      }
    });

    // Return the maximum dimensions (or minimum default if no viewports)
    return {
      width: maxWidth,
      height: maxHeight,
    };
  }

  /**
   * Removes a viewport from tracking
   * @param viewportId - ID of the viewport to remove
   */
  removeViewport(viewportId: string): void {
    const contextIndex = this.viewportToContext.get(viewportId);
    this.viewportToContext.delete(viewportId);
    this.viewportSizes.delete(viewportId);
    removeGpuMemoryEntry(this.canvasKey(viewportId));

    // Recalculate max size for the affected context
    if (contextIndex !== undefined) {
      const newMax = this.calculateMaxSizeForContext(contextIndex);
      this.contextMaxSizes.set(contextIndex, newMax);
      this.updateLedger(contextIndex);
    }
  }

  /**
   * Cleans up all contexts and releases resources
   */
  destroy(): void {
    this.detachContextEvents.forEach((detach) => detach());
    this.detachContextEvents = [];
    this.viewportToContext.forEach((_contextIndex, viewportId) => {
      removeGpuMemoryEntry(this.canvasKey(viewportId));
    });
    this.contexts.forEach((_context, index) => {
      removeGpuMemoryEntry(this.renderBufferKey(index));
    });
    this.contexts.forEach((context: VtkOffscreenMultiRenderWindow) => {
      context.delete();
    });
    this.contexts = [];
    this.offScreenCanvasContainers = [];
    this.viewportToContext.clear();
    this.viewportSizes.clear();
    this.contextMaxSizes.clear();
  }
}

export default WebGLContextPool;
