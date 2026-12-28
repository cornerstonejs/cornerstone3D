import {
  Enums,
  RenderingEngine,
  displaySetRegistry,
  eventTarget,
  utilities,
  volumeLoader,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  BrushTool,
  Enums as ToolEnums,
  ToolGroupManager,
  addTool,
  context,
  hotkeys,
  segmentation,
  utilities as toolUtilities,
  type LiveSegment,
  type Types as ToolTypes,
} from '@cornerstonejs/tools';
import {
  addButtonToToolbar,
  addCheckboxToToolbar,
  addDropdownToToolbar,
  addManipulationBindings,
  ctVoiRange,
  initDemo,
  loadDemoSeries,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import type { ModelInput, ModelResult } from './model';

setTitleAndDescription(
  'Edit segments from your application',
  'Apply a ball at the center of the axial view, run a model for two organs, and correct either with the brush. Every action is one step of Undo.'
);

const segmentationId = 'thorax';
const displaySetId = 'ct';
const LUNGS = 1;
const BONES = 2;
const NODULE = 3;

const history = utilities.HistoryMemo.DefaultHistoryMemo;
const content = document.getElementById('content');
const panes = document.createElement('div');
panes.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px';
const status = document.createElement('p');
status.id = 'status';
status.setAttribute('role', 'status');
const table = document.createElement('table');
content.append(panes, status, table);

let ct: Types.IImageVolume;
let viewport: PlanarViewport;

// What the toolbar has selected.
let selected = NODULE;
let operation: ToolTypes.SegmentOperation = 'add';
let overwriteMode: ToolTypes.OverwriteMode = 'all';
let preview = false;

/**
 * Ask for the segment at the moment of the edit. If somebody deletes it, the
 * object is refused, also when a new segment has the same number by then.
 */
function segmentAt(index: number): LiveSegment {
  const segment = segmentation.get(segmentationId)?.segment(index);
  if (!segment) throw new Error('This segment was deleted');
  return segment;
}

/** The voxels of a ball, as sorted pairs of a first voxel and the one after the last. */
function ballRuns(center: Types.Point3, radius: number) {
  const [width, height, depth] = ct.dimensions;
  const [dx, dy, dz] = ct.spacing;
  const [cx, cy, cz] = ct.imageData.worldToIndex(center);
  const runs: number[] = [];
  for (let z = 0; z < depth; z++) {
    for (let y = 0; y < height; y++) {
      const rest = radius ** 2 - ((z - cz) * dz) ** 2 - ((y - cy) * dy) ** 2;
      if (rest < 0) continue;
      const reach = Math.sqrt(rest) / dx;
      const start = Math.max(0, Math.ceil(cx - reach));
      const end = Math.min(width, Math.floor(cx + reach) + 1);
      const row = (z * height + y) * width;
      if (start < end) runs.push(row + start, row + end);
    }
  }
  return runs;
}

/** `add` and `remove` take a small region as runs. `set` needs the whole shape. */
function applyBall() {
  const runs = ballRuns(viewport.getViewReference().cameraFocalPoint, 15);
  const options = { viewport, overwriteMode, preview };
  if (operation !== 'set')
    return segmentation.modifySegment(
      segmentAt(selected),
      operation,
      { grid: ct, runs },
      options
    );
  const [width, height, depth] = ct.dimensions;
  const data = new Uint8Array(width * height * depth);
  for (let n = 0; n < runs.length; n += 2) data.fill(1, runs[n], runs[n + 1]);
  return segmentation.modifySegment(
    segmentAt(selected),
    'set',
    { grid: ct, data },
    options
  );
}

/** Name an image to edit only its slice. The other slices keep their shape. */
function clearSlice() {
  const [width, height] = ct.dimensions;
  return segmentation.modifySegment(
    segmentAt(selected),
    'set',
    {
      grid: { imageIds: [viewport.getCurrentImageId()] },
      data: new Uint8Array(width * height),
    },
    { viewport, preview }
  );
}

/**
 * A calculation gets a private mask of the segment and can ask for the voxels of
 * the others. This one marks the free voxels around the segment.
 */
function grow() {
  return segmentation.modifySegment(
    segmentAt(selected),
    'add',
    ({ mask, dimensions: [width, height] }, otherSegments) => {
      const taken = otherSegments();
      const rim = new Uint8Array(mask.length);
      const steps = [1, -1, width, -width, width * height, -width * height];
      for (let i = 0; i < mask.length; i++) {
        if (!mask[i]) continue;
        for (const step of steps)
          if (mask[i + step] === 0 && !taken[i + step]) rim[i + step] = 1;
      }
      return rim;
    },
    { viewport, preview }
  );
}

/** One run of the model in a worker. Undefined when the edit is cancelled. */
function runModel(signal: AbortSignal): Promise<ModelResult | undefined> {
  const worker = new Worker(new URL('./model.ts', import.meta.url), {
    type: 'module',
  });
  return new Promise<ModelResult | undefined>((resolve, reject) => {
    signal.addEventListener('abort', () => resolve(undefined), { once: true });
    worker.onmessage = ({ data }) => resolve(data);
    worker.onerror = ({ message }) => reject(new Error(message));
    const input: ModelInput = {
      voxels: ct.voxelManager.getCompleteScalarDataArray(),
      dimensions: ct.dimensions,
      spacing: ct.spacing,
    };
    worker.postMessage(input);
  }).finally(() => worker.terminate());
}

/**
 * Two organs of one result are one proposal, one decision and one step. The model
 * starts inside the call, so the library refuses its result when the mask
 * changes meanwhile. Escape and Cancel abort the signal.
 */
function predict() {
  let result: ReturnType<typeof runModel>;
  const organ =
    (name: keyof ModelResult): ToolTypes.SegmentCalculation =>
    async ({ signal }) =>
      (await (result ??= runModel(signal)))?.[name];
  return segmentation.modifySegments(
    [
      { target: segmentAt(LUNGS), operation: 'set', input: organ('lungs') },
      { target: segmentAt(BONES), operation: 'set', input: organ('bones') },
    ],
    { viewport, overwriteMode, preview: true }
  );
}

// Why the library refused the last edit.
const reasons: Record<string, string> = {
  locked: 'the segment is locked',
  changedWhileRunning: 'the mask changed while the model was running',
  maskPending: 'accept or reject your corrections first',
};
let refusal = '';
eventTarget.addEventListener(ToolEnums.Events.CHANGE_REFUSED, ((
  event: ToolTypes.EventTypes.ChangeRefusedEventType
) => {
  refusal = reasons[event.detail.reason] ?? event.detail.reason;
}) as EventListener);

/** False means refused, cancelled or nothing to change. Wrong input rejects. */
async function report(name: string, edit: () => boolean | Promise<boolean>) {
  refusal = '';
  status.textContent = name + ' …';
  try {
    const done = await edit();
    status.textContent = done
      ? name + ': done'
      : name + ': ' + (refusal ? 'refused, ' + refusal : 'nothing changed');
  } catch (error) {
    status.textContent = name + ': ' + (error as Error).message;
  }
}

function addControls() {
  addDropdownToToolbar({
    id: 'segment',
    labelText: 'Segment',
    options: {
      labels: ['Lungs', 'Bones', 'Nodule'],
      values: [LUNGS, BONES, NODULE],
      defaultValue: selected,
    },
    onSelectedValueChange: (value) => {
      selected = Number(value);
      // The brush paints this one too.
      segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, selected);
    },
  });
  addDropdownToToolbar({
    id: 'operation',
    labelText: 'Operation',
    options: { values: ['add', 'remove', 'set'], defaultValue: 'add' },
    onSelectedValueChange: (value) => {
      operation = value as ToolTypes.SegmentOperation;
    },
  });
  addDropdownToToolbar({
    id: 'overlap',
    labelText: 'Other segments',
    options: {
      values: ['all', 'visible', 'none'],
      labels: ['lose voxels', 'lose voxels if visible', 'keep their voxels'],
      defaultValue: 'all',
    },
    onSelectedValueChange: (value) => {
      overwriteMode = value as ToolTypes.OverwriteMode;
    },
  });
  addCheckboxToToolbar({
    id: 'preview',
    title: 'Preview first',
    checked: false,
    onChange: (checked) => {
      preview = checked;
    },
  });

  const button = (title: string, onClick: () => void) =>
    addButtonToToolbar({ title, onClick });
  const edit = (title: string, run: () => boolean | Promise<boolean>) =>
    button(title, () => report(title, run));

  edit('Apply ball', applyBall);
  edit('Clear slice', clearSlice);
  edit('Grow', grow);
  edit('Find lungs and bones', predict);
  button('Cancel', () => context.forViewport(viewport).cancel());
  // Ask for the preview on each click. Undo and Redo open another one.
  const accept = button('Accept', () =>
    segmentation.getPreview(viewport)?.accept()
  );
  const reject = button('Reject', () =>
    segmentation.getPreview(viewport)?.reject()
  );
  const undo = button('Undo', () => history.undo());
  const redo = button('Redo', () => history.redo());

  function refresh() {
    undo.disabled = !history.canUndo;
    redo.disabled = !history.canRedo;
    accept.disabled = reject.disabled = !segmentation.getPreview(viewport);
  }
  eventTarget.addEventListener(Enums.Events.UNDO_STATE_CHANGED, refresh);
  context.forViewport(viewport).subscribe(refresh);
  refresh();
}

/** Each control changes one row, as one step. */
function drawTable() {
  const volumes = new Map<number, HTMLOutputElement>();
  const rows = segmentation.state.getSegmentation(segmentationId)?.segments;
  table.replaceChildren(
    ...Object.values(rows ?? {}).map(({ segmentIndex, color }) => {
      const segment = segmentAt(segmentIndex);
      const target = { segmentationId, segmentIndex };
      const row = document.createElement('tr');
      const cell = (...items: (Node | string)[]) =>
        row.insertCell().append(...items);
      const input = (
        type: string,
        value: string,
        save: (v: string) => void
      ) => {
        const field = document.createElement('input');
        field.type = type;
        field.value = value;
        field.onchange = () => save(field.value);
        cell(field);
      };
      const action = (title: string, onclick: () => void) => {
        const element = document.createElement('button');
        element.textContent = title;
        element.onclick = onclick;
        cell(element);
      };
      const hex = (color ?? segment.display.getColor())
        .slice(0, 3)
        .map((value) => value.toString(16).padStart(2, '0'));
      input('color', '#' + hex.join(''), (value) => {
        const [r, g, b] = value
          .match(/\w\w/g)
          .map((part) => parseInt(part, 16));
        segmentation.updateSegment(target, { color: [r, g, b] });
      });
      input('text', segment.label, (label) =>
        segmentation.updateSegment(target, { label })
      );
      action(segment.isLocked ? 'Unlock' : 'Lock', () =>
        segment.isLocked ? segment.unlock() : segment.lock()
      );
      action('Clear', () =>
        segmentation.helpers.clearSegmentValue(segmentationId, segmentIndex)
      );
      action('Delete', () =>
        segmentation.removeSegment(segmentationId, segmentIndex)
      );
      const volume = document.createElement('output');
      volumes.set(segmentIndex, volume);
      cell(volume);
      return row;
    })
  );
  measure(volumes);
}

/** Reads the stored voxels in a worker, so the numbers leave a preview out. */
async function measure(volumes: Map<number, HTMLOutputElement>) {
  const statistics = (await toolUtilities.segmentation.getStatistics({
    segmentationId,
    segmentIndices: [...volumes.keys()],
    mode: 'individual',
  })) as Record<number, ToolTypes.NamedStatistics>;
  for (const [index, output] of volumes) {
    const cubicMm = Number(statistics?.[index]?.volume?.value ?? 0);
    output.textContent = (cubicMm / 1000).toFixed(1) + ' ml';
  }
}

async function run() {
  await initDemo();
  addTool(BrushTool);
  const toolGroup = ToolGroupManager.createToolGroup('edit');
  addManipulationBindings(toolGroup);
  toolGroup.addTool(BrushTool.toolName, {
    activeStrategy: 'FILL_INSIDE_CIRCLE',
  });
  toolGroup.setToolActive(BrushTool.toolName, {
    bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
  });
  // Undo, Redo, Enter to accept and Escape to cancel, for the focused view.
  hotkeys.bind(content);

  const imageIds = await loadDemoSeries({
    StudyInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463',
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
  });
  ct = await volumeLoader.createAndCacheVolume(displaySetId, { imageIds });
  displaySetRegistry.add(displaySetId, { imageIds, volumeId: ct.volumeId });

  const engine = new RenderingEngine('edit');
  const { AXIAL, CORONAL } = Enums.OrientationAxis;
  [viewport] = await Promise.all(
    [AXIAL, CORONAL].map(async (orientation) => {
      const element = document.createElement('div');
      element.style.cssText = 'width:min(480px,92vw);aspect-ratio:1';
      element.oncontextmenu = (event) => event.preventDefault();
      panes.append(element);
      engine.enableElement({
        viewportId: orientation,
        element,
        type: Enums.ViewportType.PLANAR,
      });
      toolGroup.addViewport(orientation, engine.id);
      const pane = engine.getViewport<PlanarViewport>(orientation);
      await pane.setDisplaySets({ displaySetId, options: { orientation } });
      pane.setDisplaySetAppearance(displaySetId, { voiRange: ctVoiRange });
      return pane;
    })
  );

  // The rows of a file or a template take no step of Undo.
  const mask = volumeLoader.createAndCacheDerivedLabelmapVolume(ct.volumeId, {
    volumeId: 'thorax-mask',
  });
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: {
        [LUNGS]: { label: 'Lungs', color: [90, 170, 255] },
        [BONES]: { label: 'Bones', color: [255, 200, 90] },
        [NODULE]: { label: 'Nodule', color: [255, 70, 90] },
      },
      activeSegmentIndex: selected,
      representation: {
        type: ToolEnums.SegmentationRepresentations.Labelmap,
        data: { volumeId: mask.volumeId },
      },
    },
  ]);

  // The model reads every voxel, so wait until the CT is complete.
  status.textContent = 'Loading the CT …';
  await new Promise((resolve) => ct.load(resolve));
  status.textContent = ct.loadStatus.loaded
    ? 'Ready'
    : 'Some images of the CT did not load';

  addControls();
  // The first event comes once for each edit, when it is stored. The second tells
  // about names, colors, locks and rows. One action can send both, or several.
  let waiting = 0;
  const redraw = () => {
    // These are the volumes from before the edit.
    table.querySelectorAll('output').forEach((old) => old.replaceChildren());
    cancelAnimationFrame(waiting);
    waiting = requestAnimationFrame(drawTable);
  };
  const { SEGMENTATION_DATA_MODIFIED, SEGMENTATION_MODIFIED } =
    ToolEnums.Events;
  eventTarget.addEventListener(SEGMENTATION_DATA_MODIFIED, redraw);
  eventTarget.addEventListener(SEGMENTATION_MODIFIED, redraw);
  drawTable();
}

run();
