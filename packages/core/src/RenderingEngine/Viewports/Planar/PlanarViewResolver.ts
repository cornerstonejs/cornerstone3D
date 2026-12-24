import type PlanarMountedData from './PlanarMountedData';
import { resolvePlanarViewportView } from './PlanarResolvedView';
import type { PlanarRendering } from './planarRuntimeTypes';
import type {
  PlanarPayload,
  PlanarViewportRenderContext,
  PlanarViewState,
} from './PlanarViewportTypes';
import type { LoadedData } from '../ViewportArchitectureTypes';

export type ResolvedPlanarViewportView = NonNullable<
  ReturnType<typeof resolvePlanarViewportView>
>;

/** What a view is resolved with in place of what the viewport shows. */
export type PlanarViewResolutionArgs = {
  frameOfReferenceUID?: string;
  sliceIndex?: number;
};

type CanvasSize = { width: number; height: number };

type CanvasDimensions = { canvasHeight: number; canvasWidth: number };

type ResolvedViewCache = {
  sourceDisplaySetId?: string;
  canvasHeight: number;
  canvasWidth: number;
  data?: LoadedData<PlanarPayload>;
  rendering?: PlanarRendering;
  resolvedView: ResolvedPlanarViewportView;
  revision: number;
  viewState: PlanarViewState;
};

export type PlanarViewResolverHost = {
  renderContext: PlanarViewportRenderContext;
  mountedData: Pick<
    PlanarMountedData,
    'getCurrentBinding' | 'getSourceDisplaySetId'
  >;
  /** The frame of reference of the source, or the one made for its images. */
  getFrameOfReferenceUID(): string;
  /** The size of the canvas now, undefined while the element has no size. */
  keepCanvasSize(): CanvasSize | undefined;
  /** The size that the view is framed at while the element has no size. */
  getFramingCanvasSize(): CanvasSize;
};

/**
 * Resolves the view state of a planar viewport against the source and the
 * canvas, and keeps the answer and the size of the canvas between two changes.
 * It is the one owner of both: whoever changes what a view is resolved from
 * calls `clear`, and nothing else keeps a resolved view.
 */
class PlanarViewResolver {
  private resolvedViewCache?: ResolvedViewCache;
  private resolvedViewCacheRevision = 0;
  // Canvas CSS dimensions, cached to avoid a forced layout reflow on every
  // resolve()/coordinate-transform call. Reading clientWidth/
  // clientHeight synchronously flushes layout; during annotation rendering (e.g.
  // many DICOM RT contours) the SVG annotation layer is written between those
  // reads, so each read becomes a reflow (layout thrash). The canvas CSS size
  // only changes on resize(), which clears this cache, so the hot resolve and
  // transform paths can safely reuse the cached value within a frame.
  private cachedCanvasDimensions?: CanvasDimensions;

  constructor(private readonly host: PlanarViewResolverHost) {}

  /**
   * The resolved view of the view state, kept until the view state, the source,
   * its data or rendering, the canvas size or the revision changes. A render
   * path bumps the revision (`invalidateResolvedView`) when it draws another
   * image or slice, so the frame of reference of the drawn image, which comes
   * from its metadata, is read when the view is resolved and not on each
   * lookup: a coordinate transform, which a tool makes for each point that it
   * draws, reads no metadata.
   */
  resolve(
    viewState: PlanarViewState,
    args: PlanarViewResolutionArgs = {}
  ): ResolvedPlanarViewportView | undefined {
    if (args.frameOfReferenceUID || typeof args.sliceIndex === 'number') {
      return this.resolveUncached(viewState, args);
    }

    const binding = this.host.mountedData.getCurrentBinding();
    const data = binding?.data as LoadedData<PlanarPayload> | undefined;
    const rendering = binding?.rendering as PlanarRendering | undefined;
    const sourceDisplaySetId = this.host.mountedData.getSourceDisplaySetId();
    const cache = this.resolvedViewCache;

    if (!rendering) {
      return this.resolveUncached(viewState, args);
    }

    const { canvasHeight, canvasWidth } = this.getCanvasDimensions();

    if (
      cache &&
      cache.sourceDisplaySetId === sourceDisplaySetId &&
      cache.viewState === viewState &&
      cache.data === data &&
      cache.rendering === rendering &&
      cache.canvasHeight === canvasHeight &&
      cache.canvasWidth === canvasWidth &&
      cache.revision === this.resolvedViewCacheRevision
    ) {
      return cache.resolvedView;
    }

    const resolvedView = resolvePlanarViewportView({
      viewState,
      data,
      frameOfReferenceUID: this.host.getFrameOfReferenceUID(),
      renderContext: this.host.renderContext,
      rendering,
      canvasDimensions: {
        canvasHeight,
        canvasWidth,
      },
    });

    if (resolvedView) {
      this.resolvedViewCache = {
        sourceDisplaySetId,
        canvasHeight,
        canvasWidth,
        data,
        rendering,
        resolvedView,
        revision: this.resolvedViewCacheRevision,
        viewState,
      };
    }

    return resolvedView;
  }

  /** The view of a view state that the viewport need not show. */
  resolveUncached(
    viewState: PlanarViewState,
    args: PlanarViewResolutionArgs = {}
  ): ResolvedPlanarViewportView | undefined {
    const binding = this.host.mountedData.getCurrentBinding();
    const rendering = binding?.rendering as PlanarRendering | undefined;

    return resolvePlanarViewportView({
      viewState,
      data: binding?.data as LoadedData<PlanarPayload> | undefined,
      frameOfReferenceUID:
        args.frameOfReferenceUID ?? this.host.getFrameOfReferenceUID(),
      renderContext: this.host.renderContext,
      rendering,
      canvasDimensions: rendering ? this.getCanvasDimensions() : undefined,
      sliceIndex: args.sliceIndex,
    });
  }

  /** Forgets the resolved view: something that it was resolved from changed. */
  clear(): void {
    this.resolvedViewCache = undefined;
    this.resolvedViewCacheRevision += 1;
  }

  /**
   * Forgets the size of the canvas: the canvas CSS size may have changed, so
   * the next resolve/transform re-reads clientWidth/clientHeight exactly once.
   */
  clearCanvasSize(): void {
    this.cachedCanvasDimensions = undefined;
  }

  /** The CSS size of the canvas that shows the view, or of an empty pane. */
  getCanvasSize(): CanvasSize {
    const { element } = this.host.renderContext.viewport;

    if (this.host.mountedData.getCurrentBinding()?.rendering) {
      const { canvasHeight, canvasWidth } = this.getCanvasDimensions();

      return {
        width: canvasWidth || element.clientWidth,
        height: canvasHeight || element.clientHeight,
      };
    }

    return {
      width: element.clientWidth,
      height: element.clientHeight,
    };
  }

  /**
   * Returns the canvas CSS dimensions, reading clientWidth/clientHeight at most
   * once per resize() rather than on every call. clientWidth/clientHeight force
   * a synchronous layout reflow when layout is dirty; the annotation rendering
   * loop (worldToCanvas per contour point, interleaved with SVG writes) would
   * otherwise thrash layout. Canvas CSS size only changes on resize(), which
   * invalidates this cache. While the element has no size they are the last
   * size that the canvas had (`getFramingCanvasSize`), which is not cached, so
   * the size of the element is read again once it has one.
   */
  private getCanvasDimensions(): CanvasDimensions {
    const cached = this.cachedCanvasDimensions;
    if (cached) {
      return cached;
    }

    const measured = this.host.keepCanvasSize();
    const { width, height } = measured ?? this.host.getFramingCanvasSize();
    const dimensions = { canvasHeight: height, canvasWidth: width };

    // Don't cache a transient 0x0 read (canvas not laid out yet); recompute
    // until the element has real dimensions so a stale zero never sticks.
    if (measured) {
      this.cachedCanvasDimensions = dimensions;
    }

    return dimensions;
  }
}

export default PlanarViewResolver;
