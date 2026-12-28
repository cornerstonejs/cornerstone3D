import { segmentation } from '@cornerstonejs/tools';
import {
  addSliderToToolbar,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import { createLabelmapExample } from '../../../../utils/demo/helpers/createLabelmapExample';

setTitleAndDescription(
  'Style individual segments',
  'Change the fill of segment 1 (the red center) or segment 2 (the green ring). Each segment keeps its own opacity.'
);

async function run() {
  const segmentationId = 'SEGMENTATION_ID_1';
  // The helper adds the mask once. The view matches the scope, and with 'source'
  // it uses the Labelmap the helper supplies.
  const [viewport] = await createLabelmapExample(
    ['CT_AXIAL_STACK'],
    [{ segmentationId, offset: 0 }],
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
  const mask = segmentation.get(segmentationId);
  for (const index of [1, 2]) {
    const segment = mask.segment(index);
    segment.display.setStyle({ fillAlpha: 0.9 }, 'Labelmap');
    addSliderToToolbar({
      id: `fillAlpha${index}`,
      title: `fill alpha for Segment ${index}`,
      range: [0, 100],
      defaultValue: 90,
      onSelectedValueChange: (value) =>
        segment.display.setStyle(
          { fillAlpha: Number(value) / 100 },
          'Labelmap'
        ),
    });
  }
  viewport.render();
}
run();
