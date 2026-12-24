/**
 * splitImageIdsBy4DTags with the default @cornerstonejs/metadata providers.
 * The instances are only in the NATURALIZED cache, as addDicomwebInstance or
 * addDicomPart10Instance store them; no provider answers a tag name query.
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import {
  addProvider,
  removeAllProviders,
  removeProvider,
} from '../src/metaData';
import { registerDefaultProviders } from '../src/registerDefaultProviders';
import {
  setCacheData,
  clearCacheData,
} from '../src/utilities/metadataProvider/cacheData';
import { MetadataModules } from '../src/enums';
import splitImageIdsBy4DTags from '../src/utilities/splitImageIdsBy4DTags';

const SERIES = 'wadors:https://example.com/studies/1/series/2';

/** Patient positions of an oblique stack, with a non-zero origin. */
const POSITIONS = [
  [-120.5, 33.25, 10.75],
  [-120.5, 35.75, 14.25],
];
const ORIENTATION = [1, 0, 0, 0, 0.8, -0.6];

/** Stores one single-frame MR instance and returns its frame imageId. */
function addInstance(sopInstanceUID, attributes) {
  const baseImageId = `${SERIES}/instances/${sopInstanceUID}`;
  setCacheData(MetadataModules.NATURALIZED, baseImageId, {
    SOPInstanceUID: sopInstanceUID,
    Modality: 'MR',
    PhotometricInterpretation: 'MONOCHROME2',
    Rows: 2,
    Columns: 2,
    PixelSpacing: [0.75, 0.75],
    ImageOrientationPatient: ORIENTATION,
    ...attributes,
  });
  return `${baseImageId}/frames/1`;
}

describe('splitImageIdsBy4DTags with the default metadata providers', () => {
  beforeEach(() => {
    removeAllProviders();
    clearCacheData();
    registerDefaultProviders();
  });

  afterEach(() => {
    removeAllProviders();
    clearCacheData();
  });

  it('splits a dynamic MR series by TemporalPositionIdentifier', () => {
    const imageIds = [];
    for (const temporalPosition of [3, 1, 2]) {
      POSITIONS.forEach((position, index) => {
        imageIds.push(
          addInstance(`${temporalPosition}.${index}`, {
            ImagePositionPatient: position,
            TemporalPositionIdentifier: temporalPosition,
          })
        );
      });
    }

    const { splittingTag, imageIdGroups } = splitImageIdsBy4DTags(imageIds);

    expect(splittingTag).toBe('TemporalPositionIdentifier');
    expect(imageIdGroups).toEqual([
      [imageIds[2], imageIds[3]],
      [imageIds[4], imageIds[5]],
      [imageIds[0], imageIds[1]],
    ]);
  });

  it('splits a cardiac series by StackID, InStackPositionNumber and TriggerTime', () => {
    const imageIds = [];
    for (const triggerTime of [400.5, 0, 200.25]) {
      POSITIONS.forEach((position, index) => {
        imageIds.push(
          addInstance(`${triggerTime}.${index}`, {
            ImagePositionPatient: position,
            CardiacNumberOfImages: 3,
            StackID: '1',
            InStackPositionNumber: index + 1,
            TriggerTime: triggerTime,
          })
        );
      });
    }

    const { splittingTag, imageIdGroups } = splitImageIdsBy4DTags(imageIds);

    expect(splittingTag).toBe('CardiacTriggerTime');
    expect(imageIdGroups).toEqual([
      [imageIds[2], imageIds[3]],
      [imageIds[4], imageIds[5]],
      [imageIds[0], imageIds[1]],
    ]);
  });

  it('splits a diffusion series by DiffusionBValue, with a b-value of 0', () => {
    const imageIds = [];
    for (const bValue of [1000, 0]) {
      POSITIONS.forEach((position, index) => {
        imageIds.push(
          addInstance(`${bValue}.${index}`, {
            ImagePositionPatient: position,
            DiffusionBValue: bValue,
          })
        );
      });
    }

    const { splittingTag, imageIdGroups } = splitImageIdsBy4DTags(imageIds);

    expect(splittingTag).toBe('DiffusionBValue');
    expect(imageIdGroups).toEqual([
      [imageIds[2], imageIds[3]],
      [imageIds[0], imageIds[1]],
    ]);
  });

  /** One image for each value at each position, in the order given. */
  function addSeries(attributesList, common = {}) {
    return attributesList.flatMap((attributes, group) =>
      POSITIONS.map((position, index) =>
        addInstance(`${group}.${index}`, {
          ImagePositionPatient: position,
          InStackPositionNumber: index + 1,
          ...common,
          ...attributes,
        })
      )
    );
  }

  // The DICOM keyword of (0018,0086) is EchoNumbers, and it is multi-valued.
  it.each([
    ['TriggerTime', { TriggerTime: 300 }, { TriggerTime: 20 }],
    ['EchoTime', { EchoTime: 9.2 }, { EchoTime: 4.6 }],
    ['EchoNumber', { EchoNumbers: [2] }, { EchoNumbers: [1] }],
  ])('splits a series that differs in %s', (tag, later, earlier) => {
    const imageIds = addSeries([later, earlier]);

    expect(splitImageIdsBy4DTags(imageIds)).toEqual({
      splittingTag: tag,
      imageIdGroups: [imageIds.slice(2), imageIds.slice(0, 2)],
    });
  });

  // Scanners write the cardiac attributes on ordinary series too, often as 0.
  describe('with cardiac attributes that tell no phases apart', () => {
    const common = { CardiacNumberOfImages: 0, StackID: '1', TriggerTime: 0 };

    it('keeps a 3D series as it is', () => {
      const imageIds = addSeries([{}], common).reverse();

      expect(splitImageIdsBy4DTags(imageIds)).toEqual({
        imageIdGroups: [imageIds],
        splittingTag: null,
      });
    });

    it('splits a diffusion series by its b-values', () => {
      const imageIds = addSeries(
        [{ DiffusionBValue: 1000 }, { DiffusionBValue: 0 }],
        common
      );

      expect(splitImageIdsBy4DTags(imageIds)).toEqual({
        splittingTag: 'DiffusionBValue',
        imageIdGroups: [imageIds.slice(2), imageIds.slice(0, 2)],
      });
    });
  });

  it('keeps one group when a position misses an image', () => {
    const imageIds = addSeries([{ EchoTime: 9.2 }, { EchoTime: 4.6 }]).slice(1);

    expect(splitImageIdsBy4DTags(imageIds)).toEqual({
      imageIdGroups: [imageIds],
      splittingTag: null,
    });
  });

  it('keeps a 3D series with one image at each position as one group', () => {
    const imageIds = POSITIONS.map((position, index) =>
      addInstance(`3d.${index}`, {
        ImagePositionPatient: position,
        TemporalPositionIdentifier: 1,
      })
    );

    expect(splitImageIdsBy4DTags(imageIds)).toEqual({
      imageIdGroups: [imageIds],
      splittingTag: null,
    });
  });

  it('keeps one group when the images at a position have no 4D tag', () => {
    const imageIds = [];
    for (const repeat of [1, 2]) {
      POSITIONS.forEach((position, index) => {
        imageIds.push(
          addInstance(`none.${repeat}.${index}`, {
            ImagePositionPatient: position,
          })
        );
      });
    }

    expect(splitImageIdsBy4DTags(imageIds)).toEqual({
      imageIdGroups: [imageIds],
      splittingTag: null,
    });
  });

  it('uses the value of a provider that answers the tag name', () => {
    const imageIds = [];
    for (const temporalPosition of [1, 2]) {
      POSITIONS.forEach((position, index) => {
        imageIds.push(
          addInstance(`provider.${temporalPosition}.${index}`, {
            ImagePositionPatient: position,
            TemporalPositionIdentifier: temporalPosition,
          })
        );
      });
    }
    // A host provider, as OHIF has, gives the reverse order.
    const tagProvider = (type, imageId) =>
      type === 'TemporalPositionIdentifier'
        ? 3 - Number(imageId.split('/instances/provider.')[1][0])
        : undefined;
    addProvider(tagProvider, 100);

    try {
      const { splittingTag, imageIdGroups } = splitImageIdsBy4DTags(imageIds);

      expect(splittingTag).toBe('TemporalPositionIdentifier');
      expect(imageIdGroups).toEqual([
        [imageIds[2], imageIds[3]],
        [imageIds[0], imageIds[1]],
      ]);
    } finally {
      removeProvider(tagProvider);
    }
  });
});
