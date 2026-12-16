import { hotkeys } from '@cornerstonejs/tools';
hotkeys.bind(viewer, { Escape: 'cancel' });
viewer.addEventListener('keydown', event => {
  if (event.key === 'x') app.cancelActiveManipulations();
});
