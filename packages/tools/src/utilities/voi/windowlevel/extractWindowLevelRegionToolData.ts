import type { PlanarViewport, Types } from '@cornerstonejs/core';
import { CONSTANTS, utilities as csUtils } from '@cornerstonejs/core';
import { getViewportDrawing } from '../../../internal/viewportDrawing';
import getViewportICamera from '../../getViewportICamera';

const { EPSILON } = CONSTANTS;
const cs3dLogger = csUtils.logger.toolsLog.getLogger(
  'utilities.voi.windowlevel.extractWindowLevelRegionToolData'
);

/** The pixels of one slice of image data across one of its voxel axes. */
type ImageSlice = { axis: number; scalarData: Types.PixelDataTypedArray };

/**
 * The pixels that a planar viewport shows, in the rows and columns of its
 * image data, whatever the pan, zoom, flip and rotation of the view. For a
 * stack it is the image on display, also while the next one loads or after it
 * failed. For a volume it is the slice on display.
 *
 * `worldToImage` gives the column and the row of a world point, with
 * fractions: a whole number is the centre of a pixel. `numberOfComponents` is
 * the number of values that a pixel has in `scalarData`.
 *
 * Undefined, with a warning, for a viewport that is not planar or shows
 * nothing, and for a slice that is oblique to the voxels.
 */
function extractWindowLevelRegionToolData(viewport: Types.IViewport) {
  const drawing = getViewportDrawing(viewport);
  const image =
    drawing === 'stack' || drawing === 'volume'
      ? ((viewport as PlanarViewport).getImageData() as Types.IImageData)
      : undefined;
  // The image data of a stack are those of the one image on display.
  const slice: ImageSlice | undefined =
    image && drawing === 'stack'
      ? { axis: 2, scalarData: image.scalarData }
      : image && getVolumeSlice(viewport, image);

  if (!slice) {
    cs3dLogger.warn(
      'WindowLevelRegionTool: the viewport shows no slice along the voxels of an image; skipping region window level.'
    );
    return;
  }

  const { axis, scalarData } = slice;
  const [columnAxis, rowAxis] = [0, 1, 2].filter((other) => other !== axis);
  const columns = image.dimensions[columnAxis];
  const rows = image.dimensions[rowAxis];
  const numberOfComponents = scalarData.length / (columns * rows);
  const [minPixelValue, maxPixelValue] = getFiniteRange(scalarData);

  return {
    scalarData,
    minPixelValue,
    maxPixelValue,
    width: columns,
    height: rows,
    rows,
    columns,
    color: numberOfComponents >= 3,
    numberOfComponents,
    worldToImage: (worldPoint: Types.Point3): Types.Point2 => {
      const index = csUtils.transformWorldToIndexContinuous(
        image.imageData,
        worldPoint
      );

      return [index[columnAxis], index[rowAxis]];
    },
  };
}

/** The range of the numbers of an array: a float image can hold NaN. */
function getFiniteRange(values: Types.PixelDataTypedArray): [number, number] {
  let min = Infinity;
  let max = -Infinity;

  for (let i = 0; i < values.length; i++) {
    const value = values[i];

    if (Number.isFinite(value)) {
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }

  return [min, max];
}

/** The slice of a volume on the plane of the view, unless that is oblique. */
function getVolumeSlice(
  viewport: Types.IViewport,
  { imageData, direction, dimensions, voxelManager }: Types.IImageData
): ImageSlice | undefined {
  const { focalPoint, viewPlaneNormal } = getViewportICamera(viewport);
  const cosines = [0, 1, 2].map((axis) =>
    viewPlaneNormal.reduce(
      (sum, value, i) => sum + value * direction[3 * axis + i],
      0
    )
  );
  const [axis, ...others] = [0, 1, 2].filter(
    (axis) => Math.abs(cosines[axis]) > EPSILON
  );

  if (others.length) {
    return;
  }

  const position = csUtils.transformWorldToIndexContinuous(
    imageData,
    focalPoint
  )[axis];
  // Halfway between two slices, the one on the side of the viewer shows.
  const nearest = Math.round(
    position + (Math.sign(cosines[axis]) * EPSILON) / 2
  );

  return {
    axis,
    scalarData: voxelManager.getSliceData({
      sliceIndex: csUtils.clip(nearest, 0, dimensions[axis] - 1),
      slicePlane: axis,
    }) as Types.PixelDataTypedArray,
  };
}

export { extractWindowLevelRegionToolData };
