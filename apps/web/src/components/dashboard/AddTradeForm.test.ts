// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils';
import { setActivePinia, createPinia } from 'pinia';
import { formatMoney } from '@portfolio-dashboard/shared';
import { useToast } from '../../composables/useToast';
import { network, stubNetwork, type StubRoute } from '../../test/networkHarness';

/**
 * Component tests for the real-money trade form.
 *
 * The store suite already covers the arithmetic (and, through
 * `packages/shared/domain/tradeForm`, the currency rules in detail); what only
 * a mounted component can catch is the wiring: which field a label promises,
 * which currency a handler parses in, and whether the DOM reflects the store
 * after a click. Each regression below shipped from exactly that gap.
 */

const SYMBOLS = {
  BTC: { id: 'BTC', name: 'Bitcoin', type: 'crypto' },
  SPY: { id: 'SPY', name: 'S&P 500 ETF', type: 'stock' },
  BRLUSD: { id: 'BRLUSD', name: 'BRL to USD', type: 'currency' },
  USDBRL: { id: 'USDBRL', name: 'USD to BRL', type: 'currency', denominatedInBRL: true },
  BOVA11: { id: 'BOVA11', name: 'Ibovespa', type: 'stock', denominatedInBRL: true },
};

function routes(): StubRoute[] {
  return [
    {
      match: (p) => p === '/api/config/symbols',
      body: { all: Object.keys(SYMBOLS), detailed: SYMBOLS, currencies: ['BRLUSD'] },
    },
    {
      match: (p) => p === '/api/prices',
      body: { BTC: 64_002, SPY: 500, BOVA11: 169.27, BRLUSD: 0.196, USDBRL: 1 / 0.196 },
    },
    {
      match: (p) => p === '/api/portfolio/valuation',
      body: {
        total: 42_635.13,
        invested: 42_507.89,
        investedNet: 38_548.88,
        realized: 3_959.01,
        unrealized: 127.25,
        brlUsdRate: 0.196,
        positions: { BTC: 0.05 },
        rows: [],
        allocation: [],
        plByAsset: [],
      },
    },
    { match: (p) => p === '/api/trades', body: [] },
    {
      match: (p) => p === '/api/cash',
      body: { cashReais: 12_000, cashDollars: 20_000, interestReais: 19_943.92, interestDollars: 50 },
    },
    { match: (p) => p === '/api/interest/months', body: [] },
    { match: (p) => p === '/api/history', body: [] },
    { match: (p) => p === '/api/history/ohlc', body: [] },
    { match: (p) => p === '/api/alerts', body: [] },
    { match: (p) => p === '/api/alerts/triggered', body: [] },
    { match: (p) => p === '/api/cash/entries', body: [] },
  ];
}

async function mountForm() {
  const { useDashboardStore } = await import('../../stores/dashboard');
  const store = useDashboardStore();
  await store.load();
  const AddTradeForm = (await import('./AddTradeForm.vue')).default;
  const wrapper = mount(AddTradeForm);
  return { store, wrapper };
}

/** A segmented-control button. The cash sources read "US$ cash" / "R$ cash"; the tests name them by currency. */
const CHIP_TEXT: Record<string, string> = { USD: 'US$ cash', BRL: 'R$ cash' };
function findChip(wrapper: VueWrapper, text: string): DOMWrapper<Element> {
  const label = CHIP_TEXT[text] ?? text;
  const chip = wrapper.findAll('.ui-seg button').find((b) => b.text() === label);
  if (!chip) throw new Error(`no chip labelled ${text}`);
  return chip;
}

/** The currency shown in front of a field (`US$` / `R$`), found through the field's label. */
function affixOf(wrapper: VueWrapper, labelText: string): string {
  const label = wrapper.findAll('label').find((l) => l.text() === labelText);
  const field = label ? wrapper.find(`#${label.attributes('for')}`) : null;
  return field?.element.previousElementSibling?.textContent ?? '<missing>';
}
const priceLabel = (wrapper: VueWrapper): string => affixOf(wrapper, 'Price');
const totalCurrency = (wrapper: VueWrapper): string => affixOf(wrapper, 'Total');

function toasts() {
  return useToast().toasts;
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  stubNetwork(routes());
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('AddTradeForm — the price field', () => {
  test('the label follows the asset currency, and switching symbols re-quotes the field', async () => {
    const { wrapper } = await mountForm();
    expect(priceLabel(wrapper)).toBe('US$');

    await wrapper.find('select').setValue('BOVA11');
    expect(priceLabel(wrapper)).toBe('R$');
    expect(wrapper.find<HTMLInputElement>('input[placeholder="0.00"]').element.value).toBe('169.27');

    // Regression: a USD asset used to leave the previous symbol's quote in
    // the field, so every total below it was computed from the wrong price.
    await wrapper.find('select').setValue('SPY');
    expect(priceLabel(wrapper)).toBe('US$');
    expect(wrapper.find<HTMLInputElement>('input[placeholder="0.00"]').element.value).toBe('500.00');
  });

  test('a price typed for a BRL asset stays in reais', async () => {
    const { store, wrapper } = await mountForm();
    await wrapper.find('select').setValue('BOVA11');

    await wrapper.find('input[placeholder="0.00"]').setValue('170.27');

    expect(store.priceInput).toBe('170.27');
    expect(priceLabel(wrapper)).toBe('R$');
  });
});

describe('AddTradeForm — input the page has not saved yet', () => {
  // Regression: these fields only reached the store on `change`, which fires on
  // blur. A redraw before that, such as `load()` finishing, reset them to the
  // empty store value, and the trade went out at the market price or with none.
  test.each([
    ['price', 'input[placeholder="0.00"]', '1000'],
    ['quantity', 'input[placeholder="0.0000"]', '0.01'],
  ])('a %s still being typed survives a redraw', async (_label, selector, typed) => {
    const { store, wrapper } = await mountForm();
    const input = wrapper.find<HTMLInputElement>(selector);

    input.element.value = typed;
    await input.trigger('input');
    store.tradeDate = '2026-01-02';
    await wrapper.vm.$nextTick();

    expect(input.element.value).toBe(typed);
  });

  test('a buy with no typed price and no quote is refused, and keeps what was typed', async () => {
    stubNetwork(routes().map((r) => (r.match('/api/prices') ? { ...r, body: { BRLUSD: 0.196 } } : r)));
    const { store, wrapper } = await mountForm();
    network.calls.length = 0;
    const tradesBefore = store.trades.length;

    await wrapper.find('input[placeholder="0.0000"]').setValue('0.01');
    const { message } = await store.addTrade();

    expect(message).toContain('Enter a price');
    expect(store.trades).toHaveLength(tradesBefore);
    expect(store.qtyInput).toBe('0.01');
    expect(network.calls).toEqual([]);
  });
});

describe('AddTradeForm — the trade date', () => {
  const pickDate = async (wrapper: VueWrapper, date: string) => {
    const input = wrapper.find<HTMLInputElement>('input[type="date"]');
    input.element.value = date;
    await input.trigger('change');
  };

  test('a date the user picked is the date the trade gets', async () => {
    const { store, wrapper } = await mountForm();
    await pickDate(wrapper, '2026-01-15');

    const time = new Date(store.resolvedTradeTime() as string);
    expect([time.getFullYear(), time.getMonth(), time.getDate()]).toEqual([2026, 0, 15]);
  });

  test('a future date is refused, and keeps what was typed', async () => {
    const { store, wrapper } = await mountForm();
    await pickDate(wrapper, '2999-01-01');
    await wrapper.find('input[placeholder="0.0000"]').setValue('0.01');
    network.calls.length = 0;

    expect((await store.addTrade()).message).toContain('future');
    expect(store.qtyInput).toBe('0.01');
    expect(network.calls).toEqual([]);
  });

  test('the default date is only a default: a page left open overnight uses the current day', async () => {
    const { store } = await mountForm();
    store.tradeDate = '2020-01-01';

    const time = new Date(store.resolvedTradeTime() as string);
    expect(time.getFullYear()).toBe(new Date().getFullYear());
    expect(Date.now() - time.getTime()).toBeLessThan(5_000);
  });

  test('a picked date does not carry over to the next trade', async () => {
    const { store, wrapper } = await mountForm();
    await pickDate(wrapper, '2026-01-15');
    store.resetTradeForm();

    expect(Date.now() - new Date(store.resolvedTradeTime() as string).getTime()).toBeLessThan(5_000);
  });
});

describe('AddTradeForm — impossible trades', () => {
  const fill = async (wrapper: VueWrapper, qty: string, price: string) => {
    await wrapper.find('input[placeholder="0.0000"]').setValue(qty);
    await wrapper.find('input[placeholder="0.00"]').setValue(price);
  };

  test.each([
    ['a negative quantity', '-1', '1000', 'quantity'],
    ['no quantity', '', '1000', 'quantity'],
    ['a negative price', '1', '-5', 'negative'],
  ])('%s is refused without calling the server, and keeps the form', async (_label, qty, price, expected) => {
    const { store, wrapper } = await mountForm();
    await fill(wrapper, qty, price);
    network.calls.length = 0;

    expect((await store.addTrade()).message).toContain(expected);
    expect(store.priceInput).toBe(price);
    expect(network.calls).toEqual([]);
  });

  test('a trade the server refuses puts the form back', async () => {
    const { store, wrapper } = await mountForm();
    await findChip(wrapper, 'Sell').trigger('click');
    await fill(wrapper, '1000', '60000');
    stubNetwork([
      {
        match: (p) => p === '/api/trades',
        status: 409,
        body: { error: 'Cannot sell 1000 BTC: only 0.05 available on that date' },
      },
      ...routes(),
    ]);

    expect((await store.addTrade()).message).toContain('Cannot sell');
    expect(store.qtyInput).toBe('1000');
    expect(store.priceInput).toBe('60000');
    expect(store.formSide).toBe('sell');
  });
});

describe('AddTradeForm — after a trade is saved', () => {
  const saved = {
    match: (p: string, method?: string) => p === '/api/trades' && method === 'POST',
    status: 201,
    body: {
      trade: { id: 't1', symbol: 'BTC', side: 'buy', qty: 0.01, price: 1000, time: '2026-01-01T00:00:00.000Z' },
      cashEntry: { id: 'c1', currency: 'USD', amount: -10 },
    },
  };

  test('the cards and positions are reloaded, without waiting for the next refresh', async () => {
    const { store, wrapper } = await mountForm();
    stubNetwork([saved, ...routes()]);
    network.calls.length = 0;
    await wrapper.find('input[placeholder="0.0000"]').setValue('0.01');
    await wrapper.find('input[placeholder="0.00"]').setValue('1000');

    await store.addTrade();

    expect(network.calls.filter((c) => c.startsWith('/api/portfolio/valuation'))).toHaveLength(1);
  });

  test('a saved trade shows a success message, and a refused one an error', async () => {
    const { wrapper } = await mountForm();
    const lastToast = () => toasts().value[toasts().value.length - 1];
    const submit = () =>
      wrapper
        .findAll('button')
        .find((b) => b.text() === 'Add trade')!
        .trigger('click');
    const fill = async () => {
      await wrapper.find('input[placeholder="0.0000"]').setValue('0.01');
      await wrapper.find('input[placeholder="0.00"]').setValue('1000');
    };

    stubNetwork([saved, ...routes()]);
    await fill();
    await submit();
    await flushPromises();
    expect(lastToast()).toMatchObject({ kind: 'success', text: 'Trade recorded. Cash deducted: $10.00 USD' });

    stubNetwork([{ ...saved, status: 409, body: { error: 'Not enough USD cash' } }, ...routes()]);
    await fill();
    await submit();
    await flushPromises();
    expect(lastToast().kind).toBe('error');
  });

  test('a failed refresh does not report the saved trade as failed, or restore the form', async () => {
    const { store, wrapper } = await mountForm();
    stubNetwork([saved, ...routes().filter((r) => !r.match('/api/portfolio/valuation', 'GET'))]);
    await wrapper.find('input[placeholder="0.0000"]').setValue('0.01');
    await wrapper.find('input[placeholder="0.00"]').setValue('1000');

    const { ok, message } = await store.addTrade();

    expect(ok).toBe(true);
    expect(message).toContain('Trade recorded');
    expect(store.qtyInput).toBe('');
  });
});

describe('AddTradeForm — quantity, price and total', () => {
  const field = {
    qty: 'input[placeholder="0.0000"]',
    price: 'input[placeholder="0.00"]',
    total: 'input[type="text"]',
  };
  const type = async (wrapper: VueWrapper, name: keyof typeof field, value: string) => {
    const input = wrapper.find<HTMLInputElement>(field[name]);
    input.element.value = value;
    await input.trigger('input');
  };

  test('quantity and price give the total', async () => {
    const { store, wrapper } = await mountForm();
    await type(wrapper, 'qty', '2');
    await type(wrapper, 'price', '100');
    expect(store.totalInput).toBe(formatMoney(200, 'USD'));
  });

  test('quantity and total give the price, and the quantity stays as typed', async () => {
    const { store, wrapper } = await mountForm();
    await type(wrapper, 'qty', '2');
    await type(wrapper, 'total', '500');
    expect(store.qtyInput).toBe('2');
    expect(store.priceInput).toBe('250');
  });

  test('price and total give the quantity, precisely enough to keep the total', async () => {
    const { store, wrapper } = await mountForm();
    await type(wrapper, 'price', '64002');
    await type(wrapper, 'total', '1000');
    expect(store.priceInput).toBe('64002');
    expect(Number(store.qtyInput) * 64_002).toBeCloseTo(1_000, 2);
  });

  test('a third edit replaces the oldest, so the last two are always the truth', async () => {
    const { store, wrapper } = await mountForm();
    await type(wrapper, 'qty', '2');
    await type(wrapper, 'price', '100');
    await type(wrapper, 'total', '500');
    expect(store.priceInput).toBe('100');
    expect(store.qtyInput).toBe('5');

    await type(wrapper, 'qty', '10');
    expect(store.totalInput).toBe('500');
    expect(store.priceInput).toBe('50');
  });

  test('editing the same field again keeps the other edit as the truth', async () => {
    const { store, wrapper } = await mountForm();
    await type(wrapper, 'qty', '2');
    await type(wrapper, 'total', '500');
    await type(wrapper, 'total', '600');
    expect(store.qtyInput).toBe('2');
    expect(store.priceInput).toBe('300');
  });

  test('a total on its own buys at the quoted price', async () => {
    const { store, wrapper } = await mountForm();
    await wrapper.find('select').setValue('SPY');
    await type(wrapper, 'total', '1000');
    expect(store.qtyInput).toBe('2');
    expect(store.priceInput).toBe('500.00');
  });

  test('a quoted price does not count as an edit', async () => {
    const { store, wrapper } = await mountForm();
    await wrapper.find('select').setValue('SPY');
    await type(wrapper, 'qty', '2');
    expect(store.totalInput).toBe(formatMoney(1_000, 'USD'));

    await type(wrapper, 'total', '1100');
    expect(store.qtyInput).toBe('2');
    expect(store.priceInput).toBe('550');
  });

  test('the slider follows a calculated quantity', async () => {
    const { store, wrapper } = await mountForm();
    await type(wrapper, 'price', '100');
    await type(wrapper, 'total', '10000');
    expect(store.qtyInput).toBe('100');
    expect(store.qtyPct).toBe(50); // half of the $20,000 available
  });

  test('moving the slider sets the quantity at the current price, and the total follows', async () => {
    const { store, wrapper } = await mountForm();
    await type(wrapper, 'qty', '1');
    await type(wrapper, 'total', '100');
    await wrapper.find<HTMLInputElement>('input[type="range"]').setValue('50');

    expect(store.priceInput).toBe('100');
    expect(store.qtyInput).toBe('100');
    expect(store.totalInput).toBe(formatMoney(10_000, 'USD'));
  });

  test.each([
    ['qty', 'qtyInput'],
    ['total', 'totalInput'],
  ] as const)('clearing %s leaves it empty, so it can be retyped', async (name, key) => {
    const { store, wrapper } = await mountForm();
    await type(wrapper, 'qty', '2');
    await type(wrapper, 'total', '500');

    await type(wrapper, name, '');
    expect(store[key]).toBe('');

    await type(wrapper, name, name === 'qty' ? '4' : '800');
    expect(store.priceInput).toBe(name === 'qty' ? '125' : '400');
  });

  test('the total is formatted when leaving the field, not while typing', async () => {
    const { store, wrapper } = await mountForm();
    const total = wrapper.find<HTMLInputElement>(field.total);
    await type(wrapper, 'total', '1000');
    expect(store.totalInput).toBe('1000');

    await total.trigger('change');
    expect(store.totalInput).toBe(formatMoney(1_000, 'USD'));
  });

  test('crypto paid in BRL: quantity and BRL total give the USD price, and the BRL is what gets sent', async () => {
    const { store, wrapper } = await mountForm();
    await findChip(wrapper, 'BRL').trigger('click');
    await type(wrapper, 'qty', '2');
    await type(wrapper, 'total', '1000');

    expect(store.priceInput).toBe('98'); // R$500 each, at 0.196 USD per BRL
    expect(store.resolvedCashAmount()).toBe(1_000);
  });

  test('an asset priced in the currency it pays with sends no separate amount', async () => {
    const { store, wrapper } = await mountForm();
    await type(wrapper, 'qty', '2');
    await type(wrapper, 'total', '1000');
    expect(store.resolvedCashAmount()).toBeUndefined();
  });
});

describe('AddTradeForm — selling at $0', () => {
  const saved = {
    match: (p: string, method?: string) => p === '/api/trades' && method === 'POST',
    status: 201,
    body: {
      trade: { id: 't1', symbol: 'BTC', side: 'sell', qty: 0.05, price: 0, time: '2026-01-01T00:00:00.000Z' },
      cashEntry: { id: 'c1', currency: 'USD', amount: 0 },
    },
  };
  const click = (wrapper: VueWrapper, text: string) =>
    wrapper
      .findAll('button')
      .find((b) => b.text() === text)!
      .trigger('click');
  const posted = () => network.calls.filter((c) => c === '/api/trades').length;
  const sellAt = async (wrapper: VueWrapper, field: string, value: string) => {
    await findChip(wrapper, 'Sell').trigger('click');
    await wrapper.find('input[placeholder="0.0000"]').setValue('0.05');
    await wrapper.find(field).setValue(value);
  };

  test('a price of zero asks first, and sends nothing until confirmed', async () => {
    const { wrapper } = await mountForm();
    stubNetwork([saved, ...routes()]);
    await sellAt(wrapper, 'input[placeholder="0.00"]', '0');
    network.calls.length = 0;

    await click(wrapper, 'Add trade');
    await flushPromises();

    expect(wrapper.find('[role="dialog"]').text()).toContain('Sell 0.05 BTC for $0?');
    expect(posted()).toBe(0);

    await click(wrapper, 'Record sale at $0');
    await flushPromises();

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(toasts().value[toasts().value.length - 1]).toMatchObject({
      kind: 'success',
      text: expect.stringContaining('Trade recorded'),
    });
  });

  test('cancelling keeps what was typed and records nothing', async () => {
    const { store, wrapper } = await mountForm();
    await sellAt(wrapper, 'input[placeholder="0.00"]', '0');
    network.calls.length = 0;

    await click(wrapper, 'Add trade');
    await click(wrapper, 'Cancel');

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(store.qtyInput).toBe('0.05');
    expect(posted()).toBe(0);
  });

  test('Escape cancels too', async () => {
    const { wrapper } = await mountForm();
    await sellAt(wrapper, 'input[placeholder="0.00"]', '0');
    await click(wrapper, 'Add trade');

    await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' });

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  });

  test('a total of zero means a price of zero, not the market price', async () => {
    const { store, wrapper } = await mountForm();
    await sellAt(wrapper, 'input[type="text"]', '0');

    expect(store.priceInput).toBe('0');
    expect(store.resolvedTradePrice()).toBe(0);
    await click(wrapper, 'Add trade');
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
  });

  test('a price typed as zero is not priced at the quote', async () => {
    const { store, wrapper } = await mountForm();
    await sellAt(wrapper, 'input[placeholder="0.00"]', '0');
    expect(store.totalInput).toBe('');
  });

  test('the warning names the currency the sale is in', async () => {
    const { wrapper } = await mountForm();
    await wrapper.find('select').setValue('BOVA11');
    await sellAt(wrapper, 'input[placeholder="0.00"]', '0');

    await click(wrapper, 'Add trade');

    expect(wrapper.find('[role="dialog"]').text()).toContain('Sell 0.05 BOVA11 for R$ 0?');
    expect(wrapper.find('[role="dialog"]').text()).not.toContain('$0');
  });

  test('a normal sale does not ask', async () => {
    const { wrapper } = await mountForm();
    stubNetwork([saved, ...routes()]);
    await sellAt(wrapper, 'input[placeholder="0.00"]', '1000');

    await click(wrapper, 'Add trade');
    await flushPromises();

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  });

  test('a buy at zero is refused outright, with no modal', async () => {
    const { store, wrapper } = await mountForm();
    await wrapper.find('input[placeholder="0.0000"]').setValue('0.05');
    await wrapper.find('input[placeholder="0.00"]').setValue('0');

    await click(wrapper, 'Add trade');

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect((await store.addTrade()).message).toContain('above zero');
  });
});

describe('AddTradeForm — cash source', () => {
  test.each([
    ['SPY', 'USD', 'BRL'],
    ['BOVA11', 'BRL', 'USD'],
  ])('%s settles in %s, and the other source cannot be chosen', async (symbol, source, other) => {
    const { store, wrapper } = await mountForm();
    await wrapper.find('select').setValue(symbol);

    expect(store.formCashSource).toBe(source);
    expect(totalCurrency(wrapper)).toBe(source === 'USD' ? 'US$' : 'R$');
    expect(findChip(wrapper, source).classes()).toContain('on');
    expect(findChip(wrapper, other).classes()).not.toContain('on');
    expect(findChip(wrapper, other).attributes('disabled')).toBeDefined();

    await findChip(wrapper, other).trigger('click');
    expect(store.formCashSource).toBe(source);
  });

  test('crypto can use either balance, and toggling converts the total but not the quantity', async () => {
    const { store, wrapper } = await mountForm();
    const total = wrapper.find('input[type="text"]');
    expect(findChip(wrapper, 'BRL').attributes('disabled')).toBeUndefined();

    await total.setValue('1000');
    const qty = store.qtyInput;
    expect(store.totalInput).toBe(formatMoney(1_000, 'USD'));

    await findChip(wrapper, 'BRL').trigger('click');
    expect(store.formCashSource).toBe('BRL');
    expect(totalCurrency(wrapper)).toBe('R$');
    expect(store.totalInput).toBe(formatMoney(1_000 / 0.196, 'BRL'));
    expect(store.qtyInput).toBe(qty);
  });

  test('a BRL choice on crypto does not stick to a USD stock, and resets with the form', async () => {
    const { store, wrapper } = await mountForm();
    await findChip(wrapper, 'BRL').trigger('click');

    await wrapper.find('select').setValue('SPY');
    expect(store.formCashSource).toBe('USD');

    await wrapper.find('select').setValue('BTC');
    expect(store.formCashSource).toBe('BRL');

    store.resetTradeForm();
    expect(store.formCashSource).toBe('USD');
  });

  test('available cash is shown per currency, and the side buttons are state', async () => {
    const { store, wrapper } = await mountForm();

    expect(wrapper.findAll('dd').map((b) => b.text())).toEqual([formatMoney(20_000, 'USD'), formatMoney(12_000, 'BRL')]);

    await findChip(wrapper, 'Sell').trigger('click');
    expect(store.formSide).toBe('sell');
    expect(findChip(wrapper, 'Sell').classes()).toContain('on');
    expect(findChip(wrapper, 'Buy').classes()).not.toContain('on');
  });

  test('BRLUSD reverses into USDBRL when paid from R$, and the fields switch to reais', async () => {
    const { store, wrapper } = await mountForm();
    await wrapper.find('select').setValue('BRLUSD');

    expect(store.formTradeSymbol).toBe('BRLUSD');
    expect(priceLabel(wrapper)).toBe('US$');
    expect(wrapper.find<HTMLInputElement>('input[placeholder="0.00"]').element.value).toBe('0.196');

    await findChip(wrapper, 'BRL').trigger('click');

    expect(store.formCashSource).toBe('BRL');
    expect(store.formTradeSymbol).toBe('USDBRL');
    expect(priceLabel(wrapper)).toBe('R$');
    expect(totalCurrency(wrapper)).toBe('R$');
    expect(wrapper.find<HTMLInputElement>('input[placeholder="0.00"]').element.value).toBe('5.102041');
  });

  test('toggling a currency pair keeps the economic amount and quantity in step', async () => {
    const { store, wrapper } = await mountForm();
    await wrapper.find('select').setValue('BRLUSD');
    await wrapper.find('input[placeholder="0.0000"]').setValue('1000');

    expect(store.totalInput).toBe(formatMoney(196, 'USD'));

    await findChip(wrapper, 'BRL').trigger('click');

    expect(Number(store.qtyInput)).toBeCloseTo(196, 6);
    expect(store.priceInput).toBe('5.102041');
    expect(store.totalInput).toBe(formatMoney(1_000, 'BRL'));

    await findChip(wrapper, 'USD').trigger('click');
    expect(Number(store.qtyInput)).toBeCloseTo(1_000, 6);
    expect(store.priceInput).toBe('0.196');
    expect(store.totalInput).toBe(formatMoney(196, 'USD'));
  });

  test('the slider and the quantity field are inverses on a BRL asset', async () => {
    const { store, wrapper } = await mountForm();
    await wrapper.find('select').setValue('BOVA11');

    const slider = wrapper.find<HTMLInputElement>('input[type="range"]');
    await slider.setValue('50');
    expect(store.qtyPct).toBe(50);
    expect(store.qtyInput).toBe(String(+(6_000 / 169.27).toFixed(4)));
    expect(store.totalInput).toBe(formatMoney(6_000, 'BRL'));

    // Regression: `pctFromQty` divided a BRL amount by a USD balance, so
    // reading this quantity back as a percentage gave 255 — clamped to 100,
    // and the slider stuck itself at Max on every recomputation.
    await wrapper.find('input[placeholder="0.0000"]').setValue('10');
    expect(store.qtyPct).toBe(14);
    expect(slider.element.value).toBe('14');
    expect(wrapper.text()).toContain('14%');
  });
});

describe('AddTradeForm — submitting', () => {
  test('records the trade, resets the form, and confirms with a toast', async () => {
    const { store, wrapper } = await mountForm();
    await wrapper.find('input[placeholder="0.0000"]').setValue('1');

    await wrapper.find('button.db-submit').trigger('click');
    await flushPromises();

    expect(store.trades).toHaveLength(1);
    expect(store.trades[0]).toMatchObject({ symbol: 'BTC', side: 'buy', qty: 1, price: 64_002 });
    expect(store.qtyInput).toBe('');
    expect(store.totalInput).toBe('');
    expect(store.qtyPct).toBe(0);
    expect(wrapper.find<HTMLInputElement>('input[placeholder="0.00"]').element.value).toBe('');
    expect(toasts().value.some((t) => t.text === 'Trade recorded' && t.kind === 'success')).toBe(true);
  });

  test('an unreachable server surfaces as an error toast instead of silence', async () => {
    const { wrapper } = await mountForm();
    await wrapper.find('input[placeholder="0.0000"]').setValue('1');

    network.offline = true;
    await wrapper.find('button.db-submit').trigger('click');
    await flushPromises();

    // `request()` wraps the network failure in an ApiError, so the form shows
    // the API-shaped message rather than a raw `Error:` string.
    expect(toasts().value.some((t) => t.kind === 'error' && t.text.startsWith('POST /trades failed'))).toBe(true);
  });
});
