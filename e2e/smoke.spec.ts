import { expect, test } from '@playwright/test';

test('the dashboard shows a formatted total, not a zero', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.metric-card').first()).toBeVisible();
  // Whole dollars, as the cards show them; a leading non-zero digit rules out $0. The card reads "—"
  // until the valuation arrives, so this waits for the figure instead of reading it once.
  await expect(page.locator('.metric-card').first().locator('.metric-value')).toHaveText(/^\$[1-9][\d,]*$/);
});

test('the settings gear opens a dialog over the page, not below it', async ({ page }) => {
  await page.goto('/analytics');
  await page.getByRole('button', { name: 'Settings & Tools' }).click();

  const overlay = page.locator('.ui-dialog-backdrop').first();
  await expect(overlay).toBeVisible();
  await expect(overlay).toHaveCSS('position', 'fixed');

  const viewport = page.viewportSize();
  const overlayBox = await overlay.boundingBox();
  expect(overlayBox).not.toBeNull();
  expect(overlayBox!.height).toBeGreaterThanOrEqual(viewport!.height - 1);

  const dialogBox = await page.locator('.ui-dialog').first().boundingBox();
  expect(dialogBox).not.toBeNull();
  const centreOffset = Math.abs(dialogBox!.x + dialogBox!.width / 2 - viewport!.width / 2);
  expect(centreOffset).toBeLessThan(4);

  await page.getByRole('button', { name: 'Done' }).click();
  await expect(overlay).toHaveCount(0);
});

test.describe('portfolio dashboard', () => {
  test('the dashboard loads the seeded portfolio', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await expect(page.locator('.metric-card').first()).toBeVisible();

    // Current value, net deposits, market P/L, currency effect (FU-1).
    const cards = page.locator('.metrics-grid .metric-card');
    await expect(cards).toHaveCount(4);
    for (let i = 0; i < 4; i++) {
      await expect(cards.nth(i).locator('.metric-value')).not.toBeEmpty();
    }

    await expect(page.locator('.trade-table tbody tr')).toHaveCount(14);

    const cash = await page.locator('.balance-value').allInnerTexts();
    expect(cash.length).toBeGreaterThanOrEqual(2);
    expect(cash.join(' ')).toMatch(/R\$\s*95\.000,00/);
    expect(cash.join(' ')).toMatch(/\$\s*12,500\.00/);

    expect(errors, `console errors: ${errors.join(' | ')}`).toEqual([]);
  });

  test('adding a trade updates the ledger, the position and the cash it consumed', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.metric-card').first()).toBeVisible();

    const tradeRows = page.locator('.trade-table tbody tr');
    await expect(tradeRows).toHaveCount(14);

    await page.locator('.trade-grid select').selectOption('BTC');
    await page.locator('.trade-grid input[placeholder="0.0000"]').fill('0.01');
    await page.locator('.trade-grid').getByLabel('Price', { exact: true }).fill('1000');
    await page.getByRole('button', { name: 'Add Trade' }).click();

    await expect(tradeRows).toHaveCount(15);
    await expect(page.locator('.toast', { hasText: 'Trade recorded' })).toHaveClass(/success/);
    // Newest first.
    await expect(tradeRows.first()).toContainText('BTC');
    await expect(tradeRows.first()).toContainText('0.01');

    await expect(page.locator('.pos-table tbody tr', { hasText: 'BTC' })).toBeVisible();

    await expect(page.locator('.balance-value').filter({ hasText: '$12,490.00' })).toBeVisible();

    // Straight away, not on the next 60-second refresh.
    const btcRow = page.locator('.pos-table tbody tr', { hasText: 'BTC' }).first();
    await expect(btcRow).toContainText('0.0762');
  });

  test('the simulation and analytics pages render without a console error', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/simulation');
    await expect(page.locator('.metric-card').first()).toBeVisible();
    await expect(page.locator('.metrics-grid .metric-card')).toHaveCount(5);
    await expect(page.locator('.alloc-row').first()).toBeVisible();

    await page.goto('/analytics');
    await expect(page.getByRole('tab')).toHaveCount(4);
    await expect(page.locator('.an-hero')).toBeVisible();
    for (const tab of ['Risk', 'Cash', 'Holdings']) {
      await page.getByRole('tab', { name: tab }).click();
      await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByRole('tabpanel')).toBeVisible();
    }
    await expect(page).toHaveURL(/\?tab=holdings$/);

    expect(errors, `console errors: ${errors.join(' | ')}`).toEqual([]);
  });
});

test('no endpoint executes arbitrary SQL', async ({ request }) => {
  for (const [method, path] of [
    ['get', '/api/sql/tables'],
    ['get', '/api/sql/schema'],
    ['post', '/api/sql/query'],
  ] as const) {
    const response = await request[method](path as string);
    expect(response.status()).toBe(404);
  }
});

test('every header link resolves to a route the app serves', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.app-header')).toBeVisible();

  const hrefs = await page
    .locator('.app-nav a')
    .evaluateAll((links) => links.map((a) => (a as HTMLAnchorElement).getAttribute('href') ?? ''));
  expect(hrefs.length).toBeGreaterThan(0);
  for (const href of hrefs) {
    const response = await page.request.get(href);
    expect(response.status(), `${href} is linked from the header but does not resolve`).toBe(200);
  }
});

test('the settings modal offers exactly three tools', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings & Tools' }).click();

  await expect(page.locator('.ui-dialog .ui-tool')).toHaveCount(3);
});

test('the retired GET /api/state aggregation is really gone', async ({ request }) => {
  expect((await request.get('/api/state')).status()).toBe(404);
  expect((await request.get('/api/trades')).status()).toBe(200);
  expect((await request.get('/api/portfolio/valuation')).status()).toBe(200);
});

test('a rejected trade answers 409 for a currency conflict, and 400 for a missing field', async ({ request }) => {
  const conflict = await request.post('/api/trades', {
    data: { symbol: 'BOVA11', side: 'buy', qty: 1, price: 169.27, cashSource: 'USD' },
  });
  expect(conflict.status()).toBe(409);
  const conflictBody = await conflict.json();
  expect(typeof conflictBody.error).toBe('string');
  expect(conflictBody.error.length).toBeGreaterThan(0);
  expect(conflictBody.error).toContain('BOVA11');

  const malformed = await request.post('/api/trades', { data: { symbol: 'BTC', side: 'buy' } });
  expect(malformed.status()).toBe(400);

  const trades = await request.get('/api/trades').then((r) => r.json());
  expect(trades.some((t: { symbol: string }) => t.symbol === 'BOVA11' && t.qty === 1)).toBe(false);
});

test('a malformed backup is refused with 400 naming the row, and nothing is replaced', async ({ request }) => {
  const before = await request.get('/api/state/export').then((r) => r.json());
  const tradeCountBefore = (await request.get('/api/trades').then((r) => r.json())).length;

  const response = await request.post('/api/state/import', {
    data: {
      trades: [
        { id: 'ok', symbol: 'BTC', side: 'buy', qty: 1, price: 100, time: '2026-01-01T00:00:00.000Z' },
        { id: 'bad', symbol: 'BTC', side: 'buy', time: '2026-01-01T00:00:00.000Z' },
      ],
    },
  });

  expect(response.status()).toBe(400);
  const body = await response.json();
  expect(body.problems).toEqual([{ table: 'trades', index: 1, reason: '`qty` must be a finite number' }]);

  const after = await request.get('/api/trades').then((r) => r.json());
  expect(after.length).toBe(tradeCountBefore);
  expect(after.some((t: { id: string }) => t.id === 'ok')).toBe(false);

  const now = await request.get('/api/state/export').then((r) => r.json());
  expect(now.trades.length).toBe(before.trades.length);
});

test('a backup that is not an object is refused before any table is touched', async ({ request }) => {
  const response = await request.post('/api/state/import', { data: ['not', 'a', 'backup'] });

  expect(response.status()).toBe(400);
  expect((await response.json()).problems).toEqual([{ table: '(payload)', index: null, reason: 'must be a JSON object' }]);
  expect((await request.post('/api/state/import', { data: {} })).status()).toBe(200);
});

test('a price typed while the page is still loading is the price that gets recorded', async ({ page, request }) => {
  // Hold back what redraws the form, so the typing lands before it on any machine.
  await page.route(/\/api\/(cash|config\/symbols)(\?|$)/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.continue();
  });

  await page.goto('/', { waitUntil: 'commit' });
  const price = page.locator('.trade-grid').getByLabel('Price', { exact: true });
  await price.waitFor();
  await page.locator('.trade-grid input[placeholder="0.0000"]').fill('0.01');
  await price.fill('1000');
  // `load()` fills the date once it finishes, and that is the redraw to survive.
  await expect(page.locator('.trade-grid input[type="date"]')).not.toHaveValue('');
  await expect(price).toHaveValue('1000');

  const [post] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/trades') && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Add Trade' }).click(),
  ]);
  const { trade } = await post.json();
  expect(trade.price).toBe(1000);

  expect((await request.delete(`/api/trades/${trade.id}`)).status()).toBe(204);
});

test.describe('the trade date, in a browser behind UTC', () => {
  test.use({ timezoneId: 'America/Sao_Paulo' });

  test('a back-dated trade keeps its date on the trade and on its cash entry', async ({ page, request }) => {
    // The seed dates its opening balance today, so the cash has to exist on that date first.
    const deposit = await request
      .post('/api/cash/entries', { data: { currency: 'USD', amount: 100, ts: Date.parse('2026-01-01T12:00:00.000Z') } })
      .then((r) => r.json());

    await page.goto('/');
    const date = page.locator('.trade-grid input[type="date"]');
    await expect(date).not.toHaveValue('');

    await date.fill('2026-01-15');
    await page.locator('.trade-grid input[placeholder="0.0000"]').fill('0.01');
    await page.locator('.trade-grid').getByLabel('Price', { exact: true }).fill('1000');
    const [post] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/trades') && r.request().method() === 'POST'),
      page.getByRole('button', { name: 'Add Trade' }).click(),
    ]);
    const { trade, cashEntry } = await post.json();

    const local = (value: string | number) =>
      page.evaluate((v) => {
        const d = new Date(v);
        return [d.getFullYear(), d.getMonth() + 1, d.getDate()];
      }, value);
    expect(await local(trade.time)).toEqual([2026, 1, 15]);
    expect(await local(cashEntry.ts)).toEqual([2026, 1, 15]);

    expect((await request.delete(`/api/trades/${trade.id}`)).status()).toBe(204);
    expect((await request.delete(`/api/cash/entries/${deposit.entry.id}`)).ok()).toBe(true);
  });
});

test('the form refuses selling more than is held, and keeps what was typed', async ({ page, request }) => {
  const tradesBefore = (await request.get('/api/trades').then((r) => r.json())).length;
  await page.goto('/');
  await expect(page.locator('.trade-grid input[type="date"]')).not.toHaveValue('');

  await page.locator('.trade-grid .ui-seg button', { hasText: 'Sell' }).click();
  const qty = page.locator('.trade-grid input[placeholder="0.0000"]');
  await qty.fill('1000');
  await page.locator('.trade-grid').getByLabel('Price', { exact: true }).fill('60000');
  const [post] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/trades') && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Add Trade' }).click(),
  ]);

  expect(post.status()).toBe(409);
  await expect(page.locator('.toast', { hasText: 'Cannot sell 1000 BTC' })).toHaveClass(/error/);
  await expect(qty).toHaveValue('1000');
  expect((await request.get('/api/trades').then((r) => r.json())).length).toBe(tradesBefore);
});

test('a buy is refused when the cash was not there on its date, until it is recorded', async ({ request }) => {
  const buy = { symbol: 'BTC', side: 'buy', qty: 0.01, price: 1000, time: '2026-01-15T15:00:00.000Z' };

  const refused = await request.post('/api/trades', { data: buy });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).error).toContain('Not enough USD cash on that date');

  const tooMuch = await request.post('/api/trades', { data: { symbol: 'BTC', side: 'buy', qty: 100, price: 60000 } });
  expect(tooMuch.status()).toBe(409);

  const deposit = await request
    .post('/api/cash/entries', { data: { currency: 'USD', amount: 10, ts: Date.parse('2026-01-15T12:00:00.000Z') } })
    .then((r) => r.json());
  const accepted = await request.post('/api/trades', { data: buy });
  expect(accepted.status()).toBe(201);

  expect((await request.delete(`/api/trades/${(await accepted.json()).trade.id}`)).status()).toBe(204);
  expect((await request.delete(`/api/cash/entries/${deposit.entry.id}`)).ok()).toBe(true);
});

test('the cash source follows the asset, so a BRL trade goes through without touching it', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.locator('.trade-grid input[type="date"]')).not.toHaveValue('');
  const chip = (name: string) =>
    page.locator('.trade-grid').getByRole('button', { name: name === 'USD' ? 'US$ cash' : 'R$ cash', exact: true });
  const asset = page.locator('.trade-grid select');

  await asset.selectOption('BTC');
  await expect(chip('USD')).toBeEnabled();
  await expect(chip('BRL')).toBeEnabled();

  await asset.selectOption('IBIT');
  await expect(chip('USD')).toBeEnabled();
  await expect(chip('BRL')).toBeDisabled();

  await asset.selectOption('BOVA11');
  await expect(chip('BRL')).toBeEnabled();
  await expect(chip('USD')).toBeDisabled();

  await page.locator('.trade-grid input[placeholder="0.0000"]').fill('1');
  await page.locator('.trade-grid').getByLabel('Price', { exact: true }).fill('160');
  const [post] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/trades') && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Add Trade' }).click(),
  ]);

  expect(post.status()).toBe(201);
  const { trade, cashEntry } = await post.json();
  expect(cashEntry.currency).toBe('BRL');
  expect((await request.delete(`/api/trades/${trade.id}`)).status()).toBe(204);
});

test('only crypto can be settled from the other balance, and never without a rate', async ({ request }) => {
  const stock = await request.post('/api/trades', {
    data: { symbol: 'IBIT', side: 'buy', qty: 1, price: 35, cashSource: 'BRL' },
  });
  expect(stock.status()).toBe(409);
  expect((await stock.json()).error).toContain('uses USD');

  // The seed has no price cache, so there is no BRL/USD rate to convert at.
  const crypto = await request.post('/api/trades', {
    data: { symbol: 'BTC', side: 'buy', qty: 0.01, price: 1000, cashSource: 'BRL' },
  });
  expect(crypto.status()).toBe(409);
  expect((await crypto.json()).error).toContain('No BRL/USD rate');
});

test('deleting cannot leave a sale without its buy, or spending without its cash', async ({ request, page }) => {
  const trades = await request.get('/api/trades').then((r) => r.json());
  const ethBuy = trades.find((t: { symbol: string; side: string }) => t.symbol === 'ETH' && t.side === 'buy');
  const refusedBuy = await request.delete(`/api/trades/${ethBuy.id}`);
  expect(refusedBuy.status()).toBe(409);
  expect((await refusedBuy.json()).error).toContain('a later sale needs it');

  const { trade, cashEntry } = await request
    .post('/api/trades', { data: { symbol: 'BTC', side: 'buy', qty: 1, price: 12000 } })
    .then((r) => r.json());

  const linked = await request.delete(`/api/cash/entries/${cashEntry.id}`);
  expect(linked.status()).toBe(409);
  expect((await linked.json()).error).toContain('Delete the trade instead');

  const entries = await request.get('/api/cash/entries').then((r) => r.json());
  const opening = entries.find((e: { currency: string; amount: number }) => e.currency === 'USD' && e.amount > 0);
  const refusedDeposit = await request.delete(`/api/cash/entries/${opening.id}`);
  expect(refusedDeposit.status()).toBe(409);
  expect((await refusedDeposit.json()).error).toContain('later spending relies on it');

  const withdrawal = await request.post('/api/cash/entries', { data: { currency: 'USD', amount: -1000 } });
  expect(withdrawal.status()).toBe(409);

  await page.goto('/');
  const row = page.locator('.trade-table tbody tr', { hasText: 'ETH' }).first();
  await expect(row).toBeVisible();

  expect((await request.delete(`/api/trades/${trade.id}`)).status()).toBe(204);
});

test('with no quotes, a held asset is estimated from its last trade, never shown at $0', async ({ page, request }) => {
  // The seed has trades but no prices, which is exactly this situation.
  const valuation = await request.get('/api/portfolio/valuation').then((r) => r.json());
  const held = valuation.rows.filter((r: { kind: string }) => r.kind === 'position');
  expect(held.length).toBeGreaterThan(0);
  for (const row of held) {
    expect(row.value).toBeGreaterThan(0);
    expect(row.priceSource).not.toBe('live');
  }
  expect(valuation.rateSource).toBe('snapshot');

  await page.goto('/');
  const rows = page.locator('.pos-table tbody tr', { hasText: 'ETH' }).first();
  await expect(rows).toContainText('≈');
  await expect(rows).not.toContainText('$0.00');
  await expect(page.locator('.price-notice', { hasText: 'No current price' })).toBeVisible();
});

test('selling for $0 asks first, then closes the position with no cash and a realized loss', async ({ page, request }) => {
  const before = await request.get('/api/portfolio/valuation').then((r) => r.json());
  const cashBefore = await request.get('/api/cash').then((r) => r.json());

  await page.goto('/');
  await expect(page.locator('.trade-grid input[type="date"]')).not.toHaveValue('');
  await page.locator('.trade-grid .ui-seg button', { hasText: 'Sell' }).click();
  await page.locator('.trade-grid select').selectOption('SOL');
  await page.locator('.trade-grid input[placeholder="0.0000"]').fill(String(before.positions.SOL));
  await page.locator('.trade-grid').getByLabel('Price', { exact: true }).fill('0');
  await page.getByRole('button', { name: 'Add Trade' }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('for $0?');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect((await request.get('/api/trades').then((r) => r.json())).some((t: { price: number }) => t.price === 0)).toBe(false);

  await page.getByRole('button', { name: 'Add Trade' }).click();
  const [post] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/trades') && r.request().method() === 'POST'),
    dialog.getByRole('button', { name: 'Record sale at $0' }).click(),
  ]);
  expect(post.status()).toBe(201);
  const { trade } = await post.json();

  const after = await request.get('/api/portfolio/valuation').then((r) => r.json());
  expect(after.positions.SOL).toBe(0);
  expect(after.realized).toBeLessThan(before.realized);
  expect((await request.get('/api/cash').then((r) => r.json())).cashDollars).toBe(cashBefore.cashDollars);

  expect((await request.delete(`/api/trades/${trade.id}`)).status()).toBe(204);
});
