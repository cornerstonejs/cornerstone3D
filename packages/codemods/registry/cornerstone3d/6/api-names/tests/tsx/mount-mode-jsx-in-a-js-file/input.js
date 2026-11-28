import React, { useEffect, useRef } from 'react';
import { Enums, getRenderingEngine, displaySetRegistry } from '@cornerstonejs/core';

export function Pane({ imageIds, sagittal }) {
  const element = useRef(null);

  useEffect(() => {
    async function mount() {
      const renderingEngine = getRenderingEngine('engine');
      const viewport = renderingEngine.getViewport('PANE');

      displaySetRegistry.add('ct', { imageIds });

      if (sagittal) {
        await viewport.setDisplaySets({
          displaySetId: 'ct',
          options: { mode: 'volume', orientation: Enums.OrientationAxis.SAGITTAL },
        });
      } else {
        await viewport.setDisplaySets({
          displaySetId: 'ct',
          options: { mode: 'volume' },
        });
      }

      viewport.render();
    }

    mount();
  }, [imageIds, sagittal]);

  return <div ref={element} className="pane" />;
}
