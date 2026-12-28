/**
 * A test fixture, not an example. The Playwright specs in tests/genericViewport
 * open it to test how planar viewports read and draw a CT and a PT: automatic
 * texture selection, slabs, parity of the CPU and the GPU draw, and the
 * fallbacks of the render plan. Only the Playwright build includes it
 * (`build-all-examples-cli.js --test-fixtures`). To open it by hand, serve it
 * with `node utils/ExampleRunner/build-all-examples-cli.js --fromRoot
 * --test-fixtures planarRenderingFixture`.
 *
 * The specs read the ids below, the order of the viewports, the class
 * `slice-first-viewport` and the canvas sizes of this layout, and set
 * `?textureMode=` and `?debug=false`, which `initDemo` reads.
 */
import type { PlanarViewport, Types } from '@cornerstonejs/core';
import {
  RenderingEngine,
  Enums,
  displaySetRegistry,
  volumeLoader,
} from '@cornerstonejs/core';
import {
  initDemo,
  createImageIdsAndCacheMetaData,
  setTitleAndDescription,
  ctVoiRange,
} from '../../../utils/demo/helpers';

const { ViewportType, OrientationAxis } = Enums;

const renderingEngineId = 'myRenderingEngine';
const wadoRsRoot = 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb';
const StudyInstanceUID =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463';
const ctSeriesInstanceUID =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561';
const ptSeriesInstanceUID =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.879445243400782656317561081015';
const volumeLoaderScheme = 'cornerstoneStreamingImageVolume';
const ctVolumeId = `${volumeLoaderScheme}:SLICE_FIRST_CT`;
const ptVolumeId = `${volumeLoaderScheme}:SLICE_FIRST_PT`;
const ctDisplaySetId = 'slice-first:ct';
const ptDisplaySetId = 'slice-first:pt';
const ptVoiRange = { lower: 0, upper: 5 };
/**
 * hsv over 0 to 5, clear at 0 and faint for low uptake, so the CT stays
 * visible under the PT. The values are PT values.
 */
const ptColormap = {
  name: 'hsv',
  opacityMapping: [
    { value: 0, opacity: 0 },
    { value: 0.5, opacity: 0.25 },
    { value: 2.5, opacity: 0.6 },
    { value: 5, opacity: 0.8 },
  ],
};
const obliqueTilt = (25 * Math.PI) / 180;
/** The stats overlay of core starts collapsed below this window width. */
const narrowWindowWidth = 700;

type ViewportSpec = {
  viewportId: string;
  orientation:
    | Enums.OrientationAxis.AXIAL
    | Enums.OrientationAxis.SAGITTAL
    | Enums.OrientationAxis.CORONAL
    | Types.OrientationVectors;
  withPet: boolean;
};

/** In the order of the page: the specs read the pixels of a viewport by its index. */
const viewportSpecs: ViewportSpec[] = [
  {
    viewportId: 'CT_AXIAL',
    orientation: OrientationAxis.AXIAL,
    withPet: false,
  },
  {
    viewportId: 'CT_SAGITTAL',
    orientation: OrientationAxis.SAGITTAL,
    withPet: false,
  },
  {
    viewportId: 'FUSION_CORONAL',
    orientation: OrientationAxis.CORONAL,
    withPet: true,
  },
  {
    viewportId: 'CT_OBLIQUE',
    orientation: {
      viewPlaneNormal: [0, Math.sin(obliqueTilt), -Math.cos(obliqueTilt)],
      viewUp: [0, -Math.cos(obliqueTilt), -Math.sin(obliqueTilt)],
    },
    withPet: false,
  },
];
const viewportIds = viewportSpecs.map(({ viewportId }) => viewportId);
const statsOverlayShown =
  new URLSearchParams(window.location.search).get('debug') !== 'false';

setTitleAndDescription(
  'Planar rendering test fixture',
  'The Playwright specs in tests/genericViewport open this page. It is not an example.'
);

// The tolerances of the specs are measured on the canvas sizes of this
// layout: two columns, narrowed to leave room for an open stats overlay.
const style = document.createElement('style');
style.textContent = `
  .slice-first-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
    margin: 8px 12px;
  }
  .slice-first-cell {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  body.beside-stats-overlay #content {
    max-width: max(360px, calc(100vw - 820px));
  }
  .slice-first-viewport {
    width: 100%;
    aspect-ratio: 1 / 1;
    max-height: 85vh;
  }
`;
document.head.appendChild(style);

const content = document.getElementById('content');
const viewportGrid = document.createElement('div');
const elementsByViewportId = new Map<string, HTMLDivElement>();

viewportGrid.className = 'slice-first-grid';
document.body.classList.toggle(
  'beside-stats-overlay',
  statsOverlayShown && window.innerWidth >= narrowWindowWidth
);
content.appendChild(viewportGrid);

for (const { viewportId } of viewportSpecs) {
  const cell = document.createElement('div');
  const element = document.createElement('div');

  cell.className = 'slice-first-cell';
  element.className = 'slice-first-viewport';
  cell.appendChild(element);
  viewportGrid.appendChild(cell);
  elementsByViewportId.set(viewportId, element);
}

/** Mounts the display sets of one viewport and sets their look. */
async function mountViewport(
  renderingEngine: RenderingEngine,
  spec: ViewportSpec,
  initialImageIdIndexes: Record<string, number>
): Promise<void> {
  const viewport = renderingEngine.getViewport<PlanarViewport>(spec.viewportId);
  const displaySetIds = spec.withPet
    ? [ctDisplaySetId, ptDisplaySetId]
    : [ctDisplaySetId];
  const entries = displaySetIds.map((displaySetId) => ({
    displaySetId,
    options: {
      orientation: spec.orientation,
      initialImageIdIndex: initialImageIdIndexes[displaySetId],
    },
  }));

  await viewport.setDisplaySets(...entries);

  viewport.setDisplaySetAppearance(ctDisplaySetId, { voiRange: ctVoiRange });

  if (spec.withPet) {
    viewport.setDisplaySetAppearance(ptDisplaySetId, {
      voiRange: ptVoiRange,
      colormap: ptColormap,
    });
  }
}

async function run() {
  await initDemo({
    core: {
      rendering: { planar: { textureMode: 'auto' } },
      debug: { statsOverlay: true },
    },
  });

  const [ctImageIds, ptImageIds] = await Promise.all([
    createImageIdsAndCacheMetaData({
      StudyInstanceUID,
      SeriesInstanceUID: ctSeriesInstanceUID,
      wadoRsRoot,
    }),
    createImageIdsAndCacheMetaData({
      StudyInstanceUID,
      SeriesInstanceUID: ptSeriesInstanceUID,
      wadoRsRoot,
    }),
  ]);

  const renderingEngine = new RenderingEngine(renderingEngineId);
  const viewportInputs = viewportSpecs.map(({ viewportId, orientation }) => ({
    viewportId,
    type: ViewportType.PLANAR,
    element: elementsByViewportId.get(viewportId),
    defaultOptions: {
      orientation,
      background: [0, 0, 0] as Types.Point3,
    },
  }));

  renderingEngine.setViewports(viewportInputs);

  const [ctVolume, ptVolume] = await Promise.all([
    volumeLoader.createAndCacheVolume(ctVolumeId, { imageIds: ctImageIds }),
    volumeLoader.createAndCacheVolume(ptVolumeId, { imageIds: ptImageIds }),
  ]);

  ctVolume.load();
  ptVolume.load();

  displaySetRegistry.add(ctDisplaySetId, {
    imageIds: ctImageIds,
    volumeId: ctVolumeId,
  });
  displaySetRegistry.add(ptDisplaySetId, {
    imageIds: ptImageIds,
    volumeId: ptVolumeId,
  });

  const initialImageIdIndexes = {
    [ctDisplaySetId]: Math.floor(ctImageIds.length / 2),
    [ptDisplaySetId]: Math.floor(ptImageIds.length / 2),
  };

  await Promise.all(
    viewportSpecs.map((spec) =>
      mountViewport(renderingEngine, spec, initialImageIdIndexes)
    )
  );

  // Keeps the canvases at the size of their elements when the window or the
  // layout changes. A spec that resizes one element resizes the engine itself.
  new ResizeObserver(() => renderingEngine.resize(true, false)).observe(
    viewportGrid
  );

  renderingEngine.renderViewports(viewportIds);
}

run();
