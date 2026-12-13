import {
  editable,
  holes,
  removeContours,
  type ContourEditOptions,
} from './contourEdits';

/** Fill holes on each plane of the segment. */
export default function removeContourHoles(
  segmentationId: string,
  segmentIndex: number,
  options: ContourEditOptions = {}
) {
  const target = { segmentationId, segmentIndex };
  return (
    editable(target, options.viewport) &&
    removeContours(target, holes(target, options.viewport), options)
  );
}
