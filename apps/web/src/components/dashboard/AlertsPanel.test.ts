// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { setActivePinia, createPinia } from 'pinia';
import { useToast } from '../../composables/useToast';
import { network, stubNetwork, type StubRoute } from '../../test/networkHarness';

const SYMBOLS = {
  BTC: { id: 'BTC', type: 'crypto' },
  BOVA11: { id: 'BOVA11', type: 'stock', denominatedInBRL: true },
};

const VALUE_ALERT = { id: 'a1', symbol: 'BTC', alert_type: 'value', threshold: 50_000, condition: 'below', is_active: 1 };
const PCT_ALERT = {
  id: 'a2',
  symbol: 'BOVA11',
  alert_type: 'percentage',
  threshold: 10,
  condition: 'above',
  reference_price: 100,
  is_active: 0,
};
const TRIGGERED = {
  id: 't1',
  symbol: 'BTC',
  alert_type: 'value',
  current_price: 40_000,
  triggered_at: Date.parse('2026-01-01T12:00:00.000Z'),
};

function routes(alerts: unknown[] = [], triggered: unknown[] = []): StubRoute[] {
  return [
    { match: (p, m) => p === '/api/alerts' && m === 'POST', status: 201, body: { alert: {} } },
    { match: (p, m) => p.startsWith('/api/alerts/') && m === 'DELETE', status: 204, body: null },
    { match: (p, m) => p.startsWith('/api/alerts/dismiss') && m === 'POST', body: { alert: {} } },
    { match: (p) => p === '/api/alerts/triggered', body: triggered },
    { match: (p) => p === '/api/alerts', body: alerts },
    { match: (p) => p === '/api/config/symbols', body: { all: Object.keys(SYMBOLS), detailed: SYMBOLS, currencies: [] } },
    { match: (p) => p === '/api/prices', body: { BRLUSD: 0.2 } },
    { match: (p) => p === '/api/portfolio/valuation', body: { rows: [], allocation: [], plByAsset: [], positions: {} } },
    { match: (p) => p === '/api/trades', body: [] },
    { match: (p) => p === '/api/cash', body: { cashReais: 0, cashDollars: 0, interestReais: 0, interestDollars: 0 } },
    { match: (p) => p.startsWith('/api/interest/months'), body: [] },
    { match: (p) => p === '/api/cash/entries', body: [] },
    { match: (p) => p === '/api/history', body: [] },
    { match: (p) => p === '/api/history/ohlc', body: [] },
  ];
}

async function mountPanel(alerts?: unknown[], triggered?: unknown[]) {
  stubNetwork(routes(alerts, triggered));
  const { useDashboardStore } = await import('../../stores/dashboard');
  const store = useDashboardStore();
  await store.load();
  const AlertsPanel = (await import('./AlertsPanel.vue')).default;
  const wrapper = mount(AlertsPanel);
  network.calls.length = 0;
  network.sent.length = 0;
  return { store, wrapper };
}

// Toasts outlive a test, so only count the ones this test produced.
let toastsBefore = 0;
const lastToast = () => {
  const { toasts } = useToast();
  return toasts.value.length > toastsBefore ? toasts.value[toasts.value.length - 1] : { kind: 'none', text: '' };
};
const button = (wrapper: VueWrapper, text: string) => {
  const found = wrapper.findAll('button').find((b) => b.text().includes(text));
  if (!found) throw new Error(`no button labelled ${text}`);
  return found;
};
const createButton = (wrapper: VueWrapper) => wrapper.find('button.ui-btn-primary');
const selects = (wrapper: VueWrapper) => wrapper.findAll('select');
const sentAlerts = () => network.sent.filter((s) => s.path === '/api/alerts');

async function fill(
  wrapper: VueWrapper,
  o: { symbol?: string; type?: string; condition?: string; threshold?: string; reference?: string },
) {
  const [asset, type, condition] = selects(wrapper);
  if (o.symbol !== undefined) await asset.setValue(o.symbol);
  if (o.type !== undefined) await type.setValue(o.type);
  if (o.condition !== undefined) await condition.setValue(o.condition);
  if (o.threshold !== undefined) await wrapper.find('input[placeholder="e.g., 50000 or 10"]').setValue(o.threshold);
  if (o.reference !== undefined) await wrapper.find('input[placeholder="e.g., 50000"]').setValue(o.reference);
}

beforeEach(() => {
  toastsBefore = useToast().toasts.value.length;
  setActivePinia(createPinia());
  localStorage.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AlertsPanel — creating an alert', () => {
  test('sends a value alert, then clears the form', async () => {
    const { wrapper } = await mountPanel();
    await fill(wrapper, { symbol: 'BTC', condition: 'above', threshold: '60000' });

    await createButton(wrapper).trigger('click');
    await flushPromises();

    expect(sentAlerts()[0].body).toEqual({ symbol: 'BTC', alert_type: 'value', threshold: 60_000, condition: 'above' });
    expect(wrapper.find<HTMLInputElement>('input[placeholder="e.g., 50000 or 10"]').element.value).toBe('');
  });

  test('a percentage alert needs, and sends, a reference price', async () => {
    const { wrapper } = await mountPanel();
    expect(wrapper.find('input[placeholder="e.g., 50000"]').exists()).toBe(false);

    await fill(wrapper, { symbol: 'BTC', type: 'percentage', threshold: '10', reference: '100' });
    await createButton(wrapper).trigger('click');
    await flushPromises();

    expect(sentAlerts()[0].body).toMatchObject({ alert_type: 'percentage', threshold: 10, reference_price: 100 });
  });

  test.each([
    ['no asset', { threshold: '100' }],
    ['no threshold', { symbol: 'BTC' }],
  ])('%s is refused before reaching the server', async (_label, values) => {
    const { wrapper } = await mountPanel();
    await fill(wrapper, values);

    await createButton(wrapper).trigger('click');

    expect(sentAlerts()).toEqual([]);
    expect(lastToast().kind).toBe('error');
  });

  test.each(['', '0', '-5'])('a percentage alert with a reference of %j is refused', async (reference) => {
    const { wrapper } = await mountPanel();
    await fill(wrapper, { symbol: 'BTC', type: 'percentage', threshold: '10', reference });

    await createButton(wrapper).trigger('click');

    expect(sentAlerts()).toEqual([]);
    expect(lastToast().text).toContain('reference price');
  });

  test.each(['0', '-5'])('a threshold of %s is refused before reaching the server', async (threshold) => {
    const { wrapper } = await mountPanel();
    await fill(wrapper, { symbol: 'BTC', threshold });

    await createButton(wrapper).trigger('click');

    expect(sentAlerts()).toEqual([]);
    expect(lastToast().kind).toBe('error');
  });

  test('a refusal shows the server reason, and keeps what was typed', async () => {
    const { wrapper } = await mountPanel();
    stubNetwork([
      {
        match: (p, m) => p === '/api/alerts' && m === 'POST',
        status: 400,
        body: { error: 'threshold must be a positive number' },
      },
      ...routes(),
    ]);
    await fill(wrapper, { symbol: 'BTC', threshold: '100' });

    await createButton(wrapper).trigger('click');
    await flushPromises();

    expect(lastToast()).toMatchObject({ kind: 'error', text: expect.stringContaining('threshold must be a positive number') });
    expect(wrapper.find<HTMLInputElement>('input[placeholder="e.g., 50000 or 10"]').element.value).toBe('100');
  });

  test('the threshold label follows the asset currency and the alert type', async () => {
    const { wrapper } = await mountPanel();
    expect(wrapper.text()).toContain('Threshold ($)');

    await fill(wrapper, { symbol: 'BOVA11' });
    expect(wrapper.text()).toContain('Threshold (R$)');

    await fill(wrapper, { type: 'percentage' });
    expect(wrapper.text()).toContain('Change %');
  });
});

describe('AlertsPanel — the list of alerts', () => {
  test('says so when there are none', async () => {
    const { wrapper } = await mountPanel();
    expect(wrapper.text()).toContain('No alerts configured yet.');
  });

  test('describes each alert in its own currency', async () => {
    const { wrapper } = await mountPanel([VALUE_ALERT, PCT_ALERT]);
    const text = wrapper.text().replace(/\s+/g, ' ');

    expect(text).toContain('Falls Below $50,000.00');
    expect(text).toContain('Up 10.00% from R$ 100,00');
    const badges = wrapper.findAll('.db-alert-row .ui-badge').map((b) => b.text());
    expect(badges).toEqual(['Active', 'Inactive']);
  });

  const confirmDelete = async (wrapper: VueWrapper) => {
    await wrapper.find('.db-alert-row button').trigger('click');
    await button(wrapper, 'Delete alert').trigger('click');
    await flushPromises();
  };

  test('deleting asks first, in a dialog, and does nothing when cancelled', async () => {
    const { wrapper } = await mountPanel([VALUE_ALERT]);
    vi.spyOn(window, 'confirm');

    await wrapper.find('.db-alert-row button').trigger('click');
    expect(wrapper.find('[role="dialog"]').text()).toContain('Falls Below $50,000.00');
    await button(wrapper, 'Cancel').trigger('click');
    await flushPromises();

    expect(window.confirm).not.toHaveBeenCalled();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(network.calls.filter((c) => c.startsWith('/api/alerts/'))).toEqual([]);
  });

  test('a confirmed delete calls the server and reloads', async () => {
    const { wrapper } = await mountPanel([VALUE_ALERT]);

    await confirmDelete(wrapper);

    expect(network.calls).toContain('/api/alerts/{id}');
    expect(network.calls).toContain('/api/alerts');
  });

  test('a failed delete is reported', async () => {
    const { wrapper } = await mountPanel([VALUE_ALERT]);
    stubNetwork([
      { match: (p, m) => p.startsWith('/api/alerts/') && m === 'DELETE', status: 500, body: { error: 'boom' } },
      ...routes(),
    ]);

    await confirmDelete(wrapper);

    expect(lastToast().kind).toBe('error');
  });
});

describe('AlertsPanel — triggered alerts', () => {
  test('no banner when nothing has fired', async () => {
    const { wrapper } = await mountPanel();
    expect(wrapper.find('.db-triggered').exists()).toBe(false);
  });

  test('a value alert shows the price', async () => {
    const { wrapper } = await mountPanel([], [TRIGGERED]);
    expect(wrapper.find('.db-triggered').text()).toContain('$40,000.00');
  });

  test('a percentage alert shows the change and where it moved from', async () => {
    const { wrapper } = await mountPanel(
      [],
      [
        {
          ...TRIGGERED,
          symbol: 'BOVA11',
          alert_type: 'percentage',
          current_price: 80,
          previous_price: 100,
          percentage_change: -20,
        },
      ],
    );
    const banner = wrapper.find('.db-triggered').text().replace(/\s+/g, ' ');

    expect(banner).toContain('-20.00%');
    expect(banner).toContain('R$ 100');
  });

  test('a failed dismiss says so, rather than looking as if nothing happened', async () => {
    const { wrapper } = await mountPanel([], [TRIGGERED]);
    stubNetwork([
      { match: (p, m) => p.startsWith('/api/alerts/dismiss') && m === 'POST', status: 500, body: { error: 'boom' } },
      ...routes([], [TRIGGERED]),
    ]);

    await button(wrapper, 'Dismiss').trigger('click');
    await flushPromises();

    expect(lastToast()).toMatchObject({ kind: 'error' });
  });

  test('dismissing calls the server, then removes it from the banner', async () => {
    const { wrapper } = await mountPanel([], [TRIGGERED]);
    stubNetwork(routes([], []));

    await button(wrapper, 'Dismiss').trigger('click');
    await flushPromises();

    expect(network.calls).toContain('/api/alerts/dismiss/{triggeredAlertId}');
    expect(wrapper.find('.db-triggered').exists()).toBe(false);
  });
});
