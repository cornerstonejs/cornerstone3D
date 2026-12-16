/** A control or the IME owns its keystrokes, even inside an enabled element. */
export function isShortcutEvent(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.getModifierState?.('AltGraph')
  )
    return false;
  return !event
    .composedPath()
    .some(
      (node) =>
        node instanceof HTMLElement &&
        (node.isContentEditable ||
          node.matches(
            'input,textarea,select,option,button,a[href],summary,[role="textbox"],[role="combobox"],[role="listbox"],[role="menu"],[role="menuitem"],[role="slider"],[role="spinbutton"],[role="checkbox"],[role="switch"],[role="button"],[role="radio"],[role="tab"],[role="tree"],[role="grid"],[role="link"],[role="searchbox"],[role="dialog"],[role="menuitemcheckbox"],[role="menuitemradio"]'
          ))
    );
}
