import { startBenchmarkRefreshJob } from './benchmarkRefresh';
import { startHistorySnapshotJob } from './historySnapshot';
import { startPriceRefreshJob } from './priceRefresh';

export { stopWorkerJobs } from './scheduler';

export async function startWorkerJobs(): Promise<void> {
  await startPriceRefreshJob();
  await startBenchmarkRefreshJob();
  await startHistorySnapshotJob();
}
