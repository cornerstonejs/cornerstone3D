import { segmentationEntry, isCurrent } from '../stateManagement/records';
import type { Entry } from '../stateManagement/records';
import type { SegmentationRepresentations } from '../enums';

type Conversion = {
  owner: Entry;
  revision: number;
  promise: Promise<unknown>;
};
const jobs = new Map<string, Conversion>();

/** An in-flight result belongs to one source revision. Two panes can await
 * the same computation. An unrelated mask never has to wait for it. */
export function convertOnce<T>(
  id: string,
  kind: SegmentationRepresentations,
  compute: (current: () => boolean) => Promise<T>
): Promise<T> {
  const key = kind + ':' + id;
  const owner = segmentationEntry(id);
  const revision = owner?.revision;
  const previous = jobs.get(key);
  if (previous && previous.owner === owner && previous.revision === revision)
    return previous.promise as Promise<T>;
  const current = () =>
    !owner || (isCurrent(owner) && owner.revision === revision);
  const job: Conversion = { owner, revision, promise: undefined };
  const promise = compute(current).finally(() => {
    if (jobs.get(key) === job) jobs.delete(key);
  });
  job.promise = promise;
  jobs.set(key, job);
  return promise;
}
