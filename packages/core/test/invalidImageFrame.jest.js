import * as metaData from '../src/metaData';
import { coreLog } from '../src/utilities/logger';
import imageToWorldCoords from '../src/utilities/imageToWorldCoords';
import worldToImageCoords from '../src/utilities/worldToImageCoords';
import {
  getImageDataMetadata,
  imagePlaneNormal,
} from '../src/utilities/getImageDataMetadata';
import { isValidVolume } from '../src/utilities/isValidVolume';
import { getVolumeGeometryFromImageIds } from '../src/utilities/generateVolumePropsFromImageIds';
import { buildPlanarImageData } from '../src/RenderingEngine/Viewports/Planar/planarImageData';
import { hasImagePosition } from '../src/RenderingEngine/Viewports/viewReferenceCompatibility';

const SPACING = [2, 0.5]; // along a row, along a column
const ORIGIN = [10, -20, 30];
const degrees = (angle) => (angle * Math.PI) / 180;

const DIRECTIONS = {
  valid: [1, 0, 0, 0, 1, 0],
  oblique: [0.6, 0.8, 0, 0, 0, -1],
  'a skew of 14 degrees': [
    1,
    0,
    0,
    Math.sin(degrees(14)),
    Math.cos(degrees(14)),
    0,
  ],
  'directions 14.7 degrees apart': [0.79, 0.61, 0, 0.61, 0.79, 0],
  'directions longer than a unit': [2, 0, 0, 0, 3, 0],
  parallel: [1, 0, 0, 1, 0, 0],
  zero: [0, 0, 0, 0, 0, 0],
  NaN: [NaN, NaN, NaN, NaN, NaN, NaN],
};
const CORRECTED = [
  'a skew of 14 degrees',
  'directions 14.7 degrees apart',
  'directions longer than a unit',
];
const UNUSABLE = ['parallel', 'zero', 'NaN'];

describe('an image whose directions or position are not valid', () => {
  const planes = new Map();
  let count = 0;
  let warn;

  const provider = (type, imageId) => {
    const plane = planes.get(imageId);

    if (!plane) {
      return;
    }
    if (type === 'imagePlaneModule') {
      return plane;
    }
    if (type === 'generalSeriesModule') {
      return { modality: 'DX', seriesInstanceUID: plane.series };
    }
    if (type === 'imagePixelModule') {
      return { photometricInterpretation: 'MONOCHROME2', bitsAllocated: 16 };
    }
  };

  function addImage(orientation, { position = ORIGIN, series } = {}) {
    const imageId = `invalid-frame:${++count}`;

    planes.set(imageId, {
      series: series ?? `series-${count}`,
      rows: 40,
      columns: 60,
      imageOrientationPatient: orientation,
      rowCosines: orientation.slice(0, 3),
      columnCosines: orientation.slice(3, 6),
      imagePositionPatient: position,
      columnPixelSpacing: SPACING[0],
      rowPixelSpacing: SPACING[1],
      pixelSpacing: [SPACING[1], SPACING[0]],
      frameOfReferenceUID: '1.2.3',
    });

    return {
      imageId,
      rows: 40,
      columns: 60,
      width: 60,
      height: 40,
      numberOfComponents: 1,
      getPixelData: () => new Int16Array(2400),
    };
  }

  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));
  beforeEach(() => {
    warn = jest
      .spyOn(coreLog.getLogger('utilities', 'imageFrame'), 'warn')
      .mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it.each(Object.keys(DIRECTIONS))(
    'draws the image where the coordinate helpers put its pixels: %s',
    (name) => {
      const image = addImage(DIRECTIONS[name]);
      const { imageData } = buildPlanarImageData(image);
      const index = [46, 22, 0];
      const drawn = imageData.indexToWorld(index);
      // The centre of a pixel is half a pixel past its corner.
      const world = imageToWorldCoords(image.imageId, [46.5, 22.5]);

      world.forEach((value, axis) =>
        expect(value).toBeCloseTo(drawn[axis], 4)
      );
      worldToImageCoords(image.imageId, drawn).forEach((value, axis) =>
        expect(value).toBeCloseTo([46.5, 22.5][axis], 4)
      );
      imageData
        .worldToIndex(drawn)
        .forEach((value, axis) => expect(value).toBeCloseTo(index[axis], 4));
    }
  );

  it.each(Object.keys(DIRECTIONS))(
    'gives a pixel the size that the pixel spacing states: %s',
    (name) => {
      const { imageId } = addImage(DIRECTIONS[name]);
      const corner = imageToWorldCoords(imageId, [0.5, 0.5]);
      const alongRow = imageToWorldCoords(imageId, [10.5, 0.5]);
      const diagonal = imageToWorldCoords(imageId, [10.5, 20.5]);
      const distance = (a, b) =>
        Math.hypot(...a.map((value, axis) => value - b[axis]));

      expect(distance(corner, alongRow)).toBeCloseTo(20, 4);
      expect(distance(alongRow, diagonal)).toBeCloseTo(10, 4);
      expect(distance(corner, diagonal)).toBeCloseTo(Math.hypot(20, 10), 4);
    }
  );

  it('draws an image without a usable position at the origin, where the helpers put it too', () => {
    const image = addImage(DIRECTIONS.valid, { position: [NaN, NaN, NaN] });

    expect(getImageDataMetadata(image).origin).toEqual([0, 0, 0]);
    expect(imageToWorldCoords(image.imageId, [0.5, 0.5])).toEqual([0, 0, 0]);
    expect(worldToImageCoords(image.imageId, [0, 0, 0])).toEqual([0.5, 0.5]);
  });

  it('keeps the metadata of the image as it is', () => {
    const image = addImage(DIRECTIONS.parallel);

    expect(
      getImageDataMetadata(image).imagePlaneModule.imageOrientationPatient
    ).toBe(DIRECTIONS.parallel);
  });

  it.each(UNUSABLE)(
    'does not place an image in the patient by unusable directions: %s',
    (name) => {
      const { imageId } = addImage(DIRECTIONS[name]);

      expect(imagePlaneNormal(planes.get(imageId))).toBeUndefined();
      expect(hasImagePosition(imageId)).toBe(false);
      expect(isValidVolume([imageId])).toBe(false);
    }
  );

  it('does not place an image in the patient by a position that is not a number', () => {
    const { imageId } = addImage(DIRECTIONS.valid, { position: [NaN, 0, 0] });

    expect(hasImagePosition(imageId)).toBe(false);
    expect(isValidVolume([imageId])).toBe(false);
  });

  it('makes a volume of images with a skew that lies where the images are drawn', () => {
    const images = [0, 3, 6].map((z) =>
      addImage(DIRECTIONS['directions 14.7 degrees apart'], {
        position: [0, 0, z],
        series: 'skewed-volume',
      })
    );
    const { direction, spacing } = getVolumeGeometryFromImageIds(
      images.map(({ imageId }) => imageId)
    );
    const image = getImageDataMetadata(images[0]);

    direction.forEach((value, index) =>
      expect(value).toBeCloseTo(image.direction[index], 6)
    );
    expect(spacing[2]).toBeCloseTo(3, 5);
  });

  it('warns once for a series that its images are not drawn by their metadata', () => {
    for (const name of [...UNUSABLE, ...CORRECTED]) {
      const series = `warn-${name}`;

      warn.mockClear();
      getImageDataMetadata(addImage(DIRECTIONS[name], { series }));
      getImageDataMetadata(addImage(DIRECTIONS[name], { series }));

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('0020,0037');
    }

    warn.mockClear();
    getImageDataMetadata(
      addImage(DIRECTIONS.valid, { position: [NaN, NaN, NaN] })
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('0020,0032');
  });

  it('does not warn for a valid image', () => {
    getImageDataMetadata(addImage(DIRECTIONS.valid));
    getImageDataMetadata(addImage(DIRECTIONS.oblique));

    expect(warn).not.toHaveBeenCalled();
  });
});
