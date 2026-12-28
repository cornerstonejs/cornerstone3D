import { vec3 } from 'gl-matrix';
import { MetadataModules } from '../enums';
import type { Point3 } from '../types';
import * as metaData from '../metaData';
import isVideoTransferSyntax from './isVideoTransferSyntax';
import { planeHasPixelSpacing } from './pixelSize';

export interface VideoImageMetadata {
  bitsAllocated: number;
  numberOfComponents: number;
  origin: Point3;
  rows: number;
  columns: number;
  direction: number[];
  dimensions: [number, number, number];
  spacing: [number, number, number];
  hasPixelSpacing: boolean;
  numVoxels: number;
  imagePlaneModule: Record<string, unknown>;
}

export interface LoadedVideoStreamMetadata {
  renderedUrl: string;
  modality?: string;
  metadata: VideoImageMetadata;
  cineRate?: number;
  numberOfFrames?: number;
}

export function getVideoImageDataMetadata(imageId: string): VideoImageMetadata {
  const imagePlaneModule = metaData.get(MetadataModules.IMAGE_PLANE, imageId);

  let rowCosines = imagePlaneModule.rowCosines as Point3;
  let columnCosines = imagePlaneModule.columnCosines as Point3;
  const usingDefaultValues = imagePlaneModule.usingDefaultValues;

  if (usingDefaultValues || rowCosines == null || columnCosines == null) {
    rowCosines = [1, 0, 0];
    columnCosines = [0, 1, 0];
  }

  const rowCosineVec = vec3.fromValues(
    rowCosines[0],
    rowCosines[1],
    rowCosines[2]
  );
  const colCosineVec = vec3.fromValues(
    columnCosines[0],
    columnCosines[1],
    columnCosines[2]
  );
  const scanAxisNormal = vec3.create();

  vec3.cross(scanAxisNormal, rowCosineVec, colCosineVec);

  const rows = imagePlaneModule.rows;
  const columns = imagePlaneModule.columns;
  const origin = (imagePlaneModule.imagePositionPatient || [0, 0, 0]) as Point3;
  const xSpacing = imagePlaneModule.columnPixelSpacing || 1;
  const ySpacing = imagePlaneModule.rowPixelSpacing || 1;
  const zSpacing = 1;
  const xVoxels = imagePlaneModule.columns;
  const yVoxels = imagePlaneModule.rows;
  const zVoxels = 1;

  return {
    bitsAllocated: 8,
    numberOfComponents: 3,
    origin,
    rows,
    columns,
    direction: [...rowCosineVec, ...colCosineVec, ...scanAxisNormal],
    dimensions: [xVoxels, yVoxels, zVoxels],
    spacing: [xSpacing, ySpacing, zSpacing],
    hasPixelSpacing: planeHasPixelSpacing(imagePlaneModule),
    numVoxels: xVoxels * yVoxels * zVoxels,
    imagePlaneModule,
  };
}

export function loadVideoStreamMetadata(
  imageId: string
): LoadedVideoStreamMetadata {
  const renderedUrl = getRenderedVideoUrl(imageId);

  if (!renderedUrl) {
    throw new Error(
      `Video Image ID ${imageId} does not have a rendered video view`
    );
  }

  const generalSeries = metaData.get(MetadataModules.GENERAL_SERIES, imageId);
  const cine = metaData.get(MetadataModules.CINE, imageId) || {};
  const instance = metaData.get(MetadataModules.INSTANCE, imageId);
  const frameTime = cine.frameTime ?? cine.FrameTime;

  return {
    renderedUrl,
    modality: generalSeries?.Modality ?? generalSeries?.modality,
    metadata: getVideoImageDataMetadata(imageId),
    // A rate of 0 is no rate, and the next attribute can still tell it.
    cineRate:
      cine.cineRate ||
      cine.recommendedDisplayFrameRate ||
      (frameTime ? 1000 / Number(frameTime) : undefined),
    numberOfFrames: cine.numberOfFrames ?? instance?.NumberOfFrames,
  };
}

function getRenderedVideoUrl(imageId: string): string | undefined {
  const imageUrlModule = metaData.get(MetadataModules.IMAGE_URL, imageId);

  if (imageUrlModule?.rendered) {
    return imageUrlModule.rendered;
  }

  const transferSyntax = metaData.get(MetadataModules.TRANSFER_SYNTAX, imageId);
  const isVideo =
    transferSyntax?.isVideo ||
    isVideoTransferSyntax(transferSyntax?.transferSyntaxUID);

  if (!isVideo) {
    return;
  }

  const imageUrl = imageId.startsWith('wadors:')
    ? imageId.substring(7)
    : imageId;

  if (!imageUrl.includes('/frames/')) {
    return;
  }

  return imageUrl
    .replace('/frames/', '/rendered/')
    .replace(/\/rendered\/\d+($|[?#])/, '/rendered$1');
}

export function normalizeVideoPlaybackInfo(args: {
  durationSeconds: number;
  cineRate?: number;
  numberOfFrames?: number;
}): {
  fps: number;
  numberOfFrames: number;
  frameRange: [number, number];
} {
  const durationSeconds = Math.max(args.durationSeconds || 0, 0.001);
  let numberOfFrames = args.numberOfFrames;
  let fps = args.cineRate;

  if (!numberOfFrames || numberOfFrames === 1) {
    numberOfFrames = Math.max(1, Math.round(durationSeconds * (fps || 30)));
  }

  if (!fps) {
    fps = Math.max(1, Math.round(numberOfFrames / durationSeconds));
  }

  return {
    fps,
    numberOfFrames,
    frameRange: [1, numberOfFrames],
  };
}

export function frameNumberToTimeSeconds(
  frameNumber: number,
  fps: number
): number {
  return Math.max(0, frameNumber - 1) / Math.max(1, fps);
}

/** How far before the start of a frame a time still counts to it, in frames. */
const TIME_TOLERANCE_FRAMES = 1e-3;

/** How far from the ends of a frame a seek stays, in frames. */
const FRAME_EDGE_FRAMES = 0.1;

export function timeSecondsToFrameNumber(
  timeSeconds: number,
  fps: number
): number {
  // A frame occupies the interval from its timestamp up to the next one. A
  // browser cuts the time of a media element to microseconds, which must not
  // put the start of a frame into the frame before.
  const position = Math.max(0, timeSeconds) * Math.max(1, fps);
  return 1 + Math.floor(position + TIME_TOLERANCE_FRAMES);
}

/**
 * The time to seek to for a time: the same time, kept a little away from both
 * ends of its frame. At the very start of a frame the browser can show the
 * frame before: it rounds the time, and a file rounds the time stamps of its
 * frames (WebM to milliseconds). The start of the video needs no such care.
 */
export function getSeekTimeSeconds(timeSeconds: number, fps: number): number {
  const framesPerSecond = Math.max(1, fps);
  const start = timeSecondsToFrameNumber(timeSeconds, fps) - 1;

  if (start === 0) {
    return Math.max(0, timeSeconds);
  }

  const offset = timeSeconds * framesPerSecond - start;

  return (
    (start +
      Math.min(Math.max(offset, FRAME_EDGE_FRAMES), 1 - FRAME_EDGE_FRAMES)) /
    framesPerSecond
  );
}
