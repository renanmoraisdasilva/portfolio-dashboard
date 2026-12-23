import { describe, expect, test } from 'vitest';
import { formatMoney, formatSigned, parseMoney } from './money';

describe('formatSigned', () => {
  test('adds an explicit + to a positive amount', () => {
    expect(formatSigned(1234.56, 'USD')).toBe(`+${formatMoney(1234.56, 'USD')}`);
  });

  test('keeps a single minus on a negative amount', () => {
    const out = formatSigned(-5, 'USD');
    expect(out).toBe(formatMoney(5, 'USD').replace(/^\$/, '-$'));
    expect(out.startsWith('+-')).toBe(false);
    expect(out.match(/-/g)).toHaveLength(1);
  });

  test('signs negative zero as positive rather than +-$0.00', () => {
    const out = formatSigned(-0, 'USD');
    expect(out).toBe(`+${formatMoney(0, 'USD')}`);
    expect(out).not.toContain('-');
  });

  test('signs zero as positive', () => {
    expect(formatSigned(0, 'BRL')).toBe(`+${formatMoney(0, 'BRL')}`);
  });

  test('handles BRL magnitudes', () => {
    expect(formatSigned(-1234.56, 'BRL')).toBe(`-${formatMoney(1234.56, 'BRL')}`);
  });

  test('honours maxFractionDigits', () => {
    expect(formatSigned(1234.56, 'USD', 0)).toBe(`+${formatMoney(1234.56, 'USD', 0)}`);
  });

  test('coerces null, undefined and unparseable strings to a signed zero', () => {
    for (const input of [null, undefined, 'abc']) {
      expect(formatSigned(input, 'USD')).toBe(`+${formatMoney(0, 'USD')}`);
    }
  });
});

describe('formatMoney memoisation', () => {
  test('repeated calls return identical output', () => {
    const first = formatMoney(1234.56, 'USD', 0);
    const second = formatMoney(9876.54, 'USD', 0);
    expect(first).toBe(formatMoney(1234.56, 'USD', 0));
    expect(second).toBe(formatMoney(9876.54, 'USD', 0));
    expect(first).not.toContain('.');
  });

  test('the 0-digit and default-digit variants do not share a formatter', () => {
    expect(formatMoney(1234.56, 'USD', 0)).not.toBe(formatMoney(1234.56, 'USD'));
    expect(formatMoney(1234.56, 'USD')).toContain('.56');
  });

  test('BRL and USD do not share a formatter', () => {
    expect(formatMoney(1234.56, 'BRL')).not.toBe(formatMoney(1234.56, 'USD'));
    expect(formatMoney(1234.56, 'BRL')).toContain(',56');
    expect(formatMoney(1234.56, 'USD')).toContain('.56');
  });
});

describe('parseMoney, reading what a person typed', () => {
  test.each([
    ['1000,50', 1_000.5],
    ['1.000,50', 1_000.5],
    ['R$ 1.000,50', 1_000.5],
    ['-1.000,50', -1_000.5],
    ['10.000', 10_000],
    ['1.000.000', 1_000_000],
    ['1.000.000,25', 1_000_000.25],
    ['1000', 1_000],
    ['+1000', 1_000],
    ['1000.50', 1_000.5],
    ['1.5', 1.5],
    ['0,5', 0.5],
  ])('in BRL, %s is %d', (typed, expected) => {
    expect(parseMoney(typed, 'BRL')).toBe(expected);
  });

  test.each([
    ['1000.50', 1_000.5],
    ['1,000.50', 1_000.5],
    ['$1,000.50', 1_000.5],
    ['-1,000.50', -1_000.5],
    ['10,000', 10_000],
    ['1,000,000', 1_000_000],
    ['1000', 1_000],
    ['+1000', 1_000],
    ['1000,50', 1_000.5],
    ['0.5', 0.5],
  ])('in USD, %s is %d', (typed, expected) => {
    expect(parseMoney(typed, 'USD')).toBe(expected);
  });

  test.each(['', 'abc', '-', '.', ','])('%j is zero, not NaN', (typed) => {
    expect(parseMoney(typed, 'BRL')).toBe(0);
    expect(parseMoney(typed, 'USD')).toBe(0);
  });

  test.each(['USD', 'BRL'] as const)('what formatMoney writes reads back the same in %s', (currency) => {
    for (const value of [0.5, 12.34, 999.99, 1_000, 1_234.56, 1_000_000.25]) {
      expect(parseMoney(formatMoney(value, currency), currency)).toBe(value);
    }
  });
});
