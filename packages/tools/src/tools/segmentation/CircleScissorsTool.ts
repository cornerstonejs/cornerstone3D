import type { PublicToolProps, ToolProps } from '../../types';
import { fillInsideCircle } from './strategies/fillCircle';
import { eraseInsideCircle } from './strategies/eraseCircle';
import ScissorsTool from './ScissorsTool';

/** Fill or erase a circle on the active labelmap. */
export default class CircleScissorsTool extends ScissorsTool {
  static toolName = 'CircleScissor';
  protected readonly shape = 'circle';

  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
      configuration: {
        strategies: {
          FILL_INSIDE: fillInsideCircle,
          ERASE_INSIDE: eraseInsideCircle,
        },
        defaultStrategy: 'FILL_INSIDE',
        activeStrategy: 'FILL_INSIDE',
      },
    }
  ) {
    super(toolProps, defaultToolProps);
  }
}
