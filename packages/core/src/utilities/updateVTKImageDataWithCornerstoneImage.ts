import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import type { IImage, PixelDataTypedArray } from '../types';
import { normalizeRGBAImageToRGB } from './normalizeRGBAImageToRGB';

function updateVTKImageDataWithCornerstoneImage(
  sourceImageData: vtkImageData,
  image: IImage
) {
  if (!sourceImageData.getPointData) {
    // This happens for a CanvasActor, that doesn't have the getPointData
    return;
  }
  const scalarData = sourceImageData
    .getPointData()
    .getScalars()
    .getData() as PixelDataTypedArray;

  // An application can load a color image as RGBA. Image data of three
  // components takes it without the A channel, and image data of four
  // components takes it as it is.
  if (scalarData.length === image.columns * image.rows * 3) {
    normalizeRGBAImageToRGB(image);
  }

  scalarData.set(image.voxelManager.getScalarData());

  // Trigger modified on the VTK Object so the texture is updated
  // TODO: evaluate directly changing things with texSubImage3D later
  sourceImageData.modified();
}

export { updateVTKImageDataWithCornerstoneImage };
