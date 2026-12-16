import createElement, { type configElement } from './createElement';
import addLabelToToolbar from './addLabelToToolbar';

interface configCheckbox extends configElement {
  id?: string;
  title: string;
  checked?: boolean;
  container?: HTMLElement;
  onChange: (checked: boolean) => void;
  label?: configElement;
}

let nextCheckboxId = 0;

export default function addCheckboxToToolbar(config: configCheckbox): void {
  const container = config.container ?? document.getElementById('demo-toolbar');
  const label = addLabelToToolbar({
    merge: config.label,
    title: config.title,
    container,
  });
  const input = createElement({
    merge: config,
    container,
    tag: 'input',
    attr: { type: 'checkbox', name: config.title },
    event: {
      change: (event: Event) =>
        config.onChange?.((event.currentTarget as HTMLInputElement).checked),
    },
  }) as HTMLInputElement;

  // checked="false" still selects a checkbox. Set the DOM property instead.
  input.defaultChecked = config.checked ?? false;
  input.id = config.id || input.id || `example-checkbox-${++nextCheckboxId}`;
  label.htmlFor = input.id;
  if (config.id) label.id = `${config.id}-label`;
}
