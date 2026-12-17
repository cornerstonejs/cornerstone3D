import { internalConvertStackToVolumeLabelmap } from '../SegmentationStateManager';
import { triggerSegmentationModified } from '../triggerSegmentationEvents';

/** Reuse the stack's images in a volume. No viewport is required. */
export async function convertStackToVolumeLabelmap(args: {
  segmentationId: string;
  options?: { volumeId?: string };
}): Promise<boolean> {
  const converted = await internalConvertStackToVolumeLabelmap(args);
  if (converted) triggerSegmentationModified(args.segmentationId);
  return converted;
}
