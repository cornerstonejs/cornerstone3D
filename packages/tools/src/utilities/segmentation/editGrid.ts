import { cache, metaData, utilities, type Types } from '@cornerstonejs/core';
import { getLabelmaps } from '../../stateManagement/segmentation/labelmapModel';
import {
  getDynamicLabelmapDimensionGroup,
  isDynamicLabelmapVolume,
} from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import {
  awaitsPhases,
  labelmapFrameGroup,
} from '../../stateManagement/segmentation/labelmapModel/labelmapFrames';
import { forEachLabelmapImageReference } from '../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { sliceOfImage } from '../../stateManagement/segmentation/labelmapModel/mergedLabelmap';
import type { LabelmapLayer } from '../../types/LabelmapTypes';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import {
  matchesGrid,
  type ImageGrid,
  type Marks,
  type SegmentGrid,
  type VoxelGrid,
} from './editRegions';
import { volumeOfLayer } from './getOrCreateSegmentationVolume';
import { imagesOfLayer, LabelmapFrame } from './labelmapFrame';

/** The voxels that an input is about, and where the mask has them. */
export type EditRegion = {
  dimensions: Types.Point3;
  /** Missing for images that are not one regular grid. */
  geometry?: VoxelGrid;
  /** The source image of each slice. This phase can miss one. */
  imageIds: readonly (string | undefined)[];
  slices: readonly { frame: LabelmapFrame; slice: number }[];
  /** The time point of a 4D mask. */
  group?: number;
};

/** The time point of an edit is not known. */
export class UnknownTimePoint extends Error {}

type Options = {
  viewport?: Types.IViewport;
  dimensionGroupNumber?: number;
};

type LayerImages = {
  layer: LabelmapLayer;
  /** Source image to mask images, in the order of the layer. */
  bySource: Map<string, string[]>;
};

function imagesBySource(layer: LabelmapLayer) {
  const bySource = new Map<string, string[]>();
  const images = imagesOfLayer(layer);
  if (images)
    forEachLabelmapImageReference(images, (source, imageId) => {
      const known = bySource.get(source);
      if (known) known.push(imageId);
      else bySource.set(source, [imageId]);
    });
  return bySource;
}

/**
 * Finds the voxels of inputs in a mask. The mask can keep its segments on
 * several layers: one for some slices only, one with several images for a slice,
 * and one of its own for an overlapping segment. The widest layer gives the
 * grid, and a frame pairs the others with it by source image.
 */
export class EditGrids {
  private readonly layers: readonly LayerImages[];
  private readonly frames = new Map<string, LabelmapFrame>();

  constructor(
    private readonly mask: Segmentation,
    /** The layers of the targets come first among equals. */
    own: readonly string[],
    private readonly options: Options
  ) {
    const rank = ({ labelmapId }: LabelmapLayer) => {
      const place = own.indexOf(labelmapId);
      return place < 0 ? own.length : place;
    };
    this.layers = getLabelmaps(mask)
      .map((layer) => ({ layer, bySource: imagesBySource(layer) }))
      .sort(
        (a, b) =>
          b.bySource.size - a.bySource.size || rank(a.layer) - rank(b.layer)
      );
  }

  /** The voxels of a finished input. Throws when they are not the ones of the
   * mask, or when nobody can tell which ones are meant. */
  find(grid: SegmentGrid): EditRegion {
    if (isImageGrid(grid)) return this.ofImages(grid.imageIds);
    const single = grid?.dimensions?.[2] === 1 && this.imageAt(grid);
    if (single) return this.ofImages([single]);
    for (const { layer } of this.layers) {
      const volume = volumeOfLayer(this.mask, layer);
      if (volume && matchesGrid(grid, geometryOf(volume)))
        return this.ofVolume(layer, volume);
    }
    throw new RangeError(
      'The region must use the voxel grid of the segmentation. Name the images with grid.imageIds when they are not one regular grid'
    );
  }

  /** Every voxel of the mask at this time point, for a calculation. */
  whole(): EditRegion | undefined {
    for (const { layer, bySource } of this.layers) {
      const volume =
        bySource.size === 1 ? undefined : volumeOfLayer(this.mask, layer);
      if (volume) return this.ofVolume(layer, volume);
      if (bySource.size) return this.ofImages(this.shownOf(layer, bySource));
    }
    const [first] = this.layers;
    const volume = first && volumeOfLayer(this.mask, first.layer);
    return volume && this.ofVolume(first.layer, volume);
  }

  private ofVolume(layer: LabelmapLayer, volume: Types.IImageVolume) {
    const { viewport, dimensionGroupNumber } = this.options;
    const dynamic = isDynamicLabelmapVolume(volume);
    // The playback of another pane says nothing about this edit.
    const known = !!viewport || dimensionGroupNumber !== undefined;
    const phase =
      dynamic && known
        ? getDynamicLabelmapDimensionGroup(
            volume,
            dimensionGroupNumber ?? viewport
          )
        : undefined;
    if (dynamic ? !phase : dimensionGroupNumber !== undefined)
      throw new UnknownTimePoint();
    return this.region(layer, volume, phase);
  }

  /** The time point that the action is about. */
  private groupFor(layer: LabelmapLayer): number | undefined {
    const { viewport, dimensionGroupNumber } = this.options;
    if (dimensionGroupNumber !== undefined || !viewport)
      return dimensionGroupNumber;
    const { getCurrentImageId } = viewport as Types.IViewport & {
      getCurrentImageId?(): string;
    };
    return (
      labelmapFrameGroup(layer, getCurrentImageId?.call(viewport)) ??
      getDynamicLabelmapDimensionGroup(
        volumeOfLayer(this.mask, layer),
        viewport
      )?.dimensionGroupNumber
    );
  }

  private region(
    { labelmapId }: LabelmapLayer,
    volume: Types.IImageVolume,
    phase: ReturnType<typeof getDynamicLabelmapDimensionGroup>
  ): EditRegion {
    const { viewport } = this.options;
    const frame = this.frame(
      volume.volumeId,
      () =>
        new LabelmapFrame(
          this.mask,
          labelmapId,
          (phase?.voxelManager ??
            volume.voxelManager) as Types.IVoxelManager<number>,
          { volume, viewport },
          phase?.dimensionGroupNumber
        )
    );
    return regionOf(frame);
  }

  private frame(key: string, make: () => LabelmapFrame) {
    let frame = this.frames.get(key);
    if (!frame) this.frames.set(key, (frame = make()));
    return frame;
  }

  /** The images of the time point, when the mask is 4D. */
  private shownOf(layer: LabelmapLayer, bySource: LayerImages['bySource']) {
    const sources = [...bySource.keys()];
    const groups = sources.map((source) => labelmapFrameGroup(layer, source));
    if (!groups.some(Boolean)) return sources;
    const group = this.groupFor(layer);
    const shown = sources.filter((_, n) => group && groups[n] === group);
    if (!shown.length) throw new UnknownTimePoint();
    return shown;
  }

  private ofImages(ids: ArrayLike<string>): EditRegion {
    const found = Array.from(ids, (id) => this.imageOf(id));
    if (!found.length) throw new RangeError('A grid needs at least one image');
    if (new Set(found.map(({ source }) => source)).size !== found.length)
      throw new RangeError('A grid can name an image only once');
    const [{ group }] = found;
    if (found.some((item) => item.group !== group))
      throw new RangeError('The images of a grid belong to one time point');
    const { dimensionGroupNumber } = this.options;
    if (
      (dimensionGroupNumber !== undefined && dimensionGroupNumber !== group) ||
      // The headers that tell the phases of these images have not arrived.
      (found.length > 1 && awaitsPhases(found[0].layer))
    )
      throw new UnknownTimePoint();

    const slices = this.inVolume(found) ?? found.map((item) => this.at(item));
    const [{ frame }] = slices;
    if (
      slices.some(
        (item) =>
          item.frame.width !== frame.width || item.frame.size !== frame.size
      )
    )
      throw new RangeError('The images of a grid need the same dimensions');
    return {
      dimensions: [frame.width, frame.size / frame.width, slices.length],
      geometry: found.length === 1 ? planeOf(found[0].imageId) : undefined,
      imageIds: found.map(({ source }) => source),
      slices,
      group,
    };
  }

  /** The mask image of a source image, on the widest layer that has one. */
  private imageOf(id: string) {
    for (const { layer, bySource } of this.layers) {
      let source = bySource.has(id) ? id : undefined;
      // The images of a mask volume name the same slices.
      if (!source)
        for (const [reference, imageIds] of bySource)
          if (imageIds.includes(id)) source = reference;
      if (!source) continue;
      const [imageId] = bySource.get(source);
      return {
        layer,
        source,
        imageId,
        group: labelmapFrameGroup(layer, source),
      };
    }
    throw new RangeError(`The segmentation has no mask image for ${id}`);
  }

  /** Several images are cheaper as slices of a volume. */
  private inVolume(found: ReturnType<EditGrids['imageOf']>[]) {
    const [{ layer, group }] = found;
    if (found.length < 2 || found.some((item) => item.layer !== layer)) return;
    const volume = volumeOfLayer(this.mask, layer);
    if (!volume) return;
    const phase = getDynamicLabelmapDimensionGroup(volume, group);
    const imageIds = phase?.imageIds ?? volume.imageIds ?? [];
    const slices = found.map(({ imageId }) => sliceOfImage(imageIds, imageId));
    if (slices.includes(-1)) return;
    const [{ frame }] = this.region(layer, volume, phase).slices;
    return slices.map((slice) => ({ frame, slice }));
  }

  private at({ layer, imageId, group }: ReturnType<EditGrids['imageOf']>) {
    const frame = this.frame(
      imageId,
      () =>
        new LabelmapFrame(
          this.mask,
          layer.labelmapId,
          cache.getImage(imageId)?.voxelManager as Types.IVoxelManager<number>,
          { imageId, viewport: this.options.viewport },
          group
        )
    );
    return { frame, slice: 0 };
  }

  /** The source image on a plane. Several can lie on it, one for each phase. */
  private imageAt(grid: VoxelGrid): string | undefined {
    const sources = new Map<string, LabelmapLayer>();
    for (const { layer, bySource } of this.layers)
      for (const [source, [imageId]] of bySource)
        if (!sources.has(source) && samePlane(grid, planeOf(imageId)))
          sources.set(source, layer);
    if (sources.size < 2) return sources.keys().next().value;
    const matches = [...sources].filter(([source, layer]) => {
      const group = labelmapFrameGroup(layer, source);
      return !!group && group === this.groupFor(layer);
    });
    if (matches.length !== 1) throw new UnknownTimePoint();
    return matches[0][0];
  }
}

/** All of the voxels of one frame. */
export function regionOf(frame: LabelmapFrame): EditRegion {
  const { volume, depth, width, size, group } = frame;
  const slices = Array.from({ length: depth }, (_, slice) => ({
    frame,
    slice,
  }));
  return {
    dimensions: [width, size / width, depth],
    geometry: volume && !frame.singleImage ? geometryOf(volume) : undefined,
    imageIds: slices.map(({ slice }) => frame.sourceAt(slice)),
    slices,
    group,
  };
}

export const isImageGrid = (grid: SegmentGrid): grid is ImageGrid =>
  !!grid && !('origin' in grid) && Array.isArray(grid.imageIds);

function geometryOf({
  dimensions,
  origin,
  spacing,
  direction,
  metadata,
}: Types.IImageVolume): VoxelGrid {
  return {
    dimensions: [...dimensions],
    origin: [...origin],
    spacing: [...spacing],
    direction: Array.from(direction) as Types.Mat3,
    FrameOfReferenceUID: metadata?.FrameOfReferenceUID,
  };
}

/** The grid of one image. Undefined for one without a place in the patient. */
function planeOf(imageId: string): VoxelGrid | undefined {
  const plane = metaData.get('imagePlaneModule', imageId);
  if (!plane?.imagePositionPatient || !plane.imageOrientationPatient) return;
  const { dimensions, origin, direction, spacing } =
    utilities.getImageDataMetadata(cache.getImage(imageId));
  return {
    dimensions: [dimensions[0], dimensions[1], 1],
    origin: [...origin] as Types.Point3,
    spacing: [spacing[0], spacing[1], 1],
    direction: Array.from(direction) as Types.Mat3,
    FrameOfReferenceUID: plane.frameOfReferenceUID,
  };
}

/** One image has no spacing across its plane. */
const samePlane = (grid: VoxelGrid, plane?: VoxelGrid) =>
  !!plane &&
  matchesGrid(
    { ...grid, spacing: [grid.spacing?.[0], grid.spacing?.[1], 1] },
    plane
  );

/** The marks of an input in one frame. `slices` of the input can lie in several
 * frames, or in another order. */
export function marksIn(
  frame: LabelmapFrame,
  { slices }: EditRegion,
  marks: Marks
): Marks | undefined {
  const from = new Map<number, number>();
  slices.forEach((item, k) => {
    if (item.frame === frame) from.set(item.slice, k);
  });
  if (from.size === frame.depth && slices.every(({ slice }, k) => slice === k))
    return marks;
  const marked = [...from].filter(
    ([, k]) => !marks.slices || marks.slices.has(k)
  );
  if (!marked.length) return;
  return {
    slices: new Set(marked.map(([slice]) => slice)),
    visit: (slice, pen) => marks.visit(from.get(slice), pen),
  };
}
