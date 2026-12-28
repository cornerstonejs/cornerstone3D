import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
  getRenderingEngine,
  displaySetRegistry,
} from '@cornerstonejs/core';
import {
  initDemo,
  createImageIdsAndCacheMetaData,
  setTitleAndDescription,
  addButtonToToolbar,
  addDropdownToToolbar,
  addSliderToToolbar,
  ctVoiRange,
  getLocalUrl,
} from '../../../../utils/demo/helpers';
console.warn(
  'Click on index.ts to open source code for this example --------->'
);

const { ViewportType, Events, OrientationAxis } = Enums;

const renderingEngineId = 'genericViewportScaleRenderingEngine';
const acquisitionViewportId = 'CT_ACQUISITION_GENERIC_SCALE';
const sagittalViewportId = 'CT_SAGITTAL_GENERIC_SCALE';
const stackDisplaySetId = 'generic-viewport-scale:stack';
const volumeDisplaySetId = 'generic-viewport-scale:volume';
const volumeId = 'cornerstoneStreamingImageVolume:GENERIC_VIEWPORT_SCALE_CT';
const viewportWidthPx = 640;
const viewportHeightPx = 400;
const scaleXSliderId = 'generic-viewport-scale-x';
const scaleYSliderId = 'generic-viewport-scale-y';
const acquisitionViewportBackground: Types.Point3 = [0.05, 0.18, 0.2];
const sagittalViewportBackground: Types.Point3 = [0.22, 0.1, 0.16];
const acquisitionViewportBackgroundCss = 'rgb(13, 46, 51)';
const sagittalViewportBackgroundCss = 'rgb(56, 26, 41)';

type ScaleTarget = 'both' | 'acquisition' | 'sagittal';
type ScaleValue = number | Types.Point2;

let activeTarget: ScaleTarget = 'both';
let scaleX = 1;
let scaleY = 1;
const viewportInfo = new Map<string, HTMLDivElement>();

setTitleAndDescription(
  'Viewport scale',
  'Compare uniform and two-axis scaling on acquired and reconstructed images.'
);

const content = document.getElementById('content');
const viewportRow = document.createElement('div');
viewportRow.id = 'generic-viewport-scale-row';
viewportRow.style.display = 'flex';
viewportRow.style.flexWrap = 'wrap';
viewportRow.style.gap = '12px';
viewportRow.style.marginTop = '12px';
content.appendChild(viewportRow);

const acquisitionElement = createViewportPanel(
  'Acquisition',
  acquisitionViewportId,
  acquisitionViewportBackgroundCss
);
const sagittalElement = createViewportPanel(
  'Sagittal reformat',
  sagittalViewportId,
  sagittalViewportBackgroundCss
);

function createViewportPanel(
  title: string,
  viewportId: string,
  backgroundColor: string
): HTMLDivElement {
  const panel = document.createElement('div');
  panel.style.display = 'flex';
  panel.style.flexDirection = 'column';
  panel.style.gap = '6px';

  const heading = document.createElement('div');
  heading.innerText = title;
  heading.style.fontWeight = '600';
  panel.appendChild(heading);

  const element = document.createElement('div');
  element.id = viewportId;
  element.style.width = `${viewportWidthPx}px`;
  element.style.height = `${viewportHeightPx}px`;
  element.style.background = backgroundColor;
  panel.appendChild(element);

  const info = document.createElement('div');
  info.style.fontFamily = 'monospace';
  info.style.whiteSpace = 'pre';
  panel.appendChild(info);
  viewportInfo.set(viewportId, info);

  viewportRow.appendChild(panel);

  return element;
}

function getViewport(viewportId: string): PlanarViewport {
  return getRenderingEngine(renderingEngineId).getViewport(
    viewportId
  ) as PlanarViewport;
}

function getTargetViewports(): PlanarViewport[] {
  if (activeTarget === 'acquisition') {
    return [getViewport(acquisitionViewportId)];
  }

  if (activeTarget === 'sagittal') {
    return [getViewport(sagittalViewportId)];
  }

  return [getViewport(acquisitionViewportId), getViewport(sagittalViewportId)];
}

function getViewportCanvasCenter(viewport: PlanarViewport): Types.Point2 {
  const canvas = viewport.getCanvas();

  return [
    (canvas.clientWidth || canvas.width) / 2,
    (canvas.clientHeight || canvas.height) / 2,
  ];
}

function formatScaleLabel(axis: 'X' | 'Y', value: number): string {
  return `Scale ${axis}: ${value.toFixed(2)}`;
}

function setSliderValue(
  sliderId: string,
  value: number,
  labelText: string
): void {
  const slider = document.getElementById(sliderId) as HTMLInputElement | null;

  if (slider) {
    slider.value = String(value);
  }

  const label = document.getElementById(`${sliderId}-label`);

  if (label) {
    label.innerText = labelText;
  }
}

function setScaleState(scale: Types.Point2): void {
  scaleX = scale[0];
  scaleY = scale[1];

  setSliderValue(scaleXSliderId, scaleX, formatScaleLabel('X', scaleX));
  setSliderValue(scaleYSliderId, scaleY, formatScaleLabel('Y', scaleY));
}

function syncScaleSlidersFromViewport(): void {
  const viewport = getTargetViewports()[0];
  const [currentScaleX, currentScaleY] = viewport.getScale();

  setScaleState([currentScaleX, currentScaleY]);
}

function applyScale(scale: ScaleValue, anchorToCenter = false): void {
  const resolvedScale: Types.Point2 =
    typeof scale === 'number' ? [scale, scale] : scale;

  setScaleState(resolvedScale);

  for (const viewport of getTargetViewports()) {
    viewport.setScale(
      scale,
      anchorToCenter ? getViewportCanvasCenter(viewport) : undefined
    );
    viewport.render();
  }

  updateInfo();
}

function applyDisplayAreaScaleMode(
  scaleMode: 'fitAspect' | 'fitWidth' | 'fitHeight' | 'absolute'
): void {
  setScaleState([1, 1]);

  for (const viewport of getTargetViewports()) {
    viewport.setViewFraming({
      displayArea: {
        imageArea: [1, 1],
        imageCanvasPoint: {
          imagePoint: [0.5, 0.5],
          canvasPoint: [0.5, 0.5],
        },
        scaleMode,
      },
    });
    viewport.render();
  }

  updateInfo();
}

function resetTargetViewports(): void {
  setScaleState([1, 1]);

  for (const viewport of getTargetViewports()) {
    viewport.resetViewState();
    viewport.setScale([1, 1]);
    viewport.render();
  }

  updateInfo();
}

function updateInfo(): void {
  for (const viewportId of [acquisitionViewportId, sagittalViewportId]) {
    const viewport = getViewport(viewportId);
    const scale = viewport.getScale();
    const zoom = viewport.getZoom();
    const viewState = viewport.getViewState();
    const info = viewportInfo.get(viewportId);

    if (!info) {
      continue;
    }

    info.innerText = [
      `scale: [${scale[0].toFixed(2)}, ${scale[1].toFixed(2)}]`,
      `legacy zoom: ${zoom.toFixed(2)}`,
      `scaleMode: ${viewState.scaleMode ?? 'fit'}`,
      `viewport: ${viewportWidthPx} x ${viewportHeightPx}`,
    ].join('\n');
  }
}

addDropdownToToolbar({
  labelText: 'Target',
  options: {
    values: ['both', 'acquisition', 'sagittal'],
    defaultValue: 'both',
  },
  onSelectedValueChange: (value) => {
    activeTarget = value as ScaleTarget;
    syncScaleSlidersFromViewport();
    updateInfo();
  },
});

addButtonToToolbar({
  title: 'Scale [1, 1]',
  onClick: () => {
    scaleX = 1;
    scaleY = 1;
    applyScale([scaleX, scaleY]);
  },
});

addButtonToToolbar({
  title: 'Uniform 1.5',
  onClick: () => {
    scaleX = 1.5;
    scaleY = 1.5;
    applyScale(1.5);
  },
});

addButtonToToolbar({
  title: 'Wide [2, 1]',
  onClick: () => {
    scaleX = 2;
    scaleY = 1;
    applyScale([scaleX, scaleY]);
  },
});

addButtonToToolbar({
  title: 'Tall [1, 2]',
  onClick: () => {
    scaleX = 1;
    scaleY = 2;
    applyScale([scaleX, scaleY]);
  },
});

addButtonToToolbar({
  title: 'Center Wide [2, 1]',
  onClick: () => {
    scaleX = 2;
    scaleY = 1;
    applyScale([scaleX, scaleY], true);
  },
});

addButtonToToolbar({
  title: 'Fit Aspect',
  onClick: () => {
    applyDisplayAreaScaleMode('fitAspect');
  },
});

addButtonToToolbar({
  title: 'Fit Width',
  onClick: () => {
    applyDisplayAreaScaleMode('fitWidth');
  },
});

addButtonToToolbar({
  title: 'Fit Height',
  onClick: () => {
    applyDisplayAreaScaleMode('fitHeight');
  },
});

addButtonToToolbar({
  title: 'Absolute Fill',
  onClick: () => {
    applyDisplayAreaScaleMode('absolute');
  },
});

addButtonToToolbar({
  title: 'Reset',
  onClick: resetTargetViewports,
});

addSliderToToolbar({
  id: scaleXSliderId,
  title: 'Scale X',
  range: [0.25, 3],
  step: 0.05,
  defaultValue: 1,
  onSelectedValueChange: (value) => {
    setScaleState([Number(value), scaleY]);
    applyScale([scaleX, scaleY]);
  },
  updateLabelOnChange: (value, label) => {
    label.innerText = formatScaleLabel('X', Number(value));
  },
});

addSliderToToolbar({
  id: scaleYSliderId,
  title: 'Scale Y',
  range: [0.25, 3],
  step: 0.05,
  defaultValue: 1,
  onSelectedValueChange: (value) => {
    setScaleState([scaleX, Number(value)]);
    applyScale([scaleX, scaleY]);
  },
  updateLabelOnChange: (value, label) => {
    label.innerText = formatScaleLabel('Y', Number(value));
  },
});

setScaleState([scaleX, scaleY]);

function addCameraListeners(): void {
  for (const element of [acquisitionElement, sagittalElement]) {
    element.addEventListener(Events.CAMERA_MODIFIED, updateInfo);
  }
}

async function run() {
  await initDemo();

  const imageIds = await createImageIdsAndCacheMetaData({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot:
      getLocalUrl() || 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb',
  });
  const middleImageIndex = Math.floor(imageIds.length / 2);
  const renderingEngine = new RenderingEngine(renderingEngineId);

  renderingEngine.enableElement({
    viewportId: acquisitionViewportId,
    type: ViewportType.PLANAR,
    element: acquisitionElement,
    defaultOptions: {
      background: acquisitionViewportBackground,
    },
  });
  renderingEngine.enableElement({
    viewportId: sagittalViewportId,
    type: ViewportType.PLANAR,
    element: sagittalElement,
    defaultOptions: {
      background: sagittalViewportBackground,
      orientation: OrientationAxis.SAGITTAL,
    },
  });

  const acquisitionViewport = getViewport(acquisitionViewportId);
  const sagittalViewport = getViewport(sagittalViewportId);

  displaySetRegistry.add(stackDisplaySetId, {
    imageIds,
  });
  displaySetRegistry.add(volumeDisplaySetId, {
    imageIds,
    volumeId,
  });

  await Promise.all([
    acquisitionViewport.setDisplaySets({
      displaySetId: stackDisplaySetId,
      options: { initialImageIdIndex: middleImageIndex },
    }),
    sagittalViewport.setDisplaySets({
      displaySetId: volumeDisplaySetId,
      options: {
        orientation: OrientationAxis.SAGITTAL,
        initialImageIdIndex: middleImageIndex,
      },
    }),
  ]);

  acquisitionViewport.setDisplaySetAppearance(stackDisplaySetId, {
    voiRange: ctVoiRange,
  });
  sagittalViewport.setDisplaySetAppearance(volumeDisplaySetId, {
    voiRange: ctVoiRange,
  });

  addCameraListeners();
  acquisitionViewport.render();
  sagittalViewport.render();
  updateInfo();
}

run();
