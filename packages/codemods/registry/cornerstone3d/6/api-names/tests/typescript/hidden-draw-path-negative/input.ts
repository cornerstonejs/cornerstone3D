import { loadVolume } from './volumes';

interface Pane {
  ensureVolume(): Promise<boolean>;
  getCurrentMode(): string;
}

export async function show(pane: Pane) {
  await loadVolume();
  await pane.ensureVolume();

  return pane.getCurrentMode() === 'volume';
}

export function utilitiesOfTheApplication(utilities: {
  getViewportContentMode: () => string;
}) {
  return utilities.getViewportContentMode();
}
