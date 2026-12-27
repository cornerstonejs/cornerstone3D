import { utilities as helpers } from '@cornerstonejs/tools';
import { adaptersRT as rt } from '@cornerstonejs/adapters';
import { contours } from '@cornerstonejs/tools/utilities';
helpers.contours.generateContourSetsFromLabelmap({ segmentations: getMask() });
rt.Cornerstone3D.RTSS.generateContourSetsFromLabelmap({ segmentations });
contours.generateContourSetsFromLabelmap({ 'segmentations': segmentation, viewport });
helpers.contours.generateContourSetsFromLabelmap({ segmentation, viewport });
helpers.contours.generateContourSetsFromLabelmap({ ...options, segmentations });
helpers.contours.generateContourSetsFromLabelmap({ segmentation, segmentations });
rt.Cornerstone3D.RTSS.generateContourSetsFromLabelmap(input);
other.contours.generateContourSetsFromLabelmap({ segmentations });
function local(helpers: { contours: { generateContourSetsFromLabelmap(input: unknown): void } }) { helpers.contours.generateContourSetsFromLabelmap({ segmentations }); }
