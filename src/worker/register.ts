/** The two pages that keep a copy of themselves. Each registers its own, alone. */
export type CopiedPage = '/capture.html' | '/overlay.html';

/**
 * Whether our server answers right now, for whoever is about to make OBS
 * depend on it.
 *
 * Asked by looking for a newer worker, the one request a page can make here:
 * its policy allows no other to our origin, on purpose. `navigator.onLine` is
 * the fallback alone. It stays true behind a phone that has no signal, or a
 * virtual network card, which is exactly when the question matters.
 */
export async function serverAnswers(
  page: CopiedPage,
  host: Pick<Navigator, 'onLine'> & {
    serviceWorker?: Pick<ServiceWorkerContainer, 'getRegistration'>;
  } = navigator,
): Promise<boolean> {
  const registration = await host.serviceWorker?.getRegistration(page).catch(() => undefined);
  if (!registration?.active) return host.onLine;
  return registration.update().then(
    () => true,
    () => false,
  );
}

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
