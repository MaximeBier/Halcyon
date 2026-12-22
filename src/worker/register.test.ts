// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { keepCopy, serverAnswers } from './register';

function container(registration: object | Error) {
  const register = vi.fn(async (_url: string | URL, _options?: RegistrationOptions) => {
    if (registration instanceof Error) throw registration;
    return registration as ServiceWorkerRegistration;
  });
  return { register };
}

describe('keepCopy', () => {
  it('registers the worker for this page and no other', async () => {
    const workers = container({ active: null });
    await keepCopy('/overlay.html', workers);

    expect(workers.register).toHaveBeenCalledExactlyOnceWith('/sw.js', { scope: '/overlay.html' });
  });

  it('looks for a newer copy when there already is one', async () => {
    const update = vi.fn(async () => {});
    await keepCopy('/overlay.html', container({ active: {}, update }));

    expect(update).toHaveBeenCalledOnce();
  });

  it('asks for nothing more while the first copy is being made', async () => {
    const update = vi.fn(async () => {});
    await keepCopy('/capture.html', container({ active: null, update }));

    expect(update).not.toHaveBeenCalled();
  });

  it('leaves the page alone where a worker cannot be had', async () => {
    await expect(keepCopy('/overlay.html', undefined)).resolves.toBeUndefined();
    await expect(
      keepCopy('/overlay.html', container(new TypeError('no sw.js'))),
    ).resolves.toBeUndefined();
    const update = vi.fn(async () => Promise.reject(new TypeError('offline')));
    await expect(
      keepCopy('/overlay.html', container({ active: {}, update })),
    ).resolves.toBeUndefined();
  });
});

describe('serverAnswers', () => {
  const host = (registration: object | undefined, onLine: boolean) => ({
    onLine,
    serviceWorker: {
      getRegistration: vi.fn(async () => registration as ServiceWorkerRegistration | undefined),
    },
  });

  it('believes the server, not what the PC thinks of its network', async () => {
    const update = vi.fn(async () => {});
    expect(await serverAnswers('/capture.html', host({ active: {}, update }, false))).toBe(true);
    update.mockRejectedValueOnce(new TypeError('Failed to update'));
    expect(await serverAnswers('/capture.html', host({ active: {}, update }, true))).toBe(false);
  });

  it('falls back on the network state where there is no worker to ask', async () => {
    for (const onLine of [true, false]) {
      expect(await serverAnswers('/capture.html', host(undefined, onLine))).toBe(onLine);
      expect(await serverAnswers('/capture.html', { onLine })).toBe(onLine);
    }
  });
});
