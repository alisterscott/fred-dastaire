/**
 * Keeps the screen on while music is connected: nobody touches a phone while it
 * dances, so otherwise it dims and locks after half a minute.
 *
 * Browsers drop the lock whenever the page is hidden, so it is asked for again
 * when the page comes back. Where it isn't supported or is refused (e.g. low
 * battery mode), the screen just sleeps as usual.
 */
export function initWakeLock(): { set(on: boolean): void } {
  let wanted = false;
  let lock: WakeLockSentinel | null = null;
  let requesting = false;

  async function acquire() {
    if (!wanted || lock || requesting || document.hidden || !('wakeLock' in navigator)) return;
    requesting = true;
    try {
      const got = await navigator.wakeLock.request('screen');
      got.addEventListener('release', () => {
        if (lock === got) lock = null;
      });
      lock = got;
      if (!wanted) release(); // music stopped while we were asking
    } catch {
      // Refused: the screen may sleep.
    } finally {
      requesting = false;
    }
  }

  function release() {
    const held = lock;
    lock = null;
    held?.release().catch(() => {});
  }

  document.addEventListener('visibilitychange', acquire);
  return {
    set(on: boolean) {
      wanted = on;
      if (on) acquire();
      else release();
    },
  };
}
