import { OrientationAxis } from '../../../enums';
import type { Point3 } from '../../../types';
import type { PlanarDataBinding } from './PlanarMountedData';
import type PlanarMountRecords from './PlanarMountRecords';
import { resolvePlanarOrientation } from './planarOrientationVectors';
import { defaultPlanarRenderPathDecisionService } from './PlanarRenderPathDecisionService';
import type {
  PlanarMountOptions,
  PlanarOrientation,
  PlanarViewState,
} from './PlanarViewportTypes';
import type PlanarVolumeMoves from './PlanarVolumeMoves';

export type PlanarOrientationsHost = {
  bindings: ReadonlyMap<string, PlanarDataBinding>;
  records: PlanarMountRecords;
  volumeMoves: PlanarVolumeMoves;
  /** The orientation of the viewport options. */
  getDefaultOrientation(): PlanarOrientation | undefined;
  getSourceDisplaySetId(): string | undefined;
  /** The images of the source, in the dimension group on display. */
  getImageIds(): string[];
  /** The orientation of the view state. */
  getOrientation(): PlanarViewState['orientation'];
  /** The normal of the view on display. */
  getViewPlaneNormal(): Point3 | undefined;
};

/**
 * Answers which orientation the view state of a planar viewport gets, at a
 * mount, for a request and at a reset, and which orientations a display set
 * can show. It keeps nothing. An orientation that only the volume of the
 * images shows asks for the move of the source to that volume.
 */
class PlanarOrientations {
  constructor(private readonly host: PlanarOrientationsHost) {}

  /**
   * The orientation that the data set options or the viewport options ask
   * for, or the acquisition plane, by the one rule of
   * `resolvePlanarOrientation`.
   * With the images of the data, a reformat name becomes their view vectors.
   */
  resolveRequested(
    orientation?: PlanarMountOptions['orientation'],
    imageIds?: string[]
  ): PlanarViewState['orientation'] {
    return resolvePlanarOrientation(
      (orientation ?? this.host.getDefaultOrientation()) ||
        OrientationAxis.ACQUISITION,
      imageIds
    );
  }

  /**
   * The orientation of the view state after `setViewState` or
   * `setOrientation` gave one: the orientation by the rule of
   * `resolvePlanarOrientation`, with the view on display for REFORMAT. For a
   * source that is drawn from its images, an orientation that is not the plane
   * of those images (`showsPlaneOfImages`) asks for the move of the source to
   * the volume (`PlanarVolumeMoves.request`), which the caller starts; when the
   * images cannot move, the state keeps the orientation that it has.
   */
  resolveNext(
    orientation: PlanarOrientation | undefined
  ): PlanarViewState['orientation'] {
    const sourceDisplaySetId = this.host.getSourceDisplaySetId();
    const resolved = resolvePlanarOrientation(
      orientation,
      this.host.getImageIds(),
      this.host.getViewPlaneNormal()
    );
    const mounted = this.host.records.get(sourceDisplaySetId);

    if (
      !mounted ||
      mounted.onVolumePath ||
      !this.host.bindings.has(sourceDisplaySetId) ||
      defaultPlanarRenderPathDecisionService.showsPlaneOfImages(
        mounted.descriptor,
        resolved
      )
    ) {
      return resolved;
    }

    const orientationBefore = this.host.getOrientation();

    return this.host.volumeMoves.request(sourceDisplaySetId, {
      orientationBefore,
    })
      ? resolved
      : orientationBefore;
  }

  /**
   * The orientation that `resetViewState` goes back to: the orientation of
   * the viewport options, by the rule of `resolveRequested`. For a
   * source that draws its images and whose viewport options name another
   * plane than that of the images, it is ACQUISITION: a reset shows the
   * images as their mount showed them and asks for no volume.
   */
  getReset(): PlanarViewState['orientation'] {
    const orientation = this.resolveRequested(
      undefined,
      this.host.getImageIds()
    );
    const mounted = this.host.records.get(this.host.getSourceDisplaySetId());

    return mounted &&
      !mounted.onVolumePath &&
      !defaultPlanarRenderPathDecisionService.showsPlaneOfImages(
        mounted.descriptor,
        orientation
      )
      ? OrientationAxis.ACQUISITION
      : orientation;
  }

  /** See `PlanarViewport.canRenderOrientation`. */
  canRender(
    displaySetId: string | undefined,
    orientation: PlanarOrientation
  ): boolean {
    const dataSet = displaySetId
      ? this.host.records.getDescriptor(displaySetId)
      : undefined;

    if (!dataSet) {
      return false;
    }

    try {
      return this.canShow(
        displaySetId,
        resolvePlanarOrientation(
          orientation,
          dataSet.imageIds,
          this.host.getViewPlaneNormal()
        )
      );
    } catch {
      return false;
    }
  }

  /**
   * Whether a display set can show an orientation. A display set on the
   * volume path shows every orientation that its data can render. A display
   * set that is drawn from its images shows the plane of its images, and any
   * other orientation when its images can move to the volume
   * (`PlanarVolumeMoves.canMove`). A display set that is not mounted answers
   * for a mount with that orientation.
   */
  private canShow(
    displaySetId: string,
    orientation: PlanarViewState['orientation']
  ): boolean {
    const dataSet = this.host.records.getDescriptor(displaySetId);
    const mounted = this.host.records.get(displaySetId);

    if (
      !mounted ||
      !this.host.bindings.get(displaySetId) ||
      mounted.onVolumePath
    ) {
      return defaultPlanarRenderPathDecisionService.canRender(dataSet, {
        orientation,
        volumeId: mounted?.options.volumeId,
        preferVolumePath: mounted?.onVolumePath,
      });
    }

    return (
      defaultPlanarRenderPathDecisionService.showsPlaneOfImages(
        dataSet,
        orientation
      ) || this.host.volumeMoves.canMove(displaySetId)
    );
  }
}

export default PlanarOrientations;
