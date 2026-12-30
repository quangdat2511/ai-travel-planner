import { expect, test } from '../support/test.js';

// PA#6, "Check the build": the version endpoint and the footer show the commit of the deploy.

test('the footer and the version endpoint show the same commit', async ({ visitor }) => {
  const { page, call } = visitor;
  const { body } = await call<{ commit: string; shortCommit: string }>('GET', '/v1/version');
  expect(body.commit).toMatch(/^[0-9a-f]{40}$/);
  await page.goto('/');
  const link = page.getByRole('contentinfo').getByRole('link', { name: body.shortCommit });
  await expect(link).toHaveAttribute('href', new RegExp(`/commit/${body.commit}$`));
});
