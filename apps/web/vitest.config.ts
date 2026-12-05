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
  },
});
