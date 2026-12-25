import type {
  PlanarMountOptions,
  PlanarViewport,
  PlanarViewState,
  Types,
} from '@cornerstonejs/core';
import { eventTarget, Enums, utilities } from '@cornerstonejs/core';
import { Events } from '../enums';
import { restore, snapshot } from '../display/settings';
import { mountOf } from '../display/mounted';
import { vec3 } from 'gl-matrix';
import { applyViewportFraming, getViewportZoomPan } from './viewportFraming';
import {
  getViewportDrawing,
  hasNoDisplaySet,
} from '../internal/viewportDrawing';

/**
 * Whether a loupe can show what a viewport shows. A loupe is a planar viewport
 * that takes the source display set of the viewport, with its appearance, so
 * it magnifies a viewport that has those. A whole slide, a video, an ECG and a
 * 3D viewport show data that a planar viewport does not draw.
 */
export function canMagnify(viewport: unknown): boolean {
  return utilities.viewportSupportsDisplaySetAppearance(viewport);
}

/**
 * The world distance between two canvas points one pixel apart along the
 * height of a viewport. It follows the zoom of the view, as the parallel
 * scale of a camera: the world height that a viewport shows is this times
 * the height of its canvas.
 */
export function getWorldHeightPerPixel(viewport: {
  canvasToWorld(canvasPos: Types.Point2): Types.Point3;
}): number {
  const top = viewport.canvasToWorld([0, 0]);
  const bottom = viewport.canvasToWorld([0, 1]);

  return vec3.distance(top as vec3, bottom as vec3);
}

/**
 * The display sets of a planar viewport that a loupe shows, in mount order
 * with the options of their mounts (role, volume): all but the
 * labelmaps, which the tools mount as display sets named by the
 * representation of the segmentation and which a loupe gets as segmentation
 * representations.
 */
function getMagnifiedDisplaySets(
  viewport: PlanarViewport
): Array<{ displaySetId: string; options: PlanarMountOptions }> {
  return viewport.getDisplaySets({ includeSegmentations: false });
}

/**
 * Mounts on a loupe the display sets of the planar viewport that it
 * magnifies, in the orientation of the view of that viewport and with the
 * options of their mounts there: the source display set and its overlays,
 * as a fusion, each with the volume that it shows. The options do not say
 * whether the source is drawn from its images or from their volume in the
 * plane of the images, so a loupe of a source that draws a volume is moved
 * to the volume after its mount (`ensureVolume`).
 *
 * @returns False when the source viewport shows nothing.
 */
function followSource(source: PlanarViewport, loupe: PlanarViewport) {
  const owner = mountOf(source);
  const child = mountOf(loupe);
  if (!owner || !child) return;

  // Copy only local overrides. Both panes inherit the same live defaults.
  function copySettings(event?: CustomEvent) {
    if (
      event &&
      (event.detail?.viewportId !== source.id ||
        event.detail?.renderingEngineId !== source.renderingEngineId)
    )
      return;
    restore(loupe, snapshot(source));
  }
  function copyGroup() {
    if (getViewportDrawing(loupe) !== 'volume') return;
    const { dimensionGroupNumber } = source.getViewState();
    loupe.setViewState({ dimensionGroupNumber });
    loupe.render();
  }
  function disconnect() {
    owner.cleanup.delete(disconnect);
    child.cleanup.delete(disconnect);
    eventTarget.removeEventListener(Events.DISPLAY_MODIFIED, copySettings);
    source.element.removeEventListener(
      Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
      copyGroup
    );
  }
  owner.cleanup.add(disconnect);
  child.cleanup.add(disconnect);
  eventTarget.addEventListener(Events.DISPLAY_MODIFIED, copySettings);
  source.element.addEventListener(
    Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
    copyGroup
  );
  copySettings();
}

export async function mountLoupeSource(
  sourceViewport: PlanarViewport,
  loupeViewport: PlanarViewport
): Promise<boolean> {
  const displaySets = getMagnifiedDisplaySets(sourceViewport);

  if (!sourceViewport.getSourceDisplaySetId() || !displaySets.length) {
    return false;
  }

  const sourceId = sourceViewport.getSourceDisplaySetId();
  followSource(sourceViewport, loupeViewport);
  const active = () =>
    !loupeViewport.isDestroyed &&
    !sourceViewport.isDestroyed &&
    sourceViewport.getSourceDisplaySetId() === sourceId;
  const { orientation } = sourceViewport.getViewState();

  await loupeViewport.setDisplaySets(
    ...displaySets.map(({ displaySetId, options }) => ({
      displaySetId,
      options: { ...options, orientation },
    }))
  );

  if (!active()) return false;
  if (getViewportDrawing(sourceViewport) === 'volume') {
    await loupeViewport.ensureVolume();
  }

  return active();
}

/**
 * Makes a loupe show what its source viewport shows around a world point.
 *
 * Each display set of the loupe takes the appearance that it has on the
 * source (window, invert, colormap, opacity and the rest); a key that the
 * source no longer has, as after `resetDisplaySetAppearance` of the source,
 * resets the appearance of the loupe first, since a set merges. The loupe
 * takes from the view state of the source the orientation, the slice, the
 * rotation and the flips, and the stretch: the ratio of the horizontal to the
 * vertical scale that the source resolves to, from its `scale`, its scale
 * mode or its display area. The world point goes to the centre of the loupe.
 * The zoom of the loupe is set through the projection service so that one
 * canvas pixel of the loupe spans `worldPerPixel` along its height, and the
 * zoom keeps the stretch.
 */
export function syncLoupeWithSource(
  sourceViewport: PlanarViewport,
  loupeViewport: PlanarViewport,
  worldPoint: Types.Point3,
  worldPerPixel: number
): void {
  if (
    !sourceViewport.getSourceDisplaySetId() ||
    hasNoDisplaySet(loupeViewport)
  ) {
    return;
  }

  getMagnifiedDisplaySets(loupeViewport).forEach(({ displaySetId }) => {
    const appearance = sourceViewport.getDisplaySetAppearance(displaySetId);

    if (!appearance) {
      return;
    }

    const loupeAppearance =
      loupeViewport.getDisplaySetAppearance(displaySetId) ?? {};

    if (Object.keys(loupeAppearance).some((key) => !(key in appearance))) {
      loupeViewport.resetDisplaySetAppearance(displaySetId);
    }

    loupeViewport.setDisplaySetAppearance(displaySetId, appearance);
  });

  const {
    orientation,
    slice,
    rotation,
    flipHorizontal,
    flipVertical,
    dimensionGroupNumber,
  } = sourceViewport.getViewState();
  const sourceScale = getViewportZoomPan(sourceViewport)?.scale ?? [1, 1];
  const viewState: Partial<PlanarViewState> = {
    orientation,
    dimensionGroupNumber,
    rotation,
    flipHorizontal,
    flipVertical,
    anchorWorld: [worldPoint[0], worldPoint[1], worldPoint[2]],
    anchorCanvas: [0.5, 0.5],
    displayArea: undefined,
    scale: [sourceScale[0] / sourceScale[1], 1],
    scaleMode: 'fit',
  };

  if (slice) {
    viewState.slice = slice;
  }

  loupeViewport.setViewState(viewState);

  const zoomPan = getViewportZoomPan(loupeViewport);
  const currentWorldPerPixel = getWorldHeightPerPixel(loupeViewport);

  if (!zoomPan || !(currentWorldPerPixel > 0) || !(worldPerPixel > 0)) {
    return;
  }

  applyViewportFraming(loupeViewport, {
    zoom: (zoomPan.zoom * currentWorldPerPixel) / worldPerPixel,
  });
}
