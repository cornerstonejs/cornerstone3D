import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { displaySetRegistry } from '@cornerstonejs/core';
import { annotation, context, destroy, init, segmentation } from '../src';
import { resetDisplay } from '../src/display';
import { initializeDisplay } from '../src/display/settings';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';

const organs = { segmentationId: 'organs' };
const perfusion = { segmentationId: 'perfusion' };
const model = { segmentationId: 'model' };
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

/** The display block the example passes to initDemo. */
function exampleDefaults() {
  const path = resolve(__dirname, '../examples/labelmapRendering/index.ts');
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  let options;
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(source) === 'initDemo'
    )
      options = node.arguments[0];
    else ts.forEachChild(node, visit);
  };
  visit(source);
  if (!options) throw new Error('No initDemo options in ' + path);
  return literal(options, source).tools.display;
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

it('keeps the defaults that the labelmapRendering example states equal to the built-in ones', () => {
  const stated = exampleDefaults();
  const { exclude, ...rules } = context.forViewport(pane('a')).scope.get();
  expect(exclude).toEqual([]);
  expect(stated).toEqual({ scope: rules, defaultRepresentation: 'auto' });
  resetDisplay();
  initializeDisplay(stated);
  expect(context.forViewport(pane('b')).scope.get()).toEqual({
    ...rules,
    exclude,
  });
});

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

  // An explicit 'auto' beats the application default. The automatic
  // selection uses the type given to addSegmentations.
  left.configure({ defaultRepresentation: 'auto' });
  expect(left.inspect(organs).representation).toBe('Labelmap');
  expect(right.inspect(organs).representation).toBe('Contour');
  left.configure({ editing: false, renderInactiveSegmentations: false });
  expect(left.snapshot().defaultRepresentation).toBe('auto');
  expect(left.inspect(organs).representation).toBe('Labelmap');
  mask.display.setRepresentation('Contour');
  expect(left.inspect(organs).representation).toBe('Contour');
  mask.display.resetRepresentation();

  // A viewport opened later inherits the application default.
  const late = context.forViewport(pane('late'));
  expect(late.inspect(organs).representation).toBe('Contour');
  expect(late.snapshot()).not.toHaveProperty('defaultRepresentation');
});

it('saves only the viewport’s own default and restores inherited and automatic choices apart', () => {
  initializeDisplay({ defaultRepresentation: 'Contour' });
  const left = context.forViewport(pane('left'));
  const right = context.forViewport(pane('right'));
  addMask();
  for (const saved of [left.snapshot(), left.snapshot('effective')])
    expect(JSON.parse(JSON.stringify(saved))).not.toHaveProperty(
      'defaultRepresentation'
    );

  left.configure({ defaultRepresentation: 'auto' });
  const saved = JSON.parse(JSON.stringify(left.snapshot()));
  const effective = JSON.parse(JSON.stringify(left.snapshot('effective')));
  expect(saved.defaultRepresentation).toBe('auto');
  expect(effective.defaultRepresentation).toBe('auto');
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

it('rejects invalid defaults and keeps auto out of item choices', () => {
  const builtIn = context.forViewport(pane('before')).scope.get();
  expect(() =>
    initializeDisplay({ scope: { default: {} }, defaultRepresentation: 'Mesh' })
  ).toThrow(/Unknown representation Mesh/);
  expect(() => initializeDisplay({ defaultRepresentation: null })).toThrow(
    /Expected a representation/
  );
  expect(() => init({ display: { defaultRepresentation: 'AUTO' } })).toThrow(
    /Unknown representation AUTO/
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
  expect(() => view.restore({ defaultRepresentation: 'AUTO' })).toThrow();
  expect(() => mask.display.setRepresentation('auto')).toThrow(
    /Unknown representation auto/
  );
  expect(() =>
    mask.display.forViewport(viewport).setRepresentation('auto')
  ).toThrow(/Unknown representation auto/);
  expect(() =>
    view.restore({ overrides: [{ target: organs, representation: 'auto' }] })
  ).toThrow(/Unknown representation auto/);
  expect(view.snapshot()).not.toHaveProperty('defaultRepresentation');
  expect(view.inspect(organs).representation).toBe('Labelmap');
});

it('opens a 3D viewport to a labelmap volume only for a choice made for that viewport or item', () => {
  initializeDisplay({ defaultRepresentation: 'Labelmap' });
  const threeD = pane('3d', { type: 'volume3d' });
  const view = context.forViewport(threeD);
  const planar = context.forViewport(pane('planar'));
  const mask = addMask();
  const refused = {
    representation: 'Labelmap',
    visible: false,
    reason: 'representation',
  };
  const shown = { representation: 'Labelmap', visible: true };
  expect(planar.inspect(organs)).toMatchObject(shown);
  expect(view.inspect(organs)).toMatchObject(refused);
  // The automatic selection never counts as the choice.
  view.configure({ defaultRepresentation: 'auto' });
  expect(view.inspect(organs)).toMatchObject(refused);
  view.configure({ defaultRepresentation: 'Labelmap' });
  expect(view.inspect(organs)).toMatchObject(shown);
  view.restore({});
  expect(view.inspect(organs)).toMatchObject(refused);
  mask.display.setRepresentation('Labelmap');
  expect(view.inspect(organs)).toMatchObject(shown);
  mask.display.resetRepresentation();
  const local = mask.display.forViewport(threeD);
  local.setRepresentation('Labelmap');
  expect(view.inspect(organs)).toMatchObject(shown);
  local.resetRepresentation();
  expect(view.inspect(organs)).toMatchObject(refused);
  view.configure({ defaultRepresentation: 'Contour' });
  expect(view.inspect(organs)).toMatchObject({
    representation: 'Contour',
    visible: false,
    reason: 'representation',
  });
  view.restore({});

  // The application default also applies to surface data in 3D, where it
  // is refused. The viewport keeps the surface with 'auto' or 'Surface'.
  addMask(model, { representation: surfaceData() });
  expect(view.inspect(model)).toMatchObject(refused);
  view.configure({ defaultRepresentation: 'auto' });
  expect(view.inspect(model)).toMatchObject({
    representation: 'Surface',
    visible: true,
  });
});
