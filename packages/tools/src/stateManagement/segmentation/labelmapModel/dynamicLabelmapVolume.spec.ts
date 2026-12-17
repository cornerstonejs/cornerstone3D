import { getPreview } from '../index';
import { draftFor, renderImage } from '../../../display/draft';
import { context, resetDisplay } from '../../../display';
import {
  cache,
  displaySetRegistry,
  eventTarget,
  imageLoader,
  metaData,
  utilities,
} from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import {
  createDynamicLabelmapVolume,
  getDynamicLabelmapDimensionGroup,
  isDynamicLabelmapImageCovered,
  syncDynamicLabelmapVolume,
} from './dynamicLabelmapVolume';
import { getOrCreateDynamicLabelmapVolume } from './labelmapLayerStore';
import { computeStackLabelmapFromVolume } from '../helpers/computeStackLabelmapFromVolume';
import { createLabelmapMemo } from '../../../utilities/segmentation/createLabelmapMemo';
import type { LabelmapMemo } from '../../../utilities/segmentation/createLabelmapMemo';
import addSegmentations from '../addSegmentations';
import { copySegment } from '../copySegment';
import { removeSegment } from '../removeSegment';
import { getSegmentation } from '../getSegmentation';
import { removeAllSegmentations } from '../removeSegmentation';
import * as rendering from '../SegmentationRenderingEngine';
import onSegmentationDataModified from '../../../eventListeners/segmentation/segmentationDataModifiedEventListener';
import { triggerSegmentationDataModified } from '../events/triggerSegmentationDataModified';
import dynamicVolumeDimensionGroupChangedListener from '../../../eventListeners/segmentation/dynamicVolumeDimensionGroupChangedListener';
import { Events } from '../../../enums';
import type { Segmentation } from '../../../types/SegmentationStateTypes';

const DIMENSION_GROUPS = 2;
// Unsorted on purpose: the volume sorts each dimension group by position.
const POSITIONS = [2, 0, 1];

const ids = (prefix: string, dimensionGroups = DIMENSION_GROUPS) =>
  Array.from({ length: dimensionGroups }, (_, t) =>
    POSITIONS.map((z) => `${prefix}:${t}:${z}`)
  ).flat();

function provider(type: string, imageId: string) {
  const [prefix, t, z] = imageId.split(':');

  if (type === 'imagePlaneModule') {
    return {
      imagePositionPatient: [0, 0, Number(z)],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      pixelSpacing: [1, 1],
      rows: 2,
      columns: 2,
      frameOfReferenceUID: 'for',
    };
  }
  if (type === 'imagePixelModule') {
    return {
      bitsAllocated: 8,
      bitsStored: 8,
      highBit: 7,
      pixelRepresentation: 0,
      photometricInterpretation: 'MONOCHROME2',
      samplesPerPixel: 1,
    };
  }
  if (type === 'generalSeriesModule') {
    return { modality: 'SEG', seriesInstanceUID: 'series' };
  }
  if (type === 'TemporalPositionIdentifier' && prefix.startsWith('ref')) {
    return Number(t) + 1;
  }
}

/** The part of a dynamic image volume that the sync reads. */
const imageVolumeAt = (dimensionGroup: number) =>
  ({
    getCurrentDimensionGroupImageIds: () =>
      POSITIONS.map((z) => `ref:${dimensionGroup}:${z}`),
  }) as unknown as Types.IImageVolume;

/** Caches one 2x2 labelmap image for each referenced image. */
function cacheLabelmapImages(dimensionGroups = DIMENSION_GROUPS) {
  ids('lm', dimensionGroups).forEach((imageId, i) =>
    imageLoader.createAndCacheLocalImage(imageId, {
      dimensions: [2, 2],
      spacing: [1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      scalarData: new Uint8Array(4),
      referencedImageId: ids('ref', dimensionGroups)[i],
    })
  );
}

const pixel = (imageId: string) =>
  cache.getImage(imageId).voxelManager.getAtIndex(0);

describe('dynamic labelmap volume', () => {
  beforeEach(() => metaData.addProvider(provider, 10000));
  afterEach(() => {
    removeAllSegmentations();
    metaData.removeProvider(provider);
    cache.purgeCache();
  });

  it('is one volume of one dimension group that follows the image volume', () => {
    const volume = createDynamicLabelmapVolume('labelmap-4d', {
      storageKind: 'stack',
      labelmapId: 'labelmap',
      imageIds: ids('lm'),
      referencedImageIds: ids('ref'),
    });

    expect(cache.getVolume('labelmap-4d')).toBe(volume);
    expect(volume.dimensions).toEqual([2, 2, 3]);
    expect(volume.isDynamicVolume()).toBe(true);
    expect(volume.imageIds).toEqual(['lm:0:0', 'lm:0:1', 'lm:0:2']);

    expect(syncDynamicLabelmapVolume(volume, imageVolumeAt(1))).toBe(true);
    expect(volume.imageIds).toEqual(['lm:1:0', 'lm:1:1', 'lm:1:2']);
    expect(volume.referencedImageIds).toEqual([
      'ref:1:0',
      'ref:1:1',
      'ref:1:2',
    ]);

    expect(syncDynamicLabelmapVolume(volume, imageVolumeAt(1))).toBe(false);
  });

  it('keeps phases 10 and 20 independent across projection, previews, image views and undo', () => {
    cacheLabelmapImages(20);
    const segmentationId = 'per-phase';
    addSegmentations([
      {
        segmentationId,
        activeSegmentIndex: 1,
        segments: { 1: {} },
        representation: {
          type: 'Labelmap' as never,
          data: { imageIds: ids('lm', 20), referencedImageIds: ids('ref', 20) },
        },
      },
    ]);
    const volume = getOrCreateDynamicLabelmapVolume(
      getSegmentation(segmentationId)
    );
    const pane = (group: number) =>
      ({
        id: 'same-id',
        renderingEngineId: 'engine-' + group,
        getViewState: () => ({ dimensionGroupNumber: group }),
        getViewReference: () => ({
          dimensionGroupNumber: group,
          FrameOfReferenceUID: 'for',
        }),
      }) as unknown as Types.IViewport;
    const left = pane(10);
    const right = pane(20);
    context
      .forViewport(right)
      .configure({ activeSegmentationId: segmentationId });
    const stack = {
      getCurrentImageId: () => 'ref:19:0',
    } as unknown as Types.IViewport;
    const a = getDynamicLabelmapDimensionGroup(volume, left);
    const b = getDynamicLabelmapDimensionGroup(volume, right);
    expect(a.dimensionGroupNumber).toBe(10);
    expect(b.dimensionGroupNumber).toBe(20);
    expect(getDynamicLabelmapDimensionGroup(volume, stack).voxelManager).toBe(
      b.voxelManager
    );
    const rightVolume = utilities.getViewportVolume(right, volume);
    expect(rightVolume.voxelManager).toBe(b.voxelManager);
    expect(rightVolume.imageIds[0]).toBe('lm:19:0');
    expect(volume.imageIds[0]).toBe('lm:0:0');
    a.voxelManager.setAtIndex(0, 7);
    const target = { segmentationId, segmentIndex: 1 };
    const draft = draftFor({
      pixels: b.voxelManager,
      viewport: right,
      target,
      volumeId: volume.volumeId,
    });
    draft.view.setAtIndex(0, 1);
    const rightFrame = cache.getImage('lm:19:0');
    expect(renderImage(rightFrame).getPixelData()[0]).toBe(1);
    expect(renderImage(cache.getImage('lm:9:0')).getPixelData()[0]).toBe(7);
    expect(rightVolume.voxelManager.getAtIndex(0)).toBe(0);
    expect(pixel('lm:19:0')).toBe(0);
    expect(utilities.VoxelManager.forRender(b.voxelManager).getAtIndex(0)).toBe(
      1
    );
    expect(getPreview(right)?.accept()).toBe(true);
    expect(pixel('lm:19:0')).toBe(1);
    expect(pixel('lm:9:0')).toBe(7);
    expect(pixel('lm:0:0')).toBe(0);
    syncDynamicLabelmapVolume(volume, imageVolumeAt(4));
    expect(volume.imageIds[0]).toBe('lm:4:0');
    expect(utilities.HistoryMemo.DefaultHistoryMemo.undo()).toBe(true);
    expect(pixel('lm:19:0')).toBe(0);
    expect(pixel('lm:9:0')).toBe(7);
    expect(renderImage(rightFrame).getPixelData()[0]).toBe(1);
    expect(getPreview(right)?.reject()).toBe(true);
    expect(renderImage(rightFrame)).toBe(rightFrame);
    expect(volume.imageIds[0]).toBe('lm:4:0');
    resetDisplay();
  });

  it('leaves a 3D labelmap to the static volume', () => {
    expect(
      createDynamicLabelmapVolume('labelmap-3d', {
        storageKind: 'stack',
        labelmapId: 'labelmap',
        imageIds: ids('lm', 1),
        referencedImageIds: ids('ref', 1),
      })
    ).toBeUndefined();
  });

  it.each([undefined, 20])(
    'copies exactly the named groups from a volume, preserving frame order (%s)',
    (dimensionGroupNumber) => {
      cacheLabelmapImages(20);
      const reference = ids('ref', 20);
      createDynamicLabelmapVolume('dynamic-copy', {
        storageKind: 'stack',
        labelmapId: 'dynamic',
        imageIds: ids('lm', 20),
        referencedImageIds: reference,
      });
      const dest = reference.map((referencedImageId, i) => {
        const image = imageLoader.createAndCacheLocalImage('out:' + i, {
          dimensions: [2, 2],
          spacing: [1, 1],
          origin: [0, 0, 0],
          direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          scalarData: new Uint8Array(4),
          referencedImageId,
        });
        return image.imageId;
      });
      addSegmentations([
        {
          segmentationId: 'source',
          segments: { 1: { label: 'Original' } },
          representation: {
            type: 'Labelmap' as never,
            data: { volumeId: 'dynamic-copy' },
          },
        },
        {
          segmentationId: 'destination',
          segments: { 1: {} },
          representation: {
            type: 'Labelmap' as never,
            data: { imageIds: dest, referencedImageIds: reference },
          },
        },
      ]);
      for (const t of [9, 19])
        cache.getImage('lm:' + t + ':0').voxelManager.setAtIndex(0, 1);
      const from = { segmentationId: 'source', segmentIndex: 1 };
      const to = { segmentationId: 'destination' };
      const events = [];
      const listener = ({ detail }) => {
        if (detail.segmentationId === 'destination')
          events.push(detail.dimensionGroupNumber);
      };
      eventTarget.addEventListener(Events.SEGMENTATION_DATA_MODIFIED, listener);
      try {
        expect(
          copySegment({ from, to, dimensionGroupNumber, recordHistory: true })
        ).toBe(2);
        expect(events).toEqual(dimensionGroupNumber ? [20] : [10, 20]);
        const read = () =>
          [9, 19].map((t) => pixel(dest[reference.indexOf('ref:' + t + ':0')]));
        const result = dimensionGroupNumber ? [0, 2] : [2, 2];
        expect(read()).toEqual(result);
        expect(dest.filter((id) => pixel(id))).toHaveLength(
          dimensionGroupNumber ? 1 : 2
        );
        expect(utilities.HistoryMemo.DefaultHistoryMemo.undo()).toBe(true);
        expect(read()).toEqual([0, 0]);
        expect(utilities.HistoryMemo.DefaultHistoryMemo.redo()).toBe(true);
        expect(read()).toEqual(result);
      } finally {
        eventTarget.removeEventListener(
          Events.SEGMENTATION_DATA_MODIFIED,
          listener
        );
      }
    }
  );

  it('deletes every phase of a segment in one reversible action', () => {
    cacheLabelmapImages(20);
    const segmentationId = 'all-phases';
    addSegmentations([
      {
        segmentationId,
        segments: { 1: {}, 2: {} },
        representation: {
          type: 'Labelmap' as never,
          data: { imageIds: ids('lm', 20), referencedImageIds: ids('ref', 20) },
        },
      },
    ]);
    const volume = getOrCreateDynamicLabelmapVolume(
      getSegmentation(segmentationId)
    );
    const a = getDynamicLabelmapDimensionGroup(volume, 10).voxelManager;
    const b = getDynamicLabelmapDimensionGroup(volume, 20).voxelManager;
    for (const manager of [a, b]) {
      manager.setAtIndex(0, 1);
      manager.setAtIndex(1, 2);
    }
    expect(removeSegment(segmentationId, 1, { recordHistory: true })).toBe(
      true
    );
    expect([a, b].map((vm) => vm.getAtIndex(0))).toEqual([0, 0]);
    expect([a, b].map((vm) => vm.getAtIndex(1))).toEqual([2, 2]);
    expect(utilities.HistoryMemo.DefaultHistoryMemo.undo()).toBe(true);
    expect([a, b].map((vm) => vm.getAtIndex(0))).toEqual([1, 1]);
    expect(utilities.HistoryMemo.DefaultHistoryMemo.redo()).toBe(true);
    expect([a, b].map((vm) => vm.getAtIndex(0))).toEqual([0, 0]);
  });

  it('restores the dimension group of an edit after a change of dimension group', () => {
    cacheLabelmapImages();
    const volume = createDynamicLabelmapVolume('labelmap-4d', {
      storageKind: 'stack',
      labelmapId: 'labelmap',
      imageIds: ids('lm'),
      referencedImageIds: ids('ref'),
    });
    cache.getImage('lm:1:0').voxelManager.setAtIndex(0, 3);

    const dimensionGroup = getDynamicLabelmapDimensionGroup(volume);
    expect(dimensionGroup.dimensionGroupNumber).toBe(1);
    const memo = createLabelmapMemo(
      'segmentation',
      dimensionGroup.voxelManager
    ) as unknown as LabelmapMemo;
    memo.voxelManager.setAtIndex(0, 1);
    memo.commitMemo();

    // The paint shows only at its own dimension group.
    expect(pixel('lm:0:0')).toBe(1);
    expect(pixel('lm:1:0')).toBe(3);

    syncDynamicLabelmapVolume(volume, imageVolumeAt(1));
    memo.restoreMemo(true);

    expect(pixel('lm:0:0')).toBe(0);
    expect(pixel('lm:1:0')).toBe(3);
  });

  it('keeps every dimension group in a conversion back to a stack', async () => {
    cacheLabelmapImages();
    createDynamicLabelmapVolume('labelmap-4d', {
      storageKind: 'stack',
      labelmapId: 'labelmap',
      imageIds: ids('lm'),
      referencedImageIds: ids('ref'),
    });

    const { imageIds } = await computeStackLabelmapFromVolume({
      volumeId: 'labelmap-4d',
    });

    expect([...imageIds].sort()).toEqual([...ids('lm')].sort());
  });

  it('creates no volume for a 3D labelmap', () => {
    cacheLabelmapImages(1);
    const segmentation = {
      segmentationId: 'seg-3d',
      representationData: {
        Labelmap: {
          imageIds: ids('lm', 1),
          referencedImageIds: ids('ref', 1),
        },
      },
      segments: {},
    } as unknown as Segmentation;

    expect(getOrCreateDynamicLabelmapVolume(segmentation)).toBeUndefined();
    expect(getOrCreateDynamicLabelmapVolume(segmentation)).toBeUndefined();
    expect(cache.getVolumes()).toHaveLength(0);
  });

  it('leaves overlapping labelmap images to the merged static volume', () => {
    const segmentation = {
      segmentationId: 'seg-overlap',
      representationData: {
        Labelmap: {
          imageIds: [...ids('lm'), ...ids('lm2')],
          referencedImageIds: ids('ref'),
        },
      },
      segments: {},
    } as unknown as Segmentation;

    expect(getOrCreateDynamicLabelmapVolume(segmentation)).toBeUndefined();
  });

  it('leaves holes before, between and after the groups covered by a 4D mask', () => {
    cacheLabelmapImages(20);
    const series = ids('ref', 20);
    const select = (frames: string[]) => [
      ...frames.slice(27, 30),
      ...frames.slice(42, 45),
    ];
    displaySetRegistry.add('partial', { imageIds: select(series) });
    displaySetRegistry.add('full', { imageIds: series });
    try {
      const volume = createDynamicLabelmapVolume('partial-mask', {
        storageKind: 'stack',
        labelmapId: 'mask',
        imageIds: select(ids('lm', 20)),
        referencedImageIds: select(series),
      });
      const group = (n: number) =>
        getDynamicLabelmapDimensionGroup(volume, {
          getViewState: () => ({ dimensionGroupNumber: n }),
        } as Types.IViewport);
      expect(group(10)?.imageIds).toContain('lm:9:1');
      expect(group(15)?.imageIds).toContain('lm:14:1');
      expect(group(1)).toBeUndefined();
      expect(group(11)).toBeUndefined();
      expect(group(20)).toBeUndefined();
      expect(syncDynamicLabelmapVolume(volume, imageVolumeAt(14))).toBe(true);
      expect(
        getDynamicLabelmapDimensionGroup(volume).dimensionGroupNumber
      ).toBe(15);
      expect(group(10)?.voxelManager).not.toBe(group(15)?.voxelManager);
    } finally {
      displaySetRegistry.remove('full');
      displaySetRegistry.remove('partial');
    }
  });

  it('reports an image of a dimension group that the labelmap does not cover', () => {
    const volume = createDynamicLabelmapVolume('labelmap-4d', {
      storageKind: 'stack',
      labelmapId: 'labelmap',
      imageIds: ids('lm'),
      referencedImageIds: ids('ref'),
    });

    expect(isDynamicLabelmapImageCovered(volume, 'ref:1:0')).toBe(true);
    expect(isDynamicLabelmapImageCovered(volume, 'ref:2:0')).toBe(false);
  });

  it('writes a complete array to the dimension group on display', () => {
    cacheLabelmapImages();
    const volume = createDynamicLabelmapVolume('labelmap-4d', {
      storageKind: 'stack',
      labelmapId: 'labelmap',
      imageIds: ids('lm'),
      referencedImageIds: ids('ref'),
    });
    syncDynamicLabelmapVolume(volume, imageVolumeAt(1));

    volume.voxelManager.setCompleteScalarDataArray(new Uint8Array(12).fill(2));

    expect(pixel('lm:1:0')).toBe(2);
    expect(pixel('lm:0:0')).toBe(0);
  });

  it('sends the dimension group when the image volume changes dimension group', () => {
    cacheLabelmapImages();
    addSegmentations([
      {
        segmentationId: 'seg-4d',
        representation: {
          type: 'Labelmap' as never,
          data: { imageIds: ids('lm'), referencedImageIds: ids('ref') },
        },
      },
    ]);
    const volume = getOrCreateDynamicLabelmapVolume(getSegmentation('seg-4d'));
    expect(volume).toBeDefined();

    const imageVolume = {
      ...imageVolumeAt(1),
      dimensionGroupNumber: 2,
      getImageURIIndex: () => -1,
    };
    const getVolume = cache.getVolume.bind(cache);
    jest
      .spyOn(cache, 'getVolume')
      .mockImplementation((id) =>
        id === 'image-4d' ? (imageVolume as never) : getVolume(id)
      );
    const details = [];
    const onModified = (evt) => details.push(evt.detail);
    eventTarget.addEventListener(Events.SEGMENTATION_DATA_MODIFIED, onModified);

    const immediate = jest
      .spyOn(rendering, 'triggerSegmentationRenderBySegmentationId')
      .mockImplementation(() => {});
    const edit = jest
      .spyOn(rendering, 'triggerSegmentationRenderForModified')
      .mockImplementation(() => {});
    eventTarget.addEventListener(
      Events.SEGMENTATION_DATA_MODIFIED,
      onSegmentationDataModified
    );
    try {
      dynamicVolumeDimensionGroupChangedListener({
        detail: { volumeId: 'image-4d' },
      } as CustomEvent);
      expect(immediate).toHaveBeenCalledWith('seg-4d');
      expect(edit).not.toHaveBeenCalled();
      eventTarget.removeEventListener(
        Events.SEGMENTATION_DATA_MODIFIED,
        onModified
      );
      // A whole-mask edit can have the same group and no slice or segment.
      triggerSegmentationDataModified('seg-4d');
      expect(edit).toHaveBeenCalledWith('seg-4d');
      expect(immediate).toHaveBeenCalledTimes(1);
    } finally {
      eventTarget.removeEventListener(
        Events.SEGMENTATION_DATA_MODIFIED,
        onModified
      );
      eventTarget.removeEventListener(
        Events.SEGMENTATION_DATA_MODIFIED,
        onSegmentationDataModified
      );
      jest.restoreAllMocks();
    }
    expect(details).toEqual([
      expect.objectContaining({
        segmentationId: 'seg-4d',
        dimensionGroupNumber: 2,
      }),
    ]);
    expect(details[0].voxelsUnchanged).toBeUndefined();
  });

  it('sends the dimension group for a 3D labelmap that has only a volume', () => {
    const labelmapVolume = { referencedImageIds: ['ref:1:0'] };
    const imageVolume = {
      ...imageVolumeAt(1),
      dimensionGroupNumber: 2,
      getImageURIIndex: (uri) => (uri === 'ref:1:0' ? 0 : -1),
    };
    const getVolume = cache.getVolume.bind(cache);
    jest.spyOn(cache, 'getVolume').mockImplementation((id) => {
      if (id === 'image-4d') {
        return imageVolume as never;
      }
      if (id === 'lm-volume') {
        return labelmapVolume as never;
      }
      return getVolume(id);
    });
    addSegmentations([
      {
        segmentationId: 'seg-volume',
        representation: {
          type: 'Labelmap' as never,
          data: { volumeId: 'lm-volume', referencedVolumeId: 'image-4d' },
        },
      },
    ]);
    const details = [];
    const onModified = (evt) => details.push(evt.detail);
    eventTarget.addEventListener(Events.SEGMENTATION_DATA_MODIFIED, onModified);

    dynamicVolumeDimensionGroupChangedListener({
      detail: { volumeId: 'image-4d' },
    } as CustomEvent);

    eventTarget.removeEventListener(
      Events.SEGMENTATION_DATA_MODIFIED,
      onModified
    );
    jest.restoreAllMocks();
    expect(details).toEqual([
      expect.objectContaining({
        segmentationId: 'seg-volume',
        dimensionGroupNumber: 2,
        voxelsUnchanged: true,
      }),
    ]);
  });
});
