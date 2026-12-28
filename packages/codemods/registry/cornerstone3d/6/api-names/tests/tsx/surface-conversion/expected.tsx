import { segmentation, Enums as tools } from '@cornerstonejs/tools';

export function Convert({ viewportId, segmentationId }) {
  return (
    <button onClick={() => {
      segmentation.addSegmentationRepresentations(viewportId, [
        { segmentationId, type: tools.SegmentationRepresentations.Surface },
      ]);
    }}>
      Convert to 3D
    </button>
  );
}
