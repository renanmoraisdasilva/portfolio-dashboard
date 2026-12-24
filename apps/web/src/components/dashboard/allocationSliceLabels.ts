import type { Chart, Plugin } from 'chart.js';

/**
 * Names on the allocation doughnut's bigger slices, like the chart had before:
 * a slice of at least `minShare` of the ring carries its label at the middle of
 * its arc, in dark or white ink — whichever reads on the slice's colour. Smaller
 * slices are named in the legend and in the centre on hover.
 */
export interface SliceLabelOptions {
  minShare?: number;
  font?: string;
  /** Shorter text for the ring than for the legend ("Reais cash" → "Reais"). */
  short?: (label: string) => string;
}

/** Dark ink on light colours, white on dark, by perceived brightness. */
export function inkOn(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return '#ffffff';
  const n = parseInt(m[1], 16);
  const brightness = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return brightness > 150 ? '#0a0e1a' : '#ffffff';
}

export const allocationSliceLabels: Plugin<'doughnut'> = {
  id: 'allocationSliceLabels',
  afterDatasetsDraw(chart: Chart<'doughnut'>, _args, options) {
    const opts = (options ?? {}) as SliceLabelOptions;
    const dataset = chart.data.datasets[0];
    if (!dataset) return;
    const values = dataset.data.map((v) => Number(v) || 0);
    const total = values.reduce((a, b) => a + b, 0);
    if (total <= 0) return;
    const colors = (dataset.backgroundColor ?? []) as string[];
    const labels = (chart.data.labels ?? []) as string[];
    const { ctx } = chart;
    ctx.save();
    ctx.font = opts.font ?? '700 11px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    chart.getDatasetMeta(0).data.forEach((arc, i) => {
      if (values[i] / total < (opts.minShare ?? 0.08)) return;
      const { x, y, startAngle, endAngle, innerRadius, outerRadius } = arc.getProps(
        ['x', 'y', 'startAngle', 'endAngle', 'innerRadius', 'outerRadius'],
        true,
      ) as unknown as { x: number; y: number; startAngle: number; endAngle: number; innerRadius: number; outerRadius: number };
      const angle = (startAngle + endAngle) / 2;
      const r = (innerRadius + outerRadius) / 2;
      ctx.fillStyle = inkOn(colors[i] ?? '');
      const text = opts.short ? opts.short(labels[i] ?? '') : (labels[i] ?? '');
      ctx.fillText(text, x + Math.cos(angle) * r, y + Math.sin(angle) * r);
    });
    ctx.restore();
  },
};
