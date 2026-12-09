import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // relative, so the build works on GitHub Pages under /draw-to-3d/
  worker: { format: 'es' },
  build: { target: 'es2022', sourcemap: true },
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/bench/**/*.test.ts'],
    environment: 'node',
  },
} as any);
