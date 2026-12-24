import { Router } from 'express';
import { getSettings, parseEmergencyFund, saveEmergencyFund } from '../services/settings';

export const settingsRouter = Router();

settingsRouter.get('/', async (_req, res) => {
  try {
    res.json(await getSettings());
  } catch (err) {
    console.error('[settings] GET /api/settings failed:', err);
    res.status(500).json({ error: 'Failed to load settings' });
  }
});

settingsRouter.put('/emergency-fund', async (req, res) => {
  const parsed = parseEmergencyFund(req.body);
  if (!parsed.ok) {
    res.status(400).json({ error: `Emergency fund ${parsed.error}` });
    return;
  }
  try {
    await saveEmergencyFund(parsed.value);
    res.json(await getSettings());
  } catch (err) {
    console.error('[settings] PUT /api/settings/emergency-fund failed:', err);
    res.status(500).json({ error: 'Failed to save the emergency fund target' });
  }
});
