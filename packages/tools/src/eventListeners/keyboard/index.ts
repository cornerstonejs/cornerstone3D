import keyDownListener, { clearKeys, getModifierKey } from './keyDownListener';

function enable(element: HTMLDivElement): void {
  disable(element);
  element.addEventListener('keydown', keyDownListener);
}

function disable(element: HTMLDivElement): void {
  element.removeEventListener('keydown', keyDownListener);
  clearKeys(element);
}

export default {
  enable,
  disable,
  getModifierKey,
};
