import type { PlanarViewport } from '@cornerstonejs/core';

// The mobile runner can save the exact canvas checked by the test, including
// a failed frame. The normal browser suite never encodes a PNG on success.
let observer: (name: string, viewport: PlanarViewport) => void;
export function onFrame(callback: typeof observer) {
  observer = callback;
}

export function recordFrame(name: string, viewport: PlanarViewport) {
  observer?.(name, viewport);
}
