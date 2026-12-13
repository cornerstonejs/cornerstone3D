import { handleBackspace } from '../../eventListeners/interactionHistory';
import { setSliceRange } from './setSliceRange';
import { updateAnnotationData } from './updateAnnotationData';
import { copyAnnotations } from './copyAnnotations';
import * as config from './config';
import * as selection from './annotationSelection';
import * as annotationState from './annotationState';
import {
  triggerAnnotationCompleted,
  triggerAnnotationModified,
  triggerAnnotationRemoved,
  triggerContourAnnotationCompleted,
} from './helpers/state';

const state = {
  copyAnnotations,
  handleBackspace,
  setSliceRange,
  updateAnnotationData,
  ...annotationState,
  triggerAnnotationModified,
  triggerAnnotationCompleted,
  triggerContourAnnotationCompleted,
  triggerAnnotationRemoved,
};

export { config, selection, state };
