import type { PublicToolProps, ToolProps } from '../../types';
import { fillInsideRectangle } from './strategies/fillRectangle';
import { eraseInsideRectangle } from './strategies/eraseRectangle';
import ScissorsTool from './ScissorsTool';

/** Fill or erase a rectangle on the active labelmap. */
export default class RectangleScissorsTool extends ScissorsTool {
  static toolName = 'RectangleScissor';
  protected readonly shape = 'rectangle';

  constructor(
    toolProps: PublicToolProps = {},
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse', 'Touch'],
      configuration: {
        strategies: {
          FILL_INSIDE: fillInsideRectangle,
          ERASE_INSIDE: eraseInsideRectangle,
        },
        defaultStrategy: 'FILL_INSIDE',
        activeStrategy: 'FILL_INSIDE',
      },
    }
  ) {
    super(toolProps, defaultToolProps);
  }
}
