import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// The first style lookup in a jsdom window is slow: about 500 ms on a busy machine, then 20 ms.
// getByRole needs it. Do it here, or it uses up the 1000 ms of the first waitFor in the file.
// A test file with the node environment has no window.
if (typeof window !== 'undefined') window.getComputedStyle(document.body);

afterEach(() => {
  cleanup();
});
