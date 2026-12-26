import VoxelStatistics from '../../enums/VoxelStatistics';
import {
  boxAverageReductionFactors,
  deriveBoxAverageGrid,
} from '../../utilities/voxelGrid';
import type { ViewportFidelityCause } from '../../types/ViewportFidelity';
import {
  gpuSettingsForShare,
  gpuTextureBytesPerVoxel,
  gridLimitsOfGpuSettings,
} from '../../utilities/gpuSettingsPresets';
import { getGpuMemoryTotal } from '../../utilities/gpuMemoryLedger';
import { volumeTextureStore } from '../../cache/volumeTextureStore';
import { getVolumeTextureDataType } from '../../cache/volumeDataType';
import cache from '../../cache/cache';
import { getLossyDownsampling } from '../../init';
import { FULL_RESOLUTION_TEXTURE_SET } from '../../cache/classes/ImageVolume';
import type { GpuSettings } from '../../utilities/gpuSettingsPresets';
import type { vtkStreamingOpenGLTexture } from '../../cache/classes/ImageVolume';
import type {
  IDynamicImageVolume,
  IImageVolume,
  Point3,
  VoxelGrid,
  VoxelStatistic,
} from '../../types';

/**
 * What one texture of a strategy is for.
 *
 * A strategy that draws one texture states one binding of the role `base`. A
 * strategy that draws a coarse texture to decide which fine textures to read
 * states the coarse one as `base` and the fine ones as `refinement`, and the
 * render decides what to do with each.
 */
export type StrategyBindingRole = 'base' | 'refinement';

/** One texture that a strategy offers, and what that texture is for. */
export type StrategyBinding = {
  texture: vtkStreamingOpenGLTexture;
  grid: VoxelGrid;
  statistic: VoxelStatistic;
  role: StrategyBindingRole;
};

/**
 * How a render gets its voxels.
 *
 * The strategy is the unit that a render path works with, and the name of a
 * texture set derives from it. A render component defines the strategies that
 * it can use, and a strategy says what to bind and how to keep those bindings
 * current.
 *
 * A strategy need not be backed by a texture. "Full resolution over the whole
 * region" is the default intent, and a device that cannot hold that texture may
 * still hold the data in the voxel manager. Such a strategy is ready, its
 * bindings are empty, and the render reads the composite instead.
 *
 * A render may also choose no strategy at all, which binds no texture. A CPU
 * render does that for its lossless pass.
 *
 * A strategy instance belongs to one render path, which belongs to one
 * viewport.
 */
export interface IVolumeRenderStrategy {
  /** The name of the strategy. The names of its texture sets derive from it. */
  readonly name: string;
  /** The volume that this strategy draws. */
  readonly volume: IImageVolume;
  /**
   * Why the grid of this strategy is coarser than the volume, for the fidelity
   * state. Undefined for a full-resolution strategy.
   */
  readonly reductionCause?: ViewportFidelityCause;
  /** Whether this strategy can draw now. */
  isReady(): boolean;
  /** The textures to bind, in order. An empty list is legal and binds nothing. */
  bindings(): StrategyBinding[];
  /** Takes what this strategy needs to draw. */
  activate(): void;
  /** Gives back what this strategy holds. */
  deactivate(): void;
  /**
   * Brings what this strategy holds up to date. A strategy that holds an
   * element that moves re-points that element here.
   */
  update(): void;
}

/**
 * Why a provider runs.
 *
 * A provider runs when the render path adds its actor, and it runs again when
 * something changes that could change the answer. The core states two reasons:
 *
 * - `loaded` — the data of the volume finished loading, so a strategy that
 *   could not draw before may now be worth building;
 * - `memory` — the GPU settings preset, the lossy downsampling or the texture
 *   budget changed, so a strategy may need to be rebuilt or replaced by a
 *   cheaper one.
 *
 * A render component may state a reason of its own, and the type admits one.
 */
export type VolumeStrategyProvisionReason =
  | 'initial'
  | 'loaded'
  | 'memory'
  // eslint-disable-next-line @typescript-eslint/ban-types
  | (string & {});

/** What a render component tells a provider when it provisions. */
export type VolumeStrategyProvisionContext = {
  /** The volume to draw. */
  volume: IImageVolume;
  /** The GPU settings that apply, undefined when final downsampling is off. */
  gpuSettings?: GpuSettings;
  /** The viewport that draws. */
  viewportId?: string;
  renderingEngineId?: string;
  /** Why this provision runs. */
  reason?: VolumeStrategyProvisionReason;
  /**
   * The dimension group of a dynamic volume that the viewport shows as its
   * own, from 1. Undefined: the viewport shows the dimension group of the
   * volume, which the full-resolution texture of the volume holds.
   */
  dimensionGroupNumber?: number;
};

/**
 * Builds the strategies that a render component can use.
 *
 * This never runs on the frame path. It derives the voxels that a strategy
 * needs and it allocates the texture sets, which are the two expensive steps.
 *
 * It runs when the render path adds its actor, and it runs again whenever
 * something could change the answer: the data finished loading, or the memory
 * changed. `reason` says which. A provider must therefore be safe to run more
 * than once. A texture set that the store already holds comes back as it is, so
 * a second run of the same provider allocates nothing.
 *
 * A new render type defines its own provider, and that is how a new render type
 * defines new texture sets. The provider below is the default one.
 *
 * The textures that this builds hold no data yet. The loader fills the voxel
 * managers as the data arrives, the volume marks the affected textures, and
 * each render refills the marked slices — which is what the code already does.
 */
export type VolumeStrategyProvider = (
  context: VolumeStrategyProvisionContext
) => IVolumeRenderStrategy[];

/** What a render path tells the function that selects a strategy. */
export type SelectVolumeStrategyContext = {
  /** The strategies to choose among, in the order that the provider built them. */
  strategies: IVolumeRenderStrategy[];
  /** The strategy of the previous render. */
  previous?: IVolumeRenderStrategy;
  /** The volume that the render path draws. */
  volume: IImageVolume;
  /** The viewport that draws. */
  viewportId?: string;
  renderingEngineId?: string;
};

/**
 * Chooses the strategy of one render.
 *
 * This runs on the frame path, and it cannot fail. The provider already built
 * every strategy, so this function chooses among them and never allocates.
 * There is no refusal to answer, and nothing to repeat.
 *
 * The phase of a render is not a field here. A phased render is tightly bound
 * to how that render draws, so the render component that implements phases adds
 * the fields that its own function reads. A reader therefore takes the fields
 * that it needs by name, and does not assume that this record holds nothing
 * else.
 *
 * @returns the strategy, or `undefined` to bind no texture at all
 */
export type SelectVolumeStrategy = (
  context: SelectVolumeStrategyContext
) => IVolumeRenderStrategy | undefined;

/**
 * A strategy that draws one full-extent texture set.
 *
 * The full-resolution strategy and the reduced-resolution strategy differ only
 * in the grid that they state, so one class serves both.
 */
class FullExtentTextureStrategy implements IVolumeRenderStrategy {
  public readonly name: string;
  public readonly volume: IImageVolume;
  public readonly reductionCause?: ViewportFidelityCause;

  private readonly grid: VoxelGrid;
  private readonly statistic: VoxelStatistic;
  private active = false;
  /** The set that the claim of this strategy holds. */
  private claimedSet: unknown;

  constructor({
    name,
    volume,
    grid,
    statistic = VoxelStatistics.Average,
    reductionCause,
  }: {
    name: string;
    volume: IImageVolume;
    grid: VoxelGrid;
    statistic?: VoxelStatistic;
    reductionCause?: ViewportFidelityCause;
  }) {
    this.name = name;
    this.volume = volume;
    this.grid = grid;
    this.statistic = statistic;
    this.reductionCause = reductionCause;
  }

  public isReady(): boolean {
    return Boolean(this.volume.getTextureSet(this.name));
  }

  public bindings(): StrategyBinding[] {
    const member = this.volume.getTextureSet(this.name)?.members()[0];

    if (!member) {
      return [];
    }

    return [
      {
        texture: member.texture,
        grid: member.grid,
        statistic: member.statistic,
        role: 'base',
      },
    ];
  }

  public activate(): void {
    const set = this.volume.getTextureSet(this.name);

    // The store can evict the set and a provision can rebuild it. The claim
    // went with the old set, so an active strategy claims the new one.
    if (this.active && this.claimedSet === set) {
      return;
    }

    this.claimedSet =
      set && this.volume.claimTextureSet(this.name) ? set : undefined;
    this.active = true;
  }

  public deactivate(): void {
    if (!this.active) {
      return;
    }

    if (
      this.claimedSet &&
      this.claimedSet === this.volume.getTextureSet(this.name)
    ) {
      this.volume.releaseTextureSet(this.name);
    }

    this.claimedSet = undefined;
    this.active = false;
  }

  public update(): void {
    // The volume marks the slices that new data changed, and the texture
    // refills them at the next render. Only the claim can need renewal.
    if (this.active) {
      this.activate();
    }
  }
}

/** The number of components of one voxel of this volume. */
function componentsOf(volume: IImageVolume): number {
  return volume.voxelManager?.numberOfComponents || 1;
}

/**
 * The number of bytes of one voxel of the GPU texture of this volume, in the
 * format that vtk.js uploads (see `gpuTextureBytesPerVoxel`).
 */
function bytesPerVoxelOf(volume: IImageVolume): number {
  return gpuTextureBytesPerVoxel(
    getVolumeTextureDataType(volume),
    componentsOf(volume)
  );
}

/**
 * The name of the set that holds a reduction by these factors.
 *
 * The name derives from the strategy, so a second viewport that chooses the
 * same strategy finds the same textures instead of building them again.
 *
 * Each factor is rounded to 4 decimals, for example `reduced-1x1x1.2031`. A
 * factor is `N / M` for a source edge N and a reduced edge M < N, so two factors
 * of one axis differ by more than `1 / M`. Two different reductions of one
 * volume therefore keep different names while every reduced edge is at most
 * 10000 voxels.
 */
export function reducedStrategyName(
  factors: Point3,
  statistic: VoxelStatistic = VoxelStatistics.Average
): string {
  const rounded = factors.map((factor) => Number(factor.toFixed(4)));

  return `reduced-${rounded.join('x')}/full-extent/${statistic}`;
}

/**
 * The reduction factors of the full-extent texture of a volume under some GPU
 * settings. Every factor is 1 when final downsampling is off, because the
 * volume then gets its full-resolution texture whatever its size.
 *
 * A dynamic (4D) volume and a volume of more than one component also get
 * factors of 1, because the reduced fill does not support them yet (see
 * VRS-I-13 and VRS-I-14).
 *
 * The default provider builds the full-resolution strategy when every factor
 * is 1, and the reduced strategy with these factors otherwise. A caller that
 * must know whether a volume draws reduced, before any texture exists, reads
 * the same answer here.
 *
 * Under `auto`, the memory limit is a budget of the page, and the volume gets
 * its fair share of it (see {@link fairShares}). This reads the record of the
 * device and runs no probe.
 *
 * @param volume - the volume to draw
 * @param gpuSettings - the GPU settings that apply
 * @returns the box size on each axis of the voxel grid
 */
export function volumeTextureReductionFactors(
  volume: IImageVolume,
  gpuSettings: GpuSettings | undefined
): Point3 {
  if (!gpuSettings || !getLossyDownsampling().final) {
    return [1, 1, 1];
  }

  return gpuSettingsReductionFactors(volume, gpuSettings);
}

/**
 * The reduction factors that some GPU settings give the full-extent texture
 * of a volume, whether final downsampling is on or not: the factors that
 * `volumeTextureReductionFactors` gives once an application turns it on. A
 * dynamic volume and a volume of more than one component get factors of 1.
 *
 * @param volume - the volume to draw
 * @param gpuSettings - the GPU settings that apply
 * @returns the box size on each axis of the voxel grid
 */
export function gpuSettingsReductionFactors(
  volume: IImageVolume,
  gpuSettings: GpuSettings
): Point3 {
  if (volume.isDynamicVolume?.() || componentsOf(volume) > 1) {
    return [1, 1, 1];
  }

  const bytesPerVoxel = bytesPerVoxelOf(volume);
  const limits = gridLimitsOfGpuSettings(
    gpuSettingsForVolume(volume, gpuSettings),
    bytesPerVoxel
  );

  return boxAverageReductionFactors(volume.voxelGrid.dimensions, limits);
}

/**
 * False for a dynamic (4D) volume and a volume of more than one component,
 * which the reduced fill does not support yet.
 */
function isReducible(volume: IImageVolume): boolean {
  return !volume.isDynamicVolume?.() && componentsOf(volume) <= 1;
}

/** The GPU bytes of the full-resolution texture of a volume. */
function fullTextureBytesOf(volume: IImageVolume): number {
  const [x, y, z] = volume.voxelGrid.dimensions;

  return x * y * z * bytesPerVoxelOf(volume);
}

/**
 * Divides a memory budget among display sets, so that each display set that
 * fits a fair share gets all that it needs, and only the large ones are
 * reduced.
 *
 * Each pass gives its full need to each display set whose need is at most
 * `budget / count` of the display sets still open, and takes those needs out
 * of the budget. The passes repeat until no more display sets fit. The display
 * sets that remain share the rest of the budget equally. The repeat never
 * gives a display set less than one pass does.
 *
 * @param needs - the bytes that each display set needs at full resolution
 * @param budget - the bytes to divide
 * @returns the bytes of each display set, in the order of `needs`
 */
export function fairShares(needs: readonly number[], budget: number): number[] {
  const shares = new Array<number>(needs.length);
  let remaining = Math.max(budget, 0);
  let open = needs.map((_need, index) => index);
  let fitted = true;

  while (open.length && fitted) {
    const share = remaining / open.length;

    fitted = false;
    open = open.filter((index) => {
      if (needs[index] > share) {
        return true;
      }

      shares[index] = needs[index];
      remaining -= needs[index];
      fitted = true;

      return false;
    });
  }

  open.forEach((index) => (shares[index] = remaining / open.length));

  return shares;
}

/**
 * The texture memory of a volume under `auto`: its fair share of the limit.
 *
 * The display sets are the volumes whose texture set a viewport holds, and
 * this volume. The budget is the limit less the GPU bytes of the page that are
 * not textures of a display set: the canvases, the contexts and the other
 * textures. A display set that the strategy cannot reduce takes its full need
 * first.
 */
function memoryShareOf(volume: IImageVolume, limit: number): number {
  const volumes = [volume];

  for (const volumeId of volumeTextureStore.claimedVolumeIds()) {
    const other = volumeId !== volume.volumeId && cache.getVolume(volumeId);

    if (other?.voxelGrid) {
      volumes.push(other);
    }
  }

  const reducible = volumes.filter(isReducible);
  let budget =
    limit - getGpuMemoryTotal(new Set(volumes.map((v) => v.volumeId)));

  volumes
    .filter((other) => !isReducible(other))
    .forEach((other) => (budget -= fullTextureBytesOf(other)));

  return fairShares(reducible.map(fullTextureBytesOf), budget)[
    reducible.indexOf(volume)
  ];
}

/** The GPU settings for the grid of a volume, with its share of the page. */
function gpuSettingsForVolume(
  volume: IImageVolume,
  gpuSettings: GpuSettings
): GpuSettings {
  if (
    gpuSettings.id !== 'auto' ||
    !Number.isFinite(gpuSettings.textureMemoryBytes)
  ) {
    return gpuSettings;
  }

  return gpuSettingsForShare(
    gpuSettings,
    memoryShareOf(volume, gpuSettings.textureMemoryBytes)
  );
}

/** The share of the voxels that the factors keep, inverted: 8 for 2x2x2. */
function reductionOf(factors: Point3): number {
  return factors[0] * factors[1] * factors[2];
}

/**
 * Why the GPU settings reduce this volume: `memoryBudget` when the memory
 * limit reduces it at least as much as the edge limit does, and
 * `deviceTextureLimit` when the edge limit reduces it more. Undefined when the
 * settings do not reduce the volume. The limits are the ones of the settings
 * for this grid, as in {@link volumeTextureReductionFactors}, so an
 * application can offer a larger memory limit when that would help.
 */
export function reductionCauseOf(
  volume: IImageVolume,
  gpuSettings: GpuSettings | undefined
): ViewportFidelityCause | undefined {
  if (!volumeTextureReductionFactors(volume, gpuSettings).some((f) => f > 1)) {
    return undefined;
  }

  const { dimensions } = volume.voxelGrid;
  const settings = gpuSettingsForVolume(volume, gpuSettings);
  const { maxVoxelCount } = gridLimitsOfGpuSettings(
    settings,
    bytesPerVoxelOf(volume)
  );
  const edgeReduction = reductionOf(
    boxAverageReductionFactors(dimensions, { maxEdge: settings.maxTextureEdge })
  );
  const memoryReduction = reductionOf(
    boxAverageReductionFactors(dimensions, { maxVoxelCount })
  );

  return memoryReduction > 1 && memoryReduction >= edgeReduction
    ? 'memoryBudget'
    : 'deviceTextureLimit';
}

/**
 * Builds the full-resolution strategy when the GPU settings can hold it, or
 * when final downsampling is off.
 *
 * @returns the strategy, or `undefined` when the GPU settings cannot hold the
 * full-resolution grid, in which case a caller builds a reduced strategy
 */
export function provisionFullResolutionStrategy({
  volume,
  gpuSettings,
}: VolumeStrategyProvisionContext): IVolumeRenderStrategy | undefined {
  const grid = volume.voxelGrid;
  const factors = volumeTextureReductionFactors(volume, gpuSettings);

  if (factors.some((factor) => factor > 1)) {
    return undefined;
  }

  const set = volume.provisionTextureSet({
    name: FULL_RESOLUTION_TEXTURE_SET,
    grids: [grid],
    coverage: 'full-extent',
    backstop: true,
  });

  if (!set) {
    return undefined;
  }

  return new FullExtentTextureStrategy({
    name: FULL_RESOLUTION_TEXTURE_SET,
    volume,
    grid,
  });
}

/**
 * Builds the reduced-resolution strategy that the GPU settings can hold. With
 * final downsampling off, this builds nothing.
 *
 * The reduction applies a separate factor to each axis. An edge of 2049 voxels
 * exceeds a limit of 2048 on one axis and by one voxel, so the reduction takes
 * that one axis and leaves the other two. A uniform reduction by 2 on three
 * axes would take 8 times fewer voxels for an excess of one voxel.
 *
 * Intensity volumes reduce with the box average. Labelmaps set
 * `reductionStatistic` to foregroundMajority so segment indices stay real labels.
 *
 * No derived representation is built. The texture fills each slice by the
 * statistic straight from the frames of the volume, at no cost in CPU memory,
 * and `ImageVolume.getGridQuality` gives the record of that texture. A
 * derivation of a fully loaded volume would reduce every voxel here.
 */
export function provisionReducedResolutionStrategy({
  volume,
  gpuSettings,
}: VolumeStrategyProvisionContext): IVolumeRenderStrategy | undefined {
  const fullResolutionGrid = volume.voxelGrid;
  const factors = volumeTextureReductionFactors(volume, gpuSettings);

  if (!factors.some((factor) => factor > 1)) {
    return undefined;
  }

  const statistic = volume.reductionStatistic ?? VoxelStatistics.Average;
  const grid = deriveBoxAverageGrid(fullResolutionGrid, { factors });
  const name = reducedStrategyName(factors, statistic);
  /**
   * The cause comes from the budget that chose the grid: provisioning can
   * evict a texture of another volume, which frees budget before a later
   * read.
   */
  const reductionCause = reductionCauseOf(volume, gpuSettings);

  const set = volume.provisionTextureSet({
    name,
    grids: [grid],
    coverage: 'full-extent',
    statistic,
  });

  if (!set) {
    return undefined;
  }

  return new FullExtentTextureStrategy({
    name,
    volume,
    grid,
    statistic,
    reductionCause,
  });
}

/**
 * The name of the set that holds the dimension group of its own that one
 * viewport shows of a dynamic volume. Each viewport has a set of its own, so a
 * change of its dimension group refills that set alone.
 */
export function dimensionGroupStrategyName(
  viewportId: string,
  renderingEngineId?: string
): string {
  const owner = renderingEngineId
    ? JSON.stringify([renderingEngineId, viewportId])
    : viewportId;
  return `${FULL_RESOLUTION_TEXTURE_SET}/viewport/${owner}`;
}

/**
 * Builds the strategy of a viewport that shows a dimension group of its own
 * of a dynamic volume (`VolumeStrategyProvisionContext.dimensionGroupNumber`):
 * a full-resolution texture of the viewport that holds that dimension group.
 * A dynamic volume is never reduced (`gpuSettingsReductionFactors`).
 *
 * @returns the strategy, or `undefined` when the viewport shows the dimension
 * group of the volume or the store refuses the set
 */
export function provisionDimensionGroupStrategy({
  volume,
  viewportId,
  renderingEngineId,
  dimensionGroupNumber,
}: VolumeStrategyProvisionContext): IVolumeRenderStrategy | undefined {
  if (!dimensionGroupNumber || !viewportId || !volume.isDynamicVolume?.()) {
    return undefined;
  }

  const grid = volume.voxelGrid;
  const name = dimensionGroupStrategyName(viewportId, renderingEngineId);
  const set = volume.provisionTextureSet({
    name,
    grids: [grid],
    coverage: 'full-extent',
  });
  const texture = set?.members()[0]?.texture;

  if (!texture) {
    return undefined;
  }

  texture.setDimensionGroupNumber(dimensionGroupNumber);

  return new FullExtentTextureStrategy({ name, volume, grid });
}

/**
 * Whether a viewport shows a dimension group of its own that the texture of the
 * volume does not hold now.
 */
function showsAnotherDimensionGroup({
  volume,
  dimensionGroupNumber,
}: VolumeStrategyProvisionContext): boolean {
  return (
    !!dimensionGroupNumber &&
    !!volume.isDynamicVolume?.() &&
    dimensionGroupNumber !==
      (volume as IDynamicImageVolume).dimensionGroupNumber
  );
}

/**
 * The texture set that the default provider draws a volume from: the one of the
 * viewport for a dimension group of its own, else the reduced or the full one of
 * the volume. The render path decision asks the store about it before a mount
 * (`volumeTextureStore.canHold`).
 */
export function getTextureSetNeed(
  volume: IImageVolume,
  {
    viewportId,
    renderingEngineId,
    dimensionGroupNumber,
    gpuSettings,
  }: Pick<
    VolumeStrategyProvisionContext,
    'viewportId' | 'renderingEngineId' | 'dimensionGroupNumber' | 'gpuSettings'
  >
): { name: string; bytes: number } {
  const factors = volumeTextureReductionFactors(volume, gpuSettings);
  const statistic = volume.reductionStatistic ?? VoxelStatistics.Average;
  const isReducedSet = factors.some((factor) => factor > 1);
  const grid = isReducedSet
    ? deriveBoxAverageGrid(volume.voxelGrid, { factors })
    : volume.voxelGrid;
  const [x, y, z] = grid.dimensions;
  let name = isReducedSet
    ? reducedStrategyName(factors, statistic)
    : FULL_RESOLUTION_TEXTURE_SET;

  if (dimensionGroupNumber && viewportId && volume.isDynamicVolume?.()) {
    name = dimensionGroupStrategyName(viewportId, renderingEngineId);
  }

  return { name, bytes: x * y * z * bytesPerVoxelOf(volume) };
}

/**
 * The default provider, and the only one that this version ships.
 *
 * It builds the strategy of a dimension group of the viewport's own when the
 * viewport shows one of a dynamic volume
 * (`provisionDimensionGroupStrategy`). When the store refuses that texture, it
 * gives the texture of the volume only while the volume shows the same dimension
 * group, and nothing otherwise: a picture of another one looks right and is
 * not. For a viewport without one of its own it builds the
 * full-resolution strategy when the device can hold it, and the
 * reduced-resolution strategy otherwise. It reads the capability alone.
 *
 * It implements no performance-bound reduction. "The texture is too large" and
 * "the frame rate is too low" are different causes with different timing: a
 * capability does not change while a viewport lives, and a frame rate changes
 * inside one interaction. A provider for the frame rate, with the correction
 * of the opacity that goes with a change of the sample distance, is separate
 * work.
 */
export const defaultVolumeStrategyProvider: VolumeStrategyProvider = (
  context
) => {
  const strategies: IVolumeRenderStrategy[] = [];
  const ownDimensionGroup = provisionDimensionGroupStrategy(context);

  if (ownDimensionGroup) {
    strategies.push(ownDimensionGroup);

    return strategies;
  }

  if (showsAnotherDimensionGroup(context)) {
    return strategies;
  }

  const full = provisionFullResolutionStrategy(context);

  if (full) {
    strategies.push(full);

    return strategies;
  }

  const reduced = provisionReducedResolutionStrategy(context);

  if (reduced) {
    strategies.push(reduced);
  }

  return strategies;
};

/**
 * The default selection. It keeps the strategy of the previous render while
 * that strategy is still ready, and takes the first ready strategy otherwise.
 *
 * A render component that implements phases supplies its own function, and that
 * is where "reduced for the first render, full resolution for the lossless
 * render" belongs.
 */
export const selectFirstReadyStrategy: SelectVolumeStrategy = ({
  strategies,
  previous,
}) => {
  if (previous?.isReady()) {
    return previous;
  }

  return strategies.find((strategy) => strategy.isReady());
};
