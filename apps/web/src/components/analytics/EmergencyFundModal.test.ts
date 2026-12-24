// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import type { EmergencyFundSetting } from '../../stores/analytics';
import EmergencyFundModal from './EmergencyFundModal.vue';

let wrapper: VueWrapper | null = null;

function open(
  setting: EmergencyFundSetting = { amount: 50_000, currency: 'USD' },
  save = vi.fn(async () => null as string | null),
) {
  wrapper = mount(EmergencyFundModal, {
    props: { open: true, setting, cashNow: 31_310, reportingCurrency: 'USD', save },
    attachTo: document.body,
  });
  return { wrapper, save, input: () => wrapper!.get('input').element as HTMLInputElement };
}

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

describe('EmergencyFundModal', () => {
  test('is a labelled modal dialog that opens with the saved target selected', async () => {
    const { wrapper, input } = open({ amount: 250_000, currency: 'BRL' });
    await flushPromises();
    const dialog = wrapper.get('[role="dialog"]');
    expect(dialog.attributes('aria-modal')).toBe('true');
    expect(dialog.attributes('aria-labelledby')).toBe('an-ef-title');
    // Written with the currency's own separators.
    expect(input().value).toBe('250.000');
    expect(wrapper.get('[role="radio"][aria-checked="true"]').text()).toBe('R$');
    expect(document.activeElement).toBe(input());
  });

  test('reads what was typed with the chosen currency’s separators', async () => {
    const { wrapper, save } = open({ amount: 1, currency: 'BRL' });
    await wrapper.get('input').setValue('50.000,50');
    expect(wrapper.text()).toContain('Reads as R$');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(save).toHaveBeenCalledWith({ amount: 50_000.5, currency: 'BRL' });
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  test('switching currency keeps the number rather than re-reading its separators', async () => {
    const { wrapper, save } = open({ amount: 50_000, currency: 'USD' });
    await flushPromises();
    await wrapper.findAll('[role="radio"]')[1].trigger('click');
    await flushPromises();
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(save).toHaveBeenCalledWith({ amount: 50_000, currency: 'BRL' });
  });

  test('an empty or negative amount is refused before anything is sent', async () => {
    const { wrapper, save } = open();
    for (const typed of ['', 'abc', '-5']) {
      await wrapper.get('input').setValue(typed);
      await wrapper.get('form').trigger('submit');
      await flushPromises();
      expect(wrapper.get('[role="alert"]').text()).toContain('Enter an amount');
    }
    expect(save).not.toHaveBeenCalled();
  });

  test('a server refusal is shown and the dialog stays open', async () => {
    const { wrapper } = open(
      undefined,
      vi.fn(async () => 'Emergency fund `amount` must be a number from 0'),
    );
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('must be a number');
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  test('Escape and a click on the backdrop close it without saving', async () => {
    const { wrapper, save } = open();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await wrapper.get('.modal').trigger('mousedown');
    expect(wrapper.emitted('close')).toHaveLength(2);
    expect(save).not.toHaveBeenCalled();
  });
});
