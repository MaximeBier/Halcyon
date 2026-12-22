import { createCopy, type CopyManifest } from './copy';

/**
 * The service worker, served as `/sw.js` and registered once per page
 * (`register.ts`). One script for both: the scope it was registered under says
 * which page it answers for. The home page is in neither scope, so nothing
 * here ever sees it.
 */

/** Written into the built file by `vite.config.ts`, once every name is known. */
declare const __HALCYON_COPY__: CopyManifest;

// The DOM types this project compiles against leave the worker's own out.
interface WorkerEvent extends Event {
  waitUntil(work: Promise<unknown>): void;
}
interface WorkerFetchEvent extends WorkerEvent {
  readonly request: Request;
  respondWith(response: Promise<Response>): void;
}
interface WorkerScope {
  readonly registration: ServiceWorkerRegistration;
  readonly location: Location;
  readonly caches: CacheStorage;
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install' | 'activate', listener: (event: WorkerEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: WorkerFetchEvent) => void): void;
}
const worker = globalThis as unknown as WorkerScope;

const manifest = __HALCYON_COPY__;
const page = new URL(worker.registration.scope).pathname;
const copy = createCopy({
  page,
  files: manifest.files[page] ?? [],
  version: manifest.version,
  origin: worker.location.origin,
  caches: worker.caches,
  fetch: (request) => fetch(request),
});

worker.addEventListener('install', (event) => {
  // Takes over as soon as its copy is whole. Waiting for every page to close
  // would leave a capture kept open for days on an old copy, and this changes
  // nothing on screen: no page is ever reloaded from here.
  event.waitUntil(copy.install().then(() => worker.skipWaiting()));
});
worker.addEventListener('activate', (event) => event.waitUntil(copy.activate()));
worker.addEventListener('fetch', (event) => {
  const answer = copy.respond(event.request);
  if (answer) event.respondWith(answer);
});
