/**
 * What a page loads, worked out from the build itself (`vite.config.ts`).
 *
 * Followed from the page: a file is loaded if something already loaded names
 * it. A list kept by hand would miss the first font added after it, and the
 * copy would open with that one thing broken, on the one day it is needed.
 *
 * `files` maps every served path to its text, or `null` for what names nothing
 * (a font, an image). Pages are never followed into: the capture writes the
 * overlay's address without loading it.
 */
export function loadedBy(page: string, files: ReadonlyMap<string, string | null>): string[] {
  const found = new Set<string>([page]);
  for (const path of found) {
    const text = files.get(path);
    if (!text) continue;
    for (const candidate of files.keys()) {
      if (!candidate.endsWith('.html') && text.includes(nameIn(candidate))) found.add(candidate);
    }
  }
  found.delete(page);
  return [...found].sort();
}

/** Built files name each other relatively; the public ones go by their full path. */
function nameIn(path: string): string {
  return path.startsWith('/assets/') ? path.slice('/assets/'.length) : path;
}
