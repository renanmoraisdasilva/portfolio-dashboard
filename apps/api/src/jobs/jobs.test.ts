import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { refreshAllPeriods } from '../services/analyticsService';
import { computeAndInsertHistoryPoint } from '../services/historyManager';
import { refreshPrices } from '../services/priceFetcher';
import { startWorkerJobs, stopWorkerJobs } from './index';
import { schedule } from './scheduler';

vi.mock('../services/priceFetcher', () => ({ refreshPrices: vi.fn() }));
vi.mock('../services/analyticsService', () => ({ refreshAllPeriods: vi.fn() }));
vi.mock('../services/historyManager', () => ({ computeAndInsertHistoryPoint: vi.fn() }));

const prices = refreshPrices as unknown as ReturnType<typeof vi.fn>;
const analytics = refreshAllPeriods as unknown as ReturnType<typeof vi.fn>;
const history = computeAndInsertHistoryPoint as unknown as ReturnType<typeof vi.fn>;

const MINUTE = 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  prices.mockReset().mockResolvedValue(undefined);
  analytics.mockReset().mockResolvedValue(undefined);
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
    analytics.mockImplementation(() => Promise.resolve(order.push('analytics')));
    history.mockImplementation(() => Promise.resolve(order.push('history')));

    await startWorkerJobs();

    expect(order).toEqual(['prices', 'analytics', 'history']);
  });

  test.each([
    ['prices', prices],
    ['analytics', analytics],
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
    analytics.mockClear();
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

  test('refreshes analytics every day', async () => {
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE);
    expect(analytics).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['prices', prices, 8 * MINUTE],
    ['a snapshot', history, 30 * MINUTE],
    ['analytics', analytics, 24 * 60 * MINUTE],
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
