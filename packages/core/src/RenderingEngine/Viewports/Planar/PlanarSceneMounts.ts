import { isVolumeRenderMode } from '../../helpers/renderBackendRegistry';
import { isRemovedVolume, type PlanarDataLoad } from './planarDataLoad';
import type PlanarDataLoader from './PlanarDataLoader';
import type PlanarDrawHolds from './PlanarDrawHolds';
import { getSourceFirstOrder, overlayDescriptor } from './planarMountOptions';
import type PlanarMountRecords from './PlanarMountRecords';
import type { PlanarScene } from './planarScene';
import type { PlanarMountOptions } from './PlanarViewportTypes';

/** An entry of `setDisplaySets`. */
type SceneEntry = { displaySetId: string; options?: PlanarMountOptions };

type SceneMount = Required<SceneEntry>;

export type PlanarSceneMountsHost = Pick<PlanarScene, 'getBindings'> & {
  records: PlanarMountRecords;
  drawHolds: PlanarDrawHolds;
  loader: Pick<PlanarDataLoader, 'load'>;
  getSourceDisplaySetId(): string | undefined;
  /** Tells those who wait that what the pane shows changes now. */
  announceChange(): void;
  removeDisplaySet(displaySetId: string): void;
  /** Mounts a display set with what `load` gave for it. */
  mountDisplaySet(
    displaySetId: string,
    options: PlanarMountOptions,
    loaded: PlanarDataLoad
  ): Promise<unknown>;
  /** The commit ends, also when a mount failed and nothing shows. */
  onCommitEnd(): void;
  announceDisplaySets(displaySetIds: string[]): void;
};

/**
 * Replaces the display sets of a planar viewport (`setDisplaySets`): it loads
 * everything first, while the old scene stays, and then commits: it removes the
 * old display sets and mounts the new ones. A newer call stops an older one
 * while that one loads, and waits for it once it commits.
 */
class PlanarSceneMounts {
  /**
   * The commit of a `mount` call while it runs: the removal of the shown
   * display sets and the mount of the new ones. A newer call does not stop it;
   * it waits for its end before it removes anything.
   */
  private commit?: Promise<void>;
  /** The newest `mount` call, also when a subclass starts its calls itself. */
  private newestCall?: object;
  /** A commit removes the shown display sets and mounts new ones. */
  private replacesDisplaySets = false;
  /** The shown display sets go now, before the first mount of a commit. */
  private removesDisplaySets = false;

  constructor(private readonly host: PlanarSceneMountsHost) {}

  /** Whether a commit runs, which holds the draws of a CPU path. */
  isCommitting(): boolean {
    return Boolean(this.commit);
  }

  /** Whether the old display sets go now and new ones take their place. */
  isReplacing(): boolean {
    return this.replacesDisplaySets;
  }

  /**
   * Whether the old display sets go one by one now. One that is left for a
   * moment, or a mask that is kept for the new source, shows nothing on its own.
   */
  isRemoving(): boolean {
    return this.removesDisplaySets;
  }

  /**
   * Mounts display sets as `setDisplaySets` does, then fires
   * DISPLAY_SETS_CHANGED. A call that a newer one stops, or that rejects, fires
   * nothing.
   *
   * The data of every entry is loaded before the shown display sets go, the
   * source first. An overlay of other images takes its own volume whatever the
   * path of the source (`drawsFromOwnVolume`). So an entry without data rejects
   * and leaves the shown scene as it was, as the legacy `setVolumes` did for a
   * volume that was not in the cache. A loaded volume that leaves the cache
   * before the shown display sets go rejects the call there too, as the cache
   * deletes its image data. The mount then takes that data, and that render
   * path decision when its inputs are the same, so a stack loads its first
   * image once. The newest call holds the draws of a CPU path from its start to
   * its end, also while the shown scene waits for the loads, and a commit holds
   * them while it runs. When both have ended, also when a call rejects, the
   * viewport draws once when a draw was asked for meanwhile.
   *
   * A newer call, or a `destroy`, stops an older one while the older one loads;
   * a pending `addDisplaySet` ends at its start. Once a call has loaded, its
   * commit (the removal of the shown display sets and the mounts) runs to its
   * end, and a newer call waits for it before it removes anything. So a
   * listener of an event of the commit, as NEW_IMAGE, that starts a call that
   * rejects leaves the complete new scene, and the commit fires
   * DISPLAY_SETS_CHANGED.
   *
   * @param signal - Aborts when a newer call starts or the viewport is
   * destroyed (`BaseViewport.getSetDisplaySetsSignal`).
   */
  async mount(entries: SceneEntry[], signal: AbortSignal): Promise<void> {
    const mounts = entries.map(({ displaySetId, options = {} }, index) => ({
      displaySetId,
      options: {
        ...options,
        role: options.role ?? (index === 0 ? 'source' : 'overlay'),
      },
    })) as SceneMount[];

    const call = (this.newestCall = {});
    const isStale = () => this.newestCall !== call || signal.aborted;

    this.host.drawHolds.startMount(call);

    try {
      // In this method and not in one of its own: a call without entries empties
      // the pane at once, and an await would let other work come between.
      const loaded: PlanarDataLoad[] = [];
      const sourceIndex = mounts.findIndex(
        ({ options }) => options.role === 'source'
      );

      for (const index of getSourceFirstOrder(mounts.length, sourceIndex)) {
        const { displaySetId, options } = mounts[index];
        const load = await this.host.loader
          .load(displaySetId, options, {
            descriptor: overlayDescriptor(
              displaySetId,
              entries[index].options ?? options,
              options.role
            ),
          })
          .catch((error) => {
            // Nobody waits for the data of a call that a newer one or a destroy
            // stopped, as when the study left the cache with its viewport.
            if (!isStale()) {
              throw error;
            }
          });

        if (!load || isStale()) {
          return;
        }

        loaded[index] = load;
      }

      if (this.commit) {
        await this.commit.catch(() => undefined);

        if (isStale()) {
          return;
        }
      }

      // The scene before stays until here.
      this.host.announceChange();

      if (isStale()) {
        return;
      }

      const removedIndex = loaded.findIndex(isRemovedVolume);

      if (removedIndex !== -1) {
        throw new Error(
          `[PlanarViewport] The volume of ${mounts[removedIndex].displaySetId} left the cache while setDisplaySets loaded`
        );
      }

      const commit = this.replaceDisplaySets(mounts, loaded);

      this.commit = commit;

      try {
        await commit;
      } finally {
        if (this.commit === commit) {
          this.commit = undefined;
        }
      }
    } finally {
      this.host.drawHolds.endMount(call);
    }

    this.host.announceDisplaySets(
      entries.map(({ displaySetId }) => displaySetId)
    );
  }

  /**
   * The commit of `mount`: removes the shown display sets and mounts the new
   * ones with the data that the call loaded, a stack with the best stage of its
   * image that came meanwhile (`mountDisplaySet`). A newer call does not stop
   * it.
   */
  private async replaceDisplaySets(
    mounts: SceneMount[],
    loaded: PlanarDataLoad[]
  ): Promise<void> {
    this.replacesDisplaySets = true;

    try {
      this.removeReplaceableData(mounts, loaded);

      for (const [index, { displaySetId, options }] of mounts.entries()) {
        await this.host.mountDisplaySet(displaySetId, options, loaded[index]);
      }
    } finally {
      this.replacesDisplaySets = false;
      this.host.onCommitEnd();
    }
  }

  /**
   * Tears down currently-mounted data ahead of a `setDisplaySets` replace, but
   * preserves externally-managed segmentation overlays when the source is being
   * re-set to the same display set on the same path.
   *
   * The segmentation display tool mounts labelmap overlays out-of-band (via
   * `addDisplaySet`), so a full teardown on every `setDisplaySets` would blank
   * a hydrated segmentation whenever the source is re-applied (e.g. when an
   * application re-runs its viewport-data sync). When the source changes (or no
   * source is being set), everything is removed so a stale segmentation cannot
   * leak across datasets. The path counts too: one display set is drawn from
   * its images or from its volume under the same id, and the labelmap of images
   * is drawn as images, that of a volume as a volume, so a source that
   * `setDisplaySets` mounts on the other path drops them as well (a move in
   * place, `ensureVolume`, keeps them). The overlays to keep are found before
   * any binding goes: the removal of the source makes the first binding left
   * the source, which would then no longer count as an overlay.
   */
  private removeReplaceableData(
    mounts: SceneMount[],
    loaded: PlanarDataLoad[]
  ): void {
    const { records } = this.host;
    const nextSourceIndex = Math.max(
      0,
      mounts.findIndex(({ options }) => options.role === 'source')
    );
    const nextSourceId = mounts[nextSourceIndex]?.displaySetId;
    const nextSourceRenderMode =
      loaded[nextSourceIndex]?.selectedPath.renderMode;
    const sourceDisplaySetId = this.host.getSourceDisplaySetId();
    const preserveSegmentationOverlays =
      nextSourceId !== undefined &&
      nextSourceId === sourceDisplaySetId &&
      nextSourceRenderMode !== undefined &&
      isVolumeRenderMode(nextSourceRenderMode) ===
        records.get(sourceDisplaySetId)?.onVolumePath;

    const displaySetIds = Array.from(this.host.getBindings().keys());
    const kept = new Set(
      preserveSegmentationOverlays
        ? displaySetIds.filter((displaySetId) =>
            records.isSegmentationOverlay(displaySetId)
          )
        : []
    );

    this.removesDisplaySets = true;

    try {
      for (const displaySetId of displaySetIds) {
        if (!kept.has(displaySetId)) {
          this.host.removeDisplaySet(displaySetId);
        }
      }
    } finally {
      this.removesDisplaySets = false;
    }
  }
}

export default PlanarSceneMounts;
