// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { ANSWER_MS, createRescue, RESCUE_LINE, RETRY_MS, SILENCE_MS } from './rescue';

function setup(names: readonly string[] | null = ['Keys overlay']) {
  const scan = vi.fn(async () => names);
  const reload = vi.fn(async (list: readonly string[]) => list.length);
  const reachable = vi.fn(async () => true);
  const note = vi.fn();
  const ask = vi.fn();
  const rescue = createRescue({ ask, scan, reachable, reload, note });
  /** Someone typing: something reaches the page every second. */
  const type = async (from: number, to: number) => {
    for (let now = from; now <= to; now += 1000) {
      rescue.check(now);
      await settle();
    }
  };
  return { rescue, ask, scan, reachable, reload, note, type };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('createRescue', () => {
  it('reloads our sources once OBS has been silent for ten seconds', async () => {
    const { rescue, reload, note, type } = setup();
    rescue.connected(0);

    await type(1000, SILENCE_MS - 1000);
    expect(reload).not.toHaveBeenCalled();
    await type(SILENCE_MS, SILENCE_MS);
    expect(reload).toHaveBeenCalledExactlyOnceWith(['Keys overlay']);
    expect(note).toHaveBeenCalledExactlyOnceWith(RESCUE_LINE);
  });

  it('tries again every minute at most, and says so once', async () => {
    const { rescue, reload, note, type } = setup();
    rescue.connected(0);

    await type(1000, SILENCE_MS + RETRY_MS - 1000);
    expect(reload).toHaveBeenCalledTimes(1);
    await type(SILENCE_MS + RETRY_MS, SILENCE_MS + 2 * RETRY_MS);
    expect(reload).toHaveBeenCalledTimes(3);
    expect(note).toHaveBeenCalledTimes(1);
  });

  it('never reloads while one overlay in OBS answers', async () => {
    const { rescue, scan, type } = setup(['Keys overlay', 'A mute one']);
    rescue.connected(0);
    for (let now = 0; now < 5 * RETRY_MS; now += 2000) {
      rescue.heard(now);
      await type(now, now + 1000);
    }

    expect(scan).not.toHaveBeenCalled();
  });

  it('leaves alone a hidden overlay, which beats once a minute but answers when asked', async () => {
    const { rescue, ask, scan, note, type } = setup();
    rescue.connected(0);
    let at = 0;
    ask.mockImplementation(() => rescue.heard(at));
    for (at = 1000; at <= 5 * RETRY_MS; at += 1000) await type(at, at);

    expect(ask).toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
    expect(note).not.toHaveBeenCalled();
  });

  it('asks before every try, and leaves time to answer when the keys are far apart', async () => {
    const { rescue, ask, reload, type } = setup();
    rescue.connected(0);
    await type(4000, 4000);
    // Silent for long enough, but nobody was asked.
    await type(SILENCE_MS + 1000, SILENCE_MS + 1000);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    await type(SILENCE_MS + 1000 + ANSWER_MS, SILENCE_MS + 1000 + ANSWER_MS);
    expect(reload).toHaveBeenCalledTimes(1);

    await type(17_000, 16_000 + RETRY_MS);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('stops as soon as an overlay answers, and speaks again at the next outage', async () => {
    const { rescue, reload, note, type } = setup();
    rescue.connected(0);
    await type(1000, SILENCE_MS);

    rescue.heard(12_000);
    await type(13_000, 21_000);
    expect(reload).toHaveBeenCalledTimes(1);

    await type(22_000, SILENCE_MS + RETRY_MS);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(note).toHaveBeenCalledTimes(2);
  });

  it('gives up when an overlay answers while OBS is listing its sources', async () => {
    const { rescue, scan, reload, note } = setup();
    let answer!: (names: string[]) => void;
    scan.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    rescue.connected(0);
    rescue.check(5000);
    rescue.check(SILENCE_MS);

    rescue.heard(SILENCE_MS + 1);
    answer(['Keys overlay']);
    await settle();
    expect(reload).not.toHaveBeenCalled();
    expect(note).not.toHaveBeenCalled();
  });

  it('leaves the sources alone without a server, and reloads them once it is back', async () => {
    const { rescue, reachable, reload, note, type } = setup();
    reachable.mockResolvedValue(false);
    rescue.connected(0);
    await type(1000, 5 * RETRY_MS);
    expect(reload).not.toHaveBeenCalled();
    expect(note).not.toHaveBeenCalled();

    reachable.mockResolvedValue(true);
    await type(5 * RETRY_MS + 1000, 6 * RETRY_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(note).toHaveBeenCalledTimes(1);
  });

  it('runs one try at a time, however long the server takes', async () => {
    const { rescue, reachable, reload, type } = setup();
    let answer!: (value: boolean) => void;
    reachable.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    rescue.connected(0);
    await type(1000, 4 * RETRY_MS);
    expect(reachable).toHaveBeenCalledTimes(1);

    answer(true);
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('gives a source ten seconds from the scene change that starts it', async () => {
    const { rescue, scan, reachable, reload, type } = setup();
    rescue.connected(0);
    await type(1000, 8000);
    rescue.sceneChanged(8000);
    await type(9000, 17_000);
    expect(scan).not.toHaveBeenCalled();

    // The same while a try is under way.
    let answer!: (value: boolean) => void;
    reachable.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await type(18_000, 18_000);
    rescue.sceneChanged(18_500);
    answer(true);
    await settle();
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not take the hours the PC slept for a silent overlay', async () => {
    const { rescue, reload, type } = setup();
    rescue.connected(0);
    rescue.heard(2000);
    const woken = 8 * 3600_000;

    rescue.check(woken);
    rescue.heard(woken + 2000);
    await type(woken + 3000, woken + SILENCE_MS);
    expect(reload).not.toHaveBeenCalled();
  });

  it('counts a reload made for another reason as a try', async () => {
    const { rescue, reload, type } = setup();
    rescue.connected(0);
    rescue.reloaded(5000);

    await type(6000, 5000 + RETRY_MS - 1000);
    expect(reload).not.toHaveBeenCalled();
    await type(5000 + RETRY_MS, 5000 + RETRY_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('says nothing when there is no source of ours, no answer, or no reload taken', async () => {
    for (const names of [[], null]) {
      const { rescue, reload, note, type } = setup(names);
      rescue.connected(0);
      await type(1000, SILENCE_MS);
      expect(reload).not.toHaveBeenCalled();
      expect(note).not.toHaveBeenCalled();
    }

    const { rescue, reload, note, type } = setup();
    reload.mockResolvedValueOnce(0);
    rescue.connected(0);
    await type(1000, SILENCE_MS);
    expect(note).not.toHaveBeenCalled();
    // Not told yet, so the try that takes is the one that says it.
    await type(SILENCE_MS + 1000, SILENCE_MS + RETRY_MS);
    expect(note).toHaveBeenCalledTimes(1);
  });

  it('waits for OBS, and gives it ten seconds from the moment it is back', async () => {
    const { rescue, scan, type } = setup();
    await type(0, 30_000);
    rescue.connected(31_000);
    rescue.disconnected();
    await type(32_000, 60_000);
    expect(scan).not.toHaveBeenCalled();

    rescue.connected(61_000);
    await type(62_000, 70_000);
    expect(scan).not.toHaveBeenCalled();
    await type(71_000, 71_000);
    expect(scan).toHaveBeenCalledTimes(1);
  });
});
