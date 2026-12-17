import { context } from '@cornerstonejs/tools';
import {
  addToggleButtonToToolbar,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import { createLabelmapExample } from '../../../../utils/demo/helpers/createLabelmapExample';

setTitleAndDescription(
  'Labelmap defaults for one viewport',
  'Both viewports show the same two masks. Toggle the outlines on the left. The right viewport keeps the shared defaults.'
);

async function run() {
  const [left, right] = await createLabelmapExample(
    ['CT_AXIAL_STACK', 'CT_AXIAL_STACK_2'],
    [
      { segmentationId: 'SEGMENTATION_ID_1', offset: 50 },
      { segmentationId: 'SEGMENTATION_ID_2', offset: -50 },
    ]
  );
  for (const viewport of [left, right]) {
    context
      .forViewport(viewport)
      .configure({ activeSegmentationId: 'SEGMENTATION_ID_2' });
    viewport.render();
  }

  addToggleButtonToToolbar({
    title: 'toggle outline rendering for left viewport',
    defaultToggle: true,
    onClick: (show) =>
      context.forViewport(left).setDefaultStyle('Labelmap', {
        renderOutline: show,
        renderOutlineInactive: show,
      }),
  });
}
run();
