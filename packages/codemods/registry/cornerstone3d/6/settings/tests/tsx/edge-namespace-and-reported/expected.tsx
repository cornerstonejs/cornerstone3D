import React from 'react';
import * as cornerstone from '@cornerstonejs/core';
import { getUseGenericViewport, setUseCPURendering } from '@cornerstonejs/core';

cornerstone.setRenderBackend('cpu');
cornerstone.init({
  rendering: { useCPURendering: true, planar: { textureMode: '3d' } },
});

export function Toggle() {
  const handlers = [setUseCPURendering];

  return (
    <button onClick={() => setUseCPURendering(true, false)}>
      {String(getUseGenericViewport())} {handlers.length}
    </button>
  );
}
