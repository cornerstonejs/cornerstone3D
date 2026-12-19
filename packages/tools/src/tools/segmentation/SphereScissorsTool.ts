import type { PublicToolProps, ToolProps } from '../../types';
import { fillInsideSphere } from './strategies/fillSphere';
import { eraseInsideSphere } from './strategies/eraseSphere';
import ScissorsTool from './ScissorsTool';

/** Fill or erase a sphere on the active labelmap. */
export default class SphereScissorsTool extends ScissorsTool {
  static toolName = 'SphereScissor';
  protected readonly shape = 'circle';

  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
      configuration: {
        strategies: {
          FILL_INSIDE: fillInsideSphere,
          ERASE_INSIDE: eraseInsideSphere,
        },
        defaultStrategy: 'FILL_INSIDE',
        activeStrategy: 'FILL_INSIDE',
      },
    }
  ) {
    super(toolProps, defaultToolProps);
  }
}
