import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import * as metaData from '../../src/metaData';
import cache from '../../src/cache/cache';
import genericMetadataProvider from '../../src/utilities/genericMetadataProvider';
import calculateSpacingBetweenImageIds from '../../src/utilities/calculateSpacingBetweenImageIds';
import { generateVolumePropsFromImageIds } from '../../src/utilities/generateVolumePropsFromImageIds';
import {
  createAndCacheDerivedImage,
  createAndCacheDerivedImages,
} from '../../src/loaders/imageLoader';
import { MetadataModules } from '../../src/enums';

/**
 * A derived image (for example a labelmap slice) is meant to carry the image
 * plane of the image it is derived from. `createAndCacheDerivedImage` stores
 * that module, but `createAndCacheLocalImage` then replaced it with a plane
 * module rebuilt from dimensions, spacing, origin and direction only, so
 * fields like `sliceThickness` and `spacingBetweenSlices` were lost.
 */
describe('createAndCacheDerivedImage image plane metadata', () => {
  const sourceImageId = 'derivedPlaneTest:source';

  // Oblique single slice at a non-zero position with non-unit spacing.
  const sourcePlane = {
    frameOfReferenceUID: '1.2.3.4',
    rows: 3,
    columns: 4,
    imageOrientationPatient: [0.8, 0.6, 0, 0, 0, -1],
    rowCosines: [0.8, 0.6, 0],
    columnCosines: [0, 0, -1],
    imagePositionPatient: [-120.5, 33.25, -410],
    pixelSpacing: [0.9, 0.7],
    rowPixelSpacing: 0.9,
    columnPixelSpacing: 0.7,
    sliceThickness: 5,
    sliceLocation: -410,
    spacingBetweenSlices: 6,
  };

  function addSource(imageId, plane) {
    genericMetadataProvider.add(imageId, {
      type: MetadataModules.IMAGE_PLANE,
      metadata: plane,
    });
    genericMetadataProvider.add(imageId, {
      type: MetadataModules.GENERAL_SERIES,
      metadata: { modality: 'CT' },
    });
    genericMetadataProvider.add(imageId, {
      type: MetadataModules.IMAGE_PIXEL,
      metadata: {
        rows: plane.rows,
        columns: plane.columns,
        bitsAllocated: 16,
        bitsStored: 12,
        highBit: 11,
        pixelRepresentation: 1,
        samplesPerPixel: 1,
        photometricInterpretation: 'MONOCHROME2',
      },
    });
  }

  beforeEach(() => {
    addSource(sourceImageId, sourcePlane);
  });

  afterEach(() => {
    cache.purgeCache();
    genericMetadataProvider.clear();
  });

  it('keeps the slice thickness, slice location and spacing between slices of the source', () => {
    const image = createAndCacheDerivedImage(sourceImageId, {
      imageId: 'derivedPlaneTest:derived-1',
    });

    const plane = metaData.get(MetadataModules.IMAGE_PLANE, image.imageId);

    expect(plane.sliceThickness).toBe(5);
    expect(plane.sliceLocation).toBe(-410);
    expect(plane.spacingBetweenSlices).toBe(6);
  });

  it('gives a single derived slice the same slice spacing as its source', () => {
    const image = createAndCacheDerivedImage(sourceImageId, {
      imageId: 'derivedPlaneTest:derived-2',
    });

    expect(calculateSpacingBetweenImageIds([sourceImageId])).toBe(5);
    expect(calculateSpacingBetweenImageIds([image.imageId])).toBe(5);
  });

  it('builds a volume from a derived slice with the z spacing of the source volume', () => {
    const image = createAndCacheDerivedImage(sourceImageId, {
      imageId: 'derivedPlaneTest:derived-8',
    });

    const sourceProps = generateVolumePropsFromImageIds(
      [sourceImageId],
      'derivedPlaneTest:sourceVolume'
    );
    const derivedProps = generateVolumePropsFromImageIds(
      [image.imageId],
      'derivedPlaneTest:derivedVolume'
    );

    expect(sourceProps.spacing).toEqual([0.7, 0.9, 5]);
    expect(derivedProps.spacing).toEqual(sourceProps.spacing);
    expect(derivedProps.origin).toEqual(sourceProps.origin);
  });

  it('keeps the source plane for every image of createAndCacheDerivedImages', () => {
    const images = createAndCacheDerivedImages([sourceImageId], {
      getDerivedImageId: () => 'derivedPlaneTest:derived-3',
    });

    const plane = metaData.get(MetadataModules.IMAGE_PLANE, images[0].imageId);
    expect(plane.sliceThickness).toBe(5);
    expect(plane.spacingBetweenSlices).toBe(6);
  });

  // Guards: these pass before and after the fix.

  it('keeps the geometry of the source', () => {
    const image = createAndCacheDerivedImage(sourceImageId, {
      imageId: 'derivedPlaneTest:derived-4',
    });

    const plane = metaData.get(MetadataModules.IMAGE_PLANE, image.imageId);

    expect(plane.rows).toBe(3);
    expect(plane.columns).toBe(4);
    expect(plane.imagePositionPatient).toEqual([-120.5, 33.25, -410]);
    expect(plane.imageOrientationPatient).toEqual([0.8, 0.6, 0, 0, 0, -1]);
    expect(plane.rowCosines).toEqual([0.8, 0.6, 0]);
    expect(plane.columnCosines).toEqual([0, 0, -1]);
    expect(plane.pixelSpacing).toEqual([0.9, 0.7]);
    expect(plane.rowPixelSpacing).toBe(0.9);
    expect(plane.columnPixelSpacing).toBe(0.7);
    expect(plane.frameOfReferenceUID).toBe('1.2.3.4');
    expect(image.rowPixelSpacing).toBe(0.9);
    expect(image.columnPixelSpacing).toBe(0.7);
    expect(image.width).toBe(4);
    expect(image.height).toBe(3);
  });

  it('describes the pixels of the derived buffer, not of the source', () => {
    const image = createAndCacheDerivedImage(sourceImageId, {
      imageId: 'derivedPlaneTest:derived-5',
      targetBuffer: { type: 'Uint16Array' },
    });

    const pixel = metaData.get(MetadataModules.IMAGE_PIXEL, image.imageId);
    expect(pixel.bitsAllocated).toBe(16);
    expect(pixel.bitsStored).toBe(16);
    expect(image.getPixelData()).toBeInstanceOf(Uint16Array);
    expect(image.getPixelData().length).toBe(12);
  });

  it('falls back to the pixel spacing when the source has no slice thickness', () => {
    const plainSourceId = 'derivedPlaneTest:plainSource';
    const {
      sliceThickness: _thickness,
      spacingBetweenSlices: _between,
      sliceLocation: _location,
      ...plainPlane
    } = sourcePlane;
    addSource(plainSourceId, plainPlane);

    const image = createAndCacheDerivedImage(plainSourceId, {
      imageId: 'derivedPlaneTest:derived-6',
    });

    expect(calculateSpacingBetweenImageIds([plainSourceId])).toBe(0.7);
    expect(calculateSpacingBetweenImageIds([image.imageId])).toBe(0.7);
  });

  it('does not share the plane metadata object with the source', () => {
    const image = createAndCacheDerivedImage(sourceImageId, {
      imageId: 'derivedPlaneTest:derived-7',
    });

    const plane = metaData.get(MetadataModules.IMAGE_PLANE, image.imageId);
    plane.imagePositionPatient[0] = 999;

    expect(
      metaData.get(MetadataModules.IMAGE_PLANE, sourceImageId)
        .imagePositionPatient[0]
    ).toBe(-120.5);
  });
});
