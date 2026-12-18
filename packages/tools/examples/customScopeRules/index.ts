import type { PlanarViewport } from '@cornerstonejs/core';
import { Enums, RenderingEngine, eventTarget } from '@cornerstonejs/core';
import type { Types as ToolTypes } from '@cornerstonejs/tools';
import {
  Enums as ToolEnums,
  LengthTool,
  ToolGroupManager,
  addTool,
  annotation,
  context,
  display,
} from '@cornerstonejs/tools';
import {
  addButtonToToolbar,
  addCheckboxToToolbar,
  addDropdownToToolbar,
  addSliderToToolbar,
  initDemo,
  setTitleAndDescription,
} from '../../../../utils/demo/helpers';
import { createStudy } from '../viewportDisplay/createStudy';

// Tell TypeScript the setting type of each application key.
declare module '@cornerstonejs/tools' {
  interface SourceScopeKeys {
    cardiacPhase: 'same';
    groupWindow: number;
  }
  interface RecordScopeKeys {
    reader: string;
  }
}

setTitleAndDescription(
  'Custom scope rules',
  "Draw lengths on the left viewport, which stays on dimension group 10, as Alice or as Bob. Choose the rule of the right viewport: the same group, the same cardiac phase, or within two groups. Move the right viewport to another group, keep only Alice's lengths, or remove the rules."
);

const content = document.getElementById('content');
const viewportGrid = document.createElement('div');
viewportGrid.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px';
content.append(viewportGrid);

function addViewportElement(id: string) {
  const panel = document.createElement('div');
  const caption = document.createElement('p');
  const element = document.createElement('div');
  caption.id = id + '-caption';
  element.id = id + '-viewport';
  element.style.cssText = 'width:384px;height:384px';
  element.oncontextmenu = (event) => event.preventDefault();
  panel.append(caption, element);
  viewportGrid.append(panel);
  return { caption, element };
}

const leftPanel = addViewportElement('left');
const rightPanel = addViewportElement('right');
const rulesInForce = document.createElement('p');
const status = document.createElement('ul');
rulesInForce.id = 'right-rules';
status.id = 'right-status';
content.append(rulesInForce, status);

/** Registers the three application rules. Returns one function that removes them. */
function addRules() {
  // A "same" rule. Cornerstone computes the value for the length and for
  // the viewport, and shows the length when both are defined and equal.
  // In this synthetic study, groups 1 to 8 stand for systole.
  const removePhase = display.addScopeKey(
    'cardiacPhase',
    ({ dimensionGroupNumber }) => {
      if (dimensionGroupNumber == null) return undefined;
      return dimensionGroupNumber <= 8 ? 'systole' : 'diastole';
    }
  );

  // A comparator. The application compares the two places itself, with a
  // setting that each viewport chooses: how many groups apart.
  const removeWindow = display.addScopeKey('groupWindow', {
    validate: (width) =>
      typeof width === 'number' && Number.isInteger(width) && width >= 0,
    matches: ({ reference, target }, width: number) => {
      const drawnAt = reference.dimensionGroupNumber;
      const shownAt = target.dimensionGroupNumber;
      if (drawnAt == null || shownAt == null) return false;
      return Math.abs(drawnAt - shownAt) <= width;
    },
  });

  // A record condition. It tests the stored length, not where it was drawn.
  const removeReader = display.addScopeKey('reader', {
    annotation: (length, name: string) => length.data.reader === name,
  });

  return () => {
    removeReader();
    removeWindow();
    removePhase();
  };
}

// A source rule replaces the whole annotation rule of the viewport, so each
// one keeps the display set check and says how dimension groups compare.
const sourceRules = {
  group: { displaySet: 'same', dimensionGroup: 'same' },
  phase: { displaySet: 'same', cardiacPhase: 'same' },
  window: { displaySet: 'same', groupWindow: 2 },
} as const;

async function run() {
  // These are the built-in defaults. An app can omit them or set them once at startup.
  // Cornerstone also checks the frame of reference automatically.
  // The rule menu changes the annotation rule of the right viewport only:
  // "Same group" is the rule stated here, and removing the rules returns the
  // right viewport to this block.
  await initDemo({
    tools: {
      display: {
        scope: {
          annotation: { displaySet: 'same', dimensionGroup: 'same' },
          segmentation: { dimensionGroup: 'same' },
        },
        defaultRepresentation: 'source',
      },
    },
  });

  const { displaySetId, dispose } = createStudy();
  const renderingEngine = new RenderingEngine('customScopeRules');
  const toolGroup = ToolGroupManager.createToolGroup('lengths');
  addTool(LengthTool);
  toolGroup.addTool(LengthTool.toolName);
  toolGroup.setToolActive(LengthTool.toolName, {
    bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
  });

  async function showStudy(
    viewportId: string,
    element: HTMLDivElement,
    dimensionGroupNumber: number
  ) {
    renderingEngine.enableElement({
      viewportId,
      type: Enums.ViewportType.PLANAR,
      element,
    });
    toolGroup.addViewport(viewportId, renderingEngine.id);
    const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);
    await viewport.setDisplaySets({
      displaySetId,
      options: { orientation: Enums.OrientationAxis.AXIAL },
    });
    viewport.setDisplaySetAppearance(displaySetId, {
      voiRange: { lower: 0, upper: 255 },
    });
    viewport.setViewState({ dimensionGroupNumber });
    viewport.render();
    return viewport;
  }

  await showStudy('left', leftPanel.element, 10);
  const rightViewport = await showStudy('right', rightPanel.element, 12);
  const right = context.forViewport(rightViewport);
  leftPanel.caption.textContent = 'Left viewport · group 10 · built-in rule';

  // Register a key before a viewport names it or a saved layout restores it.
  let removeRules = addRules();

  // Tag each new length with the person drawing it. The reader rule reads it.
  const readerSelect = addDropdownToToolbar({
    id: 'reader',
    labelText: 'Drawing as',
    options: {
      values: ['alice', 'bob'],
      labels: ['Alice', 'Bob'],
      defaultValue: 'alice',
    },
  });
  eventTarget.addEventListener(
    ToolEnums.Events.ANNOTATION_COMPLETED,
    (event: ToolTypes.EventTypes.AnnotationCompletedEventType) => {
      const { annotationUID } = event.detail.annotation;
      const reader = readerSelect.value;
      annotation.state.updateAnnotationData(annotationUID, { reader });
    }
  );

  const ruleSelect = addDropdownToToolbar({
    id: 'right-rule',
    labelText: 'Right viewport',
    options: {
      values: ['group', 'phase', 'window'],
      labels: ['Same group', 'Same cardiac phase', 'Within 2 groups'],
      defaultValue: 'group',
    },
    onSelectedValueChange: (rule) => {
      right.scope.configure({
        annotation: sourceRules[rule as keyof typeof sourceRules],
      });
    },
  });

  addCheckboxToToolbar({
    id: 'only-alice',
    title: 'Only Alice',
    onChange: (only) => {
      // null clears this condition and keeps any other.
      right.scope.configure({ where: { reader: only ? 'alice' : null } });
    },
  });
  const onlyAlice = document.getElementById('only-alice') as HTMLInputElement;

  const toggleButton = addButtonToToolbar({
    id: 'toggle-rules',
    title: 'Remove the rules',
    onClick: () => {
      if (removeRules) {
        // A viewport that still names a removed key shows nothing for that
        // rule, so return the right viewport to its initial scope first.
        right.scope.reset();
        removeRules();
        removeRules = undefined;
        ruleSelect.value = 'group';
        onlyAlice.checked = false;
      } else {
        removeRules = addRules();
      }
      toggleButton.textContent = removeRules
        ? 'Remove the rules'
        : 'Add the rules';
      ruleSelect.disabled = onlyAlice.disabled = !removeRules;
    },
  });

  addSliderToToolbar({
    id: 'right-group',
    title: 'Right group',
    range: [1, 20],
    defaultValue: 12,
    onSelectedValueChange: (value) => {
      rightViewport.setViewState({ dimensionGroupNumber: Number(value) });
      rightViewport.render();
    },
  });

  // Each stored length, and whether the right viewport shows it.
  function refresh() {
    const group = rightViewport.getViewState().dimensionGroupNumber;
    rightPanel.caption.textContent = `Right viewport · group ${group}`;
    const rules = right.scope.get();
    rulesInForce.textContent =
      'Right viewport rules: annotation ' +
      JSON.stringify(rules.annotation) +
      ', where ' +
      JSON.stringify(rules.where ?? {});
    const lines = display.list('annotation').map(({ target }) => {
      const length = annotation.state.getAnnotation(target.annotationUID);
      const row = right.inspect(target);
      const reader = String(length.data.reader ?? 'nobody');
      const drawnAt = length.metadata.dimensionGroupNumber;
      const name = `Length by ${reader} at group ${drawnAt}`;
      if (row.wouldDraw) return `${name}: shown`;
      if (row.reason === 'scope')
        return `${name}: not shown, ${row.scopeKey} rule`;
      return `${name}: not shown, ${row.reason}`;
    });
    status.replaceChildren(
      ...lines.map((line) => {
        const item = document.createElement('li');
        item.textContent = line;
        return item;
      })
    );
  }
  // The right viewport skips edits of lengths that it does not show, and this
  // list names every length, so it also follows the stored data.
  right.subscribe(refresh);
  display.subscribe(refresh);
  refresh();

  window.addEventListener('pagehide', dispose, { once: true });
}

run();
