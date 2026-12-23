/** The time between two frames of a display with 60 Hz. */
const FRAME_MS = 1000 / 60;

/**
 * Waits this long, and at least for the frames that a display shows in this
 * time. On a busy machine the frames come late, and with them the pictures,
 * labels and values that a test waits for.
 */
export async function wait(ms: number): Promise<void> {
  const time = new Promise((resolve) => setTimeout(resolve, ms));

  for (let left = Math.floor(ms / FRAME_MS); left > 0; left--) {
    await new Promise(requestAnimationFrame);
  }
  await time;
}
