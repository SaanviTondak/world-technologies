import { test, expect } from '@playwright/test';
test('overview, navigation and mobile layout', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?view=overview');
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

test('agent desk owns intake, queues, call and follow-up; only engineering needs a human', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Agent desk', exact: true })).toBeVisible();
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith('/api/workspace') &&
      r.request().method() === 'POST' &&
      r.request().postDataJSON()?.action === 'demoAutopilot',
  );
  await page.getByRole('button', { name: 'Run agent demonstration' }).click();
  const result = await (await response).json();
  expect(result.ids).toHaveLength(2);
  let snapshot: any;
  await expect
    .poll(
      async () => {
        snapshot = await (await page.request.get('/api/workspace')).json();
        return snapshot.messages.some(
          (m: any) => m.contact_id === result.ids[0] && m.data.status === 'simulated-delivered',
        );
      },
      { timeout: 30000 },
    )
    .toBe(true);
  const info = snapshot.contacts.find((c: any) => c.id === result.ids[0]);
  const engineering = snapshot.contacts.find((c: any) => c.id === result.ids[1]);
  expect(snapshot.tasks.filter((t: any) => t.contact_id === info.id)).toHaveLength(0);
  expect(
    snapshot.tasks.filter((t: any) => t.contact_id === engineering.id && t.data.agentHandoff),
  ).toHaveLength(1);
  await expect(page.getByRole('row').filter({ hasText: info.data.company })).toContainText(
    'Monitor replies',
    { timeout: 15000 },
  );
  await expect(
    page.locator('.agent-case').filter({ hasText: engineering.data.company }),
  ).toContainText('Needs human');
  await page.screenshot({ path: '.data/agent-desk-desktop.png', fullPage: true });
  await page.reload();
  await expect(page.getByRole('row').filter({ hasText: info.data.company })).toContainText(
    'Monitor replies',
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: '.data/agent-desk-mobile.png',
    fullPage: true,
    animations: 'disabled',
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('discovery demo finds a business and hands it to outreach without manual lead or campaign creation', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  const panel = page.getByRole('region', { name: 'Prospect discovery' });
  await expect(
    panel.getByRole('heading', { name: 'Find new prospects automatically' }),
  ).toBeVisible();
  await panel.getByRole('button', { name: 'Discovery rules', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Prospect discovery rules');
  await expect(page.getByLabel('Target industry keywords')).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith('/api/workspace') &&
      r.request().method() === 'POST' &&
      r.request().postDataJSON()?.action === 'demoDiscovery',
  );
  await panel.getByRole('button', { name: 'Try discovery demo', exact: true }).click();
  const result = await (await response).json();
  expect(result.error).toBeUndefined();
  expect(result.tag).toBeTruthy();
  let snapshot: any, lead: any;
  await expect
    .poll(
      async () => {
        snapshot = await (await page.request.get('/api/workspace')).json();
        lead = snapshot.contacts.find((c: any) => c.data.discoveryHost?.includes(result.tag));
        return (
          !!lead &&
          snapshot.messages.some(
            (m: any) => m.contact_id === lead.id && m.data.status === 'simulated-delivered',
          )
        );
      },
      { timeout: 30000 },
    )
    .toBe(true);
  expect(snapshot.tasks.filter((t: any) => t.contact_id === lead.id)).toHaveLength(0);
  const row = panel.getByRole('row').filter({ hasText: lead.data.company });
  await expect(row).toContainText('Admitted', { timeout: 10000 });
  await row.locator('summary').click();
  await expect(row).toContainText('Singapore food manufacturing');
  await page.screenshot({ path: '.data/discovery-desktop.png', fullPage: true });
  await panel.getByRole('button', { name: 'Pause discovery', exact: true }).click();
  await expect(panel.getByText('Discovery paused', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Discovery rules', exact: true }).click();
  await page.getByLabel('Maximum pages per run', { exact: true }).fill('4');
  await page.getByRole('button', { name: 'Save discovery rules', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const saved = await (await page.request.get('/api/workspace')).json();
  expect(saved.settings[0].data.discovery.maxPages).toBe(4);
  expect(saved.settings[0].data.discovery.enabled).toBe(false);
  await page.reload();
  await expect(panel.getByText('Discovery paused', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: '.data/discovery-mobile.png',
    fullPage: true,
    animations: 'disabled',
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
