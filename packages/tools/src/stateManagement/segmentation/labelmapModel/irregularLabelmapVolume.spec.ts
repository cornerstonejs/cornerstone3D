import {
  cache,
  metaData,
  utilities,
  volumeLoader,
  type Types,
} from '@cornerstonejs/core';
import addSegmentations from '../addSegmentations';
import { getSegmentation } from '../getSegmentation';
import { removeAllSegmentations } from '../removeSegmentation';
import { resolveLabelmapForSegment } from './normalizeLabelmapSegmentationData';
import { labelAt, resolveLabelmapGrid } from './labelmapGrid';
import { getLabelmapLayerImageId } from './labelmapEditTransaction';
import { StackLabelmapImageReferences } from './stackLabelmapImageReferences';

const SIZE = 4;
const FRAME = 'irregular-frame';
// The specification's frames: 0, 1, 3 and 4 mm, with no frame at 2 mm.
const SPEC_DEPTHS = [0, 1, 3, 4];
// A longer run after the gap moves the even grid by more than half a step.
const LONG_DEPTHS = [0, 1, 3, 4, 5, 6, 7, 8, 9];

const sourceId = (z: number) => `irregularSource:${z}`;
const otherId = (z: number) => `irregularOther:${z}`;

function provider(type: string, imageId: string) {
  const [scheme, depth] = imageId.split(':');
  if (scheme !== 'irregularSource' && scheme !== 'irregularOther') return;
  if (type === 'imagePlaneModule') {
    return {
      imagePositionPatient: [0, 0, Number(depth)],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      pixelSpacing: [1, 1],
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      rows: SIZE,
      columns: SIZE,
      frameOfReferenceUID: FRAME,
    };
  }
  if (type === 'generalSeriesModule') {
    return { modality: 'CT', seriesInstanceUID: scheme };
  }
  if (type === 'imagePixelModule') {
    return {
      bitsAllocated: 16,
      bitsStored: 16,
      highBit: 15,
      pixelRepresentation: 1,
      photometricInterpretation: 'MONOCHROME2',
      samplesPerPixel: 1,
    };
  }
}

/** A labelmap volume derived from the explicit reconstruction of a series,
 * as `createAndCacheDerivedLabelmapVolume` makes it for an application. */
function labelmapVolumeOf(depths: number[]) {
  const sources = depths.map(sourceId);
  const reconstruction = volumeLoader.createAndCacheVolumeFromImagesSync(
    'irregular-reconstruction',
    sources
  );
  const mask = volumeLoader.createAndCacheDerivedLabelmapVolume(
    reconstruction.volumeId,
    { volumeId: 'irregular-mask' }
  );
  addSegmentations([
    {
      segmentationId: 'gap',
      segments: { 1: {} },
      representation: {
        type: 'Labelmap' as never,
        data: { volumeId: mask.volumeId },
      },
    },
  ]);
  const segmentation = getSegmentation('gap');
  return {
    sources,
    reconstruction,
    mask,
    segmentation,
    layer: resolveLabelmapForSegment(segmentation, 1),
  };
}

/**
 * A pane that draws the series from its images: its world is the patient's.
 * With `volumeId` the cache holds the volume of its images, which the pane
 * then names (`getVolumeId`), though it still draws the images.
 */
function acquisitionPane(imageId: string, volumeId?: string) {
  return {
    id: 'acquisition',
    getFrameOfReferenceUID: () => FRAME,
    getCurrentImageId: () => imageId,
    getCurrentMode: () => 'stack',
    getVolumeId: () => volumeId,
    getVolumeIds: () => (volumeId ? [volumeId] : []),
    getDisplaySetIdForVolumeId: (id: string) =>
      id === volumeId ? 'acquisition' : undefined,
    getViewReference: () => ({ viewPlaneNormal: [0, 0, 1] }),
  } as unknown as Types.IViewport;
}

/** A pane that draws a mounted volume: its world is the sampling grid of that volume. */
function volumePane(volumeId: string) {
  return {
    id: 'reformat',
    getFrameOfReferenceUID: () => FRAME,
    getCurrentImageId: () => undefined,
    getCurrentMode: () => 'volume',
    getVolumeId: () => volumeId,
    getVolumeIds: () => [volumeId],
    getDisplaySetIdForVolumeId: (id: string) =>
      id === volumeId ? 'reformat' : undefined,
    getViewReference: () => ({ viewPlaneNormal: [1, 0, 0] }),
  } as unknown as Types.IViewport;
}

/** The source images whose frames hold a label, as an export reads them. */
function labelledSources(mask: Types.IImageVolume) {
  return mask.imageIds.flatMap((imageId, k) =>
    cache.getImage(imageId).voxelManager.getAtIJK(1, 1, 0)
      ? [mask.referencedImageIds[k]]
      : []
  );
}

/** Writes one label at a world point through the grid that the brush gets. */
function paint(
  layerGrid: ReturnType<typeof resolveLabelmapGrid>,
  world: Types.Point3
) {
  const [i, j, k] = utilities
    .transformWorldToIndex(layerGrid.imageData, world)
    .map(Math.round);
  layerGrid.voxelManager.setAtIJK(i, j, k, 1);
}

describe('a labelmap volume over images that are not one regular grid', () => {
  beforeEach(() => metaData.addProvider(provider, 10000));
  afterEach(() => {
    removeAllSegmentations();
    metaData.removeProvider(provider);
    cache.purgeCache();
  });

  it('is made on an even step that does not hold the frames at their positions', () => {
    const { reconstruction, mask, sources } = labelmapVolumeOf(LONG_DEPTHS);
    expect(utilities.isRegularVolumeGrid(sources)).toBe(false);
    expect(reconstruction.spacing[2]).toBeCloseTo(9 / 8, 6);
    expect(mask.referencedImageIds).toEqual(sources);
    // The frame of the 3 mm image sits at index 2, which the grid puts at 2.25 mm.
    expect(mask.imageData.indexToWorld([0, 0, 2])[2]).toBeCloseTo(2.25, 6);
  });

  it.each([
    ['the specification', SPEC_DEPTHS],
    ['a longer run after the gap', LONG_DEPTHS],
  ])(
    'in %s, painting at 3 mm in the acquisition plane changes the 3 mm frame',
    (_, depths) => {
      const { mask, segmentation, layer } = labelmapVolumeOf(depths);
      const pane = acquisitionPane(sourceId(3));
      const grid = resolveLabelmapGrid(segmentation, layer, pane);
      expect(grid).toBeDefined();
      paint(grid, [1, 1, 3]);
      expect(labelledSources(mask)).toEqual([sourceId(3)]);
      expect(labelAt(grid, [1, 1, 3])).toBe(1);
    }
  );

  it.each([
    ['the specification', SPEC_DEPTHS],
    ['a longer run after the gap', LONG_DEPTHS],
  ])(
    'in %s, a pane that draws the images and names their cached reconstruction still changes the frame of the image on display',
    (_, depths) => {
      const { mask, reconstruction, segmentation, layer } =
        labelmapVolumeOf(depths);
      const pane = acquisitionPane(sourceId(3), reconstruction.volumeId);
      const grid = resolveLabelmapGrid(segmentation, layer, pane);
      expect(grid?.volume).not.toBe(mask);
      paint(grid, [1, 1, 3]);
      expect(labelledSources(mask)).toEqual([sourceId(3)]);
    }
  );

  it.each([
    ['the specification', SPEC_DEPTHS],
    ['a longer run after the gap', LONG_DEPTHS],
  ])(
    'in %s, a pane of another series at the 2 mm gap gets no destination',
    (_, depths) => {
      const { mask, segmentation, layer } = labelmapVolumeOf(depths);
      const pane = acquisitionPane(otherId(2));
      expect(resolveLabelmapGrid(segmentation, layer, pane)).toBeUndefined();
      expect(labelledSources(mask)).toEqual([]);
    }
  );

  it('keeps its grid in a pane of the reconstruction it was made from', () => {
    const { mask, reconstruction, segmentation, layer } =
      labelmapVolumeOf(LONG_DEPTHS);
    const pane = volumePane(reconstruction.volumeId);
    const grid = resolveLabelmapGrid(segmentation, layer, pane);
    expect(grid?.volume).toBe(mask);
    // Slice 2 of the reformat draws the 3 mm image, so it edits that frame.
    const world = reconstruction.imageData.indexToWorld([1, 1, 2]);
    paint(grid, world as Types.Point3);
    expect(labelledSources(mask)).toEqual([sourceId(3)]);
  });

  it('gets no destination in a pane of another volume', () => {
    const { segmentation, layer } = labelmapVolumeOf(LONG_DEPTHS);
    const other = volumeLoader.createAndCacheVolumeFromImagesSync(
      'irregular-other',
      [0, 1, 2, 3].map(otherId)
    );
    const pane = volumePane(other.volumeId);
    expect(resolveLabelmapGrid(segmentation, layer, pane)).toBeUndefined();
  });

  it('pairs each frame with its own image for display and for a brush sphere', () => {
    const { mask, sources, layer } = labelmapVolumeOf(LONG_DEPTHS);
    const references = new StackLabelmapImageReferences(sources, [layer]);
    expect(references.isMadeOnStack()).toBe(true);
    sources.forEach((source, k) =>
      expect(
        references.getLabelmapImageIds(source, acquisitionPane(source))
      ).toEqual([mask.imageIds[k]])
    );
    expect(getLabelmapLayerImageId(layer, { imageId: sourceId(4) })).toBe(
      mask.imageIds[sources.indexOf(sourceId(4))]
    );
  });

  it('keeps the grid of a regular series and of a grid without references', () => {
    const regular = labelmapVolumeOf([0, 1, 2, 3]);
    const pane = acquisitionPane(sourceId(2));
    expect(
      resolveLabelmapGrid(regular.segmentation, regular.layer, pane)?.volume
    ).toBe(regular.mask);
    removeAllSegmentations();
    const local = volumeLoader.createLocalLabelmapVolume(
      {
        metadata: {} as Types.Metadata,
        dimensions: [SIZE, SIZE, 3],
        spacing: [1, 1, 1.5],
        origin: [0, 0, 0],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      },
      'irregular-local-grid'
    );
    addSegmentations([
      {
        segmentationId: 'grid',
        segments: { 1: {} },
        representation: {
          type: 'Labelmap' as never,
          data: { volumeId: local.volumeId },
        },
      },
    ]);
    const segmentation = getSegmentation('grid');
    const layer = resolveLabelmapForSegment(segmentation, 1);
    expect(resolveLabelmapGrid(segmentation, layer, pane)?.volume).toBe(local);
  });
});
