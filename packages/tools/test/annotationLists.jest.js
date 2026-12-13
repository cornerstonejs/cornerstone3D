import {
  adjacentAnnotation,
  showLists,
} from '../../../utils/demo/helpers/annotationLists';
import { display, annotation } from '../src';
import { resetDisplay } from '../src/display';

const a = new Set(['b', 'a', 'first']);
const b = new Set(['a', 'b', 'second']);

it('navigates overlapping sets in their own order, wrapping in either direction', () => {
  expect(adjacentAnnotation(a, 'b', 1)).toBe('a');
  expect(adjacentAnnotation(b, 'a', 1)).toBe('b');
  expect(adjacentAnnotation(b, 'first', 1)).toBe('a');
  expect(adjacentAnnotation(a, null, -1)).toBe('first');
  expect(adjacentAnnotation(a, 'b', -1)).toBe('first');
  expect(adjacentAnnotation(a, 'first', 1)).toBe('b');
  expect(adjacentAnnotation(new Set(), null, 1)).toBeUndefined();
});

afterEach(() => {
  annotation.state.removeAllAnnotations();
  resetDisplay();
});

it('changing lists only updates membership edges in one viewport', () => {
  const viewport = {
    id: 'v',
    renderingEngineId: 'e',
    type: 'planar',
    element: document.createElement('div'),
    getFrameOfReferenceUID: () => 'frm',
    getViewReference: () => ({ FrameOfReferenceUID: 'frm' }),
  };
  const view = display.forViewport(viewport);
  for (const annotationUID of new Set([...a, ...b])) {
    annotation.state.addAnnotation({
      annotationUID,
      metadata: { toolName: 'Length', FrameOfReferenceUID: 'frm' },
      data: {},
    });
  }
  const shown = (annotationUID) => view.inspect({ annotationUID }).visible;
  view.setVisible({ annotationUID: 'b' }, false);
  showLists(view, [a, b], [b]);
  expect(shown('a')).toBe(true);
  expect(shown('b')).toBe(false);
  expect(shown('first')).toBe(false);
  expect(shown('second')).toBe(true);
  expect(display.inspect({ annotationUID: 'first' }).eye).toBe(true);
  showLists(view, [b], []);
  expect(shown('a')).toBe(false);
  expect(shown('second')).toBe(false);
  showLists(view, [], [a]);
  expect(shown('a')).toBe(true);
  expect(shown('first')).toBe(true);
  expect(shown('second')).toBe(false);
  expect(annotation.state.getNumberOfAnnotations()).toBe(4);
});

it('ignores removed list members so a later import can reuse the UID', () => {
  const viewport = {
    id: 'v',
    renderingEngineId: 'e',
    type: 'planar',
    element: document.createElement('div'),
    getFrameOfReferenceUID: () => 'frm',
    getViewReference: () => ({ FrameOfReferenceUID: 'frm' }),
  };
  const view = display.forViewport(viewport);
  const record = {
    annotationUID: 'missing',
    metadata: { toolName: 'Length', FrameOfReferenceUID: 'frm' },
    data: {},
  };
  annotation.state.addAnnotation(record);
  annotation.state.removeAnnotation('missing');
  const callback = jest.fn();
  const stop = view.subscribe(callback);
  showLists(view, [new Set(['missing'])], []);
  expect(callback).not.toHaveBeenCalled();
  stop();
  annotation.state.addAnnotation({ ...record });
  expect(view.inspect({ annotationUID: 'missing' }).eye).toBe(true);
});
