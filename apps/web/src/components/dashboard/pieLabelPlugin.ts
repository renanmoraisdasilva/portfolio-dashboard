/** A chart label as text. Used by the simulator's allocation doughnut (`simulation/pieLabelPlugin.ts`). */
export function labelText(label: unknown): string {
  if (typeof label === 'string') return label;
  if (typeof label === 'number' || typeof label === 'bigint' || typeof label === 'boolean') return String(label);
  if (label instanceof Date) return label.toLocaleDateString();
  return '';
}
