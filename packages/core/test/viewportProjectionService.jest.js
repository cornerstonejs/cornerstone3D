import {
  ViewportProjectionService,
  viewportProjection,
} from '../src/RenderingEngine/Viewports';
import { ViewportType } from '../src/enums';
import VideoViewport from '../src/RenderingEngine/Viewports/Video/VideoViewport';
import VideoResolvedView from '../src/RenderingEngine/Viewports/Video/VideoResolvedView';
import ECGViewport from '../src/RenderingEngine/Viewports/ECG/ECGViewport';
import ECGResolvedView from '../src/RenderingEngine/Viewports/ECG/ECGResolvedView';
import WSIViewport from '../src/RenderingEngine/Viewports/WSI/WSIViewport';
import VolumeViewport3D from '../src/RenderingEngine/Viewports/Volume3D/VolumeViewport3D';
import BaseViewport from '../src/RenderingEngine/Viewports/BaseViewport';
import { displaySetRegistry } from '@cornerstonejs/metadata';

function createAdapter(id, viewportTypes = ['testViewport']) {
  return {
    id,
    viewportTypes,
    getSnapshot: jest.fn((request) => ({
      adapterId: id,
      kind: id,
      metrics: {
        requestedDisplaySetId: request.displaySetId,
      },
      spaces: {},
      viewportType: request.viewportType ?? request.viewport?.type,
    })),
    getFraming: jest.fn((snapshot) => ({
      adapterId: snapshot.adapterId,
      requestedDisplaySetId: snapshot.metrics.requestedDisplaySetId,
    })),
    withFraming: jest.fn((_snapshot, framing) => ({
      adapterId: id,
      framing,
    })),
  };
}

function setElementSize(element, width, height) {
  Object.defineProperty(element, 'clientWidth', {
    configurable: true,
    value: width,
  });
  Object.defineProperty(element, 'clientHeight', {
    configurable: true,
    value: height,
  });
}

function createVideoResolvedView(viewState) {
  return new VideoResolvedView({
    viewState,
    containerHeight: 100,
    containerWidth: 200,
    frameOfReferenceUID: 'video-frame',
    intrinsicHeight: 50,
    intrinsicWidth: 100,
    objectFit: 'contain',
  });
}

// `ECGResolvedView` derives the render metrics from the data, the canvas and
// the view state, so this helper passes no geometry. The assertions below
// therefore read the geometry back from the resolved view in place of repeating
// hand-picked numbers, which is what keeps the snapshot and the drawn frame in
// agreement.
function createECGResolvedView(viewState, canvas) {
  return new ECGResolvedView({
    viewState,
    canvas,
    appearance: undefined,
    frameOfReferenceUID: 'ecg-frame',
    waveform: {
      channels: [
        {
          name: 'I',
          data: new Int16Array(1000),
          min: -1,
          max: 1,
        },
      ],
      numberOfChannels: 1,
      numberOfSamples: 1000,
      samplingFrequency: 500,
      bitsAllocated: 16,
      sampleInterpretation: 'SS',
    },
  });
}

function createWSIResolvedView(viewState) {
  return {
    state: {
      canvasHeight: 100,
      canvasWidth: 200,
      fitResolution: 1,
      view: {
        getResolution: () => viewState.resolution,
        getZoom: () => viewState.zoom,
        getRotation: () => viewState.rotation,
      },
      viewState,
    },
    canvasToWorld: jest.fn(([x, y]) => [x / 100, y / 25, 0]),
    getFrameOfReferenceUID: jest.fn(() => 'wsi-frame'),
    toICamera: jest.fn(() => ({
      focalPoint: [1, 2, 0],
      parallelProjection: true,
      parallelScale: 100,
      position: [1, 2, 100],
      rotation: viewState.rotation,
      viewPlaneNormal: [0, 0, 1],
      viewUp: [0, -1, 0],
    })),
    withZoom: jest.fn((zoom) =>
      createWSIResolvedView({
        ...viewState,
        resolution: 0.5,
        zoom,
      })
    ),
    withResolution: jest.fn((resolution) =>
      createWSIResolvedView({
        ...viewState,
        resolution,
        zoom: undefined,
      })
    ),
    worldToCanvas: jest.fn(([x, y]) => [x * 100, y * 25]),
  };
}

describe('ViewportProjectionService', () => {
  it('registers built-in projection adapters with the package service', () => {
    const adapterIds = viewportProjection
      .getRegisteredAdapters()
      .map((adapter) => adapter.id);

    expect(adapterIds).toEqual(
      expect.arrayContaining(['planar', 'volume3d', 'video', 'ecg', 'wsi'])
    );
    expect(
      viewportProjection.getAdapter({
        type: ViewportType.PLANAR,
      })?.id
    ).toBe('planar');
    expect(
      viewportProjection.getAdapter({
        type: ViewportType.VOLUME_3D,
      })?.id
    ).toBe('volume3d');
    expect(
      viewportProjection.getAdapter({
        type: ViewportType.VIDEO,
      })?.id
    ).toBe('video');
    expect(
      viewportProjection.getAdapter({
        type: ViewportType.ECG,
      })?.id
    ).toBe('ecg');
    expect(
      viewportProjection.getAdapter({
        type: ViewportType.WHOLE_SLIDE,
      })?.id
    ).toBe('wsi');
  });

  it('does not expose view-presentation methods on non-planar Next viewports', () => {
    expect(VideoViewport.prototype.getViewPresentation).toBeUndefined();
    expect(VideoViewport.prototype.setViewPresentation).toBeUndefined();
    expect(VideoViewport.prototype.resetCamera).toBeUndefined();
    expect(VideoViewport.prototype.resetViewState).toBeInstanceOf(Function);
    expect(ECGViewport.prototype.getViewPresentation).toBeUndefined();
    expect(ECGViewport.prototype.setViewPresentation).toBeUndefined();
    expect(ECGViewport.prototype.resetCamera).toBeUndefined();
    expect(ECGViewport.prototype.resetViewState).toBeInstanceOf(Function);
    expect(WSIViewport.prototype.getViewPresentation).toBeUndefined();
    expect(WSIViewport.prototype.setViewPresentation).toBeUndefined();
    expect(WSIViewport.prototype.resetCamera).toBeUndefined();
    expect(WSIViewport.prototype.resetViewState).toBeInstanceOf(Function);
    expect(VolumeViewport3D.prototype.getViewPresentation).toBeUndefined();
    expect(VolumeViewport3D.prototype.setViewPresentation).toBeUndefined();
    expect(VolumeViewport3D.prototype.resetCamera).toBeUndefined();
    expect(VolumeViewport3D.prototype.resetViewState).toBeInstanceOf(Function);
  });

  it('gives every viewport family the framing methods of the base viewport', () => {
    for (const Family of [
      VideoViewport,
      ECGViewport,
      WSIViewport,
      VolumeViewport3D,
    ]) {
      expect(Family.prototype.getViewFraming).toBe(
        BaseViewport.prototype.getViewFraming
      );
      expect(Family.prototype.setViewFraming).toBe(
        BaseViewport.prototype.setViewFraming
      );
    }
  });

  it('exposes Video projections in media-pixel space', () => {
    const element = document.createElement('div');
    const viewState = {
      currentTimeSeconds: 0,
      anchorCanvas: [0.5, 0.5],
      scale: 1,
      scaleMode: 'fit',
      rotation: 15,
    };
    const resolvedView = createVideoResolvedView(viewState);
    const viewport = {
      element,
      type: ViewportType.VIDEO,
      getFrameOfReferenceUID: () => 'fallback-video-frame',
      getResolvedView: () => resolvedView,
      getViewState: () => viewState,
    };

    setElementSize(element, 200, 100);

    const snapshot = viewportProjection.get(viewport);
    const framing = viewportProjection.getFraming(viewport);
    const nextViewState = viewportProjection.withFraming(
      viewport,
      {
        zoom: 2,
        pan: [5, -3],
      },
      {},
      {
        anchorCanvas: [100, 50],
      }
    );

    expect(snapshot.kind).toBe('video');
    expect(snapshot.adapterId).toBe('video');
    expect(snapshot.frameOfReferenceUID).toBe('video-frame');
    expect(snapshot.metrics.position).toEqual({
      kind: 'mediaPoint',
      mediaPoint: [50, 25],
      canvasPoint: [100, 50],
    });
    expect(snapshot.metrics.scale).toEqual({
      kind: 'nativePixel',
      pixelsPerCanvasPixel: 0.5,
    });
    expect(snapshot.spaces).toEqual({
      canvas: true,
      image: false,
      renderer: true,
      world: true,
    });
    const cos = Math.cos((15 * Math.PI) / 180);
    const sin = Math.sin((15 * Math.PI) / 180);
    const world = snapshot.transforms.canvasToWorld([20, 10]);
    const canvas = snapshot.transforms.worldToCanvas([10, 5, 0]);

    expect(world[0]).toBeCloseTo((100 - 80 * cos - 40 * sin) / 2, 6);
    expect(world[1]).toBeCloseTo((50 + 80 * sin - 40 * cos) / 2, 6);
    expect(world[2]).toBe(0);
    expect(canvas[0]).toBeCloseTo(100 - 80 * cos + 40 * sin, 6);
    expect(canvas[1]).toBeCloseTo(50 - 80 * sin - 40 * cos, 6);
    expect(framing.zoom).toBeCloseTo(1, 5);
    expect(framing.pan).toEqual([0, 0]);
    expect(framing.rotation).toBe(15);
    expect(viewState.scale).toBe(1);
    expect(nextViewState.scale).toBe(2);
    expect(nextViewState.anchorWorld).toHaveLength(2);
  });

  it('gives a Video patch with a pan and a new rotation the pan of two patches', () => {
    const element = document.createElement('div');
    const videoViewport = (viewState) => ({
      element,
      type: ViewportType.VIDEO,
      getFrameOfReferenceUID: () => 'video-frame',
      getResolvedView: () => createVideoResolvedView(viewState),
      getViewState: () => viewState,
    });
    const start = {
      currentTimeSeconds: 0,
      anchorCanvas: [0.5, 0.5],
      scale: 1,
      scaleMode: 'fit',
      rotation: 0,
    };

    setElementSize(element, 200, 100);

    const read = (viewState) =>
      viewportProjection.getFraming(videoViewport(viewState));
    const together = viewportProjection.withFraming(videoViewport(start), {
      rotation: 90,
      pan: [20, 0],
    });
    const turned = viewportProjection.withFraming(videoViewport(start), {
      rotation: 90,
    });
    const twoSteps = viewportProjection.withFraming(videoViewport(turned), {
      pan: [20, 0],
    });
    const zoomedTogether = viewportProjection.withFraming(
      videoViewport(start),
      { rotation: 90, zoom: 2, pan: [20, -10] }
    );

    expect(read(together).rotation).toBe(90);
    expect(read(together).pan[0]).toBeCloseTo(20, 4);
    expect(read(together).pan[1]).toBeCloseTo(0, 4);
    expect(read(twoSteps).pan[0]).toBeCloseTo(20, 4);
    expect(read(twoSteps).pan[1]).toBeCloseTo(0, 4);
    expect(read(zoomedTogether).rotation).toBe(90);
    expect(read(zoomedTogether).zoom).toBeCloseTo(2, 4);
    expect(read(zoomedTogether).pan[0]).toBeCloseTo(20, 4);
    expect(read(zoomedTogether).pan[1]).toBeCloseTo(-10, 4);
  });

  it('references the ECG source imageId, not the display set id', () => {
    displaySetRegistry.add('ecg-display-set', {
      imageId: 'wadors:/studies/1/series/2/instances/3/frames/1',
    });
    const viewport = Object.create(ECGViewport.prototype);
    viewport.getFirstBinding = () => ({ data: { id: 'ecg-display-set' } });
    viewport.getFrameOfReferenceUID = () => 'ecg-frame';

    try {
      const viewRef = viewport.getViewReference();

      expect(viewRef.displaySetId).toBe('ecg-display-set');
      expect(viewRef.referencedImageId).toBe(
        'wadors:/studies/1/series/2/instances/3/frames/1'
      );
      expect(viewport.getSourceDisplaySetId()).toBe('ecg-display-set');
      expect(viewport.getImageIds()).toEqual([viewRef.referencedImageId]);
      expect(viewport.hasImageId(viewRef.referencedImageId)).toBe(true);
      expect(viewport.hasImageId('ecg-display-set')).toBe(false);
    } finally {
      displaySetRegistry.remove('ecg-display-set');
    }
  });

  it('exposes ECG projections in signal space', () => {
    const element = document.createElement('div');
    const canvas = document.createElement('canvas');
    const viewState = {
      timeRange: [0, 2000],
      valueRange: [-1, 1],
      scrollOffset: 0,
      anchorCanvas: [0.5, 0.5],
      scale: 1,
      scaleMode: 'fit',
      rotation: 0,
    };
    const resolvedView = createECGResolvedView(viewState, canvas);
    const viewport = {
      canvas,
      element,
      type: ViewportType.ECG,
      getFrameOfReferenceUID: () => 'fallback-ecg-frame',
      getResolvedView: () => resolvedView,
      getViewState: () => viewState,
    };

    setElementSize(element, 200, 100);
    setElementSize(canvas, 200, 100);

    const snapshot = viewportProjection.get(viewport);
    const framing = viewportProjection.getFraming(viewport);
    const nextViewState = viewportProjection.withFraming(
      viewport,
      {
        zoom: 2,
        pan: [5, -3],
      },
      {},
      {
        anchorCanvas: [100, 50],
      }
    );

    expect(snapshot.kind).toBe('ecg');
    expect(snapshot.adapterId).toBe('ecg');
    expect(snapshot.frameOfReferenceUID).toBe('ecg-frame');
    const centreWorld = resolvedView.canvasToWorld([100, 50]);
    const { effectiveRatio } = resolvedView.canvasTransform;

    expect(snapshot.metrics.position.kind).toBe('signalPoint');
    // The visible window is the first 1000 ms of a 2000 ms signal sampled at
    // 500 Hz, so the centre of the canvas sits at sample 500.
    expect(snapshot.metrics.position.sampleIndex).toBeCloseTo(500, 5);
    expect(snapshot.metrics.position.value).toBeCloseTo(centreWorld[1], 5);
    expect(snapshot.metrics.position.channelIndex).toBe(0);
    expect(snapshot.metrics.position.canvasPoint).toEqual([100, 50]);
    expect(snapshot.metrics.scale.kind).toBe('signal');

    // One canvas pixel covers this many samples, and this many amplitude units.
    // Both follow from the geometry that the resolved view computed.
    expect(snapshot.metrics.scale.samplesPerCanvasPixel).toBeCloseTo(
      resolvedView.channelLayouts[0].endSample /
        resolvedView.metrics.ecgWidth /
        effectiveRatio,
      5
    );
    expect(snapshot.metrics.scale.valueUnitsPerCanvasPixel).toBeCloseTo(
      1 / (resolvedView.metrics.channelScale * effectiveRatio),
      5
    );
    expect(snapshot.spaces).toEqual({
      canvas: true,
      image: false,
      renderer: true,
      world: true,
    });
    expect(snapshot.transforms.canvasToWorld([100, 50])[0]).toBeCloseTo(500, 5);
    // The transform round trips through the same geometry in both directions.
    expect(snapshot.transforms.worldToCanvas(centreWorld)[0]).toBeCloseTo(
      100,
      5
    );
    expect(snapshot.transforms.worldToCanvas(centreWorld)[1]).toBeCloseTo(
      50,
      5
    );
    expect(framing.zoom).toBeCloseTo(1, 5);
    expect(framing.pan).toEqual([0, 0]);
    expect(viewState.scale).toBe(1);
    expect(nextViewState.scale).toBe(2);
    expect(nextViewState.timeRange).toEqual([0, 2000]);
    expect(nextViewState.valueRange).toEqual([-1, 1]);
  });

  it('exposes WSI projections through the projection service', () => {
    const element = document.createElement('div');
    const viewState = {
      centerIndex: [1, 2],
      resolution: 1,
      rotation: 0.25,
      zoom: 1,
    };
    const resolvedView = createWSIResolvedView(viewState);
    const viewport = {
      element,
      type: ViewportType.WHOLE_SLIDE,
      getFrameOfReferenceUID: () => 'fallback-wsi-frame',
      getResolvedView: () => resolvedView,
      getViewState: () => viewState,
    };

    setElementSize(element, 200, 100);

    const snapshot = viewportProjection.get(viewport);
    const framing = viewportProjection.getFraming(viewport);
    const nextViewState = viewportProjection.withFraming(viewport, {
      rotation: 0.5,
      zoom: 2,
    });

    expect(snapshot.kind).toBe('wsi');
    expect(snapshot.adapterId).toBe('wsi');
    expect(snapshot.frameOfReferenceUID).toBe('wsi-frame');
    expect(snapshot.metrics.position).toEqual({
      kind: 'anchor',
      worldPoint: [1, 2, 0],
      canvasPoint: [100, 50],
    });
    expect(snapshot.metrics.scale).toEqual({
      kind: 'physical',
      mmPerCanvasPixel: 1,
    });
    expect(snapshot.spaces).toEqual({
      canvas: true,
      image: true,
      renderer: true,
      world: true,
    });
    expect(snapshot.transforms.canvasToWorld([100, 50])).toEqual([1, 2, 0]);
    expect(snapshot.transforms.worldToCanvas([1, 2, 0])).toEqual([100, 50]);
    expect(framing.zoom).toBe(1);
    expect(framing.rotation).toBe(0.25);
    expect(viewState.zoom).toBe(1);
    expect(nextViewState.resolution).toBe(0.5);
    expect(nextViewState.zoom).toBeUndefined();
    expect(nextViewState.rotation).toBe(0.5);
  });

  it('selects custom adapters by viewport type and optional kind', () => {
    const service = new ViewportProjectionService();
    const firstAdapter = createAdapter('firstProjection');
    const secondAdapter = createAdapter('secondProjection');
    const viewport = { type: 'testViewport' };

    service.register(firstAdapter);
    service.register(secondAdapter);

    expect(service.get(viewport).adapterId).toBe('firstProjection');
    expect(
      service.get(viewport, {
        kind: 'secondProjection',
        displaySetId: 'target-data',
      }).adapterId
    ).toBe('secondProjection');
    expect(secondAdapter.getSnapshot).toHaveBeenCalledWith({
      kind: 'secondProjection',
      displaySetId: 'target-data',
      viewport,
    });
  });

  it('uses explicit viewportType requests for adapter lookup', () => {
    const service = new ViewportProjectionService();
    const adapter = createAdapter('externalProjection', ['externalViewport']);

    service.register(adapter);

    const snapshot = service.get(
      {},
      {
        viewportType: 'externalViewport',
      }
    );

    expect(snapshot.adapterId).toBe('externalProjection');
    expect(snapshot.viewportType).toBe('externalViewport');
  });

  it('finds no adapter for a removed 5.x type string, as a viewport type or a request', () => {
    [
      'planarNext',
      'volume3dNext',
      'videoNext',
      'ecgNext',
      'wholeSlideNext',
    ].forEach((type) => {
      expect(viewportProjection.getAdapter({ type })).toBeUndefined();
      expect(
        viewportProjection.getAdapter(undefined, { viewportType: type })
      ).toBeUndefined();
    });
  });

  it('finds an adapter registered for a 5.x type string for that string only, not for the plain type', () => {
    const service = new ViewportProjectionService();
    const adapter = createAdapter('legacyTypeProjection', ['planarNext']);

    service.register(adapter);

    expect(service.getAdapter({ type: ViewportType.PLANAR })).toBeUndefined();
    expect(service.getAdapter({ type: 'planarNext' })?.id).toBe(
      'legacyTypeProjection'
    );
    expect(
      service.getAdapter(undefined, { viewportType: 'planarNext' })?.id
    ).toBe('legacyTypeProjection');
    expect(service.getAdapter({ type: ViewportType.VIDEO })).toBeUndefined();
  });

  it('returns presentation and semantic state through the selected adapter', () => {
    const service = new ViewportProjectionService();
    const adapter = createAdapter('stateProjection');
    const viewport = { type: 'testViewport' };

    service.register(adapter);

    expect(
      service.getFraming(viewport, {
        displaySetId: 'presentation-data',
      })
    ).toEqual({
      adapterId: 'stateProjection',
      requestedDisplaySetId: 'presentation-data',
    });
    expect(
      service.withFraming(viewport, {
        zoom: 2,
      })
    ).toEqual({
      adapterId: 'stateProjection',
      framing: {
        zoom: 2,
      },
    });
  });

  it('keeps downstream-style presentation synchronization pure until view state is applied', () => {
    const service = new ViewportProjectionService();
    const sourceViewport = {
      type: 'syncViewport',
      viewState: {
        pan: [20, -10],
        rotation: 15,
        zoom: 1.5,
      },
    };
    const targetViewport = {
      type: 'syncViewport',
      setViewState: jest.fn((nextState) => {
        targetViewport.viewState = nextState;
      }),
      viewState: {
        pan: [0, 0],
        rotation: 0,
        zoom: 1,
      },
    };
    const adapter = {
      id: 'syncProjection',
      viewportTypes: ['syncViewport'],
      getSnapshot: jest.fn(({ viewport }) => ({
        adapterId: 'syncProjection',
        kind: 'syncProjection',
        metrics: {
          canvasPan: [...viewport.viewState.pan],
          rotation: viewport.viewState.rotation,
          zoom: viewport.viewState.zoom,
        },
        spaces: {},
        viewState: { ...viewport.viewState },
        viewportType: viewport.type,
      })),
      getFraming: jest.fn((snapshot) => ({
        pan: [...snapshot.metrics.canvasPan],
        rotation: snapshot.metrics.rotation,
        zoom: snapshot.metrics.zoom,
      })),
      withFraming: jest.fn((snapshot, framing) => ({
        ...snapshot.viewState,
        ...framing,
      })),
    };

    service.register(adapter);

    const sourcePresentation = service.getFraming(sourceViewport);
    const nextTargetState = service.withFraming(
      targetViewport,
      sourcePresentation
    );

    expect(targetViewport.viewState).toEqual({
      pan: [0, 0],
      rotation: 0,
      zoom: 1,
    });
    expect(targetViewport.setViewState).not.toHaveBeenCalled();

    targetViewport.setViewState(nextTargetState);

    expect(targetViewport.setViewState).toHaveBeenCalledWith({
      pan: [20, -10],
      rotation: 15,
      zoom: 1.5,
    });
    expect(targetViewport.viewState).toEqual({
      pan: [20, -10],
      rotation: 15,
      zoom: 1.5,
    });
  });

  it('can unregister and clear custom adapters', () => {
    const service = new ViewportProjectionService();
    const firstAdapter = createAdapter('firstProjection');
    const secondAdapter = createAdapter('secondProjection');
    const viewport = { type: 'testViewport' };

    service.register(firstAdapter);
    service.register(secondAdapter);

    expect(service.getRegisteredAdapters()).toHaveLength(2);

    service.unregister('firstProjection');

    expect(service.get(viewport).adapterId).toBe('secondProjection');

    service.clear();

    expect(service.get(viewport)).toBeUndefined();
    expect(service.getRegisteredAdapters()).toHaveLength(0);
  });
});
