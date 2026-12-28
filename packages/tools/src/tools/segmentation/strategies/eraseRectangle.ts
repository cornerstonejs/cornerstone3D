import BrushStrategy from './BrushStrategy';
import { RECTANGLE_STRATEGY } from './fillRectangle';
import compositions from './compositions';

const ERASE_RECTANGLE_STRATEGY = new BrushStrategy(
  'EraseRectangle',
  compositions.erase,
  ...RECTANGLE_STRATEGY.compositions
);

const eraseInsideRectangle = ERASE_RECTANGLE_STRATEGY.strategyFunction;

export { eraseInsideRectangle };
