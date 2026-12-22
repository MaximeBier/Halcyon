// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { loadedBy } from './manifest';

const files = new Map<string, string | null>([
  ['/capture.html', '<script src="/assets/capture-a.js"></script><link href="/site.webmanifest">'],
  ['/overlay.html', '<script src="/assets/overlay-b.js"></script>'],
  [
    '/assets/capture-a.js',
    'import"./shared-c.js";img("/logo/mark.svg");url("/overlay.html?port=")',
  ],
  ['/assets/overlay-b.js', 'import"./shared-c.js"'],
  ['/assets/shared-c.js', 'css("assets/sheet-d.css")'],
  ['/assets/sheet-d.css', '@font-face{src:url(/assets/face-e.woff2)}'],
  ['/assets/face-e.woff2', null],
  ['/assets/home-f.css', ''],
  ['/logo/mark.svg', '<svg/>'],
  ['/site.webmanifest', '{"icons":[{"src":"/icons/192.png"}]}'],
  ['/icons/192.png', null],
  ['/og.png', null],
]);

describe('loadedBy', () => {
  it('follows a page through its scripts, their sheets, and the fonts in those', () => {
    expect(loadedBy('/overlay.html', files)).toEqual([
      '/assets/face-e.woff2',
      '/assets/overlay-b.js',
      '/assets/shared-c.js',
      '/assets/sheet-d.css',
    ]);
  });

  it('takes the public files the page names, and what those name', () => {
    expect(loadedBy('/capture.html', files)).toEqual(
      expect.arrayContaining(['/logo/mark.svg', '/site.webmanifest', '/icons/192.png']),
    );
  });

  it('never enters another page, even one whose address is written down', () => {
    const loaded = loadedBy('/capture.html', files);
    expect(loaded).not.toContain('/overlay.html');
    expect(loaded).not.toContain('/assets/overlay-b.js');
  });

  it('leaves out what nothing on the page names', () => {
    const loaded = loadedBy('/capture.html', files);
    expect(loaded).not.toContain('/og.png');
    expect(loaded).not.toContain('/assets/home-f.css');
  });
});
