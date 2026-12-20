/**
 * The report of a run in Markdown that pastes into a GitHub issue: the
 * shared format's Markdown (`shared/reportFormat.ts`) of the run's cleaned
 * report (`report.ts`). The docs site's function builds the stored copy of a
 * submission with the same code, from the report it accepted.
 */
import { reportOf } from './report';
import { reportMarkdown } from './shared/reportFormat';
import type { RunRecord } from './types';

export {
  GITHUB_LIMIT,
  counts,
  deviceLine,
  duration,
} from './shared/reportFormat';

/** The Markdown of a run; `saveFailed` when the browser could not save it. */
export function buildMarkdown(record: RunRecord, saveFailed = false): string {
  return reportMarkdown(reportOf(record, saveFailed));
}
