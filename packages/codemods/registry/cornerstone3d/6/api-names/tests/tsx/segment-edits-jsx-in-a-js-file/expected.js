import { segmentation, utilities } from '@cornerstonejs/tools';
import { createNiftiImageIdsAndCacheMetadata } from '@cornerstonejs/nifti-volume-loader';

export function Panel({ id, url }) {
  const add = () =>
    segmentation.addSegment(id, { label: 'Liver' });
  const clear = () =>
    segmentation.helpers.clearSegmentValue(id, 1, { recordHistory: false });
  const memo = utilities.segmentation.LabelmapMemo;

  createNiftiImageIdsAndCacheMetadata({ url });

  return (
    <button onClick={add} onBlur={clear}>
      {String(memo)}
    </button>
  );
}
