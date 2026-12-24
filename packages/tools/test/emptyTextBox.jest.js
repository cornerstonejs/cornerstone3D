import { CobbAngleTool, context, LengthTool } from '../src';
import { openTextBoxScene, shapes } from './textBoxScene';

let scene;
let lines;
let place;
afterEach(() => scene.close());

async function open(Tool, configuration) {
  lines = ['the text'];
  scene = await openTextBoxScene(Tool, {
    getTextLines: () => lines,
    ...configuration,
  });
  const { topLeft, bottomRight } =
    scene.record.data.handles.textBox.worldBoundingBox;
  const [left, top] = scene.viewport.worldToCanvas(topLeft);
  const [right, bottom] = scene.viewport.worldToCanvas(bottomRight);
  place = [(left + right) / 2, (top + bottom) / 2];
}

/** An arrow shows its label, the other tools what the application returns. */
async function show(text) {
  lines = text;
  scene.record.data.label = text?.[0];
  await scene.render();
}

const texts = () =>
  [...scene.element.querySelectorAll('text')].map((node) => node.textContent);
const nodes = () => scene.element.querySelectorAll('svg *').length;
/** What the pointer takes in the middle of the first text. */
function grab() {
  const { record, tool, element } = scene;
  return tool.getHandleNearImagePoint(element, record, place, 6);
}

describe.each([...shapes.keys()].map((Tool) => [Tool.toolName, Tool]))(
  'the text box of %s',
  (_name, Tool) => {
    it('is gone without a text, and comes back at its place', async () => {
      await open(Tool);
      const { textBox } = scene.record.data.handles;
      const drawn = nodes();
      expect(grab()).toBe(textBox);

      for (const empty of [[], undefined, ['']]) {
        await show(empty);
        expect(texts().join('')).not.toContain('the text');
        // The group, its background and text, and the dashed line
        expect(drawn - nodes()).toBeGreaterThanOrEqual(4);
        expect(grab()).toBeUndefined();

        await show(['the text']);
        expect(nodes()).toBe(drawn);
        expect(grab()).toBe(textBox);
        expect(textBox.worldPosition).toEqual([1, 13, 0]);
      }
    });
  }
);

it('cannot be taken in the viewport whose style hides it', async () => {
  await open(LengthTool);
  const { textBox } = scene.record.data.handles;
  const pane = context.forViewport(scene.viewport);

  pane.setDefaultStyle(
    { toolName: LengthTool.toolName },
    { textBoxVisibility: false }
  );
  await scene.render();
  expect(texts()).toEqual([]);
  expect(grab()).toBeUndefined();

  pane.resetStyles();
  await scene.render();
  expect(grab()).toBe(textBox);
  expect(textBox.worldPosition).toEqual([1, 13, 0]);
});

it('keeps the arc labels of a Cobb angle without its main text', async () => {
  await open(CobbAngleTool, { showArcLines: true });
  expect(texts()).toHaveLength(3);

  await show([]);
  expect(texts()).toHaveLength(2);
  expect(texts().every((text) => text.endsWith('\u00b0'))).toBe(true);
});
