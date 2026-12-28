import { Enums, type PlanarViewport } from '@cornerstonejs/core';
import { segmentation } from '@cornerstonejs/tools';
import {
  addSliderToToolbar,
  addToggleButtonToToolbar,
} from '../../../../utils/demo/helpers';

/** Change only the CT appearance. The projected mask follows its reference. */
export function addSlabControls(
  viewport: PlanarViewport,
  displaySetId: string,
  segmentationId: string
) {
  const plan = document.createElement('output');
  plan.id = 'axial-plan';
  const update = () => {
    const text = viewport
      .getRenderPlan()
      .map((layer) => {
        const label = layer.displaySetId === displaySetId ? 'CT' : 'Mask';
        const sampling =
          layer.reslice === 'texture3d'
            ? '3D texture'
            : layer.draw === 'canvas'
              ? 'Canvas'
              : '2D texture';
        return label + ' · ' + sampling + ' · ' + layer.slab + ' mm';
      })
      .join('  |  ');
    if (plan.value !== text) plan.value = text;
  };

  addSliderToToolbar({
    id: 'axial-slab',
    title: 'Axial slab (mm)',
    range: [0, 40],
    step: 1,
    defaultValue: 0,
    onSelectedValueChange: (value) => {
      const slabThickness = Number(value);
      viewport.setDisplaySetAppearance(displaySetId, {
        slabThickness,
        blendMode: slabThickness
          ? Enums.BlendModes.MAXIMUM_INTENSITY_BLEND
          : Enums.BlendModes.COMPOSITE,
      });
      viewport.render();
    },
  });
  const mask = segmentation.get(segmentationId).display.forViewport(viewport);
  addToggleButtonToToolbar({
    id: 'smooth-edges',
    title: 'Smooth axial mask',
    defaultToggle: !!mask.getStyle('Labelmap').smoothEdges,
    onClick: (smoothEdges) => mask.setStyle({ smoothEdges }, 'Labelmap'),
  });
  document.getElementById('demo-toolbar').append(plan);
  update();
  viewport.element.addEventListener(Enums.Events.RENDER_PLAN_CHANGED, update);
}
