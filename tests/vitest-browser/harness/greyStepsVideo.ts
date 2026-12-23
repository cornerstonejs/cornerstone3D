// A real video for the browser suites. Every frame has one grey of its own, so
// a test reads from the pixels which frame shows, whatever the clock says.

import { metaData } from '@cornerstonejs/core';

/**
 * A lossless VP9 video of 60 frames at 30 frames per second, made with ffmpeg
 * from a lavfi colour source with the luma `40 + 3 * N` in frame N, and a key
 * frame and a new cluster every 15 frames.
 */
const VIDEO_BASE64 =
  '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';

export const GREY_STEPS = {
  frames: 60,
  fps: 30,
  width: 160,
  height: 120,
  imageId: 'wadors:https://video.test/studies/1/series/2/instances/3/frames/1',
};

/** The grey of a frame, up to one level of the colour conversion. */
export const greyOfFrame = (frameNumber: number) => 37 + 3 * frameNumber;

const frameOfGrey = (grey: number) => Math.round((grey - 37) / 3);

/** The frame that a video element shows, read from its pixels. */
export function frameOnScreen(element: HTMLElement): number {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d') as CanvasRenderingContext2D;

  canvas.width = canvas.height = 1;
  context.drawImage(
    element.querySelector('video') as HTMLVideoElement,
    ...([80, 60, 1, 1, 0, 0, 1, 1] as const)
  );

  return frameOfGrey(context.getImageData(0, 0, 1, 1).data[0]);
}

export interface GreyStepsVideo {
  /** Delivers the frames from 16 on, which a held video has not loaded. */
  release(): void;
  unregister(): void;
}

function clusterOffsets(bytes: Uint8Array): number[] {
  const view = new DataView(bytes.buffer);
  const offsets: number[] = [];

  for (let index = 0; index < bytes.length - 4; index++) {
    if (view.getUint32(index) === 0x1f43b675) {
      offsets.push(index);
    }
  }

  return offsets;
}

/**
 * Registers the video under `GREY_STEPS.imageId`. A held one has loaded only
 * its first 15 frames, as over a slow network: a seek to a later frame waits
 * until `release`.
 */
export function registerGreyStepsVideo({ held = false } = {}): GreyStepsVideo {
  const bytes = Uint8Array.from(atob(VIDEO_BASE64), (c) => c.charCodeAt(0));
  const mediaSource = held ? new MediaSource() : undefined;
  const url = URL.createObjectURL(
    mediaSource ?? new Blob([bytes], { type: 'video/webm' })
  );
  const rest = bytes.slice(clusterOffsets(bytes)[1]);
  let release = () => undefined as void;

  mediaSource?.addEventListener(
    'sourceopen',
    () => {
      const buffer = mediaSource.addSourceBuffer('video/webm; codecs="vp9"');

      buffer.appendBuffer(bytes.slice(0, clusterOffsets(bytes)[1]));
      release = () => buffer.appendBuffer(rest);
    },
    { once: true }
  );

  const modules: Record<string, unknown> = {
    imageUrlModule: { rendered: url },
    generalSeriesModule: { modality: 'XC', Modality: 'XC' },
    cineModule: {
      cineRate: GREY_STEPS.fps,
      numberOfFrames: GREY_STEPS.frames,
    },
    imagePlaneModule: {
      rows: GREY_STEPS.height,
      columns: GREY_STEPS.width,
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imagePositionPatient: [0, 0, 0],
    },
  };
  const base = GREY_STEPS.imageId.replace(/\/frames\/1$/, '');
  const provider = (type: string, imageId: string) =>
    typeof imageId === 'string' && imageId.startsWith(base)
      ? modules[type]
      : undefined;

  metaData.addProvider(provider, 20000);

  return {
    release: () => release(),
    unregister() {
      metaData.removeProvider(provider);
      URL.revokeObjectURL(url);
    },
  };
}
