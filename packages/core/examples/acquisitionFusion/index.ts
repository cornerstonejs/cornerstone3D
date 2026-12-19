import {
  RenderingEngine,
  Enums,
  displaySetRegistry,
  imageLoader,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  addTool,
  BrushTool,
  Enums as ToolsEnums,
  segmentation,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import {
  addButtonToToolbar,
  addManipulationBindings,
  initDemo,
  loadDemoSeries,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import {
  ctPresentation,
  petColorMapPresentation,
} from '../../../../utils/demo/helpers/volumePresentationRecipes';

const params = new URLSearchParams(location.search);
const wadoRsRoot = params.get('url') || params.get('wadoRsRoot') || undefined;
const useLegacyMetadataProvider =
  params.get('useLegacyMetadataProvider') === 'true';
const StudyInstanceUID =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463';

setTitleAndDescription(
  'Add PET and a labelmap to CT',
  'Start with CT. Scroll, pan or zoom, then add PET or create a mask and paint with the left button. The CT stays in place.'
);
const element = document.createElement('div');
element.id = 'cornerstone-element';
element.style.width = '512px';
element.style.height = '512px';
element.oncontextmenu = (event) => event.preventDefault();
document.getElementById('content').appendChild(element);

async function run() {
  await initDemo({
    useLegacyMetadataProvider,
    // These are the built-in defaults. An app can omit them or set them once at startup.
    // Cornerstone also checks the frame of reference automatically.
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
  const imageIds = await loadDemoSeries({
    StudyInstanceUID,
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    wadoRsRoot,
  });
  const engine = new RenderingEngine('myRenderingEngine');
  const viewportId = 'CT_ACQUISITION';
  engine.enableElement({
    viewportId,
    type: Enums.ViewportType.PLANAR,
    element,
    defaultOptions: { background: [0.2, 0, 0.2] },
  });
  const viewport = engine.getViewport<PlanarViewport>(viewportId);
  const tools = ToolGroupManager.createToolGroup('fusion');
  addManipulationBindings(tools);
  tools.addViewport(viewportId, engine.id);
  displaySetRegistry.add('CT', { imageIds });
  await viewport.setDisplaySets({
    displaySetId: 'CT',
    options: {
      initialImageIdIndex: Math.floor(imageIds.length / 2),
      appearance: ctPresentation(),
    },
  });
  viewport.setViewFraming({ zoom: 2.4, pan: [-100 / 2.4, -100 / 2.4] });
  viewport.render();

  // Fetch the PET series only on request. It is an overlay on the CT.
  const pet = addButtonToToolbar({
    title: 'Add PET',
    onClick: async () => {
      pet.disabled = true;
      try {
        if (
          viewport.getDisplaySets().some((set) => set.displaySetId === 'PET')
        ) {
          await viewport.removeDisplaySet('PET');
          pet.textContent = 'Add PET';
        } else {
          if (!displaySetRegistry.get('PET')) {
            const petImages = await loadDemoSeries({
              StudyInstanceUID,
              SeriesInstanceUID:
                '1.3.6.1.4.1.14519.5.2.1.7009.2403.879445243400782656317561081015',
              wadoRsRoot,
            });
            displaySetRegistry.add('PET', { imageIds: petImages });
          }
          await viewport.addDisplaySet('PET', {
            role: 'overlay',
            appearance: petColorMapPresentation(),
          });
          pet.textContent = 'Remove PET';
        }
        viewport.render();
      } finally {
        pet.disabled = false;
      }
    },
  });

  // The labelmap always uses the CT grid, even when PET is visible.
  const mask = addButtonToToolbar({
    title: 'Create editable labelmap',
    onClick: async () => {
      mask.disabled = true;
      const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
      const segmentationId = 'MY_SEGMENTATION_ID';
      // The view matches the scope, with or without PET. With 'source', it uses
      // the Labelmap supplied here.
      await segmentation.addSegmentations([
        {
          segmentationId,
          representation: {
            type: ToolsEnums.SegmentationRepresentations.Labelmap,
            data: { imageIds: images.map((image) => image.imageId) },
          },
        },
      ]);
      addTool(BrushTool);
      tools.addTool(BrushTool.toolName);
      tools.setToolActive(BrushTool.toolName, {
        bindings: [{ mouseButton: ToolsEnums.MouseBindings.Primary }],
      });
      mask.textContent = 'Editing CT labelmap';
    },
  });
}
run();
