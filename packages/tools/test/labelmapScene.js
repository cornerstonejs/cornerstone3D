import {
  cache,
  eventTarget,
  imageLoader,
  metaData,
  utilities,
} from '@cornerstonejs/core';
import { segmentation } from '../src';
import { getConfig, setConfig } from '../src/config';
import { resetDisplay } from '../src/display';
import { draftPixels } from '../src/display/draftProjection';
import { Events } from '../src/enums';
import { installInteractionHistory } from '../src/eventListeners/interactionHistory';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';

export const history = utilities.HistoryMemo.DefaultHistoryMemo;
export const segmentationId = 'organs';
export const changed = jest.fn();
export const refused = jest.fn();
const WIDTH = 4;
const SIZE = WIDTH * WIDTH;

const idOf = (prefix, group, z) => `${prefix}:${group}:${z}`;
function provider(type, imageId) {
  const [prefix, group, z] = String(imageId).split(':');
  if (z === undefined || !['source', 'A', 'B', 'C'].includes(prefix)) return;
  if (type === 'imagePlaneModule')
    return {
      imagePositionPatient: [0, 0, heightOf(z)],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      pixelSpacing: [1, 1],
      rows: WIDTH,
      columns: WIDTH,
      frameOfReferenceUID: 'frame',
    };
  if (type === 'imagePixelModule')
    return {
      bitsAllocated: 8,
      bitsStored: 8,
      highBit: 7,
      pixelRepresentation: 0,
      photometricInterpretation: 'MONOCHROME2',
      samplesPerPixel: 1,
    };
  if (type === 'generalSeriesModule')
    return { modality: 'SEG', seriesInstanceUID: 'series' };
  if (type === 'TemporalPositionIdentifier' && phases > 1) return Number(group);
}
let phases = 1;
// With a gap, the last slices lie further away and no volume can hold them all.
let gap = false;
const heightOf = (z) => Number(z) + (gap && z > 1 ? 5 : 0);
let disconnect;

/**
 * A segmentation on real cached images. `layers` names each layer with the
 * slices it covers. `segments` binds an index to a layer and a label. A 4D
 * scene has one set of images per dimension group.
 */
export function openScene({
  slices = 2,
  groups = 1,
  layers = { A: undefined },
  segments = { 1: ['A', 1], 2: ['A', 2] },
  /** Room for labels above 255. */
  wide = false,
  gap: hasGap = false,
} = {}) {
  phases = groups;
  gap = hasGap;
  const Mask = wide ? Uint16Array : Uint8Array;
  // Undo reaches an open preview through the same handler as in a viewer.
  disconnect ??= installInteractionHistory();
  metaData.addProvider(provider, 100000);
  const geometry = (z) => ({
    dimensions: [WIDTH, WIDTH],
    spacing: [1, 1],
    origin: [0, 0, heightOf(z)],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    frameOfReferenceUID: 'frame',
  });
  const everyGroup = Array.from({ length: groups }, (_, g) => g + 1);
  const all = Array.from({ length: slices }, (_, z) => z);
  for (const g of everyGroup)
    for (const z of all)
      imageLoader.createAndCacheLocalImage(idOf('source', g, z), {
        ...geometry(z),
        scalarData: new Uint8Array(SIZE),
      });
  const labelmaps = {};
  for (const [name, covered = all] of Object.entries(layers)) {
    const imageIds = [],
      referencedImageIds = [];
    for (const g of everyGroup) {
      for (const z of covered) {
        const id = idOf(name, g, z);
        imageLoader.createAndCacheLocalImage(id, {
          ...geometry(z),
          referencedImageId: idOf('source', g, z),
          scalarData: new Mask(SIZE),
        });
        imageIds.push(id);
        referencedImageIds.push(idOf('source', g, z));
      }
    }
    labelmaps[name] = {
      labelmapId: name,
      storageKind: 'stack',
      imageIds,
      referencedImageIds,
    };
  }
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: Object.fromEntries(
        Object.keys(segments).map((index) => [index, {}])
      ),
      representation: {
        type: 'Labelmap',
        data: {
          labelmaps,
          primaryLabelmapId: Object.keys(layers)[0],
          segmentBindings: Object.fromEntries(
            Object.entries(segments).map(
              ([index, [labelmapId, labelValue]]) => [
                index,
                { labelmapId, labelValue },
              ]
            )
          ),
        },
      },
    },
  ]);
  eventTarget.addEventListener(Events.SEGMENTATION_DATA_MODIFIED, changed);
  eventTarget.addEventListener(Events.CHANGE_REFUSED, refused);
}

export const segment = (index) =>
  segmentation.get(segmentationId)?.segment(index);
export const imagePixels = (layer, z = 0, group = 1) =>
  cache.getImage(idOf(layer, group, z)).voxelManager;
export const setMode = (overwriteMode) =>
  setConfig({ ...getConfig(), segmentation: { overwriteMode } });

const labelmap = () =>
  masks.getSegmentation(segmentationId).representationData.Labelmap;
export const layerCount = () => Object.keys(labelmap().labelmaps).length;

/** Voxels of every segment as `slice * 16 + offset`, wherever they are
 * stored. `view` reads what a pane shows, including an open preview. */
export function voxels(group = 1, view = (pixels) => pixels) {
  const { labelmaps, segmentBindings } = labelmap();
  const result = {};
  for (const [index, { labelmapId, labelValue }] of Object.entries(
    segmentBindings
  )) {
    const layer = labelmaps[labelmapId];
    layer.imageIds.forEach((id, n) => {
      const [, g, z] = layer.referencedImageIds[n].split(':');
      if (Number(g) !== group) return;
      const pixels = view(cache.getImage(id).voxelManager);
      for (let i = 0; i < SIZE; i++)
        if (pixels.getAtIndex(i) === labelValue)
          (result[index] ??= []).push(Number(z) * SIZE + i);
    });
    result[index]?.sort((a, b) => a - b);
  }
  return result;
}
export const shown = (group = 1) => voxels(group, draftPixels);

/** The grid of the scene, as an application would describe it. */
export const grid = (slices = 2) => ({
  dimensions: [WIDTH, WIDTH, slices],
  origin: [0, 0, 0],
  spacing: [1, 1, 1],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
});
export function imageOf(indices, slices = 2) {
  const data = new Uint8Array(SIZE * slices);
  for (const i of indices) data[i] = 1;
  return { grid: grid(slices), data };
}
export const strokeOf = (...runs) => ({ grid: grid(), runs });

/** A pane that shows this segmentation. The planner needs no rendering. */
export function pane(id = 'pane', dimensionGroupNumber, referencedImageId) {
  const { context } = require('../src');
  const viewport = {
    id,
    renderingEngineId: 'engine',
    getViewReference: () => ({
      FrameOfReferenceUID: 'frame',
      dimensionGroupNumber,
      referencedImageId,
    }),
    getViewState: () => ({ dimensionGroupNumber }),
    isReferenceViewable: () => true,
    setViewReference: jest.fn(),
  };
  context.forViewport(viewport).configure({
    activeSegmentationId: segmentationId,
  });
  return viewport;
}

export function closeScene() {
  eventTarget.removeEventListener(Events.SEGMENTATION_DATA_MODIFIED, changed);
  eventTarget.removeEventListener(Events.CHANGE_REFUSED, refused);
  changed.mockClear();
  refused.mockClear();
  metaData.removeProvider(provider);
  disconnect?.();
  disconnect = undefined;
  const { segmentation: _mode, ...config } = getConfig();
  setConfig(config);
  resetDisplay();
  masks.resetState();
  cache.purgeCache();
  history.clear();
}
export const lastRefusal = () => refused.mock.lastCall?.[0].detail.reason;
