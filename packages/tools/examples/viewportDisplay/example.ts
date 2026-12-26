import { context } from '@cornerstonejs/tools';
import {
  Enums as Core,
  RenderingEngine,
  eventTarget,
  imageLoader,
  init,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  BrushTool,
  Enums,
  LengthTool,
  ToolGroupManager,
  addTool,
  batch,
  display,
  setReadOnly,
  hotkeys,
  init as initTools,
  segmentation,
  utilities as toolUtilities,
} from '@cornerstonejs/tools';
import { createStudy } from './createStudy';

const lesion = { segmentationId: 'lesion', segmentIndex: 1 };
const history = utilities.HistoryMemo.DefaultHistoryMemo;

/** Two independent panes, one source, one labelmap. No server or DICOM data required. */
export async function mountExample(
  root: HTMLElement,
  renderBackend?: Types.EffectiveRenderBackend
) {
  init();
  // These are the built-in defaults. An app can omit them or set them once at startup.
  // Cornerstone also checks the frame of reference automatically.
  initTools({
    display: {
      scope: {
        annotation: { displaySet: 'same', dimensionGroup: 'same' },
        segmentation: { dimensionGroup: 'same' },
      },
      defaultRepresentation: 'source',
    },
  });
  const study = createStudy();
  const { displaySetId, imageIds } = study;
  const engine = new RenderingEngine('compare');
  const unbind = hotkeys.bind(root);
  const unsubscribe: Array<() => void> = [];
  let active = 'left';
  const current = () => engine.getViewport<PlanarViewport>(active);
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
    const select = () => {
      active = id;
      update();
    };
    element.onfocus = element.onmousedown = element.ontouchstart = select;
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
        renderBackend,
        orientation: Core.OrientationAxis.AXIAL,
        textureMode: '3d',
      },
    });
    viewport.setDisplaySetAppearance(displaySetId, {
      voiRange: { lower: 0, upper: 255 },
    });
    viewport.setViewState({ dimensionGroupNumber });
    viewport.render();

    const view = context.forViewport(viewport);
    const input = get<HTMLInputElement>(id + '-group');
    const output = get<HTMLOutputElement>(id + '-value');
    const eye = get(id + '-eye');
    const count = get(id + '-count');
    input.oninput = () => {
      viewport.setViewState({ dimensionGroupNumber: input.valueAsNumber });
      viewport.render();
    };
    eye.onclick = () => {
      const mask = segmentation.get(lesion.segmentationId);
      const segment = mask.segment(lesion.segmentIndex);
      const shown = view.inspect(lesion)?.eye;
      segment.display.forViewport(viewport).setVisible(!shown);
    };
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
    unsubscribe.push(view.subscribe(refresh));
    refresh();
    return view;
  }

  const left = await makePane('left', 10);
  const right = await makePane('right', 20);
  const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  // Both panes match the scope, and each draws the mask frames of its own
  // dimension group. With 'source', they use the Labelmap supplied here.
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
    batch(() => {
      const rule = share.checked
        ? { displaySet: 'same' as const }
        : { displaySet: 'same' as const, dimensionGroup: 'same' as const };
      for (const view of [left, right])
        view.scope.configure({ annotation: rule });
    });
  const lock = get('lock');
  const readOnly = get<HTMLInputElement>('read-only');
  lock.onclick = () => {
    const item = segmentation
      .get(lesion.segmentationId)
      ?.segment(lesion.segmentIndex);
    if (item?.isLocked) item.unlock();
    else item?.lock();
  };
  readOnly.onchange = () => setReadOnly(lesion, readOnly.checked);
  // Undo opens a new session in the original phase. Resolve its handle on
  // every click so a previous decision cannot act on a different mask.
  get('accept').onclick = () => segmentation.getPreview(current())?.accept();
  get('reject').onclick = () => segmentation.getPreview(current())?.reject();
  get('undo').onclick = () => history.undo();
  get('redo').onclick = () => history.redo();
  function update() {
    const item = context.forViewport(current()).inspect(lesion);
    if (!item) return;
    lock.textContent = item.locked ? 'Unlock segment' : 'Lock segment';
    lock.disabled = readOnly.checked = item.readOnly;
    get('undo').disabled = !history.canUndo;
    get('redo').disabled = !history.canRedo;
    const preview = segmentation.getPreview(current());
    get('accept').disabled = !preview || item.readOnly || item.locked;
    get('reject').disabled = !preview;
    get('status').textContent = item.readOnly
      ? 'Segment is read-only'
      : item.locked
        ? 'Segment is locked'
        : !!preview
          ? 'Preview pending'
          : 'Ready';
  }
  unsubscribe.push(left.subscribe(update), right.subscribe(update));
  eventTarget.addEventListener(Enums.Events.UNDO_STATE_CHANGED, update);
  update();
  const resize = new ResizeObserver(() => engine.resize(true, true));
  resize.observe(root);
  return {
    left,
    right,
    rightViewport: engine.getViewport<PlanarViewport>('right'),
    dispose() {
      unbind();
      unsubscribe.forEach((stop) => stop());
      resize.disconnect();
      eventTarget.removeEventListener(Enums.Events.UNDO_STATE_CHANGED, update);
      engine.destroy();
      ToolGroupManager.destroyToolGroup(tools.id);
      study.dispose();
    },
  };
}
