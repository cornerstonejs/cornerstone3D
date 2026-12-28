import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import type CanvasActor from '.';

/**
 * Mimics the VTK mapper functionality, but for non-vtk canvas based rendering
 * classes.
 */
export default class CanvasMapper {
  private actor: CanvasActor;

  constructor(actor: CanvasActor) {
    this.actor = actor;
  }

  private projected?: vtkImageData;
  getInputData() {
    return this.projected ?? this.actor.getImage();
  }
  getProjectedSlice() {
    return this.projected;
  }
  setInputData(slice: vtkImageData) {
    this.projected = slice;
    this.actor.modified();
  }

  modified() {
    this.actor.modified();
  }
}
