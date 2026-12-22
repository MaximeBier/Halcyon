/**
 * How long the network may keep a page waiting before the copy opens.
 *
 * A phone sharing a connection it does not have yet accepts the request and
 * never answers it: without a limit, the copy would only serve the failures
 * that announce themselves.
 */
export const NETWORK_TIMEOUT_MS = 3000;

/** What the build knows and the worker cannot find out (`manifest.ts`). */
export interface CopyManifest {
  /** Changes with any copied byte, and with the worker's own code. */
  version: string;
  /** Per page, every file it loads. Paths from the root, the page left out. */
  files: Record<string, readonly string[]>;
}

/** The slice of the Cache API used here, so a test can stand in for it. */
export type CopyCache = Pick<Cache, 'addAll' | 'match'>;
export interface CopyStorage {
  open(name: string): Promise<CopyCache>;
  match(request: string, options?: CacheQueryOptions): Promise<Response | undefined>;
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
}

export interface CopyOptions {
  /** The one page this worker answers for: `/capture.html` or `/overlay.html`. */
  page: string;
  files: readonly string[];
  version: string;
  origin: string;
  caches: CopyStorage;
  fetch(request: Request): Promise<Response>;
  timeoutMs?: number;
}

export type CopyRequest = Pick<Request, 'method' | 'mode' | 'url'>;

export interface Copy {
  /** Fetches the whole copy, or rejects and leaves the previous one in service. */
  install(): Promise<void>;
  /** Drops the copies nobody can still be reading from. */
  activate(): Promise<void>;
  /** The answer to a request, or `null` to let the browser handle it alone. */
  respond(request: CopyRequest): Promise<Response> | null;
}

/**
 * A copy of one page on this PC, opened when the network cannot deliver it.
 *
 * Halcyon only needs the internet to load: past that, the page and OBS talk
 * over the loopback. A PC switched on before its connection therefore has
 * everything it needs, except the page itself.
 *
 * The network always comes first for the page, so a release reaches everyone
 * on their next opening, and a redirect or a page announcing a move is never
 * hidden behind an old copy.
 */
export function createCopy(options: CopyOptions): Copy {
  const { page, files, caches, timeoutMs = NETWORK_TIMEOUT_MS } = options;
  // The two pages share an origin, hence a cache storage, in Chrome: each
  // worker names its own copies and never cleans up the other's.
  const prefix = `halcyon:${page}:`;
  const name = prefix + options.version;

  /**
   * Past the browser's own cache for anything whose name does not follow its
   * content. The image forbids that cache for those files, but the offline
   * archive goes behind any server: yesterday's page filed among today's
   * scripts makes a copy that opens on nothing.
   */
  const fresh = (path: string) =>
    new Request(options.origin + path, path.startsWith('/assets/') ? {} : { cache: 'reload' });

  const kept = async (path: string) => (await caches.open(name)).match(path, { ignoreVary: true });

  async function networkFirst(request: Request, path: string): Promise<Response> {
    const attempt = options.fetch(request);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = await Promise.race([
      attempt.catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    // A server error is a proxy that cannot reach what it fronts: no version of
    // the page, so no reason to prefer it to the copy. Everything else goes
    // through as it came, a 404 included: an address that was given up has to
    // be seen to be. A redirect reads as status 0.
    if (answer && answer.status < 500) return answer;
    // Without a copy (the browser may evict one), the network's own answer or
    // its own failure, however late: the page as it was before copies existed.
    return (await kept(path)) ?? answer ?? attempt;
  }

  return {
    async install() {
      try {
        const cache = await caches.open(name);
        // All or nothing by contract: one file missing and nothing is written.
        await cache.addAll([page, ...files].map(fresh));
        // A server that rewrites `/capture.html` into `/capture` hands back a
        // redirected response, which browsers refuse as the answer to a
        // navigation: that copy would break the page it exists to save.
        const copied = await cache.match(page);
        if (!copied || copied.redirected) throw new Error(`${page} cannot be copied`);
      } catch (error) {
        await caches.delete(name);
        throw error;
      }
    },

    async activate() {
      // `keys()` lists caches in the order they were created. The one before
      // this stays: a page left open on it may still ask for a font it had not
      // needed yet, which the server no longer has.
      const older = (await caches.keys()).filter((key) => key.startsWith(prefix) && key !== name);
      await Promise.all(older.slice(0, -1).map((key) => caches.delete(key)));
    },

    respond(request) {
      if (request.method !== 'GET') return null;
      const { origin, pathname } = new URL(request.url);
      if (origin !== options.origin) return null;
      if (request.mode === 'navigate') {
        // By path alone: the overlay's address carries a port in its query.
        return pathname === page ? networkFirst(request as Request, page) : null;
      }
      // Hashed names: the same path is the same content in every copy.
      if (pathname.startsWith('/assets/')) {
        return caches
          .match(pathname, { ignoreVary: true })
          .then((hit) => hit ?? options.fetch(request as Request));
      }
      return files.includes(pathname) ? networkFirst(request as Request, pathname) : null;
    },
  };
}
