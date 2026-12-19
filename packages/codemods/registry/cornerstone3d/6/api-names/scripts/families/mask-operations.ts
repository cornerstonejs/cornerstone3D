import type { Node } from '../lib.ts';
import { entryOf, noteRewritten, report } from '../rules.ts';
import type { Run } from '../rules.ts';
import { fields } from './display-targets.ts';

export const interpolationPackage = '@cornerstonejs/labelmap-interpolation';
const previewNote =
  'interpolate: move preview beside segmentIndex and pass the drawing viewport when previewing. The segment supplies the label';
const growCutNote =
  'growCut.run: pass { segmentationId, segmentIndex } and options with the viewport. Use growCut.compute for detached seeds';

/** Only a direct segment target can identify the layer and phase to edit.
 * Do not infer a selected segment from an old destination volume ID. */
export function checkGrowCut(run: Run, call: Node, args: Node[]) {
  if (
    args.length > 2 ||
    args.some(
      (a) =>
        a.kind() === 'string' ||
        a.kind() === 'template_string' ||
        /volumeid$/i.test(a.text())
    )
  ) {
    report(run, 'manual', growCutNote, call);
  }
}

/** A preview without an origin cannot be accepted or displayed safely. */
export function movePreview(
  run: Run,
  call: Node,
  options: Node,
  unsafe: boolean
) {
  const config = options && entryOf(options, 'configuration')?.entry;
  if (!config) return;
  const value = config.field('value');
  const outer = fields(options);
  const inner = fields(value, [
    'axis',
    'noHeuristicAlignment',
    'noUseDistanceTransform',
    'useCustomSlicePositions',
    'pipelinesBaseUrl',
    'preview',
  ]);
  if (inner && !inner.preview) return;
  if (
    !unsafe &&
    outer &&
    !outer.preview &&
    inner?.preview &&
    (inner.preview.kind() === 'false' ||
      (inner.preview.kind() === 'true' && outer.viewport))
  ) {
    const rest = value
      .children()
      .filter(
        (child) =>
          child.isNamed() && child.id() !== entryOf(value, 'preview').entry.id()
      );
    const text =
      'preview: ' +
      inner.preview.text() +
      (rest.length
        ? ', configuration: { ' +
          rest.map((prop) => prop.text()).join(', ') +
          ' }'
        : '');
    if (run.edits.add(config.replace(text))) {
      noteRewritten(run, 'interpolate preview', config);
      return;
    }
  }
  report(run, 'manual', previewNote, call);
}
