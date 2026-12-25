/**
 * Shows which version of the site is running, and offers a reload when a newer
 * one has been deployed. GitHub Pages lets browsers cache the page for up to 10
 * minutes (and phones keep tabs open for days), so the page checks version.json,
 * bypassing the cache, when it opens and whenever it comes back into view.
 */
export function initVersion(stamp: HTMLElement): void {
  const running = __BUILD__;
  const label = document.createElement('span');
  label.textContent = `Version ${running.version} (${running.date})`;
  const update = document.createElement('button');
  update.type = 'button';
  update.textContent = 'A new version is out: reload';
  update.hidden = true;
  update.addEventListener('click', () => location.reload());
  stamp.replaceChildren(label, update);

  async function check() {
    if (document.hidden || !update.hidden) return;
    try {
      const res = await fetch(new URL('version.json', document.baseURI), { cache: 'no-store' });
      if (!res.ok) return; // e.g. the dev server, which has no version.json
      const live: { version?: string } = await res.json();
      if (live.version && live.version !== running.version) update.hidden = false;
    } catch {
      // Offline: try again next time.
    }
  }
  check();
  document.addEventListener('visibilitychange', check);
}
