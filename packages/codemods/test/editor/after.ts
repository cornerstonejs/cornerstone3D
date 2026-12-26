import { utilities as csUtils, volumeLoader } from '@cornerstonejs/core';
import type { PlanarViewport, Types } from '@cornerstonejs/core';
import { createNiftiImageIdsAndCacheMetadata } from '@cornerstonejs/nifti-volume-loader';
import { segmentation } from '@cornerstonejs/tools';

const segmentationId = 'organs';

type Model = (input: { mask: Uint8Array }) => Promise<Uint8Array>;

/** The editor's choices after reviewing the report for before.ts. */
export function editor(viewport: PlanarViewport) {
  const segmentAt = (segmentIndex: number) =>
    segmentation.get(segmentationId)?.segment(segmentIndex);

  return {
    // A 4D file gives the images of all its volumes, one group each.
    async open(url: string) {
      const imageIds = await createNiftiImageIdsAndCacheMetadata({ url });
      const { imageIdGroups } = csUtils.splitImageIdsBy4DTags(imageIds);
      const scheme =
        imageIdGroups.length > 1
          ? 'cornerstoneStreamingDynamicImageVolume'
          : 'cornerstoneStreamingImageVolume';
      return volumeLoader.createAndCacheVolume(`${scheme}:scan`, { imageIds });
    },
    // This editor wants the middle slice back, as in 5.x.
    reset() {
      viewport.resetViewState();
      return viewport.setImageIdIndex(
        Math.floor(viewport.getNumberOfSlices() / 2)
      );
    },
    // Names from a file are no edit of the user, so they take no undo step.
    loadNames(names: Map<number, string>) {
      const segments = Object.fromEntries(
        Array.from(names, ([segmentIndex, label]) => [segmentIndex, { label }])
      );
      return segmentation.updateSegmentations([
        { segmentationId, payload: { segments } },
      ]);
    },
    addSegment(label: string) {
      return segmentation.addSegment(segmentationId, { label });
    },
    rename(segmentIndex: number, label: string) {
      return segmentation.updateSegment(
        { segmentationId, segmentIndex },
        { label },
        { viewport }
      );
    },
    clear(segmentIndex: number) {
      return segmentation.helpers.clearSegmentValue(
        segmentationId,
        segmentIndex
      );
    },
    async predict(segmentIndex: number, model: Model) {
      const segment = segmentAt(segmentIndex);
      return (
        !!segment &&
        segmentation.modifySegment(segment, 'set', model, {
          viewport,
          preview: true,
        })
      );
    },
    async paint(grid: Types.IImageVolume, segmentIndex: number, voxel: number) {
      const segment = segmentAt(segmentIndex);
      return (
        !!segment &&
        segmentation.modifySegment(segment, 'add', {
          grid,
          runs: [voxel, voxel + 1],
        })
      );
    },
  };
}
