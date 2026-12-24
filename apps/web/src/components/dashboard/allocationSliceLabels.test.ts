import { describe, expect, test } from 'vitest';
import { inkOn } from './allocationSliceLabels';

describe('slice label ink', () => {
  test('dark on light slices, white on dark ones', () => {
    expect(inkOn('#b7d3f6')).toBe('#0a0e1a');
    expect(inkOn('#eab308')).toBe('#0a0e1a');
    expect(inkOn('#1d5aa6')).toBe('#ffffff');
    expect(inkOn('#64748b')).toBe('#ffffff');
  });

  test('anything that is not a hex colour gets white', () => {
    expect(inkOn('rgba(0,0,0,1)')).toBe('#ffffff');
  });
});
