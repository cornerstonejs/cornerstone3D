import type { OverwritePolicy } from '../utilities/segmentation/overwritePolicy';

// A gesture follows the rule that held when it began, also for a mark that comes
// later or on another image of the stack. The rule names internal records, so it
// travels under a symbol and stays out of the public type of the operation.
const policy = Symbol('overwritePolicy');

export function withPolicy<T extends object>(
  data: T,
  value: OverwritePolicy
): T {
  return { ...data, [policy]: value };
}

export function policyOf(data: object): OverwritePolicy | undefined {
  return (data as { [policy]?: OverwritePolicy })[policy];
}
