import cache from '../../../cache/cache';
import type { EffectiveRenderBackend } from '../../../types/RenderBackendRegistry';
import { deepEqual } from '../../../utilities/deepEqual';
import { imageQualityStatusOf } from '../../helpers/fidelityIndicator/collectFidelityLines';
import type { LoadedData } from '../ViewportArchitectureTypes';
import type {
  PlanarRenderPathDecisionOptions,
  SelectedPlanarRenderPath,
} from './PlanarRenderPathDecisionService';
import type {
  PlanarDisplaySetDescriptor,
  PlanarEffectiveRenderMode,
  PlanarPayload,
  PlanarViewState,
} from './PlanarViewportTypes';

/**
 * What `PlanarDataLoader.load` gives for a display set: its registration and its
 * loaded data, the render path decision, the inputs of that decision and the
 * backend that the configuration gave for it, and the orientation that the
 * options ask for.
 */
export type PlanarDataLoad = {
  dataSet: PlanarDisplaySetDescriptor;
  data: LoadedData<PlanarPayload>;
  selectedPath: SelectedPlanarRenderPath;
  resolvedOrientation: PlanarViewState['orientation'];
  decisionOptions: PlanarRenderPathDecisionOptions;
  renderBackend: EffectiveRenderBackend;
};

/**
 * What `setDisplaySets` loaded for a display set, with the best image of the
 * stack that the cache has now. A progressive load can bring a better stage
 * of the first image after the load and before the mount, and the render
 * paths only take the stages that come after their mount.
 */
export function withBestCachedImage(loaded: PlanarDataLoad): PlanarDataLoad {
  const { image } = loaded.data;
  const cachedImage = image ? cache.getImage(image.imageId) : undefined;

  if (
    !cachedImage ||
    imageQualityStatusOf(cachedImage) <= imageQualityStatusOf(image)
  ) {
    return loaded;
  }

  return { ...loaded, data: { ...loaded.data, image: cachedImage } };
}

/**
 * Whether the volume that `setDisplaySets` loaded for a display set left the
 * cache since: the cache deletes the image data of a volume that it removes,
 * so that volume can no longer be drawn.
 */
export function isRemovedVolume({ data }: PlanarDataLoad): boolean {
  const { imageVolume } = data;

  return (
    Boolean(imageVolume) &&
    (!imageVolume.imageData || imageVolume.imageData.isDeleted())
  );
}

/**
 * Whether two render path decisions of one display set have the same inputs
 * from the display sets that are mounted: the backend that an overlay takes
 * from the source, the slab of the stored appearance, and the volume path
 * that an overlay takes from the source. The other inputs come from the
 * options and the orientation of the display set.
 */
export function hasSameMountInputs(
  a: PlanarRenderPathDecisionOptions,
  b: PlanarRenderPathDecisionOptions
): boolean {
  return (
    a.renderBackend === b.renderBackend &&
    a.slabThickness === b.slabThickness &&
    (!a.slabThickness ||
      (a.screenPixels === b.screenPixels &&
        deepEqual(a.orientation, b.orientation))) &&
    a.blendMode === b.blendMode &&
    a.dimensionGroupNumber === b.dimensionGroupNumber &&
    Boolean(a.preferVolumePath) === Boolean(b.preferVolumePath)
  );
}

/**
 * What `PlanarDataLoader.load` takes beside the options of the mount.
 */
export type PlanarDataLoadContext = {
  /** Decisions already made by this remount, including loads still in flight. */
  pendingModes?: Map<string, PlanarEffectiveRenderMode>;
  /**
   * What this gave for the display set before `setDisplaySets` removed the
   * shown display sets.
   */
  loaded?: PlanarDataLoad;
  /** The descriptor of a mounted display set, in place of the registration. */
  descriptor?: PlanarDisplaySetDescriptor;
  /**
   * The display set is on the volume path, or moves to it: the decision
   * takes the volume path whatever the orientation.
   */
  preferVolumePath?: boolean;
  /**
   * The display set is mounted on its images and stays there: no decision
   * runs (`PlanarRenderPathDecisionService.selectFramePath`).
   */
  keepsFramePath?: boolean;
};
