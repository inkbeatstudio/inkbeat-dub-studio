import { describe, it, expect } from 'vitest';
import { rewriteHfUrl, redirectingFetch } from '../src/core/modelhost';

const H = 'app://studio/__hf/';
describe('desktop model host', () => {
  it('rewrites only huggingface.co URLs', () => {
    expect(rewriteHfUrl('https://huggingface.co/onnx-community/whisper-tiny/resolve/main/preprocessor_config.json', H))
      .toBe('app://studio/__hf/onnx-community/whisper-tiny/resolve/main/preprocessor_config.json');
    expect(rewriteHfUrl('https://cdn.example/x', H)).toBe('https://cdn.example/x');
  });
  it('passes init (Range header) through and accepts URL objects', async () => {
    const calls: [string, any][] = [];
    const f = redirectingFetch(async (u: any, i: any) => { calls.push([String(u), i]); return { status: 206 }; }, H);
    await f('https://huggingface.co/a/b/resolve/main/tokenizer.json', { headers: { Range: 'bytes=0-0' } });
    await f(new URL('https://huggingface.co/a/b/resolve/main/config.json'));
    await f('blob:abc');
    expect(calls.map(c => c[0])).toEqual([H + 'a/b/resolve/main/tokenizer.json', H + 'a/b/resolve/main/config.json', 'blob:abc']);
    expect(calls[0][1].headers.Range).toBe('bytes=0-0');
  });
});

import { friendlyMlError } from '../src/app/ml';
describe('module download errors', () => {
  it('network failures become an actionable message, other errors stay as they are', () => {
    expect(friendlyMlError('Failed to fetch')).toMatch(/no internet|немає інтернету/);
    expect(friendlyMlError('Model request failed: HTTP 403')).toMatch(/no internet|немає інтернету/);
    expect(friendlyMlError('Invalid audio')).toBe('Invalid audio');
  });
});
