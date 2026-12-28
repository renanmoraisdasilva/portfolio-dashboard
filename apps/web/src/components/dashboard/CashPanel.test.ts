// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { setActivePinia, createPinia } from 'pinia';
import { useToast } from '../../composables/useToast';
import { network, stubNetwork, type StubRoute } from '../../test/networkHarness';

const ENTRIES = [
  { id: 'e1', currency: 'USD', amount: 1_000, ts: Date.parse('2026-03-01T12:00:00.000Z') },
  { id: 'e2', currency: 'BRL', amount: -50, ts: Date.parse('2026-03-02T12:00:00.000Z') },
];

function routes(entries: unknown[] = ENTRIES, extra: { trades?: unknown[]; months?: unknown[] } = {}): StubRoute[] {
  return [
    { match: (p, m) => p === '/api/cash/entries' && m === 'POST', status: 201, body: { entry: {}, totals: {} } },
    { match: (p, m) => p.startsWith('/api/cash/entries/') && m === 'DELETE', body: { ok: true } },
    { match: (p) => p === '/api/cash/entries', body: entries },
    { match: (p, m) => p === '/api/interest/months' && m === 'POST', status: 201, body: {} },
    { match: (p, m) => p.startsWith('/api/interest/months/') && m === 'DELETE', body: { ok: true } },
    { match: (p) => p.startsWith('/api/interest/months'), body: extra.months ?? [] },
    { match: (p) => p === '/api/config/symbols', body: { all: [], detailed: {}, currencies: [] } },
    { match: (p) => p === '/api/prices', body: { BRLUSD: 0.2 } },
    { match: (p) => p === '/api/portfolio/valuation', body: { rows: [], allocation: [], plByAsset: [], positions: {} } },
    { match: (p) => p === '/api/trades', body: extra.trades ?? [] },
    { match: (p) => p === '/api/cash', body: { cashReais: 100, cashDollars: 200, interestReais: 0, interestDollars: 0 } },
    { match: (p) => p === '/api/history', body: [] },
    { match: (p) => p === '/api/history/ohlc', body: [] },
    { match: (p) => p === '/api/alerts', body: [] },
    { match: (p) => p === '/api/alerts/triggered', body: [] },
  ];
}

async function mountPanel(entries?: unknown[], extra?: Parameters<typeof routes>[1]) {
  stubNetwork(routes(entries, extra));
  const { useDashboardStore } = await import('../../stores/dashboard');
  const store = useDashboardStore();
  await store.load();
  const CashPanel = (await import('./CashPanel.vue')).default;
  const wrapper = mount(CashPanel);
  network.sent.length = 0;
  return { store, wrapper };
}

const button = (wrapper: VueWrapper, text: string) => {
  const found = wrapper.findAll('button').find((b) => b.text() === text);
  if (!found) throw new Error(`no button labelled ${text}`);
  return found;
};
// Toasts outlive a test, so only count the ones this test produced.
let toastsBefore = 0;
const lastToast = () => {
  const { toasts } = useToast();
  return toasts.value.length > toastsBefore ? toasts.value[toasts.value.length - 1] : { kind: 'none', text: '' };
};
const sentEntries = () =>
  network.sent.filter((s) => s.path === '/api/cash/entries').map((s) => s.body as Record<string, unknown>);

beforeEach(() => {
  toastsBefore = useToast().toasts.value.length;
  setActivePinia(createPinia());
  localStorage.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** The entry form's currency buttons read "US$" / "R$"; the first pair on the panel is the entry form's. */
const CURRENCY_LABEL: Record<string, string> = { USD: 'US$', BRL: 'R$' };

describe('CashPanel — adding a cash entry', () => {
  const add = async (wrapper: VueWrapper, amount: string, currency = 'USD') => {
    await button(wrapper, CURRENCY_LABEL[currency]).trigger('click');
    await wrapper.find('#cash-amount').setValue(amount);
    await button(wrapper, 'Add entry').trigger('click');
    await flushPromises();
  };

  test.each([
    ['+1000', 'USD', 1_000],
    ['-500', 'USD', -500],
    ['1,000.50', 'USD', 1_000.5],
    ['$1,000.50', 'USD', 1_000.5],
    ['1000,50', 'BRL', 1_000.5],
    ['1.000,50', 'BRL', 1_000.5],
    ['R$ 1.000,50', 'BRL', 1_000.5],
    ['-1.000,50', 'BRL', -1_000.5],
    ['10.000', 'BRL', 10_000],
    ['1000', 'BRL', 1_000],
    ['1000.50', 'BRL', 1_000.5],
    ['1000,50', 'USD', 1_000.5],
  ])('%s in %s is recorded as %d', async (typed, currency, expected) => {
    const { wrapper } = await mountPanel();
    await add(wrapper, typed, currency);
    expect(sentEntries()[0]).toMatchObject({ currency, amount: expected });
  });

  test.each(['', '0', 'abc'])('%j is refused without calling the server', async (typed) => {
    const { wrapper } = await mountPanel();
    await add(wrapper, typed);
    expect(sentEntries()).toEqual([]);
    expect(lastToast()).toMatchObject({ kind: 'error', text: expect.stringContaining('non-zero') });
  });

  test('a picked date is stored at noon local, and the form clears', async () => {
    const { wrapper } = await mountPanel();
    await wrapper.find('input[type="date"]').setValue('2026-01-15');
    const amount = wrapper.find<HTMLInputElement>('#cash-amount');
    await add(wrapper, '100');

    expect(sentEntries()[0].ts).toBe(new Date('2026-01-15T12:00:00').getTime());
    expect(amount.element.value).toBe('');
    expect(wrapper.find<HTMLInputElement>('input[type="date"]').element.value).toBe('');
  });

  test('a refusal shows the reason, and keeps what was typed', async () => {
    const { wrapper } = await mountPanel();
    stubNetwork([
      {
        match: (p, m) => p === '/api/cash/entries' && m === 'POST',
        status: 409,
        body: { error: 'Not enough USD cash on that date' },
      },
      ...routes(),
    ]);
    const amount = wrapper.find<HTMLInputElement>('#cash-amount');
    await add(wrapper, '-9999');

    expect(lastToast()).toMatchObject({ kind: 'error', text: expect.stringContaining('Not enough USD cash') });
    expect(amount.element.value).toBe('-9999');
  });
});

describe('CashPanel — deleting a cash entry', () => {
  const deletes = () => network.calls.filter((c) => c.startsWith('/api/cash/entries/'));
  const dialog = (wrapper: VueWrapper) => wrapper.find('[role="dialog"]');
  const clickDelete = async (wrapper: VueWrapper) => {
    await wrapper.find('.cash-table tbody tr button').trigger('click');
    await flushPromises();
  };
  const confirmDelete = async (wrapper: VueWrapper) => {
    await clickDelete(wrapper);
    await button(wrapper, 'Delete entry').trigger('click');
    await flushPromises();
  };

  test('asks first, in a dialog naming the entry, and does nothing when cancelled', async () => {
    const { wrapper } = await mountPanel();
    vi.spyOn(window, 'confirm');
    network.calls.length = 0;

    await clickDelete(wrapper);
    expect(dialog(wrapper).text()).toContain('Delete this cash entry?');
    expect(dialog(wrapper).text()).toContain('+$1,000.00');
    expect(window.confirm).not.toHaveBeenCalled();

    await button(wrapper, 'Cancel').trigger('click');
    await flushPromises();

    expect(dialog(wrapper).exists()).toBe(false);
    expect(deletes()).toEqual([]);
  });

  test('deletes when confirmed', async () => {
    const { wrapper } = await mountPanel();
    network.calls.length = 0;

    await confirmDelete(wrapper);

    expect(deletes()).toHaveLength(1);
    expect(dialog(wrapper).exists()).toBe(false);
  });

  test('an entry a trade created cannot be deleted on its own, and says why', async () => {
    const { wrapper } = await mountPanel(ENTRIES, {
      trades: [
        { id: 't1', symbol: 'BTC', side: 'buy', qty: 1, price: 1000, time: '2026-03-01T12:00:00.000Z', cash_entry_id: 'e1' },
      ],
    });
    const bin = wrapper.find('.cash-table tbody tr button');

    expect(wrapper.find('.cash-table tbody tr').text()).toContain('from a trade');
    expect(bin.attributes('disabled')).toBeDefined();
    expect(bin.attributes('aria-label')).toContain('delete the trade instead');
  });

  test('a refusal explains what to do instead, rather than a generic failure', async () => {
    const { wrapper } = await mountPanel();
    stubNetwork([
      {
        match: (p, m) => p.startsWith('/api/cash/entries/') && m === 'DELETE',
        status: 409,
        body: { error: 'This entry belongs to a trade in BTC. Delete the trade instead.' },
      },
      ...routes(),
    ]);

    await confirmDelete(wrapper);

    expect(lastToast()).toMatchObject({ kind: 'error', text: expect.stringContaining('Delete the trade instead') });
  });
});

describe('CashPanel — the list of entries', () => {
  test('shows each entry in its currency, with its sign', async () => {
    const { wrapper } = await mountPanel();
    const rowEls = wrapper.findAll('.cash-table tbody tr');
    const rows = rowEls.map((r) => r.text());
    expect(rows[0]).toContain('+$1,000.00');
    expect(rows[0]).toContain('Deposit');
    expect(rows[1]).toContain('−R$');
    expect(rows[1]).toContain('Withdrawal');
    expect(rowEls[0].find('.positive').exists()).toBe(true);
    expect(rowEls[1].find('.negative').exists()).toBe(true);
  });

  test('says so when there are none', async () => {
    const { wrapper } = await mountPanel([]);
    expect(wrapper.text()).toContain('No cash ent');
  });

  test('pages through a long list, and stops at each end', async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ id: `e${i}`, currency: 'USD', amount: i + 1, ts: 1 }));
    const { store, wrapper } = await mountPanel(many);
    expect(store.cashEntriesPages).toBeGreaterThan(1);
    expect(button(wrapper, '‹ Prev').attributes('disabled')).toBeDefined();

    await button(wrapper, 'Next ›').trigger('click');
    await flushPromises();

    expect(store.cashEntriesPage).toBe(2);
    expect(button(wrapper, '‹ Prev').attributes('disabled')).toBeUndefined();
  });
});

describe('CashPanel — monthly interest', () => {
  const monthButtons = (wrapper: VueWrapper) => wrapper.findAll('button').filter((b) => b.text() === 'Add month');

  test('a month is required, and nothing is sent without one', async () => {
    const { wrapper } = await mountPanel();
    await monthButtons(wrapper)[0].trigger('click');
    await flushPromises();

    expect(lastToast()).toMatchObject({ kind: 'error', text: 'Please select a month' });
    expect(network.sent).toEqual([]);
  });

  test('there is no 12-month cap: a 13th month stays in the list', async () => {
    const months = Array.from({ length: 12 }, (_, i) => ({
      month: `2025-${String(i + 1).padStart(2, '0')}`,
      amount: 100 + i,
    }));
    const { store } = await mountPanel(ENTRIES, { months });

    const message = await store.addInterestMonth('BRL', '2024-12', '50');

    expect(message).toBeNull();
    expect(store.interestReaisMonths).toHaveLength(13);
    expect(store.interestReaisMonths.some((m) => m.month === '2024-12')).toBe(true);
  });

  test('a BRL amount typed the Brazilian way is read correctly', async () => {
    const { wrapper } = await mountPanel();
    await wrapper.find('#interest-month').setValue('2026-03');
    const amount = wrapper.find('#interest-amount');
    (amount.element as HTMLInputElement).value = '1.234,56';
    await amount.trigger('change');
    await monthButtons(wrapper)[0].trigger('click');
    await flushPromises();

    expect(network.sent.find((s) => s.path === '/api/interest/months')?.body).toMatchObject({
      month: '2026-03',
      amount: 1_234.56,
    });
  });
});

describe('CashPanel — deleting an interest month', () => {
  const MONTHS = [{ month: '2026-03', amount: 120 }];
  const deletes = () => network.calls.filter((c) => c.startsWith('/api/interest/months/'));

  test('asks first, and only deletes when confirmed', async () => {
    const { wrapper } = await mountPanel(ENTRIES, { months: MONTHS });
    network.calls.length = 0;

    await wrapper.find('button[aria-label^="Delete March 2026"]').trigger('click');
    expect(wrapper.find('[role="dialog"]').text()).toContain('Delete March 2026 interest?');
    await button(wrapper, 'Cancel').trigger('click');
    expect(deletes()).toEqual([]);

    await wrapper.find('button[aria-label^="Delete March 2026"]').trigger('click');
    await button(wrapper, 'Delete month').trigger('click');
    await flushPromises();
    expect(deletes()).toHaveLength(1);
  });
});
