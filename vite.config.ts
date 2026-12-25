import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative asset paths so the build works at any sub-path (e.g. GitHub Pages /fred-dastaire/).
  base: './',
  test: {
    include: ['src/**/*.test.ts'],
  },
});
