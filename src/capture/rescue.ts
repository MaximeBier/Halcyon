/** How long OBS may go without a word from any overlay in it. */
export const SILENCE_MS = 10_000;
/** The least time between two reloads: a source needs some of it to load. */
export const RETRY_MS = 60_000;
/** How long the overlays get to answer the question asked before a reload. */
export const ANSWER_MS = 5000;

/** The one line the journal gets, once per outage. */
export const RESCUE_LINE = 'No overlay answered, so the Halcyon sources in OBS were reloaded.';

export interface RescueOptions {
  /**
   * Asks every overlay for a sign of life. One in a scene that is not on air is
   * hidden, and Chromium slows the timers of a hidden page down to one a
   * minute: its beat goes missing while it is perfectly well. A message still
   * reaches it at once.
   */
  ask(): void;
  /** The names of our sources in OBS right now, or `null` when OBS gave no answer. */
  scan(): Promise<readonly string[] | null>;
  /**
   * Whether the server the sources load from answers. The reload OBS offers
   * goes around the copy it keeps: without a server it repairs nothing, and
   * wipes an overlay that was opening from that copy.
   */
  reachable(): Promise<boolean>;
  /** Reloads them, and says how many OBS accepted. */
  reload(names: readonly string[]): Promise<number>;
  note(message: string): void;
}

export interface Rescue {
  connected(now: number): void;
  disconnected(): void;
  /** An overlay **in OBS** gave a sign of life. One in a browser tab proves nothing. */
  heard(now: number): void;
  /** The sources were just reloaded, by this or for another reason. */
  reloaded(now: number): void;
  /** The scene on air changed: a source shut down while hidden is starting only now. */
  sceneChanged(now: number): void;
  /** Called on whatever reaches the page, a key or a word from OBS. */
  check(now: number): void;
}

/**
 * Reloads the sources in OBS when none of them answers.
 *
 * OBS started before the internet did leaves a browser source on nothing at
 * all: no script runs in it, so nothing in it will ever try again. This page is
 * the only one left that can, over the loopback.
 *
 * No timer, like everything on the capture page: in the background one would
 * tick once a minute at best. Keys and OBS messages arrive unthrottled, and a
 * key being pressed is the moment the overlay is missed anyway.
 */
export function createRescue(options: RescueOptions): Rescue {
  /** Since when nothing in OBS has answered; `null` while OBS itself is away. */
  let quietSince: number | null = null;
  let lastEvent = 0;
  let lastReload = Number.NEGATIVE_INFINITY;
  /** Replaced each time an overlay answers: whoever holds the old one is late. */
  let outage = { told: false };
  /** A server that never answers can hold a try for longer than a minute. */
  let trying = false;
  let askedAt = Number.NEGATIVE_INFINITY;

  async function rescue() {
    const current = outage;
    const since = quietSince;
    const names = await options.scan();
    if (!names || names.length === 0 || !(await options.reachable())) return;
    // An overlay answered, the scene changed or OBS went away meanwhile: the
    // silence this try was about is over.
    if (outage !== current || quietSince !== since) return;
    const reloaded = await options.reload(names);
    if (reloaded === 0 || current.told) return;
    current.told = true;
    options.note(RESCUE_LINE);
  }

  return {
    connected(now) {
      quietSince = now;
      lastEvent = now;
    },
    disconnected() {
      quietSince = null;
    },
    heard(now) {
      if (quietSince !== null) quietSince = now;
      lastEvent = now;
      outage = { told: false };
    },
    reloaded(now) {
      lastReload = now;
    },
    sceneChanged(now) {
      if (quietSince !== null) quietSince = now;
    },
    check(now) {
      if (quietSince === null) return;
      // Silence counts only while this page was there to hear it. After the PC
      // slept, the key that wakes it arrives before the overlay's next beat,
      // and hours of "silence" would reload a source that is perfectly well.
      if (now - lastEvent > SILENCE_MS) quietSince = now;
      lastEvent = now;
      const due = Math.max(quietSince + SILENCE_MS, lastReload + RETRY_MS);
      if (trying || now < due - ANSWER_MS) return;
      // Never on silence alone: asked first, before every single try.
      if (askedAt < due - ANSWER_MS) {
        askedAt = now;
        options.ask();
        return;
      }
      if (now < due || now - askedAt < ANSWER_MS) return;
      lastReload = now;
      trying = true;
      void rescue().finally(() => (trying = false));
    },
  };
}
