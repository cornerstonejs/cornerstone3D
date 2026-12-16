import { context, segmentation } from '@cornerstonejs/tools';
import {
  addButtonToToolbar,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import { createLabelmapExample } from '../../../../utils/demo/helpers/createLabelmapExample';

setTitleAndDescription(
  'Segment colors by viewport',
  'Both views show the same segmentation. The left view starts with local colors. Change a color, then reset to see the shared colors again.'
);

async function run() {
  const segmentationId = 'SEGMENTATION_ID_1';
  const [left, right] = await createLabelmapExample(
    ['CT_AXIAL_STACK', 'CT_AXIAL_STACK_2'],
    [{ segmentationId, offset: 0 }]
  );
  const mask = segmentation.get(segmentationId);
  mask.segment(1).display.forViewport(left).setStyle({ color: '#0000ff' });
  mask.segment(2).display.forViewport(left).setStyle({ color: '#ffff00' });

  for (const viewport of [left, right]) {
    context
      .forViewport(viewport)
      .configure({ activeSegmentationId: segmentationId });
    const side = viewport === left ? 'Left' : 'Right';
    const reset: Array<() => void> = [];
    for (const index of [1, 2]) {
      const local = mask.segment(index).display.forViewport(viewport);
      const label = document.createElement('label');
      label.textContent = `${side} segment ${index}`;
      const picker = document.createElement('input');
      picker.type = 'color';
      const sync = () => {
        const hex = local
          .getColor()
          .slice(0, 3)
          .map((v) => v.toString(16).padStart(2, '0'));
        picker.value = '#' + hex.join('');
      };
      sync();
      picker.oninput = () => local.setStyle({ color: picker.value });
      label.appendChild(picker);
      document.getElementById('demo-toolbar').appendChild(label);
      reset.push(() => {
        local.resetStyle('color');
        sync();
      });
    }
    addButtonToToolbar({
      title: `Reset ${side.toLowerCase()} colors`,
      onClick: () => reset.forEach((fn) => fn()),
    });
    viewport.render();
  }
}
run();
