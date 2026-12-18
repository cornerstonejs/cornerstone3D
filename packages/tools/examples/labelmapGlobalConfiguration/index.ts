import { context, segmentation } from '@cornerstonejs/tools';
import {
  addSliderToToolbar,
  addToggleButtonToToolbar,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import { createLabelmapExample } from '../../../../utils/demo/helpers/createLabelmapExample';

setTitleAndDescription(
  'Labelmap defaults',
  'The upper-left mask is selected. Compare its fill and outline with the unselected mask at the lower right. These style defaults apply across viewports.'
);

async function run() {
  // The helper adds both masks once. The view matches the scope, and with
  // 'source' it uses the Labelmap the helper supplies.
  const [viewport] = await createLabelmapExample(
    ['CT_AXIAL_STACK'],
    [
      { segmentationId: 'SEGMENTATION_ID_1', offset: 50 },
      { segmentationId: 'SEGMENTATION_ID_2', offset: -50 },
    ],
    // These are the built-in defaults. An app can omit them or set them once at startup.
    // Cornerstone also checks the frame of reference automatically.
    {
      tools: {
        display: {
          scope: {
            annotation: { displaySet: 'same', dimensionGroup: 'same' },
            segmentation: { dimensionGroup: 'same' },
          },
          defaultRepresentation: 'source',
        },
      },
    }
  );
  const view = context.forViewport(viewport);
  view.configure({ activeSegmentationId: 'SEGMENTATION_ID_2' });

  addToggleButtonToToolbar({
    title: 'toggle render inactive segmentations',
    onClick: (show) => view.configure({ renderInactiveSegmentations: show }),
    defaultToggle: true,
  });
  addToggleButtonToToolbar({
    title: 'toggle outline rendering',
    defaultToggle: true,
    onClick: (renderOutline) =>
      segmentation.setDefaultStyle('Labelmap', { renderOutline }),
  });
  addToggleButtonToToolbar({
    title: 'toggle fill rendering',
    defaultToggle: true,
    onClick: (renderFill) =>
      segmentation.setDefaultStyle('Labelmap', { renderFill }),
  });

  const defaults = segmentation.getDefaultStyle('Labelmap');
  function slider(
    id: string,
    title: string,
    property:
      | 'outlineWidth'
      | 'outlineOpacity'
      | 'outlineWidthInactive'
      | 'fillAlpha'
      | 'fillAlphaInactive',
    percent = false
  ) {
    const scale = percent ? 100 : 1;
    addSliderToToolbar({
      id,
      title,
      range: percent ? [0, 100] : [1, 5],
      defaultValue: defaults[property] * scale,
      onSelectedValueChange: (value) =>
        segmentation.setDefaultStyle('Labelmap', {
          [property]: Number(value) / scale,
        }),
    });
  }
  slider('outlineWidthActive', 'outline width active', 'outlineWidth');
  slider('outlineAlphaActive', 'outline alpha active', 'outlineOpacity', true);
  slider(
    'outlineWidthInactive',
    'outline width inactive',
    'outlineWidthInactive'
  );
  slider('fillAlphaActive', 'fill alpha active', 'fillAlpha', true);
  slider('fillAlphaInactive', 'fill alpha inactive', 'fillAlphaInactive', true);
  viewport.render();
}
run();
