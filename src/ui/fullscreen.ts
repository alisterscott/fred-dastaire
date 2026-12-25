/**
 * Full-screen ("immersive") mode: hides the controls so only the dance shows.
 *
 * The page layout is driven by a `body.immersive` class, so it works everywhere;
 * where the Fullscreen API exists (not on iPhone) the browser chrome is hidden too.
 * Enter with the button, F or a double-click; leave with Esc, F or a double-click.
 */

const IDLE_MS = 2500;

export function initFullscreen(button: HTMLElement, stage: HTMLElement, onChange: (on: boolean) => void = () => {}) {
  const body = document.body;
  let idleTimer = 0;
  /** Set while we leave browser full screen ourselves, so that event isn't mistaken for the user pressing Esc. */
  let exitingFullscreen = false;

  const isImmersive = () => body.classList.contains('immersive');

  function setImmersive(on: boolean) {
    if (on === isImmersive()) return;
    body.classList.toggle('immersive', on);
    button.setAttribute('aria-pressed', String(on));
    onChange(on);
    if (on) {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
      nudge();
    } else {
      leaveBrowserFullscreen();
      body.classList.remove('idle');
      clearTimeout(idleTimer);
    }
  }

  function leaveBrowserFullscreen() {
    if (!document.fullscreenElement) return;
    exitingFullscreen = true;
    document.exitFullscreen().catch(() => (exitingFullscreen = false));
  }

  /** Show the pointer, then hide it again after a couple of seconds of stillness. */
  function nudge() {
    body.classList.remove('idle');
    clearTimeout(idleTimer);
    if (isImmersive()) idleTimer = window.setTimeout(() => body.classList.add('idle'), IDLE_MS);
  }

  button.addEventListener('click', () => setImmersive(true));
  stage.addEventListener('dblclick', () => setImmersive(!isImmersive()));
  // Browser full screen changes arrive asynchronously, possibly after the user has
  // already toggled again, so reconcile with the current state rather than toggling.
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement) {
      if (!isImmersive()) leaveBrowserFullscreen(); // left immersive before full screen kicked in
    } else if (exitingFullscreen) {
      exitingFullscreen = false; // our own exit
    } else {
      setImmersive(false); // the browser's own Esc / exit gesture
    }
  });
  document.addEventListener('mousemove', nudge);
  document.addEventListener('keydown', (e) => {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
    if (e.key === 'Escape') setImmersive(false);
    else if ((e.key === 'f' || e.key === 'F') && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
      setImmersive(!isImmersive());
    }
  });

  return { isImmersive, setImmersive };
}
