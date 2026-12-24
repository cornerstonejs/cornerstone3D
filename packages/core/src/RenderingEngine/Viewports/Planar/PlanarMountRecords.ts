import cache from '../../../cache/cache';
import toCacheVolumeId from '../../helpers/toCacheVolumeId';
import { isVolumeRenderMode } from '../../helpers/renderBackendRegistry';
import {
  displaySetShapeError,
  getVolumeOrImageDisplaySet,
} from '../displaySetAccess';
import type { LoadedData } from '../ViewportArchitectureTypes';
import type { PlanarScene } from './planarScene';
import { isPlanarDisplaySetDescriptor } from './planarMountOptions';
import type {
  PlanarDisplaySetDescriptor,
  PlanarMountedDisplaySet,
  PlanarPayload,
} from './PlanarViewportTypes';

/**
 * What a planar viewport keeps of each mounted display set: the descriptor that
 * the mount read, the path that it is on and its options. Every read after the
 * mount (a live render backend switch, a slab, an orientation check, the
 * replacement of the source) reads this, not the registry.
 */
class PlanarMountRecords {
  private readonly records = new Map<string, PlanarMountedDisplaySet>();

  constructor(
    private readonly scene: Pick<
      PlanarScene,
      'getBindings' | 'getBinding' | 'getRole'
    >
  ) {}

  get(displaySetId: string): PlanarMountedDisplaySet | undefined {
    return this.records.get(displaySetId);
  }

  delete(displaySetId: string): void {
    this.records.delete(displaySetId);
  }

  /**
   * Keeps the record of a mount that has not bound yet.
   *
   * @returns A function for a mount that did not bind: it puts back the record
   * that this one replaced, unless a newer mount replaced this one since, and
   * tells whether it did.
   */
  stage(displaySetId: string, record: PlanarMountedDisplaySet): () => boolean {
    const previous = this.records.get(displaySetId);

    this.records.set(displaySetId, record);

    return () => {
      if (this.records.get(displaySetId) !== record) {
        return false;
      }

      if (previous) {
        this.records.set(displaySetId, previous);
      } else {
        this.records.delete(displaySetId);
      }

      return true;
    };
  }

  /**
   * Returns whether a mounted binding is an externally-managed segmentation
   * overlay: an overlay-role binding whose descriptor, as its mount read it,
   * references a segmentation.
   */
  isSegmentationOverlay(displaySetId: string): boolean {
    return (
      this.scene.getRole(displaySetId) === 'overlay' &&
      this.isSegmentation(displaySetId)
    );
  }

  /** Whether a mounted display set is a segmentation, whatever its role. */
  isSegmentation(displaySetId: string): boolean {
    return (
      this.records.get(displaySetId)?.descriptor.reference?.kind ===
      'segmentation'
    );
  }

  /**
   * The descriptor of a display set: as its mount read it when it is mounted,
   * else as it is registered now (for a question about a mount that has not
   * happened).
   */
  getDescriptor(displaySetId: string): PlanarDisplaySetDescriptor | undefined {
    const mounted = this.records.get(displaySetId);

    if (mounted) {
      return mounted.descriptor;
    }

    const dataSet = getVolumeOrImageDisplaySet(displaySetId);

    return isPlanarDisplaySetDescriptor(dataSet) ? dataSet : undefined;
  }

  /**
   * The volume of a mounted display set, however the viewport draws it: the
   * volume that its slices are cut from, or, while its images are drawn as they
   * are, the volume of those images that the cache holds under the id that the
   * display set has as a volume (the `volumeId` of its mount, else of its
   * registration, else the id of its images). A volume that the cache does not
   * hold is one that the images would only get, and does not count: nothing is
   * made or loaded to answer. Undefined for a display set that is not mounted.
   */
  getVolumeId(displaySetId: string): string | undefined {
    const binding = this.scene.getBinding(displaySetId);

    if (!binding) {
      return;
    }

    const { volumeId } = binding.data as LoadedData<PlanarPayload>;

    if (isVolumeRenderMode(binding.rendering.renderMode)) {
      return volumeId;
    }

    const requestedVolumeId = this.records.get(displaySetId)?.requestedVolumeId;
    const ownVolumeId = requestedVolumeId
      ? toCacheVolumeId(requestedVolumeId)
      : volumeId;

    return ownVolumeId && cache.getVolume(ownVolumeId)
      ? ownVolumeId
      : undefined;
  }

  /**
   * Whether the volume of a mounted display set (`getVolumeId`, undefined for
   * one without a volume) is the wanted one.
   */
  hasVolume(isWanted: (volumeId: string | undefined) => boolean): boolean {
    for (const displaySetId of this.scene.getBindings().keys()) {
      if (isWanted(this.getVolumeId(displaySetId))) {
        return true;
      }
    }

    return false;
  }
}

/**
 * Reads the registration of a display set for a mount, once, and gives a copy
 * that the mount keeps. A display set that is not registered, or whose
 * descriptor a planar viewport cannot show, fails the mount with the message of
 * `displaySetShapeError`. A descriptor that still carries `initialImageIdIndex`
 * fails it too: that index is a mount option.
 */
export function readRegisteredDescriptor(
  displaySetId: string
): PlanarDisplaySetDescriptor {
  const dataSet = getVolumeOrImageDisplaySet(displaySetId);

  if (!isPlanarDisplaySetDescriptor(dataSet)) {
    throw displaySetShapeError(
      'PlanarViewport',
      displaySetId,
      'imageIds or volumeId of a cached volume'
    );
  }

  if (dataSet.initialImageIdIndex !== undefined) {
    throw new Error(
      `[PlanarViewport] The display set "${displaySetId}" is registered with ` +
        `initialImageIdIndex, which is a mount option: remove it from the ` +
        `descriptor and pass it on the mount, ` +
        `setDisplaySets({ displaySetId, options: { initialImageIdIndex } })`
    );
  }

  return { ...dataSet, imageIds: [...dataSet.imageIds] };
}

export default PlanarMountRecords;
