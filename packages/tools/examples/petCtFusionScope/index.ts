import type { PlanarViewport, Types } from '@cornerstonejs/core';
import * as cornerstone from '@cornerstonejs/core';
import {
  Enums,
  RenderingEngine,
  displaySetRegistry,
  volumeLoader,
} from '@cornerstonejs/core';
import {
  Enums as ToolEnums,
  LengthTool,
  StackScrollTool,
  ToolGroupManager,
  addTool,
  annotation,
  context,
  segmentation,
  synchronizers,
} from '@cornerstonejs/tools';
import {
  addCheckboxToToolbar,
  initDemo,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import { loadDemoSeries } from '../../../../utils/demo/helpers/loadDemoSeries';
import {
  ctPresentation,
  petColorMapPresentation,
  petPresentation,
} from '../../../../utils/demo/helpers/volumePresentationRecipes';
import { fillVolumeLabelmapWithMockData } from '../../../../utils/test/testUtils';

const StudyInstanceUID =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463';
const ctSeriesInstanceUID =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561';
const petSeriesInstanceUID =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.879445243400782656317561081015';
const renderingEngineId = 'petCtFusionScope';
const ctDisplaySetId = 'petCtFusionScope:ct';
const petDisplaySetId = 'petCtFusionScope:pet';
const ctVolumeId = 'cornerstoneStreamingImageVolume:petCtFusionScope:ct';
const petVolumeId = 'cornerstoneStreamingImageVolume:petCtFusionScope:pet';
const segmentationId = 'petCtFusionScope:mask';

setTitleAndDescription(
  'What appears where on PET/CT',
  'A length drawn on the CT and a mask made from the CT, on the CT, the PET and their fusion. Under each viewport, a line says whether each is shown, hidden or not in this viewport, and which rule decided. Include CT measurements on the PET to widen its scope, or hide the length on the PET to close its eye there. Scroll with the wheel.'
);

const content = document.getElementById('content');
const viewportGrid = document.createElement('div');
viewportGrid.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px';
content.append(viewportGrid);

function addViewportElement(id: string, title: string) {
  const panel = document.createElement('div');
  const caption = document.createElement('p');
  const element = document.createElement('div');
  const status = document.createElement('ul');
  caption.textContent = title;
  element.id = id + '-viewport';
  status.id = id + '-status';
  element.style.cssText = 'width:320px;height:320px';
  element.oncontextmenu = (event) => event.preventDefault();
  panel.style.width = '320px';
  panel.append(caption, element, status);
  viewportGrid.append(panel);
  return element;
}

const ctElement = addViewportElement('ct', 'CT');
const petElement = addViewportElement('pet', 'PET');
const fusionElement = addViewportElement('fusion', 'Fusion of CT and PET');

async function run() {
  // These are the built-in defaults. An app can omit them or set them once at startup.
  // Cornerstone also checks the frame of reference automatically.
  await initDemo({
    tools: {
      display: {
        scope: {
          annotation: { displaySet: 'same', dimensionGroup: 'same' },
          segmentation: { dimensionGroup: 'same' },
        },
        defaultRepresentation: 'source',
      },
    },
  });

  const ctImageIds = await loadDemoSeries({
    StudyInstanceUID,
    SeriesInstanceUID: ctSeriesInstanceUID,
  });
  const petImageIds = await loadDemoSeries({
    StudyInstanceUID,
    SeriesInstanceUID: petSeriesInstanceUID,
  });
  const ctVolume = await volumeLoader.createAndCacheVolume(ctVolumeId, {
    imageIds: ctImageIds,
  });
  const petVolume = await volumeLoader.createAndCacheVolume(petVolumeId, {
    imageIds: petImageIds,
  });
  ctVolume.load();
  petVolume.load();
  displaySetRegistry.add(ctDisplaySetId, {
    imageIds: ctImageIds,
    volumeId: ctVolumeId,
  });
  displaySetRegistry.add(petDisplaySetId, {
    imageIds: petImageIds,
    volumeId: petVolumeId,
  });

  const renderingEngine = new RenderingEngine(renderingEngineId);
  const white: Types.Point3 = [1, 1, 1];
  renderingEngine.setViewports([
    { viewportId: 'ct', type: Enums.ViewportType.PLANAR, element: ctElement },
    {
      viewportId: 'pet',
      type: Enums.ViewportType.PLANAR,
      element: petElement,
      defaultOptions: { background: white },
    },
    {
      viewportId: 'fusion',
      type: Enums.ViewportType.PLANAR,
      element: fusionElement,
    },
  ]);
  const ctViewport = renderingEngine.getViewport<PlanarViewport>('ct');
  const petViewport = renderingEngine.getViewport<PlanarViewport>('pet');
  const fusionViewport = renderingEngine.getViewport<PlanarViewport>('fusion');
  const viewports = [ctViewport, petViewport, fusionViewport];

  // The length can be moved but no new one drawn. The wheel scrolls all three.
  addTool(LengthTool);
  addTool(StackScrollTool);
  const toolGroup = ToolGroupManager.createToolGroup('petCtFusionScope');
  toolGroup.addTool(LengthTool.toolName);
  toolGroup.addTool(StackScrollTool.toolName);
  toolGroup.setToolPassive(LengthTool.toolName);
  toolGroup.setToolActive(StackScrollTool.toolName, {
    bindings: [{ mouseButton: ToolEnums.MouseBindings.Wheel }],
  });
  const synchronizer =
    synchronizers.createCameraPositionSynchronizer('petCtFusionScope');
  for (const viewport of viewports) {
    toolGroup.addViewport(viewport.id, renderingEngineId);
    synchronizer.add({ renderingEngineId, viewportId: viewport.id });
  }

  const axial = { orientation: Enums.OrientationAxis.AXIAL };
  const middle = {
    ...axial,
    initialImageIdIndex: Math.floor(ctImageIds.length / 2),
  };
  await ctViewport.setDisplaySets({
    displaySetId: ctDisplaySetId,
    options: middle,
  });
  await petViewport.setDisplaySets({
    displaySetId: petDisplaySetId,
    options: axial,
  });
  await fusionViewport.setDisplaySets(
    { displaySetId: ctDisplaySetId, options: middle },
    { displaySetId: petDisplaySetId, options: axial }
  );
  const ctAppearance = ctPresentation();
  const petAppearance = petPresentation();
  const petColors = petColorMapPresentation();
  ctViewport.setDisplaySetAppearance(ctDisplaySetId, ctAppearance);
  petViewport.setDisplaySetAppearance(petDisplaySetId, petAppearance);
  fusionViewport.setDisplaySetAppearance(ctDisplaySetId, ctAppearance);
  fusionViewport.setDisplaySetAppearance(petDisplaySetId, petColors);

  // Open the PET on the slice of the CT.
  const ctCamera = ctViewport.getResolvedView().toICamera();
  petViewport.setViewState({
    slice: { kind: 'volumePoint', sliceWorldPoint: ctCamera.focalPoint },
  });
  renderingEngine.render();

  // A mask made from the CT. Its segmentation rule has no display set
  // check, so every viewport in the CT's frame of reference shows it.
  const mask = volumeLoader.createAndCacheDerivedLabelmapVolume(ctVolumeId, {
    volumeId: segmentationId,
  });
  fillVolumeLabelmapWithMockData({ volumeId: mask.volumeId, cornerstone });
  segmentation.addSegmentations([
    {
      segmentationId,
      source: { displaySetId: ctDisplaySetId },
      representation: {
        type: ToolEnums.SegmentationRepresentations.Labelmap,
        data: { volumeId: mask.volumeId },
      },
    },
  ]);

  // A length drawn on the CT. Its annotation rule needs the same display
  // set, so the PET leaves it out, and the fusion, which includes the CT,
  // shows it.
  const { clientWidth, clientHeight } = ctElement;
  const start = ctViewport.canvasToWorld([clientWidth * 0.3, clientHeight / 2]);
  const end = ctViewport.canvasToWorld([clientWidth * 0.7, clientHeight / 2]);
  const drawn = LengthTool.hydrate(ctViewport, [start, end]);
  const length = annotation.get(drawn.annotationUID);
  const lengthOnPet = length.display.forViewport(petViewport);
  const pet = context.forViewport(petViewport);

  // Scope decides whether the length belongs in the PET viewport.
  addCheckboxToToolbar({
    id: 'pet-scope',
    title: 'Include CT measurements on the PET (scope)',
    onChange: (include) => {
      if (include) {
        // Drop the display set check. The dimension group must still match.
        pet.scope.configure({ annotation: { dimensionGroup: 'same' } });
      } else {
        // Back to the rule stated at initDemo.
        pet.scope.reset();
      }
    },
  });

  // The eye hides an item that belongs in the viewport. Scope still decides
  // what belongs there.
  addCheckboxToToolbar({
    id: 'pet-eye',
    title: 'Hide the length on the PET (eye)',
    onChange: (hidden) => {
      lengthOnPet.setVisible(!hidden);
    },
  });

  function explain(
    viewport: PlanarViewport,
    target: { annotationUID: string } | { segmentationId: string },
    kind: 'annotation' | 'segmentation'
  ) {
    const view = context.forViewport(viewport);
    const row = view.inspect(target);
    if (!row) return 'not stored';
    if (!row.eligible) {
      return `not in this viewport (${row.scopeKey ?? row.reason} rule)`;
    }
    if (!row.visible) return 'hidden (its eye is closed in this viewport)';
    if (!row.wouldDraw) return 'in this viewport, on another slice';
    // The rules that passed: the frame check, then this viewport's rule.
    const rules = view.scope.get();
    const passed = ['frame of reference', ...Object.keys(rules[kind])];
    const last = passed.pop();
    return `shown (${passed.join(', ')} and ${last} match)`;
  }

  const lengthTarget = { annotationUID: length.annotationUID };
  const maskTarget = { segmentationId };
  function refresh() {
    for (const viewport of viewports) {
      const items = [
        'Length: ' + explain(viewport, lengthTarget, 'annotation'),
        'Mask: ' + explain(viewport, maskTarget, 'segmentation'),
      ];
      const status = document.getElementById(viewport.id + '-status');
      status.replaceChildren(
        ...items.map((text) => {
          const item = document.createElement('li');
          item.textContent = text;
          return item;
        })
      );
    }
  }
  for (const viewport of viewports) {
    const view = context.forViewport(viewport);
    view.subscribe(refresh);
  }
  refresh();
}

run();
