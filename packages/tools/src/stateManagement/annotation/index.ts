export { removeLastPoint } from '../../eventListeners/interactionHistory';
import { setSliceRange } from './setSliceRange';
import { updateAnnotationData } from './updateAnnotationData';
import { importLegacyAnnotations } from './importLegacyAnnotations';
import { copyAnnotations } from './copyAnnotations';
import * as config from './config';
import * as selection from './annotationSelection';
import * as annotationState from './annotationState';
import {
  triggerAnnotationCompleted,
  triggerAnnotationModified,
  triggerAnnotationRemoved,
} from './helpers/state';
import { triggerContourAnnotationCompleted } from './helpers/completeContour';

const state = {
  copyAnnotations,
  importLegacyAnnotations,
  setSliceRange,
  updateAnnotationData,
  ...annotationState,
  triggerAnnotationModified,
  triggerAnnotationCompleted,
  triggerContourAnnotationCompleted,
  triggerAnnotationRemoved,
};

export { config, selection, state };

export {
  setAnnotationDefaultStyle as setDefaultStyle,
  resetAnnotationDefaultStyle as resetDefaultStyle,
  getAnnotationDefaultStyle as getDefaultStyle,
} from '../../display/settings';
export { liveAnnotation as get } from '../locking';
