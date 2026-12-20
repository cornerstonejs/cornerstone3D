/**
 * The DICOM SEG test: reads a SEG of the public server with Cornerstone's
 * adapters, shows it over its CT, and checks it at places that the file
 * itself gives (scenarios.ts says how they were chosen). The picture check
 * compares a pane with the labelmap that the import made, so an import that
 * puts a segment on the wrong slice or the wrong side would still match
 * there; the places catch it.
 */
import type { PlanarViewport, Types } from '@cornerstonejs/core';
import { imageLoader, metaData, volumeLoader } from '@cornerstonejs/core';
import { adaptersSEG } from '@cornerstonejs/adapters';
import { wadouri } from '@cornerstonejs/dicom-image-loader';
import { segmentation, Enums as toolsEnums } from '@cornerstonejs/tools';
import { readCanvas } from './pictureCheck';
import type { DicomSegSpec } from './scenarios';
import { WADO_RS_ROOT } from './scenarios';
import type { SegPlaceResult, SegPlacesCheck } from './types';

const { Cornerstone3D } = adaptersSEG;

/**
 * A grey has no colour. A label at the inactive fill (0.4) of the default
 * colours adds 24 or more to the spread of its channels, so half of that
 * tells a label from none.
 */
const LABEL_CHROMA = 12;
/** The colour at a place is read from this many pixels each way round it. */
const RADIUS = 2;
/** A pane further than this from the slice of a place does not show it. */
const SLICE_TOLERANCE_MM = 1;

type Vector = [number, number, number];

const dot = (a: number[], b: number[]) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const round = (value: number | undefined, digits = 2) =>
  value === undefined ? undefined : Number(value.toFixed(digits));

/** An error in words of this page, which a report keeps (by its name). */
function ownError(message: string): Error {
  const error = new Error(message);

  error.name = 'CheckError';

  return error;
}

/**
 * The Part 10 bytes of the one instance that a WADO-RS answer holds. The
 * server answers `multipart/related` without a boundary in the header, so
 * the boundary is the first line of the body.
 */
function part10Of(
  contentType: string | null,
  buffer: ArrayBuffer
): ArrayBuffer {
  if (!contentType?.includes('multipart')) {
    return buffer;
  }

  const bytes = new Uint8Array(buffer);
  const head = String.fromCharCode(...bytes.subarray(0, 2048));
  const boundary = head.slice(0, head.indexOf('\r\n'));
  const headerEnd = head.indexOf('\r\n\r\n');

  if (!boundary.startsWith('--') || headerEnd === -1) {
    throw ownError('The SEG answer holds no multipart header.');
  }

  // The closing boundary, and the line end before it, belong to the envelope.
  const tailStart = Math.max(0, bytes.length - boundary.length - 8);
  const tail = String.fromCharCode(...bytes.subarray(tailStart));
  const close = tail.lastIndexOf(`\r\n${boundary}`);

  return buffer.slice(
    headerEnd + 4,
    close === -1 ? bytes.length : tailStart + close
  );
}

/**
 * Downloads the SEG, reads it with the adapters onto the images of its CT
 * and adds it as a labelmap segmentation, which every pane of that CT shows.
 * Also makes a volume over the labelmap's images for the checks to read.
 */
export async function loadDicomSeg(
  spec: DicomSegSpec,
  referenceImageIds: string[],
  segmentationId: string,
  volumeId: string
): Promise<{ volume: Types.IImageVolume; frames: number; segments: number }> {
  const response = await fetch(
    `${WADO_RS_ROOT}/studies/${spec.StudyInstanceUID}/series/${spec.SeriesInstanceUID}/instances/${spec.SOPInstanceUID}`
  );

  if (!response.ok) {
    throw ownError(`The SEG did not download (HTTP ${response.status}).`);
  }

  const part10 = part10Of(
    response.headers.get('content-type'),
    await response.arrayBuffer()
  );
  // The file manager keeps the bytes, and the loader reads each frame of the
  // SEG from them with no further request.
  const segImageId = wadouri.fileManager.add(new Blob([part10]));

  await imageLoader.loadAndCacheImage(segImageId);

  const { labelMapImages, segMetadata } =
    await Cornerstone3D.Segmentation.createFromDicomSegImageId(
      referenceImageIds,
      segImageId,
      { metadataProvider: metaData }
    );
  const imageIds: string[] = labelMapImages
    .flat()
    .map((image: { imageId: string }) => image.imageId);
  // The file names its segments; the default colours tell them apart.
  const segments = Object.fromEntries(
    (segMetadata?.data ?? [])
      .filter((segment) => segment?.SegmentNumber > 0)
      .map((segment) => [
        segment.SegmentNumber,
        { label: segment.SegmentLabel },
      ])
  );

  segmentation.addSegmentations([
    {
      segmentationId,
      segments,
      representation: {
        type: toolsEnums.SegmentationRepresentations.Labelmap,
        data: { imageIds },
      },
    },
  ]);

  const instance = metaData.get('instance', segImageId) as
    | { NumberOfFrames?: number }
    | undefined;

  return {
    volume: volumeLoader.createAndCacheVolumeFromImagesSync(volumeId, imageIds),
    frames: Number(instance?.NumberOfFrames) || imageIds.length,
    segments: Object.keys(segments).length,
  };
}

/** The segment of a labelmap at a point, or undefined outside it. */
function segmentAt(
  labelmap: Types.IImageVolume,
  world: Vector
): number | undefined {
  const index = labelmap.imageData
    .worldToIndex(world, [0, 0, 0])
    .map(Math.round) as Vector;

  if (
    index.some((value, axis) => value < 0 || value >= labelmap.dimensions[axis])
  ) {
    return undefined;
  }

  const voxels = labelmap.voxelManager as Types.IVoxelManager<number>;

  return Number(voxels.getAtIJK(index[0], index[1], index[2]));
}

/** The mean colour of the canvas round a point in device pixels. */
function colourAround(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number
): number[] | undefined {
  const column = Math.round(x);
  const row = Math.round(y);

  if (column < 0 || row < 0 || column >= width || row >= height) {
    return undefined;
  }

  const sum = [0, 0, 0];
  let count = 0;

  for (
    let j = Math.max(0, row - RADIUS);
    j <= Math.min(height - 1, row + RADIUS);
    j++
  ) {
    for (
      let i = Math.max(0, column - RADIUS);
      i <= Math.min(width - 1, column + RADIUS);
      i++
    ) {
      const offset = (j * width + i) * 4;

      sum[0] += pixels[offset];
      sum[1] += pixels[offset + 1];
      sum[2] += pixels[offset + 2];
      count++;
    }
  }

  return sum.map((value) => Math.round(value / count));
}

/**
 * Moves a pane to each slice of the SEG's places and reads back, at each
 * place, the segment that the import put there and whether the pane drew a
 * label there. Puts the pane back where it was.
 *
 * @param draw - draws the pane and waits until its picture is on the canvas
 */
export async function checkSegPlaces(
  viewport: PlanarViewport,
  spec: DicomSegSpec,
  labelmap: Types.IImageVolume,
  draw: () => Promise<void>
): Promise<SegPlacesCheck> {
  const before = viewport.getViewReference();
  const camera = viewport.getResolvedView()?.toICamera();
  const normal = camera.viewPlaneNormal as Vector;
  const focal = camera.focalPoint as Vector;
  const slices: SegPlacesCheck['slices'] = [];

  for (const slice of spec.slices) {
    const point = slice.places[0].world;
    // Along the normal only, so the pane scrolls and does not pan.
    const along = dot(
      point.map((value, axis) => value - focal[axis]),
      normal
    );

    viewport.setViewReference({
      FrameOfReferenceUID: viewport.getFrameOfReferenceUID(),
      cameraFocalPoint: focal.map(
        (value, axis) => value + normal[axis] * along
      ) as Vector,
      viewPlaneNormal: normal,
    });
    await draw();

    const shown = viewport.getResolvedView()?.toICamera().focalPoint;
    const offMm = shown
      ? Math.abs(
          dot(
            point.map((value, axis) => value - shown[axis]),
            normal
          )
        )
      : undefined;
    const canvas = viewport.getCanvas();
    const { pixels } = readCanvas(canvas);
    const scaleX =
      canvas.width / (canvas.clientWidth || viewport.element.clientWidth);
    const scaleY =
      canvas.height / (canvas.clientHeight || viewport.element.clientHeight);
    const places = slice.places.map((place): SegPlaceResult => {
      const imported = segmentAt(labelmap, place.world);
      const [x, y] = viewport.worldToCanvas(place.world);
      const drawn = colourAround(
        pixels,
        canvas.width,
        canvas.height,
        x * scaleX,
        y * scaleY
      );
      const labelDrawn = drawn
        ? Math.max(...drawn) - Math.min(...drawn) > LABEL_CHROMA
        : undefined;
      const inSegment = place.segment > 0;

      return {
        label: place.label,
        segment: place.segment,
        world: [...place.world],
        imported,
        drawn,
        labelDrawn,
        passed:
          offMm !== undefined &&
          offMm <= SLICE_TOLERANCE_MM &&
          imported === place.segment &&
          labelDrawn === inSegment,
      };
    });

    slices.push({
      through: slice.through,
      z: slice.z,
      offMm: round(offMm),
      places,
    });
  }

  viewport.setViewReference(before);
  await draw();

  const places = slices.flatMap((slice) => slice.places);
  const right = places.filter((place) => place.passed).length;

  return {
    passed: right === places.length,
    right,
    total: places.length,
    slices,
  };
}
