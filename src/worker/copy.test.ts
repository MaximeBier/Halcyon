// @vitest-environment node
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { createCopy, NETWORK_TIMEOUT_MS, type CopyStorage } from './copy';

const ORIGIN = 'https://halcyon.example';
const PAGE = '/overlay.html';
const FILES = ['/assets/overlay-1.js', '/favicon.svg'];

/** What the server has right now. Absent is a 404; `null`, no network at all. */
type Server = Record<string, string> | null;

/**
 * The Cache API as the browsers implement it where it matters here: `addAll`
 * writes nothing unless every response is a success, `keys()` answers in order
 * of creation, and `match` on the storage walks the caches in that order.
 */
function fakeCaches(server: () => Server, redirected = false) {
  const stores = new Map<string, Map<string, Response>>();
  const asked: [path: string, cache: RequestCache][] = [];
  const storage: CopyStorage = {
    async open(name) {
      const store = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, store);
      return {
        async addAll(requests: Iterable<RequestInfo | URL>) {
          const fetched: [string, Response][] = [];
          for (const request of requests as Iterable<Request>) {
            const path = new URL(request.url).pathname;
            asked.push([path, request.cache]);
            const body = server()?.[path];
            if (body === undefined) throw new TypeError('Request failed');
            const response = new Response(body);
            if (redirected) Object.defineProperty(response, 'redirected', { value: true });
            fetched.push([path, response]);
          }
          for (const [path, response] of fetched) store.set(path, response);
        },
        async match(path: RequestInfo | URL) {
          const hit = store.get(path as string);
          // A clone loses the property the fake forced on.
          return redirected ? hit : hit?.clone();
        },
      };
    },
    async match(path) {
      for (const store of stores.values()) {
        const hit = store.get(path);
        if (hit) return hit.clone();
      }
      return undefined;
    },
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
  };
  return { storage, stores, asked };
}

const get = (path: string, mode: RequestMode = 'cors') => ({
  method: 'GET',
  mode,
  url: ORIGIN + path,
});
const open = (path = `${PAGE}?port=4455`) => get(path, 'navigate');

function setup(initial: Server) {
  let server: Server = initial;
  const { storage, stores, asked } = fakeCaches(() => server);
  const fetch = vi.fn(async (request: Request): Promise<Response> => {
    if (server === null) throw new TypeError('Failed to fetch');
    const body = server[new URL(request.url).pathname];
    return new Response(body ?? 'not found', { status: body === undefined ? 404 : 200 });
  });
  const worker = (version: string, files: readonly string[] = FILES, page = PAGE) =>
    createCopy({ page, files, version, origin: ORIGIN, caches: storage, fetch });
  return { worker, fetch, stores, asked, serve: (next: Server) => (server = next) };
}

const release = (n: number) => ({
  [PAGE]: `page ${n}`,
  '/assets/overlay-1.js': 'script',
  '/favicon.svg': 'icon',
});
const text = async (answer: Promise<Response> | null) => (await answer!).text();

describe('createCopy, opening the page', () => {
  it('opens the copy when there is no network, whatever the query', async () => {
    const { worker, serve } = setup(release(1));
    const copy = worker('1');
    await copy.install();
    serve(null);

    expect(await text(copy.respond(open()))).toBe('page 1');
  });

  it('opens what is online when there is a network, even past an older copy', async () => {
    const { worker, serve } = setup(release(1));
    const copy = worker('1');
    await copy.install();
    serve(release(2));

    expect(await text(copy.respond(open()))).toBe('page 2');
  });

  it('opens the copy over a server error, and lets any other answer through', async () => {
    const { worker, fetch } = setup(release(1));
    const copy = worker('1');
    await copy.install();

    fetch.mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
    expect(await text(copy.respond(open()))).toBe('page 1');

    fetch.mockResolvedValueOnce(new Response('gone', { status: 410 }));
    expect((await copy.respond(open())!).status).toBe(410);

    // What a navigation gets for a redirect: an opaque answer of status 0,
    // which only works if it reaches the browser untouched.
    const redirect = Response.error();
    fetch.mockResolvedValueOnce(redirect);
    expect(await copy.respond(open())).toBe(redirect);
  });

  it('answers with the network when the copy is gone', async () => {
    const { worker, fetch, stores } = setup(release(1));
    const copy = worker('1');
    await copy.install();
    stores.clear();

    fetch.mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
    expect((await copy.respond(open())!).status).toBe(502);
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(copy.respond(open())).rejects.toThrow('Failed to fetch');
  });
});

describe('createCopy, a network that does not answer', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('opens the copy after three seconds, and not before', async () => {
    const { worker, fetch } = setup(release(1));
    const copy = worker('1');
    await copy.install();
    fetch.mockReturnValueOnce(new Promise<Response>(() => {}));

    let opened: string | null = null;
    void text(copy.respond(open())).then((body) => (opened = body));
    await vi.advanceTimersByTimeAsync(NETWORK_TIMEOUT_MS - 1);
    expect(opened).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(opened).toBe('page 1');
  });

  it('keeps waiting when there is no copy to open', async () => {
    const { worker, fetch } = setup(release(1));
    const copy = worker('1');
    let answer!: (response: Response) => void;
    fetch.mockReturnValueOnce(new Promise<Response>((resolve) => (answer = resolve)));

    const opening = text(copy.respond(open()));
    await vi.advanceTimersByTimeAsync(NETWORK_TIMEOUT_MS * 2);
    answer(new Response('late'));
    expect(await opening).toBe('late');
  });
});

describe('createCopy, what the page loads', () => {
  it('serves hashed files from the copy without asking the network', async () => {
    const { worker, fetch } = setup(release(1));
    const copy = worker('1');
    await copy.install();

    expect(await text(copy.respond(get('/assets/overlay-1.js')))).toBe('script');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fetches a hashed file the copy lacks: the page online is a newer one', async () => {
    const { worker, serve } = setup(release(1));
    const copy = worker('1');
    await copy.install();
    serve({ ...release(2), '/assets/overlay-2.js': 'newer' });

    expect(await text(copy.respond(get('/assets/overlay-2.js')))).toBe('newer');
  });

  it('serves the other copied files like the page, network first', async () => {
    const { worker, serve } = setup(release(1));
    const copy = worker('1');
    await copy.install();

    serve({ ...release(1), '/favicon.svg': 'new icon' });
    expect(await text(copy.respond(get('/favicon.svg')))).toBe('new icon');
    serve(null);
    expect(await text(copy.respond(get('/favicon.svg')))).toBe('icon');
  });

  it('stays out of everything else', () => {
    const copy = setup(release(1)).worker('1');

    expect(copy.respond(open('/'))).toBeNull();
    expect(copy.respond(open('/capture.html'))).toBeNull();
    expect(copy.respond(get('/og.png'))).toBeNull();
    expect(copy.respond({ ...get(PAGE), method: 'POST' })).toBeNull();
    expect(copy.respond({ ...get('/'), url: 'https://elsewhere.example/assets/x.js' })).toBeNull();
  });
});

describe('createCopy, replacing a copy', () => {
  it('keeps the previous copy in service when one file of the new one is missing', async () => {
    const { worker, stores, serve } = setup(release(1));
    const current = worker('1');
    await current.install();

    serve({ [PAGE]: 'page 2' });
    await expect(worker('2').install()).rejects.toThrow();
    expect([...stores.keys()]).toEqual([`halcyon:${PAGE}:1`]);
    serve(null);
    expect(await text(current.respond(open()))).toBe('page 1');
  });

  it('copies the page past the browser cache, which may hold the previous one', async () => {
    const { worker, asked } = setup(release(1));
    await worker('1').install();

    expect(Object.fromEntries(asked)).toEqual({
      [PAGE]: 'reload',
      '/favicon.svg': 'reload',
      // Its name changes with its content: whatever is cached is right.
      '/assets/overlay-1.js': 'default',
    });
  });

  it('refuses a page the server only reaches through a redirect', async () => {
    const { storage, stores } = fakeCaches(() => release(1), true);
    const copy = createCopy({
      page: PAGE,
      files: FILES,
      version: '1',
      origin: ORIGIN,
      caches: storage,
      fetch: vi.fn(),
    });

    await expect(copy.install()).rejects.toThrow('cannot be copied');
    expect(stores.size).toBe(0);
  });

  it('keeps one copy back, for a page still open on it, and no more', async () => {
    const { worker, stores, serve } = setup(release(1));
    for (const n of [1, 2, 3]) {
      serve(release(n));
      const copy = worker(String(n));
      await copy.install();
      await copy.activate();
    }

    expect([...stores.keys()]).toEqual([`halcyon:${PAGE}:2`, `halcyon:${PAGE}:3`]);
  });

  it('never touches the copy of the other page', async () => {
    const { worker, stores, serve } = setup({ '/capture.html': 'capture' });
    await worker('1', [], '/capture.html').install();
    for (const n of [1, 2, 3]) {
      serve(release(n));
      const copy = worker(String(n));
      await copy.install();
      await copy.activate();
    }

    expect([...stores.keys()]).toContain('halcyon:/capture.html:1');
  });
});
