import type { Types } from '@cornerstonejs/core';
import type { LabelmapLayer } from '../types/LabelmapTypes';

type Swatch = {
  segmentIndex: number;
  label: number;
  color: Types.Color;
  uses: number;
  slot: number;
  readonly key: number;
};

const palettes = new WeakMap<LabelmapLayer, Map<number, Swatch>>();

// Transfer functions belong to the rendered layer. Never change its bindings,
// reserve a segment number or write a display key to a labelmap. A byte layer
// using all its labels can still show a preview on a wider projected slice.
export function previewColors(layer: LabelmapLayer) {
  return palettes.get(layer);
}

export function addPreviewColor(
  layer: LabelmapLayer,
  segmentIndex: number,
  label: number,
  color: Types.Color
) {
  if (!color || !layer || !label) return;
  let palette = palettes.get(layer);
  if (!palette) palettes.set(layer, (palette = new Map()));
  for (const swatch of palette.values()) {
    if (
      swatch.segmentIndex === segmentIndex &&
      swatch.label === label &&
      swatch.color.every((value, i) => value === color[i])
    ) {
      swatch.uses++;
      return swatch;
    }
  }
  const taken = (n: number) =>
    n === label || layer.labelToSegmentIndex?.[n] != null || palette.has(n);
  let key = 255;
  while (key > 0 && taken(key)) key--;
  if (!key) {
    key = 256;
    while (taken(key)) key++;
  }
  const swatch = {
    slot: key,
    // A real segment added during the preview always wins its label.
    get key() {
      return layer.labelToSegmentIndex?.[key] != null ? label : key;
    },
    segmentIndex,
    label,
    color: [...color] as Types.Color,
    uses: 1,
  };
  palette.set(key, swatch);
  return swatch;
}

export function removePreviewColor(layer: LabelmapLayer, swatch: Swatch) {
  if (!swatch || --swatch.uses) return;
  const palette = palettes.get(layer);
  palette.delete(swatch.slot);
  if (!palette.size) palettes.delete(layer);
}
