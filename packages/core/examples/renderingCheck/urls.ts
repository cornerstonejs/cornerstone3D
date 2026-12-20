/**
 * The addresses of the check page and of a scenario. Both are this page:
 * without `scenario` it is the check page, with it a scenario.
 */
export type QueueOptions = {
  runId: string;
  queue: string[];
  auto: boolean;
  cpu: boolean;
  /** Ask for 3D textures, as 5.x drew a reformat (`?textureMode=3d`). */
  texture3d: boolean;
  returnToList: boolean;
};

function pageUrl(params: Record<string, string>): string {
  const url = new URL(location.href);
  url.search = new URLSearchParams(params).toString();
  url.hash = '';

  return url.toString();
}

/** A scenario of a run, with the scenarios that follow it in the same tab. */
export function scenarioUrl(scenarioId: string, options: QueueOptions): string {
  return pageUrl({
    scenario: scenarioId,
    run: options.runId,
    // A new attempt for every start, so a reload of this address is told
    // apart from a new start of the same scenario, also of two starts in
    // the same millisecond: digits, as a mark's stage names its attempt.
    attempt: `${Date.now()}${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`,
    ...(options.queue.length && { queue: options.queue.join(',') }),
    ...(options.auto && { auto: '1' }),
    ...(options.cpu && { cpu: '1' }),
    ...(options.texture3d && { textureMode: '3d' }),
    ...(options.returnToList && { back: 'list' }),
  });
}

/** The check page of a run. */
export function listUrl(
  runId: string,
  options: { auto?: boolean; cpu?: boolean; texture3d?: boolean } = {}
): string {
  return pageUrl({
    run: runId,
    ...(options.auto && { auto: '1', finished: '1' }),
    ...(options.cpu && { cpu: '1' }),
    ...(options.texture3d && { textureMode: '3d' }),
  });
}
