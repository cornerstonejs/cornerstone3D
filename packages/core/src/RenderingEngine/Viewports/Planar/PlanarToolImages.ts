import cache from '../../../cache/cache';
import type { IImage, IStackInput } from '../../../types';
import {
  getRenderSurfaceForRenderMode,
  isImageRenderMode,
  isVolumeRenderMode,
} from '../../helpers/renderBackendRegistry';
import type { ViewportDataReference } from '../ViewportArchitectureTypes';
import {
  createPlanarImageFromVTKImageData,
  type PlanarStackInputImageData,
} from './planarImageData';
import type PlanarMountedData from './PlanarMountedData';
import type { PlanarDataBinding } from './PlanarMountedData';
import type { PlanarDisplaySetDescriptor } from './PlanarViewportTypes';

export type PlanarToolImagesHost = {
  bindings: ReadonlyMap<string, PlanarDataBinding>;
  mountedData: Pick<
    PlanarMountedData,
    'getCurrentBinding' | 'getActorForDisplaySetId'
  >;
  getCurrentImageId(): string | undefined;
  /** How many mounts wait or run (`BaseViewport.getQueuedMountCount`). */
  getQueuedMountCount(): number;
  /** Runs a mount after those before it (`BaseViewport.queueAddDisplaySet`). */
  queueMount(
    displaySetId: string,
    mount: (isSuperseded: () => boolean) => Promise<void>
  ): Promise<void>;
  /**
   * Mounts an image as an overlay display set, unless `isStale` tells that the
   * mount is out of date once it is loaded. Gives whether it was bound.
   */
  mountImage(
    displaySetId: string,
    descriptor: PlanarDisplaySetDescriptor,
    isStale: () => boolean,
    deferRender: boolean
  ): Promise<boolean>;
  announceDisplaySet(displaySetId: string): void;
  /** Holds every draw until the function that it gives is called. */
  holdDraws(): () => void;
  render(): void;
};

/**
 * The images that tools lay over the picture of a planar viewport
 * (`PlanarViewport.addImages`), each as an overlay display set, as the labelmap
 * image of the slice of a stack. It knows which image was asked for last under
 * each id, and holds the draws while an image takes the place of another.
 */
class PlanarToolImages {
  /**
   * The newest replacement of the image of each image overlay that `add`
   * mounted, so an older replacement that loads after a newer one binds
   * nothing.
   */
  private readonly requests = new Map<string, symbol>();
  /** The images that hold the draws until they are mounted. */
  private heldImages = 0;

  constructor(private readonly host: PlanarToolImagesHost) {}

  /** See `PlanarViewport.addImages`. */
  async add(stackInputs: IStackInput[]): Promise<void> {
    const renderMode =
      this.host.mountedData.getCurrentBinding()?.rendering.renderMode;

    // Overlay images mount on any registered image mode, and on volume modes
    // whose surface composites actors. On the canvas a slice of a volume is no
    // image that another one could be paired with, so only a slice that says
    // where it lies in the patient shows over it.
    const supportsImageOverlays =
      isImageRenderMode(renderMode) ||
      (isVolumeRenderMode(renderMode) &&
        (getRenderSurfaceForRenderMode(renderMode) !== 'cpu' ||
          stackInputs.every(
            ({ useWorldCoordinateImageData }) => useWorldCoordinateImageData
          )));

    if (!supportsImageOverlays) {
      return;
    }

    const holdsDraws =
      stackInputs.some(({ displaySetId }) =>
        this.host.bindings.has(displaySetId)
      ) && this.host.getQueuedMountCount() === this.heldImages;
    const releaseDraws = holdsDraws ? this.host.holdDraws() : undefined;

    if (holdsDraws) {
      this.heldImages += stackInputs.length;
    }

    try {
      await this.queueImages(stackInputs);
      this.host.render();
    } finally {
      if (holdsDraws) {
        this.heldImages -= stackInputs.length;
        releaseDraws();
      }
    }
  }

  /** Forgets which images were asked for, when the viewport is destroyed. */
  clear(): void {
    this.requests.clear();
  }

  /** Mounts the images of `add`, each after the mounts before it. */
  private async queueImages(stackInputs: IStackInput[]): Promise<void> {
    // Capture the descriptors before queueing. A representation UID can
    // legitimately refer to different slices in two viewports.
    await Promise.all(
      stackInputs.map((stackInput) => {
        const image = resolveStackInputImage(stackInput);
        if (!image) return;
        const reference = {
          ...resolveOverlayReference(stackInput, image),
        };
        const displaySetId = this.resolveOverlayDisplaySetId(
          stackInput,
          image,
          reference
        );
        const { imageId, callback } = stackInput;
        const descriptor: PlanarDisplaySetDescriptor = {
          image,
          imageData:
            stackInput.imageData as PlanarDisplaySetDescriptor['imageData'],
          imageIds: [imageId],
          reference,
          useWorldCoordinateImageData:
            stackInput.useWorldCoordinateImageData === true,
        };
        const request = Symbol();
        this.requests.set(displaySetId, request);
        return this.host
          .queueMount(displaySetId, async (superseded) => {
            // The mount of another source, or a scroll, can come first.
            const stale = () =>
              superseded() ||
              this.requests.get(displaySetId) !== request ||
              (stackInput.sourceImageId !== undefined &&
                stackInput.sourceImageId !== this.host.getCurrentImageId());
            if (stale()) return;
            const existing = this.host.bindings.get(displaySetId);
            if (existing?.role === 'source')
              throw new Error(
                'An image overlay cannot replace the source display set'
              );
            const added = await this.host.mountImage(
              displaySetId,
              descriptor,
              stale,
              // The callback styles a replacement before its first draw.
              !!existing && reference.kind === 'segmentation'
            );
            if (!added || stale()) return;
            const actorEntry =
              this.host.mountedData.getActorForDisplaySetId(displaySetId);
            if (callback && actorEntry)
              callback({ imageActor: actorEntry.actor as never, imageId });
            if (!existing && !stale())
              this.host.announceDisplaySet(displaySetId);
          })
          .finally(() => {
            if (this.requests.get(displaySetId) === request)
              this.requests.delete(displaySetId);
          });
      })
    );
  }

  private resolveOverlayDisplaySetId(
    stackInput: IStackInput,
    image: IImage,
    reference: ViewportDataReference
  ): string {
    const explicitDisplaySetId = stackInput.displaySetId;

    if (typeof explicitDisplaySetId === 'string') {
      return explicitDisplaySetId;
    }

    if (
      reference.kind === 'segmentation' &&
      typeof reference.representationUID === 'string'
    ) {
      return reference.representationUID;
    }

    const baseDisplaySetId = image.imageId;

    if (!this.host.bindings.has(baseDisplaySetId)) {
      return baseDisplaySetId;
    }

    return `overlay:${baseDisplaySetId}`;
  }
}

function resolveStackInputImage(stackInput: IStackInput): IImage | undefined {
  const cachedImage = cache.getImage(stackInput.imageId);

  if (cachedImage) {
    return cachedImage;
  }

  if (!stackInput.imageData) {
    return;
  }

  return createPlanarImageFromVTKImageData(
    stackInput.imageId,
    stackInput.imageData as PlanarStackInputImageData
  );
}

function resolveOverlayReference(
  stackInput: IStackInput,
  image: IImage
): ViewportDataReference {
  const reference = stackInput.reference;

  if (reference && typeof reference.kind === 'string') {
    return reference;
  }

  return {
    kind: 'image',
    imageId: image.imageId,
  };
}

export default PlanarToolImages;
