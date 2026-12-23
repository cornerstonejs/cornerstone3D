import { cache, metaData, utilities, type Types } from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import {
  forEachLabelmapImageReference,
  sameList,
} from './labelmapImageIdMapping';

/**
 * A layer can hold several mask images for one source image, for example one
 * for each segment. A volume has one image for each slice, so such a slice gets
 * a merged image. It stores no voxels: it reads and writes the mask images, so
 * an edit of one of them is never missed. A slice with one mask image has that
 * image itself in the volume, as in any other layer.
 */

type Pixels = Types.IVoxelManager<number>;
type Merge = {
  /** The lists of the layer that `frames` was made of. */
  imageIds: readonly string[];
  references: readonly string[];
  /** The layer with one image for each source image. */
  frames: LabelmapLayer;
  /** The mask images behind each merged image. */
  merged: ReadonlyMap<string, readonly string[]>;
};

const merges = new WeakMap<LabelmapLayer, Merge>();
const sourcesOf = new WeakMap<Types.IImage, readonly string[]>();

/** The mask images that a merged image shows. Undefined for any other image. */
export function mergedSources(imageId: string): readonly string[] | undefined {
  const image = imageId && cache.getImage(imageId);
  return image ? sourcesOf.get(image) : undefined;
}

/** The merged images of a layer. The cache can hold them only for a volume. */
export function mergedImageIds(layer: LabelmapLayer | undefined): string[] {
  return [...((layer && merges.get(layer)?.merged.keys()) ?? [])];
}

const cachedImages = (imageIds: readonly string[]) =>
  imageIds
    .map((id) => cache.getImage(id))
    .filter((image) => image?.voxelManager);

/** The image whose type holds the labels of every one of them. */
const widest = (images: Types.IImage[]) =>
  images.reduce((a, b) =>
    b.voxelManager.bytePerVoxel > a.voxelManager.bytePerVoxel ? b : a
  );

/** The later image wins a voxel, as when the images are drawn in order. */
function mergedPixels(
  sourceIds: readonly string[],
  [width, height]: Types.Point3
): Pixels {
  const size = width * height;
  let generation: number;
  let images: Types.IImage[];
  const sources = () => {
    // An application can put another image under the same id.
    if (generation !== cache.getImageGeneration()) {
      generation = cache.getImageGeneration();
      images = cachedImages(sourceIds);
    }
    return images;
  };
  const read = (image: Types.IImage, index: number) =>
    image.voxelManager.getAtIndex(index) as number;

  return new utilities.VoxelManager<number>([width, height, 1], {
    _get(index) {
      const from = sources();
      for (let n = from.length - 1; n >= 0; n--) {
        const value = read(from[n], index);
        if (value) return value;
      }
      return 0;
    },
    // The voxel reads as `value` afterwards. The editor never writes here,
    // because one label cannot say which of the images should change.
    _set(index, value) {
      const from = sources();
      if (!from.length) return false;
      const values = from.map((image) => read(image, index));
      let top = values.length - 1;
      while (top > 0 && !values[top]) top--;
      if ((values[top] || 0) === value) return false;
      const holder = value ? values.lastIndexOf(value) : -1;
      if (value && holder < 0) {
        from[top].voxelManager.setAtIndex(index, value);
        return true;
      }
      for (let n = holder + 1; n < from.length; n++)
        if (values[n]) from[n].voxelManager.setAtIndex(index, 0);
      return true;
    },
    // An image can get a wider array for a label above 255.
    _getConstructor: () => widest(sources()).voxelManager.getConstructor(),
    _getScalarData() {
      const Scalar = widest(sources()).voxelManager.getConstructor();
      const result = new Scalar(size);
      for (const [n, { voxelManager }] of sources().entries()) {
        const values = voxelManager.getScalarData();
        if (!n && values.length === size) {
          result.set(values);
          continue;
        }
        const length = Math.min(size, values.length);
        for (let i = 0; i < length; i++) if (values[i]) result[i] = values[i];
      }
      return result;
    },
    _id: 'merged-labelmap',
  });
}

/** What a volume reads of its images. */
const MODULES = ['imagePlaneModule', 'imagePixelModule', 'generalSeriesModule'];

/** Returns false when none of the mask images is in the cache. */
function cacheMergedImage(
  imageId: string,
  referencedImageId: string,
  sourceIds: readonly string[]
): boolean {
  if (cache.getImage(imageId)) return true;
  const sources = cachedImages(sourceIds);
  if (!sources.length) return false;
  const model = widest(sources);
  for (const type of MODULES)
    utilities.genericMetadataProvider.add(imageId, {
      type,
      metadata: metaData.get(type, model.imageId),
    });
  const voxelManager = mergedPixels(sourceIds, model.voxelManager.dimensions);
  const image: Types.IImage = {
    ...model,
    imageId,
    referencedImageId,
    sharedCacheKey: undefined,
    voxelManager,
    getPixelData: () => voxelManager.getScalarData(),
    // The voxels belong to the mask images, which count them.
    sizeInBytes: 0,
  };
  sourcesOf.set(image, sourceIds);
  cache.putImageSync(imageId, image);
  // It lives as long as the volume that shows it.
  cache.releaseImages([imageId]);
  return true;
}

function merge(layer: LabelmapLayer, references: readonly string[]) {
  const bySource = new Map<string, string[]>();
  forEachLabelmapImageReference(layer, (reference, imageId) => {
    const images = bySource.get(reference);
    if (images) images.push(imageId);
    else bySource.set(reference, [imageId]);
  });
  const merged = new Map<string, readonly string[]>();
  const id = `labelmap-merged:${utilities.uuidv4()}`;
  const imageIds = Array.from(bySource.values(), (sources) => {
    if (sources.length === 1) return sources[0];
    const imageId = `${id}:${merged.size}`;
    merged.set(imageId, sources);
    return imageId;
  });
  const frames: LabelmapLayer = merged.size
    ? {
        labelmapId: layer.labelmapId,
        storageKind: 'stack',
        imageIds,
        referencedImageIds: [...bySource.keys()],
        referencedVolumeId: layer.referencedVolumeId,
        get geometryVolumeId() {
          return layer.geometryVolumeId;
        },
        get labelToSegmentIndex() {
          return layer.labelToSegmentIndex;
        },
      }
    : layer;
  return { imageIds: [...layer.imageIds], references, frames, merged };
}

/** Undefined while it is not known which source image a mask image is of. */
function mergeOf(layer: LabelmapLayer): Merge | undefined {
  const { imageIds } = layer;
  // Without a list, only a cached image knows its source.
  const images =
    !layer.referencedImageIds?.length &&
    imageIds.map((id) => cache.getImage(id));
  if (images && !images.every(Boolean)) return;
  const references = images
    ? images.map((image, i) => image.referencedImageId ?? imageIds[i])
    : layer.referencedImageIds;
  const known = merges.get(layer);
  if (
    known &&
    sameList(known.imageIds, imageIds) &&
    sameList(known.references, references)
  )
    return known;
  const made = merge(layer, [...references]);
  merges.set(layer, made);
  return made;
}

/** Whether a source image of the layer has several mask images. */
export function hasSeveralImagesPerSource(layer: LabelmapLayer): boolean {
  return layer.imageIds?.length > 1 && !!mergeOf(layer)?.merged.size;
}

/**
 * The layer with one image for each source image, to make a volume of. This is
 * the layer itself unless a source image has several mask images. The result
 * stays the same object until the layer gets, loses or replaces an image.
 *
 * @returns undefined while the cache holds no image for a slice that has
 * several
 */
export function oneImagePerSource(
  layer: LabelmapLayer
): LabelmapLayer | undefined {
  const known = layer.imageIds?.length > 1 && mergeOf(layer);
  if (!known) return layer;
  const { frames, merged } = known;
  let next = 0;
  for (const [imageId, sources] of merged) {
    while (frames.imageIds[next] !== imageId) next++;
    if (!cacheMergedImage(imageId, frames.referencedImageIds[next], sources))
      return;
  }
  return frames;
}
