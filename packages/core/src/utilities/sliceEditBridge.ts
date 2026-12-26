import type { vtkImageData } from '@kitware/vtk.js/Common/DataModel/ImageData';
import type { IImageVolume } from '../types';

/**
 * The latest edit of each image data that named its slices: the time stamp that
 * it gave the image data, and the one of the last change before it that named
 * none.
 */
const edits = new WeakMap<vtkImageData, { at: number; unnamedAt: number }>();

/**
 * Internal link between the edits of Tools and the textures of Core.
 *
 * Tells that the voxels of these slices of a volume changed. The slices that
 * the CPU cuts follow the time stamp of `volume.imageData`, so it moves. A plain
 * `volume.imageData.modified()` moves it as well, but names no slice, and a
 * texture of a 4D volume then takes every slice for changed.
 */
export function announceSliceEdit(
  volume: IImageVolume,
  slices: Iterable<number>
): void {
  const { imageData } = volume;
  const unnamedAt = lastUnnamedChange(imageData);

  for (const slice of slices) {
    volume.markFrameModified(slice);
  }
  imageData.modified();
  edits.set(imageData, { at: imageData.getMTime(), unnamedAt });
}

/** The time stamp of the last change of an image data that named no slice. */
export function lastUnnamedChange(imageData: vtkImageData): number {
  const at = imageData.getMTime();
  const edit = edits.get(imageData);

  return edit?.at === at ? edit.unnamedAt : at;
}
