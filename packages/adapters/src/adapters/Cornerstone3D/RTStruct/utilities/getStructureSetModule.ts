export default function getStructureSetModule(
  contour: { metadata: { FrameOfReferenceUID?: string } },
  segment
) {
  const { FrameOfReferenceUID } = contour.metadata;

  return {
    ROINumber: segment.segmentIndex,
    ROIName: segment.label,
    ROIDescription: segment.label,
    ROIGenerationAlgorithm: 'MANUAL',
    ReferencedFrameOfReferenceUID: FrameOfReferenceUID,
  };
}
