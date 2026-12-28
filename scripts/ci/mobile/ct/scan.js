import { upload } from '../upload';
import * as core from '@cornerstonejs/core';
import * as tools from '@cornerstonejs/tools';
// LEGACY is true only in the build of this page from released 5.29.5, which
// draws the same study through the 5.x API as a baseline on each device.
const { Enums, volumeLoader, RenderingEngine, metaData, utilities } = core;
const { segmentation, BrushTool, ToolGroupManager } = tools;
const version = LEGACY ? 'v5' : 'ct';
const params = new URLSearchParams(location.search);
const renderBackend = params.get('backend') ?? 'gpu';
const textureMode = params.get('texture') ?? 'auto';
const four = !LEGACY && params.get('panes') === '4';
const result = (window.mobileSmoke = {
  version,
  ...(LEGACY ? {} : { renderBackend, textureMode }),
  panes: four ? 4 : 2,
  shots: {},
  errors: [],
  stage: 'init',
});
const shots = (window.shots = {});
const stage = (s) => {
  result.stage = s;
  document.getElementById('status').textContent = version + ' • ' + s;
};
const error = (e) => {
  console.error(e);
  result.errors.push(
    result.stage + ' ' + String(e?.message ?? e).slice(0, 190)
  );
};
addEventListener('error', (e) => error(e.error || e.message));
addEventListener('unhandledrejection', (e) => error(e.reason));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = () => new Promise((r) => requestAnimationFrame(r));
const volumeId = 'cornerstoneStreamingImageVolume:ct',
  segmentationId = 'lungs';
const type = tools.Enums.SegmentationRepresentations.Labelmap;
const p = 0.742188,
  n = 512,
  depth = 65,
  plane = n * n;
const byId = (id) => document.getElementById(id);
const slice = 32;
const rgb = [
  [0, 0, 0],
  [0, 209, 227],
  [255, 143, 32],
];
const range = { lower: -1000, upper: 500 };
async function blob(url) {
  const r = await fetch('/' + url);
  if (!r.ok) throw Error('Data ' + r.status);
  return r.arrayBuffer();
}
async function run() {
  const gl = document.createElement('canvas').getContext('webgl2');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  result.gpu = gl?.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
  result.dpr = devicePixelRatio;
  result.ua = navigator.userAgent;
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  await core.init();
  await tools.init();
  stage('study');
  const [pixels, labels] = await Promise.all([
    blob('ct.bin').then((b) => new Int16Array(b)),
    blob('mask.bin').then((b) => new Uint8Array(b)),
  ]);
  if (pixels.length !== plane * depth || labels.length !== pixels.length)
    throw Error('CT slab dimensions');
  const metadata = {
    FrameOfReferenceUID: 'ctFrame',
    SeriesInstanceUID: 'ctSeries',
    Modality: 'CT',
    ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
    PixelSpacing: [p, p],
    SliceThickness: 2,
    Rows: n,
    Columns: n,
    BitsAllocated: 16,
    BitsStored: 16,
    HighBit: 15,
    PixelRepresentation: 1,
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    VOILUTFunction: 'LINEAR',
    voiLut: [{ windowWidth: 1500, windowCenter: -250 }],
  };
  const geometry = {
    dimensions: [n, n, depth],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    origin: [0, 0, 0],
    spacing: [p, p, 2],
  };
  const ct = volumeLoader.createLocalVolume(volumeId, {
    metadata,
    scalarData: pixels,
    ...geometry,
  });
  const imageIds = ct.imageIds;
  const getMap = new Map();
  const register = (ids, modality) =>
    ids.forEach((id, i) => {
      const planeInfo = metaData.get('imagePlaneModule', id);
      getMap.set(id, {
        imagePlaneModule: {
          ...planeInfo,
          frameOfReferenceUID: 'ctFrame',
          imagePositionPatient: [0, 0, 2 * i],
          sliceThickness: 2,
          spacingBetweenSlices: 2,
        },
        generalSeriesModule: {
          modality,
          seriesInstanceUID: modality + 'Series',
        },
        voiLutModule: {
          windowCenter: -250,
          windowWidth: 1500,
          voiLUTFunction: 'LINEAR',
        },
      });
    });
  register(imageIds, 'CT');
  metaData.addProvider((t, id) => getMap.get(id)?.[t], 10000);
  if (!LEGACY) core.displaySetRegistry.add('chest', { imageIds, volumeId });
  const engine = new RenderingEngine('trial');
  tools.addTool(BrushTool);
  const group = ToolGroupManager.createToolGroup('brush');
  group.addTool(BrushTool.toolName, {
    activeStrategy: 'FILL_INSIDE_CIRCLE',
    preview: { enabled: true },
  });
  group.setToolActive(BrushTool.toolName, {
    bindings: [{ mouseButton: tools.Enums.MouseBindings.Primary }],
  });
  tools.utilities.segmentation.setBrushSizeForToolGroup(group.id, 9);
  // 5.29.5 keeps the brush preview on the tool, 6.0 on the viewport.
  const brush = () => group.getToolInstance(BrushTool.toolName);
  const pendingPreview = () =>
    LEGACY ? brush()._previewData?.preview : segmentation.getPreview(right);
  const ids = ['base', 'mask'];
  if (four) {
    for (const id of ['plain-peer', 'mask-peer']) {
      const peer = document.createElement('div');
      peer.id = id;
      byId('base').parentElement.appendChild(peer);
      ids.push(id);
    }
  }
  for (const id of ids) {
    engine.enableElement({
      viewportId: id,
      type: LEGACY
        ? Enums.ViewportType.ORTHOGRAPHIC
        : Enums.ViewportType.PLANAR,
      element: byId(id),
      defaultOptions: { orientation: Enums.OrientationAxis.AXIAL },
    });
    if (id === 'mask') group.addViewport(id, engine.id);
  }
  const panes = ids.map((id) => engine.getViewport(id));
  const [left, right] = panes;
  stage('mount');
  if (LEGACY) {
    await core.setVolumesForViewports(engine, [{ volumeId }], ids);
    for (const vp of panes) vp.setProperties({ voiRange: range });
  } else {
    for (const vp of panes) {
      await vp.setDisplaySets({
        displaySetId: 'chest',
        options: {
          role: 'source',
          renderBackend,
          textureMode,
          orientation: Enums.OrientationAxis.AXIAL,
        },
      });
      vp.setDisplaySetAppearance('chest', { voiRange: range });
    }
  }
  async function settle() {
    await delay(160);
    await frame();
    engine.render();
    await frame();
    await frame();
    await delay(80);
  }
  function capture(key, vp = right) {
    const canvas = vp.getCanvas(),
      w = canvas.width,
      h = canvas.height;
    const data = canvas.getContext('2d').getImageData(0, 0, w, h).data;
    let colored = 0,
      gray = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      if (Math.max(r, g, b) - Math.min(r, g, b) > 24) colored++;
      else if (r > 40 && r < 245) gray++;
    }
    result.shots[key] = {
      ...(LEGACY
        ? {}
        : { plan: vp.getRenderPlan(), memory: core.getGpuMemoryStatus() }),
      w,
      h,
      colored,
      gray,
      origin: Array.from(vp.canvasToWorld([0, 0])),
      center: Array.from(vp.canvasToWorld([144, 144])),
      end: Array.from(vp.canvasToWorld([288, 288])),
    };
    if (['before', 'preview', 'accepted', 'undo', 'restored'].includes(key)) {
      let changed = 0,
        stray = 0;
      // Compare with the immutable input, never the preview projection.
      // A stroke on one plane must leave all other slices untouched.
      for (let z = 0; z < depth; ++z) {
        const values = core.cache.getImage(mask.imageIds[z]).getPixelData();
        const start = z * plane;
        for (let i = 0; i < plane; i++) {
          if (values[i] !== labels[start + i]) {
            changed++;
            if (z !== slice || values[i] !== 1) stray++;
          }
        }
      }
      Object.assign(result.shots[key], {
        changed,
        stray,
        pending: !!pendingPreview(),
      });
    }
    shots[key] = canvas.toDataURL('image/png').split(',')[1];
  }
  await settle();
  capture('ct', left);
  capture('plain');
  stage('segmentation');
  const mask = volumeLoader.createLocalVolume(segmentationId, {
    metadata: {
      ...metadata,
      Modality: 'SEG',
      BitsAllocated: 8,
      BitsStored: 8,
      HighBit: 7,
      PixelRepresentation: 0,
    },
    scalarData: labels.slice(),
    ...geometry,
    referencedImageIds: imageIds,
    referencedVolumeId: volumeId,
  });
  register(mask.imageIds, 'SEG');

  const segments = {
    1: { label: 'Left lung', color: rgb[1] },
    2: { label: 'Right lung', color: rgb[2] },
  };
  segmentation.addSegmentations([
    {
      segmentationId,
      ...(LEGACY ? {} : { segments }),
      representation: { type, data: { volumeId: segmentationId } },
    },
  ]);
  let item;
  if (LEGACY) {
    await segmentation.addLabelmapRepresentationToViewportMap({
      mask: [{ segmentationId }],
    });
    for (const i of [1, 2])
      segmentation.config.color.setSegmentIndexColor(
        'mask',
        segmentationId,
        i,
        [...rgb[i], 255]
      );
    segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
      segmentationId
    );
  } else {
    const view = tools.context.forViewport(right);
    item = segmentation.get(segmentationId);
    item.display.forViewport(left).setVisible(false);
    if (four) item.display.forViewport(panes[2]).setVisible(false);
    view.configure({ activeSegmentationId: segmentationId });
  }
  segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, 1);
  function style(opts) {
    if (LEGACY) {
      segmentation.config.style.setStyle(
        { type },
        {
          renderFill: true,
          fillAlpha: 0.55,
          renderOutline: false,
          outlineWidth: 2,
          outlineOpacity: 1,
          ...opts,
        }
      );
      return;
    }
    const s = {
      renderFill: true,
      fillAlpha: 0.55,
      // The peer has no edit target. Give it the same appearance so its
      // pixels can be compared directly with the editing pane.
      fillAlphaInactive: 0.55,
      renderFillInactive: true,
      renderOutlineInactive: false,
      renderOutline: false,
      outlineWidth: 2,
      outlineOpacity: 1,
      ...opts,
    };
    item.display.setStyle(s, 'Labelmap');
  }
  style({});
  await settle();
  capture('fill');
  capture('reference', left);
  if (four) {
    capture('peerCT', panes[2]);
    capture('peerFill', panes[3]);
  }
  if (!LEGACY) {
    stage('mask only');
    right.setDisplaySetAppearance('chest', { visible: false });
    await settle();
    capture('isolated');
    right.setDisplaySetAppearance('chest', { visible: true });
  }
  stage('outline');
  style({ fillAlpha: 0, renderOutline: true });
  await settle();
  capture('outline');
  if (LEGACY) {
    style({});
  } else {
    stage('smooth');
    style({ smoothEdges: true });
    await settle();
    capture('smooth');
    style({ smoothEdges: false });
  }
  await settle();
  capture('before');
  try {
    stage('preview');
    const el = byId('mask'),
      rect = el.getBoundingClientRect();
    function fire(t, x, y) {
      (t === 'mousedown' ? el : document).dispatchEvent(
        new MouseEvent(t, {
          bubbles: true,
          cancelable: true,
          view: window,
          buttons: t === 'mouseup' ? 0 : 1,
          clientX: rect.left + x,
          clientY: rect.top + y,
        })
      );
    }
    fire('mousedown', 130, 93);
    for (let x = 134; x <= 158; x += 4) fire('mousemove', x, 93);
    fire('mouseup', 158, 93);
    await settle();
    capture('preview');
    if (four) capture('peerPreview', panes[3]);
    const preview = pendingPreview();
    result.preview = !!preview;
    stage('accept');
    if (LEGACY) brush().acceptPreview(el);
    else result.accepted = preview?.accept();
    await settle();
    capture('accepted');
    capture('plainAfterEdit', left);
    if (four) capture('peerAccepted', panes[3]);
    const history = utilities.HistoryMemo.DefaultHistoryMemo;
    result.canUndo = !!history.canUndo;
    stage('undo');
    result.undone = history.undo();
    await settle();
    capture('undo');
    if (four) capture('peerUndo', panes[3]);
    const restored = pendingPreview();
    result.restoredPreview = !!restored;
    if (LEGACY) brush().rejectPreview(el);
    else result.rejected = restored?.reject();
    await settle();
    capture('restored');
    if (four) capture('peerRestored', panes[3]);
  } catch (e) {
    error(e);
  }
  stage('sagittal');
  for (const vp of [left, right]) {
    await vp.setOrientation(Enums.OrientationAxis.SAGITTAL);
    if (LEGACY) {
      vp.resetCamera();
      const cam = vp.getCamera();
      vp.setCamera({
        position: [
          cam.position[0] + (155 * p - cam.focalPoint[0]),
          cam.position[1],
          cam.position[2],
        ],
        focalPoint: [155 * p, cam.focalPoint[1], cam.focalPoint[2]],
      });
    } else {
      vp.setViewState({
        slice: {
          kind: 'volumePoint',
          sliceWorldPoint: [155 * p, 255.5 * p, 64],
        },
      });
    }
  }
  await settle();
  capture('sagittal');
  capture('sagittalCT', left);
}
run()
  .catch(error)
  .finally(() => {
    stage('done');
    result.ms = Math.round(performance.now());
    result.done = true;
    return upload(result);
  });
