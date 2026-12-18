import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { displaySetRegistry } from '@cornerstonejs/core';
import {
  annotation,
  batch,
  context,
  destroy,
  init,
  segmentation,
} from '../src';
import { resetDisplay } from '../src/display';
import { getConfig, setConfig } from '../src/config';
import {
  initializeDisplay,
  preferredRepresentation,
} from '../src/display/settings';
import { getEntry } from '../src/stateManagement/records';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';

const organs = { segmentationId: 'organs' };
const perfusion = { segmentationId: 'perfusion' };
const model = { segmentationId: 'model' };
const outline = { segmentationId: 'outline' };
const length = { annotationUID: 'ct-length' };
const surfaceData = () => ({
  type: 'Surface',
  data: { geometryIds: new Map() },
});

function pane(id, { sets = ['CT'], frame = 'frame', group, type } = {}) {
  const reference = {
    FrameOfReferenceUID: frame,
    displaySetId: sets[0],
    dimensionGroupNumber: group,
  };
  return {
    id,
    type: type ?? 'planar',
    renderingEngineId: 'engine',
    element: document.createElement('div'),
    getFrameOfReferenceUID: () => frame,
    getViewReference: () => reference,
    getViewState: () => ({ dimensionGroupNumber: group }),
    getDisplaySets: () => sets.map((displaySetId) => ({ displaySetId })),
  };
}

function addMask({ segmentationId } = organs, { source, representation } = {}) {
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: { label: 'Region' } },
      source: { FrameOfReferenceUID: 'frame', displaySetId: 'CT', ...source },
      representation: representation ?? {
        type: 'Labelmap',
        data: { imageIds: [] },
      },
    },
  ]);
  return segmentation.get(segmentationId);
}

function addLength() {
  annotation.state.addAnnotation({
    annotationUID: length.annotationUID,
    metadata: {
      toolName: 'Length',
      FrameOfReferenceUID: 'frame',
      displaySetId: 'CT',
    },
    data: {
      handles: {
        points: [
          [0, 0, 0],
          [1, 1, 0],
        ],
      },
    },
  });
}

/** Read a literal of strings and objects, as the example writes it. */
function literal(node, source) {
  if (ts.isObjectLiteralExpression(node)) {
    return Object.fromEntries(
      node.properties.map((property) => [
        property.name.text,
        literal(property.initializer, source),
      ])
    );
  }
  if (ts.isStringLiteral(node)) return node.text;
  throw new Error('Unexpected example syntax ' + node.getText(source));
}

const packages = resolve(__dirname, '../..');
const marker = 'These are the built-in defaults.';
const modelExample = join(
  packages,
  'tools/examples/labelmapRendering/index.ts'
);

/** Every example file that states the defaults under the marker comment. */
function examplesWithDefaults() {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.[jt]s$/.test(entry.name)) files.push(path);
    }
  };
  for (const name of readdirSync(packages)) {
    const dir = join(packages, name, 'examples');
    if (existsSync(dir)) walk(dir);
  }
  return files.filter((path) => readFileSync(path, 'utf8').includes(marker));
}

/** The display object below the marker comment, whichever call it goes to. */
function exampleDefaults(path = modelExample) {
  const text = readFileSync(path, 'utf8');
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const display = (node) => {
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(source) === 'display' &&
      ts.isObjectLiteralExpression(node.initializer)
    )
      return node.initializer;
    return ts.forEachChild(node, display);
  };
  const marked = (node) => {
    const comments = ts.getLeadingCommentRanges(text, node.getFullStart());
    if (comments?.some(({ pos, end }) => text.slice(pos, end).includes(marker)))
      return display(node);
    return ts.forEachChild(node, marked);
  };
  const stated = ts.forEachChild(source, marked);
  if (!stated)
    throw new Error('No display defaults below the marker in ' + path);
  return literal(stated, source);
}

beforeEach(() => {
  for (const id of ['CT', 'PET', 'MR', 'DYN'])
    displaySetRegistry.add(id, { imageIds: [id + '-1'] });
});

afterEach(() => {
  resetDisplay();
  annotation.state.removeAllAnnotations();
  masks.resetState();
  displaySetRegistry.clear();
});

const examples = examplesWithDefaults().map((path) => [
  relative(packages, path),
  path,
]);

it('finds the stated defaults in the example to copy', () => {
  expect(examples).toContainEqual([
    relative(packages, modelExample),
    modelExample,
  ]);
});

it.each(examples)(
  'keeps the defaults that %s states equal to the built-in ones',
  (_, path) => {
    const stated = exampleDefaults(path);
    const { exclude, ...rules } = context.forViewport(pane('a')).scope.get();
    expect(exclude).toEqual([]);
    expect(stated).toEqual({ scope: rules, defaultRepresentation: 'source' });
    resetDisplay();
    initializeDisplay(stated);
    expect(context.forViewport(pane('b')).scope.get()).toEqual({
      ...rules,
      exclude,
    });
  }
);

/** CT, PET, fusion, MPR, another frame, two phases and a late viewport. */
function scenario() {
  const viewports = {
    ct: pane('ct'),
    pet: pane('pet', { sets: ['PET'] }),
    fusion: pane('fusion', { sets: ['CT', 'PET'] }),
    axial: pane('axial'),
    sagittal: pane('sagittal'),
    coronal: pane('coronal'),
    otherFrame: pane('otherFrame', { sets: ['MR'], frame: 'other' }),
    phase10: pane('phase10', { sets: ['DYN'], group: 10 }),
    phase20: pane('phase20', { sets: ['DYN'], group: 20 }),
  };
  for (const viewport of Object.values(viewports))
    context.forViewport(viewport);
  addMask();
  addMask(perfusion, {
    source: { displaySetId: 'DYN', dimensionGroupNumber: 10 },
  });
  addLength();
  viewports.late = pane('late');
  const read = () =>
    Object.fromEntries(
      Object.entries(viewports).map(([name, viewport]) => {
        const view = context.forViewport(viewport);
        const row = (target) => {
          const { eligible, visible, representation, reason, scopeKey } =
            view.inspect(target);
          return { eligible, visible, representation, reason, scopeKey };
        };
        const saved = view.snapshot();
        return [
          name,
          {
            organs: row(organs),
            perfusion: row(perfusion),
            length: row(length),
            active: view.activeSegmentationId,
            overrides: saved.overrides ?? [],
            defaultRepresentation: saved.defaultRepresentation,
          },
        ];
      })
    );
  const before = read();
  // A later shared choice reaches every viewport that has made none.
  segmentation.get(organs.segmentationId).display.setRepresentation('Contour');
  return { before, after: read() };
}

it('draws the same with omitted defaults as with the defaults the example states', () => {
  const omitted = scenario();
  resetDisplay();
  annotation.state.removeAllAnnotations();
  masks.resetState();
  initializeDisplay(exampleDefaults());
  expect(scenario()).toEqual(omitted);

  const { before, after } = omitted;
  for (const name of ['ct', 'fusion', 'axial', 'sagittal', 'coronal', 'late'])
    expect(before[name]).toMatchObject({
      organs: { visible: true, representation: 'Labelmap' },
      length: { eligible: true },
    });
  // A same-frame CT mask appears on PET. A CT length needs the CT series.
  expect(before.pet.organs).toMatchObject({ visible: true });
  expect(before.pet.length).toMatchObject({
    eligible: false,
    scopeKey: 'displaySet',
  });
  expect(before.otherFrame.organs).toMatchObject({
    eligible: false,
    reason: 'frameOfReference',
  });
  expect(before.phase10.perfusion).toMatchObject({ visible: true });
  expect(before.phase20.perfusion).toMatchObject({
    eligible: false,
    scopeKey: 'dimensionGroup',
  });
  for (const [name, row] of Object.entries(after)) {
    expect([name, row.overrides, row.defaultRepresentation]).toEqual([
      name,
      [],
      undefined,
    ]);
    if (row.organs.eligible) expect(row.organs.representation).toBe('Contour');
  }
});

it('resolves an item choice, then the viewport default, then the application default', () => {
  initializeDisplay({ defaultRepresentation: 'Contour' });
  const leftViewport = pane('left');
  const left = context.forViewport(leftViewport);
  const right = context.forViewport(pane('right'));
  const mask = addMask();
  const onLeft = mask.display.forViewport(leftViewport);
  expect(left.inspect(organs).representation).toBe('Contour');
  left.configure({ defaultRepresentation: 'Surface' });
  expect(left.inspect(organs).representation).toBe('Surface');
  expect(right.inspect(organs).representation).toBe('Contour');
  mask.display.setRepresentation('Labelmap');
  expect(left.inspect(organs).representation).toBe('Labelmap');
  onLeft.setRepresentation('Contour');
  expect(left.inspect(organs).representation).toBe('Contour');
  expect(right.inspect(organs).representation).toBe('Labelmap');
  onLeft.resetRepresentation();
  mask.display.resetRepresentation();
  expect(left.inspect(organs).representation).toBe('Surface');

  // An explicit 'source' beats the application default. It draws the
  // type given to addSegmentations.
  left.configure({ defaultRepresentation: 'source' });
  expect(left.inspect(organs).representation).toBe('Labelmap');
  expect(right.inspect(organs).representation).toBe('Contour');
  left.configure({ editing: false, renderInactiveSegmentations: false });
  expect(left.snapshot().defaultRepresentation).toBe('source');
  expect(left.inspect(organs).representation).toBe('Labelmap');
  mask.display.setRepresentation('Contour');
  expect(left.inspect(organs).representation).toBe('Contour');
  mask.display.resetRepresentation();

  // A viewport opened later inherits the application default.
  const late = context.forViewport(pane('late'));
  expect(late.inspect(organs).representation).toBe('Contour');
  expect(late.snapshot()).not.toHaveProperty('defaultRepresentation');

  // A 3D viewport skips an application default of 'Labelmap' or 'Contour'
  // and draws the source type. A shared 'Surface' reaches it. It skips a
  // shared 'Labelmap' or 'Contour' too, and falls to its own default.
  const threeDViewport = pane('3d', { type: 'volume3d' });
  const threeD = context.forViewport(threeDViewport);
  expect(threeD.inspect(organs).representation).toBe('Labelmap');
  mask.display.setRepresentation('Surface');
  expect(threeD.inspect(organs).representation).toBe('Surface');
  mask.display.setRepresentation('Contour');
  expect(threeD.inspect(organs).representation).toBe('Labelmap');
  expect(right.inspect(organs).representation).toBe('Contour');
  threeD.configure({ defaultRepresentation: 'Surface' });
  expect(threeD.inspect(organs).representation).toBe('Surface');
  mask.display.resetRepresentation();
  threeD.configure({ defaultRepresentation: 'source' });
  mask.display.forViewport(threeDViewport).setRepresentation('Surface');
  expect(threeD.inspect(organs).representation).toBe('Surface');
});

it('saves only the viewport’s own default and restores inherited and source choices apart', () => {
  initializeDisplay({ defaultRepresentation: 'Contour' });
  const left = context.forViewport(pane('left'));
  const right = context.forViewport(pane('right'));
  addMask();
  for (const saved of [left.snapshot(), left.snapshot('effective')])
    expect(JSON.parse(JSON.stringify(saved))).not.toHaveProperty(
      'defaultRepresentation'
    );

  left.configure({ defaultRepresentation: 'source' });
  const saved = JSON.parse(JSON.stringify(left.snapshot()));
  const effective = JSON.parse(JSON.stringify(left.snapshot('effective')));
  expect(saved.defaultRepresentation).toBe('source');
  expect(effective.defaultRepresentation).toBe('source');
  expect(right.restore(saved)).toBe(true);
  expect(right.inspect(organs).representation).toBe('Labelmap');
  expect(right.snapshot()).toEqual(saved);

  // A layout without its own default follows the application again.
  expect(right.restore({})).toBe(true);
  expect(right.snapshot()).not.toHaveProperty('defaultRepresentation');
  expect(right.inspect(organs).representation).toBe('Contour');
  expect(right.restore(effective)).toBe(true);
  expect(right.inspect(organs).representation).toBe('Labelmap');
  left.restore({ defaultRepresentation: 'Surface' });
  expect(left.inspect(organs).representation).toBe('Surface');
});

it('follows the application default again after resetDefaultRepresentation', () => {
  initializeDisplay({ defaultRepresentation: 'Contour' });
  const leftViewport = pane('left');
  const left = context.forViewport(leftViewport);
  const right = context.forViewport(pane('right'));
  const mask = addMask();
  const changes = jest.fn();
  const stop = left.subscribe(changes);

  // A viewport without its own default has nothing to drop.
  expect(left.resetDefaultRepresentation()).toBe(false);
  expect(changes).not.toHaveBeenCalled();

  for (const own of ['Surface', 'source']) {
    left.configure({ defaultRepresentation: own });
    expect(left.snapshot().defaultRepresentation).toBe(own);
    changes.mockClear();
    expect(left.resetDefaultRepresentation()).toBe(true);
    expect(changes).toHaveBeenCalled();
    expect(left.snapshot()).not.toHaveProperty('defaultRepresentation');
    expect(left.inspect(organs).representation).toBe('Contour');
    changes.mockClear();
    expect(left.resetDefaultRepresentation()).toBe(false);
    expect(changes).not.toHaveBeenCalled();
  }
  stop();

  // It drops only the viewport default: other settings and the choices
  // made for a mask stay.
  const onLeft = mask.display.forViewport(leftViewport);
  left.configure({ defaultRepresentation: 'Surface', editing: false });
  onLeft.setRepresentation('Labelmap');
  expect(left.resetDefaultRepresentation()).toBe(true);
  expect(left.editing).toBe(false);
  expect(left.inspect(organs).representation).toBe('Labelmap');
  onLeft.resetRepresentation();
  expect(left.inspect(organs).representation).toBe('Contour');

  // A layout saved after the reset follows the application default where
  // it is restored, as a layout that never had a default.
  const saved = JSON.parse(JSON.stringify(left.snapshot()));
  right.configure({ defaultRepresentation: 'Surface' });
  expect(right.restore(saved)).toBe(true);
  expect(right.inspect(organs).representation).toBe('Contour');
});

it('stages resetDefaultRepresentation with the other changes of a batch', () => {
  initializeDisplay({ defaultRepresentation: 'Contour' });
  const view = context.forViewport(pane('left'));
  addMask();
  view.configure({ defaultRepresentation: 'Surface' });
  const result = batch(() => {
    view.configure({ editing: false });
    view.resetDefaultRepresentation();
  });
  expect(result).toMatchObject({ ok: true, changed: true });
  expect(view.editing).toBe(false);
  expect(view.snapshot()).not.toHaveProperty('defaultRepresentation');
  expect(view.inspect(organs).representation).toBe('Contour');

  // The order inside a batch decides, as for any two changes of one field.
  batch(() => {
    view.resetDefaultRepresentation();
    view.configure({ defaultRepresentation: 'Surface' });
  });
  expect(view.snapshot().defaultRepresentation).toBe('Surface');
});

it('lets a 3D viewport skip the application default again after resetDefaultRepresentation', () => {
  initializeDisplay({ defaultRepresentation: 'Labelmap' });
  const view = context.forViewport(pane('3d', { type: 'volume3d' }));
  addMask();
  addMask(model, { representation: surfaceData() });
  withConversions(() => {
    view.configure({ defaultRepresentation: 'Surface' });
    expect(view.inspect(organs)).toMatchObject({
      representation: 'Surface',
      visible: true,
    });
    expect(view.resetDefaultRepresentation()).toBe(true);
    expect(view.inspect(organs)).toMatchObject({
      representation: 'Labelmap',
      visible: false,
      reason: 'representation',
    });
    expect(view.inspect(model)).toMatchObject({
      representation: 'Surface',
      visible: true,
    });
  });
});

it('takes the application default from the first initialization and forgets it on destroy', () => {
  try {
    init({ display: { defaultRepresentation: 'Contour' } });
    init({ display: { defaultRepresentation: 'Surface' } });
    addMask();
    expect(context.forViewport(pane('a')).inspect(organs).representation).toBe(
      'Contour'
    );
    destroy();
    init();
    addMask();
    expect(context.forViewport(pane('b')).inspect(organs).representation).toBe(
      'Labelmap'
    );
  } finally {
    destroy();
  }
});

it('rejects invalid defaults and keeps source out of item choices', () => {
  const builtIn = context.forViewport(pane('before')).scope.get();
  expect(() =>
    initializeDisplay({ scope: { default: {} }, defaultRepresentation: 'Mesh' })
  ).toThrow(/Unknown representation Mesh/);
  expect(() => initializeDisplay({ defaultRepresentation: null })).toThrow(
    /Expected a representation/
  );
  expect(() => init({ display: { defaultRepresentation: 'SOURCE' } })).toThrow(
    /Unknown representation SOURCE/
  );
  expect(() => init({ display: { defaultRepresentation: 'auto' } })).toThrow(
    /Unknown representation auto/
  );
  const viewport = pane('after');
  const view = context.forViewport(viewport);
  // A refused initialization changes neither the scope nor the default.
  expect(view.scope.get()).toEqual(builtIn);
  const mask = addMask();
  expect(view.inspect(organs).representation).toBe('Labelmap');
  expect(() => view.configure({ defaultRepresentation: 'Mesh' })).toThrow(
    /Unknown representation Mesh/
  );
  expect(() => view.configure({ defaultRepresentation: null })).toThrow(
    /Expected a representation/
  );
  expect(() => view.configure({ defaultRepresentation: 'auto' })).toThrow(
    /Unknown representation auto/
  );
  expect(() => view.restore({ defaultRepresentation: 'auto' })).toThrow(
    /Unknown representation auto/
  );
  for (const value of ['source', 'auto']) {
    expect(() => mask.display.setRepresentation(value)).toThrow(
      'Unknown representation ' + value
    );
    expect(() =>
      mask.display.forViewport(viewport).setRepresentation(value)
    ).toThrow('Unknown representation ' + value);
    expect(() =>
      view.restore({ overrides: [{ target: organs, representation: value }] })
    ).toThrow('Unknown representation ' + value);
  }
  expect(view.snapshot()).not.toHaveProperty('defaultRepresentation');
  expect(view.inspect(organs).representation).toBe('Labelmap');
});

it.each(['Labelmap', 'Contour'])(
  'refuses %s chosen for a 3D viewport and changes nothing',
  (type) => {
    const threeD = pane('3d', { type: 'volume3d' });
    const planarViewport = pane('planar');
    const view = context.forViewport(threeD);
    const planar = context.forViewport(planarViewport);
    const mask = addMask();
    const local = mask.display.forViewport(threeD);
    const before = view.snapshot();
    const refused =
      'A 3D viewport shows segmentations only as surfaces, not as ' + type;
    expect(() => view.configure({ defaultRepresentation: type })).toThrow(
      refused
    );
    expect(() => local.setRepresentation(type)).toThrow(refused);
    // A restore is a choice for the viewport too.
    expect(() => view.restore({ defaultRepresentation: type })).toThrow(
      refused
    );
    expect(() =>
      view.restore({ overrides: [{ target: organs, representation: type }] })
    ).toThrow(refused);
    // A batch with a refused choice changes nothing.
    expect(() =>
      batch(() => {
        view.configure({ editing: false });
        local.setRepresentation(type);
      })
    ).toThrow(refused);
    expect(view.editing).toBe(true);
    expect(view.snapshot()).toEqual(before);
    expect(view.inspect(organs)).toMatchObject({
      representation: 'Labelmap',
      visible: false,
      reason: 'representation',
    });

    // A planar viewport takes the same choices, and a 3D viewport 'Surface'.
    planar.configure({ defaultRepresentation: type });
    mask.display.forViewport(planarViewport).setRepresentation(type);
    expect(planar.inspect(organs).representation).toBe(type);
    view.configure({ defaultRepresentation: 'Surface' });
    local.setRepresentation('Surface');
    expect(view.inspect(organs).representation).toBe('Surface');
  }
);

it.each(['Labelmap', 'Contour'])(
  'skips a shared choice of %s in a 3D viewport, which falls to its own default and then the default of its type',
  (type) => {
    initializeDisplay({ defaultRepresentation: { volume3d: 'Surface' } });
    const threeD = pane('3d', { type: 'volume3d' });
    const view = context.forViewport(threeD);
    const planar = context.forViewport(pane('planar'));
    const mask = addMask();
    const asked = () => preferredRepresentation(threeD, getEntry(organs));
    expect(mask.display.setRepresentation(type)).toBe(true);
    expect(planar.inspect(organs).representation).toBe(type);
    // The default of its type.
    expect(view.inspect(organs).representation).toBe('Surface');
    expect(asked()).toBe('Surface');
    // Its own default.
    view.configure({ defaultRepresentation: 'source' });
    expect(view.inspect(organs)).toMatchObject({
      representation: 'Labelmap',
      visible: false,
      reason: 'representation',
    });
    expect(asked()).toBe(undefined);

    // The effective layout holds no choice the viewport skips, so it
    // restores there. A planar layout with that choice does not.
    const effective = view.snapshot('effective');
    const row = effective.overrides.find(
      ({ target }) => target.segmentationId === organs.segmentationId
    );
    expect(row).not.toHaveProperty('representation');
    expect(() => view.restore(effective)).not.toThrow();
    expect(view.inspect(organs).representation).toBe('Labelmap');
    expect(planar.snapshot('effective').overrides).toContainEqual(
      expect.objectContaining({ target: organs, representation: type })
    );
    expect(() => view.restore(planar.snapshot('effective'))).toThrow(
      'A 3D viewport shows segmentations only as surfaces, not as ' + type
    );
  }
);

it.each(['Labelmap', 'Contour'])(
  'draws the source type in a 3D viewport under a shared choice of %s without any default',
  (type) => {
    const view = context.forViewport(pane('3d', { type: 'volume3d' }));
    addMask();
    const surface = addMask(model, { representation: surfaceData() });
    expect(surface.display.setRepresentation(type)).toBe(true);
    // Surface data stays drawn: the shared choice is for planar viewports.
    expect(view.inspect(model)).toMatchObject({
      representation: 'Surface',
      visible: true,
    });
    segmentation.get(organs.segmentationId).display.setRepresentation(type);
    expect(view.inspect(organs)).toMatchObject({
      representation: 'Labelmap',
      visible: false,
      reason: 'representation',
    });
  }
);

it('draws surface data in a 3D viewport with or without an image and makes a labelmap or contour wait for Surface', () => {
  const image = pane('3d', { type: 'volume3d' });
  const empty = pane('empty3d', { type: 'volume3d', sets: [] });
  // A 3D viewport whose only display set is a surface it draws for a
  // segmentation, as a viewport without an image is once it draws one.
  const drawing = pane('drawing3d', { type: 'volume3d', sets: [] });
  drawing.getDisplaySets = (options) =>
    options?.includeSegmentations === false
      ? []
      : [{ displaySetId: 'model-1', options: { role: 'overlay' } }];
  addMask();
  addMask(outline, {
    representation: { type: 'Contour', data: { geometryIds: [] } },
  });
  addMask(model, { representation: surfaceData() });
  const waits = (representation) => ({
    representation,
    visible: false,
    wouldDraw: false,
    reason: 'representation',
  });
  const viewports = [image, empty, drawing];
  for (const viewport of viewports) {
    const view = context.forViewport(viewport);
    expect(view.inspect(model)).toMatchObject({
      representation: 'Surface',
      visible: true,
      wouldDraw: true,
    });
    expect(view.inspect(organs)).toMatchObject(waits('Labelmap'));
    expect(view.inspect(outline)).toMatchObject(waits('Contour'));
    // Nothing asks for a type, so nothing converts.
    for (const target of [organs, outline, model])
      expect(preferredRepresentation(viewport, getEntry(target))).toBe(
        undefined
      );
  }

  // Neither is drawn as such in 3D, with or without an image, also under a
  // shared choice of its type, which a 3D viewport skips. check() agrees.
  segmentation.get(organs.segmentationId).display.setRepresentation('Labelmap');
  segmentation.get(outline.segmentationId).display.setRepresentation('Contour');
  const segment = { segmentationId: 'organs', segmentIndex: 1 };
  for (const viewport of viewports) {
    const view = context.forViewport(viewport);
    expect(view.inspect(organs)).toMatchObject(waits('Labelmap'));
    expect(view.inspect(outline)).toMatchObject(waits('Contour'));
    expect(view.check('paint', segment)).toEqual({
      allowed: false,
      reason: 'representation',
    });
    // 'Surface' chosen for the viewport converts them with the add-on.
    view.configure({ defaultRepresentation: 'Surface' });
    withConversions(() => {
      for (const target of [organs, outline, model])
        expect(view.inspect(target)).toMatchObject({
          representation: 'Surface',
          visible: true,
        });
    });
  }
});

/** What a planar viewport, a 3D viewport and an empty 3D viewport resolve
 * for a labelmap, a contour and a surface segmentation. */
function resolveIn3D(defaultRepresentation) {
  resetDisplay();
  masks.resetState();
  if (defaultRepresentation) initializeDisplay({ defaultRepresentation });
  const viewports = {
    planar: pane('planar'),
    threeD: pane('3d', { type: 'volume3d' }),
    empty3D: pane('empty3d', { type: 'volume3d', sets: [] }),
  };
  addMask();
  addMask(outline, {
    representation: { type: 'Contour', data: { geometryIds: [] } },
  });
  addMask(model, { representation: surfaceData() });
  return Object.fromEntries(
    Object.entries(viewports).map(([name, viewport]) => {
      const view = context.forViewport(viewport);
      const row = (target) => {
        const { eligible, visible, representation, reason } =
          view.inspect(target);
        // The preference that mounting draws, and converts to when the data
        // lacks it. Undefined draws the source type, which converts
        // nothing.
        const mounts = preferredRepresentation(viewport, getEntry(target));
        return { eligible, visible, representation, reason, mounts };
      };
      const saved = view.snapshot();
      return [
        name,
        {
          organs: row(organs),
          outline: row(outline),
          model: row(model),
          ownDefault: saved.defaultRepresentation,
          overrides: saved.overrides ?? [],
        },
      ];
    })
  );
}

it.each(['Labelmap', 'Contour'])(
  'gives a 3D viewport under an application default of %s what it gives without one',
  (defaultRepresentation) => {
    const without = resolveIn3D();
    const inherited = resolveIn3D(defaultRepresentation);
    expect(inherited.threeD).toEqual(without.threeD);
    expect(inherited.empty3D).toEqual(without.empty3D);

    // The surface shows. Nothing asks for a labelmap or a conversion.
    expect(inherited.threeD.model).toMatchObject({
      representation: 'Surface',
      visible: true,
      mounts: undefined,
    });
    expect(inherited.threeD.organs).toMatchObject({
      representation: 'Labelmap',
      visible: false,
      reason: 'representation',
      mounts: undefined,
    });
    expect(inherited.threeD.outline).toMatchObject({
      representation: 'Contour',
      visible: false,
      reason: 'representation',
    });
    // A planar viewport still follows the application default.
    for (const target of ['organs', 'outline', 'model'])
      expect(inherited.planar[target]).toMatchObject({
        representation: defaultRepresentation,
        mounts: defaultRepresentation,
      });

    // The 3D viewport refuses that type as its own default.
    const threeD = context.forViewport(pane('3d-own', { type: 'volume3d' }));
    expect(() => threeD.configure({ defaultRepresentation })).toThrow(
      'A 3D viewport shows segmentations only as surfaces, not as ' +
        defaultRepresentation
    );
  }
);

it('keeps an application default of Surface in a 3D viewport', () => {
  const inherited = resolveIn3D('Surface');
  for (const target of ['organs', 'outline', 'model'])
    expect(inherited.threeD[target]).toMatchObject({
      representation: 'Surface',
      mounts: 'Surface',
    });
});

/** Run with a conversion add-on that can compute every representation. */
function withConversions(run) {
  const config = getConfig();
  setConfig({
    ...config,
    addons: { polySeg: { canComputeRequestedRepresentation: () => true } },
  });
  try {
    run();
  } finally {
    setConfig(config);
  }
}

it('takes an application default per viewport type as the application’s own choice', () => {
  initializeDisplay({
    defaultRepresentation: { planar: 'source', volume3d: 'Surface' },
  });
  const planar = pane('planar');
  const threeD = pane('3d', { type: 'volume3d' });
  const empty3D = pane('empty3d', { type: 'volume3d', sets: [] });
  const video = pane('video', { type: 'video' });
  addMask();
  addMask(outline, {
    representation: { type: 'Contour', data: { geometryIds: [] } },
  });
  addMask(model, { representation: surfaceData() });
  const targets = { organs, outline, model };
  const asked = (viewport) =>
    Object.fromEntries(
      Object.entries(targets).map(([name, target]) => [
        name,
        preferredRepresentation(viewport, getEntry(target)),
      ])
    );
  // 'source' for planar viewports, and no key for video: each draws the
  // type it was added with, and nothing converts.
  for (const viewport of [planar, video]) {
    const view = context.forViewport(viewport);
    expect(asked(viewport)).toEqual({
      organs: undefined,
      outline: undefined,
      model: undefined,
    });
    expect(view.inspect(organs).representation).toBe('Labelmap');
    expect(view.inspect(outline).representation).toBe('Contour');
  }
  // The 3D entry asks every 3D viewport, with or without an image, for a
  // surface, which converts a labelmap or contours.
  withConversions(() => {
    for (const viewport of [threeD, empty3D]) {
      const view = context.forViewport(viewport);
      expect(asked(viewport)).toEqual({
        organs: 'Surface',
        outline: 'Surface',
        model: 'Surface',
      });
      for (const target of Object.values(targets))
        expect(view.inspect(target)).toMatchObject({
          representation: 'Surface',
          visible: true,
        });
      // It is a default: the viewport's own and the mask's choices win.
      view.configure({ defaultRepresentation: 'source' });
      expect(view.inspect(organs)).toMatchObject({
        representation: 'Labelmap',
        visible: false,
        reason: 'representation',
      });
      expect(view.inspect(model)).toMatchObject({ visible: true });
      // Dropping the viewport's own default follows its type again.
      expect(view.resetDefaultRepresentation()).toBe(true);
      expect(view.inspect(organs).representation).toBe('Surface');
      expect(view.snapshot()).not.toHaveProperty('defaultRepresentation');
    }
  });
});

it.each(['Labelmap', 'Contour'])(
  'refuses %s as the application default of the 3D type and sets no default',
  (type) => {
    const refused =
      'A 3D viewport shows segmentations only as surfaces, not as ' + type;
    expect(() =>
      initializeDisplay({
        defaultRepresentation: { planar: 'Contour', volume3d: type },
      })
    ).toThrow(refused);
    expect(() =>
      init({ display: { defaultRepresentation: { volume3d: type } } })
    ).toThrow(refused);
    // Not even the planar value of the refused initialization applies.
    const planar = context.forViewport(pane('planar'));
    const threeD = context.forViewport(pane('3d', { type: 'volume3d' }));
    addMask();
    expect(planar.inspect(organs).representation).toBe('Labelmap');
    expect(threeD.inspect(organs)).toMatchObject({
      representation: 'Labelmap',
      visible: false,
      reason: 'representation',
    });
  }
);

it.each([
  ['Labelmap', { planar: 'Labelmap', video: 'Labelmap' }],
  ['Contour', { planar: 'Contour', video: 'Contour' }],
  ['Surface', { planar: 'Surface', volume3d: 'Surface', video: 'Surface' }],
  ['source', {}],
])(
  'gives a single application default of %s what the same value per viewport type gives, without Labelmap or Contour for 3D',
  (single, byType) => {
    expect(resolveIn3D(single)).toEqual(resolveIn3D(byType));
  }
);

it('refuses an unknown viewport type or value in the application default and keeps the built-in one', () => {
  const builtIn = context.forViewport(pane('before')).scope.get();
  for (const [value, message] of [
    [
      { planar: 'Labelmap', wholeSlide: 'Labelmap' },
      /Unknown viewport type wholeSlide/,
    ],
    [{ volume3D: 'Surface' }, /Unknown viewport type volume3D/],
    [{ planar: 'Mesh' }, /Unknown representation Mesh/],
    [{ planar: 'auto' }, /Unknown representation auto/],
    [{ planar: null }, /Expected a representation/],
    [['Labelmap'], /Expected a representation or one per viewport type/],
  ]) {
    expect(() =>
      initializeDisplay({
        scope: { default: {} },
        defaultRepresentation: value,
      })
    ).toThrow(message);
  }
  expect(() =>
    init({ display: { defaultRepresentation: { ecg: 'Contour' } } })
  ).toThrow(/Unknown viewport type ecg in defaultRepresentation/);
  const viewport = pane('after');
  const view = context.forViewport(viewport);
  expect(view.scope.get()).toEqual(builtIn);
  addMask();
  expect(view.inspect(organs).representation).toBe('Labelmap');
  // A viewport's own default is one value.
  expect(() =>
    view.configure({ defaultRepresentation: { planar: 'Contour' } })
  ).toThrow(/Expected a representation/);
  expect(view.snapshot()).not.toHaveProperty('defaultRepresentation');
});
