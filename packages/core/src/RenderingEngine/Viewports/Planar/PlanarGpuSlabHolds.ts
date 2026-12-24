/**
 * How long the slab of a display set that draws a slab from the 3D texture
 * must rest before a slab that the CPU computes
 * (`rendering.planar.cpuSlab`) takes it back from the 3D texture: 1000 ms.
 * A slab handle moves the slab many times a second, so while it is dragged
 * over the threshold and back the 3D texture stays, and is mounted once.
 */
export const CPU_SLAB_RETURN_DELAY_MS = 1000;

/**
 * The display sets that keep the 3D texture of a slab while their slab
 * changes, each with the timer that lets the slab go back to the CPU once it
 * has not changed for CPU_SLAB_RETURN_DELAY_MS.
 */
class PlanarGpuSlabHolds {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  /** @param onRest - Called once the slab of a display set has rested. */
  constructor(private readonly onRest: (displaySetId: string) => void) {}

  /** How many display sets keep their 3D texture now. */
  get size(): number {
    return this.timers.size;
  }

  /** Whether a display set keeps its 3D texture. */
  has(displaySetId: string): boolean {
    return this.timers.has(displaySetId);
  }

  /** Keeps the 3D texture of a display set, from now on for the whole delay. */
  start(displaySetId: string): void {
    this.end(displaySetId);
    this.timers.set(
      displaySetId,
      setTimeout(() => {
        this.timers.delete(displaySetId);
        this.onRest(displaySetId);
      }, CPU_SLAB_RETURN_DELAY_MS)
    );
  }

  /** Stops the hold of the 3D texture of a display set, if any. */
  end(displaySetId: string): void {
    clearTimeout(this.timers.get(displaySetId));
    this.timers.delete(displaySetId);
  }

  /** Stops every hold, when the viewport is destroyed. */
  endAll(): void {
    this.timers.forEach((timer) => clearTimeout(timer));
    this.timers.clear();
  }
}

export default PlanarGpuSlabHolds;
