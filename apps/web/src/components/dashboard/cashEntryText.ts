/**
 * What a cash entry says in the list. A trade's entry is stored as
 * "Trade: SELL 0.1413 BTC @ 35382.87"; the list shows "Sell 0.1413 BTC" (the
 * price is in the trade history). An entry with no description is a deposit or
 * a withdrawal, by its sign.
 */
export function cashEntryText(description: string, amount: number): string {
  const trade = /^Trade:\s*(BUY|SELL)\s+(\S+)\s+(\S+)/i.exec(description.trim());
  if (trade) {
    const side = trade[1].toUpperCase() === 'BUY' ? 'Buy' : 'Sell';
    return `${side} ${trade[2]} ${trade[3]}`;
  }
  if (description.trim()) return description.trim();
  return amount < 0 ? 'Withdrawal' : 'Deposit';
}
