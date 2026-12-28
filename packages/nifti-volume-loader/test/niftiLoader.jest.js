import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import {
  cache,
  decimatedVolumeLoader,
  Enums,
  eventTarget,
  imageLoader,
  metaData,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';
import {
  createNiftiImageIdsAndCacheMetadata,
  Enums as NiftiEnums,
  init,
} from '../src';
import { niftiFile } from './niftiFile';
import {
  bytesSent,
  imageIdsOf,
  loadImages,
  replaceFile,
  serve,
  setupNiftiLoader,
} from './niftiServer';

// Bytes of NIfTI files through the real loader, image cache and volume.

let cleanUp;
let volumeCount = 0;

beforeEach(() => {
  cleanUp = setupNiftiLoader();
  // A widened volume says so.
  utilities.logger.coreLog.getLogger('cache', 'volumeDataType').setLevel(5);
  utilities.logger.niftiVolumeLoaderLog.setLevel(5);
});

afterEach(() => cleanUp());

const SLICE = 16 * 16;

/** A volume of a file, made before or after its images are in the cache. */
async function volumeOf(file, { imagesFirst = false } = {}) {
  const imageIds = await imageIdsOf(file);

  if (imagesFirst) {
    await loadImages(imageIds);
  }

  const volume = await volumeLoader.createAndCacheVolume(
    `cornerstoneStreamingImageVolume:nifti-${volumeCount++}`,
    { imageIds }
  );
  await new Promise((resolve) => volume.load(resolve));

  return { imageIds, volume };
}

const firstOfSlices = (values) => [0, 1, 2].map((k) => values[k * SLICE + 5]);
const valuesPerSlice = (values) => (i) => values[Math.floor(i / SLICE)];

describe('the voxels of a NIfTI volume', () => {
  // [name, the file, the scaled values, the type before and after the load]
  const cases = [
    [
      'a fraction map: INT16, slope 0.01, intercept -2',
      { type: 'INT16', slope: 0.01, inter: -2, stored: [240, 265, 290] },
      [0.4, 0.65, 0.9],
      ['Float32Array', 'Float32Array'],
    ],
    [
      'UINT8, slope 0.02, intercept 0.5',
      { type: 'UINT8', slope: 0.02, inter: 0.5, stored: [50, 80, 110] },
      [1.5, 2.1, 2.7],
      ['Float32Array', 'Float32Array'],
    ],
    [
      'UINT16 above 32767 without a rescale',
      { type: 'UINT16', stored: [40000, 40001, 40002] },
      [40000, 40001, 40002],
      ['Uint16Array', 'Uint16Array'],
    ],
    [
      'UINT8 without a rescale',
      { type: 'UINT8', stored: [0, 200, 255] },
      [0, 200, 255],
      ['Uint8Array', 'Uint8Array'],
    ],
    [
      'only a slope: INT16, slope 0.01',
      { type: 'INT16', slope: 0.01, stored: [240, 265, 290] },
      [2.4, 2.65, 2.9],
      ['Float32Array', 'Float32Array'],
    ],
    [
      'only an intercept: a CT in INT16, intercept -1000',
      { type: 'INT16', inter: -1000, stored: [240, 265, 290] },
      [-760, -735, -710],
      ['Float32Array', 'Int16Array'],
    ],
    [
      'a whole slope that overflows: UINT8, slope 2, intercept 10',
      { type: 'UINT8', slope: 2, inter: 10, stored: [50, 120, 200] },
      [110, 250, 410],
      ['Float32Array', 'Float32Array'],
    ],
    [
      'a whole slope that overflows: INT16, slope 4, intercept -1000',
      { type: 'INT16', slope: 4, inter: -1000, stored: [-9000, 0, 9000] },
      [-37000, -1000, 35000],
      ['Float32Array', 'Float32Array'],
    ],
    [
      'a whole slope that overflows: UINT16, slope 10, intercept 5',
      { type: 'UINT16', slope: 10, inter: 5, stored: [50, 6000, 7000] },
      [505, 60005, 70005],
      ['Float32Array', 'Float32Array'],
    ],
    [
      'INT8 with a rescale',
      { type: 'INT8', slope: 2, inter: 10, stored: [-100, 0, 100] },
      [-190, 10, 210],
      ['Int16Array', 'Int16Array'],
    ],
    [
      'an intercept without a slope, which NIfTI ignores',
      { type: 'INT16', slope: 0, inter: 5, stored: [-5, 95, 195] },
      [-5, 95, 195],
      ['Int16Array', 'Int16Array'],
    ],
    [
      'FLOAT32',
      { type: 'FLOAT32', stored: [-0.5, 0.25, 1e6] },
      [-0.5, 0.25, 1e6],
      ['Float32Array', 'Float32Array'],
    ],
    [
      'FLOAT64',
      { type: 'FLOAT64', stored: [0.1, 0.2, 1 / 3] },
      [0.1, 0.2, 1 / 3],
      ['Float64Array', 'Float64Array'],
    ],
    [
      'INT32 of ordinary size',
      { type: 'INT32', stored: [-70000, 0, 70000] },
      [-70000, 0, 70000],
      ['Float32Array', 'Float32Array'],
    ],
    [
      'INT32 with more digits than a Float32Array has',
      { type: 'INT32', stored: [0, 614454276, 614454277] },
      [0, 614454276, 614454277],
      ['Float64Array', 'Float64Array'],
    ],
  ].map(([name, { stored, ...file }, scaled, types]) => [
    name,
    { ...file, raw: valuesPerSlice(stored) },
    scaled,
    types,
  ]);

  describe.each([
    ['made first', false, 0],
    ['made after its images were shown', true, 1],
  ])('%s', (_when, imagesFirst, typeIndex) => {
    it.each(cases)('%s', async (_name, file, scaled, types) => {
      const { imageIds, volume } = await volumeOf(niftiFile(file), {
        imagesFirst,
      });
      const { voxelManager } = volume;
      const all = voxelManager.getCompleteScalarDataArray();
      const round = (values) => values.map((value) => Number(value.toFixed(6)));

      expect(volume.dataType).toBe(types[typeIndex]);
      expect(all.constructor.name).toBe(volume.dataType);
      expect(round(firstOfSlices(all))).toEqual(round(scaled));
      expect(
        round([0, 1, 2].map((k) => voxelManager.getAtIJK(5, 0, k)))
      ).toEqual(round(scaled));
      // The frames, the slices and the range agree with the whole array.
      const sagittal = voxelManager.getSliceData({
        sliceIndex: 5,
        slicePlane: 0,
      });
      expect(round([0, 1, 2].map((k) => sagittal[k * 16]))).toEqual(
        round(scaled)
      );
      expect(round(voxelManager.getRange())).toEqual(
        round([Math.min(...scaled), Math.max(...scaled)])
      );
      expect(volume.sizeInBytes).toBe(3 * SLICE * all.BYTES_PER_ELEMENT);

      // The metadata describes the array of the images.
      const image = cache.getImage(imageIds[0]);
      const bits = image.getPixelData().BYTES_PER_ELEMENT * 8;
      expect(image.dataType).toBe(image.getPixelData().constructor.name);
      expect(metaData.get('imagePixelModule', imageIds[0])).toMatchObject({
        bitsAllocated: bits,
        bitsStored: bits,
        highBit: bits - 1,
        pixelRepresentation: image.dataType.startsWith('Uint') ? 0 : 1,
        samplesPerPixel: 1,
      });
      expect(image.numberOfComponents).toBe(1);
    });
  });

  it('describes the voxels before any image is loaded', async () => {
    const imageIds = await imageIdsOf(
      niftiFile({ type: 'UINT16', slope: 0.5, raw: () => 1 })
    );

    expect(metaData.get('imagePixelModule', imageIds[2])).toMatchObject({
      bitsAllocated: 32,
      bitsStored: 32,
      highBit: 31,
    });
  });

  it.each(['UINT16', 'INT16', 'INT32', 'FLOAT32', 'FLOAT64'])(
    'reads a big-endian %s file',
    async (type) => {
      const { volume } = await volumeOf(
        niftiFile({ type, slope: 2, littleEndian: false, raw: (i) => i })
      );

      expect(volume.voxelManager.getAtIndex(258)).toBe(516);
    }
  );

  it.each([
    ['numbers', 150, 100],
    ['lists', [150, 40], [100, 400]],
  ])(
    'gives an image the window that an application states in %s',
    async (_name, windowCenter, windowWidth) => {
      const [stated, other] = await imageIdsOf(
        niftiFile({ type: 'INT16', raw: (i) => i })
      );

      utilities.genericMetadataProvider.add(stated, {
        type: 'voiLutModule',
        metadata: { windowCenter, windowWidth, voiLUTFunction: 'SIGMOID' },
      });
      const images = await loadImages([stated, other]);

      expect(images[0]).toMatchObject({
        windowCenter: 150,
        windowWidth: 100,
        voiLUTFunction: 'SIGMOID',
      });
      // Without a window, a viewport takes the range of the values.
      expect(images[1].windowCenter).toBeUndefined();
      expect(images[1].windowWidth).toBeUndefined();
    }
  );

  it('leaves NaN and infinity out of the range of an image', async () => {
    const values = [NaN, -Infinity, Infinity, 3, -1, 5];
    const imageIds = await imageIdsOf(
      niftiFile({
        type: 'FLOAT32',
        raw: (i) => (i < SLICE ? values[i % values.length] : NaN),
      })
    );
    const [map, empty] = await loadImages(imageIds);

    expect([map.minPixelValue, map.maxPixelValue]).toEqual([-1, 5]);
    expect([empty.minPixelValue, empty.maxPixelValue]).toEqual([0, 0]);
    expect(map.getPixelData()[0]).toBeNaN();
  });
});

describe('the geometry of a NIfTI volume', () => {
  const planeOf = (imageId) => metaData.get('imagePlaneModule', imageId);

  it('keeps the pixel spacing of each axis', async () => {
    const { imageIds, volume } = await volumeOf(
      niftiFile({ type: 'INT16', raw: (i) => i, spacing: [0.5, 2, 3] })
    );

    expect(planeOf(imageIds[0])).toMatchObject({
      // The spacing between the rows comes first, as in DICOM.
      pixelSpacing: [2, 0.5],
      rowPixelSpacing: 2,
      columnPixelSpacing: 0.5,
    });
    expect(volume.spacing).toEqual([0.5, 2, 3]);
  });

  // [name, xyzt_units, the length of one unit in mm]
  it.each([
    ['no unit', 0, 1],
    ['meters', 1, 1000],
    ['millimeters', 2, 1],
    ['micrometers', 3, 0.001],
    ['meters and seconds', 1 | 8, 1000],
    ['micrometers and milliseconds', 3 | 16, 0.001],
    ['only seconds', 8, 1],
    ['a unit that NIfTI does not define', 4, 1],
  ])('gives the geometry in mm for a file in %s', async (_name, units, mm) => {
    const [sx, sy, sz] = [0.5, 2, 3].map((value) => value / mm);
    const [x, y, z] = [10, -20, 30].map((value) => value / mm);
    const affine = [
      [sx, 0, 0, x],
      [0, sy, 0, y],
      [0, 0, sz, z],
    ];

    for (const version of [1, 2]) {
      const { imageIds, volume } = await volumeOf(
        niftiFile({
          version,
          type: 'INT16',
          raw: (i) => i,
          spacing: [sx, sy, sz],
          affine,
          units,
        })
      );
      const plane = planeOf(imageIds[2]);

      [2, 0.5].forEach((value, i) =>
        expect(plane.pixelSpacing[i]).toBeCloseTo(value, 4)
      );
      expect(plane.sliceThickness).toBeCloseTo(3, 4);
      [-10, 20, 36].forEach((value, i) =>
        expect(plane.imagePositionPatient[i]).toBeCloseTo(value, 4)
      );
      [0.5, 2, 3].forEach((value, i) =>
        expect(volume.spacing[i]).toBeCloseTo(value, 4)
      );
    }
  });

  it.each([1, 2])(
    'gives the geometry in mm for a NIfTI-%i file in micrometers with a qform',
    async (version) => {
      const imageIds = await imageIdsOf(
        niftiFile({
          version,
          type: 'INT16',
          raw: (i) => i,
          spacing: [500, 2000, 3000],
          units: 3,
          quaternion: [0, 0, 1],
        })
      );
      const plane = planeOf(imageIds[2]);

      [2, 0.5].forEach((value, i) =>
        expect(plane.pixelSpacing[i]).toBeCloseTo(value, 4)
      );
      expect(plane.imagePositionPatient[2]).toBeCloseTo(6, 4);
    }
  );

  it.each([
    [
      'axial',
      [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 3],
      ],
    ],
    [
      'sagittal',
      [
        [0, 0, 3],
        [1, 0, 0],
        [0, 1, 0],
      ],
    ],
    [
      'coronal',
      [
        [1, 0, 0],
        [0, 0, 3],
        [0, 1, 0],
      ],
    ],
    [
      'oblique',
      [
        [0.8, 0, -1.8],
        [0, 1, 0],
        [0.6, 0, 2.4],
      ],
    ],
  ])('places the voxels of an %s file', async (_name, matrix) => {
    const offset = [10, -20, 30];
    const { volume } = await volumeOf(
      niftiFile({
        type: 'INT16',
        raw: (i) => i,
        spacing: [1, 1, 3],
        affine: matrix.map((row, axis) => [...row, offset[axis]]),
      })
    );

    expect(volume.spacing[2]).toBeCloseTo(3, 4);
    for (const ijk of [
      [0, 0, 0],
      [5, 0, 0],
      [0, 7, 0],
      [2, 3, 2],
    ]) {
      const ras = matrix.map(
        (row, axis) =>
          offset[axis] + row.reduce((sum, value, i) => sum + value * ijk[i], 0)
      );
      const index = utilities
        .transformWorldToIndex(volume.imageData, [-ras[0], -ras[1], ras[2]])
        .map(Math.round);

      expect(volume.voxelManager.getAtIJKPoint(index)).toBe(
        ijk[0] + ijk[1] * 16 + ijk[2] * SLICE
      );
    }
  });

  it('reads a rotation by 180 degrees whose quaternion is rounded', async () => {
    // 0.6² + 0.8² is larger than 1 in the 32 bit floats of the file.
    const [imageId] = await imageIdsOf(
      niftiFile({ type: 'INT16', raw: (i) => i, quaternion: [0.6, 0.8, 0] })
    );
    const { imageOrientationPatient } = planeOf(imageId);

    [0.28, -0.96, 0, -0.96, -0.28, 0].forEach((value, i) =>
      expect(imageOrientationPatient[i]).toBeCloseTo(value, 5)
    );
  });

  it('opens a file of two dimensions', async () => {
    const imageIds = await imageIdsOf(
      niftiFile({ type: 'INT16', raw: (i) => i, dims: [16, 16, 0], rank: 2 })
    );
    const [image] = await loadImages(imageIds);

    expect(imageIds).toHaveLength(1);
    expect(image.getPixelData()[255]).toBe(255);
  });

  it('opens a file that is smaller than the longest header', async () => {
    const imageIds = await imageIdsOf(
      niftiFile({ type: 'UINT8', raw: (i) => i, dims: [4, 4, 2] })
    );
    const images = await loadImages(imageIds);

    expect(images.map((image) => image.getPixelData()[1])).toEqual([1, 17]);
  });

  it('opens a file with several header extensions', async () => {
    const imageIds = await imageIdsOf(
      niftiFile({ type: 'INT16', raw: (i) => i, extensions: [256, 1024] })
    );
    const [image] = await loadImages(imageIds);

    expect(image.getPixelData()[7]).toBe(7);
  });

  it('places a NIfTI-2 file by its qform', async () => {
    const imageIds = await imageIdsOf(
      niftiFile({
        version: 2,
        type: 'INT16',
        raw: (i) => i,
        spacing: [1, 2, 3],
        // Half a turn around z: RAS to LPS turns x and y back.
        quaternion: [0, 0, 1],
      })
    );
    const [image] = await loadImages(imageIds);

    expect(metaData.get('niftiVersion', imageIds[0])).toEqual({ version: 2 });
    expect(planeOf(imageIds[2])).toMatchObject({
      pixelSpacing: [2, 1],
      imagePositionPatient: [0, 0, 6],
    });
    planeOf(imageIds[0]).imageOrientationPatient.forEach((value, i) =>
      expect(value).toBeCloseTo([1, 0, 0, 0, 1, 0][i])
    );
    expect(image.getPixelData()[9]).toBe(9);
  });
});

describe('a NIfTI file of four dimensions', () => {
  const DIMS = [4, 3, 5, 3];
  const [columns, rows, slices, volumes] = DIMS;
  const frame = columns * rows;
  // Every voxel of the file has a value of its own.
  const raw = (i) => i + 1;
  const valueAt = (i, j, k, t) =>
    raw(i + columns * (j + rows * (k + slices * t)));
  const split = (imageIds) => utilities.splitImageIdsBy4DTags(imageIds);

  /** A dynamic volume of a file, with all its images. */
  async function dynamicVolumeOf(imageIds) {
    const volume = await volumeLoader.createAndCacheVolume(
      `cornerstoneStreamingDynamicImageVolume:nifti-${volumeCount++}`,
      { imageIds }
    );
    const loaded = [];
    const onLoaded = ({ detail }) => loaded.push(detail.dimensionGroupNumber);
    const type = Enums.Events.DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED;

    eventTarget.addEventListener(type, onLoaded);
    const { success } = await new Promise((resolve) => volume.load(resolve));
    eventTarget.removeEventListener(type, onLoaded);
    expect(success).toBe(true);

    return { volume, loaded };
  }

  it('gives the images of every volume, one volume after the other', async () => {
    const imageIds = await imageIdsOf(
      niftiFile({ type: 'INT16', raw, dims: DIMS, spacing: [1, 1, 2.5] })
    );
    const images = await loadImages(imageIds);

    expect(imageIds).toHaveLength(slices * volumes);
    images.forEach((image, i) => {
      const [k, t] = [i % slices, Math.floor(i / slices)];

      expect(image.getPixelData()[0]).toBe(valueAt(0, 0, k, t));
      expect(image.getPixelData()[frame - 1]).toBe(valueAt(3, 2, k, t));
      // The slices of each volume lie at the same places.
      expect(metaData.get('imagePlaneModule', imageIds[i])).toMatchObject({
        imagePositionPatient: [0, 0, 2.5 * k].map((value) =>
          expect.closeTo(value, 5)
        ),
        sliceLocation: 2.5 * k,
      });
    });
    expect(split(imageIds)).toEqual({
      splittingTag: 'TemporalPositionIdentifier',
      imageIdGroups: [0, 1, 2].map((t) =>
        imageIds.slice(t * slices, (t + 1) * slices)
      ),
    });
  });

  it.each([
    ['', {}],
    [', NIfTI-2', { version: 2 }],
    [', big-endian', { littleEndian: false }],
    [
      ', with the slices from the head to the feet',
      {
        affine: [
          [1, 0, 0, 0],
          [0, 1, 0, 0],
          [0, 0, -2, 50],
        ],
      },
    ],
  ])('makes a dimension group of each volume%s', async (_name, options) => {
    const imageIds = await imageIdsOf(
      niftiFile({ type: 'INT16', raw, dims: DIMS, ...options })
    );
    const { volume, loaded } = await dynamicVolumeOf(imageIds);
    const { voxelManager } = volume;

    expect(volume.dimensions).toEqual([columns, rows, slices]);
    expect(volume.numDimensionGroups).toBe(volumes);
    expect([...loaded].sort()).toEqual([1, 2, 3]);

    for (let t = 0; t < volumes; t++) {
      volume.dimensionGroupNumber = t + 1;
      const shown = volume.getCurrentDimensionGroupImageIds();

      expect([...shown].sort()).toEqual(
        imageIds.slice(t * slices, (t + 1) * slices).sort()
      );
      shown.forEach((imageId, k) => {
        const inFile = imageIds.indexOf(imageId) % slices;

        expect(voxelManager.getAtIJK(2, 1, k)).toBe(valueAt(2, 1, inFile, t));
      });
    }
  });

  it('does not open as a 3D volume, but each of its volumes does', async () => {
    const imageIds = await imageIdsOf(
      niftiFile({ type: 'INT16', raw, dims: DIMS, spacing: [1, 1, 2.5] })
    );
    const open3D = (ids) =>
      volumeLoader.createAndCacheVolume(
        `cornerstoneStreamingImageVolume:nifti-${volumeCount++}`,
        { imageIds: ids }
      );

    await expect(open3D(imageIds)).rejects.toThrow(
      'its 15 images are 3 dimension groups of a 4D series (TemporalPositionIdentifier). Give the volume an id with the scheme cornerstoneStreamingDynamicImageVolume:'
    );

    // Every second image: 3, 2 and 3 slices of the volumes, which no longer split.
    await expect(
      decimatedVolumeLoader('decimated', {
        imageIds: [...imageIds],
        ijkDecimation: [1, 1, 2],
      }).promise
    ).rejects.toThrow('its 15 images are 3 dimension groups');

    for (const [t, group] of split(imageIds).imageIdGroups.entries()) {
      const volume = await open3D(group);

      await new Promise((resolve) => volume.load(resolve));
      expect(volume.dimensions).toEqual([columns, rows, slices]);
      expect(volume.spacing[2]).toBeCloseTo(2.5, 5);
      expect(volume.voxelManager.getAtIJK(2, 1, 3)).toBe(valueAt(2, 1, 3, t));
    }
  });

  it('opens a compressed file', async () => {
    const url = serve(gzip(niftiFile({ type: 'UINT16', raw, dims: DIMS })), {
      compressed: true,
    });
    const imageIds = await createNiftiImageIdsAndCacheMetadata({ url });
    const last = await imageLoader.loadAndCacheImage(imageIds.at(-1));

    expect(imageIds).toHaveLength(slices * volumes);
    expect(last.getPixelData()[frame - 1]).toBe(valueAt(3, 2, 4, 2));
  });

  it('scales every volume the same way', async () => {
    const imageIds = await imageIdsOf(
      niftiFile({
        type: 'UINT8',
        slope: 2,
        dims: DIMS,
        // Only the last volume overflows a byte.
        raw: (i) => (i < 2 * slices * frame ? i % 100 : 200),
      })
    );
    const { volume } = await dynamicVolumeOf(imageIds);
    const { voxelManager } = volume;

    expect(voxelManager.getAtIndexAndDimensionGroup(7, 1)).toBe(14);
    expect(voxelManager.getAtIndexAndDimensionGroup(7, 3)).toBe(400);
    expect(
      new Set(imageIds.map((imageId) => cache.getImage(imageId).dataType))
    ).toEqual(new Set(['Float32Array']));
  });

  it('opens one slice over time', async () => {
    const imageIds = await imageIdsOf(
      niftiFile({ type: 'INT16', raw, dims: [4, 3, 1, 6] })
    );
    const { volume } = await dynamicVolumeOf(imageIds);

    expect(volume.dimensions).toEqual([4, 3, 1]);
    expect(volume.numDimensionGroups).toBe(6);
    expect(volume.voxelManager.getAtIndexAndDimensionGroup(5, 6)).toBe(
      raw(5 * frame + 5)
    );
  });

  it.each([
    ['one volume', { dims: [4, 3, 5, 1] }],
    ['a fourth dimension of 0', { dims: [4, 3, 5, 0], rank: 4 }],
    ['seven dimensions of which three count', { dims: [4, 3, 5], rank: 7 }],
    ['rubbish after the third dimension', { dims: [4, 3, 5, 9], rank: 3 }],
  ])('stays a series of three dimensions with %s', async (_name, options) => {
    const imageIds = await imageIdsOf(
      niftiFile({ type: 'INT16', raw, ...options })
    );

    expect(imageIds).toHaveLength(5);
    expect(split(imageIds)).toEqual({
      splittingTag: null,
      imageIdGroups: [imageIds],
    });
    expect(
      metaData.get('TemporalPositionIdentifier', imageIds[0])
    ).toBeUndefined();
  });
});

describe('a NIfTI file with more dimensions', () => {
  it('is not downloaded after its header', async () => {
    const file = niftiFile({
      type: 'FLOAT32',
      raw: (i) => i,
      dims: [16, 16, 8, 1, 3],
    });
    const url = serve(file);

    await expect(createNiftiImageIdsAndCacheMetadata({ url })).rejects.toThrow(
      'is not supported'
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(bytesSent(url)).toBeLessThan(1000);
  });

  it.each([
    ['a vector for each voxel', [4, 3, 5, 1, 3], '4 x 3 x 5 x 1 x 3'],
    ['a vector at each time', [4, 3, 5, 2, 3], '4 x 3 x 5 x 2 x 3'],
    ['a matrix without voxels', [1, 1, 1, 1, 6, 6], '1 x 1 x 1 x 1 x 6 x 6'],
    ['a seventh dimension', [4, 3, 5, 1, 1, 1, 2], '4 x 3 x 5 x 1 x 1 x 1 x 2'],
  ])('is refused by its dimensions: %s', async (_name, dims, stated) => {
    const file = niftiFile({ type: 'FLOAT32', raw: (i) => i, dims });

    await expect(imageIdsOf(file)).rejects.toThrow(
      `A NIfTI file with the dimensions ${stated} is not supported`
    );
    // The image loader refuses it as well, for ids that an application made.
    await expect(
      imageLoader.loadImage(`nifti:${serve(file)}?frame=0`)
    ).rejects.toThrow('is not supported');
  });
});

/** The bytes of a .nii.gz file. */
function gzip(file) {
  const bytes = gzipSync(new Uint8Array(file));
  return new Uint8Array(bytes).buffer;
}

describe('a compressed NIfTI file', () => {
  it.each([
    ['of many chunks', [64, 64, 3]],
    ['that is smaller than the longest header', [4, 4, 2]],
  ])('opens a file %s', async (_name, dims) => {
    // Noise, so that the compressed file is still long.
    const raw = (i) => (i * 7919) % 65521;
    const url = serve(gzip(niftiFile({ type: 'UINT16', raw, dims })), {
      compressed: true,
    });
    const imageIds = await createNiftiImageIdsAndCacheMetadata({ url });
    const images = await loadImages(imageIds);

    expect(images).toHaveLength(dims[2]);
    expect(images[1].getPixelData()[3]).toBe(raw(dims[0] * dims[1] + 3));
  });

  it.each([
    ['gzip at a blob URL', true, { url: 'blob:https://nifti.test/1f8b' }],
    ['gzip at a URL that ends in .nii', true, {}],
    ['gzip whose first chunk has one byte', true, { firstChunk: 1 }],
    ['plain data at a URL that ends in .gz', false, { compressed: true }],
    ['plain data whose first chunk has one byte', false, { firstChunk: 1 }],
    ['gzip at a relative URL', true, { url: '/files/scan.nii.gz' }],
    ['plain data at a relative URL', false, { url: 'files/scan.nii' }],
  ])('is told by its bytes: %s', async (_name, compressed, options) => {
    const file = niftiFile({ type: 'UINT16', raw: (i) => i });
    const url = serve(compressed ? gzip(file) : file, options);
    const imageIds = await createNiftiImageIdsAndCacheMetadata({ url });
    const images = await loadImages(imageIds);

    expect(images).toHaveLength(3);
    expect(images[2].getPixelData()[7]).toBe(2 * SLICE + 7);
  });

  it('rejects the metadata when the download breaks off', async () => {
    const file = gzip(niftiFile({ type: 'UINT16', raw: (i) => i }));
    const url = serve(file.slice(0, 20), { compressed: true, breaks: true });

    await expect(createNiftiImageIdsAndCacheMetadata({ url })).rejects.toThrow(
      'connection lost'
    );
  });

  it('rejects a small gzip file missing its trailer during header loading', async () => {
    const file = gzip(
      niftiFile({ type: 'UINT16', raw: (i) => i, dims: [4, 4, 2] })
    );
    const url = serve(file.slice(0, -8));
    await expect(
      createNiftiImageIdsAndCacheMetadata({ url })
    ).rejects.toThrow();
  });
});

describe('the event of a loaded file', () => {
  const file = niftiFile({ type: 'INT16', raw: (i) => i });
  const { NIFTI_VOLUME_LOADED, NIFTI_VOLUME_PROGRESS } = NiftiEnums.Events;
  let events;
  const onLoaded = ({ detail }) =>
    events.push(`loaded ${detail.data.volumeId}`);
  const onProgress = () => events.push('progress');

  beforeEach(() => {
    events = [];
    eventTarget.addEventListener(NIFTI_VOLUME_LOADED, onLoaded);
    eventTarget.addEventListener(NIFTI_VOLUME_PROGRESS, onProgress);
  });

  afterEach(() => {
    eventTarget.removeEventListener(NIFTI_VOLUME_LOADED, onLoaded);
    eventTarget.removeEventListener(NIFTI_VOLUME_PROGRESS, onProgress);
  });

  it('waits for the voxels, and comes once for all slices', async () => {
    const url = serve(file);
    const imageIds = await createNiftiImageIdsAndCacheMetadata({ url });

    expect(events).not.toContain(`loaded ${url}`);
    await loadImages(imageIds.slice(0, 2));
    expect(events.filter((event) => event !== 'progress')).toEqual([
      `loaded ${url}`,
    ]);
    expect(events.at(-1)).toBe(`loaded ${url}`);

    // The file is still held, so its last slice needs no download.
    events = [];
    await loadImages(imageIds);
    expect(events).toEqual([]);
  });

  it('comes for each file, also for a new download of one', async () => {
    const urls = [serve(file), serve(file)];

    for (const url of urls) {
      await loadImages(await createNiftiImageIdsAndCacheMetadata({ url }));
    }
    cache.purgeCache();
    await loadImages(
      await createNiftiImageIdsAndCacheMetadata({ url: urls[0] })
    );

    expect(events.filter((event) => event !== 'progress')).toEqual(
      [...urls, urls[0]].map((url) => `loaded ${url}`)
    );
  });

  it('does not come for a download that fails, and comes for the next', async () => {
    const url = serve(file);
    const [imageId] = await createNiftiImageIdsAndCacheMetadata({ url });

    replaceFile(url, new Error('offline'));
    await expect(imageLoader.loadImage(imageId)).rejects.toThrow();
    replaceFile(url, new ArrayBuffer(2000));
    await expect(imageLoader.loadImage(imageId)).rejects.toThrow();
    expect(events).not.toContain(`loaded ${url}`);

    replaceFile(url, file);
    await imageLoader.loadImage(imageId);
    expect(events).toContain(`loaded ${url}`);
  });

  it.each([
    ['a changed voxel', -9],
    ['a bad checksum', -8],
    ['a bad size', -4],
  ])(
    'rejects all slices of a gzip file with %s and allows a retry',
    async (_, offset) => {
      // A stored block keeps the voxel bytes intact. Flipping the last one
      // still gives a readable NIfTI header and the correct number of voxels.
      const good = new Uint8Array(gzipSync(new Uint8Array(file), { level: 0 }));
      const url = serve(good.buffer);
      const ids = await createNiftiImageIdsAndCacheMetadata({ url });
      const damaged = good.slice();
      damaged[damaged.length + offset] ^= 1;
      replaceFile(url, damaged.buffer);

      const results = await Promise.allSettled(
        ids.map((id) => imageLoader.loadAndCacheImage(id))
      );
      expect(results.map((result) => result.status)).toEqual(
        ids.map(() => 'rejected')
      );
      expect(results[0].reason.message).toMatch(/gzip/i);
      expect(events).not.toContain(`loaded ${url}`);
      for (const id of ids) {
        expect(cache.getImage(id)).toBeUndefined();
      }

      replaceFile(url, good.buffer);
      const images = await loadImages(ids);
      expect(images.at(-1).getPixelData().at(-1)).toBe(3 * SLICE - 1);
      expect(events.filter((event) => event === `loaded ${url}`)).toHaveLength(
        1
      );
    }
  );
});

describe('a NIfTI request that fails', () => {
  const metadataOf = (url) => createNiftiImageIdsAndCacheMetadata({ url });
  const file = niftiFile({ type: 'INT16', raw: (i) => i });

  it.each([
    ['the network fails', () => serve(new Error('offline')), /offline/],
    ['the server has no file', () => serve(), /404/],
    ['it is no NIfTI file', () => serve(new ArrayBuffer(2000)), /not a NIfTI/],
    ['it ends in the header', () => serve(file.slice(0, 100)), /Not enough/],
    ['it has one byte', () => serve(file.slice(0, 1)), /Not enough/],
    ['it is empty', () => serve(new ArrayBuffer(0)), /Not enough/],
    [
      'the download breaks off',
      () => serve(file.slice(0, 100), { breaks: true }),
      /connection lost/,
    ],
    [
      'its voxels have an unknown type',
      () => {
        const rgb = file.slice(0);
        new DataView(rgb).setInt16(70, 128, true);
        return serve(rgb);
      },
      /128 is not yet supported/,
    ],
  ])('rejects the metadata when %s', async (_name, url, message) => {
    await expect(metadataOf(url())).rejects.toThrow(message);
  });

  it('rejects every image that waits, and loads them later', async () => {
    const url = serve(file);
    const imageIds = await metadataOf(url);

    replaceFile(url, new Error('offline'));
    const failed = await Promise.allSettled(
      imageIds.map((imageId) => imageLoader.loadImage(imageId))
    );
    expect(failed.map(({ status }) => status)).toEqual(
      imageIds.map(() => 'rejected')
    );

    replaceFile(url, undefined);
    await expect(imageLoader.loadImage(imageIds[0])).rejects.toThrow('404');

    replaceFile(url, file);
    const [image] = await loadImages(imageIds);
    expect(image.getPixelData()[9]).toBe(9);
  });

  it.each([
    ['between two voxels', 0],
    ['inside a voxel', 1],
  ])(
    'gives the frames before the end of a file that ends %s',
    async (_name, more) => {
      const values = niftiFile({
        type: 'INT16',
        raw: (i) => i,
        dims: [4, 4, 4, 2],
      });
      const bytesPerFrame = 2 * 16;
      // Five frames and a half.
      const short = values.slice(
        0,
        values.byteLength - 2.5 * bytesPerFrame + more
      );

      for (const littleEndian of [true, false]) {
        const ending = littleEndian
          ? short
          : niftiFile({
              type: 'INT16',
              raw: (i) => i,
              dims: [4, 4, 4, 2],
              littleEndian,
            }).slice(0, short.byteLength);
        const imageIds = await imageIdsOf(ending);
        const results = await Promise.allSettled(
          imageIds.map((imageId) => imageLoader.loadImage(imageId))
        );

        expect(results.map(({ status }) => status)).toEqual([
          ...Array(5).fill('fulfilled'),
          ...Array(3).fill('rejected'),
        ]);
        expect(results[4].value.getPixelData()[15]).toBe(79);
        expect(results[5].reason.message).toMatch(
          'ends before the last voxel of frame 5'
        );
      }
    }
  );

  it('rejects an image whose headers cannot be made', async () => {
    const imageIds = await imageIdsOf(file);

    init({ beforeSend: () => Promise.reject(new Error('no token')) });
    await expect(imageLoader.loadImage(imageIds[0])).rejects.toThrow(
      'no token'
    );
  });
});
