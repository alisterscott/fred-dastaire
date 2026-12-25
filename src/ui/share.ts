/**
 * The "Share link" button: shares the page's address, which is always a link
 * to the current set-up. Phones get the share sheet; computers get the link
 * copied, with a moment's "Link copied" on the button.
 */
export function initShare(button: HTMLButtonElement, useShareSheet: boolean): void {
  const label = button.textContent ?? '';
  let timer: ReturnType<typeof setTimeout> | undefined;

  function flash(message: string) {
    button.textContent = message;
    clearTimeout(timer);
    timer = setTimeout(() => (button.textContent = label), 2000);
  }

  button.addEventListener('click', async () => {
    const url = location.href;
    try {
      // Straight from the tap: browsers only open the share sheet in direct response to one.
      if (useShareSheet && navigator.share) {
        await navigator.share({ title: document.title, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      flash('Link copied');
    } catch (err) {
      if ((err as Error).name !== 'AbortError') flash("Couldn't copy: use the address bar"); // (AbortError: share sheet closed)
    }
  });
}
