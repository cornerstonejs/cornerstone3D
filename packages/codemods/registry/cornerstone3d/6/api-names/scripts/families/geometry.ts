import { CORE_PACKAGE, methodCall, unwrap, type Node } from '../lib.ts';
import {
  pathOf,
  receiverEvidence,
  report,
  type Rules,
  type Run,
} from '../rules.ts';
import { constValue } from './display-sets.ts';

// All these signatures still work. Choosing the plane, validating the
// geometry and restoring a previous loader depend on the application.
export const rules: Rules = {
  exports: [
    {
      namespace: 'volumeLoader',
      name: 'registerUnknownVolumeLoader',
      review:
        'Store the fallback as ReturnType<typeof volumeLoader.registerUnknownVolumeLoader>. Check imageIds before delegating to a streaming loader',
    },
    {
      namespace: 'utilities',
      name: 'isRegularVolumeGrid',
      review:
        'Check one phase at a time. A sideways jump can prevent automatic reconstruction. Keep the acquired frames available',
    },
    {
      namespace: 'utilities.VoxelManager',
      name: 'worldToIndexContinuous',
      review:
        'A singular grid throws RangeError. Check spacing and direction before editing',
    },
  ],
  members: [],
  keys: [],
};

function fromVolume(value: Node) {
  const volume = unwrap(value);
  if (receiverEvidence(volume, { type: 'IImageVolume' }) === 'proven')
    return true;
  const source = volume.kind() === 'identifier' ? constValue(volume) : volume;
  return (
    !!source &&
    unwrap(source).kind() === 'call_expression' &&
    pathOf(unwrap(source).field('function')) === 'cache.getVolume'
  );
}

export function rewrite(run: Run) {
  const source = run.rootNode.text();
  if (!source.includes(CORE_PACKAGE) || !source.includes('direction')) return;
  for (const node of run.rootNode.findAll({
    rule: { kind: 'call_expression' },
  })) {
    const call = methodCall(node);
    if (
      !call ||
      !['slice', 'subarray'].includes(call.method) ||
      call.args[0]?.text() !== '6' ||
      (call.args[1] && call.args[1].text() !== '9')
    )
      continue;
    const direction = unwrap(call.object);
    const owner = direction.field('object');
    if (
      direction.field('property')?.text() !== 'direction' ||
      !owner ||
      !fromVolume(owner)
    )
      continue;
    report(
      run,
      'review',
      'volume.direction: Keep the third column for the slice step. For a camera normal use utilities.getAcquisitionPlaneOrientation(volume).viewPlaneNormal',
      node
    );
  }
}
