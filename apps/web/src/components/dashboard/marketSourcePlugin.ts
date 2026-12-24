import type { Chart, Plugin } from 'chart.js';

/**
 * Draws what Chart.js has no option for on the "Market P/L by source" chart:
 * each row's total at the end of the row, and a line separating the assets from
 * the interest rows below them. On a phone the chart is vertical: the totals sit
 * above the columns and the line runs between them.
 */
export interface MarketSourceLabelOptions {
  /** The total of each row, in row order. */
  totals?: readonly number[];
  format?: (value: number) => string;
  /** Index of the first interest row; a line is drawn above it. Null when there is none, or nothing above it. */
  separatorBefore?: number | null;
  upColor?: string;
  downColor?: string;
  flatColor?: string;
  separatorColor?: string;
  font?: string;
  /** Columns instead of rows: the categories run along x. */
  vertical?: boolean;
  /** Called after every draw, with the scales laid out (the phone layout pins its value axis from it). */
  onDrawn?: (chart: Chart<'bar'>) => void;
}

export function totalColor(value: number, opts: MarketSourceLabelOptions): string {
  if (Math.round(value) === 0) return opts.flatColor ?? '#94a3b8';
  return value > 0 ? (opts.upColor ?? '#4ade80') : (opts.downColor ?? '#f87171');
}

export const marketSourcePlugin: Plugin<'bar'> = {
  id: 'marketSource',
  afterDatasetsDraw(chart: Chart<'bar'>, _args, options) {
    const opts = (options ?? {}) as MarketSourceLabelOptions;
    const totals = opts.totals ?? [];
    const vertical = opts.vertical === true;
    const category = vertical ? chart.scales.x : chart.scales.y;
    if (!category || totals.length === 0) return;
    const { ctx, chartArea } = chart;
    const format = opts.format ?? ((v: number) => String(Math.round(v)));

    ctx.save();
    ctx.font = opts.font ?? '700 13px Inter, system-ui, sans-serif';
    ctx.textAlign = vertical ? 'center' : 'left';
    ctx.textBaseline = 'middle';
    totals.forEach((value, index) => {
      ctx.fillStyle = totalColor(value, opts);
      const at = category.getPixelForValue(index);
      if (vertical) ctx.fillText(format(value), at, chartArea.top - 14);
      else ctx.fillText(format(value), chartArea.right + 12, at);
    });

    const sep = opts.separatorBefore;
    if (typeof sep === 'number' && sep > 0 && sep < totals.length) {
      const mid = Math.round((category.getPixelForValue(sep - 1) + category.getPixelForValue(sep)) / 2) + 0.5;
      ctx.strokeStyle = opts.separatorColor ?? '#2d3748';
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (vertical) {
        ctx.moveTo(mid, 0);
        ctx.lineTo(mid, chart.height);
      } else {
        ctx.moveTo(0, mid);
        ctx.lineTo(chart.width, mid);
      }
      ctx.stroke();
    }
    ctx.restore();
    opts.onDrawn?.(chart);
  },
};
