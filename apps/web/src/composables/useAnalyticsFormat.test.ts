import { describe, expect, test } from 'vitest';
import { fmtAbsPoints, fmtMoney, fmtPercent, fmtPoints, fmtSignedMoney, fmtSignedPercent, toneOf } from './useAnalyticsFormat';

describe('analytics formatting', () => {
  test('percentages take fractions and use a real minus sign', () => {
    expect(fmtPercent(0.0245)).toBe('2.45%');
    expect(fmtPercent(-0.058, 1)).toBe('−5.8%');
    expect(fmtSignedPercent(0.0245)).toBe('+2.45%');
    expect(fmtSignedPercent(-0.0245)).toBe('−2.45%');
  });

  test('a value that rounds to zero has no sign', () => {
    expect(fmtSignedPercent(-0.00001)).toBe('0.00%');
    expect(fmtPercent(-0.00001)).toBe('0.00%');
    expect(fmtPoints(0.0001)).toBe('0.0 pp');
  });

  test('differences are in percentage points', () => {
    expect(fmtPoints(-0.0349)).toBe('−3.5 pp');
    expect(fmtAbsPoints(-0.0349)).toBe('3.5 pp');
  });

  test('money is formatted in the reporting currency, without cents', () => {
    expect(fmtMoney(1234.56, 'USD')).toBe('$1,235');
    expect(fmtSignedMoney(-1234.56, 'USD')).toBe('−$1,235');
    expect(fmtSignedMoney(1234.56, 'BRL')).toMatch(/^\+R\$\s?1\.235$/);
  });

  test('missing values read as a dash', () => {
    expect(fmtPercent(null)).toBe('—');
    expect(fmtMoney(undefined, 'USD')).toBe('—');
    expect(fmtPoints(Number.NaN)).toBe('—');
  });

  test('tone marks gains and losses, and nothing else', () => {
    expect(toneOf(1)).toBe('up');
    expect(toneOf(-1)).toBe('down');
    expect(toneOf(0)).toBe('');
    expect(toneOf(null)).toBe('');
  });
});
