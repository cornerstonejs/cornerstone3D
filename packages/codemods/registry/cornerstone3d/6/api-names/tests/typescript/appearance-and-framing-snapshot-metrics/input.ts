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
  const pan = viewportProjection.get(viewport)?.presentation.pan;
  const raw = viewportProjection.get(viewport).presentation.rawPan;
  const typed = snapshot.presentation.pan;
  const scale = planar.presentation.scaleVector;
  const current = planarProjection.getSnapshot({ viewport });
  const { presentation } = current;
  const { presentation: other } = viewportProjection.get(viewport);
  const held = current.presentation;

  return [
    pan,
    raw,
    typed,
    scale,
    presentation.pan,
    presentation.rawPan,
    other.pan,
    held.rawPan,
    current.presentation.zoom,
  ];
}
