import { Events } from '../../../enums';
import type ImageQualityStatus from '../../../enums/ImageQualityStatus';
import eventTarget from '../../../eventTarget';
import triggerEvent from '../../../utilities/triggerEvent';
import type { EventTypes, IImage } from '../../../types';
import getClosestImageId from '../../../utilities/getClosestImageId';
import { imageQualityStatusOf } from '../../helpers/fidelityIndicator/collectFidelityLines';
import { resolvePlanarViewportView } from './PlanarResolvedView';
import type { PlanarViewState } from './PlanarViewportTypes';
import type {
  PlanarCanvasCpuSliceRendering,
  PlanarCanvasFrameRendering,
  PlanarVtkCpuSliceRendering,
  PlanarVtkFrameRendering,
  PlanarVtkGpuVolumeSliceRendering,
} from './planarRuntimeTypes';

/**
 * Calls `onBetterStage` when a progressive load delivers a better stage of the
 * image that a stack rendering shows, as the legacy stack viewport draws each
 * stage. The progressive loader fires `IMAGE_LOADED` for each stage. A stage
 * that arrives while a load of another index is in flight is ignored.
 *
 * @returns the function that removes the listener
 */
export function subscribeToBetterImageStages(
  rendering: {
    imageQualityStatus?: ImageQualityStatus;
    currentImageIdIndex: number;
    lastRequestedImageIdIndex?: number;
  },
  shownImageId: () => string | undefined,
  onBetterStage: (image: IImage) => void
): () => void {
  const listener = (evt: CustomEvent<{ image?: IImage }>) => {
    const { image } = evt.detail;
    const { currentImageIdIndex, lastRequestedImageIdIndex } = rendering;

    if (
      image?.imageId === shownImageId() &&
      (lastRequestedImageIdIndex ?? currentImageIdIndex) ===
        currentImageIdIndex &&
      imageQualityStatusOf(image) > rendering.imageQualityStatus
    ) {
      onBetterStage(image);
    }
  };

  eventTarget.addEventListener(Events.IMAGE_LOADED, listener);

  return () => eventTarget.removeEventListener(Events.IMAGE_LOADED, listener);
}

interface PlanarImageEventContext {
  viewportId: string;
  renderingEngineId: string;
  viewport: {
    element: HTMLDivElement;
  };
}

/** What NEW_IMAGE says about the image that a stack rendering shows. */
interface PlanarStackImage {
  displaySetId: string;
  rendering: PlanarStackEventRendering;
  image: IImage;
  numberOfSlices: number;
}

/** The rendering of a volume on any of its three draw paths. */
type PlanarVolumeEventRendering =
  | PlanarCanvasCpuSliceRendering
  | PlanarVtkGpuVolumeSliceRendering
  | PlanarVtkCpuSliceRendering;

/** The rendering of a stack on any of its two draw paths. */
type PlanarStackEventRendering =
  | PlanarCanvasFrameRendering
  | PlanarVtkFrameRendering;

/** The volume renderings whose first slice a view state has placed. */
const renderingsWithPlacedSlice = new WeakSet<PlanarVolumeEventRendering>();

/**
 * The stack renderings that a mount has bound: `bound` until the first
 * NEW_IMAGE of a rendering has fired, `announced` from then on.
 */
const boundStackRenderings = new WeakMap<
  PlanarStackEventRendering,
  'bound' | 'announced'
>();

/** The renderings that became the source, until NEW_IMAGE says so. */
const renderingsThatTakeOver = new WeakSet<
  PlanarVolumeEventRendering | PlanarStackEventRendering
>();

/**
 * Lets the next view state of a rendering fire NEW_IMAGE, whatever its slice:
 * its display set was a layer and is the source now, so the image, the index
 * and the number of slices on display are others, at the same place.
 */
export function announcePlanarImageOfNextSource(
  rendering: PlanarVolumeEventRendering | PlanarStackEventRendering
): void {
  renderingsThatTakeOver.add(rendering);
}

/**
 * Fires NEW_IMAGE for the image of a stack that the viewport shows now: the
 * display set of the stack, the image object and its image id, its index in
 * the stack and the number of images of the stack.
 *
 * The first image of a rendering is the one of its mount, unless the view
 * was moved again before that image arrived. An image that comes before the
 * binding is in place fires nothing: `triggerPlanarNewImageOfMount` follows.
 */
export function triggerPlanarNewImage(
  ctx: PlanarImageEventContext,
  {
    displaySetId,
    rendering,
    image,
    numberOfSlices,
    isBetterStage = false,
  }: PlanarStackImage & { isBetterStage?: boolean }
): void {
  const state = boundStackRenderings.get(rendering);

  if (!state) {
    return;
  }

  const isMount = state === 'bound' && rendering.loadRequestId <= 1;

  boundStackRenderings.set(rendering, 'announced');
  renderingsThatTakeOver.delete(rendering);

  const detail: EventTypes.NewImageEventDetail = {
    cause: isMount ? 'mount' : isBetterStage ? 'betterStage' : 'navigation',
    viewportId: ctx.viewportId,
    renderingEngineId: ctx.renderingEngineId,
    displaySetId,
    sliceIndex: rendering.currentImageIdIndex,
    numberOfSlices,
    imageId: image.imageId,
    image,
  };

  triggerEvent(ctx.viewport.element, Events.NEW_IMAGE, detail);
}

/**
 * Fires the first NEW_IMAGE of a stack that was mounted as the source, or that
 * became the source (`announcePlanarImageOfNextSource`), for the image that it
 * shows. A render path calls it after each view state: the
 * first one comes when the binding is in place, so a listener finds the image
 * in the getters of the viewport. While another image is on its way, as after
 * an `initialViewReference`, the event waits for that image. When that image
 * does not load, the path calls it again.
 */
export function triggerPlanarNewImageOfMount(
  ctx: PlanarImageEventContext,
  { isSource, ...shown }: PlanarStackImage & { isSource: boolean }
): void {
  const { rendering } = shown;

  if (!boundStackRenderings.has(rendering)) {
    // A layer over the source fires nothing for its first image.
    boundStackRenderings.set(rendering, isSource ? 'bound' : 'announced');
  }

  const { currentImageIdIndex, failedImageIdIndex, lastRequestedImageIdIndex } =
    rendering;
  const awaitsOtherImage =
    lastRequestedImageIdIndex !== undefined &&
    lastRequestedImageIdIndex !== currentImageIdIndex &&
    lastRequestedImageIdIndex !== failedImageIdIndex;

  if (
    !awaitsOtherImage &&
    (boundStackRenderings.get(rendering) === 'bound' ||
      renderingsThatTakeOver.has(rendering))
  ) {
    triggerPlanarNewImage(ctx, shown);
  }
}

/**
 * The image id of the slice of a volume that a view state shows, which is
 * what `viewport.getCurrentImageId()` answers: the source image whose plane
 * the view cuts along. Undefined when the view shows no single source image,
 * as an oblique cut or a reformat. The size of the canvas has no part in it,
 * so none is read.
 */
function getShownVolumeImageId(
  rendering: PlanarVolumeEventRendering,
  viewState: PlanarViewState | undefined
): string | undefined {
  const camera = resolvePlanarViewportView({
    viewState: viewState ?? {},
    rendering,
    renderContext: {},
    canvasDimensions: { canvasHeight: 1, canvasWidth: 1 },
  })?.toICamera();

  if (!camera?.focalPoint || !camera.viewPlaneNormal) {
    return;
  }

  return getClosestImageId(
    rendering.imageVolume,
    camera.focalPoint,
    camera.viewPlaneNormal
  );
}

/**
 * Fires NEW_IMAGE for the slice of a volume that the view state shows:
 * - `displaySetId` is the display set of the volume.
 * - `sliceIndex` is the slice index of the view, in any orientation, which
 *   is what `viewport.getSliceIndex()` answers. It counts along the view,
 *   which can run against the order of the image ids, so it is not the
 *   place of `imageId` in the image ids.
 * - `numberOfSlices` is the number of slices along the view, which is what
 *   `viewport.getNumberOfSlices()` answers.
 * - `imageId` is the image of the slice on display, which is what
 *   `viewport.getCurrentImageId()` answers. It is undefined when the view
 *   shows no single source image, as an oblique cut or a reformat.
 * - `image` is undefined: a volume has no image object for a slice.
 */
function triggerPlanarVolumeNewImage(
  ctx: PlanarImageEventContext,
  displaySetId: string,
  rendering: PlanarVolumeEventRendering,
  viewState: PlanarViewState | undefined,
  cause: EventTypes.NewImageCause
): void {
  const detail: EventTypes.NewImageEventDetail = {
    cause,
    viewportId: ctx.viewportId,
    renderingEngineId: ctx.renderingEngineId,
    displaySetId,
    sliceIndex: rendering.currentImageIdIndex,
    numberOfSlices: rendering.maxImageIdIndex + 1,
    imageId: getShownVolumeImageId(rendering, viewState),
    image: undefined,
  };

  triggerEvent(ctx.viewport.element, Events.NEW_IMAGE, detail);
}

/**
 * Fires the new image events of a volume rendering now that a view state
 * placed its slice.
 *
 * NEW_IMAGE fires for the source only: once for the first slice that a mount
 * places, whatever its index, and then for each change of the slice index. A
 * rendering over the source shows the slice of the source and fires nothing,
 * until it becomes the source (`announcePlanarImageOfNextSource`).
 */
export function triggerPlanarVolumeNewImageOfPlacedSlice(
  ctx: PlanarImageEventContext,
  args: {
    displaySetId: string;
    rendering: PlanarVolumeEventRendering;
    viewState: PlanarViewState | undefined;
    isSourceBinding: boolean;
    imageIdIndexChanged: boolean;
  }
): void {
  const {
    displaySetId,
    rendering,
    viewState,
    isSourceBinding,
    imageIdIndexChanged,
  } = args;
  const isFirstSlice = !renderingsWithPlacedSlice.has(rendering);

  const takesOver = renderingsThatTakeOver.delete(rendering);

  renderingsWithPlacedSlice.add(rendering);

  if (isSourceBinding && (isFirstSlice || takesOver || imageIdIndexChanged)) {
    triggerPlanarVolumeNewImage(
      ctx,
      displaySetId,
      rendering,
      viewState,
      isFirstSlice ? 'mount' : 'navigation'
    );
  }
}
