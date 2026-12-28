import { utilities } from '@cornerstonejs/tools';

export function narrow(mask, ct, segmentationId: string) {
  utilities.segmentation.thresholdSegmentationByRange(
    mask,
    2,
    [{ volume: ct, lower: 100, upper: 200 }],
    0,
    segmentationId
  );
}
