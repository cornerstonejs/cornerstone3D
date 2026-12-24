import renderingEngineCache from '../../renderingEngineCache';

/**
 * Runs a task at the start of the next frame of a rendering engine
 * (`runBeforeNextRender`), or at the next animation frame when the engine has
 * no such frame.
 *
 * @returns A function that drops the task.
 */
export function scheduleBeforeEngineFrame(
  renderingEngineId: string,
  task: () => void
): () => void {
  const renderingEngine = renderingEngineCache.get(renderingEngineId) as
    | { runBeforeNextRender?: (task: () => void) => () => void }
    | undefined;

  if (renderingEngine?.runBeforeNextRender) {
    return renderingEngine.runBeforeNextRender(task);
  }

  const frameId = requestAnimationFrame(() => task());

  return () => cancelAnimationFrame(frameId);
}

/**
 * Draws a viewport into its WebGL context without showing it and
 * without an event (`prepareViewport` of the rendering engine), so that
 * vtk.js builds the GL resources of what it shows.
 *
 * @returns false when the engine drew nothing
 */
export function drawWithoutShowing(
  renderingEngineId: string,
  viewportId: string
): boolean {
  const renderingEngine = renderingEngineCache.get(renderingEngineId) as
    | { prepareViewport?: (viewportId: string) => boolean }
    | undefined;

  return renderingEngine?.prepareViewport?.(viewportId) ?? false;
}
