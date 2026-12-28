import { setReadOnly } from '../src/stateManagement/records';
import { liveAnnotation } from '../src/stateManagement/locking';
import { eventTarget, triggerEvent, Enums } from '@cornerstonejs/core';
import { annotation, display, Enums as ToolEnums } from '../src';
const { state } = annotation;
const reader = { collectionId: 'reader' };
const liver = { ...reader, toolName: 'Length', FrameOfReferenceUID: 'body' };

function data(annotationUID, options = {}) {
  return {
    annotationUID,
    metadata: { FrameOfReferenceUID: 'body', toolName: 'Length', ...options },
    data: { label: annotationUID },
  };
}
function populate() {
  state.addAnnotations(
    [
      data('a'),
      data('b', { toolName: 'Probe' }),
      data('c', { FrameOfReferenceUID: 'head' }),
    ],
    reader
  );
  state.addAnnotation(data('other'));
}

afterEach(() => {
  state.removeAllAnnotations();
  setReadOnly(reader, false);
});

it('shares one selector across listing, counting, removal and snapshots', () => {
  populate();
  const { toolName, FrameOfReferenceUID } = liver;
  expect(state.getAnnotations({ FrameOfReferenceUID }).length).toBe(3);
  expect(state.getAnnotations({ toolName }).length).toBe(3);
  expect(state.getAnnotations(reader).length).toBe(3);
  expect(state.getAnnotations(liver).length).toBe(1);
  const rows = state.getAnnotations(liver);
  rows.length = 0;
  expect(state.getAnnotations(liver).map((a) => a.annotationUID)).toEqual([
    'a',
  ]);
  const saved = state.save(liver);
  expect(state.removeAnnotations(liver)).toBe(true);
  expect(state.getAnnotation('a')).toBeUndefined();
  state.addAnnotation(data('new'), reader);
  const other = state.getAnnotation('other');
  expect(state.restore(saved)).toBe(true);
  expect(state.getAnnotation('other')).toBe(other);
  expect(state.getAnnotation('new')).toBeUndefined();
  expect(state.getAnnotations().length).toBe(4);
});

it('never widens an invalid selector or a missing ID to the whole store', () => {
  populate();
  for (const query of [
    document.createElement('div'),
    new Map(),
    Object.create({ toolName: 'Length' }),
    { [Symbol('tool')]: 'Length' },
    { collectionId: undefined },
    { toolName: 'Length', FrameOfReferenceUID: undefined },
  ]) {
    expect(() => state.getAnnotations(query)).toThrow();
    expect(() => state.removeAnnotations(query)).toThrow();
    expect(() => state.restore({ selector: query, records: [] })).toThrow();
  }
  expect(() => state.removeAnnotations({}, { viewport: undefined })).toThrow();
  expect(state.getAnnotations({})).toHaveLength(4);
  expect(
    state.getAnnotations(Object.assign(Object.create(null), reader))
  ).toHaveLength(3);
});

it('can restore every measurement, including a saved empty selection', () => {
  const empty = state.save();
  populate();
  const all = state.save();
  expect(state.restore(JSON.parse(JSON.stringify(empty)))).toBe(true);
  expect(state.getAllAnnotations()).toEqual([]);
  expect(state.restore(JSON.parse(JSON.stringify(all)))).toBe(true);
  expect(state.getAllAnnotations()).toHaveLength(4);
  expect(state.getAnnotation('other').collectionId).toBe('default');
});

it('preflights every collection including one with no current records', () => {
  populate();
  const all = state.save();
  state.removeAllAnnotations();
  state.addAnnotation(data('keep'));
  setReadOnly(reader, true);
  expect(state.restore(all)).toBe(false);
  expect(state.getAllAnnotations().map((a) => a.annotationUID)).toEqual([
    'keep',
  ]);
});

it('refuses the entire removal when one member cannot change', () => {
  populate();
  liveAnnotation('c')?.lock();
  expect(state.removeAnnotations(reader)).toBe(false);
  expect(state.getAnnotations().length).toBe(4);
  expect(state.removeAnnotations(liver)).toBe(true);
  expect(state.getAnnotations().length).toBe(3);
});

it('rejects a malformed replacement before removing any records', () => {
  populate();
  const snapshot = state.save(liver);
  snapshot.records[0].metadata.toolName = 'Probe';
  expect(state.restore(snapshot)).toBe(false);
  expect(state.getAnnotations(liver).length).toBe(1);
  expect(() => state.removeAnnotations({ typo: true })).toThrow();
  expect(state.getAnnotations().length).toBe(4);
});

it('routes volume invalidation by frame, including independent collections', () => {
  populate();
  const items = state.getAllAnnotations();
  for (const item of items) item.invalidated = false;
  delete state.getAnnotation('b').invalidated;
  triggerEvent(eventTarget, Enums.Events.IMAGE_VOLUME_MODIFIED, {
    FrameOfReferenceUID: 'body',
  });
  expect(state.getAnnotation('a').invalidated).toBe(true);
  expect(state.getAnnotation('b').invalidated).toBeUndefined();
  expect(state.getAnnotation('c').invalidated).toBe(false);
  expect(state.getAnnotation('other').invalidated).toBe(true);
});

it('publishes a restored selection only after replacing every measurement, even if a listener signs it off', () => {
  const { selection } = annotation;
  const events = ToolEnums.Events;
  const a = data('first');
  const b = data('second');
  state.addAnnotations([a, b], reader);
  const saved = state.save(reader);
  saved.records.forEach((record) => {
    record.data.label += ' restored';
  });
  selection.setAnnotationSelected('first');
  selection.setAnnotationSelected('second', true, true);
  const seen = [];
  function observe(event) {
    seen.push({
      type: event.type,
      content: state.getAnnotations(reader).map((a) => a.data.label),
      selected: selection.getAnnotationsSelected(),
    });
    if (event.type === events.ANNOTATION_REMOVED) setReadOnly(reader, true);
  }
  const watched = [
    events.ANNOTATION_SELECTION_CHANGE,
    events.ANNOTATION_REMOVED,
    events.ANNOTATIONS_ADDED,
  ];
  for (const type of watched) eventTarget.addEventListener(type, observe);
  try {
    expect(state.restore(saved)).toBe(true);
    expect(seen.map((x) => x.type)).toEqual([
      watched[0],
      watched[1],
      watched[1],
      watched[2],
    ]);
    for (const row of seen) {
      expect(row.content).toEqual(['first restored', 'second restored']);
      expect(row.selected).toEqual([]);
    }
    expect(a.isSelected).toBe(false);
    expect(b.isSelected).toBe(false);
    expect(display.inspect({ annotationUID: 'first' }).readOnly).toBe(true);
  } finally {
    for (const type of watched) eventTarget.removeEventListener(type, observe);
  }
});

it('does not widen an unknown tool or frame into a delete-all, or retain empty tool buckets', () => {
  populate();
  expect(state.removeAnnotations({ toolName: 'Missing' })).toBe(false);
  expect(
    state.getAnnotations({ FrameOfReferenceUID: 'other-frame' }).length
  ).toBe(0);
  expect(() => state.removeAnnotations({ groupKey: 'body' })).toThrow();
  expect(() => state.removeAnnotations({ toolName: '__proto__' })).toThrow();
  expect(() =>
    state.getAnnotations('Length', document.createElement('div'))
  ).toThrow();
  expect(state.getAllAnnotations()).toHaveLength(4);
  expect(state.removeAnnotations({ FrameOfReferenceUID: 'body' })).toBe(true);
  expect(state.getAnnotations({ toolName: 'Probe' })).toEqual([]);
  expect(state.getAllAnnotations().map((a) => a.annotationUID)).toEqual(['c']);
});

it('restores children before their parent in the input and keeps protection inherited', () => {
  const parent = data('outer'),
    child = data('inner');
  parent.childAnnotationUIDs = ['inner'];
  child.parentAnnotationUID = 'outer';
  state.addAnnotations([parent, child], reader);
  const saved = state.save(reader);
  saved.records.reverse();
  expect(state.restore(saved)).toBe(true);
  liveAnnotation('outer')?.lock();
  expect(display.inspect({ annotationUID: 'inner' }).locked).toBe(true);
});
