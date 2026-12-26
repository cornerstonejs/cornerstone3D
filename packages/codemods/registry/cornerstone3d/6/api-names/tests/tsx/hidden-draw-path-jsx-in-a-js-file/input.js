import React, { useEffect, useRef } from 'react';
import { getRenderingEngine, displaySetRegistry } from '@cornerstonejs/core';

export function Pane({ imageIds }) {
  const element = useRef(null);

  useEffect(() => {
    async function mount() {
      const renderingEngine = getRenderingEngine('engine');
      const viewport = renderingEngine.getViewport('PANE');

      displaySetRegistry.add('ct', { imageIds });

      await viewport.setDisplaySets({ displaySetId: 'ct' });
      await viewport.ensureVolume();

      if (viewport.getCurrentMode() === 'volume') {
        viewport.render();
      }
    }

    mount();
  }, [imageIds]);

  return <div ref={element} className="pane" />;
}
