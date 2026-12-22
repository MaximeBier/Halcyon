import { isResolvedConfig, isStyleValue } from '../config/validate';
import type { ResolvedConfig } from '../config/schema';
import { MAX_TRAVEL } from '../keyboard/analog-report';

/**
 * Bumped when the shape on the wire changes, so that an overlay left open
 * across a deployment is told to reload rather than quietly rendering nothing
 * it recognises (spec §11, `onForeignVersion`).
 *
 * 4 since 2026-08-25: `restVisibility` became a per-key property, so it left
 * the root of `ResolvedConfig` for `keys[].style`. A v3 overlay validates the
 * root field and rejects the whole configuration; a v4 overlay handed a v3
 * message would read `undefined` on every key. Neither can be told apart from
 * a broken overlay without this number.
 *
 * 5 since 2026-09-05: `borderColor` made the same move down to the keys, and
 * `radius` the opposite one up to the root. Same two failure modes, in both
 * directions at once.
 *
 * Not bumped on 2026-09-15 for `here` and `gone`: two new types, no shape
 * changed. A v5 overlay drops a type it does not know without a word, which is
 * the right outcome for a message it was never meant to read, and a bump
 * would have reloaded every source in OBS for nothing.
 *
 * 6 since 2026-11-04: `fontFamily` and `fontWeight` left `keys[].style` for
 * the root, beside two new root fields, `labelSize` and `labelOutline` — and
 * `hello` and `beat` gained `missingFont` the same day, under the same number.
 *
 * 7 since 2026-11-05: `fontFamily` and `fontWeight` went back down to
 * `keys[].style`, a key being allowed a face of its own again — and
 * `missingFont` became `missingFonts`, a list, under the same number.
 */
export const PROTOCOL_VERSION = 7;

/** [matrix index, travel 0..1023, actuation]. `active` is always transmitted. */
export type FrameKey = readonly [id: number, travel: number, active: 0 | 1];

/** A family an overlay cannot draw, and how many of its `total` keys ask for it. */
export type MissingFont = { family: string; keys: number; total: number };

/** More families than any layout holds keys: past this a list is not a report. */
const MAX_MISSING_FONTS = 256;

/**
 * `id` is drawn by the overlay when it loads, and travels with `browser` and
 * `missingFonts` (spec §6): counting the connected overlays (spec §11) is
 * impossible without something to tell them apart.
 */
export type HelloMessage = {
  v: typeof PROTOCOL_VERSION;
  t: 'hello';
  id: string;
  /**
   * The overlay is in an ordinary browser rather than in OBS (spec §6).
   *
   * Opening `overlay.html` to check that it works took the count from one to
   * two, and the figure was not wrong — that page *is* an overlay. It became
   * useless the instant anyone used it: no way left to tell whether the one in
   * OBS was among them. **The diagnostic tool broke the diagnostic.**
   */
  browser: boolean;
  /**
   * The families the configuration asks for and this overlay cannot draw —
   * empty in the ordinary case. Measured where it is drawn: the font has to
   * be installed on the PC running OBS, which may not be the one the profile
   * was made on.
   */
  missingFonts: readonly MissingFont[];
};
export type BeatMessage = {
  v: typeof PROTOCOL_VERSION;
  t: 'beat';
  id: string;
  browser: boolean;
  /**
   * Carried on every beat, not only on hello: hello leaves before the first
   * configuration arrives, so it can never know, and a beat sent the moment
   * the answer changes is what reports it.
   */
  missingFonts: readonly MissingFont[];
};
/**
 * Sent as the overlay page goes away. Expiry alone cannot replace it: a reload
 * draws a new id, so the page that left keeps being counted next to the one
 * that replaced it. The timeout stays as the net for departures that give no
 * warning — a crash, or OBS being killed.
 */
export type ByeMessage = { v: typeof PROTOCOL_VERSION; t: 'bye'; id: string };
/**
 * `from` is the capture page that sent this, and it is the counterpart of the
 * `id` the overlay puts on its own three messages: both ends of the bus now
 * sign what they say.
 *
 * Nothing reads it to route anything — the overlay obeys every configuration it
 * is given, as before. It exists so that a capture page can tell its own
 * broadcast from a second one's. Twenty tabs left open all publish onto the
 * same bus, the overlay follows whichever spoke last, and until this field
 * there was no way for anyone to notice: each page counted only its own frames
 * and dropped the others in silence.
 */
export type ConfigMessage = {
  v: typeof PROTOCOL_VERSION;
  t: 'config';
  from: string;
  config: ResolvedConfig;
};
export type FrameMessage = {
  v: typeof PROTOCOL_VERSION;
  t: 'frame';
  from: string;
  k: FrameKey[];
};
/**
 * A capture page saying it is still on the bus, sent in answer to an overlay's
 * beat, or when no overlay has been heard for a while. The other capture pages
 * read it as presence; an overlay reads it as a question, and beats if it has
 * missed one: hidden in OBS, its own timer comes round once a minute.
 *
 * `config` and `frame` cannot stand in for it: both go out only when something
 * moves, and a page sitting calmly on a finished layout says nothing for hours
 * while standing ready to answer the next hello with its own configuration.
 * Without this, a second page could be noticed but never seen to leave.
 */
export type HereMessage = { v: typeof PROTOCOL_VERSION; t: 'here'; from: string };
/**
 * Sent as the capture page goes away, so the others stop counting it at once
 * rather than three beats later. Expiry stays as the net for the departures
 * that give no warning — a crash, or Chrome being killed.
 */
export type GoneMessage = { v: typeof PROTOCOL_VERSION; t: 'gone'; from: string };

export type OverlayMessage =
  | HelloMessage
  | BeatMessage
  | ByeMessage
  | ConfigMessage
  | FrameMessage
  | HereMessage
  | GoneMessage;

const KNOWN_TYPES = ['hello', 'beat', 'bye', 'config', 'frame', 'here', 'gone'] as const;
/** The three the overlay sends about itself, all keyed by its id. */
const PRESENCE_TYPES: readonly string[] = ['hello', 'beat', 'bye'];
/** The four the capture page sends outwards, all signed with its own name. */
const BROADCAST_TYPES: readonly string[] = ['config', 'frame', 'here', 'gone'];

export function envelope(message: OverlayMessage): { heOverlay: OverlayMessage } {
  return { heOverlay: message };
}

function isFrameKey(value: unknown): value is FrameKey {
  if (!Array.isArray(value) || value.length !== 3) return false;
  const [id, travel, active] = value;
  // Finite is not enough: this is a trust boundary, and the protocol defines
  // both fields precisely. `id` indexes a matrix position — never a fraction,
  // never negative — and `travel` is a uint16 shifted right by 6 bits
  // (analog-report.ts), so `MAX_TRAVEL` bounds it by construction on the real
  // device. Anything outside either range cannot come from a capture page
  // speaking the protocol honestly, so it is refused here rather than trusted
  // to whatever `scene.ts`'s own clamp happens to do with it.
  return (
    Number.isInteger(id) &&
    id >= 0 &&
    Number.isFinite(travel) &&
    travel >= 0 &&
    travel <= MAX_TRAVEL &&
    (active === 0 || active === 1)
  );
}

/** One entry of `missingFonts`: a family a profile could name, and counts that fit. */
function isMissingFont(value: unknown): value is MissingFont {
  if (typeof value !== 'object' || value === null) return false;
  const { family, keys, total } = value as Record<string, unknown>;
  return (
    isStyleValue('fontFamily', family) &&
    Number.isInteger(keys) &&
    Number.isInteger(total) &&
    (keys as number) >= 1 &&
    (keys as number) <= (total as number)
  );
}

/**
 * Returns the message when it matches our version and shape, `null` otherwise.
 * Each page then silently ignores the types that do not concern it (spec §6).
 *
 * The shape is checked, not assumed: this is a trust boundary. Any client
 * connected to the same obs-websocket can emit a CustomEvent under our key, and
 * a frame whose `k` is missing would blow up the overlay's next render — a
 * failure nobody watching the configuration screen would ever notice.
 */
export function parseMessage(payload: unknown): OverlayMessage | null {
  if (typeof payload !== 'object' || payload === null) return null;

  const inner = (payload as { heOverlay?: unknown }).heOverlay;
  if (typeof inner !== 'object' || inner === null) return null;

  const { v, t } = inner as { v?: unknown; t?: unknown };
  if (v !== PROTOCOL_VERSION) return null;
  if (typeof t !== 'string' || !KNOWN_TYPES.includes(t as (typeof KNOWN_TYPES)[number]))
    return null;

  if (t === 'frame') {
    const { k } = inner as { k?: unknown };
    if (!Array.isArray(k) || !k.every(isFrameKey)) return null;
  }

  if (t === 'config') {
    const { config } = inner as { config?: unknown };
    // Fully checked, not merely "an object". The plan argued both sides are
    // built from the same repository — true of the sender we intend, and
    // nothing to do with the channel. `buildScene` reads `keys.filter` and
    // `style.radius` without a fallback, so a config shaped wrong takes the
    // overlay down for the rest of the stream.
    if (!isResolvedConfig(config)) return null;
  }

  if (PRESENCE_TYPES.includes(t)) {
    const { id } = inner as { id?: unknown };
    // An unusable id would register as an overlay keyed `undefined`: one
    // phantom listener the capture page counts forever, and the status bar
    // saying someone is watching when nobody is. On a bye it cuts the other
    // way — that is the message which removes a listener.
    if (typeof id !== 'string' || id === '') return null;
  }

  if (BROADCAST_TYPES.includes(t)) {
    const { from } = inner as { from?: unknown };
    // Required rather than defaulted, and for a sharper reason than `id`. A
    // capture page compares this against its own name to know whether it is
    // alone on the bus; a missing one would have to compare as *something*, and
    // whichever way it fell it would answer that question wrongly for one of
    // the two pages.
    if (typeof from !== 'string' || from === '') return null;
  }

  if (t === 'hello' || t === 'beat') {
    const { browser } = inner as { browser?: unknown };
    // Required rather than defaulted: a missing flag would read as `false` and
    // report an overlay inside OBS that nobody there can see. `bye` is exempt —
    // it says who is leaving, and where it was makes no difference to that.
    if (typeof browser !== 'boolean') return null;
    const { missingFonts } = inner as { missingFonts?: unknown };
    // Shown as it arrives in Diagnostics, so each family is held to what a
    // profile may name, and each count to what a count can be. Absent is
    // refused like `browser`; empty is the ordinary case.
    if (!Array.isArray(missingFonts) || missingFonts.length > MAX_MISSING_FONTS) return null;
    if (!missingFonts.every(isMissingFont)) return null;
  }

  return inner as OverlayMessage;
}

/**
 * The protocol version of a message plainly meant for us that we cannot read.
 *
 * `parseMessage` returns `null` for these, which is right for processing and
 * useless for diagnosis: an overlay left open across a deployment goes quiet
 * with nothing to say why. This serves the journal, never the pipeline.
 *
 * Answers for older versions as readily as newer ones — the common case is an
 * overlay that is *behind*, not ahead.
 */
export function foreignVersion(payload: unknown): number | null {
  if (typeof payload !== 'object' || payload === null) return null;

  const inner = (payload as { heOverlay?: unknown }).heOverlay;
  // Someone else's custom event is not our overlay on a strange protocol.
  // Saying it is would send someone reloading a page that was never ours.
  if (typeof inner !== 'object' || inner === null) return null;

  const { v } = inner as { v?: unknown };
  return typeof v === 'number' && v !== PROTOCOL_VERSION ? v : null;
}

/**
 * Whether a message is an overlay in OBS saying it is there. One open in a
 * browser tab says nothing of the source in OBS.
 */
export function overlayInObs(message: OverlayMessage): boolean {
  return (message.t === 'hello' || message.t === 'beat') && !message.browser;
}

/**
 * Whether a message we cannot read is still an overlay in OBS saying it is
 * there. `t` and `browser` have meant the same since they exist, and a wrong
 * guess costs little: this only tells a live source from a stuck one.
 */
export function foreignOverlayInObs(payload: unknown): boolean {
  if (foreignVersion(payload) === null) return false;
  const { t, browser } = (payload as { heOverlay: { t?: unknown; browser?: unknown } }).heOverlay;
  return (t === 'hello' || t === 'beat') && browser === false;
}
