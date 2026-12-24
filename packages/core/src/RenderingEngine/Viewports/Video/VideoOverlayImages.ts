import cache from '../../../cache/cache';
import type {
  ActorEntry,
  CPUIImageData,
  IStackInput,
  IViewport,
  ImageActor,
} from '../../../types';
import CanvasActor from '../../CanvasActor';

/** The geometry of a video that an image over it reads: no pixels. */
export type VideoOverlayGeometry = Pick<
  CPUIImageData,
  'dimensions' | 'spacing' | 'origin' | 'direction'
> & {
  imageData: Pick<CPUIImageData['imageData'], 'worldToIndex' | 'indexToWorld'>;
};

/**
 * The images over a video, one canvas actor each, in the order they were
 * added, such as the labelmap image of the frame on display.
 *
 * @internal
 */
export default class VideoOverlayImages {
  private entries: ActorEntry[] = [];

  /** @param getGeometry - Gives the geometry of the video under the images. */
  constructor(
    private readonly getGeometry: () => VideoOverlayGeometry | undefined
  ) {}

  /** The actor entries of the images, the lowest first. */
  get actors(): readonly ActorEntry[] {
    return this.entries;
  }

  /**
   * Adds images of the cache, each on top of the others. The id of an image is
   * its `displaySetId`, else its `representationUID`, else its image id, and an
   * image with the id of another takes its place on top. An image that is not
   * in the cache is left out.
   */
  add(stackInputs: IStackInput[]): void {
    for (const stackInput of stackInputs) {
      const image = cache.getImage(stackInput.imageId);

      if (!image) {
        continue;
      }

      const actor = new CanvasActor(
        {
          getImageData: () => this.getGeometry(),
        } as unknown as IViewport,
        image
      );
      const uid =
        stackInput.displaySetId ??
        stackInput.representationUID ??
        stackInput.imageId;

      actor.setVisibility(stackInput.visibility !== false);
      this.entries = [
        ...this.entries.filter((actorEntry) => actorEntry.uid !== uid),
        {
          uid,
          actor,
          ...(stackInput.displaySetId
            ? { displaySetId: stackInput.displaySetId }
            : {}),
          referencedId: stackInput.imageId,
          representationUID: stackInput.representationUID,
          reference: stackInput.reference,
          excludeFromFidelity: stackInput.excludeFromFidelity === true,
        },
      ];
      stackInput.callback?.({
        imageActor: actor as unknown as ImageActor,
        imageId: stackInput.imageId,
      });
    }
  }

  /** Takes an image away, and tells whether there was one with that id. */
  remove(uid: string): boolean {
    const entries = this.entries.filter((actorEntry) => actorEntry.uid !== uid);
    const isRemoved = entries.length !== this.entries.length;

    this.entries = entries;

    return isRemoved;
  }

  clear(): void {
    this.entries = [];
  }
}
