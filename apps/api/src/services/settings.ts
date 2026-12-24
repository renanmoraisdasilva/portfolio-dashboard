import { all, get, run } from '../db';

import { DEFAULT_EMERGENCY_FUND, parseEmergencyFund, type EmergencyFundSetting, type ParseResult } from './settingParsers';

export { DEFAULT_EMERGENCY_FUND, parseEmergencyFund, type EmergencyFundSetting };

/**
 * Preferences stored in the `settings` table, so they follow the data: the
 * same on every browser, and restored with a backup. Each known key has a
 * parser that is the single definition of a valid value — the API, the backup
 * import and the readers all go through it.
 */

async function read<T>(key: string, parse: (input: unknown) => ParseResult<T>, fallback: T): Promise<T> {
  const row = await get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key]);
  if (!row) return fallback;
  try {
    const parsed = parse(JSON.parse(row.value));
    return parsed.ok ? parsed.value : fallback;
  } catch {
    return fallback;
  }
}

export function getEmergencyFund(): Promise<EmergencyFundSetting> {
  return read('emergencyFund', parseEmergencyFund, DEFAULT_EMERGENCY_FUND);
}

export async function saveEmergencyFund(value: EmergencyFundSetting, now = Date.now()): Promise<void> {
  await run('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)', [
    'emergencyFund',
    JSON.stringify(value),
    now,
  ]);
}

export interface Settings {
  emergencyFund: EmergencyFundSetting;
}

export async function getSettings(): Promise<Settings> {
  return { emergencyFund: await getEmergencyFund() };
}

/** Raw rows, for the backup export. */
export function exportSettingRows(): Promise<Array<{ key: string; value: string; updated_at: number }>> {
  return all('SELECT key, value, updated_at FROM settings ORDER BY key ASC');
}
