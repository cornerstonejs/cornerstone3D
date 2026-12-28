import type {
  PlanarProjectionSnapshot,
  ProjectionSnapshot,
} from '@cornerstonejs/core';
import { planarProjection, viewportProjection } from '@cornerstonejs/core';

export function read(
  viewport: unknown,
  snapshot: ProjectionSnapshot,
  planar: PlanarProjectionSnapshot
) {
  const pan = viewportProjection.get(viewport)?.metrics.canvasPan;
  const raw = viewportProjection.get(viewport).metrics.canvasPan;
  const typed = snapshot.metrics.canvasPan;
  const scale = planar.metrics.scaleVector;
  const current = planarProjection.getSnapshot({ viewport });
  const { metrics: presentation } = current;
  const { metrics: other } = viewportProjection.get(viewport);
  const held = current.metrics;

  return [
    pan,
    raw,
    typed,
    scale,
    presentation.canvasPan,
    presentation.canvasPan,
    other.canvasPan,
    held.canvasPan,
    current.metrics.zoom,
  ];
}
