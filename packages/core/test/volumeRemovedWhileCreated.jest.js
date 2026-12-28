import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import { displaySetRegistry } from '@cornerstonejs/metadata';

import cache from '../src/cache/cache';
import ImageVolume from '../src/cache/classes/ImageVolume';
import StreamingImageVolume from '../src/cache/classes/StreamingImageVolume';
import Events from '../src/enums/Events';
import eventTarget from '../src/eventTarget';
import * as imageLoader from '../src/loaders/imageLoader';
import * as volumeLoader from '../src/loaders/volumeLoader';
import { cornerstoneStreamingImageVolumeLoader } from '../src/loaders/cornerstoneStreamingImageVolumeLoader';
import * as metaData from '../src/metaData';
import imageLoadPoolManager from '../src/requestPool/imageLoadPoolManager';
import VoxelManager from '../src/utilities/VoxelManager';
import VolumeViewport3D from '../src/RenderingEngine/Viewports/Volume3D/VolumeViewport3D';
import renderingEngineCache from '../src/RenderingEngine/renderingEngineCache';
import { createCpuViewport, destroyViewport } from './utils/cpuPlanarViewport';

// The streaming loader waits for the headers of three files of a wadouri
// series, and the user can leave the study meanwhile. A volume that the cache
// dropped must not load its series, whoever still holds it.

const COUNT = 12;
const SCHEME = 'cornerstoneStreamingImageVolume';
const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const series = (name) =>
  Array.from({ length: COUNT }, (_, k) => `wadouri:https://host/${name}/${k}`);

let requested;
let held;
let hold;
const maxNumRequests = { ...imageLoadPoolManager.maxNumRequests };

function release() {
  hold = false;
  held.splice(0).forEach((deliver) => deliver());
}

function makeImage(imageId) {
  const pixels = new Int16Array(16).fill(7);

  return {
    imageId,
    width: 4,
    height: 4,
    rows: 4,
    columns: 4,
    numberOfComponents: 1,
    slope: 1,
    intercept: 0,
    windowCenter: 50,
    windowWidth: 100,
    minPixelValue: 7,
    maxPixelValue: 7,
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    dataType: 'Int16Array',
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    voxelManager: VoxelManager.createImageVoxelManager({
      width: 4,
      height: 4,
      scalarData: pixels,
      numberOfComponents: 1,
    }),
  };
}

function headers(type, imageId) {
  if (typeof imageId !== 'string' || !imageId.startsWith('wadouri:')) {
    return;
  }

  return {
    imagePlaneModule: {
      rows: 4,
      columns: 4,
      frameOfReferenceUID: 'frame',
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      imagePositionPatient: [0, 0, Number(imageId.split('/').pop())],
      pixelSpacing: [1, 1],
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      sliceThickness: 1,
    },
    imagePixelModule: {
      rows: 4,
      columns: 4,
      bitsAllocated: 16,
      bitsStored: 16,
      highBit: 15,
      samplesPerPixel: 1,
      pixelRepresentation: 1,
      photometricInterpretation: 'MONOCHROME2',
    },
    generalSeriesModule: { modality: 'MR', seriesInstanceUID: '1.2' },
    voiLutModule: { windowCenter: [50], windowWidth: [100] },
    modalityLutModule: { rescaleSlope: 1, rescaleIntercept: 0 },
  }[type];
}

function listen(event) {
  const details = [];
  const listener = ({ detail }) => details.push(detail);

  eventTarget.addEventListener(event, listener);

  return {
    details,
    stop: () => eventTarget.removeEventListener(event, listener),
  };
}

beforeEach(() => {
  requested = [];
  held = [];
  hold = true;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  metaData.addProvider(headers, 10000);
  volumeLoader.registerVolumeLoader(
    SCHEME,
    cornerstoneStreamingImageVolumeLoader
  );
  imageLoader.registerImageLoader('wadouri', (imageId) => {
    requested.push(imageId);

    return {
      promise: new Promise((resolve) => {
        const deliver = () => resolve(makeImage(imageId));

        hold ? held.push(deliver) : setTimeout(deliver, 1);
      }),
    };
  });
});

afterEach(async () => {
  release();
  cache.purgeCache();
  await wait();
  imageLoader.unregisterAllImageLoaders();
  metaData.removeProvider(headers);
  imageLoadPoolManager.maxNumRequests = { ...maxNumRequests };
  jest.restoreAllMocks();
});

describe('a volume that leaves the cache before its loader made it', () => {
  const create = (name) =>
    volumeLoader.createAndCacheVolume(`${SCHEME}:${name}`, {
      imageIds: series(name),
    });

  it('rejects the request at once and loads nothing more', async () => {
    const loaded = listen(Events.VOLUME_LOADED);
    const failed = listen(Events.VOLUME_LOADED_FAILED);
    const waiting = create('left').then((volume) => volume.load());
    const other = volumeLoader.loadVolume(`${SCHEME}:left`);
    await wait();
    expect(requested).toHaveLength(3);

    cache.purgeCache();

    const aborted = {
      name: 'AbortError',
      message: expect.stringContaining(`${SCHEME}:left`),
    };
    await expect(waiting).rejects.toMatchObject(aborted);
    await expect(other).rejects.toMatchObject(aborted);
    release();
    await wait(30);
    loaded.stop();
    failed.stop();
    expect(requested).toHaveLength(3);
    expect(cache.getVolume(`${SCHEME}:left`)).toBeUndefined();
    expect(cache.getCacheSize()).toBe(0);
    expect(loaded.details).toEqual([]);
    expect(failed.details.map(({ volumeId }) => volumeId)).toEqual([
      `${SCHEME}:left`,
    ]);
  });

  it('takes back the headers that still wait in a busy request pool', async () => {
    let finish;
    const busy = new Promise((resolve) => (finish = resolve));
    imageLoadPoolManager.maxNumRequests = { ...maxNumRequests, prefetch: 1 };
    imageLoadPoolManager.addRequest(() => busy, 'prefetch', {}, 0);
    const waiting = create('queued');
    await wait();
    expect(requested).toEqual([]);

    cache.purgeCache();
    finish();
    release();

    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    await wait(30);
    expect(requested).toEqual([]);
  });

  it('serves a new request for the same id, whatever the old one does', async () => {
    const old = create('again');
    old.catch(() => undefined);
    await wait();
    cache.purgeCache();
    const again = create('again');
    release();

    const volume = await again;
    volume.load();
    await wait(60);

    await expect(old).rejects.toMatchObject({ name: 'AbortError' });
    expect(cache.getVolume(`${SCHEME}:again`)).toBe(volume);
    expect(volume.loadStatus.loaded).toBe(true);
    expect(volume.voxelManager.getAtIJK(1, 1, 5)).toBe(7);
  });

  it('is not among the volumes of the cache while it is made', async () => {
    const ready = new ImageVolume({
      volumeId: 'ready',
      metadata: {},
      dimensions: [4, 4, 1],
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      imageIds: ['ready:0'],
      dataType: 'Int16Array',
      numberOfComponents: 1,
      referencedVolumeId: 'source',
    });
    const waiting = create('ready-too');
    waiting.catch(() => undefined);
    cache.putVolumeSync('ready', ready);

    expect(cache.getVolumes()).toEqual([ready]);
    expect(cache.filterVolumesByReferenceId('source')).toEqual([ready]);
    // A partial id must not stop at the volume that is not there yet.
    expect(cache.getVolume('read', true)).toBe(ready);
    release();
    await wait(30);
    expect(cache.getVolumes()).toHaveLength(2);
  });

  it('widens a voxel write of another volume while it is made', async () => {
    const pixels = new Int16Array(16).fill(40);
    cache.putImageSync('ct:0', {
      ...makeImage('ct:0'),
      getPixelData: () => pixels,
      voxelManager: VoxelManager.createImageVoxelManager({
        width: 4,
        height: 4,
        scalarData: pixels,
        numberOfComponents: 1,
      }),
    });
    const waiting = create('pending');
    waiting.catch(() => undefined);
    const ct = new ImageVolume({
      volumeId: 'ct',
      metadata: { Modality: 'CT' },
      dimensions: [4, 4, 1],
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      imageIds: ['ct:0'],
      dataType: 'Float32Array',
      numberOfComponents: 1,
    });
    ct.imageData.set({ dataType: 'Int16Array' }, true);
    cache.putVolumeSync('ct', ct);

    ct.voxelManager.setAtIJK(1, 1, 0, 12.5);

    expect(ct.voxelManager.getAtIJK(1, 1, 0)).toBe(12.5);
    expect(ct.imageData.get('dataType').dataType).toBe('Float32Array');
  });
});

describe('a volume that left the cache', () => {
  function makeVolume(name) {
    const imageIds = series(name);

    return new StreamingImageVolume(
      {
        volumeId: name,
        metadata: {},
        dimensions: [4, 4, COUNT],
        spacing: [1, 1, 1],
        origin: [0, 0, 0],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        imageIds,
        dataType: 'Int16Array',
        numberOfComponents: 1,
      },
      {
        loadStatus: {
          loaded: false,
          loading: false,
          cancelled: false,
          callbacks: [],
        },
      }
    );
  }

  beforeEach(() => release());

  it('starts no load, by any of its ways', async () => {
    const volume = makeVolume('gone');
    cache.putVolumeSync('gone', volume);
    const [request] = volume.getImageLoadRequests(5);
    cache.removeVolumeLoadObject('gone');
    expect(cache.isVolumeRemoved(volume)).toBe(true);

    const callback = jest.fn();
    volume.load(callback);
    volume.loadImages();
    request.callLoadImage(
      request.imageId,
      request.imageIdIndex,
      request.options
    );
    await wait(30);

    expect(volume.getImageLoadRequests(5)).toEqual([]);
    expect(requested).toEqual([]);
    expect(callback).not.toHaveBeenCalled();
  });

  it('cannot start again from a listener of its cancellation', async () => {
    const volume = makeVolume('restart');
    const restart = () => volume.load();
    cache.putVolumeSync('restart', volume);
    volume.load();
    eventTarget.addEventListener(
      Events.IMAGE_VOLUME_LOADING_CANCELLED,
      restart
    );
    cache.removeVolumeLoadObject('restart');
    eventTarget.removeEventListener(
      Events.IMAGE_VOLUME_LOADING_CANCELLED,
      restart
    );

    expect(volume.loadStatus.loading).toBe(false);
    expect(volume.loadStatus.cancelled).toBe(true);
  });

  it('loads after the application puts it into the cache again', async () => {
    const volume = makeVolume('back');
    cache.putVolumeSync('back', volume);
    cache.removeVolumeLoadObject('back');
    cache.putVolumeSync('back', volume);
    expect(cache.isVolumeRemoved(volume)).toBe(false);

    volume.load();
    await wait(60);

    expect(volume.loadStatus.loaded).toBe(true);
  });

  it('does not stop a volume that never was in the cache', async () => {
    const volume = makeVolume('uncached');

    volume.load();
    await wait(60);

    expect(volume.loadStatus.loaded).toBe(true);
  });

  it('is refused too when an application made its load object', async () => {
    const volume = makeVolume('manual');
    let resolve;
    const promise = new Promise((done) => (resolve = done));
    const stored = cache.putVolumeLoadObject('manual', { promise });
    cache.removeVolumeLoadObject('manual');
    resolve(volume);
    await stored;

    volume.load();
    await wait(30);

    expect(requested).toEqual([]);
  });
});

describe('a mount that waits for its volume', () => {
  let viewport;

  beforeEach(() => {
    viewport = createCpuViewport('pane');
    displaySetRegistry.add('study', { imageIds: series('mount') });
  });

  afterEach(() => {
    if (!viewport.isDestroyed) {
      destroyViewport(viewport);
    }
    displaySetRegistry.clear();
  });

  const mounts = {
    setDisplaySets: () =>
      viewport.setDisplaySets({
        displaySetId: 'study',
        options: { orientation: 'sagittal' },
      }),
    addDisplaySet: () =>
      viewport.addDisplaySet('study', { orientation: 'sagittal' }),
  };

  it.each(Object.keys(mounts))(
    'ends %s quietly when the pane closed with the study',
    async (name) => {
      const mount = mounts[name]();
      await wait();
      expect(requested).toHaveLength(3);

      destroyViewport(viewport);
      cache.purgeCache();
      release();

      await expect(mount).resolves.toBeUndefined();
      await wait(30);
      expect(requested).toHaveLength(3);
      expect(cache.getCacheSize()).toBe(0);
    }
  );

  it.each(Object.keys(mounts))(
    'rejects %s of a pane that is still open',
    async (name) => {
      const mount = mounts[name]();
      await wait();

      cache.purgeCache();
      release();

      await expect(mount).rejects.toMatchObject({ name: 'AbortError' });
      await wait(30);
      expect(requested).toHaveLength(3);
      expect(viewport.getDisplaySets()).toEqual([]);
    }
  );

  it('does the same on a 3D pane', async () => {
    const renderer = vtkRenderer.newInstance();
    const engine = {
      id: 'engine-3d',
      getRenderer: () => renderer,
      getViewports: () => [],
      renderViewport() {},
    };
    renderingEngineCache.set(engine);
    const open = () =>
      new VolumeViewport3D({
        id: 'pane-3d',
        element: document.createElement('div'),
        renderingEngineId: engine.id,
        canvas: document.createElement('canvas'),
        sWidth: 64,
        sHeight: 64,
        defaultOptions: {},
      });
    const closed = open();
    const closedMount = closed.setDisplaySets({ displaySetId: 'study' });
    await wait();
    closed.destroy();
    cache.purgeCache();
    await expect(closedMount).resolves.toBeUndefined();

    const shown = open();
    const shownMount = shown.setDisplaySets({ displaySetId: 'study' });
    await wait();
    cache.purgeCache();
    await expect(shownMount).rejects.toMatchObject({ name: 'AbortError' });
    shown.destroy();
    renderingEngineCache.delete(engine.id);
  });
});
