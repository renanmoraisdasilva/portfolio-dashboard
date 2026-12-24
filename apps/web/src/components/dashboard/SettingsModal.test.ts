// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { setActivePinia, createPinia } from 'pinia';
import { useToast } from '../../composables/useToast';
import { network, stubNetwork, type StubRoute } from '../../test/networkHarness';

const TRADE = { id: 't1', symbol: 'BTC', side: 'buy', qty: 1, price: 100, time: '2026-01-01T00:00:00.000Z' };

function routes(): StubRoute[] {
  return [
    { match: (p, m) => p === '/api/state/import' && m === 'POST', body: { ok: true } },
    { match: (p) => p === '/api/state/export', body: { formatVersion: 2, trades: [TRADE] } },
    { match: (p, m) => p === '/api/alerts/test-notify' && m === 'POST', body: { ok: true } },
    { match: (p, m) => p.startsWith('/api/trades/') && m === 'DELETE', status: 204, body: null },
    { match: (p) => p === '/api/config/symbols', body: { all: ['BTC'], detailed: { BTC: { type: 'crypto' } }, currencies: [] } },
    { match: (p) => p === '/api/prices', body: { BTC: 100, BRLUSD: 0.2 } },
    { match: (p) => p === '/api/portfolio/valuation', body: { rows: [], allocation: [], plByAsset: [], positions: {} } },
    { match: (p) => p === '/api/trades', body: [TRADE] },
    { match: (p) => p === '/api/cash', body: { cashReais: 0, cashDollars: 0, interestReais: 0, interestDollars: 0 } },
    { match: (p) => p.startsWith('/api/interest/months'), body: [] },
    { match: (p) => p === '/api/cash/entries', body: [] },
    { match: (p) => p === '/api/history', body: [] },
    { match: (p) => p === '/api/history/ohlc', body: [] },
    { match: (p) => p === '/api/alerts', body: [] },
    { match: (p) => p === '/api/alerts/triggered', body: [] },
  ];
}

async function mountModal(open = true) {
  stubNetwork(routes());
  const { useDashboardStore } = await import('../../stores/dashboard');
  const store = useDashboardStore();
  await store.load();
  store.settingsOpen = open;
  const SettingsModal = (await import('./SettingsModal.vue')).default;
  const wrapper = mount(SettingsModal);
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
  const found = wrapper.findAll('button').find((b) => b.text() === text);
  if (!found) throw new Error(`no button labelled ${text}`);
  return found;
};

async function chooseFile(wrapper: VueWrapper, contents: string, name = 'backup.json') {
  const input = wrapper.find<HTMLInputElement>('input[type="file"]');
  Object.defineProperty(input.element, 'files', {
    configurable: true,
    value: [{ name, text: () => Promise.resolve(contents) }],
  });
  await input.trigger('change');
  await flushPromises();
}

/** Choose a file, then answer the "Restore from …?" dialog. */
async function restoreFrom(wrapper: VueWrapper, contents: string, name = 'backup.json') {
  await chooseFile(wrapper, contents, name);
  await button(wrapper, 'Replace my data').trigger('click');
  await flushPromises();
}

const imports = () => network.sent.filter((s) => s.path === '/api/state/import');

beforeEach(() => {
  toastsBefore = useToast().toasts.value.length;
  setActivePinia(createPinia());
  localStorage.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SettingsModal — restoring a backup', () => {
  const VALID = JSON.stringify({ trades: [TRADE] });

  test('warns first, naming the file, and sends nothing when declined', async () => {
    const { wrapper } = await mountModal();
    vi.spyOn(window, 'confirm');

    await chooseFile(wrapper, VALID, 'my-backup.json');
    const dialog = wrapper.findAll('[role="dialog"]').find((d) => d.text().includes('Restore from “'));
    expect(dialog?.text()).toContain('my-backup.json');
    await button(wrapper, 'Cancel').trigger('click');
    await flushPromises();

    expect(window.confirm).not.toHaveBeenCalled();
    expect(imports()).toEqual([]);
  });

  test('a restore sends the file, reloads, and reports success as a success', async () => {
    const { wrapper } = await mountModal();

    await restoreFrom(wrapper, VALID);

    expect(imports()[0].body).toEqual({ trades: [TRADE] });
    expect(network.calls).toContain('/api/trades');
    expect(lastToast().kind).toBe('success');
  });

  test('a file that is not JSON is refused before it reaches the server', async () => {
    const { wrapper } = await mountModal();

    await restoreFrom(wrapper, '{not json');

    expect(imports()).toEqual([]);
    expect(lastToast()).toMatchObject({ kind: 'error', text: 'Invalid JSON.' });
  });

  test.each(['[1,2]', '42', 'null'])('%s is not a backup', async (contents) => {
    const { wrapper } = await mountModal();

    await restoreFrom(wrapper, contents);

    expect(imports()).toEqual([]);
    expect(lastToast().kind).toBe('error');
  });

  test('a rejected backup lists what is wrong with it', async () => {
    const { wrapper } = await mountModal();
    stubNetwork([
      {
        match: (p, m) => p === '/api/state/import' && m === 'POST',
        status: 400,
        body: {
          error: 'Import payload is not a valid backup',
          problems: [{ table: 'trades', index: 3, reason: 'qty must be a number' }],
        },
      },
      ...routes(),
    ]);

    await restoreFrom(wrapper, VALID);

    expect(lastToast()).toMatchObject({ kind: 'error', text: expect.stringContaining('trades[3]') });
  });

  test('a restore that never reached the server is not reported as a success', async () => {
    const { wrapper } = await mountModal();
    network.offline = true;

    await restoreFrom(wrapper, VALID);

    expect(lastToast().kind).toBe('error');
    expect(lastToast().text).not.toContain('restored');
  });

  test('the same file can be chosen again after a failure', async () => {
    const { wrapper } = await mountModal();
    const input = wrapper.find<HTMLInputElement>('input[type="file"]');
    const cleared = vi.fn();
    Object.defineProperty(input.element, 'value', { configurable: true, get: () => 'x', set: cleared });

    await chooseFile(wrapper, VALID);

    expect(cleared).toHaveBeenCalledWith('');
  });
});

describe('SettingsModal — exporting a backup', () => {
  let saved: Blob[];

  beforeEach(() => {
    saved = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      saved.push(blob);
      return 'blob:x';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  const savedJson = () =>
    new Promise<Record<string, unknown>>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(JSON.parse(reader.result as string) as Record<string, unknown>);
      reader.readAsText(saved[0]);
    });

  test('downloads what the server exported', async () => {
    const { wrapper } = await mountModal();
    await button(wrapper, 'Export').trigger('click');
    await flushPromises();

    expect((await savedJson()).formatVersion).toBe(2);
  });

  test('when the server fails, the partial backup it falls back to says so', async () => {
    const { wrapper } = await mountModal();
    stubNetwork([{ match: (p) => p === '/api/state/export', status: 500, body: { error: 'boom' } }, ...routes()]);

    await button(wrapper, 'Export').trigger('click');
    await flushPromises();

    expect((await savedJson()).cashEntries).toBeUndefined();
    expect(lastToast()).toMatchObject({ kind: 'error', text: expect.stringContaining('partial') });
  });
});

describe('SettingsModal — deleting a trade', () => {
  test('asks first, and Cancel does nothing', async () => {
    const { store, wrapper } = await mountModal(false);
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);

    store.requestDeleteTrade(0);
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[role="dialog"]').text()).toContain('Delete this trade?');
    await button(wrapper, 'Cancel').trigger('click');

    expect(store.deleteTradeIndex).toBeNull();
    expect(store.trades).toHaveLength(1);
    expect(network.calls.filter((c) => c.startsWith('/api/trades/'))).toEqual([]);
  });

  test('a confirmed delete removes the trade', async () => {
    const { store, wrapper } = await mountModal(false);
    store.requestDeleteTrade(0);
    await wrapper.vm.$nextTick();

    await button(wrapper, 'Delete trade').trigger('click');
    await flushPromises();

    expect(network.calls).toContain('/api/trades/{id}');
    expect(store.deleteTradeIndex).toBeNull();
    expect(lastToast()).toMatchObject({ kind: 'success', text: 'Trade deleted' });
    expect(network.calls).toContain('/api/trades');
  });

  test('a refused delete keeps the trade, closes the dialog, and shows why', async () => {
    const { store, wrapper } = await mountModal(false);
    stubNetwork([
      {
        match: (p, m) => p.startsWith('/api/trades/') && m === 'DELETE',
        status: 409,
        body: { error: 'Cannot delete this BTC buy: a later sale needs it. Delete that sale first.' },
      },
      ...routes(),
    ]);
    store.requestDeleteTrade(0);
    await wrapper.vm.$nextTick();

    await button(wrapper, 'Delete trade').trigger('click');
    await flushPromises();

    expect(store.trades).toHaveLength(1);
    expect(store.deleteTradeIndex).toBeNull();
    expect(lastToast()).toMatchObject({ kind: 'error', text: expect.stringContaining('a later sale needs it') });
  });
});

describe('SettingsModal — test notification', () => {
  test('sends the typed message, and reports success', async () => {
    const { wrapper } = await mountModal();
    vi.spyOn(window, 'prompt');

    await button(wrapper, 'Send…').trigger('click');
    await wrapper.find('#notify-message').setValue('hello');
    await button(wrapper, 'Send').trigger('click');
    await flushPromises();

    expect(window.prompt).not.toHaveBeenCalled();

    expect(network.sent[0]).toMatchObject({ path: '/api/alerts/test-notify', body: { message: 'hello' } });
    expect(lastToast().kind).toBe('success');
  });

  test('a blank message sends the default; a failure is reported, and the button comes back', async () => {
    const { wrapper } = await mountModal();
    stubNetwork([
      { match: (p, m) => p === '/api/alerts/test-notify' && m === 'POST', status: 500, body: { error: 'ntfy is down' } },
      ...routes(),
    ]);

    await button(wrapper, 'Send…').trigger('click');
    await wrapper.find('#notify-message').setValue('  ');
    await button(wrapper, 'Send').trigger('click');
    await flushPromises();

    expect(network.sent.find((x) => x.path === '/api/alerts/test-notify')?.body).toMatchObject({
      message: 'Test notification from portfolio-dashboard',
    });
    expect(lastToast().kind).toBe('error');
    expect(button(wrapper, 'Send…').attributes('disabled')).toBeUndefined();
  });

  test('closes from its Done button, and from Escape', async () => {
    const { store, wrapper } = await mountModal();
    await button(wrapper, 'Done').trigger('click');
    expect(store.settingsOpen).toBe(false);

    store.settingsOpen = true;
    await wrapper.vm.$nextTick();
    await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' });
    expect(store.settingsOpen).toBe(false);
  });
});
