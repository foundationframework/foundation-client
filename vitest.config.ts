import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defineConfig } from 'vitest/config';

/**
 * Source files in this package are written with explicit `.js` specifiers (ESM convention,
 * `verbatimModuleSyntax`), but the actual files on disk are `.ts`. Vite does not rewrite a
 * relative `.js` specifier to `.ts` for files outside its own dependency crawl, so this
 * plugin closes the gap and the tests resolve against the real source rather than the
 * built `dist/` -- keeping the tests a faithful check of what ships.
 *
 * Tests live at different depths (tests/i18n/, __tests__/), so a single `..` is not enough:
 * the resolver walks up from the importer to the package root (the directory holding
 * package.json) and tries <root>/src/<source> at every level.
 */
function foundationClientSourceResolver() {
  return {
    name: 'ottili-foundation-client-source-resolver',
    resolveId(source: string, importer: string | undefined) {
      if (!importer || !source.startsWith('.')) return null;
      const candidates: string[] = [];
      let dir = dirname(importer);
      for (let depth = 0; depth < 8; depth += 1) {
        const bare = join(dir, source);
        candidates.push(bare);
        if (source.endsWith('.js')) candidates.push(bare.slice(0, -3) + '.ts');
        if (existsSync(join(dir, 'package.json'))) {
          const stripped = source.replace(/^\.\.\//, '').replace(/^\.\//, '');
          const srcVariant = join(dir, 'src', stripped);
          candidates.push(srcVariant);
          if (source.endsWith('.js')) candidates.push(srcVariant.slice(0, -3) + '.ts');
        }
        const parent = dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
      for (const candidate of candidates) {
        if (existsSync(candidate)) return candidate;
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [foundationClientSourceResolver()],
  resolve: {
    alias: {
      '@ottili/foundation-client': fileURLToPath(new URL('./src', import.meta.url)),
      '@ottili/foundation-core': fileURLToPath(new URL('../foundation-core/src', import.meta.url)),
      '@ottili/foundation-contracts': fileURLToPath(new URL('../foundation-contracts/src', import.meta.url)),
      '@ottili/foundation-design': fileURLToPath(new URL('../foundation-design/src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/i18n/**/*.test.ts'],
  },
});
