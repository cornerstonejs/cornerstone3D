/**
 * Builds DICOM-conformant PerFrameFunctionalGroupsSequence for SEG export/load.
 * Matches what @cornerstonejs/adapters labelmapImagesFromBuffer expects:
 * - SegmentIdentificationSequence.ReferencedSegmentNumber
 * - DerivationImageSequence[0].SourceImageSequence[0] (ReferencedSOPInstanceUID, optional ReferencedFrameNumber)
 */

import { Enums, utilities } from '@cornerstonejs/core';
import { utilities as metadataUtilities } from '@cornerstonejs/metadata';
import { GEOMETRY_TOLERANCE } from './sourceFrame';

const { MetadataModules } = Enums;
const cs3dLogger = utilities.logger.adaptersLog.getLogger(
  'Cornerstone3D.perFrameFunctionalGroups'
);

/**
 * Resolves the 1-based DICOM frame number referenced by an imageId.
 *
 * Prefer the metadata provider's own frame extraction when it offers one — it
 * understands the full set of imageId shapes the host app produces (wadors
 * `/frames/N` as well as `?frame=N` / `&frame=N`). Fall back to the core
 * FrameRange helper (handles `/frames/N` and `frameNumber=N`) so that
 * provider-agnostic callers still resolve multi-frame references. A one-off
 * `/[?&]frame=/` regex silently drops the wadors form, so it must not be used.
 *
 * @param {string} imageId
 * @param {object} metadata - metadata provider
 * @returns {number|undefined}
 */
export function getReferencedFrameNumber(imageId, metadata) {
  if (!imageId) {
    return undefined;
  }

  const providerFrame = metadata?.getFrameInformationFromURL?.(imageId);
  let frameNumber =
    providerFrame != null
      ? Number(providerFrame)
      : utilities.FrameRange.imageIdToFrameStart(imageId);

  // A multi-frame instance: the frame module, else the `frame=N` of a local
  // imageId, which the default providers have no frame module for. A file with
  // one frame has no frame number, whatever its imageId says. The instance
  // NumberOfFrames comes first, because OHIF's frame module reports
  // numberOfFrames 1 for a naturalized instance.
  if (!Number.isFinite(frameNumber)) {
    const frameModule = metadata?.get?.(MetadataModules.FRAME_MODULE, imageId);
    const numberOfFrames =
      metadata?.get?.('instance', imageId)?.NumberOfFrames ??
      frameModule?.numberOfFrames;

    if (Number(numberOfFrames) > 1) {
      frameNumber = Number(
        frameModule?.frameNumber ??
          metadataUtilities.getUriModule(imageId)?.frameNumber
      );
    }
  }

  return Number.isFinite(frameNumber) ? frameNumber : undefined;
}

/**
 * Builds a `SOP Instance UID → source imageId[]` lookup for a referenced
 * (source) stack, so the per-frame loop does not call `metadataProvider.get()`
 * for every imageId repeatedly.
 *
 * Each list holds the frame-qualified imageIds (e.g. `…?frame=1`, `…/frames/1`)
 * of one instance. When {@link getReferencedFrameNumber} resolves the frame
 * number of an imageId, the imageId is stored at `frameNumber - 1`, so the list
 * is in frame order whatever the stack order is. Other imageIds are appended.
 *
 * When two imageIds of one instance give the same frame number, or an instance
 * with several imageIds has an imageId with no frame number, the frame
 * numbers are not reliable. The list of that instance is then in stack order,
 * and has the non-enumerable flag `framesUnreliable`, so that the reader does
 * not use a list index as a frame number.
 */
export function buildSopUIDImageIdIndexMap(
  referencedImageIds,
  metadataProvider
) {
  const map = {};
  const inStackOrder = {};
  const unreliable = new Set();
  const withoutFrame = new Set();

  referencedImageIds.forEach((imageId) => {
    const { sopInstanceUID } =
      metadataProvider.get('generalImageModule', imageId) ?? {};

    if (!sopInstanceUID) {
      return;
    }

    (inStackOrder[sopInstanceUID] ||= []).push(imageId);
    const list = (map[sopInstanceUID] ||= []);
    const frameNumber = getReferencedFrameNumber(imageId, metadataProvider);
    if (!(frameNumber > 0)) {
      withoutFrame.add(sopInstanceUID);
      list.push(imageId);
    } else if (list[frameNumber - 1] && list[frameNumber - 1] !== imageId) {
      unreliable.add(sopInstanceUID);
    } else {
      list[frameNumber - 1] = imageId;
    }
  });

  // Several imageIds and a missing frame number: a list index is not a frame.
  withoutFrame.forEach((uid) => {
    if (inStackOrder[uid].length > 1) {
      unreliable.add(uid);
    }
  });
  unreliable.forEach((uid) => {
    map[uid] = inStackOrder[uid];
    Object.defineProperty(map[uid], 'framesUnreliable', { value: true });
  });
  return map;
}

/**
 * Builds a SourceImageSequence item (ReferencedSOPInstanceUID + optional
 * ReferencedFrameNumber) for a cornerstone image, using the shared frame
 * extraction so all SEG export paths resolve multi-frame references identically.
 *
 * @param {{ imageId?: string }} image
 * @param {object} metadata - metadata provider
 * @returns {{ ReferencedSOPInstanceUID: string, ReferencedFrameNumber?: number }}
 */
export function getReferencedSourceImageSequenceItem(image, metadata) {
  const imageData =
    metadata?.get?.(MetadataModules.IMAGE_DATA, image?.imageId) || {};
  const referencedFrameNumber = getReferencedFrameNumber(
    image?.imageId,
    metadata
  );

  const item = {
    ReferencedSOPInstanceUID: imageData.SOPInstanceUID,
  };

  if (Number.isFinite(referencedFrameNumber) && referencedFrameNumber > 0) {
    item.ReferencedFrameNumber = referencedFrameNumber;
  }

  return item;
}

/**
 * Builds the SourceImageSequence item of each image, as
 * {@link getReferencedSourceImageSequenceItem} does.
 *
 * When two different imageIds of one SOP instance give the same frame number,
 * the metadata provider does not give the true frames (for example, a data
 * source that registers no frame number gets frame 1 for every frame). The
 * items of that instance then get no `ReferencedFrameNumber`, so that the
 * reader uses the plane positions, and a warning is logged.
 *
 * @param {Array<{ imageId?: string }>} images
 * @param {object} metadata - metadata provider
 * @returns {Array<object>} One item for each image, in the same order.
 */
export function getReferencedSourceImageSequenceItems(images, metadata) {
  const items = images.map((image) =>
    getReferencedSourceImageSequenceItem(image, metadata)
  );
  const imageIdByFrame = new Map();
  const unreliable = new Set();

  items.forEach((item, index) => {
    if (item.ReferencedFrameNumber === undefined) {
      return;
    }
    const key = `${item.ReferencedSOPInstanceUID}#${item.ReferencedFrameNumber}`;
    const imageId = images[index]?.imageId;
    if (!imageIdByFrame.has(key)) {
      imageIdByFrame.set(key, imageId);
    } else if (imageIdByFrame.get(key) !== imageId) {
      unreliable.add(item.ReferencedSOPInstanceUID);
    }
  });

  if (unreliable.size) {
    cs3dLogger.warn(
      `Different source imageIds give the same frame number for SOP instances ` +
        `${[...unreliable].join(', ')}. The SEG references these instances ` +
        `with no ReferencedFrameNumber. Check that the data source gives the ` +
        `frame number of each imageId.`
    );
    items.forEach((item) => {
      if (unreliable.has(item.ReferencedSOPInstanceUID)) {
        delete item.ReferencedFrameNumber;
      }
    });
  }

  return items;
}

export function normalizeSharedFunctionalGroupsSequence(dataset) {
  const shared = dataset.SharedFunctionalGroupsSequence;

  if (Array.isArray(shared) && shared.length > 0) {
    dataset.SharedFunctionalGroupsSequence = shared[0];
  } else if (!shared || typeof shared !== 'object') {
    dataset.SharedFunctionalGroupsSequence = {};
  }
}

const PIXEL_MEASURE_KEYS = [
  'PixelSpacing',
  'SliceThickness',
  'SpacingBetweenSlices',
];

/**
 * A functional group macro belongs either in the shared group or in the
 * per-frame groups (PS3.3 C.7.6.16). Compare the exported frames only.
 */
function sharePixelMeasures(shared, frames) {
  const first = frames.find(
    (frame) => frame.pixelMeasuresSequence
  )?.pixelMeasuresSequence;
  if (!first) {
    return false;
  }

  const same = frames.every(({ pixelMeasuresSequence }) =>
    PIXEL_MEASURE_KEYS.every((key) => {
      const value = pixelMeasuresSequence?.[key];
      return (
        value === first[key] ||
        metadataUtilities.isEqual(value, first[key], GEOMETRY_TOLERANCE)
      );
    })
  );
  if (same) {
    shared.PixelMeasuresSequence = first;
  } else {
    delete shared.PixelMeasuresSequence;
  }
  return same;
}

/**
 * @param {object} dataset - SEG dataset
 * @param {Array<{
 *   referencedSegmentNumber?: number,
 *   sourceImageSequenceItem: { ReferencedSOPInstanceUID: string, ReferencedFrameNumber?: number },
 *   planeOrientationSequence?: object,
 *   planePositionSequence?: object,
 *   frameContent?: { DimensionIndexValues: number[], StackID?: string, InStackPositionNumber?: number },
 *   pixelMeasuresSequence?: object,
 * }>} frames
 *
 * `referencedSegmentNumber` drives the per-frame `SegmentIdentificationSequence`
 * macro (one segment per frame — BINARY SEGs). Omit it for LABELMAP SEGs: there a
 * single frame carries many segment labels as pixel values, so the standard
 * forbids the macro and a fixed `ReferencedSegmentNumber` would be wrong for any
 * label other than the one hard-coded.
 *
 * `frameContent` replaces the frame's `FrameContentSequence`. Callers that
 * build the per-frame groups from scratch (LABELMAP SEGs) must pass it, since
 * the Frame Content macro is mandatory for every Segmentation frame.
 */
export function applyPerFrameFunctionalGroups(dataset, frames) {
  normalizeSharedFunctionalGroupsSequence(dataset);

  const validFrames = frames.filter(
    (frame) => frame?.sourceImageSequenceItem?.ReferencedSOPInstanceUID
  );

  const sharedMeasures = sharePixelMeasures(
    dataset.SharedFunctionalGroupsSequence,
    validFrames
  );
  const existing = dataset.PerFrameFunctionalGroupsSequence;
  const existingList = Array.isArray(existing) ? existing : [];

  const nextSequence = validFrames.map((frame, index) => {
    const prior =
      existingList[index] && typeof existingList[index] === 'object'
        ? existingList[index]
        : {};

    // Drop any inherited SegmentIdentificationSequence when this frame has no
    // referencedSegmentNumber (LABELMAP path) so the macro is truly absent.
    const { SegmentIdentificationSequence: _priorSegId, ...priorRest } = prior;

    const group = {
      ...priorRest,
      DerivationImageSequence: [
        {
          SourceImageSequence: [frame.sourceImageSequenceItem],
        },
      ],
    };

    if (frame.referencedSegmentNumber != null) {
      group.SegmentIdentificationSequence = {
        ReferencedSegmentNumber: frame.referencedSegmentNumber,
      };
    }

    if (frame.planeOrientationSequence) {
      group.PlaneOrientationSequence = frame.planeOrientationSequence;
    }
    if (frame.planePositionSequence) {
      group.PlanePositionSequence = frame.planePositionSequence;
    }
    if (sharedMeasures) {
      delete group.PixelMeasuresSequence;
    } else if (frame.pixelMeasuresSequence) {
      group.PixelMeasuresSequence = frame.pixelMeasuresSequence;
    }
    if (frame.frameContent) {
      group.FrameContentSequence = frame.frameContent;
    }

    return group;
  });

  dataset.PerFrameFunctionalGroupsSequence = nextSequence;
  dataset.NumberOfFrames = nextSequence.length;
}

/**
 * Writes the PlaneOrientationSequence of each frame in the shared group or in
 * the per-frame groups, never in both (PS3.3 C.7.6.16). When all frames have
 * one orientation, within GEOMETRY_TOLERANCE, it goes in the shared group
 * only. Otherwise each frame gets its own orientation in its per-frame group,
 * and a frame without one keeps its current per-frame orientation, or else the
 * current shared orientation. When no frame has a known orientation, the
 * dataset does not change.
 *
 * Call it after the per-frame groups are built.
 *
 * @param {object} dataset - SEG dataset
 * @param {Array<number[]|undefined>} frameOrientations - the
 *   ImageOrientationPatient of each frame, or undefined when it is not known
 */
export function setPlaneOrientations(dataset, frameOrientations) {
  normalizeSharedFunctionalGroupsSequence(dataset);
  const shared = dataset.SharedFunctionalGroupsSequence;
  const perFrame = dataset.PerFrameFunctionalGroupsSequence ?? [];
  const [first] = frameOrientations;

  if (!frameOrientations.some(Boolean)) {
    return;
  }
  if (
    first &&
    frameOrientations.every((orientation) =>
      metadataUtilities.isEqual(orientation, first, GEOMETRY_TOLERANCE)
    )
  ) {
    shared.PlaneOrientationSequence = { ImageOrientationPatient: first };
    perFrame.forEach((group) => delete group.PlaneOrientationSequence);
    return;
  }

  const sharedOrientation = shared.PlaneOrientationSequence;
  delete shared.PlaneOrientationSequence;
  perFrame.forEach((group, index) => {
    const orientation = frameOrientations[index];
    if (orientation) {
      group.PlaneOrientationSequence = { ImageOrientationPatient: orientation };
    } else if (!group.PlaneOrientationSequence && sharedOrientation) {
      group.PlaneOrientationSequence = sharedOrientation;
    }
  });
}
