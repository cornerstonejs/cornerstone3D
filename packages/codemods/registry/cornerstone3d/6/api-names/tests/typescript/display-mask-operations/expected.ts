import { interpolate as fill } from '@cornerstonejs/labelmap-interpolation';
import { utilities as u } from '@cornerstonejs/tools';
u.segmentation.growCut.run(referenceVolumeId, labelmapVolumeId);
u.segmentation.growCut.run('ref', 'mask', options);
u.segmentation.growCut.run({segmentationId,segmentIndex}, {viewport});
other.segmentation.growCut.run('ref', 'mask');
fill({ segmentationId, segmentIndex, configuration: { preview: true } });
fill({ segmentationId, segmentIndex, configuration: { ...options, preview: false } });
fill({ segmentationId, segmentIndex, viewport, configuration: { preview: true, label: other } });
fill({ segmentationId, segmentIndex, viewport, preview: true, configuration: { axis: 2 } });
function otherFill(fill) { fill({segmentationId, segmentIndex, configuration: {preview:false}}); }
