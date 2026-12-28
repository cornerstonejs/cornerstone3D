import { convertOnce } from '../../../display/conversion';
import { mountOf } from '../../../display/mounted';
import {
  generatedSurfaceFor,
  usesGeneratedSurface,
} from '../../../stateManagement/segmentation/generatedSurfaces';
import { getEntry } from '../../../stateManagement/records';
import { preferredRepresentation, styleFor } from '../../../display/settings';
import { segmentColor } from '../../../display/colors';
import type { Types } from '@cornerstonejs/core';
import { cache, getEnabledElementByViewportId } from '@cornerstonejs/core';

import Representations from '../../../enums/SegmentationRepresentations';
import type { SegmentationRepresentation } from '../../../types/SegmentationStateTypes';
import removeSurfaceFromElement from './removeSurfaceFromElement';
import {
  removeSurfaceDisplaySets,
  showsSurfacesAsDisplaySets,
} from './surfaceDisplaySet';
import addOrUpdateSurfaceToElement from './addOrUpdateSurfaceToElement';
import {
  removeSurfaceSliceProps,
  showsSurfacesAsSliceProps,
} from './surfaceSliceProps';
import { getSurfaceRepresentationUID } from '../../../stateManagement/segmentation/helpers/getSegmentationActor';
import { getSegmentation } from '../../../stateManagement/segmentation/getSegmentation';
import { getPolySeg } from '../../../config';
import { computeAndAddRepresentation } from '../../../utilities/segmentation/computeAndAddRepresentation';
import { internalGetHiddenSegmentIndices } from '../../../stateManagement/segmentation/helpers/internalGetHiddenSegmentIndices';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'tools.displayTools.Surface.surfaceDisplay'
);

/**
 * It removes a segmentation representation from the tool group's viewports and
 * from the segmentation state
 * @param toolGroupId - The toolGroupId of the toolGroup that the
 * segmentation belongs to.
 * @param segmentationId - This is the unique identifier
 * for the segmentation.
 * @param renderImmediate - If true, the viewport will be rendered
 * immediately after the segmentation representation is removed.
 */
function removeRepresentation(
  viewportId: string | Types.IViewport,
  segmentationId: string,
  renderImmediate = false
): void {
  const viewport =
    typeof viewportId === 'string'
      ? getEnabledElementByViewportId(viewportId)?.viewport
      : viewportId;
  if (!viewport) return;

  removeSurfaceFromElement(viewport.element, segmentationId);

  if (!renderImmediate) {
    return;
  }

  viewport.render();
}

/**
 * Render the current surface and retire actors for any segments that
 * no longer have geometry on this viewport.
 */
async function render(
  viewport: Types.IViewport,
  representation: SegmentationRepresentation
): Promise<void> {
  const { segmentationId, type } = representation;

  const segmentation = getSegmentation(segmentationId);

  if (!segmentation) {
    return;
  }

  let SurfaceData = segmentation.representationData[Representations.Surface];

  if (usesGeneratedSurface(segmentation)) {
    const mount = mountOf(viewport);
    const owner = getEntry({ segmentationId });
    SurfaceData = await generatedSurfaceFor(segmentation, viewport);
    if (
      !SurfaceData ||
      viewport.isDestroyed ||
      !owner ||
      owner !== getEntry({ segmentationId }) ||
      mount !== mountOf(viewport) ||
      (mount &&
        (preferredRepresentation(viewport, owner) !== type ||
          !mount.current.some(
            (item) =>
              item.segmentationId === segmentationId && item.type === type
          )))
    )
      return;
  } else if (
    !SurfaceData &&
    getPolySeg()?.canComputeRequestedRepresentation(
      segmentationId,
      Representations.Surface
    )
  ) {
    const polySeg = getPolySeg();
    SurfaceData = await convertOnce(
      segmentationId,
      Representations.Surface,
      (current) =>
        computeAndAddRepresentation(
          segmentationId,
          Representations.Surface,
          () =>
            polySeg.computeSurfaceData(segmentationId, {
              viewport,
              isCurrent: current,
            }),
          undefined,
          current
        )
    );
    if (!SurfaceData || viewport.isDestroyed) return;
  } else if (!SurfaceData && !getPolySeg()) {
    cs3dLogger.debug(
      `No surface data found for segmentationId ${segmentationId} and PolySeg add-on is not configured. Unable to convert from other representations to surface. Please register PolySeg using cornerstoneTools.init({ addons: { polySeg } }) to enable automatic conversion.`
    );
  }

  if (!SurfaceData) {
    cs3dLogger.warn(
      `No Surface data found for segmentationId ${segmentationId}. Skipping render.`
    );
    return;
  }

  const { geometryIds } = SurfaceData;

  // An empty mask has no geometry. Still retire any actors on the pane.

  const surfacesShown: Promise<void>[] = [];
  const shownRepresentationUIDs = new Set<string>();
  geometryIds.forEach((geometryId) => {
    const geometry = cache.getGeometry(geometryId) as Types.IGeometry;

    if (!geometry?.data) {
      cs3dLogger.warn(
        `No Surfaces found for geometryId ${geometryId}. Skipping render.`
      );
      return;
    }
    const { segmentIndex } = geometry.data as Types.ISurface;

    const hiddenSegments = internalGetHiddenSegmentIndices(viewport, {
      segmentationId,
      type,
    });
    const isHidden = hiddenSegments.has(segmentIndex);

    const style = styleFor(
      viewport,
      getEntry({ segmentationId, segmentIndex }),
      'Surface'
    );
    const color = segmentColor(
      viewport,
      segmentationId,
      segmentIndex,
      undefined,
      style
    );
    // The geometry is shared. Appearance belongs to this actor only.
    const surface = Object.create(geometry.data, {
      color: { value: color.slice(0, 3) },
      visible: { value: !isHidden },
    }) as Types.ISurface;

    shownRepresentationUIDs.add(
      getSurfaceRepresentationUID(segmentationId, segmentIndex)
    );
    surfacesShown.push(
      addOrUpdateSurfaceToElement(
        viewport as Types.IViewport,
        surface as Types.ISurface,
        segmentationId,
        geometryId,
        style.renderFullSurface
      )
    );
  });

  if (showsSurfacesAsDisplaySets(viewport)) {
    removeSurfaceDisplaySets(viewport, segmentationId, shownRepresentationUIDs);
  } else if (showsSurfacesAsSliceProps(viewport)) {
    removeSurfaceSliceProps(
      viewport,
      getSurfaceRepresentationUID(segmentationId, ''),
      shownRepresentationUIDs
    );
  }

  await Promise.all(surfacesShown);
  if (!viewport.isDestroyed) viewport.render();
}

/**
 * The function that updates the surfaces of a segmentation on the viewport
 * when its data changes: polySeg converts the data again. Undefined without
 * the polySeg add-on, so a data change leaves the surfaces of the
 * application as they are.
 */
function getUpdateFunction(
  viewport: Types.IViewport
): ((segmentationId: string) => Promise<void>) | undefined {
  const polySeg = getPolySeg();

  if (!polySeg) {
    return;
  }

  return (segmentationId: string) =>
    polySeg.updateSurfaceData(segmentationId, { viewport });
}

export default {
  getUpdateFunction,
  render,
  removeRepresentation,
};

export { getUpdateFunction, render, removeRepresentation };
