export type PlanarDrawHoldsHost = {
  /** Whether `render` draws at once, on the CPU canvas. */
  drawsOnOwnCanvas(): boolean;
  /** Whether a `setDisplaySets` removes the old display sets and mounts now. */
  isCommittingMounts(): boolean;
  setNeedsRender(): void;
  render(): void;
};

/**
 * Holds the draws of a planar viewport while its display sets change, so that
 * no frame shows half of a change, and draws once when the hold ends and a
 * draw was asked for meanwhile. There are two kinds:
 * - `hold`, for a remount or the mount of a layer, stops every draw;
 * - `startMount`, for a `setDisplaySets`, stops the draws of a CPU path only,
 *   which draws at once. A GPU path draws in the next frame of the engine.
 */
class PlanarDrawHolds {
  /** How many remounts, layers and tools hold every draw. */
  private holds = 0;
  /** Set when a draw was asked for while `holds` stopped it. */
  private drawIsDue = false;
  /**
   * The newest mount, which holds the CPU draws. Only the newest mount holds
   * them: a mount that a newer one replaced neither holds nor releases them.
   */
  private newestMount?: object;
  /** Set when a CPU draw was asked for while a mount held it. */
  private cpuDrawIsDue = false;

  constructor(private readonly host: PlanarDrawHoldsHost) {}

  /** Whether every draw is held now. Asks for no draw. */
  get holdsEveryDraw(): boolean {
    return this.holds > 0;
  }

  /**
   * Holds every draw.
   *
   * @returns A function that ends the hold. The last hold to end draws once
   * when a draw was asked for meanwhile.
   */
  hold(): () => void {
    let holds = true;

    this.holds += 1;

    return () => {
      if (holds) {
        holds = false;
        this.release();
      }
    };
  }

  /**
   * Whether every draw is held. A draw asked for meanwhile is marked and done
   * when the hold ends.
   */
  defersDraw(): boolean {
    if (!this.defersFrame()) {
      return false;
    }

    this.host.setNeedsRender();

    return true;
  }

  /**
   * Whether every draw is held, for a frame that the rendering engine draws on
   * its own. The viewport draws by itself when the hold ends.
   */
  defersFrame(): boolean {
    if (!this.holds) {
      return false;
    }

    this.drawIsDue = true;

    return true;
  }

  /** Holds the CPU draws for a mount, from its start until `endMount`. */
  startMount(mount: object): void {
    this.newestMount = mount;
  }

  /**
   * Whether a mount holds the draw of a CPU path: the newest mount, and the
   * commit that runs, which a newer mount does not stop. A draw asked for
   * meanwhile is marked and done once when both have ended.
   */
  defersCpuDraw(): boolean {
    if (!this.holdsCpuDraws() || !this.host.drawsOnOwnCanvas()) {
      return false;
    }

    this.cpuDrawIsDue = true;
    this.host.setNeedsRender();

    return true;
  }

  /**
   * Ends the CPU draw hold of a mount, when that mount still
   * holds it, and draws once when a draw was asked for meanwhile and neither
   * a newer mount nor a commit holds the draw. A mount that a newer one
   * replaced ends without a change. The mount of a commit calls this after
   * its commit, so the draw comes when the last hold ends.
   */
  endMount(mount: object): void {
    if (this.newestMount === mount) {
      this.newestMount = undefined;
    }

    if (this.holdsCpuDraws() || !this.cpuDrawIsDue) {
      return;
    }

    this.cpuDrawIsDue = false;
    this.host.render();
  }

  private holdsCpuDraws(): boolean {
    return this.newestMount !== undefined || this.host.isCommittingMounts();
  }

  private release(): void {
    this.holds -= 1;

    if (this.holds || !this.drawIsDue) {
      return;
    }

    this.drawIsDue = false;
    this.host.render();
  }
}

export default PlanarDrawHolds;
