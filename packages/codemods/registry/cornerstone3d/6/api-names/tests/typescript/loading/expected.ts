import {
  cache,
  ImageVolume,
  RenderingEngine,
  StreamingImageVolume as Streaming,
  volumeLoader,
  type Types,
  type VideoViewport,
} from '@cornerstonejs/core';
import { utilities } from '@cornerstonejs/tools';
import * as polySeg from '@cornerstonejs/polymorphic-segmentation';
import { createNiftiImageIdsAndCacheMetadata as niftiIds } from '@cornerstonejs/nifti-volume-loader';

const engine = new RenderingEngine('engine');

export async function open(url: string) {
  const imageIds = await niftiIds({ url });
  return volumeLoader.createAndCacheVolume('nifti', { imageIds });
}

export async function numbers(volume: Types.IDynamicImageVolume, dimensionGroupNumbers: number[]) {
  const values = utilities.dynamicVolume.getDataInTime(volume, { dimensionGroupNumbers });
  try {
    utilities.dynamicVolume.generateImageFromTimeData(volume, 'SUM', { dimensionGroupNumbers });
  } catch (error) {
    console.warn(error);
  }
  try {
    utilities.dynamicVolume.generateImageFromTimeData(volume, 'SUM', {});
  } finally {
    console.log(values);
  }
}

export async function isReady(id: string, typed: Types.IStreamingImageVolume, app) {
  const volume = await volumeLoader.createAndCacheVolume(id);
  if (volume.loadStatus.loaded) return true;
  const { loaded } = typed.loadStatus;
  const cached = cache.getVolume(id)?.loadStatus?.loaded;
  const ended = volume.loadStatus.loaded || !volume.loadStatus.loading;
  return loaded || cached || ended || app.loadStatus.loaded;
}

export function local(options) {
  volumeLoader.createLocalVolume('a', { ...options, preventCache: true });
  volumeLoader.createLocalVolume('b', { ...options, preventCache: false });
  volumeLoader.createLocalVolume('c', options);
}

export async function labelmap(id: string, viewport) {
  const { volumeId } = await polySeg.computeLabelmapData(id, { viewport });
  const other = (await polySeg.computeLabelmapData(id, { viewport })).volumeId;
  const data = await polySeg.computeLabelmapData(id, { viewport });
  const both = await polySeg.computeLabelmapData(id, { viewport });
  const { volumeId: stored, imageIds } = both;
  const { volumeId: first, imageIds: rest } = await polySeg.computeLabelmapData(id, { viewport });
  return [volumeId, other, data, stored, imageIds, first, rest];
}

export async function jump(viewport: Types.IStackViewport, video: VideoViewport, other: Types.IStackViewport) {
  viewport.setImageIdIndex(4);
  const shown = viewport.getCurrentImageId();
  other.getCurrentImageId();
  await viewport.setImageIdIndex(5);
  const right = viewport.getCurrentImageId();
  viewport.scroll(1);
  viewport.render();
  const reference = viewport.getViewReference();
  viewport.scroll(1);
  element.addEventListener('new', () => viewport.getCurrentImageId());
  video.setFrameNumber(3);
  await Promise.resolve();
  return [shown, right, reference, video.getCurrentImageId()];
}

export function index(viewport: Types.IStackViewport) {
  viewport.scroll(1);
  return viewport.getCurrentImageIdIndex();
}

export class OwnVolume extends ImageVolume {
  constructor(props) {
    super(props);
    this.numFrames = 12;
  }
}

export class OwnStream extends Streaming {
  numFrames = 4;
}

export class Movie {
  numFrames = 4;
  stop() {
    this.numFrames = 0;
  }
}

console.log(engine);
