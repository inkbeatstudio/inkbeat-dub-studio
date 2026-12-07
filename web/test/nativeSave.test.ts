import { describe, it, expect, vi } from 'vitest';
vi.mock('../src/app/store', () => ({ toast: () => {} }));
import { toBase64 } from '../src/app/nativeSave';
describe('native save', () => {
  it('base64 encodes large buffers in slices identically to Buffer', () => {
    const b = new Uint8Array(100_003).map((_, i) => (i * 37) & 255);
    expect(toBase64(b)).toBe(Buffer.from(b).toString('base64'));
  });
});
