import { Enums as csEnums, type RenderingEngine, type Types, type VolumeViewport3D } from '@cornerstonejs/core';
import { segmentation, Enums } from '@cornerstonejs/tools';

const axialId = 'CT_AXIAL';
const threeDId = 'CT_3D';

export async function run(engine: RenderingEngine, elements: HTMLDivElement[], id: string) {
  engine.setViewports([
    { viewportId: axialId, type: csEnums.ViewportType.STACK, element: elements[0] },
    { viewportId: threeDId, type: csEnums.ViewportType.VOLUME_3D, element: elements[1] },
  ]);
  const axial = engine.getViewport(axialId);
  const threeD = engine.getViewport(threeDId) as Types.IVolumeViewport;
  await segmentation.addSegmentationRepresentations(threeD.id, [
    { segmentationId: id, type: Enums.SegmentationRepresentations.Labelmap },
  ]);
  await segmentation.addContourRepresentationToViewport(threeD.id, [{ segmentationId: id }]);
  await segmentation.addSurfaceRepresentationToViewport(threeD.id, [{ segmentationId: id }]);
  await segmentation.addLabelmapRepresentationToViewport(axial.id, [{ segmentationId: id }]);
}

export function more(engine: RenderingEngine, id: string, kind: string) {
  const view = engine.getViewport('CT_3D');
  segmentation.addSegmentationRepresentations(view.id, [{ segmentationId: id, type: 'Labelmap' }]);
  segmentation.addSegmentationRepresentations(view.id, [{ segmentationId: id, type: kind }]);
}

export function typed(volume: Types.IVolumeViewport, stack: Types.IStackViewport, scene: VolumeViewport3D, id: string) {
  segmentation.addLabelmapRepresentationToViewport(volume.id, [{ segmentationId: id }]);
  segmentation.addLabelmapRepresentationToViewport(stack.id, [{ segmentationId: id }]);
  segmentation.addLabelmapRepresentationToViewport(scene.id, [{ segmentationId: id }]);
}
