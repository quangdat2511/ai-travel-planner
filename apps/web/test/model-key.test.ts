// @vitest-environment node
import { resolveConfig } from 'vite';
import { expect, it, vi } from 'vitest';

it('keeps the backend model key out of the browser build environment', async () => {
  vi.stubEnv('OPENROUTER_API_KEY', 'fake-model-key-for-test');
  vi.stubEnv('VITE_TEST_PUBLIC_VALUE', 'public-value');
  try {
    const config = await resolveConfig({ envDir: false }, 'build');

    expect(config.env.VITE_TEST_PUBLIC_VALUE).toBe('public-value');
    expect(Object.values(config.env)).not.toContain('fake-model-key-for-test');
  } finally {
    vi.unstubAllEnvs();
  }
});
