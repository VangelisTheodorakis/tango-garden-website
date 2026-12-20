/**
 * Warns before unsaved work is lost, in the Gardeners' Area editors.
 *
 * Links on the page ask in our own popup (#ga-unsaved in GardenersNav.astro).
 * Closing or reloading the tab, or the Back button, can only show the
 * browser's own question.
 *
 * @returns a function for in-page ways out: true when nothing would be lost, or
 * when the person chose to leave anyway.
 */
export function guardUnsaved(unsaved: () => boolean): () => Promise<boolean> {
  const dialog = document.getElementById('ga-unsaved') as HTMLDialogElement;
  let leaving = false;

  const mayLeave = () => {
    if (!unsaved()) return Promise.resolve(true);
    dialog.returnValue = ''; // Escape counts as staying
    dialog.showModal();
    return new Promise<boolean>((resolve) =>
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'leave'), { once: true })
    );
  };

  document.addEventListener('click', async (e) => {
    const link = (e.target as Element).closest?.<HTMLAnchorElement>('a[href]');
    const newTab = e.ctrlKey || e.metaKey || e.shiftKey || (link?.target && link.target !== '_self');
    if (!link || newTab || e.defaultPrevented || link.getAttribute('href')!.startsWith('#') || !unsaved()) return;
    e.preventDefault();
    if (!(await mayLeave())) return;
    leaving = true;
    location.href = link.href;
  });
  window.addEventListener('beforeunload', (e) => {
    if (!leaving && unsaved()) e.preventDefault();
  });
  // Back on this page from the browser's memory, with the form as it was.
  window.addEventListener('pageshow', () => (leaving = false));

  return mayLeave;
}
