import { volumeLoader as loaders, cache, utilities as core, type Types } from '@cornerstonejs/core';
import { segmentation as masks } from '@cornerstonejs/tools';
import * as tools from '@cornerstonejs/tools';

const previous = loaders.registerUnknownVolumeLoader(load);
core.isRegularVolumeGrid(imageIds);
core.VoxelManager.worldToIndexContinuous(grid, point);
const volume = cache.getVolume(id);
const step = volume.direction.slice(6, 9);
function normal(v: Types.IImageVolume) {
  return v.direction.subarray(6);
}
const preview = masks.getPreview(viewport);
const current = preview;
current?.reject();
tools.segmentation.getPreview(viewport)?.reject();

// These sites must be left alone.
const row = volume.direction.slice(0, 3);
Promise.reject(error);
function other(loaders, masks, core, volume) {
  loaders.registerUnknownVolumeLoader(load);
  core.isRegularVolumeGrid(imageIds);
  core.VoxelManager.worldToIndexContinuous(grid, point);
  const step = volume.direction.slice(6, 9);
  const preview = masks.getPreview(viewport);
  preview.reject();
}
