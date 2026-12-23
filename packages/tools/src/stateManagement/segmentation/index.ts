export { getPreview } from '../../display/interactions';
export { modifySegment, modifySegments } from './modifySegments';
export { addSegment } from './addSegment';
export { updateSegment } from './updateSegment';
export { getOverwriteMode, setOverwriteMode } from './overwriteMode';
import { addSegmentations } from './addSegmentations';
import { addRepresentationData } from './internalAddRepresentationData';
import { updateSegmentations } from './updateSegmentations';
import * as state from './segmentationState';
import * as segmentIndex from './segmentIndex';
import * as utilities from './utilities';
import { convertStackToVolumeLabelmap } from './helpers/convertStackToVolumeLabelmap';
import { computeVolumeLabelmapFromStack } from './helpers/computeVolumeLabelmapFromStack';
import { clearSegmentValue } from './helpers/clearSegmentValue';
import { moveSegmentToPrivateLabelmap } from './helpers/moveSegmentToPrivateLabelmap';
import { convertVolumeToStackLabelmap } from './helpers/computeStackLabelmapFromVolume';
import {
  getLabelToSegmentIndex,
  getLabelValueForSegment,
  getSegmentIndexForLabelValue,
} from './labelmapModel';
import { removeSegment } from './removeSegment';
import { getLabelmapImageIds } from './getLabelmapImageIds';
import * as strategies from './../../tools/segmentation/strategies';
import {
  removeAllSegmentations,
  removeSegmentation,
} from './removeSegmentation';
import { getContourCutsState } from './getContourCutsState';
import {
  triggerSegmentationDataModified,
  triggerSegmentationModified,
} from './triggerSegmentationEvents';

const triggerSegmentationEvents = {
  triggerSegmentationDataModified,
  triggerSegmentationModified,
};

const helpers = {
  clearSegmentValue,
  convertStackToVolumeLabelmap,
  computeVolumeLabelmapFromStack,
  convertVolumeToStackLabelmap,
  getLabelToSegmentIndex,
  getLabelValueForSegment,
  getSegmentIndexForLabelValue,
  moveSegmentToPrivateLabelmap,
};

export {
  addSegmentations,
  updateSegmentations,
  removeSegmentation,
  removeAllSegmentations,
  removeSegment,
  addRepresentationData,
  getLabelmapImageIds,
  getContourCutsState,
  state,
  segmentIndex,
  triggerSegmentationEvents,
  utilities,
  helpers,
  strategies,
};
export { copySegment } from './copySegment';

export {
  setSegmentationDefaultStyle as setDefaultStyle,
  resetSegmentationDefaultStyle as resetDefaultStyle,
  getSegmentationDefaultStyle as getDefaultStyle,
} from '../../display/settings';
export { liveSegmentation as get } from '../locking';
