import { Events } from '../../../enums';
import eventTarget from '../../../eventTarget';
import { coreLog } from '../../../utilities/logger';
import triggerEvent from '../../../utilities/triggerEvent';

const log = coreLog.getLogger('RenderingEngine', 'PlanarViewport');

/** Tells of render paths that threw, each failure once. */
class PlanarRenderPathErrors {
  // Last reported render-path error message per display set; a successful
  // render clears the entry so a genuine repeat failure after recovery is
  // reported again.
  private readonly lastMessageByDisplaySetId = new Map<string, string>();

  constructor(
    private readonly viewportId: string,
    private readonly renderingEngineId: string
  ) {}

  /**
   * Emits the RENDER_PATH_ERROR degradation signal (and logs) for a render
   * path that threw while mounting or rendering. Repeated identical failures
   * for a display set are reported once so a per-frame render error does not
   * flood the event bus; a successful render of that display set clears the
   * record, so a genuine failure after a recovery is reported again.
   * Applications listen for this to offer a backend switch.
   */
  report(error: unknown, displaySetId: string): void {
    const message = error instanceof Error ? error.message : String(error);

    if (this.lastMessageByDisplaySetId.get(displaySetId) === message) {
      return;
    }

    this.lastMessageByDisplaySetId.set(displaySetId, message);
    log.error('[PlanarViewport] Render path error', displaySetId, error);
    triggerEvent(eventTarget, Events.RENDER_PATH_ERROR, {
      renderingEngineId: this.renderingEngineId,
      viewportId: this.viewportId,
      displaySetId,
      error,
    });
  }

  /** Forgets the last failure of a display set that drew or is gone. */
  clear(displaySetId: string): void {
    this.lastMessageByDisplaySetId.delete(displaySetId);
  }
}

export default PlanarRenderPathErrors;
