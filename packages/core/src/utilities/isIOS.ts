export default function isIOS(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  // Safari on iPad can report the desktop platform.
  return (
    /iPad|iPhone|iPod/.test(navigator.platform) ||
    (navigator.maxTouchPoints > 2 && /MacIntel/.test(navigator.platform))
  );
}
