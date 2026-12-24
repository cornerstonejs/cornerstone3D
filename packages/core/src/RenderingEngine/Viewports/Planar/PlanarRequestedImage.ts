import { ViewportStatus } from '../../../enums';
import type PlanarMountedData from './PlanarMountedData';
import { PlanarRenderModeId } from './planarRenderModeIds';
import type {
  PlanarCanvasFrameRendering,
  PlanarRendering,
  PlanarVtkFrameRendering,
} from './planarRuntimeTypes';

type PlanarFrameRendering =
  | PlanarVtkFrameRendering
  | PlanarCanvasFrameRendering;

export type PlanarRequestedImageHost = {
  mountedData: Pick<PlanarMountedData, 'getCurrentBinding'>;
  render(): void;
};

/**
 * The image that was asked for last of a source that is drawn from its
 * images, as a scroll asks for it: whether the source shows it, still loads it
 * or failed to load it. The render path of the source does the loads and
 * keeps their state in its rendering; this class answers what follows from
 * that for the status and the draws of the viewport.
 */
class PlanarRequestedImage {
  /** Only the most recent request can release a pending frame. */
  private heldImageLoad?: Promise<void>;
  /** The renderings of a source that a drawn frame showed. */
  private readonly drawnRenderings = new WeakSet<PlanarRendering>();

  constructor(private readonly host: PlanarRequestedImageHost) {}

  /** Whether the source does not show the image that was asked for last. */
  isBehind(): boolean {
    return Boolean(this.getSourceBehindItsRequest());
  }

  /** The index of the image that was asked for last and does not show yet. */
  getAwaitedImageIdIndex(): number | undefined {
    return this.getSourceBehindItsRequest()?.lastRequestedImageIdIndex;
  }

  /**
   * The status of a viewport whose source does not show the image that was
   * asked for last: LOADING, and LOAD_FAILED after that load failed. Undefined
   * when the source shows it. It follows the load, and asks for a draw when the
   * load ends without the image.
   */
  followLoad():
    | ViewportStatus.LOADING
    | ViewportStatus.LOAD_FAILED
    | undefined {
    const rendering = this.getSourceBehindItsRequest();

    if (!rendering) {
      this.heldImageLoad = undefined;
      return;
    }

    const { imageLoad, lastRequestedImageIdIndex } = rendering;

    if (lastRequestedImageIdIndex === rendering.failedImageIdIndex) {
      return ViewportStatus.LOAD_FAILED;
    }

    if (this.heldImageLoad !== imageLoad) {
      this.heldImageLoad = imageLoad;
      void imageLoad.then(() => {
        // Placing the new image releases the hold. If the current load
        // ended without placing it, redraw once with the previous image.
        if (
          this.heldImageLoad === imageLoad &&
          rendering.imageLoad === imageLoad
        ) {
          this.heldImageLoad = undefined;
          rendering.failedImageIdIndex = lastRequestedImageIdIndex;
          this.host.render();
        }
      });
    }

    return ViewportStatus.LOADING;
  }

  /**
   * For the image of a layer that is drawn from its images over the source:
   * resolves once the source shows the image that was asked for last (true)
   * or its load ended without it (false). A pan draws the pane while the
   * source still loads, and must not show the layer of the next slice over
   * the picture of this one.
   */
  whenShown(displaySetId: string): Promise<boolean> | undefined {
    const source = this.getSourceBehindItsRequest();

    if (
      !source ||
      this.host.mountedData.getCurrentBinding()?.data.id === displaySetId
    ) {
      return;
    }

    const { lastRequestedImageIdIndex } = source;

    return source.imageLoad.then(
      () => source.currentImageIdIndex === lastRequestedImageIdIndex
    );
  }

  /** Remembers that a frame showed the source, see `hasDrawnSource`. */
  noteDrawn(): void {
    const rendering = this.getCurrentRendering();

    if (rendering) {
      this.drawnRenderings.add(rendering);
    }
  }

  /**
   * Whether a frame showed the source since its mount. A stack that opens on
   * an `initialViewReference` loads an image before it has drawn anything:
   * there is no picture to keep on display then, and the image that the mount
   * started with is not the one of the view.
   */
  hasDrawnSource(): boolean {
    return this.drawnRenderings.has(this.getCurrentRendering());
  }

  /** Lets an image that failed to load be loaded by the next request. */
  retry(imageIdIndex: number): void {
    const rendering = this.getFrameRendering();

    if (rendering?.failedImageIdIndex === imageIdIndex) {
      rendering.lastRequestedImageIdIndex = undefined;
      rendering.failedImageIdIndex = undefined;
    }
  }

  /**
   * The source while it is drawn from its images and does not show the image
   * that was asked for last: its load is running, or it failed.
   */
  private getSourceBehindItsRequest(): PlanarFrameRendering | undefined {
    const rendering = this.getFrameRendering();

    return rendering?.imageLoad &&
      rendering.lastRequestedImageIdIndex !== undefined &&
      rendering.lastRequestedImageIdIndex !== rendering.currentImageIdIndex
      ? rendering
      : undefined;
  }

  /** The rendering of a source that is drawn from its images. */
  private getFrameRendering(): PlanarFrameRendering | undefined {
    return asFrameRendering(this.getCurrentRendering());
  }

  private getCurrentRendering(): PlanarRendering | undefined {
    return this.host.mountedData.getCurrentBinding()?.rendering as
      | PlanarRendering
      | undefined;
  }
}

function asFrameRendering(
  rendering: PlanarRendering | undefined
): PlanarFrameRendering | undefined {
  return rendering?.renderMode === PlanarRenderModeId.CANVAS_FRAME ||
    rendering?.renderMode === PlanarRenderModeId.VTK_FRAME
    ? rendering
    : undefined;
}

/**
 * The load of an image of a rendering that draws images, when it is the image
 * that was asked for last.
 */
export function getRequestedImageLoad(
  rendering: PlanarRendering | undefined,
  imageIdIndex: number
): Promise<void> | undefined {
  const frameRendering = asFrameRendering(rendering);

  return frameRendering?.lastRequestedImageIdIndex === imageIdIndex
    ? frameRendering.imageLoad
    : undefined;
}

export default PlanarRequestedImage;
