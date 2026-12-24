import { monthEndTs } from '@portfolio-dashboard/shared';

/**
 * When a month of interest entered the books (`interest.created_at`). The analytics
 * date interest by it, and `recomputeHistoryAt` counts only what was recorded by a
 * given time, so a restore or a seed must not stamp every month with "now" (bug 22).
 *
 * A recorded time is kept as it is. Without one — a backup from before the export
 * carried it, or the fixture — the month is dated when it was earned: its last
 * millisecond, but never later than `now`, so a month still in progress is not
 * booked in the future.
 */
export function interestRecordedAt(month: unknown, createdAt: unknown, now = Date.now()): number {
  if (typeof createdAt === 'number' && Number.isFinite(createdAt) && createdAt > 0) return createdAt;
  const monthEnd = typeof month === 'string' ? monthEndTs(month) : null;
  return monthEnd == null ? now : Math.min(monthEnd, now);
}
