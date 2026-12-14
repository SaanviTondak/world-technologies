import { test, expect } from '@playwright/test';
test('overview, navigation and mobile layout', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sales overview' })).toBeVisible();
  await expect(page.getByText('Demo mode', { exact: true })).toBeVisible();
  await page.screenshot({ path: '.data/overview-desktop.png', fullPage: true });
  for (const name of [
    'Leads',
    'Calls',
    'Campaigns',
    'Follow-ups & inbox',
    'Meetings & tasks',
    'Agent & knowledge',
    'Settings',
  ]) {
    await page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('navigation').getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sales overview' })).toBeVisible();
  await page.screenshot({
    path: '.data/overview-mobile.png',
    animations: 'disabled',
    fullPage: true,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  expect(errors).toEqual([]);
});
test('CSV → reviewed lead → campaign → simulated call → draft → reply → task and meeting request', async ({
  page,
}) => {
  const tag = Date.now().toString().slice(-8);
  const company = `Example E2E ${tag} (fictional)`;
  const person = `Robin ${tag}`;
  const campaign = `Enquiry E2E ${tag}`;
  await page.goto('/?view=leads');
  await page.getByRole('button', { name: 'Import CSV', exact: true }).click();
  await page
    .getByLabel('CSV content')
    .fill(
      `company,name,email,phone,service,basis\n${company},${person},owner${tag}@example.test,+12025550182,RO maintenance,Explicit fictional enquiry`,
    );
  await page.getByRole('button', { name: 'Validate & preview' }).click();
  await expect(page.getByText('Ready for review', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Import 1 leads', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByLabel('Search leads').fill(company);
  await page.getByRole('button', { name: company, exact: false }).first().click();
  await page.getByRole('button', { name: 'Edit details' }).click();
  await page.getByLabel('voice contact permitted').check();
  await page.getByLabel('email contact permitted').check();
  await page.getByRole('button', { name: 'Save lead', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page
    .getByRole('navigation')
    .getByRole('button', { name: 'Campaigns', exact: true })
    .click();
  await page.getByRole('button', { name: 'New campaign' }).click();
  await page.getByLabel('Campaign name').fill(campaign);
  await page.getByLabel('Conversation type').selectOption('enquiry');
  await page.getByRole('button', { name: 'Create draft campaign' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('navigation').getByRole('button', { name: 'Leads', exact: true }).click();
  await page.getByLabel('Search leads').fill(company);
  await page.getByRole('checkbox', { name: `Select ${company}`, exact: true }).check();
  await page.getByRole('button', { name: 'Add 1 to campaign' }).click();
  await page.getByLabel('Campaign', { exact: true }).selectOption({ label: campaign });
  await page.getByRole('button', { name: 'Add selected leads' }).click();
  await page
    .getByRole('navigation')
    .getByRole('button', { name: 'Campaigns', exact: true })
    .click();
  const card = page
    .locator('.campaign-card')
    .filter({ has: page.getByRole('heading', { name: campaign, exact: true }) });
  await card.getByRole('button', { name: 'Review & dry run' }).click();
  await expect(page.getByText('Eligible', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Start demo campaign' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('navigation').getByRole('button', { name: 'Calls', exact: true }).click();
  await page.getByLabel('Search calls').fill(company);
  await expect(page.getByRole('table').getByText('qualified', { exact: true })).toBeVisible({
    timeout: 20000,
  });
  await page.getByRole('button', { name: company, exact: false }).first().click();
  await expect(page.getByRole('heading', { name: 'Speaker-labelled transcript' })).toBeVisible();
  await expect(
    page.getByText('We are planning for next month.', { exact: false }).first(),
  ).toBeVisible();
  await expect(page.getByText('Simulated call · audio unavailable')).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page
    .getByRole('navigation')
    .getByRole('button', { name: 'Follow-ups & inbox', exact: true })
    .click();
  const msg = page.locator('.message-row').filter({ hasText: person }).first();
  await msg.click();
  await expect(page.getByRole('dialog').getByText('draft', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Approve simulated delivery' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.message-row').filter({ hasText: person }).first()).toContainText(
    'simulated-delivered',
    { timeout: 20000 },
  );
  await page.locator('.message-row').filter({ hasText: person }).first().click();
  await page
    .getByLabel('Simulate a customer reply')
    .fill('Please arrange an engineer discussion next week.');
  await page.getByRole('button', { name: 'Simulate reply', exact: true }).click();
  await page
    .getByRole('navigation')
    .getByRole('button', { name: 'Meetings & tasks', exact: true })
    .click();
  await expect(
    page.locator('.task-row').filter({ hasText: company }).filter({ hasText: 'Reply received' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Request meeting', exact: true }).click();
  await page
    .getByLabel('Contact', { exact: true })
    .selectOption({ label: `${company} · ${person}` });
  await page
    .getByLabel('Requested start')
    .fill(new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10) + 'T10:00');
  await page.getByRole('button', { name: 'Save pending request' }).click();
  await expect(page.locator('.meeting-card').filter({ hasText: company })).toContainText(
    'Pending request',
  );
  await page.reload();
  await expect(page.locator('.meeting-card').filter({ hasText: company })).toContainText(
    'Pending request',
  );
});
test('API rejects cross-origin mutation and unauthenticated public webhooks in demo', async ({
  request,
}) => {
  const r = await request.post('/api/workspace', {
    headers: { Origin: 'https://attacker.invalid' },
    data: { action: 'createLead', data: {} },
  });
  expect(r.status()).toBe(403);
  const w = await request.post('/api/webhooks/vapi', {
    data: { message: { type: 'status-update' } },
  });
  expect(w.status()).toBe(403);
});
