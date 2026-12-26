import { getConfiguration } from '../init';
import TiledRenderingEngine from './TiledRenderingEngine';
import ContextPoolRenderingEngine from './ContextPoolRenderingEngine';
import type BaseRenderingEngine from './BaseRenderingEngine';
import type {
  IViewport,
  PublicViewportInput,
  VtkOffscreenMultiRenderWindow,
} from '../types';
import { RenderingEngineModeEnum } from '../enums';
import { coreLog } from '../utilities/logger';

const log = coreLog.getLogger('RenderingEngine');

class RenderingEngine {
  private _implementation?: BaseRenderingEngine;

  constructor(id?: string) {
    const config = getConfiguration();
    const renderingEngineMode = config?.rendering?.renderingEngineMode;

    switch (renderingEngineMode) {
      case RenderingEngineModeEnum.Tiled:
        this._implementation = new TiledRenderingEngine(id);
        break;
      case RenderingEngineModeEnum.ContextPool:
        this._implementation = new ContextPoolRenderingEngine(id);
        break;
      default:
        log.warn(
          `RenderingEngine: Unknown rendering engine mode "${renderingEngineMode}". Defaulting to Next rendering engine.`
        );
        this._implementation = new ContextPoolRenderingEngine(id);
        break;
    }
  }

  get id(): string {
    return this._implementation.id;
  }

  /** Whether `destroy()` ran. The engine then draws nothing and takes no viewport. */
  get hasBeenDestroyed(): boolean {
    return this._implementation.hasBeenDestroyed;
  }

  /**
   * The one offscreen window of the tiled engine. The context pool engine has a
   * window for each context and gives undefined here: use
   * `getOffscreenMultiRenderWindow(viewportId)`, which works for both.
   */
  get offscreenMultiRenderWindow(): VtkOffscreenMultiRenderWindow | undefined {
    return this._implementation.offscreenMultiRenderWindow;
  }

  public disableViewport(viewportId: string): void {
    return this._implementation.disableElement(viewportId);
  }

  public enableElement(viewportInputEntry: PublicViewportInput): void {
    return this._implementation.enableElement(viewportInputEntry);
  }

  public disableElement(viewportId: string): void {
    return this._implementation.disableElement(viewportId);
  }

  public setViewports(publicViewportInputEntries: PublicViewportInput[]): void {
    return this._implementation.setViewports(publicViewportInputEntries);
  }

  public resize(immediate = true, keepCamera = true): void {
    return this._implementation.resize(immediate, keepCamera);
  }

  public getViewport<T = IViewport>(viewportId: string): T {
    return this._implementation.getViewport<T>(viewportId);
  }

  public getViewports(): IViewport[] {
    return this._implementation.getViewports();
  }

  public getRenderer(viewportId: string) {
    return this._implementation.getRenderer(viewportId);
  }

  public fillCanvasWithBackgroundColor(
    canvas: HTMLCanvasElement,
    backgroundColor: [number, number, number]
  ) {
    return this._implementation.fillCanvasWithBackgroundColor(
      canvas,
      backgroundColor
    );
  }

  public render(): void {
    return this._implementation.render();
  }

  public renderViewports(viewportIds: string[]): void {
    return this._implementation.renderViewports(viewportIds);
  }

  public renderViewport(viewportId: string): void {
    return this._implementation.renderViewport(viewportId);
  }

  /**
   * Registers a task that runs after each frame that drew viewports, with
   * the ids of those viewports, synchronously right after the
   * `IMAGE_RENDERED` events of the frame. See
   * `BaseRenderingEngine.registerAfterRenderTask`.
   *
   * @returns A function that removes the task
   */
  public registerAfterRenderTask(
    task: (renderedViewportIds: ReadonlyArray<string>) => void
  ): () => void {
    return this._implementation.registerAfterRenderTask(task);
  }

  public destroy(): void {
    return this._implementation.destroy();
  }

  public getOffscreenMultiRenderWindow(
    viewportId?: string
  ): VtkOffscreenMultiRenderWindow {
    return this._implementation.getOffscreenMultiRenderWindow(viewportId);
  }
}

export default RenderingEngine;
