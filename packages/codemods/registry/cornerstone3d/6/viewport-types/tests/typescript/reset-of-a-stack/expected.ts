import type { ECGViewport, Types } from '@cornerstonejs/core';
import { Enums, RenderingEngine } from '@cornerstonejs/core';

const engine = new RenderingEngine('engine');
const stackId = 'CT';
const viewportId = 'converted';

export function create(element: HTMLDivElement) {
  engine.setViewports([
    { viewportId: stackId, element, type: Enums.ViewportType.PLANAR },
    { viewportId: 'text', element, type: 'planar' },
    { viewportId: 'surface', element, type: Enums.ViewportType.VOLUME_3D },
    {
      viewportId: 'MPR',
      element,
      type: Enums.ViewportType.PLANAR,
      defaultOptions: { orientation: Enums.OrientationAxis.CORONAL },
    },
  ]);
}

// The inputs of the file show what each of these is.
export function buttons() {
  engine.getViewport(stackId).resetViewState();
  engine.getViewport('text').resetViewState();
  const surface = engine.getViewport('surface') as Types.IVolumeViewport;
  surface.resetViewState();
}

export function reset(stack: Types.IStackViewport, ecg: ECGViewport, any: Types.IViewport) {
  stack.resetViewState();
  stack.resetViewState({ resetPan: true, resetZoom: false });
  stack.resetViewStateForResize();
  ecg.resetViewState();
  any.resetViewState({ resetPan: false });
}

export async function open(imageIds: string[]) {
  const viewport = engine.getViewport('new') as Types.IStackViewport;
  await viewport.setStack(imageIds);
  viewport.resetViewState();
}

// These could go to another slice. viewport-members renames and reports them.
export function left(
  volume: Types.IVolumeViewport,
  any: Types.IViewport,
  either: Types.IStackViewport | Types.IVolumeViewport,
  viewport
) {
  engine.getViewport('MPR').resetCamera();
  volume.resetCamera();
  volume.resetCameraForResize();
  any.resetCamera();
  either.resetCamera();
  any.resetCamera({ resetPan: Boolean(volume) });
  // A cast reaches the members of a stack. It does not make the pane one.
  const vp = any as Types.IStackViewport;
  vp.resetProperties();
  vp.resetCamera();
  engine.getViewport<Types.IStackViewport>('MR').resetCamera();
  viewport.resetCamera();
}

// The spread can bring another type.
export function configured(element: HTMLDivElement, settings) {
  engine.enableElement({ viewportId: 'own', element, type: Enums.ViewportType.PLANAR, ...settings });
  engine.getViewport('own').resetCamera();
}

// One id for two types of viewport.
export function convert(element: HTMLDivElement) {
  engine.enableElement({ viewportId, element, type: Enums.ViewportType.PLANAR });
  engine.disableElement(viewportId);
  engine.enableElement({
    viewportId,
    element,
    type: Enums.ViewportType.PLANAR,
    defaultOptions: { orientation: Enums.OrientationAxis.AXIAL },
  });
  engine.getViewport(viewportId).resetCamera();
}

// An option that is gone is for viewport-members to report.
export function options(stack: Types.IStackViewport, renderer: { resetCamera(): void }) {
  stack.resetCamera({ resetToCenter: false });
  renderer.resetCamera();
}

// Nothing shows that these are Cornerstone's.
export function others(camera, viewport) {
  camera.resetCamera({ resetPan: false });
  viewport.resetCamera({ resetPan: false });
}
