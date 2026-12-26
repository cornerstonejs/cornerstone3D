import { cache, type Types } from '@cornerstonejs/core';

export function readiness(volume: Types.IImageVolume) {
  const status = volume.loadStatus;
  if (!status) return 'ready';
  if (!status.loaded || status.cancelled) return 'waiting';
  return 'ready';
}

export function message(volume: Types.IImageVolume, show: (text: string) => void) {
  if (!volume.loadStatus.loaded) {
    show('The volume is still loading');
  }
}

export function byName(id: string) {
  const status = cache.getVolume(id)?.loadStatus;
  const { loaded: isLoaded } = status;
  return isLoaded;
}

export function asserted(volume: Types.IStreamingImageVolume) {
  const status = volume.loadStatus as { loaded: boolean };
  return volume.loadStatus!.loaded && (status!).loaded;
}

// Each of these knows how a load ended.
export function ended(volume: Types.IImageVolume) {
  const status = volume.loadStatus;
  if (status.loading) return 'waiting';
  return status.loaded ? 'ready' : 'failed';
}

export function both(volume: Types.IImageVolume) {
  const { loaded, loading } = volume.loadStatus;
  return loaded || !loading;
}

// Not shown to be the load status of a volume.
export function others(app, volume: Types.IImageVolume) {
  const status = app.loadStatus;
  let written = volume.loadStatus;
  written = app.loadStatus;
  const cancelled = volume.loadStatus.cancelled;
  return status.loaded || written.loaded || cancelled;
}
