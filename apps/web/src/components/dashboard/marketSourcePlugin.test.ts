import { describe, expect, test } from 'vitest';
import type { Chart } from 'chart.js';
import { marketSourcePlugin, totalColor } from './marketSourcePlugin';

function fakeChart() {
  const calls: Array<[string, ...unknown[]]> = [];
  const ctx = new Proxy(
    {},
    {
      get: (_t, prop: string) => (prop in store ? store[prop] : (...args: unknown[]) => void calls.push([prop, ...args])),
      set: (_t, prop: string, value) => {
        store[prop] = value;
        calls.push([`set:${prop}`, value]);
        return true;
      },
    },
  );
  const store: Record<string, unknown> = {};
  const chart = {
    ctx,
    width: 800,
    chartArea: { left: 150, right: 700, top: 0, bottom: 300 },
    height: 340,
    scales: { y: { getPixelForValue: (i: number) => 20 + i * 40 }, x: { getPixelForValue: (i: number) => 30 + i * 60 } },
  } as unknown as Chart<'bar'>;
  return { chart, calls };
}

describe('marketSourcePlugin', () => {
  test('writes each row’s total after the plot, coloured by sign', () => {
    const { chart, calls } = fakeChart();
    const draw = marketSourcePlugin.afterDatasetsDraw as (c: Chart<'bar'>, a: unknown, o: unknown) => void;
    draw(chart, {}, { totals: [500, -300], format: (v: number) => `T${v}` });

    const texts = calls.filter(([name]) => name === 'fillText');
    expect(texts).toEqual([
      ['fillText', 'T500', 712, 20],
      ['fillText', 'T-300', 712, 60],
    ]);
    const fills = calls.filter(([name]) => name === 'set:fillStyle').map(([, v]) => v);
    expect(fills).toEqual(['#4ade80', '#f87171']);
  });

  test('draws the line above the first interest row, halfway between the rows', () => {
    const { chart, calls } = fakeChart();
    const draw = marketSourcePlugin.afterDatasetsDraw as (c: Chart<'bar'>, a: unknown, o: unknown) => void;
    draw(chart, {}, { totals: [1, 2, 3], separatorBefore: 2 });

    expect(calls).toContainEqual(['moveTo', 0, 80.5]);
    expect(calls).toContainEqual(['lineTo', 800, 80.5]);
  });

  test('no line when nothing sits above the interest rows', () => {
    const { chart, calls } = fakeChart();
    const draw = marketSourcePlugin.afterDatasetsDraw as (c: Chart<'bar'>, a: unknown, o: unknown) => void;
    draw(chart, {}, { totals: [1], separatorBefore: 0 });
    expect(calls.some(([name]) => name === 'moveTo')).toBe(false);
  });

  test('a total that rounds to zero is neither green nor red', () => {
    expect(totalColor(0.3, {})).toBe('#94a3b8');
    expect(totalColor(-2, {})).toBe('#f87171');
  });

  test('vertical (phones): totals above each column, the line between the columns', () => {
    const { chart, calls } = fakeChart();
    const draw = marketSourcePlugin.afterDatasetsDraw as (c: Chart<'bar'>, a: unknown, o: unknown) => void;
    let drawn = 0;
    draw(chart, {}, { vertical: true, totals: [5, -3, 1], separatorBefore: 2, format: String, onDrawn: () => drawn++ });

    expect(calls.filter(([name]) => name === 'fillText')).toEqual([
      ['fillText', '5', 30, -14],
      ['fillText', '-3', 90, -14],
      ['fillText', '1', 150, -14],
    ]);
    expect(calls).toContainEqual(['moveTo', 120.5, 0]);
    expect(calls).toContainEqual(['lineTo', 120.5, 340]);
    expect(drawn).toBe(1);
  });
});
