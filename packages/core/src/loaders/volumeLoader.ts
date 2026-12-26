import '@kitware/vtk.js/Rendering/Profiles/Volume';
import { getViewportVolume } from '../utilities/getViewportDimensionGroup';

import { ImageVolume } from '../cache/classes/ImageVolume';
import cache from '../cache/cache';
import Events from '../enums/Events';
import MetadataModules from '../enums/MetadataModules';
import type VoxelManagerEnum from '../enums/VoxelManagerEnum';
import eventTarget from '../eventTarget';
import triggerEvent from '../utilities/triggerEvent';
import { deepClone } from '../utilities/deepClone';
import genericMetadataProvider from '../utilities/genericMetadataProvider';
import imageLoadPoolManager from '../requestPool/imageLoadPoolManager';

import uuidv4 from '../utilities/uuidv4';
import type {
  IViewport,
  Point3,
  Metadata,
  EventTypes,
  Mat3,
  ImagePlaneModule,
  IImageVolume,
  ImageVolumeProps,
  VolumeLoaderFn,
  PixelDataTypedArray,
  IVolumeLoadObject,
  PixelDataTypedArrayString,
  IStreamingImageVolume,
} from '../types';
import {
  createAndCacheLocalImage,
  createAndCacheDerivedImages,
} from './imageLoader';
import { generateVolumePropsFromImageIds } from '../utilities/generateVolumePropsFromImageIds';
import type { StreamingDynamicImageVolume } from '../cache';
import {
  fallbackLoader,
  replaceFallbackLoader,
  resolveVolumeLoader,
  volumeLoaders,
  type RegisteredVolumeLoader,
} from '../internal/volumeLoaderRegistry';
import { getAppliedSuvFactors, toPTScaling } from '../internal/suvScaling';
import VoxelStatistics from '../enums/VoxelStatistics';
import { createStreamingImageVolume } from './cornerstoneStreamingImageVolumeLoader';

interface VolumeLoaderOptions {
  imageIds: string[];
  progressiveRendering?: boolean;
  ijkDecimation?: [number, number, number]; // Optional parameter for decimation factors [i, j, k]
}

interface DerivedVolumeOptions {
  /** Use the images of the phase displayed by this viewport. */
  viewport?: IViewport;
  volumeId?: string;
  targetBuffer?: {
    type: PixelDataTypedArrayString;
  };
  voxelRepresentation?: VoxelManagerEnum;
}

export interface LocalVolumeOptions {
  metadata: Metadata;
  dimensions: Point3;
  spacing: Point3;
  origin: Point3;
  direction: Mat3;
  scalarData?: PixelDataTypedArray;
  imageIds?: string[];
  referencedImageIds?: string[];
  referencedVolumeId?: string;
  /**
   * Leaves the volume out of the cache. The cache still holds its slices, and
   * keeps them until the application is done with the volume and calls
   * `cache.releaseImages(volume.imageIds)`.
   */
  preventCache?: boolean;
  targetBuffer?: {
    type: PixelDataTypedArrayString;
  };
}

/**
 * This module deals with VolumeLoaders and loading volumes
 */

/**
 * Load a volume using a registered Cornerstone Volume Loader.
 *
 * The volume loader that is used will be
 * determined by the volume loader scheme matching against the volumeId.
 *
 * @param volumeId - A Cornerstone Volume Object's volumeId
 * @param options - Options to be passed to the Volume Loader. Options
 * contain the ImageIds that is passed to the loader
 *
 * @returns An Object which can be used to act after a volume is loaded or loading fails
 *
 */
function loadVolumeFromVolumeLoader(
  volumeId: string,
  options?: VolumeLoaderOptions
): IVolumeLoadObject {
  const loader = resolveVolumeLoader(volumeId);
  if (typeof loader !== 'function') {
    const scheme = volumeId.substring(0, volumeId.indexOf(':'));
    throw new Error(
      `No volume loader for scheme ${scheme} has been registered`
    );
  }

  const volumeLoadObject = withCancel(volumeId, loader(volumeId, options));

  // Broadcast a volume loaded event once the image is loaded
  volumeLoadObject.promise.then(
    function (volume) {
      triggerEvent(eventTarget, Events.VOLUME_LOADED, { volume });
    },
    function (error) {
      const errorObject: EventTypes.VolumeLoadedFailedEventDetail = {
        volumeId,
        error,
      };

      // The cache lets go of the failed request in its own handler, which runs
      // after this one. A listener can then load the volume again.
      queueMicrotask(() =>
        triggerEvent(eventTarget, Events.VOLUME_LOADED_FAILED, errorObject)
      );
    }
  );

  return volumeLoadObject;
}

/**
 * Lets the cache end the request of a volume that it drops while the loader
 * still makes it (`cancelFn`). The request rejects at once with an `AbortError`,
 * so nobody gets a volume that the cache does not know, and the images that the
 * loader queued to read their headers do not load.
 */
function withCancel(
  volumeId: string,
  volumeLoadObject: IVolumeLoadObject
): IVolumeLoadObject {
  let reject: (error: Error) => void;
  const promise = new Promise<IImageVolume>((resolve, onError) => {
    reject = onError;
    volumeLoadObject.promise.then(resolve, onError);
  });

  return {
    ...volumeLoadObject,
    promise,
    cancelFn: () => {
      volumeLoadObject.cancelFn?.();
      imageLoadPoolManager.filterRequests(
        ({ additionalDetails }) => additionalDetails?.volumeId !== volumeId
      );
      // Does nothing once the volume is there.
      reject(
        Object.assign(
          new Error(`Volume ${volumeId} left the cache before it was created`),
          { name: 'AbortError' }
        )
      );
    },
  };
}

/**
 * Loads a volume given a volumeId and optional priority and returns a promise which will resolve to
 * the loaded image object or fail if an error occurred.  The loaded image is not stored in the cache.
 *
 * @param volumeId - A Cornerstone Image Object's volumeId
 * @param options - Options to be passed to the Volume Loader
 *
 * @returns An Object which can be used to act after an image is loaded or loading fails
 */
export function loadVolume(
  volumeId: string,
  options: VolumeLoaderOptions = { imageIds: [] }
): Promise<IImageVolume> {
  if (volumeId === undefined) {
    throw new Error('loadVolume: parameter volumeId must not be undefined');
  }

  let volumeLoadObject = cache.getVolumeLoadObject(volumeId);

  if (volumeLoadObject !== undefined) {
    return volumeLoadObject.promise;
  }

  volumeLoadObject = loadVolumeFromVolumeLoader(volumeId, options);

  return volumeLoadObject.promise.then((volume: IImageVolume) => {
    return volume;
  });
}

/**
 * Loads an image given an volumeId and optional priority and returns a promise which will resolve to
 * the loaded image object or fail if an error occurred. The image is stored in the cache.
 *
 * The promise rejects with an `AbortError` when the volume is removed from the
 * cache, for example by `cache.purgeCache()`, before its loader has made it.
 *
 * @param volumeId - A Cornerstone Image Object's volumeId
 * @param options - Options to be passed to the Volume Loader
 *
 * @returns Volume Loader Object
 */
export async function createAndCacheVolume(
  volumeId: string,
  options?: VolumeLoaderOptions
): Promise<IImageVolume | IStreamingImageVolume> {
  if (volumeId === undefined) {
    throw new Error(
      'createAndCacheVolume: parameter volumeId must not be undefined'
    );
  }

  let volumeLoadObject = cache.getVolumeLoadObject(volumeId);

  if (volumeLoadObject !== undefined) {
    return volumeLoadObject.promise;
  }

  volumeLoadObject = loadVolumeFromVolumeLoader(volumeId, options);

  cache.putVolumeLoadObject(volumeId, volumeLoadObject);

  return volumeLoadObject.promise;
}

/**
 * The source image of each slice of a volume that is derived from another one: of
 * a dynamic volume those of the dimension group on display. Where that group has
 * no image of a slice, another one gives it, since the derived volume belongs to
 * all of them.
 */
function getImageIdOfEachSlice(volume: IImageVolume): string[] {
  if (!volume.isDynamicVolume()) {
    return volume.imageIds ?? [];
  }

  const dynamicVolume = volume as StreamingDynamicImageVolume;
  const slicesOf = (group: number) =>
    dynamicVolume.getDimensionGroupSliceImageIds?.(group) ?? [];
  const shown = slicesOf(dynamicVolume.dimensionGroupNumber);

  if (!shown.includes(undefined)) {
    return dynamicVolume.getCurrentDimensionGroupImageIds();
  }

  const groups = Array.from(
    { length: dynamicVolume.numDimensionGroups },
    (_, i) => slicesOf(i + 1)
  );

  return Array.from(shown, (imageId, slice) => {
    const found = imageId ?? groups.find((group) => group[slice])?.[slice];

    if (!found) {
      throw new Error(
        `Cannot derive from volume ${volume.volumeId}: no dimension group has an image of slice ${slice}`
      );
    }

    return found;
  });
}

/**
 * Creates and caches a new volume based on a reference volume's metadata.
 *
 * @param referencedVolumeId - The volumeId from which the new volume will get its metadata
 * @param options - Configuration options for the derived volume
 * @param options.volumeId - Optional custom ID for the derived volume. If not provided, a UUID will be generated
 * @param options.targetBuffer - Specifies the data type of the volume buffer
 * @param options.targetBuffer.type - The array type to use: Float32Array | Uint8Array | Uint16Array | Uint32Array
 * @param options.scalarData - Optional scalar data to populate the volume. If not provided, an empty volume is created
 * @returns The created {@link IImageVolume} instance
 * @throws Error if the referenced volume does not exist in the cache
 */
export function createAndCacheDerivedVolume(
  referencedVolumeId: string,
  options: DerivedVolumeOptions
): IImageVolume {
  const source = cache.getVolume(referencedVolumeId);
  const referencedVolume =
    source && options.viewport
      ? getViewportVolume(options.viewport, source)
      : source;
  if (!referencedVolume) {
    throw new Error(
      `Cannot created derived volume: Referenced volume with id ${referencedVolumeId} does not exist.`
    );
  }

  let { volumeId } = options;
  const { voxelRepresentation } = options;

  if (volumeId === undefined) {
    volumeId = uuidv4();
  }

  const { metadata, dimensions, spacing, origin, direction } = referencedVolume;

  const referencedImageIds = getImageIdOfEachSlice(referencedVolume);

  // put the imageIds into the cache synchronously since they are just empty
  // images
  const derivedImages = createAndCacheDerivedImages(referencedImageIds, {
    targetBuffer: options.targetBuffer,
    voxelRepresentation,
  });

  const dataType = derivedImages[0].dataType;

  const derivedVolumeImageIds = derivedImages.map((image) => image.imageId);

  try {
    const derivedVolume = new ImageVolume({
      volumeId,
      dataType,
      metadata: deepClone(metadata),
      dimensions: [dimensions[0], dimensions[1], dimensions[2]],
      spacing,
      origin,
      direction,
      referencedVolumeId,
      imageIds: derivedVolumeImageIds,
      referencedImageIds,
    }) as IImageVolume;

    cache.putVolumeSync(volumeId, derivedVolume);

    return derivedVolume;
  } finally {
    // The images live as long as the volume, which keeps them from here on.
    cache.releaseImages(derivedVolumeImageIds);
  }
}

/**
 * Creates and caches a volume of images. When the cache has the full image of
 * each slice, the volume reads them from there. Otherwise it is a streaming
 * volume, and its `load` brings the images that are missing or partial.
 *
 * @param volumeId - the id of the volume
 * @param imageIds - the ids of its images
 * @returns the volume, or the cached one with this id
 */
export async function createAndCacheVolumeFromImages(
  volumeId: string,
  imageIds: string[]
): Promise<IImageVolume> {
  if (imageIds === undefined) {
    throw new Error(
      'createAndCacheVolumeFromImages: parameter imageIds must not be undefined'
    );
  }

  if (volumeId === undefined) {
    throw new Error(
      'createAndCacheVolumeFromImages: parameter volumeId must not be undefined'
    );
  }

  const cachedVolume = cache.getVolume(volumeId);

  if (cachedVolume) {
    return cachedVolume;
  }

  // A partial image, such as the copy of a neighbouring slice that a cancelled
  // progressive load left, still has to load.
  if (imageIds.every((imageId) => cache.isImageComplete(imageId))) {
    return createAndCacheVolumeFromImagesSync(volumeId, imageIds);
  }

  const volume = (await createAndCacheVolume(volumeId, {
    imageIds,
  })) as IImageVolume;

  return volume;
}

/**
 * Creates and caches a volume over images without waiting for them, for example
 * over the images of a stack that a tool needs as a volume.
 *
 * Only the metadata of the images is needed. While the cache does not have the
 * full image of each slice, the volume is a streaming one: it reads what is there
 * (`null` for a slice without an image), `loadStatus.loaded` is false, and `load`
 * brings the rest. A viewport that shows the volume calls `load` itself.
 *
 * @param volumeId - the id of the volume
 * @param imageIds - the ids of its images
 * @returns the volume, or the cached one with this id
 */
export function createAndCacheVolumeFromImagesSync(
  volumeId: string,
  imageIds: string[]
): IImageVolume {
  if (imageIds === undefined) {
    throw new Error(
      'createAndCacheVolumeFromImagesSync: parameter imageIds must not be undefined'
    );
  }

  if (volumeId === undefined) {
    throw new Error(
      'createAndCacheVolumeFromImagesSync: parameter volumeId must not be undefined'
    );
  }

  const cachedVolume = cache.getVolume(volumeId);

  if (cachedVolume) {
    return cachedVolume;
  }

  // Todo: implement rle based voxel manager here for ultrasound later

  const volumeProps = generateVolumePropsFromImageIds(imageIds, volumeId);

  volumeProps.metadata = deepClone(volumeProps.metadata);

  const volume = (
    imageIds.every((imageId) => cache.isImageComplete(imageId))
      ? createVolumeOfCachedImages(volumeProps)
      : createStreamingImageVolume(volumeProps)
  ) as IImageVolume;

  cache.putVolumeSync(volumeId, volume);

  return volume;
}

/**
 * A volume of images that are all in the cache. It loads nothing, so it learns
 * from the images whether their loader turned them into SUV, as a streaming
 * volume does from its requests. Tools and viewports share this volume.
 */
function createVolumeOfCachedImages(props: ImageVolumeProps): ImageVolume {
  const volume = new ImageVolume(props);
  const factors = props.imageIds.map(getAppliedSuvFactors);

  if (factors.every(Boolean)) {
    volume.isPreScaled = true;
    volume.scaling = { PT: toPTScaling(factors[0]) };
  }

  return volume;
}

/**
 * Creates and cache a volume based on a set of provided properties including
 * dimensions, spacing, origin, direction, metadata, scalarData. It should be noted that
 * scalarData should be provided for this function to work. If a volume with the same
 * Id exists in the cache it returns it immediately. An id can be used again once
 * its volume left the cache and nothing uses the slices of that volume any more.
 * @param volumeId - Id of the generated volume
 * @param options - Object containing scalarData, metadata, dimensions, spacing, origin, direction
 * @returns ImageVolume
 */
export function createLocalVolume(
  volumeId: string,
  options = {} as LocalVolumeOptions
): IImageVolume {
  const {
    metadata,
    dimensions,
    spacing,
    origin,
    direction,
    scalarData,
    referencedImageIds,
    referencedVolumeId,
    targetBuffer,
    preventCache = false,
  } = options;

  // Check if the volume already exists in the cache
  const cachedVolume = cache.getVolume(volumeId);
  if (cachedVolume) {
    return cachedVolume;
  }

  const sliceLength = dimensions[0] * dimensions[1];

  const dataType = scalarData
    ? (scalarData.constructor.name as PixelDataTypedArrayString)
    : (targetBuffer?.type ?? 'Float32Array');

  const totalNumberOfVoxels = sliceLength * dimensions[2];
  let byteLength;
  switch (dataType) {
    case 'Uint8Array':
    case 'Int8Array':
      byteLength = totalNumberOfVoxels;
      break;
    case 'Uint16Array':
    case 'Int16Array':
      byteLength = totalNumberOfVoxels * 2;
      break;
    case 'Float32Array':
      byteLength = totalNumberOfVoxels * 4;
      break;
  }

  const isCacheable = cache.isCacheable(byteLength);

  if (!isCacheable) {
    throw new Error(
      `Cannot created derived volume: Volume with id ${volumeId} is not cacheable.`
    );
  }

  const imageIds = Array.from(
    { length: dimensions[2] },
    (_, i) => `${volumeId}_slice_${i}`
  );

  // A volume that left the cache leaves its slices behind until their space is
  // needed. They are not the slices of the new volume.
  const heldImageId = cache.removeUnheldImages(imageIds);

  if (heldImageId) {
    throw new Error(
      `createLocalVolume: the image ${heldImageId} of an earlier volume with the id ${volumeId} is still in use. Remove or release it first (cache.removeImageLoadObject, cache.releaseImages), or use another volume id.`
    );
  }

  // Create derived images
  imageIds.forEach((imageId, i) => {
    const sliceData = scalarData.subarray(
      i * sliceLength,
      (i + 1) * sliceLength
    );

    createAndCacheLocalImage(imageId, {
      scalarData: sliceData,
      dimensions: [dimensions[0], dimensions[1]],
      spacing: [spacing[0], spacing[1]],
      origin: [0, 1, 2].map(
        (axis) => origin[axis] + i * spacing[2] * direction[6 + axis]
      ) as Point3,
      direction,
      referencedImageId: referencedImageIds?.[i],
      targetBuffer: { type: dataType },
    });
    // An image has no depth, but the caller states the distance of the slices.
    genericMetadataProvider.add(imageId, {
      type: MetadataModules.IMAGE_PLANE,
      metadata: {
        ...(genericMetadataProvider.get(
          MetadataModules.IMAGE_PLANE,
          imageId
        ) as ImagePlaneModule),
        spacingBetweenSlices: spacing[2],
      },
    });
  });

  // Create the image volume
  const imageVolume = new ImageVolume({
    volumeId,
    metadata: deepClone(metadata),
    dimensions: [dimensions[0], dimensions[1], dimensions[2]],
    spacing,
    origin,
    direction,
    imageIds,
    dataType,
    referencedVolumeId,
    referencedImageIds,
  });

  if (preventCache) {
    // The cache does not know the volume, and no loader can bring a slice back.
    cache.keepImages(imageIds);
  } else {
    cache.putVolumeSync(volumeId, imageVolume);
    // The slices live as long as the volume, which keeps them from here on.
    cache.releaseImages(imageIds);
  }

  return imageVolume;
}

/**
 * Registers a volume loader for the specified scheme.
 *
 * @param scheme - The scheme to use for this volume loader (e.g. 'dicomweb', 'wadouri', 'http')
 * @param volumeLoader - A Cornerstone Volume Loader function
 */
export function registerVolumeLoader(
  scheme: string,
  volumeLoader: VolumeLoaderFn
): void;
/** Keep the full union available to registries using Parameters<>. The
 * first overload preserves contextual typing for custom loader callbacks. */
export function registerVolumeLoader(
  scheme: string,
  volumeLoader: RegisteredVolumeLoader
): void;
export function registerVolumeLoader(
  scheme: string,
  volumeLoader: RegisteredVolumeLoader
): void {
  volumeLoaders[scheme] = volumeLoader;
}

/** Gets the array of volume loader schemes */
export function getVolumeLoaderSchemes(): string[] {
  return Object.keys(volumeLoaders);
}

/**
 * Registers a new unknownVolumeLoader and returns the previous one
 *
 * @param volumeLoader - A Cornerstone Volume Loader
 *
 * @returns The previous Unknown Volume Loader
 */
export function registerUnknownVolumeLoader(
  volumeLoader: VolumeLoaderFn
): RegisteredVolumeLoader | undefined;
export function registerUnknownVolumeLoader(
  volumeLoader: RegisteredVolumeLoader
): RegisteredVolumeLoader | undefined;
export function registerUnknownVolumeLoader(
  volumeLoader: RegisteredVolumeLoader
): RegisteredVolumeLoader | undefined {
  return replaceFallbackLoader(volumeLoader);
}

export function getUnknownVolumeLoaderSchema(): string {
  return fallbackLoader.name;
}

/**
 * Creates and caches a derived labelmap volume based on a referenced volume.
 * This is basically a utility method since for the segmentations we have to specify
 * Uint8Array as the targetBuffer type for now until we support other types.
 *
 * @param referencedVolumeId - The ID of the referenced volume.
 * @param options - The options for creating the derived volume.
 * @returns A promise that resolves to the created derived segmentation volume.
 */
export function createAndCacheDerivedLabelmapVolume(
  referencedVolumeId: string,
  options = {} as DerivedVolumeOptions
): IImageVolume {
  const volume = createAndCacheDerivedVolume(referencedVolumeId, {
    ...options,
    targetBuffer: {
      type: 'Uint8Array',
      ...options?.targetBuffer,
    },
  });

  volume.reductionStatistic = VoxelStatistics.ForegroundMajority;

  return volume;
}

/**
 * Creates a local segmentation volume.
 *
 * @param options - The options for creating the volume.
 * @param volumeId - The ID of the volume.
 * @param preventCache - Whether to prevent caching the volume.
 * @returns A promise that resolves to the created image volume.
 */
export function createLocalLabelmapVolume(
  options: LocalVolumeOptions,
  volumeId: string,
  preventCache = false
): IImageVolume {
  if (!options.scalarData) {
    options.scalarData = new Uint8Array(
      options.dimensions[0] * options.dimensions[1] * options.dimensions[2]
    );
  }

  const volume = createLocalVolume(volumeId, { ...options, preventCache });

  volume.reductionStatistic = VoxelStatistics.ForegroundMajority;

  return volume;
}
