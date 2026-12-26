import type { CPUIImageData, IVoxelManager, Point3, RGB } from '../../../types';
import VoxelManager from '../../../utilities/VoxelManager';
import type { VideoImageMetadata } from '../../../utilities/VideoUtilities';
import type { VideoFramePixels } from './VideoPicture';
import type { VideoStreamPayload } from './VideoViewportTypes';

/** Where the pixels of a video lie: its image data without any pixels. */
export type VideoImageGeometry = Pick<
  CPUIImageData,
  'dimensions' | 'spacing' | 'origin' | 'direction'
> & {
  imageData: Pick<CPUIImageData['imageData'], 'worldToIndex' | 'indexToWorld'>;
};

/** A world point of a video is its index point. */
const worldToIndex = (point: Point3): Point3 => [point[0], point[1], 0];

/**
 * The geometry of the video that a canvas actor over it reads: its size,
 * spacing, origin and direction, and the index of a world point, which is
 * the point itself, as `getImageData` gives it. It reads no pixels.
 */
export function getVideoImageGeometry(
  metadata: VideoImageMetadata
): VideoImageGeometry {
  return {
    dimensions: metadata.dimensions,
    spacing: metadata.spacing,
    origin: metadata.origin,
    direction: metadata.direction as CPUIImageData['direction'],
    imageData: {
      worldToIndex,
      indexToWorld: worldToIndex,
    },
  };
}

/**
 * The image data of a frame of a video for the tools: its geometry, its RGBA
 * pixels and a voxel manager over them.
 *
 * @param videoData - The video.
 * @param options.getPixels - Gives the pixels of the frame on display, which
 * `imageData.getScalarData` asks for at each call.
 * @param options.frameSize - The size of a decoded frame.
 * @param options.voxelManagerId - The id of the voxel manager without the
 * number of the frame.
 */
export function createVideoImageData(
  { metadata, modality }: VideoStreamPayload,
  options: {
    frameOfReferenceUID: string;
    getPixels: () => VideoFramePixels;
    frameSize: { width?: number; height?: number };
    voxelManagerId: string;
  }
): CPUIImageData {
  const { imageData, ...geometry } = getVideoImageGeometry(metadata);
  const scalarData = options.getPixels();

  return {
    ...geometry,
    metadata: {
      Modality: modality,
      FrameOfReferenceUID: options.frameOfReferenceUID,
    },
    scalarData,
    imageData: {
      // The grid in the world, whose steps are one pixel along each axis.
      getDirection: () => [1, 0, 0, 0, 1, 0, 0, 0, 1],
      getDimensions: () => metadata.dimensions,
      getRange: () => [0, 255],
      getScalarData: () => options.getPixels(),
      getSpacing: () => [1, 1, 1],
      ...imageData,
    },
    voxelManager: createFrameVoxelManager(
      scalarData,
      options.frameSize,
      options.voxelManagerId
    ),
    hasPixelSpacing: metadata.hasPixelSpacing,
    preScale: {
      scaled: false,
    },
  };
}

/**
 * A voxel manager over the RGBA pixels of the frame, whose value at a pixel
 * is its `[r, g, b]` triple, as on the legacy video viewport.
 *
 * @returns undefined when the pixels do not fill the frame, so that the
 * tools report no statistics and never a wrong value.
 */
function createFrameVoxelManager(
  scalarData: VideoFramePixels,
  { width, height }: { width?: number; height?: number },
  id: string
): IVoxelManager<number> | IVoxelManager<RGB> | undefined {
  if (!width || !height || scalarData.length !== width * height * 4) {
    return undefined;
  }

  return VoxelManager.createScalarVolumeVoxelManager({
    dimensions: [width, height, 1],
    scalarData,
    numberOfComponents: 4,
    id: `${id}:${scalarData.frameNumber}`,
  });
}
