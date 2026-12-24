<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import {
  CandlestickSeries,
  createChart,
  CrosshairMode,
  LineSeries,
  LineStyle,
  type CandlestickData,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import { useDashboardStore } from '../../stores/dashboard';

const store = useDashboardStore();

const el = ref<HTMLDivElement | null>(null);
const chart = shallowRef<IChartApi | null>(null);
const candleSeries = shallowRef<ISeriesApi<'Candlestick'> | null>(null);
const projectionSeries = shallowRef<ISeriesApi<'Line'> | null>(null);
let resizeObserver: ResizeObserver | null = null;

function build(): void {
  const container = el.value;
  if (!container) return;

  chart.value = createChart(container, {
    width: container.clientWidth || 800,
    height: container.clientHeight || 320,
    layout: {
      background: { color: 'transparent' },
      textColor: '#6b7a92',
      fontFamily: 'Inter, system-ui, sans-serif',
      fontSize: 12,
    },
    grid: {
      vertLines: { color: 'rgba(36,48,71,0.45)' },
      horzLines: { color: 'rgba(36,48,71,0.45)' },
    },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: { color: '#44557a', labelBackgroundColor: '#1f2a44' },
      horzLine: { color: '#44557a', labelBackgroundColor: '#1f2a44' },
    },
    rightPriceScale: { borderColor: 'rgba(36,48,71,0.8)' },
    timeScale: {
      borderColor: 'rgba(36,48,71,0.8)',
      timeVisible: true,
      secondsVisible: false,
      barSpacing: 8,
      minBarSpacing: 3,
      fixRightEdge: true,
      rightOffset: 4,
    },
  });

  candleSeries.value = chart.value.addSeries(CandlestickSeries, {
    upColor: '#34d399',
    downColor: '#f87171',
    borderUpColor: '#34d399',
    borderDownColor: '#f87171',
    wickUpColor: '#34d399',
    wickDownColor: '#f87171',
    priceLineVisible: false,
    lastValueVisible: true,
    priceFormat: { type: 'price', precision: 0, minMove: 1 },
  });

  projectionSeries.value = chart.value.addSeries(LineSeries, {
    color: 'rgba(96, 165, 250, 0.9)',
    lineWidth: 2,
    lineStyle: LineStyle.Dashed,
    visible: false,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: true,
  });

  resizeObserver = new ResizeObserver(() => {
    if (!chart.value || !el.value) return;
    const w = el.value.clientWidth;
    const h = el.value.clientHeight;
    if (w > 0 && h > 0) chart.value.applyOptions({ width: w, height: h });
  });
  resizeObserver.observe(container);
}

function destroy(): void {
  resizeObserver?.disconnect();
  resizeObserver = null;
  chart.value?.remove();
  chart.value = null;
  candleSeries.value = null;
  projectionSeries.value = null;
}

function sync(): void {
  const candles: CandlestickData<UTCTimestamp>[] = store.valueCandles.map((c) => ({
    time: c.time as UTCTimestamp,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
  }));
  candleSeries.value?.setData(candles);

  if (store.projectionEnabled && store.activeMetric === 'value') {
    const line: Array<{ time: UTCTimestamp; value: number }> = store.projection.map((p: { ts: number; v: number }) => ({
      time: Math.floor(p.ts / 1000) as UTCTimestamp,
      value: p.v,
    }));
    projectionSeries.value?.setData(line);
    projectionSeries.value?.applyOptions({ visible: true });
  } else {
    projectionSeries.value?.setData([]);
    projectionSeries.value?.applyOptions({ visible: false });
  }
  chart.value?.timeScale().fitContent();
}

onMounted(() => {
  build();
  sync();
});

watch(() => [store.valueCandles, store.projection, store.activeMetric, store.projectionEnabled], sync, { deep: true });

onBeforeUnmount(destroy);
</script>

<template>
  <div ref="el" style="position: absolute; inset: 0"></div>
</template>
