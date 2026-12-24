// A real video for the browser suites. Every frame has one grey of its own, so
// a test reads from the pixels which frame shows, whatever the clock says.

import { metaData } from '@cornerstonejs/core';

/**
 * A lossless VP9 video of 60 frames at 30 frames per second, made with ffmpeg
 * from a lavfi colour source with the luma `40 + 3 * N` in frame N, and a key
 * frame and a new cluster every 15 frames. It says that it is sRGB, so that
 * every browser shows the same greys: Safari takes a video without a transfer
 * curve for BT.709 and shows it brighter.
 */
const VIDEO_BASE64 =
  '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' +
  '/wgbS7kbOCBdy3i/eBAfGCCELwggEN';

export const GREY_STEPS = {
  frames: 60,
  fps: 30,
  width: 160,
  height: 120,
  imageId: 'wadors:https://video.test/studies/1/series/2/instances/3/frames/1',
};

/** The grey of a frame, up to one level of the colour conversion. */
export const greyOfFrame = (frameNumber: number) => 35 + 3 * frameNumber;

const frameOfGrey = (grey: number) => Math.round((grey - 35) / 3);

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

/**
 * Two animation frames, to wait after a mount and before the first seek. The
 * headless shell of Chromium that runs these tests keeps the first frame on the
 * screen when the seek starts sooner, also of a bare video element.
 */
export async function drawnMount(): Promise<void> {
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
}

export interface GreyStepsVideo {
  /** Delivers the frames from 16 on, which a held video has not loaded. */
  release(): void;
  /** Ends a held video with the media error of data that cannot be decoded. */
  fail(): void;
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

const videoBytes = () =>
  Uint8Array.from(atob(VIDEO_BASE64), (c) => c.charCodeAt(0));

/**
 * Puts the video on a server that does not support HTTP Range requests, the
 * `wholeFileServer` of `vitest.browser.config.ts`.
 *
 * @returns the URL of the video.
 */
export async function serveGreyStepsWithoutRange(): Promise<string> {
  const url = new URL('/whole-file/grey-steps.webm', location.href).href;

  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'video/webm' },
    body: videoBytes(),
  });

  return url;
}

/**
 * Registers the video under `GREY_STEPS.imageId`. A held one has loaded only
 * its first 15 frames, as over a slow network: a seek to a later frame waits
 * until `release`. With `servedUrl` the browser loads it from there.
 */
export function registerGreyStepsVideo({
  held = false,
  servedUrl,
}: { held?: boolean; servedUrl?: string } = {}): GreyStepsVideo {
  const bytes = videoBytes();
  const mediaSource = held ? new MediaSource() : undefined;
  const url =
    servedUrl ??
    URL.createObjectURL(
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
    fail: () => mediaSource?.endOfStream('decode'),
    unregister() {
      metaData.removeProvider(provider);
      URL.revokeObjectURL(url);
    },
  };
}
