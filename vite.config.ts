// `defineConfig` comes from `vitest/config`, not from `vite`: that is what
// types the `test` key below. The Vite configuration itself is unchanged.
import { defineConfig, type Plugin } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { svelteTesting } from '@testing-library/svelte/vite';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CopyManifest } from './src/worker/copy.ts';
import { loadedBy } from './src/worker/manifest.ts';

/**
 * What the diagnostics panel calls itself (spec §11).
 *
 * A bug report that cannot name its build is a report about an unknown
 * program. `package.json`'s version is bumped by hand at release time, so it
 * can still lag the tag between a version bump and its release commit; the
 * image passes the git tag in as a build argument to close that gap, and a
 * local build says `dev`, truthfully.
 */
// `||`, not `??`: Docker turns `--build-arg VITE_BUILD=` into the empty
// string rather than leaving it unset, and `??` lets that through. The panel
// would then render "Halcyon " with nothing after it — the anonymous build
// this whole mechanism exists to prevent.
const BUILD = process.env.VITE_BUILD || 'dev';

/**
 * The home page names the same build in its footer, and it is the one page
 * with no script to read `__BUILD__` from. Vite lets the HTML carry a
 * placeholder instead: `%BUILD%` is replaced here, at build time and in the
 * dev server alike, so the footer costs the page no bundle. A tag gets its
 * `v`; a build that is not one — `dev`, a bare sha — is shown as it is.
 */
const BUILD_STAMP = /^\d/.test(BUILD) ? `v${BUILD}` : BUILD;

/**
 * The home page's stylesheet, inlined into each language version of the page.
 *
 * Inline rather than linked, as it has been since the page was transcribed
 * from the canvas: the first paint waits for no second request. One file
 * rather than a copy per language, since the French page arrived on
 * 2026-09-16 and eight hundred lines of CSS maintained twice would drift by
 * the second edit. `%HOME_STYLE%` marks where each page wants it.
 */
const HOME_STYLE = resolve(import.meta.dirname, 'src/styles/home.css');

function stampHomePage(): Plugin {
  return {
    name: 'halcyon:build-stamp',
    transformIndexHtml(html) {
      // Read on every transform, so the dev server picks up an edit to the
      // stylesheet on the next reload of the page. A function, not a string,
      // as the replacement: `$` sequences in CSS would otherwise be read as
      // replacement patterns.
      const style = () => `<style>\n${readFileSync(HOME_STYLE, 'utf8')}    </style>`;
      return html.replaceAll('%BUILD%', BUILD_STAMP).replaceAll('%HOME_STYLE%', style);
    },
  };
}

/** The pages kept on the PC for a start without internet. The home page is not one. */
const COPIED_PAGES = ['/capture.html', '/overlay.html'];

/** Files that can name another one. The rest is fonts and images. */
const TEXT = /\.(html|js|css|svg|webmanifest)$/;

/**
 * Tells the service worker what each page loads (`src/worker/copy.ts`).
 *
 * After every other plugin, once the hashed names are final and the pages
 * written: the list is read off what is about to be served, public files
 * included, never kept by hand.
 */
function listCopiedFiles(): Plugin {
  let publicDir = '';
  return {
    name: 'halcyon:copied-files',
    enforce: 'post',
    configResolved(config) {
      publicDir = config.publicDir;
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const worker = bundle['sw.js'];
        if (worker?.type !== 'chunk') return this.error('the service worker was not built');
        // Registered as a classic script, where an `import` is a syntax error
        // that no page would ever report.
        if (worker.imports.length > 0) return this.error('sw.js must stand alone');

        const contents = new Map<string, string | Uint8Array>();
        for (const entry of readdirSync(publicDir, { recursive: true, withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const file = resolve(entry.parentPath, entry.name);
          contents.set(file.slice(publicDir.length).replaceAll('\\', '/'), readFileSync(file));
        }
        for (const [name, output] of Object.entries(bundle)) {
          if (output === worker) continue;
          contents.set(`/${name}`, output.type === 'chunk' ? output.code : output.source);
        }
        const texts = new Map(
          [...contents].map(([path, content]) => [
            path,
            TEXT.test(path) ? Buffer.from(content).toString('utf8') : null,
          ]),
        );

        const files: CopyManifest['files'] = {};
        // The worker's code is part of the version: a fix to it alone must not
        // write over the copy the worker it replaces is still serving.
        const hash = createHash('sha256').update(worker.code);
        for (const page of COPIED_PAGES) {
          if (!contents.has(page)) return this.error(`${page} was not built`);
          files[page] = loadedBy(page, texts);
          for (const path of [page, ...files[page]]) hash.update(path).update(contents.get(path)!);
        }
        const manifest: CopyManifest = { version: hash.digest('hex').slice(0, 16), files };
        const code = worker.code.replaceAll('__HALCYON_COPY__', () => JSON.stringify(manifest));
        if (code === worker.code) return this.error('sw.js has no list to fill in');
        worker.code = code;
      },
    },
  };
}

/**
 * `npm run preview` answers with the headers of the image.
 *
 * Read from the very files nginx includes. The service worker lives or dies by
 * its policy, and the copies it makes keep the headers they came with: tried
 * under any others, a start without internet proves nothing.
 */
function serveImageHeaders(): Plugin {
  const headersIn = (file: string) =>
    [
      ...readFileSync(resolve(import.meta.dirname, 'docker', file), 'utf8').matchAll(
        /^add_header (\S+) "(.*)" always;$/gm,
      ),
    ].map(([, name, value]) => [name!, value!] as const);
  return {
    name: 'halcyon:image-headers',
    configurePreviewServer(server) {
      const page = headersIn('security-headers.conf');
      const worker = headersIn('service-worker-headers.conf');
      server.middlewares.use((request, response, next) => {
        const path = (request.url ?? '/').split('?')[0]!;
        for (const [name, value] of path === '/sw.js' ? worker : page) {
          response.setHeader(name, value);
        }
        response.setHeader(
          'Cache-Control',
          path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [svelte(), svelteTesting(), stampHomePage(), listCopiedFiles(), serveImageHeaders()],
  // A port of our own, and no other if it is taken: a service worker stays
  // registered on the origin it came from, and Vite's default port is one that
  // every other project is previewed on.
  preview: { port: 8917, strictPort: true },
  define: { __BUILD__: JSON.stringify(BUILD) },
  build: {
    rollupOptions: {
      // Two application entries, compiled separately: the editor code never
      // reaches the bundle OBS keeps loaded (spec §5.1). `home` joins them as a
      // scriptless static page — it produces no bundle and weighs on neither —
      // and `homeFr` is the same page in French, served under `/fr/`.
      input: {
        home: resolve(import.meta.dirname, 'index.html'),
        homeFr: resolve(import.meta.dirname, 'fr/index.html'),
        capture: resolve(import.meta.dirname, 'capture.html'),
        overlay: resolve(import.meta.dirname, 'overlay.html'),
        sw: resolve(import.meta.dirname, 'src/worker/sw.ts'),
      },
      output: {
        // At the root and under a fixed name: a worker can only answer for
        // what sits at or below its own path, and browsers look for its next
        // version at the address of the last one.
        entryFileNames: ({ name }) => (name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
        // Rollup names a shared chunk after one of the modules inside it, and
        // that name is chosen by the bundler, not by meaning: importing a
        // stylesheet from both entry points was enough to make the 47 kB
        // Svelte runtime appear as `fonts-broadcast.js`. Anyone reading a
        // network tab would have concluded the fonts weighed 47 kB.
        chunkFileNames: 'assets/shared-[hash].js',
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/test/setup.ts'],
    coverage: {
      provider: 'v8',
      // Everything coverage would otherwise count against itself: the tests,
      // their shared fixtures, component harnesses that exist only to be
      // rendered by a test, and ambient type declarations with no runtime body.
      exclude: ['src/**/*.test.ts', 'src/test/**', 'src/**/*.harness.svelte', 'src/**/*.d.ts'],
    },
  },
});
