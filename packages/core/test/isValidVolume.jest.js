import * as metaData from '../src/metaData';
import { MetadataModules } from '../src/enums';
import { isValidVolume } from '../src/utilities/isValidVolume';

const AXIAL = [1, 0, 0, 0, 1, 0];
const SAGITTAL = [0, 1, 0, 0, 0, -1];

describe('isValidVolume', () => {
  let planes = {};

  const provider = (type, imageId) => {
    if (!planes[imageId]) {
      return;
    }
    if (type === MetadataModules.GENERAL_SERIES) {
      return { modality: 'MR', seriesInstanceUID: '1.2.3' };
    }
    if (type === MetadataModules.IMAGE_PLANE) {
      return planes[imageId];
    }
  };

  // One image per position, `axis` giving the direction the stack moves in.
  const stack = (
    positions,
    orientation = AXIAL,
    axis = [0, 0, 1],
    scheme = 'test'
  ) => {
    planes = {};
    return positions.map((distance, index) => {
      const imageId = `${scheme}:image-${index}`;
      planes[imageId] = {
        imageOrientationPatient: orientation,
        imagePositionPatient: axis.map((component) => component * distance),
        pixelSpacing: [1, 1],
        frameOfReferenceUID: '1.2.3.4',
        rows: 256,
        columns: 256,
      };
      return imageId;
    });
  };

  // Positions from cumulative gaps between consecutive images.
  const fromGaps = (gaps) =>
    gaps.reduce(
      (positions, gap) => [...positions, positions.at(-1) + gap],
      [0]
    );

  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));

  it('accepts an evenly spaced stack', () => {
    expect(isValidVolume(stack(fromGaps(new Array(23).fill(3))))).toBe(true);
  });

  it('accepts an evenly spaced stack given out of order', () => {
    expect(isValidVolume(stack([6, 0, 9, 3]))).toBe(true);
  });

  it('accepts positions that drift by less than half a slice', () => {
    expect(isValidVolume(stack([0, 3.4, 5.8, 9]))).toBe(true);
  });

  it('accepts an image exactly half a slice off the grid, despite rounding', () => {
    // Spacing 1/3: image 1 at 0.5 is half a slice from 1/3, which rounding
    // would otherwise put just over the limit. 0.6 is clearly beyond it.
    expect(isValidVolume(stack([0, 0.5, 0.75, 1]))).toBe(true);
    expect(isValidVolume(stack([0, 0.6, 0.75, 1]))).toBe(false);
  });

  it('measures the spacing along the scan axis of the orientation', () => {
    expect(isValidVolume(stack([0, 2, 4, 6], SAGITTAL, [1, 0, 0]))).toBe(true);
    expect(isValidVolume(stack([0, 1, 11, 12], SAGITTAL, [1, 0, 0]))).toBe(
      false
    );
  });

  it('rejects a stack whose middle image is off the averaged grid', () => {
    expect(isValidVolume(stack([0, 5, 40]))).toBe(false);
  });

  it('rejects a stack with uneven gaps between its images', () => {
    const gaps = [
      10, 10, 15, 5, 30, 5, 10, 5, 15, 10, 135, 5, 25, 10, 15, 25, 10, 5, 25,
      10, 5, 10, 20, 10,
    ];
    expect(isValidVolume(stack(fromGaps(gaps)))).toBe(false);
  });

  it('accepts images that share one position, as before', () => {
    expect(isValidVolume(stack([7, 7, 7, 7]))).toBe(true);
  });

  it('accepts two images, which always fit a grid', () => {
    expect(isValidVolume(stack([0, 40]))).toBe(true);
  });

  describe('with wadouri, on the grid the volume builder lays out from the first and middle images', () => {
    const wadouri = (positions) =>
      stack(positions, AXIAL, [0, 0, 1], 'wadouri');

    it('rejects an image off that grid, though it fits the first-to-last one', () => {
      // Spacing 1.75 from the first and middle images: image 3 at 6.5 is 1.25
      // from its grid position 5.25. The first-to-last spacing of 2 would fit it.
      expect(isValidVolume(wadouri([0, 2, 3.5, 6.5, 8]))).toBe(false);
    });

    it('accepts images on that grid, though they miss the first-to-last one', () => {
      // Spacing 1 from the first and middle images, which every image is within
      // half a slice of. The first-to-last spacing of 1.09 would not fit image 3.
      expect(isValidVolume(wadouri([0, 1, 2, 2.625, 4.375]))).toBe(true);
    });

    it('anchors the grid on the last image when the given order runs against the scan axis', () => {
      // Spacing 1.75 from the first and middle images, laid out from the last
      // one as the builder reverses the order: image 2 at 4.5 is 1 from its grid
      // position 3.5. The first-to-last spacing of 2 would fit every image.
      expect(isValidVolume(wadouri([8, 6, 4.5, 1.5, 0]))).toBe(false);
      expect(isValidVolume(wadouri([4.5, 3.5, 2.5, 1.4, 0]))).toBe(true);
    });

    it('gives a reversed stack the answer its stored imageIds get', () => {
      // Spacing 1 from the first and middle images of the given order, which
      // the reversed images fit. The builder stores them as 0, 1, 1.625, 3,
      // where the middle image gives spacing 0.8125 and 3 is 0.5625 off 2.4375.
      expect(isValidVolume(wadouri([3, 1.625, 1, 0]))).toBe(false);
      expect(isValidVolume(wadouri([0, 1, 1.625, 3]))).toBe(false);
    });

    it('answers each given order for the grid the builder lays that order on', () => {
      // The builder takes the spacing from the first and middle images of the
      // order it is given, so the same positions get a different grid per
      // order. Given as 0, 1.375, 2, 3 the spacing is 1, which every image is
      // within half a slice of. Given as 3, 2, 1.375, 0 the spacing is 0.8125
      // and 3 lands 0.5625 off 2.4375, so that volume would misplace it.
      expect(isValidVolume(wadouri([0, 1.375, 2, 3]))).toBe(true);
      expect(isValidVolume(wadouri([3, 2, 1.375, 0]))).toBe(false);
    });

    it('rejects a stack whose first and middle images share a position while others move', () => {
      // No spacing from the first and middle images: the fallback spacing from
      // the slice metadata does not place the last image at 30.
      expect(isValidVolume(wadouri([0, 0, 0, 30]))).toBe(false);
      expect(isValidVolume(wadouri([7, 7, 7, 7]))).toBe(true);
    });
  });
});
