import { describe, expect, test } from 'vitest';
import { ageText } from './priceAge';

describe('price age', () => {
  test('reads in the largest sensible unit', () => {
    expect(ageText(30_000)).toBe('1 min');
    expect(ageText(12 * 60_000)).toBe('12 min');
    expect(ageText(60 * 60_000)).toBe('1 hour');
    expect(ageText(5 * 3_600_000)).toBe('5 hours');
    expect(ageText(72 * 3_600_000)).toBe('3 days');
  });
});
