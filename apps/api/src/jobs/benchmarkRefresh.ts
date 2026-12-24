import { refreshBenchmarkRates, type RefreshResult } from '../services/benchmarkRates';
import { backfillFxRates } from '../services/fxRates';
import { schedule } from './scheduler';

/** Fetching only what is missing makes a run cheap, so twice a day catches each new CDI publication promptly. */
const BENCHMARK_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;

async function report(results: RefreshResult[]): Promise<void> {
  for (const r of results) {
    if (r.error) console.warn(`[benchmarks] ${r.series} refresh failed: ${r.error}; the last stored rate stays in use`);
    else if (r.stored > 0) console.log(`[benchmarks] ${r.series}: stored ${r.stored} rate(s)`);
  }
  // New PTAX rates can date records that had none, or upgrade an estimate (FU-1).
  const dated = await backfillFxRates();
  const total = dated.trades + dated.cash + dated.interest;
  if (total > 0) console.log(`[fx] dated ${dated.trades} trades, ${dated.cash} cash entries, ${dated.interest} interest months`);
}

export async function startBenchmarkRefreshJob(): Promise<void> {
  try {
    await report(await refreshBenchmarkRates());
  } catch (err) {
    console.warn('Benchmark rate initial refresh failed:', err instanceof Error ? err.message : String(err));
  }

  schedule('benchmark rates refresh', BENCHMARK_REFRESH_INTERVAL_MS, () => {
    refreshBenchmarkRates()
      .then(report)
      .catch((err) => console.error('Benchmark rate scheduled refresh error:', err));
  });
}
