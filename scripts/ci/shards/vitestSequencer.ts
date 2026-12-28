import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { split } from './split.cjs';

/** Splits `vitest --shard` by time instead of by the number of files. */
export default class TimedSequencer extends BaseSequencer {
  async shard(specs: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard;
    const files = new Set(
      split(
        'vitest',
        specs.map((spec) => spec.moduleId),
        count
      )[index - 1]
    );

    return specs.filter((spec) => files.has(spec.moduleId));
  }
}
