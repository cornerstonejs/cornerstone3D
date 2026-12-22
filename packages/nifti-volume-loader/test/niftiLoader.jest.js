import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import {
  cache,
  imageLoader,
  metaData,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';
import { createNiftiImageIdsAndCacheMetadata, init } from '../src';
import { niftiFile } from './niftiFile';
import {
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

  it('reads the first volume of a 4D file, scaled by the range of all', async () => {
    const { imageIds, volume } = await volumeOf(
      niftiFile({
        type: 'UINT8',
        slope: 2,
        dims: [16, 16, 2, 3],
        // Only the last volume overflows a byte.
        raw: (i) => (i < 2 * SLICE ? i % 100 : 200),
      })
    );

    expect(imageIds).toHaveLength(2);
    expect(volume.voxelManager.getAtIndex(SLICE + 5)).toBe(
      2 * ((SLICE + 5) % 100)
    );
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

  it('rejects the metadata when the download breaks off', async () => {
    const file = gzip(niftiFile({ type: 'UINT16', raw: (i) => i }));
    const url = serve(file.slice(0, 20), { compressed: true, breaks: true });

    await expect(createNiftiImageIdsAndCacheMetadata({ url })).rejects.toThrow(
      'connection lost'
    );
  });
});

describe('a NIfTI request that fails', () => {
  const metadataOf = (url) => createNiftiImageIdsAndCacheMetadata({ url });
  const file = niftiFile({ type: 'INT16', raw: (i) => i });

  it.each([
    ['the network fails', () => serve(new Error('offline')), /offline/],
    ['the server has no file', () => serve(), /404/],
    ['it is no NIfTI file', () => serve(new ArrayBuffer(2000)), /not a NIfTI/],
    ['it ends in the header', () => serve(file.slice(0, 100)), /Not enough/],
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

  it('rejects an image whose headers cannot be made', async () => {
    const imageIds = await imageIdsOf(file);

    init({ beforeSend: () => Promise.reject(new Error('no token')) });
    await expect(imageLoader.loadImage(imageIds[0])).rejects.toThrow(
      'no token'
    );
  });
});
