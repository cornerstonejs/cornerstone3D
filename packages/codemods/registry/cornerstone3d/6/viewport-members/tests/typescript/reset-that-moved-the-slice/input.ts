import type { Types, VideoViewport, WSIViewport } from '@cornerstonejs/core';
import { Enums, RenderingEngine } from '@cornerstonejs/core';

const engine = new RenderingEngine('engine');

export function resetMpr(viewport: Types.IVolumeViewport) {
  viewport.resetCamera();
  viewport.resetCamera({ resetZoom: true });
  viewport.resetCameraForResize();
  viewport.resetCamera({ resetPan: false });
  viewport.resetCamera({ resetToCenter: false });
  viewport.render();
}

export function resetAny(id: string) {
  engine.getViewport(id).resetCamera();
  engine.getViewport(id)?.resetCamera({ resetOrientation: false });
}

// The reset button of a viewer with every kind of pane.
export function resetButton(viewport: Types.IViewport) {
  const vp = viewport as Types.IStackViewport;
  vp.resetCamera();
}

// Only the name shows a viewport here.
export function resetByName(viewport, app: { viewport }) {
  viewport.resetCamera();
  app.viewport.resetCameraForResize();
  viewport.resetCamera({ resetPan: false });
}

export function keepsItsImage(
  stack: Types.IStackViewport,
  video: VideoViewport,
  slide: WSIViewport
) {
  stack.resetCamera();
  stack.resetCameraForResize();
  video.resetCamera();
  slide.resetCamera();
  engine.enableElement({
    viewportId: 'surface',
    element: stack.element,
    type: Enums.ViewportType.VOLUME_3D,
  });
  engine.getViewport('surface').resetCamera();
}

export async function windows(video: VideoViewport, stack: Types.IStackViewport) {
  await video.setDisplaySets({ displaySetId: 'cine' });
  video.setProperties({ voiRange: { lower: 20, upper: 200 } });
  video.setProperties({ loop: true });
  video.setAverageWhite([250, 240, 230]);
  await stack.setDisplaySets({ displaySetId: 'ct' });
  stack.setProperties({ voiRange: { lower: -160, upper: 240 } });
}

export function already(viewport: Types.IVolumeViewport) {
  viewport.resetViewState();
}
