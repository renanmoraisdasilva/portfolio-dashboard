import { describe, expect, test } from 'vitest';
import { cashEntryText } from './cashEntryText';

describe('cash entry text', () => {
  test("a trade's entry reads as the trade, without the price", () => {
    expect(cashEntryText('Trade: SELL 0.1413 BTC @ 35382.87331918', 4999.6)).toBe('Sell 0.1413 BTC');
    expect(cashEntryText('Trade: BUY 45 BOVA11 @ 178.3', -8023.5)).toBe('Buy 45 BOVA11');
  });

  test('a typed description is kept', () => {
    expect(cashEntryText('  Salary ', 1000)).toBe('Salary');
  });

  test('no description: deposit or withdrawal by sign', () => {
    expect(cashEntryText('', 500)).toBe('Deposit');
    expect(cashEntryText('', -500)).toBe('Withdrawal');
  });
});
