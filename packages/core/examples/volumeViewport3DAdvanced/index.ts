import {
  RenderingEngine,
  Enums,
  CONSTANTS,
  volumeLoader,
  displaySetRegistry,
  setVolume3DTargetFpsEnabled,
  setVolume3DTargetFps,
  getVolume3DTargetFpsSnapshot,
  VOLUME_3D_MIN_TARGET_FPS,
  VOLUME_3D_MAX_TARGET_FPS,
  VOLUME_3D_DEFAULT_TARGET_FPS,
  type Volume3DDisplaySetAppearance,
  type VolumeViewport3D,
} from '@cornerstonejs/core';
import { ToolGroupManager } from '@cornerstonejs/tools';
import {
  initDemo,
  addCheckboxToToolbar,
  addDropdownToToolbar,
  addManipulationBindings,
  addSliderToToolbar,
  setTitleAndDescription,
  ctVoiRange,
} from '../../../../utils/demo/helpers';
import { loadDemoSeries } from '../../../../utils/demo/helpers/loadDemoSeries';

const { OrientationAxis, ViewportType, Events } = Enums;
const engineId = 'myRenderingEngine';
const viewId = 'CT_3D';
const displaySetId = 'ct';
const volumeId = 'cornerstoneStreamingImageVolume:CT_VOLUME_ID';

setTitleAndDescription(
  'Interactive 3D quality and MPR',
  'Drag the 3D view to rotate. The target frame rate guides the quality during rotation. Release to restore full quality. With adaptation off, a drag uses fixed sampling. Scroll the other views independently.'
);
const grid = document.createElement('div');
Object.assign(grid.style, {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, min(400px, 47vw))',
  gap: '6px',
});
document.getElementById('content').appendChild(grid);

function pane(label: string) {
  const wrapper = document.createElement('div');
  wrapper.style.position = 'relative';
  const element = document.createElement('div');
  element.style.aspectRatio = '1';
  element.oncontextmenu = (event) => event.preventDefault();
  const caption = document.createElement('span');
  caption.textContent = label;
  Object.assign(caption.style, {
    position: 'absolute',
    top: '4px',
    left: '8px',
    color: 'white',
    background: '#0009',
    pointerEvents: 'none',
  });
  wrapper.append(element, caption);
  grid.appendChild(wrapper);
  return element;
}

function addQualityControls(view: VolumeViewport3D) {
  const setAppearance = (appearance: Partial<Volume3DDisplaySetAppearance>) => {
    view.setDisplaySetAppearance(displaySetId, appearance);
    view.render();
  };
  addDropdownToToolbar({
    labelText: '3D preset',
    id: 'preset',
    options: {
      values: CONSTANTS.VIEWPORT_PRESETS.map((p) => p.name),
      defaultValue: 'CT-Bone',
    },
    onSelectedValueChange: (preset) => setAppearance({ preset }),
  });
  addDropdownToToolbar({
    labelText: 'Sampling distance factor',
    id: 'sampling',
    options: {
      values: Array.from({ length: 16 }, (_, i) => i + 1),
      defaultValue: 1,
    },
    onSelectedValueChange: (value) =>
      setAppearance({ sampleDistanceMultiplier: Number(value) }),
  });
  addCheckboxToToolbar({
    id: 'interactive-fidelity-enabled',
    title: 'Adaptive quality',
    checked: true,
    onChange: (enabled) => {
      setVolume3DTargetFpsEnabled(view.id, enabled, engineId);
      document.querySelector<HTMLInputElement>(
        '#interactive-fidelity-fps'
      ).disabled = !enabled;
      view.render();
    },
  });
  addSliderToToolbar({
    id: 'interactive-fidelity-fps',
    title: 'Target FPS',
    range: [VOLUME_3D_MIN_TARGET_FPS, VOLUME_3D_MAX_TARGET_FPS],
    defaultValue: VOLUME_3D_DEFAULT_TARGET_FPS,
    onSelectedValueChange: (value) => {
      setVolume3DTargetFps(view.id, Number(value), engineId);
      view.render();
    },
  });

  const readout = document.createElement('pre');
  readout.id = 'target-fps-overlay';
  Object.assign(readout.style, {
    position: 'absolute',
    bottom: '0',
    left: '8px',
    background: '#000b',
    color: 'white',
    padding: '6px',
    pointerEvents: 'none',
  });
  view.element.after(readout);
  let lastFrame = 0;
  let interval = 0;
  view.element.addEventListener(Events.IMAGE_RENDERED, () => {
    const snapshot = getVolume3DTargetFpsSnapshot(view.id, engineId);
    if (!snapshot) return;
    const { interacting, policy, phase, targetFps, scale, sampleDistance } =
      snapshot;
    const now = performance.now();
    // Measure delivered frames. Rendering cost alone excludes the time between frames.
    if (interacting && lastFrame) {
      interval = interval
        ? 0.8 * interval + 0.2 * (now - lastFrame)
        : now - lastFrame;
    }
    if (interacting && !lastFrame) interval = 0;
    lastFrame = interacting ? now : 0;
    const target =
      policy === 'targetFps' ? `Target ${targetFps} FPS` : 'Fixed sampling';
    const rate = interval
      ? `${(1000 / interval).toFixed(1)} FPS · ${interval.toFixed(1)} ms/frame`
      : 'Drag to measure';
    readout.textContent = [
      `${target} · ${phase}`,
      `${interacting ? 'Current' : 'Last drag'} · ${rate}`,
      `Scale ${scale.toFixed(2)} · Step ${sampleDistance.toFixed(3)} mm`,
    ].join('\n');
  });
  setVolume3DTargetFpsEnabled(view.id, true, engineId);
  setAppearance({ preset: 'CT-Bone' });
}

async function run() {
  await initDemo();
  const imageIds = await loadDemoSeries({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.871108593056125491804754960339',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.367700692008930469189923116409',
  });
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIds,
  });
  displaySetRegistry.add(displaySetId, { imageIds, volumeId });
  volume.load();
  const engine = new RenderingEngine(engineId);
  const planes = [
    OrientationAxis.AXIAL,
    OrientationAxis.SAGITTAL,
    OrientationAxis.CORONAL,
  ];
  const views = planes.map((orientation) => ({
    viewportId: 'CT_' + orientation.toUpperCase(),
    type: ViewportType.PLANAR,
    element: pane(orientation),
    defaultOptions: { orientation },
  }));
  engine.setViewports([
    ...views,
    {
      viewportId: viewId,
      type: ViewportType.VOLUME_3D,
      element: pane('3D'),
      defaultOptions: {
        orientation: OrientationAxis.CORONAL,
        background: CONSTANTS.BACKGROUND_COLORS.slicer3D,
      },
    },
  ]);
  const mpr = ToolGroupManager.createToolGroup('mpr');
  const rotation = ToolGroupManager.createToolGroup('rotation');
  addManipulationBindings(mpr);
  addManipulationBindings(rotation, { is3DViewport: true });
  await Promise.all(
    engine.getViewports().map(async (view) => {
      const is3D = view.id === viewId;
      (is3D ? rotation : mpr).addViewport(view.id, engineId);
      await view.setDisplaySets({ displaySetId });
      if (!is3D)
        view.setDisplaySetAppearance(displaySetId, { voiRange: ctVoiRange });
    })
  );
  addQualityControls(engine.getViewport<VolumeViewport3D>(viewId));
  engine.render();
}
run();
