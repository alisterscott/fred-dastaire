import { execSync } from 'node:child_process';
import { defineConfig } from 'vitest/config';

/** Which build this is: the git commit and the date. Shown on the page, and written to version.json for the update check. */
function buildInfo() {
  let version = 'dev';
  try {
    version = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    // Not a git checkout: keep 'dev'.
  }
  return { version, date: new Date().toISOString().slice(0, 10) };
}

const build = buildInfo();

export default defineConfig({
  // Relative asset paths so the build works at any sub-path (e.g. GitHub Pages /fred-dastaire/).
  base: './',
  define: {
    __BUILD__: JSON.stringify(build),
  },
  plugins: [
    {
      name: 'version-file',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify(build) });
      },
    },
  ],
  test: {
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
  },
});
