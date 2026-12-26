import macro from '@kitware/vtk.js/macros';
import vtkBoundingBox from '@kitware/vtk.js/Common/DataModel/BoundingBox';
import vtkImageResliceMapper from '@kitware/vtk.js/Rendering/Core/ImageResliceMapper';
import {
  getSlabPolygon,
  SHADER_FACE_TOLERANCE,
} from '../../internal/slabFootprint';

/**
 * The polygon that a slab shows on its plane (`getSlabPolygon`), none for a
 * slab beside the volume, or undefined for a mapper that shows one slice: a thickness up to the
 * smallest spacing of the volume has no depth, as in the shader.
 *
 * @param image - The vtkImageData of the mapper
 */
export function getSlabPolygonOf(mapper, image) {
  const thickness = mapper.getSlabThickness();
  const slicePlane = mapper.getSlicePlane();

  if (
    !image ||
    !slicePlane ||
    mapper.getSlicePolyData() ||
    !(thickness > Math.min(...image.getSpacing()))
  ) {
    return;
  }

  const extent = image.getSpatialExtent();
  const corners = Array.from({ length: 8 }, (_, corner) =>
    image.indexToWorld(
      [0, 1, 2].map((axis) => extent[2 * axis + ((corner >> axis) & 1)])
    )
  );
  const normal = slicePlane.getNormal();
  const length = Math.hypot(...normal);

  return getSlabPolygon(
    corners,
    slicePlane.getOrigin(),
    normal.map((value) => value / length),
    // The shader decides on a slab that ends on a face of the volume.
    thickness / 2 + SHADER_FACE_TOLERANCE * Math.min(...image.getSpacing())
  );
}

function vtkSharedImageResliceMapper(publicAPI, model) {
  model.classHierarchy.push('vtkSharedImageResliceMapper');

  const computeBounds = publicAPI.computeBounds;
  /**
   * The bounds of what the mapper draws, which fit the camera to it. vtk.js
   * cuts the bounds of the volume with the plane, and gives the volume itself
   * for a slab whose plane lies beside it, away from the picture.
   */
  publicAPI.computeBounds = () => {
    const points = getSlabPolygonOf(publicAPI, publicAPI.getInputData());

    if (!points?.length) {
      computeBounds();
      return;
    }

    vtkBoundingBox.reset(model.bounds);
    points.forEach((point) => vtkBoundingBox.addPoint(model.bounds, ...point));
  };

  const superDelete = publicAPI.delete;
  publicAPI.delete = () => {
    model.scalarTexture = null;
    superDelete();
  };
}

const DEFAULT_VALUES = {
  scalarTexture: null,
};

/**
 * The background colour is what the fragment shader of vtk.js writes where
 * the point it samples lies outside the volume, and vtk.js makes it opaque
 * black. The cut that the mapper draws ends on the faces of the volume, but
 * with multisampling a pixel on its edge that the cut covers only in part
 * runs the shader at the centre of the pixel, which lies outside the volume,
 * and the covered samples took that black: a row or a column of one constant
 * grey beside the picture on any background that is not black, and a dark
 * line over the layer below at the edge of an overlay. Transparent, the
 * outside of the volume adds nothing at any blend mode, slab or not, as on
 * the other render paths.
 */
export function extend(publicAPI, model, initialValues = {}) {
  const values = { backgroundColor: [0, 0, 0, 0], ...initialValues };

  Object.assign(model, DEFAULT_VALUES, values);

  vtkImageResliceMapper.extend(publicAPI, model, values);

  macro.setGet(publicAPI, model, ['scalarTexture']);

  vtkSharedImageResliceMapper(publicAPI, model);
}

export const newInstance = macro.newInstance(
  extend,
  'vtkSharedImageResliceMapper'
);

export default { newInstance, extend };
