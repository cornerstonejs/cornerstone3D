import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import cache from '../src/cache/cache';
import {
  registerVolumeLoader,
  registerUnknownVolumeLoader,
} from '../src/loaders/volumeLoader';
import {
  cornerstoneStreamingDynamicImageVolumeLoader as dynamicLoader,
  DYNAMIC_VOLUME_LOADER_SCHEME,
} from '../src/loaders/cornerstoneStreamingDynamicImageVolumeLoader';
import { OrientationAxis } from '../src/enums';
import * as metaData from '../src/metaData';
import { getDefaultVolumeId } from '../src/utilities/getDefaultVolumeId';
import {
  isRegularVolumeGrid,
  isValidVolume,
} from '../src/utilities/isValidVolume';
import { PlanarRenderPathDecisionService } from '../src/RenderingEngine/Viewports/Planar/PlanarRenderPathDecisionService';
import { getRenderBackendSlotForRenderMode } from '../src/RenderingEngine/helpers/renderBackendRegistry';

/**
 * The positions along the scan axis, in mm, of the images of each test
 * series, by the name in its image ids.
 */
const SERIES_POSITIONS = {
  grid: [0, 2, 4, 6, 8],
  shuffled: [4, 0, 8, 2, 6],
  within: [0, 2.3, 4, 6.2, 8],
  uneven: [0, 2, 4, 6, 12],
  missing: [0, 2, 4, 8, 10],
  repeated: [0, 2, 2, 4, 6],
  single: [3],
  nogrid: [0, 2, 4, 6, 8],
  dynamic: [0, 2, 4, 0, 2, 4],
  threeScans: [0, 2, 4, 6, 0, 2, 4, 6, 0, 2, 4, 6],
  shorterScan: [0, 2, 4, 6, 0, 2, 4, 6, 0, 2],
  onePosition: [4, 4, 4],
  overlapping: [0, 2, 4, 6, 6, 8, 10, 12],
  tilt: [6, 4, 2, 0],
  tiltedGap: [0, 2, 4, 6, 12],
  shiftedGap: [0, 2, 4, 6, 12],
  jitter: [2, 0, 6, 4],
  displaced: [0, 2, 4, 6, 8],
  block: Array.from({ length: 172 }, (_, i) => 2 * i),
};

/** The image ids of a test series. */
function imageIdsOf(name) {
  return SERIES_POSITIONS[name].map((_, index) => `test:${name}:${index}`);
}

/**
 * The metadata of the images of the test series: axial images of 64 by 64
 * at the positions of `SERIES_POSITIONS`. The series `nogrid` has one image
 * of another size, so its images form no volume.
 */
function seriesMetaDataProvider(type, imageId) {
  const [scheme, name, index] = String(imageId).split(':');

  if (scheme !== 'test' || !SERIES_POSITIONS[name]) {
    return;
  }

  if (type === 'generalSeriesModule') {
    return { modality: 'CT', seriesInstanceUID: name };
  }

  if (type !== 'imagePlaneModule') {
    return;
  }

  const rows = name === 'nogrid' && Number(index) === 2 ? 32 : 64;
  const z = SERIES_POSITIONS[name][Number(index)];
  const x =
    name === 'block' && Number(index) >= 162
      ? 1
      : (name === 'displaced' || name === 'shiftedGap') && z === 4
        ? 1
        : name === 'jitter' && z === 2
          ? 0.01
          : 0;
  const y = ['tilt', 'tiltedGap', 'shiftedGap', 'displaced'].includes(name)
    ? -0.25 * z
    : 0;

  return {
    rows,
    columns: 64,
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    rowCosines: [1, 0, 0],
    columnCosines: [0, 1, 0],
    imagePositionPatient: [x, y, z],
    pixelSpacing: [1, 1],
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    frameOfReferenceUID: 'mountWithoutModeFrame',
  };
}

const VECTORS_OF_IMAGES = {
  viewPlaneNormal: [0, 0, -1],
  viewUp: [0, -1, 0],
};
const VECTORS_OBLIQUE = {
  viewPlaneNormal: [0.6, 0, -0.8],
  viewUp: [0, -1, 0],
};

/** The orientations of the mount table, by the name of their column. */
const ORIENTATIONS = {
  none: undefined,
  acquisition: OrientationAxis.ACQUISITION,
  'the plane of the images by name': OrientationAxis.AXIAL,
  'another plane': OrientationAxis.SAGITTAL,
  'a reformat name': OrientationAxis.AXIAL_REFORMAT,
  'vectors of the plane of the images': VECTORS_OF_IMAGES,
  'other vectors': VECTORS_OBLIQUE,
};

const ERROR = 'Non-acquisition rendering requires a valid volume dataset';

/**
 * The mount table: for each data and each slab, what each orientation
 * gives. `frame` and `gpuVolume` are the slot of `registerRenderBackend()`
 * whose render mode the decision picks (with no volume loaded yet the volume
 * path is `gpuVolume`; the viewport decides between `cpu` and `gpuVolume`
 * again after the load), `error` is the message of the mount that fails.
 */
const MOUNT_TABLE = [
  {
    data: 'a grid',
    slab: 0,
    gives: [
      'frame',
      'frame',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
    ],
  },
  {
    data: 'a grid',
    slab: 10,
    gives: [
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
    ],
  },
  {
    data: 'no grid',
    slab: 0,
    gives: ['frame', 'frame', 'frame', 'error', 'error', 'error', 'error'],
  },
  {
    data: 'no grid',
    slab: 10,
    gives: ['frame', 'frame', 'frame', 'error', 'error', 'error', 'error'],
  },
  {
    data: 'several scans',
    slab: 0,
    gives: ['frame', 'frame', 'frame', 'error', 'error', 'error', 'error'],
  },
  {
    data: 'several scans',
    slab: 10,
    gives: ['frame', 'frame', 'frame', 'error', 'error', 'error', 'error'],
  },
  {
    data: '4D',
    slab: 0,
    gives: [
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
    ],
  },
  {
    data: '4D',
    slab: 10,
    gives: [
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
    ],
  },
  {
    data: 'volume only',
    slab: 0,
    gives: [
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
    ],
  },
  {
    data: 'volume only',
    slab: 10,
    gives: [
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
      'gpuVolume',
    ],
  },
];

describe('a planar mount decides its render path with no mode', () => {
  const cachedVolumes = new Map();
  let service;
  let dataSets;

  beforeEach(() => {
    metaData.addProvider(seriesMetaDataProvider, 20000);
    service = new PlanarRenderPathDecisionService();
    jest
      .spyOn(cache, 'getVolume')
      .mockImplementation((volumeId) => cachedVolumes.get(volumeId));
    cachedVolumes.set('dynamic-volume', {
      volumeId: 'dynamic-volume',
      imageIds: imageIdsOf('dynamic'),
      isDynamicVolume: () => true,
    });
    cachedVolumes.set('map-volume', {
      volumeId: 'map-volume',
      imageIds: imageIdsOf('grid'),
      isDynamicVolume: () => false,
    });
    dataSets = {
      'a grid': { imageIds: imageIdsOf('grid') },
      'no grid': { imageIds: imageIdsOf('nogrid') },
      'several scans': { imageIds: imageIdsOf('threeScans') },
      '4D': { imageIds: imageIdsOf('dynamic'), volumeId: 'dynamic-volume' },
      'volume only': {
        imageIds: imageIdsOf('grid'),
        volumeId: 'map-volume',
        volumeOnly: true,
      },
    };
  });

  afterEach(() => {
    cachedVolumes.clear();
    metaData.removeProvider(seriesMetaDataProvider);
    jest.restoreAllMocks();
  });

  it('uses the effective loader on a cold acquisition mount and the volume on a warm mount', () => {
    const imageIds = imageIdsOf('grid');
    const slot = (volumeId, override) =>
      getRenderBackendSlotForRenderMode(
        service.select({ imageIds, volumeId }, { volumeId: override })
          .renderMode
      );
    const builtIn = DYNAMIC_VOLUME_LOADER_SCHEME + ':test';
    const custom = 'study4d:test';
    const replacement = jest.fn();
    registerVolumeLoader('study4d', dynamicLoader);
    const previous = registerUnknownVolumeLoader(dynamicLoader);
    try {
      expect(slot(custom)).toBe('gpuVolume');
      expect(slot(builtIn)).toBe('gpuVolume');
      expect(slot('other:study')).toBe('gpuVolume');
      expect(slot(undefined)).toBe('frame');
      registerVolumeLoader(DYNAMIC_VOLUME_LOADER_SCHEME, replacement);
      expect(slot(builtIn)).toBe('gpuVolume');
      expect(slot(builtIn, custom)).toBe('gpuVolume');
      registerVolumeLoader('study4d', replacement);
      expect(slot(custom)).toBe('frame');
      expect(slot(custom, builtIn)).toBe('gpuVolume');
      registerVolumeLoader('study4d', dynamicLoader);
      cachedVolumes.set(custom, { isDynamicVolume: () => false });
      expect(slot(custom)).toBe('frame');
      expect(replacement).not.toHaveBeenCalled();
    } finally {
      registerUnknownVolumeLoader(previous);
      registerVolumeLoader(DYNAMIC_VOLUME_LOADER_SCHEME, dynamicLoader);
    }
  });

  /** The backend slot of the path of a mount, or `error` with its message. */
  function mount(data, orientation, slabThickness) {
    const options = { orientation, slabThickness };

    try {
      const { renderMode } = service.select(dataSets[data], options);

      expect(service.canRender(dataSets[data], options)).toBe(true);

      return getRenderBackendSlotForRenderMode(renderMode);
    } catch (error) {
      expect(error.message).toContain(ERROR);
      expect(service.canRender(dataSets[data], options)).toBe(false);

      return 'error';
    }
  }

  MOUNT_TABLE.forEach(({ data, slab, gives }) => {
    Object.entries(ORIENTATIONS).forEach(([name, orientation], column) => {
      it(`${data}, ${slab ? `a slab of ${slab} mm` : 'no slab'}, orientation ${name}: ${gives[column]}`, () => {
        expect(mount(data, orientation, slab)).toBe(gives[column]);
      });
    });
  });

  it('has no mode: an option of that name changes nothing', () => {
    const grid = dataSets['a grid'];

    expect(
      getRenderBackendSlotForRenderMode(
        service.select(grid, { mode: 'volume' }).renderMode
      )
    ).toBe('frame');
    expect(
      getRenderBackendSlotForRenderMode(
        service.select(grid, {
          mode: 'stack',
          orientation: OrientationAxis.SAGITTAL,
        }).renderMode
      )
    ).toBe('gpuVolume');
  });

  it('takes the volume path in the plane of the images for a display set that the viewport prefers on it, when its images form a volume', () => {
    expect(
      getRenderBackendSlotForRenderMode(
        service.select(dataSets['a grid'], { preferVolumePath: true })
          .renderMode
      )
    ).toBe('gpuVolume');
    expect(
      getRenderBackendSlotForRenderMode(
        service.select(dataSets['no grid'], { preferVolumePath: true })
          .renderMode
      )
    ).toBe('frame');
  });

  it('keeps a display set on its images with selectFramePath, whatever its slab says', () => {
    const path = service.selectFramePath(dataSets['a grid'], {
      slabThickness: 10,
      orientation: OrientationAxis.SAGITTAL,
    });

    expect(getRenderBackendSlotForRenderMode(path.renderMode)).toBe('frame');
    expect(path.volumeId).toBe(getDefaultVolumeId(imageIdsOf('grid')));
  });

  it('says which orientations are the plane of the images: none, ACQUISITION and the name of their axis', () => {
    const grid = dataSets['a grid'];

    expect(service.showsPlaneOfImages(grid, undefined)).toBe(true);
    expect(service.showsPlaneOfImages(grid, OrientationAxis.ACQUISITION)).toBe(
      true
    );
    expect(service.showsPlaneOfImages(grid, OrientationAxis.AXIAL)).toBe(true);
    expect(service.showsPlaneOfImages(grid, OrientationAxis.SAGITTAL)).toBe(
      false
    );
    expect(service.showsPlaneOfImages(grid, VECTORS_OF_IMAGES)).toBe(false);
  });
});

describe('the images that a planar viewport moves to the volume by itself', () => {
  let service;

  beforeEach(() => {
    metaData.addProvider(seriesMetaDataProvider, 20000);
    service = new PlanarRenderPathDecisionService();
  });

  afterEach(() => {
    metaData.removeProvider(seriesMetaDataProvider);
    jest.restoreAllMocks();
  });

  [
    ['grid', true, 'even spacing'],
    ['shuffled', true, 'even spacing, registered in another order'],
    ['within', true, 'gaps within 20% of the spacing'],
    ['tilt', true, 'uniform lateral travel in reverse order'],
    ['jitter', true, 'rounded positions in arbitrary order'],
    ['displaced', false, 'a shifted intermediate frame on a tilted grid'],
    ['block', false, 'the last 10 of 172 frames shifted by 1 mm'],
    ['single', true, 'one image'],
    ['uneven', false, 'one gap of three times the spacing'],
    ['missing', false, 'a missing slice'],
    ['repeated', false, 'two images at one position'],
    ['dynamic', false, 'the images of two dimension groups'],
    ['nogrid', false, 'an image of another size'],
  ].forEach(([name, regular, what]) => {
    it(`${regular ? 'takes' : 'refuses'} a series with ${what}`, () => {
      const imageIds = imageIdsOf(name);

      expect(isRegularVolumeGrid(imageIds)).toBe(regular);
      expect(service.canMoveToVolumePath({ imageIds })).toBe(regular);
    });
  });

  it.each([
    [2, true],
    [1, false],
  ])(
    'checks the actual in-plane drift of oblique positions rounded to %i decimal places',
    (digits, regular) => {
      const c = Math.cos(Math.PI / 12);
      const s = Math.sin(Math.PI / 12);
      const ids = Array.from({ length: 24 }, (_, i) => 'oblique:' + i);
      const provider = (type, id) => {
        const i = ids.indexOf(id);
        if (i < 0) return;
        const base = seriesMetaDataProvider(type, 'test:grid:0');
        if (type !== 'imagePlaneModule') return base;
        const z = 2.5 * i;
        return {
          ...base,
          imageOrientationPatient: [1, 0, 0, 0, c, s],
          columnCosines: [0, c, s],
          imagePositionPatient: [0, -s * z, 17 + c * z].map((n) =>
            Number(n.toFixed(digits))
          ),
          pixelSpacing: [0.7, 0.7],
          rowPixelSpacing: 0.7,
          columnPixelSpacing: 0.7,
        };
      };
      metaData.addProvider(provider, 21000);
      try {
        expect(service.canRender({ imageIds: ids })).toBe(true);
        expect(service.canMoveToVolumePath({ imageIds: ids })).toBe(regular);
        expect(
          service.canRender(
            { imageIds: ids },
            { orientation: OrientationAxis.SAGITTAL }
          )
        ).toBe(regular);
      } finally {
        metaData.removeProvider(provider);
      }
    }
  );

  it('keeps shifted frames available in acquisition and refuses automatic cuts and slabs', () => {
    const data = { imageIds: imageIdsOf('displaced') };
    expect(service.canRender(data)).toBe(true);
    for (const options of [
      { orientation: OrientationAxis.SAGITTAL },
      { slabThickness: 8 },
    ]) {
      expect(service.canRender(data, options)).toBe(false);
      expect(() => service.select(data, options)).toThrow(/valid volume/);
    }
  });

  it('is stricter than the mount: a series with uneven spacing is a valid volume for a mount by name', () => {
    const imageIds = imageIdsOf('uneven');

    expect(isValidVolume(imageIds)).toBe(true);
    expect(isRegularVolumeGrid(imageIds)).toBe(false);
    expect(
      service.canRender({ imageIds }, { orientation: OrientationAxis.SAGITTAL })
    ).toBe(true);
  });

  it.each([
    ['tiltedGap', true],
    ['shiftedGap', false],
  ])(
    'distinguishes travel along the tilt from a sideways jump in %s',
    (name, allowedByName) => {
      const data = { imageIds: imageIdsOf(name) };
      expect(service.canRender(data)).toBe(true);
      expect(service.canMoveToVolumePath(data)).toBe(false);
      expect(
        service.canRender(data, { orientation: OrientationAxis.SAGITTAL })
      ).toBe(allowedByName);
    }
  );

  describe('several scans of the same positions in one series', () => {
    const sagittal = { orientation: OrientationAxis.SAGITTAL };

    it.each([
      ['threeScans', 4],
      ['shorterScan', 4],
    ])('are no volume, and the error of %s says why', (name, positions) => {
      const imageIds = imageIdsOf(name);

      expect(service.canRender({ imageIds }, sagittal)).toBe(false);
      expect(() => service.select({ imageIds }, sagittal)).toThrow(
        `its ${imageIds.length} images lie at ${positions} positions`
      );
    });

    it.each([
      ['repeated', 'one image that is there twice'],
      ['overlapping', 'two scans that share one position'],
      ['uneven', 'a wide gap'],
      ['onePosition', 'frames at one position only'],
    ])('do not count %s: %s', (name) => {
      const imageIds = imageIdsOf(name);

      expect(service.canRender({ imageIds }, sagittal)).toBe(true);
    });

    it('stay a volume that the application made, or that the 4D loader makes', () => {
      const imageIds = imageIdsOf('threeScans');

      expect(
        service.canRender(
          { imageIds, volumeId: `${DYNAMIC_VOLUME_LOADER_SCHEME}:scans` },
          sagittal
        )
      ).toBe(true);

      jest
        .spyOn(cache, 'getVolume')
        .mockImplementation((volumeId) =>
          volumeId === 'made-by-the-application' ? { volumeId } : undefined
        );
      expect(
        service.canRender(
          { imageIds, volumeId: 'made-by-the-application' },
          sagittal
        )
      ).toBe(true);
    });

    it('leave a series whose tags give the time points to the loader, which names them', () => {
      const imageIds = imageIdsOf('threeScans');
      const provider = (type, imageId) => {
        const index = imageIds.indexOf(imageId);

        return type === 'instance' && index >= 0
          ? { TemporalPositionIdentifier: 1 + Math.floor(index / 4) }
          : undefined;
      };

      metaData.addProvider(provider, 21000);
      try {
        expect(service.canRender({ imageIds }, sagittal)).toBe(true);
      } finally {
        metaData.removeProvider(provider);
      }
    });
  });

  it('moves a series that is no regular grid when the display set names a volume of the cache', () => {
    const imageIds = imageIdsOf('uneven');

    jest
      .spyOn(cache, 'getVolume')
      .mockImplementation((volumeId) =>
        volumeId === 'made-by-the-application' ? { volumeId } : undefined
      );

    expect(
      service.canMoveToVolumePath({
        imageIds,
        volumeId: 'made-by-the-application',
      })
    ).toBe(true);
    expect(
      service.canMoveToVolumePath(
        { imageIds },
        { volumeId: 'made-by-the-application' }
      )
    ).toBe(true);
    expect(service.canMoveToVolumePath({ imageIds })).toBe(false);
  });

  it('never moves an image overlay in world coordinates', () => {
    expect(
      service.canMoveToVolumePath({
        imageIds: imageIdsOf('grid'),
        useWorldCoordinateImageData: true,
      })
    ).toBe(false);
  });
});
