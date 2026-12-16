/** A control or the IME owns its keystrokes, even inside an enabled element. */
export function isShortcutEvent(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.getModifierState?.('AltGraph')
  )
    return false;
  for (const node of event.composedPath()) {
    if (!(node instanceof HTMLElement)) continue;
    // A dialog or grid can host the viewer. Only controls within the
    // focused viewport can claim the keystroke before it reaches the viewer.
    if (node.dataset?.viewportUid) break;
    if (
      node.isContentEditable ||
      node.matches(
        'input,textarea,select,option,button,a[href],summary,[role="textbox"],[role="combobox"],[role="listbox"],[role="menu"],[role="menuitem"],[role="slider"],[role="spinbutton"],[role="checkbox"],[role="switch"],[role="button"],[role="radio"],[role="tab"],[role="tree"],[role="grid"],[role="link"],[role="searchbox"],[role="dialog"],[role="menuitemcheckbox"],[role="menuitemradio"]'
      )
    )
      return false;
  }
  return true;
}
