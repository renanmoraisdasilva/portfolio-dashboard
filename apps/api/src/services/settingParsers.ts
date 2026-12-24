/**
 * What a valid setting value is. Kept free of the database so the backup
 * validator (a pure module) and the API share one definition.
 */
export type SettingCurrency = 'USD' | 'BRL';

export interface EmergencyFundSetting {
  /** Target amount, in `currency`. */
  amount: number;
  currency: SettingCurrency;
}

export const DEFAULT_EMERGENCY_FUND: EmergencyFundSetting = { amount: 50_000, currency: 'USD' };
const MAX_AMOUNT = 1e12;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

export function parseEmergencyFund(input: unknown): ParseResult<EmergencyFundSetting> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, error: 'must be an object with `amount` and `currency`' };
  }
  const { amount, currency } = input as Record<string, unknown>;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > MAX_AMOUNT) {
    return { ok: false, error: '`amount` must be a number from 0 to 1,000,000,000,000' };
  }
  if (currency !== 'USD' && currency !== 'BRL') {
    return { ok: false, error: '`currency` must be "USD" or "BRL"' };
  }
  return { ok: true, value: { amount: Math.round(amount * 100) / 100, currency } };
}

/** Every known setting and how to validate it. Unknown keys are refused. */
export const SETTING_PARSERS: Record<string, (input: unknown) => ParseResult<unknown>> = {
  emergencyFund: parseEmergencyFund,
};
