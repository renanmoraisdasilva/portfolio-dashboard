import { Router, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { run, all, get } from '../db';
import { Alert } from '../models';
import { sendNtfyNotification } from '../services/ntfyService';
import { SYMBOLS } from '../config/symbols';

export const alertsRouter = Router();

const isPositive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

/**
 * Why this alert could never work as intended, if so. A negative threshold fires
 * on almost any price, and a symbol with no prices never fires at all, so both
 * would look like a working alert that does the wrong thing.
 */
function alertProblem(alert: Record<string, unknown>): string | null {
  if (typeof alert.symbol !== 'string' || !SYMBOLS[alert.symbol.toUpperCase()]) return `Unknown symbol: ${String(alert.symbol)}`;
  if (alert.alert_type !== 'value' && alert.alert_type !== 'percentage') return 'alert_type must be "value" or "percentage"';
  if (alert.condition !== 'above' && alert.condition !== 'below') return 'condition must be "above" or "below"';
  if (!isPositive(alert.threshold)) return 'threshold must be a positive number';
  if (alert.alert_type === 'percentage' && (alert.reference_price === undefined || alert.reference_price === null)) {
    return 'reference_price is required for percentage-based alerts';
  }
  if (alert.reference_price !== undefined && alert.reference_price !== null && !isPositive(alert.reference_price)) {
    return 'reference_price must be a positive number';
  }
  return null;
}

alertsRouter.get('/', async (req: Request, res: Response) => {
  try {
    const alerts = await all<Alert>('SELECT * FROM alerts ORDER BY created_at DESC');
    res.json(alerts);
  } catch (err) {
    console.error('Error fetching alerts', err);
    res.status(500).json({ error: 'Failed to fetch alerts' });
  }
});

alertsRouter.get('/triggered', async (req: Request, res: Response) => {
  try {
    const triggered = await all<Alert>(
      `SELECT * FROM alerts WHERE triggered_at IS NOT NULL AND is_dismissed = 0 ORDER BY triggered_at DESC`,
    );
    res.json(triggered);
  } catch (err) {
    console.error('Error fetching triggered alerts', err);
    res.status(500).json({ error: 'Failed to fetch triggered alerts' });
  }
});

alertsRouter.post('/', async (req: Request, res: Response) => {
  try {
    const { symbol, alert_type, threshold, condition, reference_price } = req.body;

    if (!symbol || !alert_type || threshold === undefined || !condition) {
      return res.status(400).json({ error: 'Missing required fields: symbol, alert_type, threshold, condition' });
    }

    const problem = alertProblem(req.body);
    if (problem) return res.status(400).json({ error: problem });

    const id = randomUUID();
    const now = Date.now();

    await run(
      'INSERT INTO alerts (id, symbol, alert_type, threshold, condition, reference_price, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, symbol.toUpperCase(), alert_type, threshold, condition, reference_price ?? null, 1, now],
    );

    const alert = await get<Alert>('SELECT * FROM alerts WHERE id = ?', [id]);
    res.status(201).json({ alert });
  } catch (err) {
    console.error('Error creating alert', err);
    res.status(500).json({ error: 'Failed to create alert' });
  }
});

alertsRouter.put('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { symbol, alert_type, threshold, condition, reference_price, is_active } = req.body;

    const updates: { field: string; value: any }[] = [];

    if (symbol !== undefined)
      updates.push({ field: 'symbol', value: typeof symbol === 'string' ? symbol.toUpperCase() : symbol });
    if (alert_type !== undefined) updates.push({ field: 'alert_type', value: alert_type });
    if (threshold !== undefined) updates.push({ field: 'threshold', value: threshold });
    if (condition !== undefined) updates.push({ field: 'condition', value: condition });
    if (reference_price !== undefined) updates.push({ field: 'reference_price', value: reference_price ?? null });
    if (is_active !== undefined) updates.push({ field: 'is_active', value: is_active ? 1 : 0 });

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    const existing = await get<Alert>('SELECT * FROM alerts WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'Alert not found' });

    // Checked as the alert will end up, since a change can break a rule by itself.
    const problem = alertProblem({ ...existing, ...Object.fromEntries(updates.map((u) => [u.field, u.value])) });
    if (problem) return res.status(400).json({ error: problem });

    const setClause = updates.map((u) => `${u.field} = ?`).join(', ');
    const values = updates.map((u) => u.value);
    values.push(id);

    await run(`UPDATE alerts SET ${setClause} WHERE id = ?`, values);

    const alert = await get<Alert>('SELECT * FROM alerts WHERE id = ?', [id]);
    res.json({ alert });
  } catch (err) {
    console.error('Error updating alert', err);
    res.status(500).json({ error: 'Failed to update alert' });
  }
});

alertsRouter.delete('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    await run('DELETE FROM alerts WHERE id = ?', [id]);
    res.status(204).send();
  } catch (err) {
    console.error('Error deleting alert', err);
    res.status(500).json({ error: 'Failed to delete alert' });
  }
});

alertsRouter.post('/dismiss/:alertId', async (req: Request, res: Response) => {
  try {
    const { alertId } = req.params;
    const now = Date.now();

    await run('UPDATE alerts SET is_dismissed = 1, dismissed_at = ? WHERE id = ?', [now, alertId]);

    const alert = await get<Alert>('SELECT * FROM alerts WHERE id = ?', [alertId]);

    if (!alert) {
      return res.status(404).json({ error: 'Alert not found' });
    }

    res.json({ alert });
  } catch (err) {
    console.error('Error dismissing alert', err);
    res.status(500).json({ error: 'Failed to dismiss alert' });
  }
});

alertsRouter.post('/test-notify', async (req: Request, res: Response) => {
  try {
    const { title, message } = req.body || {};
    const t = title || 'Portfolio test notification';
    const m = message || 'This is a test notification from portfolio-dashboard';

    const result = await sendNtfyNotification({ title: t, message: m, tags: ['test_tube'] });

    if (!result.sent) {
      if (result.reason === 'not-configured') {
        return res.status(503).json({
          success: false,
          error: 'NTFY is not configured',
          details: 'Set PORTFOLIO_NTFY_TOPIC on the server (and PORTFOLIO_NTFY_SERVER if not using ntfy.sh).',
        });
      }
      return res.status(502).json({ success: false, error: 'Failed to send notification', details: result.detail });
    }

    res.json({ success: true });
  } catch (err) {
    console.error('Failed to send test notification', err);
    res.status(500).json({ error: 'Failed to send notification', details: err instanceof Error ? err.message : String(err) });
  }
});
