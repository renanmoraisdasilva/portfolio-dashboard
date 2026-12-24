import { describe, expect, test } from 'vitest';
import { compactMoney, fitValueAxis } from './marketSourceAxis';

describe('the P/L axis', () => {
  test('spans the stacked loss and the stacked gain, in round steps', () => {
    const axis = fitValueAxis(
      [
        { open: 5217, realized: -2867 },
        { open: 757, realized: 0 },
      ],
      5,
    );
    expect(axis).toEqual({ min: -4000, max: 6000, step: 2000 });
  });

  test('all gains start at zero', () => {
    expect(fitValueAxis([{ open: 90, realized: 10 }], 4)).toEqual({ min: 0, max: 100, step: 25 });
  });

  test('nothing at all still gives a usable axis', () => {
    const axis = fitValueAxis([], 4);
    expect(axis.step).toBeGreaterThan(0);
    expect(axis.min).toBe(0);
  });
});

describe('compact money', () => {
  test('thousands as k, with a true minus and the currency', () => {
    expect(compactMoney(2349.8, 'USD')).toBe('$2.3k');
    expect(compactMoney(-10000, 'BRL')).toBe('−R$10k');
    expect(compactMoney(167, 'USD')).toBe('$167');
    expect(compactMoney(-0.2, 'USD')).toBe('$0');
  });
});
