import { utilities as csUtils, volumeLoader } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { createNiftiImageIdsAndCacheMetadata } from '@cornerstonejs/nifti-volume-loader';
import { segmentation, utilities } from '@cornerstonejs/tools';

const { DefaultHistoryMemo } = csUtils.HistoryMemo;
const segmentationId = 'organs';

type Model = (input: { mask: Uint8Array }) => Promise<Uint8Array>;

/** A small editor with calls of 5.x and of the 6.0 betas. */
export function editor(viewport: Types.IViewport) {
  return {
    async open(url: string) {
      const imageIds = await createNiftiImageIdsAndCacheMetadata({ url });
      const volumeId = 'cornerstoneStreamingImageVolume:scan';
      return volumeLoader.createAndCacheVolume(volumeId, { imageIds });
    },
    reset() {
      const vp = viewport as Types.IStackViewport;
      vp.resetCamera();
      vp.render();
    },
    loadNames(names: Map<number, string>) {
      names.forEach((label, segmentIndex) => {
        segmentation.updateSegment({ segmentationId, segmentIndex }, { label });
      });
    },
    addSegment(label: string) {
      return segmentation.addSegment(
        segmentationId,
        { label },
        { recordHistory: true }
      );
    },
    rename(segmentIndex: number, label: string, recordHistory: boolean) {
      return segmentation.updateSegment(
        { segmentationId, segmentIndex },
        { label },
        { viewport, recordHistory }
      );
    },
    clear(segmentIndex: number) {
      return segmentation.helpers.clearSegmentValue(
        segmentationId,
        segmentIndex,
        {
          recordHistory: true,
        }
      );
    },
    predict(segmentIndex: number, model: Model) {
      return segmentation.editSegmentMask(
        { segmentationId, segmentIndex },
        model,
        {
          viewport,
          preview: true,
        }
      );
    },
    paint(volume: Types.IImageVolume, segmentIndex: number, voxel: number) {
      const pixels = volume.voxelManager as Types.IVoxelManager<number>;
      const memo = utilities.segmentation.LabelmapMemo.createLabelmapMemo(
        segmentationId,
        pixels
      );
      memo.voxelManager.setAtIndex(voxel, segmentIndex);
      DefaultHistoryMemo.push(memo);
    },
  };
}
