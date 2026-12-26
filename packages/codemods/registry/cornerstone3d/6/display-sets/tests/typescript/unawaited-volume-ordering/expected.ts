import { RenderingEngine, volumeLoader } from '@cornerstonejs/core';

const engine = new RenderingEngine('engine');
const viewport = engine.getViewport('axial');
const other = engine.getViewport('sagittal');
const volumeId = 'series';

export function sync(imageIds: string[]) {
  volumeLoader.createAndCacheVolume(volumeId, { imageIds });
  viewport.setVolumes([{ volumeId }]);
  viewport.render();
}

export async function different(imageIds: string[]) {
  await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
  viewport.setVolumes([{ volumeId }]);
  other.render();
}

export async function following(imageIds: string[], ready: () => void) {
  await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
  viewport.setVolumes([{ volumeId }]);
  viewport.render();
  ready();
}

export async function cleanup(imageIds: string[], dispose: () => void) {
  await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
  try {
    viewport.setVolumes([{ volumeId }]);
    viewport.render();
  } finally {
    dispose();
  }
}

export async function optional(imageIds: string[]) {
  await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
  viewport.setVolumes([{ volumeId }]);
  viewport?.render();
}

export async function withAction(imageIds: string[], action: () => void) {
  await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
  viewport.setVolumes([{ volumeId }]);
  viewport.render(action());
}

export async function intervening(imageIds: string[], ready: () => void) {
  await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
  viewport.setVolumes([{ volumeId }]);
  ready();
  viewport.render();
}

export async function* generator(imageIds: string[]) {
  yield imageIds;
  await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
  viewport.setVolumes([{ volumeId }]);
  viewport.render();
}

export async function optionalMount(imageIds: string[]) {
  await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
  viewport?.setVolumes([{ volumeId }]);
  viewport.render();
}

export async function callback(imageIds: string[], onMount: () => void) {
  await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
  viewport.setVolumes([{ volumeId, callback: onMount }]);
  viewport.render();
}
