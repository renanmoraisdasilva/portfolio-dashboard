import { Router } from 'express';
import { ANALYTICS_PERIODS, type AnalyticsPeriod, type ReportCurrency } from '@portfolio-dashboard/shared';
import { buildAnalyticsReport } from '../services/analyticsReport';
import { ANALYTICS_CACHE_KEY, getOrSetResponse } from '../services/responseCache';

const router = Router();

/** Reports are computed on request; this only absorbs repeated loads and tab switches. */
const REPORT_TTL_MS = 30_000;

router.get('/', async (req, res) => {
  // A repeated or nested query parameter arrives as an array or object; only a plain string is valid.
  const period = (
    typeof req.query.period === 'string' ? req.query.period : req.query.period === undefined ? 'ALL' : ''
  ) as AnalyticsPeriod;
  const currency = (
    typeof req.query.currency === 'string' ? req.query.currency : req.query.currency === undefined ? 'USD' : ''
  ) as ReportCurrency;

  if (!ANALYTICS_PERIODS.includes(period)) {
    return res.status(400).json({ error: `period must be one of ${ANALYTICS_PERIODS.join(', ')}` });
  }
  if (currency !== 'USD' && currency !== 'BRL') {
    return res.status(400).json({ error: 'currency must be USD or BRL' });
  }

  try {
    // Saving a setting is a PUT, which clears every cached report (see createApp), so the target needs no key of its own.
    const key = `${ANALYTICS_CACHE_KEY}:${period}:${currency}`;
    const report = await getOrSetResponse(key, REPORT_TTL_MS, () => buildAnalyticsReport({ period, currency }));
    res.json(report);
  } catch (err) {
    console.error('[analytics] GET /api/analytics failed:', err);
    res.status(500).json({ error: 'Failed to compute analytics' });
  }
});

export default router;
