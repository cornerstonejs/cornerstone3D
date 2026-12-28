import type { PlanarDataBinding } from './PlanarMountedData';
import type { PlanarDisplaySetAppearance } from './PlanarViewportTypes';

export type PlanarSlabAppearance = Pick<
  PlanarDisplaySetAppearance,
  'slabThickness' | 'blendMode'
>;

/**
 * The slab that a mounted binding goes on drawing while its display set waits
 * for a remount to the render mode of a new slab. The binding so does no work
 * for a slab that is about to move.
 */
class PlanarWithheldSlabs {
  private readonly slabByBinding = new WeakMap<
    PlanarDataBinding,
    PlanarSlabAppearance
  >();

  /** Whether a binding draws another slab than the stored one. */
  has(binding: PlanarDataBinding): boolean {
    return this.slabByBinding.has(binding);
  }

  /** The slab that a binding draws in place of the stored one. */
  get(binding: PlanarDataBinding): PlanarSlabAppearance | undefined {
    return this.slabByBinding.get(binding);
  }

  /**
   * Keeps the slab that a binding draws, through any number of changes of the
   * stored one, until `release`.
   *
   * @param appearance - The appearance that the binding draws.
   * @returns The slab that it goes on drawing.
   */
  withhold(
    binding: PlanarDataBinding,
    appearance: PlanarDisplaySetAppearance | undefined
  ): PlanarSlabAppearance {
    const slab = this.slabByBinding.get(binding) ?? {
      slabThickness: appearance?.slabThickness,
      blendMode: appearance?.blendMode,
    };

    this.slabByBinding.set(binding, slab);

    return slab;
  }

  /**
   * Lets a binding draw the stored slab again.
   *
   * @returns Whether it drew another one.
   */
  release(binding: PlanarDataBinding): boolean {
    return this.slabByBinding.delete(binding);
  }
}

export default PlanarWithheldSlabs;
