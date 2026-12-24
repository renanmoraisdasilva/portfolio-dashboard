/**
 * Where a record's BRL/USD rate came from, best first (see fxRates.ts). Kept free of the
 * database so the backup validator, a pure module, can share the list.
 */
export const FX_SOURCE_NAMES = ['entered', 'ptax', 'tick', 'snapshot', 'estimate', 'current'] as const;
export type FxSource = (typeof FX_SOURCE_NAMES)[number];
