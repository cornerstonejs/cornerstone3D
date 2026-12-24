import { cache, Enums, metaData, type Types } from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import {
  forEachLabelmapImageReference,
  getIrregularLabelmapFrames,
  getReferencedImageIdForImageIndex,
  sameList,
} from './labelmapImageIdMapping';
import { positionOf } from './labelmapFrames';
import OverlayImageCandidates from './overlayImageCandidates';

type ImageIdSource = {
  imageIds?: string[];
  volumeId?: string;
};

const knownLists = new WeakMap<
  ImageIdSource,
  { imageIds: string[]; version: number }
>();

/**
 * Compares the images of a layer one by one. An application can put another
 * image into the list in place, which the signature below cannot see. This is
 * too slow for every scroll, so it runs when the data has changed.
 */
export function noteReplacedImages(layer: ImageIdSource): void {
  const { imageIds = [] } = layer;
  const known = knownLists.get(layer);
  if (known && sameList(known.imageIds, imageIds)) return;
  const version = (known?.version ?? 0) + 1;
  knownLists.set(layer, { imageIds: [...imageIds], version });
}

/**
 * The facts that the labelmap images of the images of a stack are made of:
 * the image ids of the stack (when they count), and the image ids and
 * referenced image ids of each labelmap layer, and the image ids of its
 * volume, each array by its identity and its length. A change of
 * the state of a segmentation copies its arrays, and a labelmap image that is
 * added to a layer in place changes its length, so a change of one of them
 * gives another signature. Reading it costs a few reads for each layer, not
 * one for each image.
 */
function getSignature(
  stackImageIds: string[] | undefined,
  sources: ReadonlyArray<ImageIdSource & { referencedImageIds?: string[] }>
): unknown[] {
  const signature: unknown[] = [stackImageIds, stackImageIds?.length];

  sources.forEach((source) => {
    const volumeImageIds = source.volumeId
      ? (cache.getVolume(source.volumeId) as Types.IImageVolume)?.imageIds
      : undefined;

    signature.push(
      source.imageIds,
      source.imageIds?.length,
      knownLists.get(source)?.version,
      source.referencedImageIds,
      source.referencedImageIds?.length,
      volumeImageIds,
      volumeImageIds?.length
    );
  });

  return signature;
}

function isSameSignature(a: unknown[], b: unknown[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * The image ids of a labelmap layer or of the legacy labelmap data: its own
 * image ids, else those of its volume.
 */
function getSourceImageIds(source: ImageIdSource): string[] {
  if (source.imageIds?.length) {
    return source.imageIds;
  }

  if (source.volumeId) {
    return (
      (cache.getVolume(source.volumeId) as Types.IImageVolume)?.imageIds ?? []
    );
  }

  return [];
}

type ViewableCheck = (
  viewReference: Types.ViewReference,
  options?: Types.ReferenceCompatibleOptions
) => unknown;

/**
 * One check of a viewport for the references of one image: the check of
 * `getReferenceViewableCheck`, which reads the view once, where the viewport
 * has it.
 */
function createViewableCheck(viewport: Types.IViewport): () => ViewableCheck {
  let check: ViewableCheck;

  return () => {
    check ??=
      viewport.getReferenceViewableCheck?.() ??
      ((viewReference, options) =>
        viewport.isReferenceViewable(viewReference, options));

    return check;
  };
}

/**
 * The image that a labelmap image of a layer is made on: its referenced
 * image id in `referencedImageIds` when the layer has that list, else the
 * `referencedImageId` of the labelmap image (a derived labelmap image points
 * back at the image it was made from). Undefined when neither is known.
 */
function getLabelmapImageReference(
  layer: LabelmapLayer,
  imageIndex: number
): string | undefined {
  if (layer.referencedImageIds?.length) {
    return getReferencedImageIdForImageIndex(layer, imageIndex);
  }

  const labelmapImageId = layer.imageIds?.[imageIndex];

  return labelmapImageId
    ? cache.getImage(labelmapImageId)?.referencedImageId
    : undefined;
}

/**
 * Whether an image has a place in the patient: an image plane with a
 * position and an orientation.
 */
function hasPlane(imageId: string): boolean {
  const plane = metaData.get(Enums.MetadataModules.IMAGE_PLANE, imageId);

  return Boolean(plane?.imagePositionPatient && plane.imageOrientationPatient);
}

/**
 * The labelmap images of each image of a stack, for one viewport and one
 * segmentation, as `getCurrentLabelmapImageIdsForViewport` gives them for the
 * image on display. For each layer:
 * - the images that reference the image (`getLabelmapImageReference`);
 * - else the first image of the layer with a plane that the viewport takes as
 *   an overlay of it: the labelmap image that lies on the image on display. A
 *   layer that is made on several images of one place, as of the time points of
 *   a 4D series, has none there: they are of other time points;
 * - else the image at the index of the image in the stack, only when that
 *   labelmap image has neither a reference nor a plane.
 * So a labelmap of part of the stack shows nothing on the other images, and
 * a stack in another order than the labelmap shows the labelmap image of
 * each image. It is made for the image ids of the stack and of the layers
 * (`getSignature`), and its maps are made at their first use, so a scroll
 * looks the image up and reads the metadata of at most the image and the few
 * labelmap images on its plane, whatever the number of labelmap images.
 */
export class StackLabelmapImageReferences {
  readonly signature: unknown[];
  private readonly stackImageIds: string[];
  private readonly layers: LabelmapLayer[];
  private imageIndexByImageId?: Map<string, number>;
  private readonly referencesByLayer: Array<Map<string, string[]>> = [];
  private readonly candidatesByLayer: OverlayImageCandidates[] = [];
  private readonly severalScansByLayer: boolean[] = [];
  private madeOnStack?: boolean;

  constructor(stackImageIds: string[], layers: LabelmapLayer[]) {
    this.stackImageIds = stackImageIds ?? [];
    // The grid of a volume over images that are not one regular grid puts
    // its frames off their images. Pair each frame with its own image.
    this.layers = layers.map(
      (layer) => getIrregularLabelmapFrames(layer) ?? layer
    );
    this.signature = getSignature(stackImageIds, layers);
  }

  isFor(stackImageIds: string[], layers: LabelmapLayer[]): boolean {
    return isSameSignature(this.signature, getSignature(stackImageIds, layers));
  }

  /** The index of an image in the stack, its first one, or -1. */
  getImageIndex(imageId: string): number {
    if (!this.imageIndexByImageId) {
      this.imageIndexByImageId = new Map();
      this.stackImageIds.forEach((stackImageId, index) => {
        if (!this.imageIndexByImageId.has(stackImageId)) {
          this.imageIndexByImageId.set(stackImageId, index);
        }
      });
    }

    return this.imageIndexByImageId.get(imageId) ?? -1;
  }

  /** The labelmap images of an image of the stack, each once. */
  getLabelmapImageIds(imageId: string, viewport: Types.IViewport): string[] {
    const currentIndex = this.getImageIndex(imageId);
    const getCheck = createViewableCheck(viewport);
    const labelmapImageIds: string[] = [];

    this.layers.forEach((layer, layerIndex) => {
      const referencedLabelmapImageIds =
        this.getReferences(layerIndex).get(imageId) ?? [];

      if (referencedLabelmapImageIds.length) {
        labelmapImageIds.push(...referencedLabelmapImageIds);
        return;
      }

      const viewableImageId = this.getCandidates(layerIndex)
        .getCandidatePositions(imageId)
        .map((position) => layer.imageIds[position])
        .find(
          (candidateImageId) =>
            hasPlane(candidateImageId) &&
            getCheck()(
              { referencedImageId: candidateImageId },
              { asOverlay: true }
            )
        );

      if (viewableImageId) {
        if (!this.isOfSeveralScans(layerIndex)) {
          labelmapImageIds.push(viewableImageId);
        }
        return;
      }

      const indexImageId = layer.imageIds?.[currentIndex];

      if (
        indexImageId &&
        !getLabelmapImageReference(layer, currentIndex) &&
        !hasPlane(indexImageId)
      ) {
        labelmapImageIds.push(indexImageId);
      }
    });

    return Array.from(new Set(labelmapImageIds));
  }

  /**
   * Two reconstructions can have identical planes but distinct source images.
   * Match known sources by image ID, just as the overlay compatibility check
   * does. Only infer the source by plane or index if no references are known.
   *
   * By plane, every labelmap image has to lie on an image of the stack, or
   * every image of the stack has to have one. The rounding of two files can put
   * some of the slices on the images and others a little beside them, and those
   * would then show nowhere. Such a labelmap is cut from its volume instead.
   */
  isMadeOnStack(): boolean {
    this.madeOnStack ??= this.matchesStack();
    return this.madeOnStack;
  }

  private matchesStack(): boolean {
    // A layer that has only a volume has no images to pair, and it would show
    // nowhere beside a layer that has some. Cut every layer from its volume, as
    // for a mask that has just the one.
    if (this.layers.some((l) => l.volumeId && !l.imageIds?.length)) {
      return false;
    }

    let hasSource = false;
    for (const [layerIndex, layer] of this.layers.entries()) {
      const references = this.getReferences(layerIndex);
      if (this.stackImageIds.some((imageId) => references.has(imageId))) {
        return true;
      }

      hasSource ||= (layer.imageIds ?? []).some(
        (id, index) => id && !!getLabelmapImageReference(layer, index)
      );
    }

    if (hasSource) {
      return false;
    }

    const stack = new OverlayImageCandidates(this.stackImageIds);

    return this.layers.some((layer, layerIndex) => {
      const labelmapImageIds = (layer.imageIds ?? []).filter(Boolean);

      return (
        labelmapImageIds.some((id) => !hasPlane(id)) ||
        (labelmapImageIds.length > 0 &&
          (labelmapImageIds.every((id) => stack.hasImageOn(id)) ||
            this.stackImageIds.every((id) =>
              this.getCandidates(layerIndex).hasImageOn(id)
            )))
      );
    });
  }

  /**
   * The labelmap images of a layer by the image that each is made on
   * (`getLabelmapImageReference`). A layer without `referencedImageIds` also
   * names each labelmap image under its own id, as a stack of the labelmap
   * images shows each one on itself.
   */
  private getReferences(layerIndex: number): Map<string, string[]> {
    let references = this.referencesByLayer[layerIndex];

    if (!references) {
      const layer = this.layers[layerIndex];
      const byImageId = new Map<string, string[]>();
      const add = (referencedImageId: string, labelmapImageId: string) => {
        const imageIds = byImageId.get(referencedImageId) ?? [];

        if (!imageIds.includes(labelmapImageId)) {
          imageIds.push(labelmapImageId);
        }

        byImageId.set(referencedImageId, imageIds);
      };

      forEachLabelmapImageReference(layer, add);

      if (!layer.referencedImageIds?.length) {
        layer.imageIds?.forEach((labelmapImageId, imageIndex) => {
          const referencedImageId = getLabelmapImageReference(
            layer,
            imageIndex
          );

          if (labelmapImageId && referencedImageId) {
            add(referencedImageId, labelmapImageId);
          }
        });
      }

      references = byImageId;
      this.referencesByLayer[layerIndex] = references;
    }

    return references;
  }

  /** Whether a layer is made on several images of one place, as those of the time
   * points of a 4D series or of repeated scans. */
  private isOfSeveralScans(layerIndex: number): boolean {
    let answer = this.severalScansByLayer[layerIndex];

    if (answer === undefined) {
      const positions = [...this.getReferences(layerIndex).keys()]
        .filter((id) => this.getImageIndex(id) !== -1)
        .map(positionOf)
        .filter(Boolean)
        .map(String);

      answer = new Set(positions).size < positions.length;
      this.severalScansByLayer[layerIndex] = answer;
    }

    return answer;
  }

  private getCandidates(layerIndex: number): OverlayImageCandidates {
    this.candidatesByLayer[layerIndex] ??= new OverlayImageCandidates(
      this.layers[layerIndex].imageIds ?? []
    );

    return this.candidatesByLayer[layerIndex];
  }
}

/**
 * The labelmap images of a segmentation, all its layers together and each
 * image once, that a viewport takes as an overlay of an image, as
 * `updateLabelmapSegmentationImageReferences` gives them for the image on
 * display. Made for the image ids of the layers, it keeps the answer for each
 * image, and finds the images to check by their URI and plane
 * (`OverlayImageCandidates`), not by a check of every labelmap image.
 */
export class ViewableLabelmapImages {
  readonly signature: unknown[];
  private readonly sources: ImageIdSource[];
  private labelmapImageIds?: string[];
  private candidates?: OverlayImageCandidates;
  private readonly viewableByImageId = new Map<string, string[]>();

  constructor(sources: ImageIdSource[]) {
    this.sources = sources;
    this.signature = getSignature(undefined, sources);
  }

  isFor(sources: ImageIdSource[]): boolean {
    return isSameSignature(this.signature, getSignature(undefined, sources));
  }

  /** The labelmap images of all layers, each once, in the order of the layers. */
  getLabelmapImageIds(): string[] {
    this.labelmapImageIds ??= Array.from(
      new Set(
        this.sources
          .flatMap((source) => getSourceImageIds(source))
          .filter(Boolean)
      )
    );

    return this.labelmapImageIds;
  }

  /**
   * The labelmap images that the viewport takes as an overlay of an image of
   * its stack, in the order of `getLabelmapImageIds`.
   */
  getViewableImageIds(imageId: string, viewport: Types.IViewport): string[] {
    let viewableImageIds = this.viewableByImageId.get(imageId);

    if (!viewableImageIds) {
      const labelmapImageIds = this.getLabelmapImageIds();
      const getCheck = createViewableCheck(viewport);

      this.candidates ??= new OverlayImageCandidates(labelmapImageIds);
      viewableImageIds = this.candidates
        .getCandidatePositions(imageId)
        .map((position) => labelmapImageIds[position])
        .filter((labelmapImageId) =>
          getCheck()(
            { referencedImageId: labelmapImageId },
            { asOverlay: true }
          )
        );
      this.viewableByImageId.set(imageId, viewableImageIds);
    }

    return viewableImageIds;
  }
}

/**
 * The sources of the labelmap images of the labelmap data of a segmentation,
 * as `getLabelmapImageIds` of the resolver reads them: its layers, else the
 * image ids or the volume of the legacy data.
 */
export function getLabelmapImageIdSources(
  labelmapData: ImageIdSource & {
    labelmaps?: Record<string, ImageIdSource>;
  }
): ImageIdSource[] {
  if (labelmapData.labelmaps) {
    return Object.values(labelmapData.labelmaps);
  }

  return [labelmapData];
}
