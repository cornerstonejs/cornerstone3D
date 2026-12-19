/**
 * Memory: what the browser shows of the JavaScript heap and of the whole
 * page, and Cornerstone's own ledger of GPU memory before the draws and now.
 */
import {
  cornerstoneStarted,
  ledger,
  ledgerBeforeDraws,
  ledgersWithDraws,
} from './cornerstoneChecks';
import type { CheckContext, CheckOutcome, Row } from './types';
import { errorText, megabytes, settle } from './util';

type MemoryPerformance = Performance & {
  memory?: {
    usedJSHeapSize: number;
    totalJSHeapSize: number;
    jsHeapSizeLimit: number;
  };
  measureUserAgentSpecificMemory?: () => Promise<{
    bytes: number;
    breakdown?: Array<{ bytes: number; types: string[] }>;
  }>;
};

type PageMemory = { bytes: number; breakdown?: unknown[] } | Error;

let pageMemory: Promise<PageMemory | undefined> | undefined;

/**
 * Asks for the memory of the whole page at the start of a run: the answer
 * comes after a garbage collection, which can take many seconds, and the
 * memory check at the end collects it.
 */
export function startPageMemoryMeasurement(): void {
  const perf = performance as MemoryPerformance;

  if (
    pageMemory ||
    typeof perf.measureUserAgentSpecificMemory !== 'function' ||
    !window.crossOriginIsolated
  ) {
    return;
  }

  pageMemory = perf
    .measureUserAgentSpecificMemory()
    .catch((error: Error) => error);
}

function byKind(record?: Record<string, number>): string {
  return record
    ? Object.entries(record)
        .map(([kind, bytes]) => `${kind} ${megabytes(bytes)}`)
        .join(', ')
    : 'unknown';
}

export async function checkMemory(
  context: CheckContext
): Promise<CheckOutcome> {
  const perf = performance as MemoryPerformance;
  const rows: Row[] = [];
  const heap = perf.memory;

  rows.push(
    {
      name: 'JavaScript heap used',
      value: heap
        ? megabytes(heap.usedJSHeapSize)
        : 'not shown by this browser',
    },
    {
      name: 'JavaScript heap limit',
      value: heap
        ? megabytes(heap.jsHeapSizeLimit)
        : 'not shown by this browser',
    },
    {
      name: 'Device memory',
      value:
        (navigator as Navigator & { deviceMemory?: number }).deviceMemory !==
        undefined
          ? `${(navigator as Navigator & { deviceMemory?: number }).deviceMemory} GB`
          : 'not shown by this browser',
    }
  );

  // Chromium hides the measurement on a page that is not isolated.
  if (!window.crossOriginIsolated) {
    rows.push({
      name: 'Memory of the whole page',
      value: 'needs a cross-origin isolated page',
    });
  } else if (typeof perf.measureUserAgentSpecificMemory !== 'function') {
    rows.push({
      name: 'Memory of the whole page',
      value: 'not available in this browser',
    });
  } else {
    startPageMemoryMeasurement();

    const measured = await settle(
      pageMemory,
      Math.max(500, Math.min(4000, context.timeLeft() - 1000))
    );

    rows.push({
      name: 'Memory of the whole page',
      value:
        measured instanceof Error
          ? errorText(measured)
          : measured
            ? `${megabytes(measured.bytes)}${measured.breakdown ? ` in ${measured.breakdown.length} parts` : ''}`
            : 'no answer during the run (it waits for a garbage collection)',
    });
  }

  const before = ledgerBeforeDraws();

  if (before) {
    const now = ledger();

    rows.push({
      name: 'Cornerstone GPU ledger before the draws',
      value: `${megabytes(before.totalBytes)} (${byKind(before.byKind)})`,
    });

    for (const [check, withDraws] of ledgersWithDraws()) {
      rows.push({
        name: `GPU ledger with ${check}`,
        value: `${megabytes(withDraws.totalBytes)} (${byKind(withDraws.byKind)}); image cache ${megabytes(withDraws.cacheBytes)}`,
      });
    }

    rows.push(
      {
        // A volume still in the cache may keep its texture.
        name: 'Cornerstone GPU ledger now, every engine destroyed',
        value: `${megabytes(now.totalBytes)} (${byKind(now.byKind)})`,
      },
      { name: 'Cornerstone image cache now', value: megabytes(now.cacheBytes) }
    );
  } else if (cornerstoneStarted()) {
    // The page reloaded after the first draws: their ledger went with it.
    const now = ledger();

    rows.push(
      {
        name: 'Cornerstone GPU ledger before the draws',
        value: 'not measured after the reload',
      },
      {
        name: 'Cornerstone GPU ledger now',
        value: `${megabytes(now.totalBytes)} (${byKind(now.byKind)})`,
      },
      { name: 'Cornerstone image cache now', value: megabytes(now.cacheBytes) }
    );
  } else {
    rows.push({
      name: 'Cornerstone GPU ledger',
      value: 'Cornerstone did not start',
    });
  }

  return {
    status: 'passed',
    summary: heap
      ? `heap ${megabytes(heap.usedJSHeapSize)} of ${megabytes(heap.jsHeapSizeLimit)}`
      : 'heap not shown',
    rows,
  };
}
