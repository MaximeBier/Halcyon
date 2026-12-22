/** The two pages that keep a copy of themselves. Each registers its own, alone. */
export type CopiedPage = '/capture.html' | '/overlay.html';

/**
 * Keeps a copy of this page on the PC, for the next start without internet.
 *
 * The scope is the page itself: a worker over the whole origin would sit in
 * front of the home page, which has no use for one.
 *
 * Never throws and never says anything. Without a service worker (plain HTTP
 * on a LAN address, a server without `/sw.js`) the page is exactly what it was
 * before copies existed, and the overlay may be on air.
 */
export async function keepCopy(
  page: CopiedPage,
  container: Pick<ServiceWorkerContainer, 'register'> | undefined = navigator.serviceWorker,
): Promise<void> {
  if (!container) return;
  try {
    const registration = await container.register('/sw.js', { scope: page });
    // Browsers look for a new worker when they open the page through the old
    // one. The Reload of OBS goes around it, and is precisely how a source
    // gets the version that was just released: ask, rather than hope.
    if (registration.active) await registration.update();
  } catch {
    // No network, most often, and the copy is there for that.
  }
}
