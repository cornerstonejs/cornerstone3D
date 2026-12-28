import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';

/** The index axis that a view looks along, or undefined for an oblique view. */
export function sliceAxisOf(
  imageData: vtkImageData,
  viewPlaneNormal: ArrayLike<number>
): number | undefined {
  const axes = imageData.getDirection();
  const axis = [0, 1, 2].findIndex((i) => {
    const [x, y, z] = [axes[3 * i], axes[3 * i + 1], axes[3 * i + 2]];
    return (
      Math.abs(
        x * viewPlaneNormal[0] + y * viewPlaneNormal[1] + z * viewPlaneNormal[2]
      ) > 0.8
    );
  });
  return axis < 0 ? undefined : axis;
}
