import type { VolumeLoaderFn } from '../types';
import { cornerstoneStreamingImageVolumeLoader } from '../loaders/cornerstoneStreamingImageVolumeLoader';
import {
  DYNAMIC_VOLUME_LOADER_SCHEME,
  cornerstoneStreamingDynamicImageVolumeLoader,
} from '../loaders/cornerstoneStreamingDynamicImageVolumeLoader';

export type RegisteredVolumeLoader =
  | VolumeLoaderFn
  | typeof cornerstoneStreamingImageVolumeLoader
  | typeof cornerstoneStreamingDynamicImageVolumeLoader;

// Install defaults once. init() must preserve an application's registrations.
export const volumeLoaders: Record<string, RegisteredVolumeLoader> = {
  [DYNAMIC_VOLUME_LOADER_SCHEME]: cornerstoneStreamingDynamicImageVolumeLoader,
};
export let fallbackLoader: RegisteredVolumeLoader =
  cornerstoneStreamingImageVolumeLoader;

export function replaceFallbackLoader(loader: RegisteredVolumeLoader) {
  const previous = fallbackLoader;
  fallbackLoader = loader;
  return previous;
}

/** Routing and loading must agree before a volume is in the cache. */
export function resolveVolumeLoader(volumeId: string): RegisteredVolumeLoader {
  const scheme = volumeId.substring(0, volumeId.indexOf(':'));
  return volumeLoaders[scheme] ?? fallbackLoader;
}
