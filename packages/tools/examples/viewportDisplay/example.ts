import {
  Enums as Core,
  RenderingEngine,
  eventTarget,
  imageLoader,
  init,
  utilities,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  BrushTool,
  Enums,
  LengthTool,
  ToolGroupManager,
  addTool,
  display,
  init as initTools,
  segmentation,
  utilities as toolUtilities,
} from '@cornerstonejs/tools';
import { createStudy } from './createStudy';

const lesion = { segmentationId: 'lesion', segmentIndex: 1 };
const history = utilities.HistoryMemo.DefaultHistoryMemo;

/** Two independent panes, one source, one labelmap. No server or DICOM data required. */
export async function mountExample(root: HTMLElement) {
  init();
  initTools();
  const study = createStudy();
  const { displaySetId, imageIds } = study;
  const engine = new RenderingEngine('compare');
  const tools = ToolGroupManager.createToolGroup('read');
  for (const tool of [LengthTool, BrushTool]) addTool(tool);
  tools.addTool(LengthTool.toolName);
  tools.addTool(BrushTool.toolName, {
    activeStrategy: 'FILL_INSIDE_CIRCLE',
    preview: { enabled: true },
  });
  const get = <T extends HTMLElement = HTMLButtonElement>(id: string) =>
    root.querySelector<T>('[data-id="' + id + '"]');
  const measure = get('length');
  const brush = get('brush');
  function draw(length: boolean) {
    tools.setToolPassive(length ? BrushTool.toolName : LengthTool.toolName);
    tools.setToolActive(length ? LengthTool.toolName : BrushTool.toolName, {
      bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
    });
    measure.setAttribute('aria-pressed', String(length));
    brush.setAttribute('aria-pressed', String(!length));
  }
  measure.onclick = () => draw(true);
  brush.onclick = () => draw(false);
  draw(true);
  toolUtilities.segmentation.setBrushSizeForToolGroup(tools.id, 3);

  async function makePane(id: string, dimensionGroupNumber: number) {
    const element = get<HTMLDivElement>(id);
    engine.enableElement({
      viewportId: id,
      type: Core.ViewportType.PLANAR,
      element,
      defaultOptions: { orientation: Core.OrientationAxis.AXIAL },
    });
    tools.addViewport(id, engine.id);
    const viewport = engine.getViewport<PlanarViewport>(id);
    await viewport.setDisplaySets({
      displaySetId,
      options: {
        role: 'source',
        renderBackend: Core.RenderBackends.GPU,
        orientation: Core.OrientationAxis.AXIAL,
        sliceFirst: false,
      },
    });
    viewport.setDisplaySetAppearance(displaySetId, {
      voiRange: { lower: 0, upper: 255 },
    });
    viewport.setViewState({ dimensionGroupNumber });
    viewport.render();

    const view = display.forViewport(viewport);
    const input = get<HTMLInputElement>(id + '-group');
    const output = get<HTMLOutputElement>(id + '-value');
    const eye = get(id + '-eye');
    const count = get(id + '-count');
    input.oninput = () => {
      viewport.setViewState({ dimensionGroupNumber: input.valueAsNumber });
      viewport.render();
    };
    eye.onclick = () => view.setVisible(lesion, !view.inspect(lesion)?.eye);
    const refresh = () => {
      const group = String(viewport.getViewReference().dimensionGroupNumber);
      input.value = group;
      output.value = group.padStart(2, '0');
      const shown = view.inspect(lesion)?.eye;
      eye.textContent = shown ? 'Hide mask' : 'Show mask';
      count.textContent = String(
        view
          .list()
          .filter((item) => item.target.annotationUID && item.wouldDraw).length
      );
    };
    view.subscribe(refresh);
    refresh();
    return view;
  }

  const left = await makePane('left', 10);
  const right = await makePane('right', 20);
  const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  segmentation.addSegmentations([
    {
      segmentationId: lesion.segmentationId,
      segments: { 1: { label: 'Lesion', color: [38, 219, 180] } },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: frames.map((f) => f.imageId),
          referencedImageIds: imageIds,
        },
      },
    },
  ]);

  const share = get<HTMLInputElement>('share');
  share.onchange = () =>
    display.update({
      scope: { measurement: share.checked ? ['displaySet'] : null },
    });
  const lock = get('lock');
  const readOnly = get<HTMLInputElement>('read-only');
  lock.onclick = () => display.setLocked(lesion, !left.inspect(lesion).locked);
  readOnly.onchange = () => display.setReadOnly(lesion, readOnly.checked);
  get('accept').onclick = () => left.preview.accept();
  get('reject').onclick = () => left.preview.reject();
  get('undo').onclick = () => history.undo();
  get('redo').onclick = () => history.redo();
  function update() {
    const item = left.inspect(lesion);
    if (!item) return;
    lock.textContent = item.locked ? 'Unlock segment' : 'Lock segment';
    lock.disabled = readOnly.checked = item.readOnly;
    get('undo').disabled = !history.canUndo;
    get('redo').disabled = !history.canRedo;
    get('accept').disabled =
      !left.preview.pending || item.readOnly || item.locked;
    get('reject').disabled = !left.preview.pending;
    get('status').textContent = item.readOnly
      ? 'Segment is read-only'
      : item.locked
        ? 'Segment is locked'
        : left.preview.pending
          ? 'Preview pending'
          : 'Ready';
  }
  left.subscribe(update);
  eventTarget.addEventListener(Enums.Events.UNDO_STATE_CHANGED, update);
  update();
  const resize = new ResizeObserver(() => engine.resize(true, true));
  resize.observe(root);
  return {
    left,
    right,
    dispose() {
      resize.disconnect();
      eventTarget.removeEventListener(Enums.Events.UNDO_STATE_CHANGED, update);
      engine.destroy();
      ToolGroupManager.destroyToolGroup(tools.id);
      study.dispose();
    },
  };
}
