// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { network, stubNetwork, type StubRoute } from '../test/networkHarness';

const { useAnalyticsStore } = await import('./analytics');

const REPORT = { period: 'ALL', currency: 'USD', asOf: 1, performance: null, series: [], holdings: [] };
const SETTINGS = { emergencyFund: { amount: 120_000, currency: 'BRL' } };

function analyticsCalls(): string[] {
  return network.calls.filter((url) => url.startsWith('/api/analytics'));
}

async function settle(): Promise<void> {
  for (let k = 0; k < 5; k++) await nextTick();
  await new Promise((r) => setTimeout(r, 0));
}

function routes(settingsStatus = 200): StubRoute[] {
  return [
    { match: (p) => p === '/api/analytics', body: REPORT },
    {
      match: (p, method) => p === '/api/settings/emergency-fund' && method === 'PUT',
      status: settingsStatus,
      body: settingsStatus === 200 ? SETTINGS : { error: 'Emergency fund `currency` must be "USD" or "BRL"' },
    },
  ];
}

beforeEach(() => {
  setActivePinia(createPinia());
  stubNetwork(routes());
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('analytics store', () => {
  test('asks the server for the chosen period and currency', async () => {
    const store = useAnalyticsStore();
    await store.load();
    expect(analyticsCalls()).toEqual(['/api/analytics?period=ALL&currency=USD']);
    expect(store.report).toEqual(REPORT);
    expect(store.loading).toBe(false);
  });

  test('changing the period or currency fetches a new report', async () => {
    const store = useAnalyticsStore();
    store.setPeriod('3M');
    await settle();
    store.setCurrency('BRL');
    await settle();
    expect(analyticsCalls()).toEqual(['/api/analytics?period=3M&currency=USD', '/api/analytics?period=3M&currency=BRL']);
  });

  test('values restored from storage are checked before they are sent', async () => {
    const store = useAnalyticsStore();
    store.$patch({ analyticsPeriod: '2Y' as never, analyticsCurrency: 'EUR' as never });
    await store.load();
    await settle();
    expect(analyticsCalls().slice(-1)[0]).toBe('/api/analytics?period=ALL&currency=USD');
  });

  test('a failed request is reported, and the last report stays on screen', async () => {
    const store = useAnalyticsStore();
    await store.load();
    stubNetwork([{ match: (p) => p === '/api/analytics', status: 500, body: { error: 'Failed to compute analytics' } }]);
    await store.load();
    expect(store.error).toContain('Failed to compute analytics');
    expect(store.report).toEqual(REPORT);
  });
});

describe('saving the emergency-fund target', () => {
  test('is sent to the server in its own currency, then the report is reloaded', async () => {
    const store = useAnalyticsStore();
    const error = await store.saveEmergencyFund({ amount: 120_000, currency: 'BRL' });
    expect(error).toBeNull();
    expect(network.sent).toEqual([
      { path: '/api/settings/emergency-fund', method: 'PUT', body: { amount: 120_000, currency: 'BRL' } },
    ]);
    expect(analyticsCalls()).toHaveLength(1);
  });

  test('a refusal comes back as a message, and nothing is reloaded', async () => {
    stubNetwork(routes(400));
    const store = useAnalyticsStore();
    const error = await store.saveEmergencyFund({ amount: 1, currency: 'USD' });
    expect(error).toContain('`currency` must be');
    expect(analyticsCalls()).toHaveLength(0);
  });

  test('is not kept in the browser', () => {
    const store = useAnalyticsStore();
    expect(Object.keys(store.$state)).not.toContain('emergencyFundUSD');
  });
});
