import * as tools from '@cornerstonejs/tools';
const dispose = tools.hotkeys.bind(content);
viewer.addEventListener('keydown', event => {
  if (event.key === 'Escape') tools.cancelActiveManipulations(viewport.element);
  if (event.key === 'p') pause();
});
dispose();
