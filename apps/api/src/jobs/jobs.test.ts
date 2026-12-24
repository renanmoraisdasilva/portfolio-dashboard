import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { refreshBenchmarkRates } from '../services/benchmarkRates';
import { computeAndInsertHistoryPoint } from '../services/historyManager';
import { refreshPrices } from '../services/priceFetcher';
import { startWorkerJobs, stopWorkerJobs } from './index';
import { schedule } from './scheduler';

vi.mock('../services/priceFetcher', () => ({ refreshPrices: vi.fn() }));
vi.mock('../services/benchmarkRates', () => ({ refreshBenchmarkRates: vi.fn() }));
vi.mock('../services/fxRates', () => ({ backfillFxRates: vi.fn(async () => ({ trades: 0, cash: 0, interest: 0 })) }));
vi.mock('../services/historyManager', () => ({ computeAndInsertHistoryPoint: vi.fn() }));

const prices = refreshPrices as unknown as ReturnType<typeof vi.fn>;
const benchmarks = refreshBenchmarkRates as unknown as ReturnType<typeof vi.fn>;
const history = computeAndInsertHistoryPoint as unknown as ReturnType<typeof vi.fn>;

const MINUTE = 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  prices.mockReset().mockResolvedValue(undefined);
  benchmarks.mockReset().mockResolvedValue([]);
  history.mockReset().mockResolvedValue({ ts: 1 });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  stopWorkerJobs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('starting the worker', () => {
  test('runs each job once straight away, prices first so the others have them', async () => {
    const order: string[] = [];
    prices.mockImplementation(() => Promise.resolve(order.push('prices')));
    benchmarks.mockImplementation(() => Promise.resolve(void order.push('benchmarks')).then(() => []));
    history.mockImplementation(() => Promise.resolve(order.push('history')));

    await startWorkerJobs();

    expect(order).toEqual(['prices', 'benchmarks', 'history']);
  });

  test.each([
    ['prices', prices],
    ['benchmark rates', benchmarks],
    ['a snapshot', history],
  ])('%s failing at startup does not stop the worker, and the schedules still start', async (_label, job) => {
    job.mockRejectedValueOnce(new Error('boom'));

    await expect(startWorkerJobs()).resolves.toBeUndefined();

    expect(vi.getTimerCount()).toBe(3);
  });
});

describe('while the worker runs', () => {
  beforeEach(async () => {
    await startWorkerJobs();
    prices.mockClear();
    benchmarks.mockClear();
    history.mockClear();
  });

  test('refreshes prices every 8 minutes', async () => {
    await vi.advanceTimersByTimeAsync(8 * MINUTE - 1);
    expect(prices).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(prices).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(8 * MINUTE);
    expect(prices).toHaveBeenCalledTimes(2);
  });

  test('saves a snapshot every 30 minutes', async () => {
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(history).toHaveBeenCalledTimes(1);
  });

  test('refreshes benchmark rates every 12 hours', async () => {
    await vi.advanceTimersByTimeAsync(12 * 60 * MINUTE);
    expect(benchmarks).toHaveBeenCalledTimes(1);
  });

  test('a source that fails is reported, not thrown', async () => {
    benchmarks.mockResolvedValueOnce([{ series: 'CDI', stored: 0, error: 'HTTP 503' }]);
    await vi.advanceTimersByTimeAsync(12 * 60 * MINUTE);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('CDI refresh failed: HTTP 503'));
    expect(console.error).not.toHaveBeenCalled();
  });

  test.each([
    ['prices', prices, 8 * MINUTE],
    ['a snapshot', history, 30 * MINUTE],
    ['benchmark rates', benchmarks, 12 * 60 * MINUTE],
  ])('%s failing on schedule is logged, and tried again next time', async (_label, job, interval) => {
    job.mockRejectedValueOnce(new Error('boom'));
    await vi.advanceTimersByTimeAsync(interval);
    expect(console.error).toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(interval);
    expect(job).toHaveBeenCalledTimes(2);
  });
});

describe('stopping', () => {
  test('cancels every schedule, and reports how many', async () => {
    await startWorkerJobs();
    prices.mockClear();

    stopWorkerJobs();

    expect(vi.getTimerCount()).toBe(0);
    expect(console.log).toHaveBeenCalledWith('[jobs] stopped 3 scheduled job(s)');
    await vi.advanceTimersByTimeAsync(8 * MINUTE);
    expect(prices).not.toHaveBeenCalled();
  });

  test('with nothing running, it does nothing', () => {
    const log = console.log as unknown as ReturnType<typeof vi.fn>;
    log.mockClear();
    stopWorkerJobs();
    expect(log).not.toHaveBeenCalled();
  });
});

describe('schedule', () => {
  test.each([
    [8 * MINUTE, '8min'],
    [2 * 60 * MINUTE, '2h'],
    [24 * 60 * MINUTE, '1d'],
  ])('%d ms reads as %s', (ms, text) => {
    schedule('job', ms, () => {});
    expect(console.log).toHaveBeenCalledWith(`[jobs] job scheduled every ${text}`);
  });
});
