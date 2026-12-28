import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'vitest';
import { server } from 'vitest/browser';
import {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  init,
  metaData,
  RenderingEngine,
  type Types,
} from '@cornerstonejs/core';
import * as tools from '@cornerstonejs/tools';
import { registerOrientedSeries } from './harness';
import { drag, fingers } from './harness/browserInput';
import { GREY_STEPS, registerGreyStepsVideo } from './harness/greyStepsVideo';
import {
  importMicroscopyViewer,
  loadMicroscopyViewer,
  registerSlide,
} from './harness/slide';
import { wait } from './harness/wait';

// The two magnify tools show what is under the pointer in a planar viewport of
// their own. That can show the images and the volumes of a planar viewport. For
// a slide, a video, an ECG and a 3D view it has nothing to show: the tools do
// nothing there. `MagnifyTool` threw at the press, and `AdvancedMagnifyTool`
// put an empty glass on the pane and left a rejection that nobody handled.

const { ViewportType } = Enums;
const {
  AdvancedMagnifyTool,
  LengthTool,
  MagnifyTool,
  ToolGroupManager,
  Enums: ToolEnums,
} = tools;
const ECG = 'ecg:record';
const LOUPES = '.magnifyTool, .advancedMagnifyTool';

let engine: RenderingEngine;
let element: HTMLDivElement;
let removals: (() => void)[];
let problems: string[];

const onProblem = (event: ErrorEvent | PromiseRejectionEvent) => {
  problems.push(
    String('reason' in event ? event.reason?.message : event.message)
  );
  event.preventDefault();
};

function ecgProvider(type: string, imageId: string) {
  if (type !== 'ecgModule' || imageId !== ECG) {
    return;
  }

  return {
    numberOfWaveformChannels: 1,
    numberOfWaveformSamples: 1000,
    samplingFrequency: 500,
    waveformBitsAllocated: 16,
    waveformSampleInterpretation: 'SS',
    multiplexGroupLabel: 'ECG',
    channelDefinitionSequence: [
      { channelSourceSequence: { codeMeaning: 'I' } },
    ],
    waveformData: {
      retrieveBulkData: async () => [
        Int16Array.from({ length: 1000 }, (_, index) =>
          Math.round(800 * Math.sin(index / 20))
        ),
      ],
    },
  };
}

function registerSeries() {
  const series = registerOrientedSeries({
    name: 'data',
    dimensions: [32, 32, 8],
    value: (column) => column * 8,
  });

  removals.push(series.unregister);
}

/** What each kind of viewport shows, under the id `data`. */
const DATA: Record<string, [Enums.ViewportType, () => void]> = {
  'a slide': [
    ViewportType.WHOLE_SLIDE,
    () => registerSlide('data', [25, 90, 160, 230]),
  ],
  'a video': [
    ViewportType.VIDEO,
    () => {
      removals.push(registerGreyStepsVideo().unregister);
      displaySetRegistry.add('data', { imageId: GREY_STEPS.imageId });
    },
  ],
  'an ECG': [
    ViewportType.ECG,
    () => displaySetRegistry.add('data', { imageId: ECG }),
  ],
  'a 3D view': [ViewportType.VOLUME_3D, registerSeries],
};

beforeAll(loadMicroscopyViewer, 60000);

beforeEach(() => {
  problems = [];
  removals = [];
  window.addEventListener('error', onProblem);
  window.addEventListener('unhandledrejection', onProblem);
  init({ peerImport: importMicroscopyViewer });
  tools.init();
  [AdvancedMagnifyTool, LengthTool, MagnifyTool].forEach((tool) =>
    tools.addTool(tool)
  );
  metaData.addProvider(ecgProvider, 20000);
  engine = new RenderingEngine('engine');
  element = document.createElement('div');
  element.style.width = '400px';
  element.style.height = '300px';
  document.body.appendChild(element);
});

afterEach(() => {
  engine.destroy();
  tools.destroy();
  cache.purgeCache();
  removals.forEach((remove) => remove());
  metaData.removeProvider(ecgProvider);
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  element.remove();
  window.removeEventListener('error', onProblem);
  window.removeEventListener('unhandledrejection', onProblem);
});

async function open(type: Enums.ViewportType, register: () => void) {
  register();
  engine.enableElement({ viewportId: 'pane', type, element });

  const viewport = engine.getViewport('pane') as Types.IViewport;

  await viewport.setDisplaySets({ displaySetId: 'data' });
  await wait(100);

  return viewport;
}

function activate(tool: { toolName: string }) {
  const group = ToolGroupManager.createToolGroup('group');

  group.addTool(tool.toolName);
  group.addTool(LengthTool.toolName);
  group.setToolPassive(LengthTool.toolName);
  group.setToolActive(tool.toolName, {
    bindings: [
      { mouseButton: ToolEnums.MouseBindings.Primary },
      { numTouchPoints: 1 },
    ],
  });
  group.addViewport('pane', 'engine');
}

/** The most loupes that the pane had at a time, from now on. */
function countLoupes() {
  let most = 0;
  const observer = new MutationObserver(() => {
    most = Math.max(most, element.querySelectorAll(LOUPES).length);
  });

  observer.observe(element, { childList: true, subtree: true });
  removals.push(() => observer.disconnect());

  return () => most;
}

const TOOLS = [
  ['MagnifyTool', MagnifyTool],
  ['AdvancedMagnifyTool', AdvancedMagnifyTool],
] as const;
/** The gestures that the browser makes as a person does, in Chromium. */
const PRESSES: [string, () => Promise<void>][] = [
  ['mouse', () => drag(element, [150, 100], [220, 140])],
  [
    'finger',
    () =>
      fingers(element, [
        [
          [150, 100],
          [220, 140],
        ],
      ]),
  ],
];

describe.runIf(server.browser === 'chromium').each(TOOLS)('%s', (_, tool) => {
  describe.each(Object.entries(DATA))('on %s', (__, [type, register]) => {
    test.each(PRESSES)('does nothing with the %s', async (___, press) => {
      const viewport = await open(type, register);
      const view = JSON.stringify(viewport.getViewState());
      const mostLoupes = countLoupes();

      activate(tool);
      await press();
      await wait(300);

      expect(problems).toEqual([]);
      expect(mostLoupes()).toBe(0);
      expect(engine.getViewports()).toHaveLength(1);
      expect(tools.annotation.state.getAllAnnotations()).toEqual([]);
      if (type !== ViewportType.VIDEO) {
        expect(JSON.stringify(viewport.getViewState())).toBe(view);
      }
    });
  });

  test.each(PRESSES)(
    'still magnifies a planar viewport with the %s',
    async (___, press) => {
      await open(ViewportType.PLANAR, registerSeries);

      const mostLoupes = countLoupes();

      activate(tool);
      await press();
      await wait(300);
      expect(problems).toEqual([]);
      expect(mostLoupes()).toBe(1);
    }
  );
});
