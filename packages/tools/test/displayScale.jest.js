import { context } from '../src';
import {
  displaySetRegistry,
  eventTarget,
  utilities,
} from '@cornerstonejs/core';
import { display, resetDisplay } from '../src/display';
import { state as store } from '../src/stateManagement/annotation';
import { filterFindings } from '../src/display/evaluation';
import { Events, ChangeTypes } from '../src/enums';
import { annotation, batch } from '../src';

const benchmark = process.env.CS3D_DISPLAY_BENCH === '1';
const frame = 'one';
const pane = (id, phase) => ({
  id,
  type: 'planar',
  renderingEngineId: 'engine',
  element: document.createElement('div'),
  getFrameOfReferenceUID: () => frame,
  getViewReference: () => ({
    FrameOfReferenceUID: frame,
    displaySetId: 'set0',
    dimensionGroupNumber: phase,
  }),
  getDisplaySets: () => [{ displaySetId: 'set0' }],
});
function measure(fn, n = 9) {
  if (!benchmark) {
    fn();
    return;
  }
  fn();
  fn();
  const samples = Array.from({ length: n }, () => {
    const start = performance.now();
    fn();
    return performance.now() - start;
  });
  return Number(samples.sort((a, b) => a - b)[Math.floor(n / 2)].toFixed(2));
}
afterEach(() => {
  resetDisplay();
  displaySetRegistry.clear();
});
it.each([false, true])(
  'keeps the selection and skips unrelated subscriptions with distinct sources = %p',
  (distinct) => {
    const N = benchmark ? 20000 : 1000;

    const first = pane('left', 10),
      second = pane('right', 20);
    const left = context.forViewport(first),
      right = context.forViewport(second);
    const records = Array.from({ length: N }, (_, i) => {
      const set = i < 500 ? 0 : (i % 9) + 1;
      return {
        annotationUID: 'a' + i,
        metadata: {
          toolName: 'Length',
          FrameOfReferenceUID: frame,
          displaySetId: 'set' + set,
          referencedImageId: 'im' + (distinct ? i : set),
          dimensionGroupNumber: 10,
        },
        data: {
          handles: {
            points: [
              [1, 1, 0],
              [3, 3, 0],
            ],
          },
        },
      };
    });
    for (let i = 0; i < 10; i++)
      displaySetRegistry.add('set' + i, {
        imageIds: distinct
          ? records
              .filter((rec) => rec.metadata.displaySetId === 'set' + i)
              .map((rec) => rec.metadata.referencedImageId)
          : ['im' + i],
      });
    store.addAnnotations(records);
    const kind = 'annotation';
    const filtering = measure(() => filterFindings(first, records));
    const matches = filterFindings(first, records).length;
    const listing = measure(() => left.list(kind));
    const counts = [0, 0];
    const cleanup = [left, right].map((view, i) =>
      view.subscribe(() => counts[i]++)
    );
    for (let i = 0; i < 40; i++)
      utilities.triggerEvent(eventTarget, Events.ANNOTATION_MODIFIED, {
        annotation: records[i],
        changeType: ChangeTypes.HandlesUpdated,
      });
    cleanup.forEach((stop) => stop());
    expect(matches).toBe(500);
    expect(counts).toEqual([40, 0]);
    left.configure({ scope: { annotation: { dimensionGroup: 'same' } } });
    const pet = measure(() => filterFindings(first, records));
    expect(filterFindings(first, records).length).toBe(N);
    const listingPet = measure(() => left.list(kind));
    function lock(targets, on) {
      if (Array.isArray(targets))
        return batch(() => targets.forEach((t) => lock(t, on)));
      const handle = annotation.get(targets.annotationUID);
      return on ? handle.lock() : handle.unlock();
    }
    const targets = records
      .slice(0, 250)
      .map(({ annotationUID }) => ({ annotationUID }));
    let on = false;
    const loopLock = measure(() => {
      on = !on;
      targets.forEach((t) => lock(t, on));
    }, 3);
    const groupLock = measure(() => {
      on = !on;
      lock(targets, on);
    }, 5);
    const eye = measure(() => {
      on = !on;
      batch(() =>
        targets.forEach(({ annotationUID }) =>
          annotation.get(annotationUID).display.setVisible(on)
        )
      );
    }, 5);
    const loopEye = measure(() => {
      on = !on;
      targets.forEach((t) =>
        annotation.get(t.annotationUID).display.setVisible(on)
      );
    }, 3);
    if (benchmark)
      console.log(
        'TIMING',
        JSON.stringify({
          N,
          distinct,
          filtering,
          matches,
          listing,
          pet,
          listingPet,
          counts,
          loopLock,
          groupLock,
          eye,
          loopEye,
        })
      );
    lock(targets, false);
  },
  120000
);
