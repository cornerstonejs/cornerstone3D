import type { Types } from '@cornerstonejs/core';
import palette from '../constants/COLOR_LUT';
import type { Segment } from '../types/SegmentationStateTypes';
import { getEntry } from '../stateManagement/records';
import { color as parseColor } from 'd3-color';
import { representationFor } from './evaluation';
import { styleFor, type StyleFields } from './settings';

export function defaultSegmentColor(index: number): Types.Color {
  if (!Number.isSafeInteger(index) || index < 1) return [0, 0, 0, 0];
  return [...palette[((index - 1) % (palette.length - 1)) + 1]];
}

/** Numeric channels are in [0,255] for both the cache and the renderers. */
export function segmentColor(
  viewport: Types.IViewport,
  segmentationId: string,
  segmentIndex: number,
  fallback?: Types.Color,
  resolved?: StyleFields
): Types.Color {
  if (!(segmentIndex > 0)) return [0, 0, 0, 0];
  const entry = getEntry({ segmentationId, segmentIndex });
  const style =
    resolved ??
    (entry &&
      styleFor(
        viewport,
        entry,
        viewport && representationFor(viewport, entry),
        false
      ));
  const color = style?.color ?? (entry?.data() as Segment)?.color ?? fallback;
  if (Array.isArray(color))
    return [color[0], color[1], color[2], color[3] ?? 255];
  if (typeof color === 'string') {
    const rgb = parseColor(color)?.rgb().clamp();
    if (rgb) return [rgb.r, rgb.g, rgb.b, Math.round(rgb.opacity * 255)];
  }
  return fallback ? [...fallback] : defaultSegmentColor(segmentIndex);
}

export function svgColor(value: string | number[]) {
  if (!Array.isArray(value)) return value;
  const [r, g, b, a = 255] = value;
  return `rgba(${r}, ${g}, ${b}, ${a / 255})`;
}
