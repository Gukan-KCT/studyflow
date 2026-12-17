import { describe, it, expect } from 'vitest';

describe('Frontend smoke test', () => {
  it('runs vitest in client package', () => {
    expect(1 + 1).toBe(2);
  });
});
//
