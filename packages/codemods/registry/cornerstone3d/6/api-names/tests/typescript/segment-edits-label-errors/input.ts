import { segmentation as masks } from '@cornerstonejs/tools';
import { helpers } from './own';

const { getLabelValueForSegment } = masks.helpers;

// A question about a free label that only the error answers.
export function hasFreeLabel(mask, index) {
  try {
    masks.helpers.getLabelValueForSegment(mask, index);
    return true;
  } catch {
    return false;
  }
}

export function labelOrNew(mask, index, addLayer) {
  try {
    return getLabelValueForSegment(mask, index);
  } catch (error) {
    if (error instanceof RangeError) return addLayer(mask);
    throw error;
  }
}

export function labelOrNothing(mask, index) {
  let label;
  try {
    label = masks.helpers.getLabelValueForSegment(mask, index);
  } catch (error) {
    if (error.name !== 'RangeError') throw error;
  }
  return label;
}

// These use the answer, and wait for no such error.
export function count(mask, index, pixels) {
  try {
    const label = masks.helpers.getLabelValueForSegment(mask, index);
    return pixels.filter((value) => value === label).length;
  } catch (error) {
    // Not a RangeError of the lookup.
    console.warn('Cannot count', error);
  }
}

export function later(mask, index, run) {
  try {
    run(() => {
      masks.helpers.getLabelValueForSegment(mask, index);
    });
  } catch (error) {
    if (error instanceof RangeError) return;
    masks.helpers.getLabelValueForSegment(mask, index);
  }
  masks.helpers.getLabelValueForSegment(mask, index);
}

// A lookup of the application.
export function own(mask, index) {
  try {
    helpers.getLabelValueForSegment(mask, index);
  } catch (error) {
    if (error instanceof RangeError) return false;
  }
}
