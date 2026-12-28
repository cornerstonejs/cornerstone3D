/*
 * Jest coverage for src/stateManagement/annotation/*
 *
 * These modules keep module-level singletons (the annotation
 * index, selection and shared display settings), so every test resets that
 * shared state in beforeEach via the exported reset helpers.
 */

const mockEventTarget = {
  addEventListener: jest.fn(),
  removeEventListener: jest.fn(),
  dispatchEvent: jest.fn(),
};

const mockTriggerEvent = jest.fn();

const mockEnabledElements = new Map();
let mockUuidCounter = 0;

function mockGetEnabledElement(element) {
  return mockEnabledElements.get(element);
}

// Keep the rest of core: the live segment handle loads the statistics
// calculators, which read core enums and utilities when they load.
jest.mock('@cornerstonejs/core', () => {
  const core = jest.requireActual('@cornerstonejs/core');
  return {
    ...core,
    Enums: {
      ...core.Enums,
      Events: {
        IMAGE_VOLUME_MODIFIED: 'CORNERSTONE_IMAGE_VOLUME_MODIFIED',
      },
    },
    eventTarget: mockEventTarget,
    triggerEvent: (...args) => mockTriggerEvent(...args),
    getEnabledElement: (...args) => mockGetEnabledElement(...args),
    getEnabledElementByIds: jest.fn(),
    utilities: {
      ...core.utilities,
      logger: {
        toolsLog: {
          getLogger: jest.fn(() => ({
            debug: jest.fn(),
            info: jest.fn(),
            warn: jest.fn(),
            error: jest.fn(),
            setLevel: jest.fn(),
          })),
        },
      },
      uuidv4: jest.fn(() => `uuid-${mockUuidCounter++}`),
      deepClone: (value) =>
        value === undefined ? value : JSON.parse(JSON.stringify(value)),
    },
  };
});

const { batch } = require('../src/stateManagement/batch');
const { liveAnnotation } = require('../src/stateManagement/locking');
const {
  addAnnotation,
  getAnnotation,
  getAnnotations,
  getAllAnnotations,
  removeAnnotation,
  removeAnnotations,
  removeAllAnnotations,
  invalidateAnnotation,
  getParentAnnotation,
  getChildAnnotations,
  addChildAnnotation,
  clearParentAnnotation,
} = require('../src/stateManagement/annotation/annotationState');

const { display } = require('../src/display');
const targets = () => display.list('annotation').map((item) => item.target);

const {
  setAnnotationSelected,
  getAnnotationsSelected,
  getAnnotationsSelectedByToolName,
  getAnnotationsSelectedCount,
  deselectAnnotation,
  isAnnotationSelected,
} = require('../src/stateManagement/annotation/annotationSelection');

const { Events, ChangeTypes } = require('../src/enums');

const {
  triggerAnnotationModified,
  triggerAnnotationCompleted,
} = require('../src/stateManagement/annotation/helpers/state');
const {
  triggerContourAnnotationCompleted,
} = require('../src/stateManagement/annotation/helpers/completeContour');

function makeAnnotation({
  annotationUID,
  toolName = 'ToolA',
  FrameOfReferenceUID = 'FOR-1',
  data = {},
} = {}) {
  const annotation = {
    metadata: {
      toolName,
      FrameOfReferenceUID,
      viewPlaneNormal: [0, 0, 1],
      viewUp: [0, -1, 0],
    },
    data,
  };
  if (annotationUID) {
    annotation.annotationUID = annotationUID;
  }
  return annotation;
}

function registerEnabledElement(element, overrides = {}) {
  const enabledElement = {
    FrameOfReferenceUID: 'FOR-1',
    renderingEngine: { id: 'engine-1' },
    viewportId: 'viewport-1',
    ...overrides,
  };
  mockEnabledElements.set(element, enabledElement);
  return enabledElement;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockEnabledElements.clear();
  deselectAnnotation();
  removeAllAnnotations();
  // The above calls all synchronously trigger events via mockTriggerEvent;
  // clear the mock call history so each test starts from a clean slate.
  mockTriggerEvent.mockClear();
});

describe('annotationState', () => {
  describe('addAnnotation / getAnnotation', () => {
    it('assigns a new annotationUID when one is not provided', () => {
      const annotation = makeAnnotation();
      const uid = addAnnotation(annotation);

      expect(uid).toBeTruthy();
      expect(annotation.annotationUID).toBe(uid);
      expect(getAnnotation(uid)).toBe(annotation);
    });

    it('preserves a provided annotationUID', () => {
      const annotation = makeAnnotation({ annotationUID: 'fixed-uid' });
      const uid = addAnnotation(annotation);

      expect(uid).toBe('fixed-uid');
      expect(getAnnotation('fixed-uid')).toBe(annotation);
    });

    it('returns undefined for an unknown annotationUID', () => {
      expect(getAnnotation('does-not-exist')).toBeUndefined();
    });

    it('uses the frame on the imported annotation', () => {
      const annotation = makeAnnotation({
        annotationUID: 'uid-1',
        FrameOfReferenceUID: 'FOR-XYZ',
      });
      addAnnotation(annotation);

      const annotations = getAnnotations({
        toolName: 'ToolA',
        FrameOfReferenceUID: 'FOR-XYZ',
      });
      expect(annotations).toEqual([annotation]);
    });

    it('does not save to the default collection when its source element was disabled', () => {
      const record = makeAnnotation({ annotationUID: 'stale' });
      expect(
        addAnnotation(record, document.createElement('div'))
      ).toBeUndefined();
      expect(getAnnotation('stale')).toBeUndefined();
      expect(mockTriggerEvent).toHaveBeenCalledWith(
        mockEventTarget,
        Events.CHANGE_REFUSED,
        expect.objectContaining({ reason: 'noDestination' })
      );
    });

    it('adds the annotation under the FrameOfReferenceUID resolved from an enabled element', () => {
      const element = document.createElement('div');
      registerEnabledElement(element, { FrameOfReferenceUID: 'FOR-ELEMENT' });

      const annotation = makeAnnotation({
        annotationUID: 'uid-element',
        FrameOfReferenceUID: 'FOR-ELEMENT',
      });
      addAnnotation(annotation, element);

      expect(
        getAnnotations({
          toolName: 'ToolA',
          FrameOfReferenceUID: 'FOR-ELEMENT',
        })
      ).toEqual([annotation]);
    });

    it('triggers ANNOTATION_ADDED with viewport info when added via an enabled element', () => {
      const element = document.createElement('div');
      registerEnabledElement(element, {
        FrameOfReferenceUID: 'FOR-ELEMENT',
        renderingEngine: { id: 'engine-42' },
        viewportId: 'viewport-42',
      });

      const annotation = makeAnnotation({
        annotationUID: 'uid-event',
        FrameOfReferenceUID: 'FOR-ELEMENT',
      });
      addAnnotation(annotation, element);

      expect(mockTriggerEvent).toHaveBeenCalledWith(
        mockEventTarget,
        Events.ANNOTATION_ADDED,
        {
          annotation,
          viewportId: 'viewport-42',
          renderingEngineId: 'engine-42',
        }
      );
    });

    it('publishes an unqualified import event without a registered tool group', () => {
      const annotation = makeAnnotation({ annotationUID: 'uid-for-only' });
      addAnnotation(annotation);
      expect(mockTriggerEvent).toHaveBeenCalledWith(
        mockEventTarget,
        Events.ANNOTATION_ADDED,
        { annotation }
      );
    });
  });

  describe('getAnnotations / getAllAnnotations', () => {
    it('returns an empty array for a group/tool with no annotations', () => {
      expect(
        getAnnotations({ toolName: 'ToolA', FrameOfReferenceUID: 'FOR-EMPTY' })
      ).toEqual([]);
      expect(
        getAnnotations({
          toolName: 'ToolA',
          FrameOfReferenceUID: 'FOR-EMPTY',
        }).length
      ).toBe(0);
    });

    it('accumulates multiple annotations for the same tool and FrameOfReferenceUID', () => {
      const a1 = makeAnnotation({ annotationUID: 'a1' });
      const a2 = makeAnnotation({ annotationUID: 'a2' });
      addAnnotation(a1);
      addAnnotation(a2);

      expect(
        getAnnotations({ toolName: 'ToolA', FrameOfReferenceUID: 'FOR-1' })
      ).toEqual([a1, a2]);
      expect(
        getAnnotations({
          toolName: 'ToolA',
          FrameOfReferenceUID: 'FOR-1',
        }).length
      ).toBe(2);
    });

    it('separates annotations by tool name within the same FrameOfReferenceUID', () => {
      const a1 = makeAnnotation({ annotationUID: 'a1', toolName: 'ToolA' });
      const b1 = makeAnnotation({ annotationUID: 'b1', toolName: 'ToolB' });
      addAnnotation(a1);
      addAnnotation(b1);

      expect(
        getAnnotations({ toolName: 'ToolA', FrameOfReferenceUID: 'FOR-1' })
      ).toEqual([a1]);
      expect(
        getAnnotations({ toolName: 'ToolB', FrameOfReferenceUID: 'FOR-1' })
      ).toEqual([b1]);
    });

    it('separates annotations across different FrameOfReferenceUIDs', () => {
      const a1 = makeAnnotation({
        annotationUID: 'a1',
        FrameOfReferenceUID: 'FOR-1',
      });
      const a2 = makeAnnotation({
        annotationUID: 'a2',
        FrameOfReferenceUID: 'FOR-2',
      });
      addAnnotation(a1);
      addAnnotation(a2);

      expect(
        getAnnotations({ toolName: 'ToolA', FrameOfReferenceUID: 'FOR-1' })
      ).toEqual([a1]);
      expect(
        getAnnotations({ toolName: 'ToolA', FrameOfReferenceUID: 'FOR-2' })
      ).toEqual([a2]);
      expect(
        getAllAnnotations().sort((x, y) =>
          x.annotationUID.localeCompare(y.annotationUID)
        )
      ).toEqual([a1, a2]);
    });

    it('getAllAnnotations returns an empty array when nothing has been added', () => {
      expect(getAllAnnotations()).toEqual([]);
    });
  });

  describe('removeAnnotation', () => {
    it('removes the annotation and triggers ANNOTATION_REMOVED with the manager uid', () => {
      const annotation = makeAnnotation({ annotationUID: 'remove-me' });
      addAnnotation(annotation);
      mockTriggerEvent.mockClear();

      removeAnnotation('remove-me');

      expect(getAnnotation('remove-me')).toBeUndefined();
      expect(mockTriggerEvent).toHaveBeenCalledWith(
        mockEventTarget,
        Events.ANNOTATION_REMOVED,
        {
          annotation,
        }
      );
    });

    it('is a no-op (no throw, no event) for an unknown annotationUID', () => {
      expect(() => removeAnnotation('unknown-uid')).not.toThrow();
      expect(mockTriggerEvent).not.toHaveBeenCalled();
    });

    it('is a no-op for an empty/falsy annotationUID', () => {
      expect(() => removeAnnotation('')).not.toThrow();
      expect(mockTriggerEvent).not.toHaveBeenCalled();
    });

    it('recursively removes child annotations first', () => {
      const parent = makeAnnotation({ annotationUID: 'parent' });
      const child = makeAnnotation({ annotationUID: 'child' });
      addAnnotation(parent);
      addAnnotation(child);
      addChildAnnotation(parent, child);

      removeAnnotation('parent');

      expect(getAnnotation('parent')).toBeUndefined();
      expect(getAnnotation('child')).toBeUndefined();
    });
  });

  describe('removeAnnotations (by group/tool)', () => {
    it('removes only annotations for the given tool within the group and triggers one event per annotation', () => {
      const a1 = makeAnnotation({ annotationUID: 'a1', toolName: 'ToolA' });
      const b1 = makeAnnotation({ annotationUID: 'b1', toolName: 'ToolB' });
      addAnnotation(a1);
      addAnnotation(b1);
      mockTriggerEvent.mockClear();

      removeAnnotations({ toolName: 'ToolA', FrameOfReferenceUID: 'FOR-1' });

      expect(getAnnotation('a1')).toBeUndefined();
      expect(getAnnotation('b1')).toBe(b1);
      expect(mockTriggerEvent).toHaveBeenCalledTimes(1);
      expect(mockTriggerEvent).toHaveBeenCalledWith(
        mockEventTarget,
        Events.ANNOTATION_REMOVED,
        expect.objectContaining({ annotation: a1 })
      );
    });
  });

  describe('removeAllAnnotations', () => {
    it('removes every annotation across all groups and triggers one event per annotation', () => {
      addAnnotation(
        makeAnnotation({ annotationUID: 'a1', FrameOfReferenceUID: 'FOR-1' })
      );
      addAnnotation(
        makeAnnotation({ annotationUID: 'a2', FrameOfReferenceUID: 'FOR-2' })
      );
      mockTriggerEvent.mockClear();

      removeAllAnnotations();

      expect(getAllAnnotations()).toEqual([]);
      expect(mockTriggerEvent).toHaveBeenCalledTimes(2);
    });

    it('is a no-op when there are no annotations', () => {
      removeAllAnnotations();
      expect(mockTriggerEvent).not.toHaveBeenCalled();
    });
  });

  describe('parent/child annotation helpers', () => {
    it('associates a child with a parent and exposes it via getChildAnnotations/getParentAnnotation', () => {
      const parent = makeAnnotation({ annotationUID: 'parent' });
      const child = makeAnnotation({ annotationUID: 'child' });
      addAnnotation(parent);
      addAnnotation(child);

      addChildAnnotation(parent, child);

      expect(parent.childAnnotationUIDs).toEqual(['child']);
      expect(child.parentAnnotationUID).toBe('parent');
      expect(getChildAnnotations(parent)).toEqual([child]);
      expect(getParentAnnotation(child)).toBe(parent);
    });

    it('does not duplicate an existing child association', () => {
      const parent = makeAnnotation({ annotationUID: 'parent' });
      const child = makeAnnotation({ annotationUID: 'child' });
      addAnnotation(parent);
      addAnnotation(child);

      addChildAnnotation(parent, child);
      addChildAnnotation(parent, child);

      expect(parent.childAnnotationUIDs).toEqual(['child']);
    });

    it('clears the parent association via clearParentAnnotation', () => {
      const parent = makeAnnotation({ annotationUID: 'parent' });
      const child = makeAnnotation({ annotationUID: 'child' });
      addAnnotation(parent);
      addAnnotation(child);
      addChildAnnotation(parent, child);

      clearParentAnnotation(child);

      expect(parent.childAnnotationUIDs).toEqual([]);
      expect(child.parentAnnotationUID).toBeUndefined();
    });

    it('re-parents a child that already had a different parent', () => {
      const parentA = makeAnnotation({ annotationUID: 'parentA' });
      const parentB = makeAnnotation({ annotationUID: 'parentB' });
      const child = makeAnnotation({ annotationUID: 'child' });
      addAnnotation(parentA);
      addAnnotation(parentB);
      addAnnotation(child);

      addChildAnnotation(parentA, child);
      addChildAnnotation(parentB, child);

      expect(parentA.childAnnotationUIDs).toEqual([]);
      expect(parentB.childAnnotationUIDs).toEqual(['child']);
      expect(child.parentAnnotationUID).toBe('parentB');
    });

    it('getParentAnnotation/getChildAnnotations return sensible defaults with no association', () => {
      const lonely = makeAnnotation({ annotationUID: 'lonely' });
      addAnnotation(lonely);

      expect(getParentAnnotation(lonely)).toBeUndefined();
      expect(getChildAnnotations(lonely)).toEqual([]);
    });
  });

  describe('invalidateAnnotation', () => {
    it('marks the annotation as invalidated', () => {
      const annotation = makeAnnotation({ annotationUID: 'inv-1' });
      addAnnotation(annotation);

      invalidateAnnotation(annotation);

      expect(annotation.invalidated).toBe(true);
    });

    it('walks up and invalidates all ancestor annotations', () => {
      const grandparent = makeAnnotation({ annotationUID: 'gp' });
      const parent = makeAnnotation({ annotationUID: 'p' });
      const child = makeAnnotation({ annotationUID: 'c' });
      addAnnotation(grandparent);
      addAnnotation(parent);
      addAnnotation(child);
      addChildAnnotation(grandparent, parent);
      addChildAnnotation(parent, child);

      invalidateAnnotation(child);

      expect(child.invalidated).toBe(true);
      expect(parent.invalidated).toBe(true);
      expect(grandparent.invalidated).toBe(true);
    });
  });
});

describe('annotation.lock', () => {
  let annotation;

  beforeEach(() => {
    annotation = makeAnnotation({ annotationUID: 'lock-target' });
    addAnnotation(annotation);
    mockTriggerEvent.mockClear();
  });

  it('locks an annotation, sets isLocked, and triggers ANNOTATION_LOCK_CHANGE with added/locked payload', () => {
    liveAnnotation('lock-target')?.lock();

    expect(annotation.isLocked).toBe(true);
    expect(display.inspect({ annotationUID: 'lock-target' })?.locked).toBe(
      true
    );
    expect(
      display.list('annotation').filter((item) => item.locked).length
    ).toBe(1);
    expect(mockTriggerEvent).toHaveBeenCalledWith(
      mockEventTarget,
      Events.ANNOTATION_LOCK_CHANGE,
      { added: ['lock-target'], removed: [], locked: ['lock-target'] }
    );
  });

  it('provides explicit lock and unlock operations for stored items', () => {
    expect(liveAnnotation('unknown')).toBeUndefined();
    expect(liveAnnotation('lock-target').isLocked).toBe(false);
  });

  it('unlocks a locked annotation and triggers ANNOTATION_LOCK_CHANGE with removed payload', () => {
    liveAnnotation('lock-target')?.lock();
    mockTriggerEvent.mockClear();

    liveAnnotation('lock-target')?.unlock();

    expect(annotation.isLocked).toBe(false);
    expect(display.inspect({ annotationUID: 'lock-target' })?.locked).toBe(
      false
    );
    expect(mockTriggerEvent).toHaveBeenCalledWith(
      mockEventTarget,
      Events.ANNOTATION_LOCK_CHANGE,
      { added: [], removed: ['lock-target'], locked: [] }
    );
  });

  it('does not trigger an event when locking an already-locked annotation', () => {
    liveAnnotation('lock-target')?.lock();
    mockTriggerEvent.mockClear();

    liveAnnotation('lock-target')?.lock();

    expect(mockTriggerEvent).not.toHaveBeenCalled();
  });

  it('does not trigger an event when unlocking an annotation that is not locked', () => {
    liveAnnotation('lock-target')?.unlock();

    expect(mockTriggerEvent).not.toHaveBeenCalled();
  });

  it('rejects an empty UID and has no entry for an unknown UID', () => {
    expect(() => liveAnnotation('')?.lock()).toThrow();
    expect(display.inspect({ annotationUID: 'unknown' })).toBeUndefined();
  });

  it('a batch unlock clears the locked set and triggers one combined event', () => {
    const other = makeAnnotation({ annotationUID: 'lock-target-2' });
    addAnnotation(other);
    liveAnnotation('lock-target')?.lock();
    liveAnnotation('lock-target-2')?.lock();
    mockTriggerEvent.mockClear();

    batch(() =>
      targets().forEach(({ annotationUID }) =>
        liveAnnotation(annotationUID).unlock()
      )
    );

    expect(display.list('annotation').filter((item) => item.locked)).toEqual(
      []
    );
    expect(
      display.list('annotation').filter((item) => item.locked).length
    ).toBe(0);
    expect(annotation.isLocked).toBe(false);
    expect(other.isLocked).toBe(false);
    expect(mockTriggerEvent).toHaveBeenCalledTimes(1);
    const [, , detail] = mockTriggerEvent.mock.calls[0];
    expect(detail.removed.sort()).toEqual(['lock-target', 'lock-target-2']);
    expect(detail.locked).toEqual([]);
  });

  it('a batch unlock is a no-op when nothing is locked', () => {
    batch(() =>
      targets().forEach(({ annotationUID }) =>
        liveAnnotation(annotationUID).unlock()
      )
    );
    expect(mockTriggerEvent).not.toHaveBeenCalled();
  });

  it('refuses to delete a locked annotation until the user unlocks it', () => {
    const orphan = makeAnnotation({ annotationUID: 'orphan-lock' });
    addAnnotation(orphan);
    liveAnnotation('orphan-lock')?.lock();
    removeAnnotation('orphan-lock');

    expect(getAnnotation('orphan-lock')).toBe(orphan);
    expect(() => liveAnnotation('orphan-lock')?.unlock()).not.toThrow();
    removeAnnotation('orphan-lock');
    expect(getAnnotation('orphan-lock')).toBeUndefined();
    expect(display.inspect({ annotationUID: 'orphan-lock' })).toBeUndefined();
  });

  describe('inspect the shared lock', () => {
    it('reads the current (unlocked) state without emitting an event', () => {
      const result = display.inspect({ annotationUID: 'lock-target' })?.locked;

      expect(result).toBe(false);
      expect(mockTriggerEvent).not.toHaveBeenCalled();
    });

    it('reads the current (locked) state without emitting an event', () => {
      liveAnnotation('lock-target')?.lock();
      mockTriggerEvent.mockClear();

      const result = display.inspect({ annotationUID: 'lock-target' })?.locked;

      expect(result).toBe(true);
      expect(mockTriggerEvent).not.toHaveBeenCalled();
    });
  });
});

describe('annotationSelection', () => {
  let a1;
  let a2;

  beforeEach(() => {
    a1 = makeAnnotation({ annotationUID: 'sel-1' });
    a2 = makeAnnotation({ annotationUID: 'sel-2' });
    addAnnotation(a1);
    addAnnotation(a2);
    mockTriggerEvent.mockClear();
  });

  it('selects an annotation and triggers ANNOTATION_SELECTION_CHANGE with added/selection payload', () => {
    setAnnotationSelected('sel-1', true);

    expect(a1.isSelected).toBe(true);
    expect(isAnnotationSelected('sel-1')).toBe(true);
    expect(getAnnotationsSelected()).toEqual(['sel-1']);
    expect(mockTriggerEvent).toHaveBeenCalledWith(
      mockEventTarget,
      Events.ANNOTATION_SELECTION_CHANGE,
      { added: ['sel-1'], removed: [], selection: ['sel-1'] }
    );
  });

  it('defaults selected and preserveSelected such that a second select replaces the first', () => {
    setAnnotationSelected('sel-1');
    setAnnotationSelected('sel-2');

    expect(a1.isSelected).toBe(false);
    expect(a2.isSelected).toBe(true);
    expect(getAnnotationsSelected()).toEqual(['sel-2']);
  });

  it('preserveSelected=true accumulates selections instead of replacing them', () => {
    setAnnotationSelected('sel-1', true, true);
    setAnnotationSelected('sel-2', true, true);

    expect(getAnnotationsSelected().sort()).toEqual(['sel-1', 'sel-2']);
    expect(a1.isSelected).toBe(true);
    expect(a2.isSelected).toBe(true);
  });

  it('selecting an already-selected annotation with preserveSelected=false clears then reselects (still selected, event still added)', () => {
    setAnnotationSelected('sel-1', true, false);
    mockTriggerEvent.mockClear();

    setAnnotationSelected('sel-1', true, false);

    // clearSelectionSet removes sel-1 (added to `removed`), then it is
    // immediately re-added (added to `added`); net selection is unchanged
    // but an event is still triggered because removed/added are non-empty.
    expect(getAnnotationsSelected()).toEqual(['sel-1']);
    expect(mockTriggerEvent).toHaveBeenCalledWith(
      mockEventTarget,
      Events.ANNOTATION_SELECTION_CHANGE,
      { added: ['sel-1'], removed: ['sel-1'], selection: ['sel-1'] }
    );
  });

  it('setAnnotationSelected(uid, false) deselects a single annotation', () => {
    setAnnotationSelected('sel-1', true, true);
    setAnnotationSelected('sel-2', true, true);
    mockTriggerEvent.mockClear();

    setAnnotationSelected('sel-1', false);

    expect(a1.isSelected).toBe(false);
    expect(getAnnotationsSelected()).toEqual(['sel-2']);
    expect(mockTriggerEvent).toHaveBeenCalledWith(
      mockEventTarget,
      Events.ANNOTATION_SELECTION_CHANGE,
      { added: [], removed: ['sel-1'], selection: ['sel-2'] }
    );
  });

  it('deselectAnnotation() with no argument clears all selections', () => {
    setAnnotationSelected('sel-1', true, true);
    setAnnotationSelected('sel-2', true, true);
    mockTriggerEvent.mockClear();

    deselectAnnotation();

    expect(getAnnotationsSelected()).toEqual([]);
    expect(a1.isSelected).toBe(false);
    expect(a2.isSelected).toBe(false);
    expect(mockTriggerEvent).toHaveBeenCalledWith(
      mockEventTarget,
      Events.ANNOTATION_SELECTION_CHANGE,
      {
        added: [],
        removed: expect.arrayContaining(['sel-1', 'sel-2']),
        selection: [],
      }
    );
  });

  it('does not trigger an event deselecting an annotation that is not selected', () => {
    deselectAnnotation('sel-1');
    expect(mockTriggerEvent).not.toHaveBeenCalled();
  });

  it('does not trigger an event when deselecting all with nothing selected', () => {
    deselectAnnotation();
    expect(mockTriggerEvent).not.toHaveBeenCalled();
  });

  it('drops the selection when the annotation is removed', () => {
    const orphan = makeAnnotation({ annotationUID: 'orphan-sel' });
    addAnnotation(orphan);
    setAnnotationSelected('orphan-sel', true);
    removeAnnotation('orphan-sel');

    expect(isAnnotationSelected('orphan-sel')).toBe(false);
    expect(() => deselectAnnotation('orphan-sel')).not.toThrow();
  });

  it('getAnnotationsSelectedCount reflects the current selection size', () => {
    expect(getAnnotationsSelectedCount()).toBe(0);
    setAnnotationSelected('sel-1', true, true);
    setAnnotationSelected('sel-2', true, true);
    expect(getAnnotationsSelectedCount()).toBe(2);
  });

  it('getAnnotationsSelectedByToolName filters selected annotations by tool name', () => {
    const b1 = makeAnnotation({ annotationUID: 'sel-b1', toolName: 'ToolB' });
    addAnnotation(b1);

    setAnnotationSelected('sel-1', true, true);
    setAnnotationSelected('sel-b1', true, true);

    expect(getAnnotationsSelectedByToolName('ToolA')).toEqual(['sel-1']);
    expect(getAnnotationsSelectedByToolName('ToolB')).toEqual(['sel-b1']);
  });

  it('isAnnotationSelected returns false for an unknown annotationUID', () => {
    expect(isAnnotationSelected('unknown')).toBe(false);
  });
});

describe('display.setVisible', () => {
  let annotation;

  beforeEach(() => {
    annotation = makeAnnotation({ annotationUID: 'vis-1' });
    addAnnotation(annotation);
    mockTriggerEvent.mockClear();
  });

  it('an annotation is visible by default (never hidden)', () => {
    expect(display.inspect({ annotationUID: 'vis-1' })?.eye).toBe(true);
  });

  it('isAnnotationVisible returns undefined for an unknown annotationUID', () => {
    expect(display.inspect({ annotationUID: 'unknown' })?.eye).toBeUndefined();
  });

  it('hides an annotation and triggers ANNOTATION_VISIBILITY_CHANGE with lastHidden/hidden payload', () => {
    liveAnnotation('vis-1').display.setVisible(false);

    expect(annotation.isVisible).toBe(false);
    expect(display.inspect({ annotationUID: 'vis-1' })?.eye).toBe(false);
    expect(mockTriggerEvent).toHaveBeenCalledWith(
      mockEventTarget,
      Events.ANNOTATION_VISIBILITY_CHANGE,
      { lastVisible: [], lastHidden: ['vis-1'], hidden: ['vis-1'] }
    );
  });

  it('shows a hidden annotation and triggers ANNOTATION_VISIBILITY_CHANGE with lastVisible payload', () => {
    liveAnnotation('vis-1').display.setVisible(false);
    mockTriggerEvent.mockClear();

    liveAnnotation('vis-1').display.setVisible(true);

    expect(annotation.isVisible).toBe(true);
    expect(display.inspect({ annotationUID: 'vis-1' })?.eye).toBe(true);
    expect(mockTriggerEvent).toHaveBeenCalledWith(
      mockEventTarget,
      Events.ANNOTATION_VISIBILITY_CHANGE,
      { lastVisible: ['vis-1'], lastHidden: [], hidden: [] }
    );
  });

  it('does not trigger an event hiding an already-hidden annotation', () => {
    liveAnnotation('vis-1').display.setVisible(false);
    mockTriggerEvent.mockClear();

    liveAnnotation('vis-1').display.setVisible(false);

    expect(mockTriggerEvent).not.toHaveBeenCalled();
  });

  it('a single item keeps an explicit true without a visibility change', () => {
    liveAnnotation('vis-1').display.setVisible(true);
    expect(mockTriggerEvent.mock.calls.map(([, type]) => type)).toEqual([
      Events.DISPLAY_MODIFIED,
    ]);
    mockTriggerEvent.mockClear();
    batch(() =>
      targets().forEach(({ annotationUID }) =>
        liveAnnotation(annotationUID).display.setVisible(true)
      )
    );
    expect(mockTriggerEvent).not.toHaveBeenCalled();
  });

  it('hiding a selected annotation deselects it as a side effect', () => {
    setAnnotationSelected('vis-1', true);
    mockTriggerEvent.mockClear();

    liveAnnotation('vis-1').display.setVisible(false);

    expect(isAnnotationSelected('vis-1')).toBe(false);
    // Two events: one for the selection-change side effect, one for visibility.
    expect(mockTriggerEvent).toHaveBeenCalledWith(
      mockEventTarget,
      Events.ANNOTATION_SELECTION_CHANGE,
      expect.objectContaining({ removed: ['vis-1'] })
    );
    expect(mockTriggerEvent).toHaveBeenCalledWith(
      mockEventTarget,
      Events.ANNOTATION_VISIBILITY_CHANGE,
      expect.objectContaining({ lastHidden: ['vis-1'] })
    );
  });

  it('a batch show clears every hidden annotation with a single combined event', () => {
    const other = makeAnnotation({ annotationUID: 'vis-2' });
    addAnnotation(other);
    liveAnnotation('vis-1').display.setVisible(false);
    liveAnnotation('vis-2').display.setVisible(false);
    mockTriggerEvent.mockClear();

    batch(() =>
      targets().forEach(({ annotationUID }) =>
        liveAnnotation(annotationUID).display.setVisible(true)
      )
    );

    expect(display.inspect({ annotationUID: 'vis-1' })?.eye).toBe(true);
    expect(display.inspect({ annotationUID: 'vis-2' })?.eye).toBe(true);
    expect(
      mockTriggerEvent.mock.calls.filter(
        ([, name]) => name === Events.ANNOTATION_VISIBILITY_CHANGE
      )
    ).toHaveLength(1);
    const [, , detail] = mockTriggerEvent.mock.calls.find(
      ([, name]) => name === Events.ANNOTATION_VISIBILITY_CHANGE
    );
    expect(detail.lastVisible.sort()).toEqual(['vis-1', 'vis-2']);
    expect(detail.hidden).toEqual([]);
  });

  it('a batch keeps an explicit true without a visibility change', () => {
    batch(() =>
      targets().forEach(({ annotationUID }) =>
        liveAnnotation(annotationUID).display.setVisible(true)
      )
    );
    expect(mockTriggerEvent.mock.calls.map(([, type]) => type)).toEqual([
      Events.DISPLAY_MODIFIED,
    ]);
    mockTriggerEvent.mockClear();
    batch(() =>
      targets().forEach(({ annotationUID }) =>
        liveAnnotation(annotationUID).display.setVisible(true)
      )
    );
    expect(mockTriggerEvent).not.toHaveBeenCalled();
  });

  describe('inspect the shared eye', () => {
    it('reads the current (visible) state without throwing', () => {
      const result = display.inspect({ annotationUID: 'vis-1' })?.eye;
      expect(result).toBe(true);
    });

    it('reads the current (hidden) state', () => {
      liveAnnotation('vis-1').display.setVisible(false);
      mockTriggerEvent.mockClear();

      const result = display.inspect({ annotationUID: 'vis-1' })?.eye;

      expect(result).toBe(false);
      expect(mockTriggerEvent).not.toHaveBeenCalled();
    });
  });

  describe('removal of hidden annotations', () => {
    it('clears the eye and allows a fresh annotation to reuse the same id', () => {
      const orphan = makeAnnotation({ annotationUID: 'orphan-vis' });
      addAnnotation(orphan);
      liveAnnotation('orphan-vis').display.setVisible(false);
      removeAnnotation('orphan-vis');

      expect(() =>
        liveAnnotation('orphan-vis')?.display.setVisible(true)
      ).not.toThrow();
      addAnnotation(makeAnnotation({ annotationUID: 'orphan-vis' }));
      expect(display.inspect({ annotationUID: 'orphan-vis' })?.eye).toBe(true);
    });

    it('a batch show skips removed records', () => {
      const orphan = makeAnnotation({ annotationUID: 'orphan-vis-2' });
      addAnnotation(orphan);
      liveAnnotation('orphan-vis-2').display.setVisible(false);
      removeAnnotation('orphan-vis-2');

      expect(() =>
        batch(() =>
          targets().forEach(({ annotationUID }) =>
            liveAnnotation(annotationUID).display.setVisible(true)
          )
        )
      ).not.toThrow();
    });
  });
});

describe('helpers/state (direct trigger* exports)', () => {
  let annotation;

  beforeEach(() => {
    annotation = makeAnnotation({ annotationUID: 'trigger-target' });
    addAnnotation(annotation);
    mockTriggerEvent.mockClear();
  });

  describe('triggerAnnotationModified', () => {
    it('triggers ANNOTATION_MODIFIED with viewport info resolved from the element and defaults to HandlesUpdated', () => {
      const element = document.createElement('div');
      // Unlike triggerAnnotationAddedForElement, this helper destructures
      // viewportId/renderingEngineId directly off the enabled element (no
      // renderingEngine.id indirection).
      mockEnabledElements.set(element, {
        viewportId: 'viewport-mod',
        renderingEngineId: 'engine-mod',
      });

      triggerAnnotationModified(annotation, element);

      expect(mockTriggerEvent).toHaveBeenCalledWith(
        mockEventTarget,
        Events.ANNOTATION_MODIFIED,
        {
          annotation,
          viewportId: 'viewport-mod',
          renderingEngineId: 'engine-mod',
          changeType: ChangeTypes.HandlesUpdated,
        }
      );
    });

    it('triggers ANNOTATION_MODIFIED with undefined viewport info when no element is given', () => {
      triggerAnnotationModified(annotation);

      expect(mockTriggerEvent).toHaveBeenCalledWith(
        mockEventTarget,
        Events.ANNOTATION_MODIFIED,
        {
          annotation,
          viewportId: undefined,
          renderingEngineId: undefined,
          changeType: ChangeTypes.HandlesUpdated,
        }
      );
    });

    it('accepts an explicit changeType', () => {
      triggerAnnotationModified(
        annotation,
        undefined,
        ChangeTypes.StatsUpdated
      );

      expect(mockTriggerEvent).toHaveBeenCalledWith(
        mockEventTarget,
        Events.ANNOTATION_MODIFIED,
        expect.objectContaining({ changeType: ChangeTypes.StatsUpdated })
      );
    });
  });

  it('triggerAnnotationCompleted triggers ANNOTATION_COMPLETED with the annotation', () => {
    triggerAnnotationCompleted(annotation);

    expect(mockTriggerEvent).toHaveBeenCalledWith(
      mockEventTarget,
      Events.ANNOTATION_COMPLETED,
      { annotation }
    );
  });

  it('triggerContourAnnotationCompleted triggers ANNOTATION_COMPLETED with the contourHoleProcessingEnabled flag', () => {
    triggerContourAnnotationCompleted(annotation, true);

    expect(mockTriggerEvent).toHaveBeenCalledWith(
      mockEventTarget,
      Events.ANNOTATION_COMPLETED,
      { annotation, contourHoleProcessingEnabled: true }
    );
  });

  it('triggerContourAnnotationCompleted defaults contourHoleProcessingEnabled to false', () => {
    triggerContourAnnotationCompleted(annotation);

    expect(mockTriggerEvent).toHaveBeenCalledWith(
      mockEventTarget,
      Events.ANNOTATION_COMPLETED,
      { annotation, contourHoleProcessingEnabled: false }
    );
  });
});

describe('annotation initialization', () => {
  it('sets up the same defaults on the public import path', () => {
    const annotation = makeAnnotation({ annotationUID: 'preprocessed' });
    addAnnotation(annotation);
    const stored = getAnnotation('preprocessed');
    expect(stored.data.cachedStats).toEqual({});
    expect(stored.data.handles.textBox).toEqual({});
    expect(stored.isLocked).toBe(false);
    expect(stored.isVisible).toBe(true);
  });
});
