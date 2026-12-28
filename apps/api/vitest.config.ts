import { defineConfig } from 'vitest/config';

// Two projects, one command each:
//   npm run test           -> unit
//   npm run test:contract  -> contract (docs/contract/*.md)
// Vitest exits with code 1 when a project finds no test file. Keep it that way:
// a check that passes with no tests cannot fail.
export default defineConfig({
  test: {
    // Each PGlite database (WebAssembly) keeps more than one CPU core busy while it starts. With
    // one worker for each logical core, the workers slow each other down, and the run takes longer.
    maxWorkers: '50%',
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['test/unit/**/*.test.ts'],
          // Builds one empty PGlite database for the run. test/support/pglite.ts copies it.
          globalSetup: ['test/support/pglite-template.ts'],
          // A beforeAll hook that applies every migration shares the CPU with the other workers.
          hookTimeout: 60_000,
        },
      },
      {
        extends: true,
        test: { name: 'contract', include: ['test/contract/**/*.test.ts'] },
      },
    ],
  },
});
