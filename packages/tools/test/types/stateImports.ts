// This file is compiled as a consumer of the built tools package. A relative
// import or a TypeScript path alias here would bypass the package export map.
import { annotation, segmentation } from '@cornerstonejs/tools';
import { state as annotations } from '@cornerstonejs/tools/annotation';
import { state as masks } from '@cornerstonejs/tools/segmentation';
export { get as getAnnotationHandle } from '@cornerstonejs/tools/annotation';
export { get as getMaskHandle } from '@cornerstonejs/tools/segmentation';
export { getSurfaceActorEntry } from '@cornerstonejs/tools/segmentation/helpers/getSegmentationActor';
export { getReferencedImageIdToCurrentImageIdMap } from '@cornerstonejs/tools/segmentation/labelmapModel/labelmapPrimaryLayerFields';

const read: typeof annotation.state = annotations;
const readMasks: typeof segmentation.state = masks;
export { read, readMasks };

export async function dynamic() {
  const { state } = await import('@cornerstonejs/tools/annotation');
  const { get } = await import('@cornerstonejs/tools/segmentation');
  return { state, get };
}

// @ts-expect-error The editor stores its own plans. Use segmentation.modifySegment.
export { storePlan } from '@cornerstonejs/tools/utilities/segmentation/storePlan';
// @ts-expect-error Undo and Redo replay a patch. An application cannot.
export type { LabelmapPatch } from '@cornerstonejs/tools/utilities/segmentation/labelmapPatch';
// @ts-expect-error Use segmentation.setOverwriteMode.
export { setConfig } from '@cornerstonejs/tools/config';
// @ts-expect-error State internals are no longer exported.
export { getAnnotations } from '@cornerstonejs/tools/annotation/annotationState';
// @ts-expect-error Use segmentation.state.getSegmentation instead.
import getSegmentation from '@cornerstonejs/tools/segmentation/getSegmentation';
