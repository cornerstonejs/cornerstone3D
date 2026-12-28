import type { ViewReference } from '../../../types';
import { coreLog } from '../../../utilities/logger';
import type PlanarMountRecords from './PlanarMountRecords';
import { defaultPlanarRenderPathDecisionService } from './PlanarRenderPathDecisionService';
import type { PlanarScene } from './planarScene';
import type { PlanarViewState } from './PlanarViewportTypes';

const log = coreLog.getLogger('RenderingEngine', 'PlanarViewport');

/**
 * What a display set that moves from the frame path to the volume path keeps of
 * the request that moves it.
 */
export type PlanarVolumeMove = {
  /**
   * The orientation of the view state before the request gave it another one,
   * which a move that fails puts back.
   */
  orientationBefore?: PlanarViewState['orientation'];
  /** The view reference of another plane that the view goes to once moved. */
  viewReference?: ViewReference;
};

export type PlanarVolumeMovesHost = Pick<
  PlanarScene,
  'getBindings' | 'isDestroyed'
> & {
  viewportId: string;
  records: PlanarMountRecords;
};

/**
 * The display sets of a planar viewport that are drawn from their images and
 * were asked for something that only the volume of the images draws, as another
 * plane or a slab. A request waits here until a remount pass has moved the
 * display set or failed. The class says who can move; it moves nobody.
 */
class PlanarVolumeMoves {
  private readonly moves = new Map<string, PlanarVolumeMove>();
  /** Set when a request waits for a pass to start. */
  private passIsDue = false;
  /**
   * The mounted display sets that the viewport warned of once: their images
   * form no regular grid, so they stay on the frame path.
   */
  private readonly warnedOfNoVolume = new Set<string>();

  constructor(private readonly host: PlanarVolumeMovesHost) {}

  /** Whether a display set waits for a pass that moves it. */
  has(displaySetId: string): boolean {
    return this.moves.has(displaySetId);
  }

  /** Whether no display set waits for a pass that moves it. */
  isEmpty(): boolean {
    return this.moves.size === 0;
  }

  /** Whether a request waits for a pass to start. */
  needsPass(): boolean {
    return this.passIsDue;
  }

  /** The caller starts a pass, or drops the request that asked for one. */
  clearDuePass(): void {
    this.passIsDue = false;
  }

  /**
   * Whether a mounted display set can be drawn from the volume of its images:
   * it is on the volume path, or its images can move there
   * (`PlanarRenderPathDecisionService.canMoveToVolumePath`), as a turn to
   * another plane moves them. Asks nothing and warns of nothing.
   */
  canMove(displaySetId: string | undefined): boolean {
    const mounted = this.host.records.get(displaySetId);

    return (
      !!mounted &&
      this.host.getBindings().has(displaySetId) &&
      (mounted.onVolumePath ||
        defaultPlanarRenderPathDecisionService.canMoveToVolumePath(
          mounted.descriptor,
          {
            volumeId: mounted.requestedVolumeId,
            role: this.host.getBindings().get(displaySetId).role,
          }
        ))
    );
  }

  /**
   * Asks for the move of a mounted display set from the frame path to the
   * volume path, which the next remount pass makes. Gives true for a display
   * set that is on the volume path already. Gives false, with one warning for
   * each mount, for a display set that is not mounted or whose images cannot
   * move (`canMove`).
   */
  request(displaySetId: string, move: PlanarVolumeMove = {}): boolean {
    const mounted = this.host.records.get(displaySetId);

    if (
      this.host.isDestroyed() ||
      !mounted ||
      !this.host.getBindings().has(displaySetId)
    ) {
      return false;
    }

    if (mounted.onVolumePath) {
      return true;
    }

    if (!this.canMove(displaySetId)) {
      if (!this.warnedOfNoVolume.has(displaySetId)) {
        this.warnedOfNoVolume.add(displaySetId);
        log.warn(
          `[PlanarViewport] The images of the display set "${displaySetId}" form no regular grid (one series of one size and orientation, with even spacing and a consistent step between slice origins). Viewport ${this.host.viewportId} keeps the acquired images without reconstruction or slabs.`
        );
      }

      return false;
    }

    const pending = this.moves.get(displaySetId);

    this.moves.set(displaySetId, {
      ...move,
      ...pending,
      viewReference: move.viewReference ?? pending?.viewReference,
    });
    this.passIsDue = this.passIsDue || !pending;

    return true;
  }

  /** Ends the request of a display set and gives it, when there is one. */
  take(displaySetId: string): PlanarVolumeMove | undefined {
    const move = this.moves.get(displaySetId);

    this.moves.delete(displaySetId);

    return move;
  }

  /** Forgets a display set that is mounted again or gone. */
  forget(displaySetId: string): void {
    this.moves.delete(displaySetId);
    this.warnedOfNoVolume.delete(displaySetId);
  }
}

export default PlanarVolumeMoves;
