import type VOILUTFunctionType from '../enums/VOILUTFunctionType';

interface VOI {
  /** Window Width for display */
  windowWidth: number;
  /** Window Center for display */
  windowCenter: number;
  /**
   * VOI LUT Function (0028,1056) of the window. The function controls how the
   * window becomes a range, so it must stay with the window.
   */
  voiLUTFunction?: string;
}

interface VOIRange {
  /** upper value for display */
  upper: number;
  /** lower value for display */
  lower: number;
}

/**
 * The VOI LUT state of the display: the VOI LUT Function in effect, and whether
 * a VOI LUT Sequence draws the display. When the sequence draws the display,
 * the window width and center do not describe it.
 */
interface VOILUTState {
  VOILUTFunction: VOILUTFunctionType;
  voiLUTSequenceApplied: boolean;
}

export type { VOI, VOIRange, VOILUTState };
