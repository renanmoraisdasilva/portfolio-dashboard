// @vitest-environment jsdom
import { beforeEach, describe, expect, test } from 'vitest';
import type { Chart, TooltipModel } from 'chart.js';
import { renderSourceTooltip, type SourceBar } from './marketSourceTooltip';

const money = (x: number) => (x < 0 ? '−' : '+') + '$' + Math.abs(x);
let host: HTMLDivElement;
let chart: Chart;

const at = (dataIndex: number, opacity = 1) =>
  ({ opacity, caretX: 100, caretY: 50, dataPoints: [{ dataIndex }] }) as unknown as TooltipModel<'bar'>;
const tip = () => host.querySelector<HTMLDivElement>('.pl-tip')!;
const rows = () => [...tip().querySelectorAll('.pl-tip-row')].map((r) => r.textContent);

const bars: SourceBar[] = [
  { label: 'ETH', kind: 'asset', open: -400, realized: 900, total: 500 },
  { label: 'BTC', kind: 'asset', open: 1600, realized: 0, total: 1600 },
  { label: 'SOL', kind: 'asset', open: -350, realized: -200, total: -550 },
  { label: 'Reais cash (interest)', kind: 'interest', open: 0, realized: 1500, total: 1500 },
  { label: '<img src=x onerror=alert(1)>', kind: 'asset', open: 1, realized: 0, total: 1 },
];

beforeEach(() => {
  document.body.replaceChildren();
  host = document.createElement('div');
  const canvas = document.createElement('canvas');
  host.appendChild(canvas);
  document.body.appendChild(host);
  chart = { canvas, width: 800 } as unknown as Chart;
});

describe('the Market P/L by source tooltip', () => {
  test('lists both parts of a row and the total, coloured by sign', () => {
    renderSourceTooltip(chart, at(0), bars, money);
    expect(tip().querySelector('.pl-tip-title')?.textContent).toBe('ETH');
    expect(rows()).toEqual(['Realized (sales)+$900', 'Open (still held)−$400']);
    expect(tip().querySelector('.pl-tip-total b')?.className).toBe('up');
    expect(tip().style.opacity).toBe('1');
  });

  test('leaves out a part that is zero', () => {
    renderSourceTooltip(chart, at(1), bars, money);
    expect(rows()).toEqual(['Open (still held)+$1600']);
  });

  test('a loss total is red', () => {
    renderSourceTooltip(chart, at(2), bars, money);
    expect(tip().querySelector('.pl-tip-total b')?.className).toBe('down');
  });

  test('interest is one line, with a note that it is always realized', () => {
    renderSourceTooltip(chart, at(3), bars, money);
    expect(rows()).toEqual(['Interest received+$1500']);
    expect(tip().querySelector('.pl-tip-note')?.textContent).toContain('Always realized');
  });

  test('a label is text, never markup', () => {
    renderSourceTooltip(chart, at(4), bars, money);
    expect(tip().querySelector('img')).toBeNull();
    expect(tip().querySelector('.pl-tip-title')?.textContent).toBe('<img src=x onerror=alert(1)>');
  });

  test('hides when the pointer leaves, and reuses one element', () => {
    renderSourceTooltip(chart, at(0), bars, money);
    renderSourceTooltip(chart, at(0, 0), bars, money);
    expect(tip().style.opacity).toBe('0');
    expect(host.querySelectorAll('.pl-tip')).toHaveLength(1);
  });
});
