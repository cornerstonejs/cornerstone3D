import type { PlanarViewport, Types, VideoViewport } from '@cornerstonejs/core';
import { RenderingEngine } from '@cornerstonejs/core';

const engine = new RenderingEngine('example');
const video = engine.getViewport<VideoViewport>('video');
const { flipHorizontal, flipVertical } =
  video.getViewState();
function pane() {
  return engine.getViewport<PlanarViewport>('left');
}
pane().getProperties();
function frame(look: Types.ViewFraming) {}
frame({ scale: [1, 1] });
const inputs = [{ defaultOptions: { background: [0, 0, 0] } }];
engine.setViewports(inputs);

// Unrelated helpers and callers should not get reports.
function player() { return customPlayer(); }
player().getProperties();
other.setViewports(inputs);
const { flipVertical: flip } = player().getViewState();
function configure(look: CustomView) {}
configure({ scale: [1, 1] });
