import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { type Types, utilities } from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';
import { screenSliceGeometry } from '@cornerstonejs/core/utilities/volumeSliceGeometry';
import {
  createSliceImageData,
  getSliceRenderingCamera,
  type SliceRenderingCamera,
  type SliceRenderingViewport,
} from './volumeLabelmapSliceData';

type ResampledSliceGeometry = {
  origin: Types.Point3;
  xDirection: Types.Point3;
  yDirection: Types.Point3;
  zDirection: Types.Point3;
  spacing: Types.Point2;
  width: number;
  height: number;
  sliceIndex: number;
};

type PlanarSliceImageData = {
  sliceAxis?: number;
  imageData: vtkImageData;
  sliceIndex: number;
};

/**
 * Returns the geometry of the labelmap slice for a view that is not aligned
 * with the rows and columns of the volume, or undefined when the view plane
 * does not cut the volume.
 */
function getResampledSliceGeometry(
  viewport: SliceRenderingViewport,
  volume: Types.IImageVolume,
  camera: SliceRenderingCamera | undefined = getSliceRenderingCamera(viewport)
): ResampledSliceGeometry | undefined {
  if (!camera) {
    return;
  }

  const cut = utilities.getVolumeSliceGeometry(volume, camera);
  const canvas = viewport.canvas;
  if (
    !cut ||
    !canvas?.width ||
    !canvas.height ||
    utilities.getExactSliceAxis(volume, camera.viewPlaneNormal) !== undefined
  ) {
    return cut;
  }
  // A second nearest read from a coarse oblique cut can select another
  // label than a pick at the same pixel. Sample directly at pixel centres,
  // with the same 2048-pixel bound as the ordinary volume slice.
  const width = Math.min(2048, canvas.width);
  const height = Math.min(2048, canvas.height);
  const dx = (canvas.clientWidth || canvas.width) / width;
  const dy = (canvas.clientHeight || canvas.height) / height;
  const screen = screenSliceGeometry(camera, width, height, (col, row) =>
    viewport.canvasToWorld([(col + 0.5) * dx, (row + 0.5) * dy])
  );
  return screen ? { ...screen, sliceIndex: cut.sliceIndex } : cut;
}

/**
 * Creates the labelmap slice image for a view that is not aligned with the
 * rows and columns of the volume: a view rotated in its own plane, or an
 * oblique view. The image lies in the view plane, in world coordinates.
 */
function createResampledSliceImageData(
  volume: Types.IImageVolume,
  viewport: SliceRenderingViewport,
  camera: SliceRenderingCamera | undefined = getSliceRenderingCamera(viewport)
): PlanarSliceImageData | undefined {
  const geometry = getResampledSliceGeometry(viewport, volume, camera);

  if (!geometry) {
    return;
  }

  const shown = utilities.getViewportVolume(viewport, volume);
  const voxelManager = utilities.VoxelManager.forRender(shown.voxelManager);
  const { pixelData } = utilities.sampleVolumeSlice({
    volume:
      voxelManager === shown.voxelManager
        ? shown
        : Object.create(shown, { voxelManager: { value: voxelManager } }),
    geometry,
  });

  return {
    imageData: createSliceGeometryImageData(geometry, pixelData),
    sliceIndex: geometry.sliceIndex,
  };
}

/** The image of a slice with the given geometry, in world coordinates. */
function createSliceGeometryImageData(
  geometry: Omit<ResampledSliceGeometry, 'sliceIndex'>,
  pixelData: ArrayLike<number>
): vtkImageData {
  const dataType = vtkDataArray.getDataType(pixelData as never);
  const scalarArray = vtkDataArray.newInstance({
    dataType,
    name: 'Pixels',
    numberOfComponents: 1,
    values: pixelData,
  });
  const imageData = vtkImageData.newInstance();

  imageData.set({ dataType, numberOfComponents: 1 }, true);
  imageData.setDimensions(geometry.width, geometry.height, 1);
  imageData.setSpacing([geometry.spacing[0], geometry.spacing[1], 1]);
  imageData.setDirection(
    new Float32Array([
      ...geometry.xDirection,
      ...geometry.yDirection,
      ...geometry.zDirection,
    ])
  );
  imageData.setOrigin(geometry.origin);
  imageData.getPointData().setScalars(scalarArray);
  imageData.modified();

  return imageData;
}

/**
 * Creates the labelmap slice image for a planar viewport. A view aligned with
 * the rows and columns of the volume copies one slice of voxels. Any other
 * view takes the nearest voxel for each pixel of the view plane, also a view
 * with a small tilt that the aligned copy would accept.
 */
function createPlanarSliceImageData(
  volume: Types.IImageVolume,
  viewport: SliceRenderingViewport,
  camera: SliceRenderingCamera | undefined = getSliceRenderingCamera(viewport)
): PlanarSliceImageData | undefined {
  if (!camera) {
    return;
  }

  // Only a view plane inside one slice of voxels gets the exact copy.
  const alignedSlice =
    utilities.getExactSliceAxis(volume, camera.viewPlaneNormal) !== undefined
      ? createSliceImageData(volume, viewport, camera)
      : undefined;

  const slice = alignedSlice
    ? {
        imageData: alignedSlice.imageData,
        sliceIndex: alignedSlice.state.sliceIndex,
        sliceAxis: alignedSlice.state.sliceAxis,
      }
    : createResampledSliceImageData(volume, viewport, camera);

  setSliceSourceGrid(slice?.imageData, volume);

  return slice;
}

/**
 * A ready frame can still be a reconstruction. Pass just the source grid to
 * the render plan without retaining a reference to the volume's pixels.
 */
function setSliceSourceGrid(
  imageData: vtkImageData | undefined,
  { direction, spacing }: Pick<Types.IImageVolume, 'direction' | 'spacing'>
): void {
  imageData?.set({ sliceSourceGrid: { direction, spacing } }, true);
}

/**
 * The labelmap slice image of a view plane that does not cut the volume: one
 * pixel without a label, on that plane. The layer of the labelmap stays
 * mounted and shows nothing.
 */
type EmptySlice = Pick<
  Types.IImageVolume,
  'direction' | 'spacing' | 'voxelManager'
>;

function createEmptySliceImageData(
  volume: EmptySlice,
  { focalPoint, viewPlaneNormal, viewUp }: SliceRenderingCamera
): PlanarSliceImageData {
  const xDirection = vec3.cross(vec3.create(), viewUp, viewPlaneNormal);
  const LabelArray = volume.voxelManager.getConstructor();
  const imageData = createSliceGeometryImageData(
    {
      origin: focalPoint,
      xDirection: vec3.normalize(xDirection, xDirection) as Types.Point3,
      yDirection: viewUp,
      zDirection: viewPlaneNormal,
      spacing: [1, 1],
      width: 1,
      height: 1,
    },
    new LabelArray(1)
  );

  setSliceSourceGrid(imageData, volume);

  return { imageData, sliceIndex: 0 };
}

export {
  createEmptySliceImageData,
  createPlanarSliceImageData,
  createResampledSliceImageData,
  getResampledSliceGeometry,
};
export type { PlanarSliceImageData, ResampledSliceGeometry };
