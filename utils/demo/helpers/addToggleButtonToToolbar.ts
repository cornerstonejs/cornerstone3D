export default function addToggleButtonToToolbar({
  id,
  title,
  container,
  onClick,
  defaultToggle = false,
}: {
  id?: string;
  title: string;
  container?: HTMLElement;
  onClick: (toggle: boolean) => void;
  defaultToggle?: boolean;
}) {
  const button = document.createElement('button');

  const toggleOnBackgroundColor = '#fcfba9';
  const toggleOffBackgroundColor = '#ffffff';

  let toggle = !!defaultToggle;

  function setBackgroundColor() {
    button.style.backgroundColor = toggle
      ? toggleOnBackgroundColor
      : toggleOffBackgroundColor;
  }

  setBackgroundColor();

  if (id) button.id = id;
  button.setAttribute('aria-pressed', String(toggle));
  button.innerHTML = title;
  button.onclick = () => {
    toggle = !toggle;
    button.setAttribute('aria-pressed', String(toggle));
    setBackgroundColor();
    onClick.call(button, toggle);
  };

  container = container ?? document.getElementById('demo-toolbar');
  container.append(button);

  return button;
}
