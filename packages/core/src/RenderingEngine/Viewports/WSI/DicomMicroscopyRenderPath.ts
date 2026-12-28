import { Events as EVENTS, ViewportType } from '../../../enums';
import eventTarget from '../../../eventTarget';
import type * as EventTypes from '../../../types/EventTypes';
import triggerEvent from '../../../utilities/triggerEvent';
import { isGestureTaken } from '../../../utilities/viewerGestureBridge';
import {
  getDicomMicroscopyViewer,
  type WSIMapEventLike,
  type WSIMapLike,
  type WSIMapViewLike,
} from '../../../utilities/WSIUtilities';
import type {
  DataAddOptions,
  LoadedData,
  RenderPathAttachment,
  RenderPathDefinition,
  RenderPath,
} from '../ViewportArchitectureTypes';
import getMediaColorMatrix from '../mediaColorMatrix';
import MediaColorFilter from '../MediaColorFilter';
import mountOverCanvas from '../mountOverCanvas';
import type {
  WSIDisplaySetAppearance,
  WSIRendering,
  WSIPayload,
  WSIViewState,
  WSIViewportRenderContext,
} from './WSIViewportTypes';

const EVENT_POSTRENDER = 'postrender';
const EVENT_RENDERCOMPLETE = 'rendercomplete';
/** The events of the viewer for a frame that it loaded or failed to load. */
const EVENT_FRAME_ENDED = 'dicommicroscopyviewer_frame_loading_ended';
const EVENT_FRAME_ERROR = 'dicommicroscopyviewer_frame_loading_error';
/** The least zoom level: the whole slide shows in one pixel. */
const LEAST_LEVEL = -8;
/**
 * How many pixels of the screen one pixel of the slide takes along a side at
 * most. They are CSS pixels, as those of the canvas and of the resolution of
 * the map: a pixel of the slide then gets as large for the eye on each display,
 * and a stored view and a linked viewport stop at the same place on each.
 */
const MOST_SCREEN_PIXELS = 32;
/** The map events with which a gesture of the microscopy viewer starts. */
const GESTURE_EVENTS = ['wheel', 'pointerdown'];
/** The events with which an interaction starts. */
const START_EVENTS = [
  'pointerdown',
  'mousedown',
  'touchstart',
  'dblclick',
  'wheel',
];

type ViewerFrameDetail = {
  payload?: {
    sopInstanceUID?: string;
    frameNumber?: number;
    /** The pixels, of a frame that has loaded. */
    pixelArray?: unknown;
  };
};

/**
 * Tells of a frame of the slide that did not load, as an image loader tells of
 * an image. The viewer logs the cause and does not give it.
 */
function reportFailedFrame(
  imageIds: string[],
  { sopInstanceUID, frameNumber }: ViewerFrameDetail['payload']
): void {
  const imageId =
    imageIds.find((id) => id.includes(`/${sopInstanceUID}/`)) ?? imageIds[0];
  const detail: EventTypes.ImageLoadedFailedEventDetail = {
    imageId: imageId.replace(/\/frames\/\d+/, `/frames/${frameNumber}`),
    error: new Error(
      `Frame ${frameNumber} of the slide image ${sopInstanceUID} did not load`
    ),
  };

  triggerEvent(eventTarget, EVENTS.IMAGE_LOAD_FAILED, detail);
}

/**
 * Whether the map still shows the view that it drew a frame of. An event
 * without a frame is one of the view on display.
 */
function showsViewOf(map: WSIMapLike, event?: WSIMapEventLike): boolean {
  const drawn = event?.frameState?.viewState;
  const view = map.getView();

  if (!drawn || !view) {
    return true;
  }

  const [x, y] = view.getCenter();

  return (
    drawn.resolution === view.getResolution() &&
    drawn.rotation === view.getRotation() &&
    drawn.center[0] === x &&
    drawn.center[1] === y
  );
}

/**
 * Gives the map the limits of the zoom of a slide.
 *
 * Out, it shows the whole slide in a pane of any size. Its coarsest resolution
 * shows the longer side of the slide in 256 pixels, so a smaller pane cut the
 * slide off. The map still zooms out no further than the whole slide.
 *
 * In, it stops at `MOST_SCREEN_PIXELS`. Past that there is nothing more to see,
 * and the world points, in single precision, no longer match the picture.
 *
 * Both limits are zoom levels, which stay as they are. OpenLayers puts whole
 * levels between the two, so the least one lies a whole number under the most.
 *
 * The limits are hard. The map would let a pinch and a trackpad go past a limit
 * and spring back, which moves the point under the fingers. A pan in between
 * would be worked out from a zoom that does not last, and the pan is measured
 * from the centre of the slide: far in, one per cent of it is many screens.
 */
function limitZoom(map: WSIMapLike): void {
  const view = map.getView();

  if (
    !view?.setMinZoom ||
    !view.setMaxZoom ||
    view.getZoomForResolution === undefined
  ) {
    return;
  }

  const most = view.getZoomForResolution(1 / MOST_SCREEN_PIXELS);

  view.set?.('smoothResolutionConstraint', false);
  view.setMinZoom(most - Math.ceil(most - LEAST_LEVEL));
  // Between two whole levels, so that no rounding takes one off.
  view.setMaxZoom(most + 0.5);
  view.fit?.(view.getProjection().getExtent(), { size: map.getSize?.() });
}

/**
 * Lets the map forget a zoom past its limits. It remembers the resolution that
 * a gesture or a call asked for and shows the limit, so a slide that was zoomed
 * out past its fit got smaller with the next smaller size of the pane. Only a
 * turned slide needs that memory: with the turn back it is as large as before.
 */
function forgetZoomPastLimits(
  view: WSIMapViewLike,
  slideRotation: number
): void {
  if (
    view.getRotation() === slideRotation &&
    !view.getInteracting?.() &&
    !view.getAnimating?.()
  ) {
    view.setResolution?.(view.getResolution());
  }
}

/** @internal */
export class DicomMicroscopyRenderPath
  implements RenderPath<WSIViewportRenderContext>
{
  async addData(
    ctx: WSIViewportRenderContext,
    data: LoadedData,
    options: DataAddOptions
  ): Promise<RenderPathAttachment<WSIDisplaySetAppearance>> {
    const slide: WSIPayload = data as unknown as LoadedData<WSIPayload>;
    const DicomMicroscopyViewer = await getDicomMicroscopyViewer();
    const microscopyElement = document.createElement('div');

    microscopyElement.setAttribute('class', 'DicomMicroscopyViewer');
    microscopyElement.style.background = 'black';
    microscopyElement.style.width = '100%';
    microscopyElement.style.height = '100%';
    microscopyElement.style.position = 'absolute';
    microscopyElement.style.left = '0';
    microscopyElement.style.top = '0';
    // The controls of the viewer have z-indices of their own, which would lift
    // them over the annotations.
    microscopyElement.style.isolation = 'isolate';
    mountOverCanvas(ctx, microscopyElement, '.DicomMicroscopyViewer');

    let hasFrame = false;
    const failedFrames = new Set<string>();
    const frameHandler = (event: Event) => {
      const { payload } = (event as CustomEvent<ViewerFrameDetail>).detail;

      if (event.type === EVENT_FRAME_ENDED) {
        // The viewer also ends a frame that failed, without its pixels.
        hasFrame ||= Boolean(payload?.pixelArray);
        return;
      }

      // The overview asks for the same frames as the map.
      const frame = `${payload.sopInstanceUID}/${payload.frameNumber}`;

      if (!failedFrames.has(frame)) {
        failedFrames.add(frame);
        reportFailedFrame(slide.imageIds, payload);
      }
    };

    const viewer = new DicomMicroscopyViewer.viewer.VolumeImageViewer({
      client: slide.client,
      metadata: slide.volumeImages,
      controls: ['overview', 'position'],
      retrieveRendered: false,
      // The zoom goes on past the levels of the slide. With the list of its
      // levels a slide with a thumbnail, or with one level, opened cut off and
      // zoomed no further than one pixel of the slide for one of the screen.
      useTileGridResolutions: false,
      bindings: {},
    });

    [EVENT_FRAME_ENDED, EVENT_FRAME_ERROR].forEach((name) =>
      microscopyElement.addEventListener(name, frameHandler)
    );
    viewer.render({ container: microscopyElement });
    viewer.deactivateDragPanInteraction();

    const map = viewer.getMap();

    limitZoom(map);
    // The controls of the viewer, such as the overview, lie in the viewport.
    // Without this, a drag in the overview also draws on the slide.
    const controls = map.getOverlayContainerStopEvent?.();
    START_EVENTS.forEach((type) =>
      controls?.addEventListener(type, (event) => event.stopPropagation(), {
        passive: true,
      })
    );
    const slideRotation = map.getView()?.getRotation() ?? 0;
    const postrenderHandler = () => {
      forgetZoomPastLimits(map.getView(), slideRotation);
      ctx.onMapFrame(data.id);
      triggerEvent(ctx.element, EVENTS.IMAGE_RENDERED, {
        element: ctx.element,
        viewportId: ctx.viewportId,
        renderingEngineId: ctx.renderingEngineId,
        rendering: {
          displaySetId: data.id,
          renderMode: 'wsi2d',
        },
      });
    };

    // The map tells of a complete frame a moment after it drew it. When the
    // view changed in between, the frame of the new view is still to come.
    const rendercompleteHandler = (event?: WSIMapEventLike) => {
      if (showsViewOf(map, event)) {
        ctx.onMapComplete(data.id, hasFrame || failedFrames.size === 0);
      }
    };

    // A gesture that a tool takes does not also move the map: the map keeps an
    // event for which a listener gives false from its interactions.
    const gestureHandler = ({
      originalEvent,
      activePointers,
    }: WSIMapEventLike) => {
      const event = originalEvent as WheelEvent | PointerEvent;
      const isTouch = (event as PointerEvent).pointerType === 'touch';

      return !isGestureTaken({
        element: ctx.element,
        viewportId: ctx.viewportId,
        renderingEngineId: ctx.renderingEngineId,
        event,
        touches: isTouch ? activePointers.length : undefined,
      });
    };

    GESTURE_EVENTS.forEach((name) => map.on(name, gestureHandler));
    map.on(EVENT_POSTRENDER, postrenderHandler);
    map.on(EVENT_RENDERCOMPLETE, rendercompleteHandler);
    Object.assign(microscopyElement.style, {
      '--ol-partial-background-color': 'rgba(127, 127, 127, 0.7)',
      '--ol-foreground-color': '#000000',
      '--ol-subtle-foreground-color': '#000',
      '--ol-subtle-background-color': 'rgba(78, 78, 78, 0.5)',
      background: 'none',
    });

    const rendering: WSIRendering = {
      renderMode: 'wsi2d',
      microscopyElement,
      colorFilter: new MediaColorFilter(microscopyElement),
      viewer,
      map,
      transformUtils: DicomMicroscopyViewer.utils,
      postrenderHandler,
      rendercompleteHandler,
      gestureHandler,
      frameHandler,
      slideRotation,
    };

    // The map draws again when its view changes, and not when the browser gives
    // a lost WebGL context back. The event does not bubble, and it ends with
    // the element.
    microscopyElement.addEventListener(
      'webglcontextrestored',
      () => this.resize(rendering, ctx),
      { capture: true }
    );

    return {
      rendering,
      updateAppearance: (props) => {
        this.updateAppearance(rendering, props);
      },
      applyViewState: (camera) => {
        this.applyViewState(rendering, camera);
      },
      getFrameOfReferenceUID: () => {
        return this.getFrameOfReferenceUID(slide);
      },
      render: () => {
        map.render?.();
      },
      resize: () => {
        this.resize(rendering, ctx);
      },
      removeData: () => {
        this.removeData(rendering);
      },
    };
  }

  /**
   * Gives the map the size of the element, and the overview a size that suits
   * it: the viewer measures the overview by the map. In a hidden element the
   * overview would get no size, so it waits for the element to show.
   */
  private resize(
    { viewer, map }: WSIRendering,
    { element }: WSIViewportRenderContext
  ): void {
    if (viewer.resize && element.clientWidth && element.clientHeight) {
      viewer.resize();
    } else {
      map.updateSize?.();
    }

    map.render?.();
  }

  /**
   * Applies the appearance of the slide. Each slide has a map of its own, so
   * each keeps its own window. The filter goes on the elements that hold the
   * canvases, of the map and of its overview: the map makes the canvases at its
   * first draw, after the mount.
   */
  private updateAppearance(rendering: WSIRendering, props: unknown): void {
    const wsiProps = props as WSIDisplaySetAppearance | undefined;
    const { microscopyElement, colorFilter, map } = rendering;

    microscopyElement.style.display = wsiProps?.visible === false ? 'none' : '';
    microscopyElement.style.opacity = String(wsiProps?.opacity ?? 1);
    colorFilter.apply(
      Array.from(
        map.getViewport()?.querySelectorAll<HTMLElement>('.ol-layers') ?? []
      ),
      getMediaColorMatrix(wsiProps?.voiRange, wsiProps?.averageWhite)
    );
  }

  /**
   * Writes the view state to the map view, as far as it differs from what the
   * map shows. The rotation of the view state, in degrees, is on top of the
   * rotation in radians that the microscopy viewer gave the slide.
   *
   * The map shows no border of a turned slide, so a turn at the fit makes the
   * slide larger, and near an edge it moves the slide. The map keeps the
   * resolution and the centre that it was given, and goes back to them with the
   * turn. So what it shows is not written back as if it had been asked for, and
   * a centre is kept on the slide before it is written.
   *
   * The zoom level is written only when it is not the level of the resolution
   * beside it: a view state that was read from the map has both.
   */
  private applyViewState(rendering: WSIRendering, camera: unknown): void {
    const { centerIndex, resolution, rotation, zoom } = camera as WSIViewState;
    const view = rendering.map?.getView?.();

    if (!view) {
      return;
    }

    const shownResolution = view.getResolution();
    const shownCenter = view.getCenter();
    let level = view.getZoom();

    if (typeof rotation === 'number') {
      const angle = (rendering.slideRotation ?? 0) + (rotation * Math.PI) / 180;

      if (angle !== view.getRotation()) {
        view.setRotation(angle);
      }
    }
    if (typeof resolution === 'number' && resolution !== shownResolution) {
      view.setResolution?.(resolution);
      level = view.getZoomForResolution?.(resolution) ?? view.getZoom();
    }
    if (typeof zoom === 'number' && zoom !== level) {
      view.setZoom(zoom);
    }
    if (
      centerIndex &&
      (centerIndex[0] !== shownCenter[0] || centerIndex[1] !== shownCenter[1])
    ) {
      view.setCenter(view.getConstrainedCenter?.(centerIndex) ?? centerIndex);
    }
  }

  private getFrameOfReferenceUID(payload: WSIPayload): string | undefined {
    return payload.frameOfReferenceUID ?? undefined;
  }

  private removeData(rendering: WSIRendering): void {
    const {
      map,
      microscopyElement,
      colorFilter,
      viewer,
      postrenderHandler,
      rendercompleteHandler,
      gestureHandler,
      frameHandler,
    } = rendering;

    GESTURE_EVENTS.forEach((name) => map?.un?.(name, gestureHandler));
    map?.un?.(EVENT_POSTRENDER, postrenderHandler);
    map?.un?.(EVENT_RENDERCOMPLETE, rendercompleteHandler);
    [EVENT_FRAME_ENDED, EVENT_FRAME_ERROR].forEach((name) =>
      microscopyElement.removeEventListener(name, frameHandler)
    );
    viewer?.cleanup?.();
    microscopyElement.remove();
    colorFilter.dispose();
  }
}

/** @internal */
export class DicomMicroscopyPath
  implements RenderPathDefinition<WSIViewportRenderContext>
{
  readonly id = 'wsi:dicom-microscopy-viewer';
  readonly type = ViewportType.WHOLE_SLIDE;

  matches(data: LoadedData, options: DataAddOptions): boolean {
    return data.type === 'wsi' && options.renderMode === 'wsi2d';
  }

  createRenderPath() {
    return new DicomMicroscopyRenderPath();
  }
}
