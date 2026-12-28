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

/** Heap and page memory in whole megabytes: finer says nothing more. */
const wholeMegabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

type MemoryPerformance = Performance & {
  memory?: {
    usedJSHeapSize: number;
    totalJSHeapSize: number;
    jsHeapSizeLimit: number;
  };
  measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
};

type PageMemory = { bytes: number } | Error;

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
      name: 'JS heap used',
      value: heap ? wholeMegabytes(heap.usedJSHeapSize) : 'not reported',
    },
    {
      name: 'JS heap limit',
      value: heap ? wholeMegabytes(heap.jsHeapSizeLimit) : 'not reported',
    },
    {
      name: 'Device memory',
      value:
        (navigator as Navigator & { deviceMemory?: number }).deviceMemory !==
        undefined
          ? `${(navigator as Navigator & { deviceMemory?: number }).deviceMemory} GB`
          : 'not reported',
    }
  );

  // Chromium hides the measurement on a page that is not isolated.
  if (!window.crossOriginIsolated) {
    rows.push({
      name: 'Page memory',
      value: 'needs isolation',
    });
  } else if (typeof perf.measureUserAgentSpecificMemory !== 'function') {
    rows.push({
      name: 'Page memory',
      value: 'not supported',
    });
  } else {
    startPageMemoryMeasurement();

    const measured = await settle(
      pageMemory,
      Math.max(500, Math.min(4000, context.timeLeft() - 1000))
    );

    rows.push({
      name: 'Page memory',
      value:
        measured instanceof Error
          ? errorText(measured)
          : measured
            ? wholeMegabytes(measured.bytes)
            : 'timed out waiting for GC',
    });
  }

  const before = ledgerBeforeDraws();

  if (before) {
    const now = ledger();

    rows.push({
      name: 'GPU ledger (start)',
      value: `${megabytes(before.totalBytes)} (${byKind(before.byKind)})`,
    });

    for (const [check, withDraws] of ledgersWithDraws()) {
      rows.push({
        name: `GPU ledger (${check})`,
        value: `${megabytes(withDraws.totalBytes)} (${byKind(withDraws.byKind)}); image cache ${megabytes(withDraws.cacheBytes)}`,
      });
    }

    rows.push(
      {
        // A volume still in the cache may keep its texture.
        name: 'GPU ledger (end, engines destroyed)',
        value: `${megabytes(now.totalBytes)} (${byKind(now.byKind)})`,
      },
      { name: 'Image cache (end)', value: megabytes(now.cacheBytes) }
    );
  } else if (cornerstoneStarted()) {
    // The page reloaded after the first draws: their ledger went with it.
    const now = ledger();

    rows.push(
      {
        name: 'GPU ledger (start)',
        value: 'unavailable after reload',
      },
      {
        name: 'GPU ledger (end)',
        value: `${megabytes(now.totalBytes)} (${byKind(now.byKind)})`,
      },
      { name: 'Image cache (end)', value: megabytes(now.cacheBytes) }
    );
  } else {
    rows.push({
      name: 'GPU ledger',
      value: 'Cornerstone not started',
    });
  }

  return {
    status: 'passed',
    summary: heap
      ? `heap ${wholeMegabytes(heap.usedJSHeapSize)} of ${wholeMegabytes(heap.jsHeapSizeLimit)}`
      : 'heap not reported',
    rows,
  };
}
