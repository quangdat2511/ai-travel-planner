import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Vitest exits with code 1 when no test file matches. Keep it that way:
// a check that passes with no tests cannot fail.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
    include: ['test/**/*.test.{ts,tsx}'],
    // getByRole computes styles in jsdom, and that keeps a CPU core busy. With one worker for each
    // logical core, the workers slow each other down, and a 1000 ms waitFor can end too early.
    maxWorkers: '50%',
    // The longest test needs 4 to 6 s of real CPU work on a busy laptop. The limit of waitFor
    // stays at 1000 ms, so a test that forgets to wait still fails.
    testTimeout: 15_000,
  },
});
