import { context, type Types } from '@cornerstonejs/tools';

type Reading = { name: string };
type Pane = Reading & { view: Types.ViewportDisplay };
type Other = { view: { update(value: unknown): void } };
class Service {
  private views = new Map<string, Pane>();
  private unrelated = new Map<string, Other>();
  sync(key: string, pane: Pane, other: Other, ctl: Types.ViewportDisplay) {
    this.views.get(key)?.view.update({ collections: null });
    for (const item of this.views.values()) item.view.setVisible(target, false);
    ctl.set(options);
    pane.view.update({});
    this.unrelated.get(key)?.view.update({});
    other.view.update({});
    for (const item of this.unrelated.values()) item.view.update({});
  }
}
const settings: Types.DisplaySettings = { representation: null };
const snapshot: Types.DisplaySnapshot = { overrides: [] };
const pane = context.forViewport(viewport);
pane.configure({
  overrides: [],
  styles: {},
  collections: { A: 'hidden' },
  scope: { measurement: [] },
  drawTo: null,
  activeSegmentationId: null,
});
pane.configure({ activeSegmentationId: undefined });
pane.restore(snapshot);
const custom = { representation: null };
custom.view.update({ drawTo: null });
pane.configure({ scope: { exclude: [{ segmentationId: 'liver' }] } });
pane.restore({ scope: { exclude: [{ segmentationId: 'liver' }] } });
