import { computeContourCuts } from './Contour/contourComputationStrategies';
import { computeLabelmapData } from './Labelmap/labelmapComputationStrategies';
import { computeSurfaceData } from './Surface/surfaceComputationStrategies';
import { canComputeRequestedRepresentation } from './canComputeRequestedRepresentation';

// updates
import { updateSurfaceData } from './Surface/updateSurfaceData';
import {
  registerPolySegWorker,
  type PolySegInitOptions,
} from './registerPolySegWorker';
import { clipAndCacheSurfacesForViewport } from './utilities/clipAndCacheSurfacesForViewport';
import { extractContourData } from './Contour/utils/extractContourData';
import { convertContourToSurface } from './Surface/convertContourToSurface';
import { createContourAnnotations } from './Contour/utils/createContourAnnotations';

function init(options?: PolySegInitOptions) {
  // register the worker if it hasn't been registered yet
  registerPolySegWorker(options);
}

export {
  canComputeRequestedRepresentation,
  // computes
  computeContourCuts,
  computeLabelmapData,
  computeSurfaceData,
  // updates
  updateSurfaceData,
  // init
  init,
  clipAndCacheSurfacesForViewport,
  extractContourData,
  createContourAnnotations,
  convertContourToSurface,
};
